import { invoke } from "@tauri-apps/api/core";
import type { Connection } from "./types";
import { loadSettings, loadConnections, newId, identity } from "./store";

export const environment = (c: Connection) =>
  c.environment === "production"
    ? "生产"
    : c.environment === "test"
      ? "测试"
      : /生产|prod(uction)?\b/i.test(c.group)
        ? "生产"
        : /测试|test/i.test(c.group)
          ? "测试"
          : "";
export async function checkProfile(draft: Connection, previous?: Connection | null, typed = "") {
  if (draft.protocol === "ftp") throw Error("请选择 SSH 或 SFTP");
  const sessionId = newId();
  const hostPolicy = loadSettings().hostPolicy;
  const saved = previous && identity(previous) === identity(draft) ? previous : null;
  const connId = saved?.credentialKey || saved?.id || sessionId;
  const jump = loadConnections().find((c) => c.id === draft.jumpId);
  if (draft.jumpId && !jump) throw Error("跳板机不存在，请重新选择");
  const key = draft.authType === "key";
  if (!key && !typed && !(await invoke<boolean>("creds_has", { connId }))) throw Error("请在编辑页输入密码或直接连接以完成交互认证");
  try {
    await invoke("ssh_connect", {
      params: {
        sessionId,
        connId,
        testOnly: true,
        sftpOnly: draft.protocol === "sftp",
        remember: false,
        host: draft.host,
        port: draft.port,
        username: draft.username,
        authType: draft.authType,
        hostPolicy,
        keyPath: key ? draft.keyPath : null,
        password: key ? null : typed || null,
        passphrase: key ? typed || null : null,
        jump: jump
          ? {
              connId: jump.credentialKey || jump.id,
              host: jump.host,
              port: jump.port,
              username: jump.username,
              authType: jump.authType,
              keyPath: jump.keyPath,
              hostPolicy,
            }
          : null,
      },
    });
  } catch (e) {
    if (e && typeof e === "object" && ("auth" in e || "hostKey" in e)) throw Error("需要交互验证，请从连接页确认主机指纹或验证码");
    throw e;
  } finally {
    await invoke("ssh_close", { sessionId });
  }
}
