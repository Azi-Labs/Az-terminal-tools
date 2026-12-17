import { useState } from "react";
import { checkProfile } from "../profile";
import type { Connection } from "../types";
export function TestConnection({
  draft,
  previous,
  typed,
  disabled,
}: {
  draft: Connection;
  previous?: Connection | null;
  typed?: string;
  disabled?: boolean;
}) {
  const [testing, start] = useState(false);
  const [message, set] = useState("");
  const check = async () => {
    start(true);
    set("");
    try {
      await checkProfile(draft, previous, typed);
      set("连接成功");
    } catch (e) {
      set(e && typeof e === "object" && "message" in e ? String(e.message) : String(e));
    } finally {
      start(false);
    }
  };
  return (
    <>
      <button type="button" className="studio-btn" disabled={disabled || testing} onClick={() => void check()}>
        {testing ? "测试中…" : "测试连接"}
      </button>
      {message && (
        <span className="check-feedback" role="status">
          {message}
        </span>
      )}
    </>
  );
}
