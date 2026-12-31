/** Proves in the thread it runs in: the worker's in a browser, the caller's in Node. */

import "./generated/wasm_exec.js";
import { goProver } from "../shared/go.ts";
import { FILES } from "./keys.ts";

export const prove = goProver(
  "sudokuBountyGnark",
  () => new URL("./generated/prover.wasm", import.meta.url),
  FILES,
);
