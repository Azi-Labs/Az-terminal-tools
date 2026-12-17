import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { IconFiles, IconFile, IconLink, IconRefresh } from "../components/icons";
import type { Connection, FsListing, SessionMode } from "../types";
import { StatsPanel } from "./StatsPanel";
import { fmtSize } from "../format";

export function Inspector({
  conn,
  sessionId,
  open,
  edit,
}: {
  conn: Connection;
  sessionId: string;
  open: (page: SessionMode) => void;
  edit: (path: string) => void;
}) {
  const [tab, select] = useState<"stats" | "files" | "tunnel">("stats");
  const [dir, go] = useState(".");
  const [listing, set] = useState<FsListing>();
  const [error, warn] = useState("");
  const [revision, bump] = useState(0);
  useEffect(() => {
    if (tab !== "files") return;
    let dead = false;
    set(undefined);
    warn("");
    invoke<FsListing>("sftp_list", { sessionId, path: dir })
      .then((v) => {
        if (!dead) set(v);
      })
      .catch((e) => {
        if (!dead) warn(e.message || String(e));
      });
    return () => {
      dead = true;
    };
  }, [tab, dir, sessionId, revision]);
  return (
    <aside className="inspect">
      <nav>
        {(
          [
            ["stats", "状态"],
            ["files", "文件"],
            ["tunnel", "隧道"],
          ] as const
        ).map(([key, label]) => (
          <button key={key} className={tab === key ? "on" : ""} onClick={() => select(key)}>
            {label}
          </button>
        ))}
      </nav>
      <div className="inspect-content">
        {tab === "stats" && <StatsPanel active compact sessionId={sessionId} />}
        {tab === "files" && (
          <>
            <b>
              {listing?.path || dir}
              <button aria-label="刷新" onClick={() => bump((v) => v + 1)}>
                <IconRefresh size={13} />
              </button>
            </b>
            {error && <p>{error}</p>}
            {listing?.parent && <button onClick={() => go(listing.parent!)}>.. 上级目录</button>}
            {listing?.entries.map((e) => (
              <button key={e.path} onClick={() => (e.kind === "dir" ? go(e.path) : edit(e.path))} title={e.path}>
                {e.kind === "dir" ? <IconFiles size={14} /> : <IconFile size={14} />}
                <span>{e.name}</span>
                {e.kind === "file" && <small>{fmtSize(e.size)}</small>}
              </button>
            ))}
            {listing?.entries.length === 0 && <p>空目录</p>}
          </>
        )}
        {tab === "tunnel" && (
          <>
            {!conn.tunnels?.length ? (
              <p>还没有端口转发规则</p>
            ) : (
              conn.tunnels.map((t) => (
                <button key={t.id} onClick={() => open("tunnel")}>
                  <IconLink size={14} />
                  {t.listenHost}:{t.listenPort}
                </button>
              ))
            )}
          </>
        )}
      </div>
      <button className="inspect-open" onClick={() => open(tab)}>
        {tab === "stats" ? "打开监控中心" : tab === "files" ? "打开双栏文件管理器" : "管理隧道"} →
      </button>
    </aside>
  );
}
