import { environment } from "../profile";
import { TestConnection } from "../components/TestConnection";
import { useState } from "react";
import {
  IconCommand,
  IconDatabase,
  IconNote,
  IconPlus,
  IconServer,
  IconTerminal,
  IconStar,
  IconChevronRight,
  IconFiles,
  IconGauge,
  IconEdit,
  IconSearch,
  IconTrash,
} from "../components/icons";
import { fmtWhen } from "../format";
import { copyText } from "../clipboard";
import hero from "../assets/workspace.svg";
import { DB_KINDS, type Connection, type DbConn, type Snippet, type Note, type Library } from "../types";

export const titles: Record<Library, string> = {
  connections: "连接管理",
  files: "文件管理器",
  stats: "监控中心",
  databases: "数据库",
  notes: "备忘录",
  snippets: "常用指令",
};
interface HomeProps {
  connections: Connection[];
  dbs: DbConn[];
  notes: Note[];
  snippets: Snippet[];
  local: number;
  online: string[];
  onNewConn: () => void;
  onLocal: () => void;
  onOpenConn: (c: Connection) => void;
  onPin: (c: Connection) => void;
  onOpenDb: (d: DbConn) => void;
  onNewDb: () => void;
  onNote: () => void;
  onOpenNote: (n: Note) => void;
  browse: (page: Library) => void;
}
const address = (c: Connection) => c.username + "@" + c.host + ":" + c.port;
const prod = (c: Connection) => environment(c) === "生产";
export function HomeView(p: HomeProps) {
  const [stars, setStars] = useState(false);
  const list = p.connections.filter((c) => !stars || c.pinned).sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
  const recent = p.dbs.slice().sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
  return (
    <div className="studio-page">
      <div className="home-content">
        <header className="workspace-hero">
          <div>
            <h1>我的工作区</h1>
            <p>
              <i className={"status-dot " + (p.online.length ? "live" : "")} />
              {p.online.length} 台远程主机在线 <span>·</span> {p.local} 个本地终端
            </p>
            <div className="studio-actions">
              <button className="btn-primary" onClick={p.onNewConn}>
                <IconPlus size={15} />
                新建连接
              </button>
              <button className="studio-btn" onClick={p.onLocal}>
                <IconTerminal size={16} />
                本地终端
              </button>
            </div>
          </div>
          <img src={hero} alt="" />
        </header>
        <div className="home-grid">
          <div>
            <div className="studio-head">
              <button className={!stars ? "selected" : ""} onClick={() => setStars(false)}>
                最近连接
              </button>
              <button className={stars ? "selected" : ""} onClick={() => setStars(true)}>
                收藏
              </button>
              <button className="studio-link" onClick={() => p.browse("connections")}>
                全部连接 <IconChevronRight size={12} />
              </button>
            </div>
            {list.slice(0, 6).map((c) => (
              <div className="studio-row" key={c.id}>
                <button className="asset-name" onClick={() => p.onOpenConn(c)}>
                  <span className="asset-icon">
                    <IconServer size={17} />
                    {p.online.includes(c.id) && <i className="status-dot live" />}
                  </span>
                  <span>
                    <strong>{c.name}</strong>
                    <code>{address(c)}</code>
                  </span>
                </button>
                <small className={prod(c) ? "production" : ""}>{environment(c) || c.group}</small>
                <small>{c.lastUsedAt ? fmtWhen(c.lastUsedAt) : "未连接"}</small>
                <button
                  className={"icon-btn " + (c.pinned ? "starred" : "")}
                  onClick={() => p.onPin(c)}
                  title={c.pinned ? "取消收藏" : "收藏"}
                >
                  <IconStar size={15} />
                </button>
              </div>
            ))}
            {!list.length && (
              <button className="add-first" onClick={stars ? () => p.browse("connections") : p.onNewConn}>
                <IconServer />
                {stars ? "去连接管理收藏主机" : "添加第一台 SSH 或 SFTP 主机"}
                <IconChevronRight size={14} />
              </button>
            )}
            <div className="studio-head">
              <h3>数据库</h3>
              <button className="studio-link" onClick={() => p.browse("databases")}>
                管理 <IconChevronRight size={12} />
              </button>
            </div>
            {recent.slice(0, 3).map((d) => (
              <div key={d.id} className="studio-row">
                <button className="asset-name" onClick={() => p.onOpenDb(d)}>
                  <span className="asset-icon db">
                    <IconDatabase />
                  </span>
                  <b>{d.name}</b>
                  <code>
                    {d.host}:{d.port}
                  </code>
                </button>
                <small>{d.kind}</small>
              </div>
            ))}
            {!recent.length && (
              <button className="add-first" onClick={p.onNewDb}>
                <IconDatabase />
                添加 MySQL、PostgreSQL 或 Redis 连接
                <IconPlus size={15} />
              </button>
            )}
          </div>
          <div>
            <div className="studio-head">
              <h3>常用指令</h3>
              <button className="studio-link" onClick={() => p.browse("snippets")}>
                指令库 <IconChevronRight size={12} />
              </button>
            </div>
            {p.snippets.slice(0, 4).map((s) => (
              <div key={s.id} className="studio-row">
                <button className="asset-name" title="复制指令" onClick={() => void copyText(s.command)}>
                  <IconCommand size={16} />
                  <span>
                    <strong>{s.title}</strong>
                    <code>{s.command}</code>
                  </span>
                </button>
              </div>
            ))}
            {!p.snippets.length && (
              <button className="add-first" onClick={() => p.browse("snippets")}>
                <IconCommand />
                保存常用指令
                <IconPlus size={15} />
              </button>
            )}
            <div className="studio-head">
              <h3>备忘录</h3>
              <button className="studio-link" onClick={p.onNote}>
                <IconPlus size={13} />
                新建
              </button>
            </div>
            {p.notes
              .slice()
              .sort((a, b) => b.updatedAt - a.updatedAt)
              .slice(0, 4)
              .map((n) => (
                <div key={n.id} className="studio-row">
                  <button className="asset-name" onClick={() => p.onOpenNote(n)}>
                    <IconNote size={16} />
                    <span>
                      <strong>{n.title || "无标题"}</strong>
                      <small>{fmtWhen(n.updatedAt)}</small>
                    </span>
                  </button>
                </div>
              ))}
            {!p.notes.length && (
              <button className="add-first" onClick={p.onNote}>
                <IconNote />
                写下第一条本地备忘
                <IconPlus size={15} />
              </button>
            )}
            {!!p.notes.length && (
              <button className="studio-link" onClick={() => p.browse("notes")}>
                所有备忘 <IconChevronRight size={12} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

type LibraryProps = Pick<
  HomeProps,
  "connections" | "dbs" | "online" | "onNewConn" | "onNewDb" | "onOpenConn" | "onOpenDb" | "onPin"
> & {
  page: Library;
  clone: (c: Connection) => void;
  edit: (c: Connection) => void;
  remove: (c: Connection) => void;
  files: (c: Connection) => void;
  stats: (c: Connection) => void;
  editDb: (d: DbConn) => void;
  removeDb: (d: DbConn) => void;
  dbLive: (id: string) => boolean;
};
export function LibraryView(p: LibraryProps) {
  const [filter, setFilter] = useState("全部");
  const [query, setQuery] = useState("");
  const [id, setId] = useState("");
  const database = p.page === "databases";
  const all: (Connection | DbConn)[] = database ? p.dbs : p.connections.filter((c) => p.page !== "stats" || c.protocol === "ssh");
  const filters = [...new Set(["全部", ...(!database ? ["收藏", "生产", "测试"] : []), ...all.map((c) => c.group)])];
  const list = all.filter(
    (c) =>
      (filter === "全部" ||
        (filter === "收藏"
          ? "pinned" in c && c.pinned
          : "protocol" in c && ["生产", "测试"].includes(filter)
            ? environment(c) === filter
            : c.group === filter)) &&
      [c.name, c.host, c.username, c.group, c.port].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  const c = list.find((one) => one.id === id) || list[0];
  const live = (v: Connection | DbConn) => ("kind" in v ? p.dbLive(v.id) : p.online.includes(v.id));
  const open = (v: Connection | DbConn) =>
    "kind" in v ? p.onOpenDb(v) : p.page === "stats" ? p.stats(v) : p.page === "files" ? p.files(v) : p.onOpenConn(v);
  const add = database ? p.onNewDb : p.onNewConn;
  return (
    <div className="studio-page library">
      <div className="studio-title">
        <h2>{titles[p.page]}</h2>
        <small>{all.length} 个连接</small>
        <button className="btn-primary" onClick={add}>
          <IconPlus size={14} />
          新建{database ? "数据库" : ""}连接
        </button>
      </div>
      <div className="library-main">
        <section className="library-list">
          <label className="asset-search">
            <IconSearch size={15} />
            <input aria-label="搜索连接" placeholder="搜索名称、主机或用户" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <div className="filters">
            {filters.map((f) => (
              <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
                {f}
              </button>
            ))}
          </div>
          {list.map((v) => (
            <button
              key={v.id}
              className={"asset-name " + (v === c ? "chosen" : "")}
              onClick={() => setId(v.id)}
              onDoubleClick={() => open(v)}
            >
              <span className="asset-icon">
                {"kind" in v ? <IconDatabase /> : <IconServer />}
                {live(v) && <i className="status-dot live" />}
              </span>
              <span>
                <strong>{v.name}</strong>
                <code>
                  {v.host}:{v.port}
                </code>
              </span>
              <small>{"protocol" in v ? environment(v) || v.group : v.group}</small>
            </button>
          ))}
          {!list.length && <p className="page-hint">{all.length ? "没有匹配的连接" : "还没有连接"}</p>}
        </section>
        {c ? (
          <section className="library-detail">
            <div className="studio-title">
              <span className="asset-icon">{"kind" in c ? <IconDatabase /> : <IconServer />}</span>
              <h2>{c.name}</h2>
              <small>{live(c) ? "在线" : "未连接"}</small>
              {"protocol" in c && (
                <button className={"icon-btn " + (c.pinned ? "starred" : "")} title="收藏" onClick={() => p.onPin(c)}>
                  <IconStar />
                </button>
              )}
            </div>
            <div className="studio-actions">
              <button className="btn-primary" onClick={() => open(c)}>
                {"kind" in c ? (
                  <>
                    <IconDatabase />
                    打开控制台
                  </>
                ) : p.page === "stats" ? (
                  <>
                    <IconGauge />
                    查看监控
                  </>
                ) : p.page === "files" || c.protocol === "sftp" ? (
                  <>
                    <IconFiles />
                    打开文件
                  </>
                ) : (
                  <>
                    <IconTerminal />
                    打开终端
                  </>
                )}
              </button>
              {"protocol" in c && p.page !== "files" && c.protocol === "ssh" && (
                <button className="studio-btn" onClick={() => p.files(c)}>
                  <IconFiles />
                  文件管理
                </button>
              )}
              <button className="studio-btn" onClick={() => ("kind" in c ? p.editDb(c) : p.edit(c))}>
                <IconEdit />
                编辑
              </button>
              <button className="icon-btn" title="删除连接" onClick={() => ("kind" in c ? p.removeDb(c) : p.remove(c))}>
                <IconTrash />
              </button>
            </div>
            {"protocol" in c && (
              <div className="studio-actions check-profile">
                <TestConnection key={c.id} draft={c} previous={c} />
                <button className="studio-link" onClick={() => p.clone(c)}>
                  复制为新连接
                </button>
              </div>
            )}
            <dl>
              {[
                ["分组", c.group],
                ...("protocol" in c ? [["环境", environment(c) || "未指定"]] : []),
                ["协议", "kind" in c ? DB_KINDS.find((k) => k.value === c.kind)?.label : c.protocol.toUpperCase()],
                ["主机地址", c.host],
                ["端口", c.port],
                ["用户名", c.username || "默认"],
                ...("kind" in c
                  ? [["默认数据库", c.database || "默认"]]
                  : [
                      ["认证方式", c.authType === "key" ? "私钥" : "密码"],
                      ["字符编码", c.encoding || "UTF-8"],
                      ["跳板机", p.connections.find((v) => v.id === c.jumpId)?.name || "无"],
                    ]),
                ["最近连接", c.lastUsedAt ? fmtWhen(c.lastUsedAt) : "尚未使用"],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
            <button className="studio-link" onClick={() => void copyText(c.host + ":" + c.port)}>
              复制主机和端口
            </button>
          </section>
        ) : (
          <section className="library-empty">
            <span className="asset-icon">{database ? <IconDatabase /> : <IconServer />}</span>
            <h3>
              {all.length
                ? "没有符合条件的连接"
                : database
                  ? "连接数据库"
                  : p.page === "stats"
                    ? "选择 SSH 主机查看监控"
                    : p.page === "files"
                      ? "通过 SFTP 管理文件"
                      : "添加第一台服务器"}
            </h3>
            <button className="studio-btn" onClick={add}>
              <IconPlus />
              新建连接
            </button>
          </section>
        )}
      </div>
    </div>
  );
}
