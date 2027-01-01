/**
 * Proves in the thread it runs in: the worker's in a browser, the caller's in
 * Node. The module is loaded on first use and kept.
 */

import { fetchBytes, once } from "../shared/files.ts";
import type { Prove } from "../shared/worker.ts";
import init, { prove as proveStark } from "./generated/prover.js";

const loadModule = once(async (url: string) =>
  init({ module_or_path: await fetchBytes(new URL(url)) }),
);

export const prove: Prove = async ({ boxSide, givens, solution, wallet }) => {
  if (boxSide !== 2) throw new Error("This prover proves 4x4 boards only.");
  await loadModule(new URL("./generated/prover_bg.wasm", import.meta.url).href);
  const entropy = crypto.getRandomValues(new Uint8Array(32));
  return Uint8Array.from(proveStark(givens, solution, wallet, entropy));
};
