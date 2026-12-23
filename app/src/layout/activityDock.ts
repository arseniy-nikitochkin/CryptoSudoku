import { useSyncExternalStore } from "react";

/**
 * State of the activity dock, the region that holds the narrator and the
 * transaction view.
 * - "open": the full panel. A side column on desktop, a tall bottom sheet on phones.
 * - "peek": one line of the latest activity, above the content's bottom edge.
 * - "closed": only a launcher button.
 */
export type DockState = "open" | "peek" | "closed";

const listeners = new Set<() => void>();
let state: DockState = "closed";

function emit() {
  for (const listener of listeners) listener();
}

/**
 * The dock's store, usable outside React. Chain code calls `activityDock.peek()`
 * when an action starts and `activityDock.open()` when the user should watch it.
 * The server always renders "closed".
 */
export const activityDock = {
  getState: (): DockState => state,
  setState(next: DockState): void {
    if (next === state) return;
    state = next;
    emit();
  },
  open(): void {
    activityDock.setState("open");
  },
  peek(): void {
    activityDock.setState("peek");
  },
  close(): void {
    activityDock.setState("closed");
  },
  /** Open when not open; otherwise back to peek. */
  toggle(): void {
    activityDock.setState(state === "open" ? "peek" : "open");
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

const serverState = (): DockState => "closed";

/** The dock's state and its actions, for components. */
export function useActivityDock() {
  const current = useSyncExternalStore(activityDock.subscribe, activityDock.getState, serverState);
  return {
    state: current,
    open: activityDock.open,
    peek: activityDock.peek,
    close: activityDock.close,
    toggle: activityDock.toggle,
  };
}
