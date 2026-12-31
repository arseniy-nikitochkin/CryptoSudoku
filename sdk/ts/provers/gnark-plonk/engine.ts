/** Proves in the thread it runs in: the worker's in a browser, the caller's in Node. */

// Go's loader is the same file for every module of one compiler version.
import "../gnark/generated/wasm_exec.js";
import { goProver } from "../shared/go.ts";
import { FILES } from "./keys.ts";

export const prove = goProver(
  "sudokuBountyPlonk",
  () => new URL("./generated/prover.wasm", import.meta.url),
  FILES,
);
