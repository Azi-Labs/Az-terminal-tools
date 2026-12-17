//! SFTP 引擎：在已有的 SSH 连接上开 sftp 子系统通道，复用同一条连接。
//!
//! 设计要点：
//! - 一个 SSH 会话对应一个 SftpSession，首次用到时才建立，会话断开即丢弃。
//! - 不重新认证：SFTP 走终端那条连接的子通道，用户不用二次输密码。
//! - 传输走分块流式，进度经 `sftp://progress` 事件推给前端，大文件不吃内存。

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use russh_sftp::client::SftpSession;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Mutex;

use crate::ssh::{SshError, SshState};

/// 目录项（本地远程同一套形状，前端一个组件通用）
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub path: String,
    /// "dir" | "file" | "link"
    pub kind: &'static str,
    pub size: u64,
    /// Unix 秒；取不到给 0
    pub mtime: u64,
    /// Unix 权限位（本地 Windows 给 None）
    pub mode: Option<u32>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    /// 规范化后的绝对路径
    pub path: String,
    /// 上级目录；已在根则为 None
    pub parent: Option<String>,
    pub entries: Vec<Entry>,
}

/// 内置编辑器要的文本文件内容
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFile {
    pub digest: String,
    pub path: String,
    pub name: String,
    pub content: String,
    pub size: u64,
    pub mode: Option<u32>,
    pub mtime: u64,
    /// 这次是按哪种编码读进来的，存回去也用它
    pub encoding: String,
    /// 解码时遇到过坏字节 —— 多半是编码选错了，前端提醒一句别急着存
    pub lossy: bool,
    /// 原来的换行是 "crlf" 还是 "lf"，存回去照原样
    pub newline: &'static str,
    /// 文件开头有 BOM，存回去要补上
    pub bom: bool,
}

/// 这个文件本来用哪种换行。
/// 网页里的 textarea 会把换行统一成 \n，不记一笔的话，
/// 存回去整个文件的行尾就都被悄悄改了 —— git 上看就是「全文件都动过」。
pub(crate) fn newline_of(text: &str) -> &'static str {
    if text.contains("\r\n") {
        "crlf"
    } else {
        "lf"
    }
}

/// 存回去之前把换行还原成原来那种
pub(crate) fn restore_newlines(text: &str, newline: Option<&str>) -> String {
    if newline == Some("crlf") {
        // 先规整成 \n 再统一换，免得把已经是 \r\n 的变成 \r\r\n
        text.replace("\r\n", "\n").replace('\n', "\r\n")
    } else {
        text.to_string()
    }
}

/// 编辑器只收小文本：配置文件用不了这么大，2MB 以上八成是日志或二进制
pub(crate) const MAX_EDIT_BYTES: u64 = 2 * 1024 * 1024;

/// 字节 → 文本。二进制照样拦下来；编码不对不再一口回绝，
/// 而是照着用户选的那种解，解不干净就标个 lossy 让他换一种再看。
pub(crate) fn to_text(bytes: Vec<u8>, label: Option<&str>) -> Result<crate::encoding::Decoded, SshError> {
    if bytes.contains(&0) {
        return Err(SshError::plain("这是个二进制文件，编辑器不碰它"));
    }
    Ok(crate::encoding::decode(&bytes, crate::encoding::resolve(label)))
}

/// 编辑器保存时把文本按读入时的换行、编码、BOM 还原成字节
pub(crate) fn to_bytes(
    content: &str,
    encoding: Option<&str>,
    newline: Option<&str>,
    bom: bool,
) -> Result<Vec<u8>, SshError> {
    let text = restore_newlines(content, newline);
    crate::encoding::encode(&text, crate::encoding::resolve(encoding), bom).map_err(|m| SshError::plain(&m))
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    session_id: String,
    /// 队列里那条任务的 id —— 好几个文件同时在传，得分得清哪条是哪条
    task_id: String,
    name: String,
    done: u64,
    total: u64,
    /// "up" | "down"
    direction: &'static str,
    finished: bool,
}

/// session_id -> SFTP 子会话
#[derive(Default)]
pub struct SftpState {
    sessions: Mutex<HashMap<String, Arc<tokio::sync::OnceCell<Arc<SftpSession>>>>>,
    /// 用户点了取消的那些任务 id；传输循环每块看一眼
    paused: Mutex<std::collections::HashSet<String>>,
    cancelled: Mutex<std::collections::HashSet<String>>,
}

/// SSH 会话结束时清掉挂在它上面的 SFTP 子会话和隧道
pub async fn drop_session(app: &AppHandle, session_id: &str) {
    if let Some(state) = app.try_state::<SftpState>() {
        state.sessions.lock().await.remove(session_id);
        state.paused.lock().await.remove(session_id);
    }
    if let Some(state) = app.try_state::<crate::tunnel::TunnelState>() {
        state.drop_session(session_id).await;
    }
}

/// 传到一半喊停：把这些任务 id 标上，正在跑的循环下一块就退出来
#[tauri::command]
pub async fn sftp_cancel(state: tauri::State<'_, SftpState>, task_ids: Vec<String>) -> Result<(), SshError> {
    let mut marks = state.cancelled.lock().await;
    for id in task_ids {
        marks.insert(id);
    }
    Ok(())
}

/// 任务结束（不管成没成）就把标记收走，别让集合一直涨
async fn take_cancel(state: &SftpState, task_id: &str) -> bool {
    state.cancelled.lock().await.remove(task_id)
}

#[tauri::command]
pub async fn sftp_pause(state: tauri::State<'_, SftpState>, session_id: String, paused: bool) -> Result<(), SshError> {
    let mut ids = state.paused.lock().await;
    if paused {
        ids.insert(session_id);
    } else {
        ids.remove(&session_id);
    }
    Ok(())
}

async fn is_cancelled(state: &SftpState, task_id: &str) -> bool {
    state.cancelled.lock().await.contains(task_id)
}

/// 取（必要时建立）某条 SSH 连接上的 SFTP 会话
pub(crate) async fn session_of(
    sftp_state: &SftpState,
    ssh: &SshState,
    session_id: &str,
) -> Result<Arc<SftpSession>, SshError> {
    let cell = sftp_state.sessions.lock().await.entry(session_id.into()).or_default().clone();
    cell.get_or_try_init(|| async {
        let handle = ssh.handle_of(session_id).await.ok_or_else(|| SshError::plain("SSH 会话不在了，先重新连接"))?;

        // 只借一下锁：通道开出来就还，别把整条 SFTP 会话的生命周期压在锁上
        let channel =
            handle.lock().await.channel_open_session().await.map_err(|e| SshError::new("打开文件通道失败", e))?;
        channel.request_subsystem(true, "sftp").await.map_err(|e| SshError::new("服务器没开 SFTP 子系统", e))?;
        let session = SftpSession::new(channel.into_stream()).await.map_err(|e| SshError::new("SFTP 握手失败", e))?;

        Ok(Arc::new(session))
    })
    .await
    .cloned()
}

fn join_remote(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

fn parent_remote(path: &str) -> Option<String> {
    if path == "/" {
        return None;
    }
    let trimmed = path.trim_end_matches('/');
    match trimmed.rfind('/') {
        Some(0) => Some("/".to_string()),
        Some(i) => Some(trimmed[..i].to_string()),
        None => None,
    }
}

/// 列远程目录。path 传空串或 "." 表示用户主目录。
#[tauri::command]
pub async fn sftp_list(
    state: tauri::State<'_, SftpState>,
    ssh: tauri::State<'_, SshState>,
    session_id: String,
    path: String,
) -> Result<Listing, SshError> {
    let sftp = session_of(&state, &ssh, &session_id).await?;
    let target = if path.trim().is_empty() { ".".to_string() } else { path };

    let canonical = sftp.canonicalize(target.clone()).await.map_err(|e| SshError::new("这个目录进不去", e))?;

    let dir = sftp.read_dir(canonical.clone()).await.map_err(|e| SshError::new("读不了这个目录，可能没权限", e))?;

    let mut entries: Vec<Entry> = dir
        .map(|item| {
            let meta = item.metadata();
            let kind = if meta.is_dir() {
                "dir"
            } else if meta.is_symlink() {
                "link"
            } else {
                "file"
            };
            let name = item.file_name();
            Entry {
                path: join_remote(&canonical, &name),
                name,
                kind,
                size: meta.size.unwrap_or(0),
                mtime: meta.mtime.unwrap_or(0) as u64,
                mode: meta.permissions.map(|p| p & 0o7777),
            }
        })
        // 名字里带 "/" 或 NUL 的项不是合法的目录项（服务器要么坏了要么不怀好意），
        // 直接不列出来 —— 它们拼进本地路径就可能跳出目标目录。
        .filter(|e| e.name != "." && e.name != ".." && !e.name.contains('/') && !e.name.contains('\0'))
        .collect();
    // READDIR 给的是 lstat 属性，软链接一律是 "link"。现代发行版上 /bin /lib 都是指向
    // 目录的软链，不跟一次 stat 的话双击进不去、下载也当文件处理。软链通常没几个，多一次往返无妨。
    for entry in entries.iter_mut().filter(|e| e.kind == "link") {
        if let Ok(meta) = sftp.metadata(entry.path.clone()).await {
            if meta.is_dir() {
                entry.kind = "dir";
            }
        }
    }
    sort_entries(&mut entries);

    Ok(Listing { parent: parent_remote(&canonical), path: canonical, entries })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spots_the_newline_style() {
        assert_eq!(newline_of("a\r\nb\r\n"), "crlf");
        assert_eq!(newline_of("a\nb\n"), "lf");
        assert_eq!(newline_of("没有换行"), "lf");
    }

    /// textarea 会把换行统一成 \n，存回去得还原成原来那种，
    /// 否则改一行等于整个文件的行尾都动了
    #[test]
    fn puts_crlf_back() {
        assert_eq!(restore_newlines("a\nb", Some("crlf")), "a\r\nb");
        assert_eq!(restore_newlines("a\nb", Some("lf")), "a\nb");
        assert_eq!(restore_newlines("a\nb", None), "a\nb");
    }

    /// 已经是 \r\n 的别再翻一倍
    #[test]
    fn does_not_double_up() {
        assert_eq!(restore_newlines("a\r\nb", Some("crlf")), "a\r\nb");
    }
}

pub(crate) fn sort_entries(entries: &mut [Entry]) {
    // 目录在前，其余按名字（不区分大小写）
    entries.sort_by(|a, b| {
        let rank = |k: &str| if k == "dir" { 0 } else { 1 };
        rank(a.kind).cmp(&rank(b.kind)).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
}

#[tauri::command]
pub async fn sftp_mkdir(
    state: tauri::State<'_, SftpState>,
    ssh: tauri::State<'_, SshState>,
    session_id: String,
    path: String,
) -> Result<(), SshError> {
    let sftp = session_of(&state, &ssh, &session_id).await?;
    sftp.create_dir(path).await.map_err(|e| SshError::new("新建目录失败", e))
}

#[tauri::command]
pub async fn sftp_rename(
    state: tauri::State<'_, SftpState>,
    ssh: tauri::State<'_, SshState>,
    session_id: String,
    from: String,
    to: String,
) -> Result<(), SshError> {
    let sftp = session_of(&state, &ssh, &session_id).await?;
    sftp.rename(from, to).await.map_err(|e| SshError::new("重命名失败", e))
}

/// 删除远程文件 / 目录（目录递归删）
#[tauri::command]
pub async fn sftp_remove(
    state: tauri::State<'_, SftpState>,
    ssh: tauri::State<'_, SshState>,
    session_id: String,
    path: String,
) -> Result<(), SshError> {
    let sftp = session_of(&state, &ssh, &session_id).await?;
    remove_recursive(&sftp, path).await.map_err(|e| SshError::new("删除失败", e))
}

fn remove_recursive<'a>(
    sftp: &'a SftpSession,
    path: String,
) -> Pin<Box<dyn Future<Output = Result<(), russh_sftp::client::error::Error>> + Send + 'a>> {
    Box::pin(async move {
        let meta = sftp.symlink_metadata(path.clone()).await?;
        if !meta.is_dir() {
            return sftp.remove_file(path).await;
        }
        let children: Vec<(String, bool)> = sftp
            .read_dir(path.clone())
            .await?
            .filter(|item| item.file_name() != "." && item.file_name() != "..")
            .map(|item| (join_remote(&path, &item.file_name()), item.metadata().is_dir()))
            .collect();
        for (child, _) in children {
            remove_recursive(sftp, child).await?;
        }
        sftp.remove_dir(path).await
    })
}

#[allow(clippy::too_many_arguments)]
/// 目标已经有同名的了就往后找个空位：`conf` → `conf (2)` → `conf (3)`。
/// 扩展名留在最后，`a.tar.gz` 变成 `a (2).tar.gz` 而不是 `a.tar (2).gz`。
fn free_name(base: &str) -> (String, String) {
    let name = file_name_of(base);
    // 多重扩展名只认最后一段，够用且不会把 `v1.2.3` 这种名字拆坏
    match name.rfind('.').filter(|at| *at > 0) {
        Some(at) => (name[..at].to_string(), name[at..].to_string()),
        None => (name, String::new()),
    }
}

/// 同一栏里复制：SFTP 没有「服务器内部复制」这个原语，
/// 所以字节要从服务器读出来再写回去，走的是我们这条连接。
/// 目录就递归着来。
fn copy_remote<'a>(
    sftp: &'a SftpSession,
    from: String,
    to: String,
) -> Pin<Box<dyn Future<Output = Result<(), russh_sftp::client::error::Error>> + Send + 'a>> {
    Box::pin(async move {
        let meta = sftp.symlink_metadata(from.clone()).await?;
        if meta.is_dir() {
            // 目标目录已经在就接着用，不当错误
            let _ = sftp.create_dir(to.clone()).await;
            let children: Vec<String> = sftp
                .read_dir(from.clone())
                .await?
                .filter(|item| item.file_name() != "." && item.file_name() != "..")
                .map(|item| item.file_name())
                .collect();
            for child in children {
                copy_remote(sftp, join_remote(&from, &child), join_remote(&to, &child)).await?;
            }
            return Ok(());
        }

        let mut src = sftp.open(from).await?;
        let mut dst = sftp.create(to.clone()).await?;
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let n = src.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            dst.write_all(&buf[..n]).await?;
        }
        dst.flush().await?;
        dst.shutdown().await.ok();
        // 权限跟着一起带过去，可执行文件复制完还是可执行的
        if let Some(mode) = meta.permissions {
            let attrs = russh_sftp::protocol::FileAttributes { permissions: Some(mode), ..Default::default() };
            let _ = sftp.set_metadata(to, attrs).await;
        }
        Ok(())
    })
}

/// 远程同一栏内复制。目标目录里有同名的就自动排到 `xxx (2)`。
#[tauri::command]
pub async fn sftp_copy(
    state: tauri::State<'_, SftpState>,
    ssh: tauri::State<'_, SshState>,
    session_id: String,
    from: String,
    to_dir: String,
) -> Result<String, SshError> {
    let sftp = session_of(&state, &ssh, &session_id).await?;
    let (stem, ext) = free_name(&from);

    let mut target = join_remote(&to_dir, &format!("{stem}{ext}"));
    let mut nth = 2;
    while sftp.try_exists(target.clone()).await.unwrap_or(false) {
        target = join_remote(&to_dir, &format!("{stem} ({nth}){ext}"));
        nth += 1;
        if nth > 99 {
            return Err(SshError::plain("同名的太多了，先清一清"));
        }
    }

    copy_remote(&sftp, from, target.clone()).await.map_err(|e| SshError::new("复制失败", e))?;
    Ok(target)
}

#[allow(clippy::too_many_arguments)]
fn emit_progress(
    app: &AppHandle,
    session_id: &str,
    task_id: &str,
    name: &str,
    done: u64,
    total: u64,
    direction: &'static str,
    finished: bool,
) {
    let _ = app.emit(
        "sftp://progress",
        Progress {
            session_id: session_id.to_string(),
            task_id: task_id.to_string(),
            name: name.to_string(),
            done,
            total,
            direction,
            finished,
        },
    );
}

fn file_name_of(path: &str) -> String {
    path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or(path).to_string()
}

/// 读远程文本文件，交给内置编辑器
#[tauri::command]
pub async fn sftp_read_text(
    state: tauri::State<'_, SftpState>,
    ssh: tauri::State<'_, SshState>,
    session_id: String,
    path: String,
    encoding: Option<String>,
) -> Result<TextFile, SshError> {
    let sftp = session_of(&state, &ssh, &session_id).await?;
    let meta = sftp.metadata(path.clone()).await.map_err(|e| SshError::new("读不到这个文件", e))?;
    let size = meta.size.unwrap_or(0);
    if size > MAX_EDIT_BYTES {
        return Err(SshError::plain("文件太大（超过 2MB），编辑器不开，用下载吧"));
    }

    let bytes = sftp.read(path.clone()).await.map_err(|e| SshError::new("打不开这个文件，可能没权限", e))?;

    let digest = fingerprint(&bytes);
    let decoded = to_text(bytes, encoding.as_deref())?;
    Ok(TextFile {
        digest,
        name: file_name_of(&path),
        newline: newline_of(&decoded.text),
        size,
        mode: meta.permissions.map(|p| p & 0o7777),
        mtime: meta.mtime.unwrap_or(0) as u64,
        encoding: crate::encoding::name_of(decoded.used),
        lossy: decoded.lossy,
        bom: decoded.bom,
        content: decoded.text,
        path,
    })
}
pub(crate) fn fingerprint(data: &[u8]) -> String {
    use sha2::Digest;
    format!("{:x}", sha2::Sha256::digest(data))
}

#[derive(serde::Serialize)]
pub struct Saved {
    pub mtime: u64,
    pub digest: String,
    pub size: u64,
}

use russh_sftp::protocol::{FileAttributes, OpenFlags};
type RemoteFile = russh_sftp::client::fs::File;
async fn remote_info(s: &SftpSession, path: &str) -> Result<Option<FileAttributes>, SshError> {
    if !s.try_exists(path).await.map_err(|e| SshError::new("检查远程路径失败", e))? {
        return Ok(None);
    }
    let m = s.symlink_metadata(path).await.map_err(|e| SshError::new("读取目标属性失败", e))?;
    if m.is_symlink() {
        return Err(SshError::plain("目标是链接，请选择实际路径"));
    }
    Ok(Some(m))
}
fn stamp(m: &FileAttributes) -> Stat {
    Stat { size: m.size.unwrap_or(0), mtime: m.mtime.unwrap_or(0) as u64, is_dir: m.is_dir() }
}
fn check_target(
    now: Option<Stat>,
    expected: &Option<Stat>,
    overwrite: bool,
    resume: u64,
    total: u64,
) -> Result<(), SshError> {
    if now != *expected || now.as_ref().is_some_and(|m| m.is_dir || (!overwrite && resume == 0)) {
        return Err(SshError::plain("目标已变化或未确认覆盖，请重新选择文件"));
    }
    if resume > 0 && (resume >= total || now.is_none_or(|m| m.size != resume)) {
        return Err(SshError::plain("续传位置已失效，请重新检查目标文件"));
    }
    Ok(())
}
fn sibling(path: &str, suffix: &str) -> String {
    let dir = path.rfind('/').map_or("", |at| &path[..=at]);
    format!("{dir}.azterm-{}.{suffix}", uuid::Uuid::new_v4())
}
async fn stage_remote(s: &SftpSession, path: &str) -> Result<(String, RemoteFile), SshError> {
    let tmp = sibling(path, "part");
    let file = s
        .open_with_flags_and_attributes(
            tmp.clone(),
            OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUDE,
            FileAttributes { permissions: Some(0o600), ..Default::default() },
        )
        .await
        .map_err(|e| SshError::new("无法在同目录创建临时文件", e))?;
    Ok((tmp, file))
}
// SFTP v3 没有通用的覆盖式 rename。先隔离原件，提交失败时回滚，并保留恢复路径。
async fn publish(
    s: &SftpSession,
    path: &str,
    tmp: &str,
    before: Option<&FileAttributes>,
    size: u64,
) -> Result<u64, SshError> {
    let m = s.metadata(tmp).await.map_err(|e| SshError::new("检查临时文件失败", e))?;
    if m.size != Some(size) {
        return Err(SshError::plain("临时文件长度不符，取消替换"));
    }
    if let Some(old) = before {
        if !old.is_regular() {
            return Err(SshError::plain("只允许替换普通文件"));
        }
        let attrs = FileAttributes {
            permissions: old.permissions.map(|p| p & 0o777),
            uid: old.uid.filter(|_| (old.uid, old.gid) != (m.uid, m.gid)),
            gid: old.gid.filter(|_| (old.uid, old.gid) != (m.uid, m.gid)),
            ..Default::default()
        };
        if old.permissions.is_none_or(|p| p & 0o7000 != 0) {
            return Err(SshError::plain("原权限未知或包含特殊权限，已停止替换"));
        }
        s.set_metadata(tmp, attrs).await.map_err(|e| SshError::new("无法保留原属主或权限，取消替换", e))?;
        let saved = s.metadata(tmp).await.map_err(|e| SshError::new("复核新文件权限失败", e))?;
        if (saved.uid, saved.gid, saved.permissions.map(|p| p & 0o7777))
            != (old.uid, old.gid, old.permissions.map(|p| p & 0o7777))
        {
            return Err(SshError::plain("属主或权限不一致，已停止替换"));
        }
    }
    if remote_info(s, path).await?.as_ref().map(stamp) != before.map(stamp) {
        return Err(SshError::plain("传输期间目标已变化，取消替换"));
    }
    let backup = sibling(path, "bak");
    if before.is_some() {
        s.rename(path, backup.as_str())
            .await
            .map_err(|e| SshError::new(&format!("未确认备份成功，请检查 {backup}"), e))?;
    }
    if let Err(e) = s.rename(tmp, path).await {
        if before.is_some() && s.rename(backup.as_str(), path).await.is_err() {
            return Err(SshError::new(&format!("替换未确认，请从 {backup} 恢复原件"), e));
        }
        return Err(SshError::new("替换失败", e));
    }
    if before.is_some() {
        s.remove_file(backup.as_str())
            .await
            .map_err(|e| SshError::new(&format!("写入已完成，原件仍在 {backup}"), e))?;
    }
    Ok(m.mtime.unwrap_or(0) as u64)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn sftp_write_text(
    state: tauri::State<'_, SftpState>,
    ssh: tauri::State<'_, SshState>,
    session_id: String,
    path: String,
    content: String,
    encoding: Option<String>,
    newline: Option<String>,
    expect_mtime: Option<u64>,
    expect_digest: Option<String>,
    force: Option<bool>,
    bom: Option<bool>,
) -> Result<Saved, SshError> {
    let s = session_of(&state, &ssh, &session_id).await?;
    let before = remote_info(&s, &path).await?.ok_or_else(|| SshError::plain("原文件已不存在"))?;
    let now = stamp(&before);
    let bytes = to_bytes(&content, encoding.as_deref(), newline.as_deref(), bom.unwrap_or(false))?;
    if bytes.len() as u64 > MAX_EDIT_BYTES || now.size > MAX_EDIT_BYTES {
        return Err(SshError::plain("文件超过编辑上限"));
    }
    let (tmp, mut out) = stage_remote(&s, &path).await?;
    let result = async {
        out.write_all(&bytes).await.map_err(io_error)?;
        out.flush().await.map_err(io_error)?;
        out.shutdown().await.map_err(io_error)?;
        if !force.unwrap_or(false) {
            let mut current = Vec::new();
            s.open(&path)
                .await
                .map_err(|e| SshError::new("复核原件失败", e))?
                .take(MAX_EDIT_BYTES + 1)
                .read_to_end(&mut current)
                .await
                .map_err(io_error)?;
            if expect_mtime.is_some_and(|t| t != now.mtime) || expect_digest.as_deref() != Some(&fingerprint(&current))
            {
                return Err(SshError::stale(now.mtime));
            }
        }
        let size = bytes.len() as u64;
        let mtime = publish(&s, &path, &tmp, Some(&before), size).await?;
        Ok(Saved { mtime, digest: fingerprint(&bytes), size })
    }
    .await;
    drop(out);
    if result.is_err() {
        let _ = s.remove_file(tmp).await;
    }
    result
}

/// 在远程建一个空文件（同名的就不动，免得把人家内容清了）
#[tauri::command]
pub async fn sftp_touch(
    state: tauri::State<'_, SftpState>,
    ssh: tauri::State<'_, SshState>,
    session_id: String,
    path: String,
) -> Result<(), SshError> {
    let sftp = session_of(&state, &ssh, &session_id).await?;
    if sftp.try_exists(path.clone()).await.unwrap_or(false) {
        return Err(SshError::plain("同名的已经在了"));
    }
    // WRITE | CREATE | EXCLUDE：不存在就建，中间被人抢先建了就让服务器拒绝。
    // `sftp.write()` 不带 CREATE，对不存在的路径永远失败，不能用。
    use russh_sftp::protocol::OpenFlags;
    let mut file = sftp
        .open_with_flags(path, OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUDE)
        .await
        .map_err(|e| SshError::new("建不了文件，可能没写权限", e))?;
    file.shutdown().await.ok();
    Ok(())
}

/// 改远程文件权限（chmod）。只动低 12 位，文件类型位原样保留。
#[tauri::command]
pub async fn sftp_chmod(
    state: tauri::State<'_, SftpState>,
    ssh: tauri::State<'_, SshState>,
    session_id: String,
    path: String,
    mode: u32,
) -> Result<u32, SshError> {
    let sftp = session_of(&state, &ssh, &session_id).await?;
    let old = sftp.metadata(path.clone()).await.map_err(|e| SshError::new("读不到当前权限", e))?;
    let type_bits = old.permissions.unwrap_or(0) & !0o7777;
    let next = type_bits | (mode & 0o7777);

    let attrs = russh_sftp::protocol::FileAttributes { permissions: Some(next), ..Default::default() };
    sftp.set_metadata(path, attrs).await.map_err(|e| SshError::new("改权限失败，多半不是你的文件", e))?;
    Ok(next & 0o7777)
}

/// 目标位置上已经有的那个东西长什么样 —— 传输前拿它跟源文件摆在一起给用户看
#[derive(serde::Serialize, serde::Deserialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Stat {
    pub size: u64,
    pub mtime: u64,
    pub is_dir: bool,
}

/// 批量看一眼这些远程路径存不存在（传输前查覆盖冲突，一次问完，不一个个来回）
#[tauri::command]
pub async fn sftp_stat(
    state: tauri::State<'_, SftpState>,
    ssh: tauri::State<'_, SshState>,
    session_id: String,
    paths: Vec<String>,
) -> Result<Vec<Option<Stat>>, SshError> {
    let sftp = session_of(&state, &ssh, &session_id).await?;
    let mut out = Vec::with_capacity(paths.len());
    for path in paths {
        out.push(remote_info(&sftp, &path).await?.as_ref().map(stamp));
    }
    Ok(out)
}

fn io_error(e: std::io::Error) -> SshError {
    SshError::new("文件读写未完成", e)
}
async fn verify_prefix(
    a: &mut (impl tokio::io::AsyncRead + Unpin),
    b: &mut (impl tokio::io::AsyncRead + Unpin),
    n: usize,
    buf: &mut [u8],
    other: &mut [u8],
) -> Result<(), SshError> {
    a.read_exact(&mut buf[..n]).await.map_err(io_error)?;
    b.read_exact(&mut other[..n]).await.map_err(io_error)?;
    if buf[..n] != other[..n] {
        return Err(SshError::plain("两端文件前缀不同，已停止续传并保留原件"));
    }
    Ok(())
}

struct CopyJob<'a> {
    app: &'a AppHandle,
    state: &'a SftpState,
    sid: &'a str,
    id: &'a str,
    name: &'a str,
    total: u64,
    direction: &'static str,
}
impl CopyJob<'_> {
    async fn check(&self) -> Result<(), SshError> {
        loop {
            if is_cancelled(self.state, self.id).await {
                return Err(SshError::plain("已取消"));
            }
            if !self.state.paused.lock().await.contains(self.sid) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(180)).await;
        }
        Ok(())
    }
    async fn stream(
        &self,
        mut source: impl tokio::io::AsyncRead + Unpin,
        mut prefix: Option<impl tokio::io::AsyncRead + Unpin>,
        resume: u64,
        out: &mut (impl tokio::io::AsyncWrite + Unpin),
    ) -> Result<(), SshError> {
        let mut buf = vec![0; 65536];
        let mut other = buf.clone();
        let mut done = 0;
        let mut marker = 0;
        loop {
            self.check().await?;
            let n = if done < resume {
                let n = (resume - done).min(buf.len() as u64) as usize;
                verify_prefix(
                    &mut source,
                    prefix.as_mut().ok_or_else(|| SshError::plain("续传原件已丢失"))?,
                    n,
                    &mut buf,
                    &mut other,
                )
                .await?;
                n
            } else {
                source.read(&mut buf).await.map_err(io_error)?
            };
            if n == 0 {
                break;
            }
            done += n as u64;
            if done > self.total {
                return Err(SshError::plain("源文件在传输期间变化"));
            }
            out.write_all(&buf[..n]).await.map_err(io_error)?;
            if done - marker >= 262144 {
                marker = done;
                emit_progress(self.app, self.sid, self.id, self.name, done, self.total, self.direction, false);
            }
        }
        if done != self.total {
            return Err(SshError::plain("源文件长度变化，取消替换"));
        }
        out.flush().await.map_err(io_error)?;
        out.shutdown().await.map_err(io_error)?;
        self.check().await
    }
    async fn finish(&self, result: Result<(), SshError>) -> Result<(), SshError> {
        take_cancel(self.state, self.id).await;
        if result.is_ok() {
            emit_progress(self.app, self.sid, self.id, self.name, self.total, self.total, self.direction, true)
        }
        result
    }
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn sftp_upload(
    app: AppHandle,
    state: tauri::State<'_, SftpState>,
    ssh: tauri::State<'_, SshState>,
    session_id: String,
    task_id: String,
    remote_path: String,
    local_path: String,
    overwrite: bool,
    resume: u64,
    expected: Option<Stat>,
) -> Result<(), SshError> {
    let s = session_of(&state, &ssh, &session_id).await?;
    let name = file_name_of(&remote_path);
    let path = std::path::Path::new(&local_path);
    let remote = remote_info(&s, &remote_path).await?;
    let local = crate::localfs::stat_path(path)?;
    let source = local.clone().filter(|m| !m.is_dir).ok_or_else(|| SshError::plain("未找到源文件"))?;
    let total = source.size;
    check_target(remote.as_ref().map(stamp), &expected, overwrite, resume, total)?;
    let job = CopyJob { app: &app, state: &state, sid: &session_id, id: &task_id, name: &name, total, direction: "up" };
    let (tmp, mut out) = stage_remote(&s, &remote_path).await?;
    let result = async {
        let input = tokio::fs::File::open(path).await.map_err(io_error)?;
        let prefix = if resume > 0 {
            Some(s.open(&remote_path).await.map_err(|e| SshError::new("读取续传原件失败", e))?)
        } else {
            None
        };
        job.stream(input, prefix, resume, &mut out).await?;
        if crate::localfs::stat_path(path)? != local {
            return Err(SshError::plain("源文件已变化"));
        }
        job.check().await?;
        publish(&s, &remote_path, &tmp, remote.as_ref(), total).await?;
        Ok(())
    }
    .await;
    drop(out);
    if result.is_err() {
        let _ = s.remove_file(tmp).await;
    }
    job.finish(result).await
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn sftp_download(
    app: AppHandle,
    state: tauri::State<'_, SftpState>,
    ssh: tauri::State<'_, SshState>,
    session_id: String,
    task_id: String,
    remote_path: String,
    local_path: String,
    overwrite: bool,
    resume: u64,
    expected: Option<Stat>,
) -> Result<(), SshError> {
    let s = session_of(&state, &ssh, &session_id).await?;
    let name = file_name_of(&remote_path);
    let path = std::path::Path::new(&local_path);
    let remote = remote_info(&s, &remote_path).await?;
    let local = crate::localfs::stat_path(path)?;
    let source = remote.as_ref().map(stamp).filter(|m| !m.is_dir).ok_or_else(|| SshError::plain("未找到源文件"))?;
    let total = source.size;
    check_target(local.clone(), &expected, overwrite, resume, total)?;
    let job =
        CopyJob { app: &app, state: &state, sid: &session_id, id: &task_id, name: &name, total, direction: "down" };
    let result = async {
        let input = s.open(&remote_path).await.map_err(|e| SshError::new("读取远程文件失败", e))?;
        let prefix = if resume > 0 { Some(tokio::fs::File::open(path).await.map_err(io_error)?) } else { None };
        let tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap_or_else(|| std::path::Path::new(".")))
            .map_err(io_error)?;
        let mut out = tokio::fs::File::from_std(tmp.reopen().map_err(io_error)?);
        job.stream(input, prefix, resume, &mut out).await?;
        out.sync_all().await.map_err(io_error)?;
        drop(out);
        if remote_info(&s, &remote_path).await?.as_ref().map(stamp) != Some(source) {
            return Err(SshError::plain("源文件已变化"));
        }
        job.check().await?;
        check_target(crate::localfs::stat_path(path)?, &expected, overwrite, resume, total)?;
        if local.is_some() {
            tmp.as_file()
                .set_permissions(std::fs::metadata(path).map_err(io_error)?.permissions())
                .map_err(io_error)?;
            tmp.persist(path).map_err(|e| io_error(e.error))?;
        } else {
            tmp.persist_noclobber(path).map_err(|e| io_error(e.error))?;
        }
        Ok(())
    }
    .await;
    job.finish(result).await
}

#[cfg(test)]
mod transfer_tests {
    use super::*;
    #[test]
    fn recheck_requires_the_same_confirmed_target() {
        let old = Some(Stat { size: 4, mtime: 8, is_dir: false });
        let changed = Some(Stat { size: 4, mtime: 9, is_dir: false });
        assert!(check_target(None, &None, false, 0, 10).is_ok());
        assert!(check_target(old.clone(), &None, false, 0, 10).is_err());
        assert!(check_target(old.clone(), &old, false, 0, 10).is_err());
        assert!(check_target(old.clone(), &old, false, 4, 10).is_ok());
        assert!(check_target(old.clone(), &old, false, 4, 3).is_err());
        assert!(check_target(changed, &old, true, 0, 10).is_err());
    }
    #[tokio::test]
    async fn mismatched_prefix_stops_before_replacement() {
        let (mut buf, mut other) = ([0; 4], [0; 4]);
        assert!(verify_prefix(&mut &b"abcd123"[..], &mut &b"abcd"[..], 4, &mut buf, &mut other).await.is_ok());
        assert!(verify_prefix(&mut &b"abcd123"[..], &mut &b"abXd"[..], 4, &mut buf, &mut other).await.is_err());
    }
    #[test]
    fn unique_siblings_stay_on_the_destination_filesystem() {
        let a = sibling("/data/app.conf", "part");
        assert!(a.starts_with("/data/.azterm-"));
        assert_ne!(a, sibling("/data/app.conf", "part"));
    }
}
