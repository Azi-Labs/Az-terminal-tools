import { useSyncExternalStore } from "react";
import type { XferTask } from "./transfer";
export interface Jobs {
  paused: boolean;
  toggle: () => void;
  id: string;
  tasks: XferTask[];
  bytes: number;
  total: number;
  cancel: () => void;
  retry: () => void;
  clear: () => void;
}
const listeners = new Set<() => void>();
let groups: Jobs[] = [];
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function reportJobs(id: string, state?: Jobs) {
  groups = groups.filter((g) => g.id !== id);
  if (state?.tasks.length) groups.push(state);
  listeners.forEach((fn) => fn());
}
export const pending = (t: XferTask) => t.status === "wait" || t.status === "run";
export function busy(id?: string) {
  return groups.some((g) => (!id || g.id === id) && g.tasks.some(pending));
}
export function useJobs() {
  return useSyncExternalStore(subscribe, () => groups);
}
