/**
 * No prover module and no key is fetched before a proof starts (spec 8 "Stack" and "Proof mode",
 * 15.2): the provers the devnet gateway registers are stand-ins that import their entry point on
 * the first `prove`, and only that scheme's. The entry points are replaced by modules that count
 * the moment they are imported and made, so nothing real is loaded.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const loaded = vi.hoisted(() => ({
  imported: [] as string[],
  made: [] as string[],
  proved: [] as string[],
}));

function fake(name: string, scheme: number) {
  loaded.imported.push(name);
  return () => {
    loaded.made.push(name);
    return {
      scheme,
      supports: () => true,
      prove: async () => {
        loaded.proved.push(name);
        return new Uint8Array(192);
      },
    };
  };
}

vi.mock("@sudoku-bounty/sdk/provers/arkworks", () => ({ arkworksGroth16: fake("arkworks", 1) }));
vi.mock("@sudoku-bounty/sdk/provers/gnark", () => ({ gnarkGroth16: fake("gnark", 2) }));
vi.mock("@sudoku-bounty/prover-circom", () => ({ circomGroth16: fake("circom", 3) }));

const { devnetProvers } = await import("../../src/chain/devnet/provers.ts");
// What loading the module itself imported: an eager import of a prover shows here.
const importedByTheModule = [...loaded.imported];

const INPUT = {
  boxSide: 2 as const,
  givens: new Uint8Array(16),
  solution: new Uint8Array(16),
  wallet: "11111111111111111111111111111111" as never,
};

beforeEach(() => {
  loaded.imported.length = 0;
  loaded.made.length = 0;
  loaded.proved.length = 0;
});

describe("the provers the devnet gateway registers", () => {
  it("are one for each of the schemes 1, 2 and 3, and importing none of the prover modules to be built", () => {
    expect(importedByTheModule).toEqual([]);
    const provers = devnetProvers();
    expect(provers.map((p) => p.scheme)).toEqual([1, 2, 3]);
    expect(loaded.imported).toEqual([]);
    expect(loaded.made).toEqual([]);
  });

  it("know the board sizes of the SDK's table without loading anything", () => {
    const provers = devnetProvers();
    for (const p of provers)
      for (const side of [2, 3, 4] as const) expect(p.supports(side)).toBe(true);
    expect(loaded.imported).toEqual([]);
    expect(loaded.made).toEqual([]);
  });

  it("import only the prover of the scheme that proves, at its first proof", async () => {
    const provers = devnetProvers();
    const gnark = provers.find((p) => p.scheme === 2);
    expect(gnark).toBeDefined();
    expect(loaded.made).toEqual([]);
    const bytes = await gnark?.prove(INPUT);
    expect(bytes?.length).toBe(192);
    expect(loaded.made).toEqual(["gnark"]);
    expect(loaded.proved).toEqual(["gnark"]);
  });

  it("keep the prover for the next proof of the same scheme: it is made once", async () => {
    const provers = devnetProvers();
    const arkworks = provers.find((p) => p.scheme === 1);
    await arkworks?.prove(INPUT);
    await arkworks?.prove(INPUT);
    expect(loaded.made.filter((n) => n === "arkworks")).toHaveLength(1);
    expect(loaded.proved.filter((n) => n === "arkworks")).toHaveLength(2);
    expect(loaded.made.filter((n) => n !== "arkworks")).toEqual([]);
  });
});
