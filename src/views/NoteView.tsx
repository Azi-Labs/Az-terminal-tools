import { useEffect, useState } from "react";
import { IconTrash } from "../components/icons";
import { fmtWhen } from "../format";
import type { Note } from "../types";

interface NoteViewProps {
  note: Note;
  dirty: (value: boolean) => void;
  onChange: (note: Note) => void;
  onDelete: (note: Note) => void;
}

/**
 * 备忘录编辑器：敲完就存，不用点保存。
 * 由 App 用 key={note.id} 挂载，切笔记直接重挂，省掉同步逻辑。
 */
export function NoteView({ dirty, note, onChange, onDelete }: NoteViewProps) {
  const [title, setTitle] = useState(note.title);
  const [body, setBody] = useState(note.body);
  const [savedAt, setSavedAt] = useState(note.updatedAt);
  const [failed, setFailed] = useState(false);
  const pending = title !== note.title || body !== note.body;
  const save = () => {
    try {
      const now = Date.now();
      onChange({ ...note, title, body, updatedAt: now });
      setSavedAt(now);
      setFailed(false);
      dirty(false);
    } catch {
      setFailed(true);
      dirty(true);
    }
  };
  useEffect(() => {
    dirty(pending);
    if (!pending) return;
    const timer = setTimeout(save, 400);
    return () => clearTimeout(timer);
  }, [title, body, pending]);

  return (
    <div className="note-view">
      <div className="note-head">
        <input className="note-title" value={title} placeholder="无题" onChange={(e) => setTitle(e.target.value)} />
        {pending ? (
          <button className="btn-ghost" onClick={save}>
            {failed ? "保存失败，重试" : "立即保存"}
          </button>
        ) : (
          <span className="note-saved">{fmtWhen(savedAt)}存过</span>
        )}
        <button className="icon-btn sm" type="button" onClick={() => onDelete(note)} aria-label="删除备忘">
          <IconTrash size={15} />
        </button>
      </div>
      <textarea
        className="note-body"
        value={body}
        placeholder="随便写。这台机器之外没人看得见。"
        spellCheck={false}
        onChange={(e) => setBody(e.target.value)}
      />
    </div>
  );
}
