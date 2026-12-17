import { listen, type UnlistenFn } from "@tauri-apps/api/event";
type End = string | number | null;
type Stream = {
  stops: UnlistenFn[];
  pending: string[];
  size: number;
  ended?: End;
  data?: (text: string) => void;
  close?: (reason: End) => void;
};
const streams = new Map<string, Stream>();
// Install both listeners before the backend can start producing data, including during MFA.
export async function prepare(id: string, kind: "ssh" | "pty") {
  const stream: Stream = { stops: [], pending: [], size: 0 };
  streams.set(id, stream);
  const keep = (fn: UnlistenFn) => {
    if (streams.get(id) === stream) stream.stops.push(fn);
    else fn();
  };
  try {
    await Promise.all([
      listen<string>(kind + "://data/" + id, ({ payload }) => {
        if (stream.data) {
          stream.data(payload);
          return;
        }
        stream.pending.push(payload);
        stream.size += payload.length;
        while (stream.size > 2097152 && stream.pending.length > 1) stream.size -= stream.pending.shift()!.length;
      }).then(keep),
      listen<End>(kind + (kind === "pty" ? "://exit/" : "://close/") + id, ({ payload }) => {
        stream.ended = payload;
        stream.close?.(payload);
      }).then(keep),
    ]);
  } catch (e) {
    release(id);
    throw e;
  }
  if (!streams.has(id)) throw new Error("会话已关闭");
}
export function readStream(id: string, fn: (text: string) => void) {
  const s = streams.get(id);
  if (s) {
    s.data = fn;
    s.pending.forEach(fn);
    s.pending = [];
    s.size = 0;
  }
  return () => {
    if (s?.data === fn) delete s.data;
  };
}
export function onEnd(id: string, fn: (reason: End) => void) {
  const s = streams.get(id);
  if (s) {
    s.close = fn;
    if (s.ended !== undefined) fn(s.ended);
  }
  return () => {
    if (s?.close === fn) delete s.close;
  };
}
export function release(id: string) {
  const s = streams.get(id);
  streams.delete(id);
  s?.stops.forEach((fn) => fn());
}
