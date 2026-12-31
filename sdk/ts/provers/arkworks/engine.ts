/**
 * Proves in the thread it runs in: the worker's in a browser, the caller's in
 * Node. The module and the key of a board size are loaded on first use and kept.
 */

import type { BoxSide } from "../../src/board.ts";
import { fetchBytes, fetchPinned, once } from "../shared/files.ts";
import type { Prove } from "../shared/worker.ts";
import init, { Prover } from "./generated/prover.js";
import { PROVING_KEYS } from "./keys.ts";

const loadModule = once(async (url: string) =>
  init({ module_or_path: await fetchBytes(new URL(url)) }),
);

const loadProver = once(async (boxSide: BoxSide) => {
  const [key] = await Promise.all([
    fetchPinned(PROVING_KEYS[boxSide]),
    loadModule(new URL("./generated/prover_bg.wasm", import.meta.url).href),
  ]);
  return new Prover(key);
});

export const prove: Prove = async ({ boxSide, givens, solution, wallet }) => {
  const prover = await loadProver(boxSide);
  const entropy = crypto.getRandomValues(new Uint8Array(32));
  return Uint8Array.from(prover.prove(boxSide, givens, solution, wallet, entropy));
};
