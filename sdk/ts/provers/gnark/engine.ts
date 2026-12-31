/**
 * Proves in the thread it runs in: the worker's in a browser, the caller's in
 * Node. The module and the files of a board size are loaded on first use and kept.
 */

import type { BoxSide } from "../../src/board.ts";
import { fetchBytes, fetchPinned, once } from "../shared/files.ts";
import type { Prove } from "../shared/worker.ts";
import "./generated/wasm_exec.js";
import { FILES } from "./keys.ts";

/** Set by Go's loader, `generated/wasm_exec.js`. */
interface GoRuntime {
  readonly importObject: WebAssembly.Imports;
  run(instance: WebAssembly.Instance): Promise<void>;
}

/** What the module returns (circuits/gnark/cmd/wasm): an answer, or a string that says what failed. */
type GnarkProve = (
  givens: Uint8Array,
  solution: Uint8Array,
  wallet: Uint8Array,
) => Uint8Array | string;

const scope = globalThis as unknown as {
  Go: new () => GoRuntime;
  sudokuBountyGnark: (key: Uint8Array, system: Uint8Array) => GnarkProve | string;
};

interface Loaded {
  readonly module: (url: string) => Promise<typeof scope.sudokuBountyGnark>;
  readonly prover: (boxSide: BoxSide) => Promise<GnarkProve>;
}

/**
 * What is loaded. A Go program that ends, which only a fault in it can cause, does
 * not start again: the next proof then loads everything anew.
 */
let loaded = load();

function load(): Loaded {
  const module = once(startModule);
  return { module, prover: once(startProver) };
}

async function startModule(url: string) {
  const go = new scope.Go();
  const module = await fetchBytes(new URL(url));
  const { instance } = await WebAssembly.instantiate(module, go.importObject);
  // The program sets its function before it first waits, and then runs for good.
  const forget = () => {
    loaded = load();
  };
  go.run(instance).then(forget, forget);
  return scope.sudokuBountyGnark;
}

async function startProver(boxSide: BoxSide): Promise<GnarkProve> {
  const { key, system } = FILES[boxSide];
  const [open, keyBytes, systemBytes] = await Promise.all([
    loaded.module(new URL("./generated/prover.wasm", import.meta.url).href),
    fetchPinned(key),
    fetchPinned(system),
  ]);
  return answer(open(keyBytes, systemBytes));
}

export const prove: Prove = async ({ boxSide, givens, solution, wallet }) => {
  const proveWith = await loaded.prover(boxSide);
  return Uint8Array.from(answer(proveWith(givens, solution, wallet)));
};

function answer<T>(value: T | string | undefined): T {
  // Go gives no answer to a call that ended the program.
  if (value === undefined) throw new Error("The prover stopped.");
  if (typeof value === "string") throw new Error(value);
  return value;
}
