/**
 * Without a secure source of randomness nothing is proved (spec 15.15 "Randomness"):
 * snarkjs would seed its generator from `Math.random`, and proofs whose randomness can be
 * guessed can be forged from. The prover refuses with an error, and loads no file first.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { prove } from "../src/engine.ts";
import { givensOf, solution, walletBytes } from "./support/board.ts";

const statement = () => {
  const cells = solution(2);
  return {
    boxSide: 2 as const,
    givens: Uint8Array.from(givensOf(cells)),
    solution: Uint8Array.from(cells),
    wallet: Uint8Array.from(walletBytes()),
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The ways this thread can read a file the prover needs: Node's file module and `fetch`. */
function watchLoads() {
  const modules: string[] = [];
  const real = process.getBuiltinModule.bind(process);
  vi.spyOn(process, "getBuiltinModule").mockImplementation(((name: string) => {
    modules.push(name);
    return real(name as never);
  }) as never);
  const fetched = vi.spyOn(globalThis, "fetch");
  return {
    files: () => modules.filter((name) => name === "node:fs/promises" || name === "fs/promises"),
    fetched,
  };
}

describe("the prover without a secure source of randomness", () => {
  it.each([
    ["no crypto object", undefined],
    ["a crypto object without getRandomValues", {}],
    ["a getRandomValues that is not a function", { getRandomValues: 1 }],
  ])("refuses with an error and loads no file: %s", async (_name, replacement) => {
    const loads = watchLoads();
    vi.stubGlobal("crypto", replacement);
    await expect(prove(statement())).rejects.toThrow(/no secure source of randomness/i);
    expect(loads.files(), "a file was read").toEqual([]);
    expect(loads.fetched, "something was fetched").not.toHaveBeenCalled();
  });

  it("proves when the source is there, and then the files are read (the watch sees them)", async () => {
    const loads = watchLoads();
    const proof = await prove(statement());
    expect(proof.length).toBe(192);
    expect(loads.files().length, "the watch sees no file read").toBeGreaterThan(0);
  });
});
