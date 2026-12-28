/**
 * Locks shared by the tabs of this browser (spec 8): one commit at a time per
 * signer and bounty ("sends no other from any tab of this browser"), and one
 * simulated transaction at a time on the shared simulated world.
 *
 * They use Web Locks where the browser has them. A Web Lock is granted
 * atomically across every tab of the origin, and the browser releases it when
 * the tab that holds it closes or crashes, so a closed tab never leaves a
 * commit marked as pending, as a marker in `localStorage` could: storage has no
 * atomic test-and-set, and a marker outlives a crashed tab. Without Web Locks
 * (an old browser, or a test environment) a lock holds within this page only.
 */

type Locks = Pick<LockManager, "request">;

function lockManager(): Locks | null {
  try {
    const nav = (globalThis as { navigator?: { locks?: Locks | null } }).navigator;
    return nav?.locks ?? null;
  } catch {
    return null;
  }
}

/** Names held in this page, when the browser has no Web Locks. */
const heldInPage = new Set<string>();

/**
 * Runs `fn` while holding the lock `name`. When any tab already holds it, it
 * throws `refused()` at once and never waits: a refused action is not queued.
 * The lock is released when `fn` settles.
 */
export async function withLockIfFree<T>(
  name: string,
  fn: () => Promise<T>,
  refused: () => Error,
): Promise<T> {
  const locks = lockManager();
  if (!locks) {
    if (heldInPage.has(name)) throw refused();
    heldInPage.add(name);
    try {
      return await fn();
    } finally {
      heldInPage.delete(name);
    }
  }
  // `ifAvailable`: the callback gets null instead of waiting while the lock is held, in this tab too.
  return locks.request(name, { ifAvailable: true }, async (lock) => {
    if (!lock) throw refused();
    return fn();
  });
}

/**
 * Runs `fn` while holding the lock `name`, after every earlier holder in any
 * tab has released it. Without Web Locks it runs `fn` at once, synchronously,
 * so that a caller in this page sees its effects as soon as it returns.
 */
export function withLock<T>(name: string, fn: () => T | Promise<T>): Promise<T> {
  const locks = lockManager();
  if (!locks) {
    try {
      return Promise.resolve(fn());
    } catch (error) {
      return Promise.reject(error);
    }
  }
  return locks.request(name, async () => fn());
}
