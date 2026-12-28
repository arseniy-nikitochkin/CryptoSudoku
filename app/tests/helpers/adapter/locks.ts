/**
 * A stand-in for `navigator.locks`, which happy-dom lacks: exclusive locks by
 * name, a queue for those that wait, `ifAvailable` and `signal`. One instance
 * serves every gateway of a test, as a browser's lock manager serves the tabs
 * of an origin.
 */

import { vi } from "vitest";

interface Options {
  ifAvailable?: boolean;
  signal?: AbortSignal;
}
type Callback<T> = (lock: { name: string; mode: "exclusive" } | null) => T | Promise<T>;

export function stubWebLocks() {
  const held = new Set<string>();
  const queues = new Map<string, Array<() => void>>();
  const manager = {
    request<T>(name: string, a: Options | Callback<T>, b?: Callback<T>): Promise<T> {
      const options: Options = typeof a === "function" ? {} : a;
      const callback = (typeof a === "function" ? a : b) as Callback<T>;
      return new Promise<T>((resolve, reject) => {
        const run = async () => {
          held.add(name);
          try {
            resolve(await callback({ name, mode: "exclusive" }));
          } catch (error) {
            reject(error);
          } finally {
            held.delete(name);
            queues.get(name)?.shift()?.();
          }
        };
        if (!held.has(name)) {
          void run();
          return;
        }
        if (options.ifAvailable) {
          Promise.resolve(callback(null)).then(resolve, reject);
          return;
        }
        const queue = queues.get(name) ?? [];
        queues.set(name, queue);
        queue.push(run);
        options.signal?.addEventListener("abort", () => {
          const at = queue.indexOf(run);
          if (at >= 0) queue.splice(at, 1);
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    },
  };
  vi.stubGlobal("navigator", { ...globalThis.navigator, locks: manager });
  return { manager, held };
}
