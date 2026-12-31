// What a prover loads and when (spec 7.5 "Provers", 15.12, 15.14): nothing before the first proof;
// the module and the key of a board size on first use and kept; a key file or constraint system whose
// SHA-256 is not the pinned one is refused before proving; a failed load is tried again by the next
// call. The files are served to the loader through `process.getBuiltinModule("node:fs/promises")`,
// which is how it reads a `file:` address, so the source is not touched; each test gets fresh copies
// of the prover's modules, and with them a fresh cache.

import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SolutionProver } from "../../src/index.ts";
import { givens, solution } from "../support/svm/boards.ts";

const WALLET = "11111111111111111111111111111112" as never;
const input = (boxSide: 2 | 3 | 4 = 2) => ({
  boxSide,
  givens: givens(boxSide),
  solution: solution(boxSide),
  wallet: WALLET,
});

type FileHook = (name: string, bytes: Uint8Array) => Uint8Array | Promise<Uint8Array>;

interface Setup {
  /** Names of the files read, in order. */
  reads: string[];
  hook: FileHook | null;
  /** Failures to throw for the next reads of a file name. */
  failures: Map<string, Error>;
  /** What the module's prove and load functions were asked. */
  calls: string[];
}

let setup: Setup;
let fetches: string[];

const flip = (bytes: Uint8Array, at: number) =>
  Uint8Array.from(bytes, (v, i) => (i === at ? v ^ 1 : v));

beforeEach(() => {
  setup = { reads: [], hook: null, failures: new Map(), calls: [] };
  fetches = [];
  const real = process.getBuiltinModule("node:fs/promises");
  const original = process.getBuiltinModule.bind(process);
  vi.spyOn(process, "getBuiltinModule").mockImplementation(((name: string) => {
    if (name !== "node:fs/promises") return original(name as never);
    return {
      ...real,
      async readFile(url: URL) {
        const name = basename(fileURLToPath(url));
        setup.reads.push(name);
        const failure = setup.failures.get(name);
        if (failure !== undefined) {
          setup.failures.delete(name);
          throw failure;
        }
        const bytes = new Uint8Array(await real.readFile(url));
        return setup.hook === null ? bytes : setup.hook(name, bytes);
      },
    };
  }) as never);
  vi.stubGlobal("fetch", (url: unknown) => {
    fetches.push(String(url));
    throw new Error("fetch must not be used for a file address");
  });
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(globalThis, "sudokuBountyGnark");
  Reflect.deleteProperty(globalThis, "Go");
});

// ------------------------------------------------------ the two provers, spied on

interface Rig {
  name: string;
  /** The files of a board size, key first. */
  files: (boxSide: 2 | 3 | 4) => string[];
  module: string;
  make: () => Promise<SolutionProver>;
  /** Names of the calls that reach the compiled prover, in order. */
  proverCalls: () => string[];
}

async function arkworksRig(): Promise<Rig> {
  const generated = await import("../../provers/arkworks/generated/prover.js");
  const proveSpy = vi.spyOn(generated.Prover.prototype, "prove");
  return {
    name: "arkworks",
    module: "prover_bg.wasm",
    files: (side) => [`${side * side}x${side * side}.pk`],
    async make() {
      const { arkworksGroth16 } = await import("../../provers/arkworks/index.ts");
      return arkworksGroth16({ worker: false });
    },
    proverCalls: () => proveSpy.mock.calls.map(() => "prove"),
  };
}

async function gnarkRig(): Promise<Rig> {
  let real: ((key: Uint8Array, system: Uint8Array) => unknown) | undefined;
  const calls: string[] = [];
  const spy = (key: Uint8Array, system: Uint8Array) => {
    calls.push("load");
    const prove = (real as (k: Uint8Array, s: Uint8Array) => unknown)(key, system);
    if (typeof prove !== "function") return prove;
    return (...args: unknown[]) => {
      calls.push("prove");
      return (prove as (...a: unknown[]) => unknown)(...args);
    };
  };
  // The compiled program sets this function; the engine reads it back through here.
  Object.defineProperty(globalThis, "sudokuBountyGnark", {
    configurable: true,
    get: () => (real === undefined ? undefined : spy),
    set: (value) => {
      real = value;
    },
  });
  return {
    name: "gnark",
    module: "prover.wasm",
    files: (side) => [`${side * side}x${side * side}.pk`, `${side * side}x${side * side}.r1cs`],
    async make() {
      const { gnarkGroth16 } = await import("../../provers/gnark/index.ts");
      return gnarkGroth16({ worker: false });
    },
    proverCalls: () => calls,
  };
}

for (const rigOf of [arkworksRig, gnarkRig]) {
  // The name is needed before the rig exists: both are known.
  const label = rigOf === arkworksRig ? "arkworks" : "gnark";
  describe(label, () => {
    it("nothing is loaded before the first proof: creating the prover, asking supports and importing its entry point read no file and make no request", async () => {
      const rig = await rigOf();
      const prover = await rig.make();
      prover.supports(2);
      prover.supports(4);
      expect(setup.reads).toEqual([]);
      expect(fetches).toEqual([]);
      expect(rig.proverCalls()).toEqual([]);
      // The Go loader is not even imported.
      if (label === "gnark") expect("Go" in globalThis).toBe(false);
    });

    it("the first proof reads the module and the files of its board size; the second reads nothing; another board size reads only its own files", async () => {
      const rig = await rigOf();
      const prover = await rig.make();
      const first = await prover.prove(input(2));
      expect(first).toHaveLength(192);
      expect([...setup.reads].sort()).toEqual([rig.module, ...rig.files(2)].sort());
      const after = setup.reads.length;
      await prover.prove(input(2));
      expect(setup.reads).toHaveLength(after);
      await prover.prove(input(3));
      expect(setup.reads.slice(after).sort()).toEqual(rig.files(3).sort());
      expect(fetches).toEqual([]);
    }, 120_000);

    it("two proofs started together load the files once", async () => {
      const rig = await rigOf();
      const prover = await rig.make();
      await Promise.all([prover.prove(input(2)), prover.prove(input(2))]);
      expect(setup.reads.filter((n) => rig.files(2).includes(n))).toHaveLength(rig.files(2).length);
      expect(setup.reads.filter((n) => n === rig.module)).toHaveLength(1);
    });

    // Every pinned file: the key, and for gnark the constraint system too.
    const files = label === "arkworks" ? [0] : [0, 1];
    for (const index of files) {
      const alterations: [string, (bytes: Uint8Array) => Uint8Array][] = [
        ["a byte changed at the start", (b) => flip(b, 0)],
        ["a byte changed in the middle", (b) => flip(b, b.length >> 1)],
        ["a byte changed at the end", (b) => flip(b, b.length - 1)],
        ["a byte appended", (b) => Uint8Array.from([...b, 0])],
        ["the last byte cut off", (b) => b.slice(0, b.length - 1)],
        ["emptied", () => new Uint8Array(0)],
      ];
      for (const [what, change] of alterations) {
        it(`refuses file ${index === 0 ? "the key" : "the constraint system"} with ${what}, before proving`, async () => {
          const rig = await rigOf();
          const target = rig.files(2)[index] as string;
          setup.hook = (name, bytes) => (name === target ? change(bytes) : bytes);
          const prover = await rig.make();
          const error = await prover.prove(input(2)).then(
            () => null,
            (caught: unknown) => caught as Error,
          );
          expect(error).toBeInstanceOf(Error);
          expect(error?.message).toContain("not the one this SDK was built with");
          // The compiled prover was never asked to prove, or to read the file.
          expect(rig.proverCalls()).not.toContain("prove");
          if (label === "gnark") expect(rig.proverCalls()).not.toContain("load");
        }, 60_000);
      }
    }

    it("refuses the key of another board size served in place of this one's", async () => {
      const rig = await rigOf();
      const [target] = rig.files(2);
      const other = await import("node:fs/promises").then((fs) =>
        fs.readFile(
          fileURLToPath(new URL(`../../../../circuits/${label}/keys/9x9.pk`, import.meta.url)),
        ),
      );
      setup.hook = (name, bytes) => (name === target ? new Uint8Array(other) : bytes);
      const prover = await rig.make();
      await expect(prover.prove(input(2))).rejects.toThrow("not the one this SDK was built with");
      expect(rig.proverCalls()).not.toContain("prove");
    }, 60_000);

    it("a load that failed is tried again by the next call: the altered file is refused once, then the right one is read and proves", async () => {
      const rig = await rigOf();
      const target = rig.files(2)[0] as string;
      let altered = true;
      setup.hook = (name, bytes) => (name === target && altered ? flip(bytes, 3) : bytes);
      const prover = await rig.make();
      await expect(prover.prove(input(2))).rejects.toThrow("not the one this SDK was built with");
      const failedReads = setup.reads.filter((n) => n === target).length;
      expect(failedReads).toBe(1);
      altered = false;
      const proof = await prover.prove(input(2));
      expect(proof).toHaveLength(192);
      expect(setup.reads.filter((n) => n === target).length).toBe(2);
      // And now it is kept.
      await prover.prove(input(2));
      expect(setup.reads.filter((n) => n === target).length).toBe(2);
    }, 60_000);

    it("a file that could not be read is an error of that call, and the next call reads it again", async () => {
      const rig = await rigOf();
      const target = rig.files(2)[0] as string;
      setup.failures.set(target, new Error("EIO: the disk failed"));
      const prover = await rig.make();
      await expect(prover.prove(input(2))).rejects.toThrow("EIO: the disk failed");
      expect(await prover.prove(input(2))).toHaveLength(192);
      expect(setup.reads.filter((n) => n === target)).toHaveLength(2);
    }, 60_000);

    it("a module that could not be read is an error of that call, and the next call reads it again", async () => {
      const rig = await rigOf();
      setup.failures.set(rig.module, new Error("ENOENT: the module is missing"));
      const prover = await rig.make();
      await expect(prover.prove(input(2))).rejects.toThrow("ENOENT: the module is missing");
      expect(await prover.prove(input(2))).toHaveLength(192);
      expect(setup.reads.filter((n) => n === rig.module)).toHaveLength(2);
    }, 60_000);
  });
}
