/**
 * Time for the show: the person's reduced-motion setting, and a frame loop
 * that runs only while something moves. Both are effects: render reads no
 * clock and no window, so the server and the browser draw the same frame.
 */

import { useEffect, useRef, useSyncExternalStore } from "react";

const QUERY = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const list = window.matchMedia(QUERY);
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}

function read(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(QUERY).matches
  );
}

/** True when the person asked for reduced motion. False on the server. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}

/**
 * Calls `onFrame` with the milliseconds since the previous frame, once per
 * animation frame, while `running` is true. Long gaps, such as a hidden tab,
 * are cut to 100 ms so the show does not jump.
 */
export function useFrames(running: boolean, onFrame: (ms: number) => void): void {
  const callback = useRef(onFrame);
  useEffect(() => {
    callback.current = onFrame;
  });
  useEffect(() => {
    if (!running || typeof window === "undefined") return;
    let last = performance.now();
    let id = window.requestAnimationFrame(function frame(at) {
      const ms = Math.min(100, Math.max(0, at - last));
      last = at;
      callback.current(ms);
      id = window.requestAnimationFrame(frame);
    });
    return () => window.cancelAnimationFrame(id);
  }, [running]);
}
