/** The files a prover loads: its module, and keys that are checked against their hashes. */

import { toHex } from "../../src/bytes.ts";

/** A key file, and what it must hash to. */
export interface PinnedFile {
  /** A bundler replaces the literal `new URL(…, import.meta.url)` by the address of the file it ships. */
  readonly url: () => URL;
  /** SHA-256 of the file, in hex. */
  readonly sha256: string;
}

/**
 * Fetches a key and checks its hash. Whoever swaps a proving key can test
 * guesses of the solution against the proofs made with it (spec 15.12), so no
 * other key is used.
 */
export async function fetchPinned(file: PinnedFile): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = await fetchBytes(file.url());
  const hash = toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  if (hash !== file.sha256) {
    throw new Error("The proving key is not the one this SDK was built with.");
  }
  return bytes;
}

/** Node has no `fetch` for files. This way of reading one leaves nothing for a bundler to resolve. */
interface NodeProcess {
  getBuiltinModule(name: "node:fs/promises"): {
    readFile(url: URL): Promise<Uint8Array<ArrayBuffer>>;
  };
}

export async function fetchBytes(url: URL): Promise<Uint8Array<ArrayBuffer>> {
  if (url.protocol === "file:") {
    const { process } = globalThis as unknown as { process: NodeProcess };
    return process.getBuiltinModule("node:fs/promises").readFile(url);
  }
  // Bundlers put small files into the page itself. Fetching such an address needs
  // a permission that a content security policy should not have to give.
  if (url.protocol === "data:") {
    const base64 = url.pathname.slice(url.pathname.indexOf(",") + 1);
    return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url.pathname} could not be loaded (${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Runs `load` once per key and keeps the result. A failed load is tried again by the next call. */
export function once<K, V>(load: (key: K) => Promise<V>): (key: K) => Promise<V> {
  const loaded = new Map<K, Promise<V>>();
  return (key) => {
    let value = loaded.get(key);
    if (value === undefined) {
      value = load(key);
      loaded.set(key, value);
      value.catch(() => loaded.delete(key));
    }
    return value;
  };
}
