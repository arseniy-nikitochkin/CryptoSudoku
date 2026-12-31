/** Loads a prover that is a Go program compiled to WebAssembly, and its files. */

import type { BoxSide } from "../../src/board.ts";
import { fetchBytes, fetchPinned, once, type PinnedFile } from "./files.ts";
import type { Prove } from "./worker.ts";

/** Set by Go's loader, `wasm_exec.js`, which the engine of each prover imports. */
interface GoRuntime {
  readonly importObject: WebAssembly.Imports;
  run(instance: WebAssembly.Instance): Promise<void>;
}

/** What a module returns (circuits/gnark/cmd): an answer, or a string that says what failed. */
type GoProve = (
  givens: Uint8Array,
  solution: Uint8Array,
  wallet: Uint8Array,
) => Uint8Array | string;
type GoOpen = (key: Uint8Array, system: Uint8Array) => GoProve | string;

/** The files of one board size. */
export interface GoFiles {
  readonly key: PinnedFile;
  readonly system: PinnedFile;
}

interface Loaded {
  readonly module: (url: string) => Promise<GoOpen>;
  readonly prover: (boxSide: BoxSide) => Promise<GoProve>;
}

/**
 * The prove function of a Go module. The module and the files of a board size are
 * loaded on first use and kept.
 *
 * @param name The global function that the module sets.
 * @param url The module.
 * @param files The files of each board size the scheme has.
 */
export function goProver(
  name: string,
  url: () => URL,
  files: Readonly<Partial<Record<BoxSide, GoFiles>>>,
): Prove {
  // A Go program that ends, which only a fault in it can cause, does not start
  // again: the next proof then loads everything anew.
  let loaded = load();

  function load(): Loaded {
    return { module: once(startModule), prover: once(startProver) };
  }

  async function startModule(address: string): Promise<GoOpen> {
    const scope = globalThis as unknown as { Go: new () => GoRuntime } & Record<string, GoOpen>;
    const go = new scope.Go();
    const module = await fetchBytes(new URL(address));
    const { instance } = await WebAssembly.instantiate(module, go.importObject);
    // The program sets its function before it first waits, and then runs for good.
    const forget = () => {
      loaded = load();
    };
    go.run(instance).then(forget, forget);
    return scope[name] as GoOpen;
  }

  async function startProver(boxSide: BoxSide): Promise<GoProve> {
    const file = files[boxSide];
    if (file === undefined) throw new Error("The prover has no key for this board size.");
    const [open, key, system] = await Promise.all([
      loaded.module(url().href),
      fetchPinned(file.key),
      fetchPinned(file.system),
    ]);
    return answer(open(key, system));
  }

  return async ({ boxSide, givens, solution, wallet }) => {
    const proveWith = await loaded.prover(boxSide);
    return Uint8Array.from(answer(proveWith(givens, solution, wallet)));
  };
}

function answer<T>(value: T | string | undefined): T {
  // Go gives no answer to a call that ended the program.
  if (value === undefined) throw new Error("The prover stopped.");
  if (typeof value === "string") throw new Error(value);
  return value;
}
