/**
 * A small in-memory IndexedDB, because happy-dom has none and no package for it
 * is a dependency. It implements only what the devnet demo key uses
 * (`open`, `createObjectStore`, `transaction`, `get`, `add`, `delete`), with
 * the behaviours the key's rules rest on:
 *
 * - values are structured-cloned on the way in and out, as IndexedDB does, so a
 *   `CryptoKey` keeps its `extractable` flag and nothing else is shared;
 * - transactions run one at a time, in the order they were opened, so two
 *   tabs' read-write transactions never interleave;
 * - `add` on a key that exists fails the request with a ConstraintError and
 *   aborts the transaction, as the real one does.
 *
 * The data lives in the object returned by `createFakeIdb`, which a test keeps
 * across `vi.resetModules()` to stand for a page reload.
 */

import { vi } from "vitest";

type Req<T> = {
  result: T | undefined;
  error: Error | null;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
};

export interface FakeIdb {
  /** Object stores by database name, then store name, then record key. */
  readonly data: Map<string, Map<string, Map<string, unknown>>>;
  /** While true, `open` fails like a browser that refuses IndexedDB. */
  refuse: boolean;
  /** How many transactions have run, by mode. */
  readonly transactions: { readonly: number; readwrite: number };
  install(): void;
  uninstall(): void;
}

const macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export function createFakeIdb(): FakeIdb {
  const data: FakeIdb["data"] = new Map();
  // One chain for every transaction: each starts when the one before it is complete.
  let chain: Promise<void> = Promise.resolve();
  const fake: FakeIdb = {
    data,
    refuse: false,
    transactions: { readonly: 0, readwrite: 0 },
    install() {
      vi.stubGlobal("indexedDB", { open });
    },
    uninstall() {
      vi.unstubAllGlobals();
    },
  };

  function request<T>(): Req<T> {
    return { result: undefined, error: null, onsuccess: null, onerror: null };
  }

  function open(name: string, _version?: number) {
    const req = request<unknown>() as Req<unknown> & {
      onupgradeneeded: (() => void) | null;
      onblocked: (() => void) | null;
    };
    req.onupgradeneeded = null;
    req.onblocked = null;
    void (async () => {
      await macrotask();
      if (fake.refuse) {
        req.error = new DOMException("The operation is insecure.", "SecurityError");
        req.onerror?.();
        return;
      }
      const isNew = !data.has(name);
      if (isNew) data.set(name, new Map());
      const stores = data.get(name) as Map<string, Map<string, unknown>>;
      const db = {
        objectStoreNames: { contains: (store: string) => stores.has(store) },
        createObjectStore(store: string) {
          stores.set(store, new Map());
        },
        close() {},
        transaction(store: string, mode: "readonly" | "readwrite") {
          return transaction(stores, store, mode);
        },
      };
      req.result = db;
      if (isNew) req.onupgradeneeded?.();
      req.onsuccess?.();
    })();
    return req;
  }

  function transaction(
    stores: Map<string, Map<string, unknown>>,
    storeName: string,
    mode: "readonly" | "readwrite",
  ) {
    const tx = {
      error: null as Error | null,
      oncomplete: null as (() => void) | null,
      onerror: null as (() => void) | null,
      onabort: null as (() => void) | null,
      objectStore: (_name: string) => store,
    };
    const queue: Array<() => void> = [];
    let aborted = false;
    const records = stores.get(storeName) as Map<string, unknown>;

    const enqueue = <T>(work: (req: Req<T>) => void): Req<T> => {
      const req = request<T>();
      queue.push(() => work(req));
      return req;
    };
    const store = {
      get: (key: string) =>
        enqueue<unknown>((req) => {
          req.result = records.has(key) ? structuredClone(records.get(key)) : undefined;
          req.onsuccess?.();
        }),
      add: (value: unknown, key: string) =>
        enqueue<string>((req) => {
          if (mode !== "readwrite") throw new Error("read-only transaction");
          if (records.has(key)) {
            req.error = new DOMException("Key already exists.", "ConstraintError");
            req.onerror?.();
            aborted = true;
            tx.error = req.error;
            return;
          }
          records.set(key, structuredClone(value));
          req.result = key;
          req.onsuccess?.();
        }),
      delete: (key: string) =>
        enqueue<undefined>((req) => {
          if (mode !== "readwrite") throw new Error("read-only transaction");
          records.delete(key);
          req.onsuccess?.();
        }),
    };

    const previous = chain;
    chain = (async () => {
      await previous;
      await macrotask();
      fake.transactions[mode] += 1;
      // Run requests as they come, including those a success handler adds.
      let idle = 0;
      while (idle < 2 && !aborted) {
        const next = queue.shift();
        if (next) {
          idle = 0;
          next();
        } else {
          idle += 1;
        }
        await macrotask();
      }
      if (aborted) tx.onabort?.();
      else tx.oncomplete?.();
    })();
    return tx;
  }

  return fake;
}
