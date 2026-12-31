// The committed arkworks module must be the build of the current circuit crate (spec 7.5, 15.12).
// With the same statement and the same entropy the native prover and the module give the same
// bytes, so `circuits/vectors/proofs.json`, which the native prover wrote and which a Rust test
// (`circuits/arkworks/tests/proof_vectors.rs`) checks against the native prover, is checked here
// against the module. The module's `Prover` is called directly, because the engine draws its own
// entropy. gnark draws its own randomness from `crypto/rand` and has no entropy argument, so there
// is no such check for the gnark module: a stale gnark module is caught by the hashes of its keys
// and by the proofs the program accepts (`provers.test.ts`), not by byte equality.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import init, { Prover } from "../../provers/arkworks/generated/prover.js";
import { PROVING_KEYS } from "../../provers/arkworks/keys.ts";

interface Vector {
  name: string;
  box_side: 2 | 3 | 4;
  givens: number[];
  solution: number[];
  wallet: string;
  entropy: string;
  proof: string;
}

const file = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const hexBytes = (text: string) =>
  Uint8Array.from(text.match(/../g) ?? [], (h) => Number.parseInt(h, 16));
const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const vectors: Vector[] = JSON.parse(
  readFileSync(file("../../../../circuits/vectors/proofs.json"), "utf8"),
).vectors;

describe("the committed arkworks module against the native prover's proofs", () => {
  it("the vector file has one statement per board size, with a 192-byte proof each", () => {
    expect(vectors.map((v) => v.box_side)).toEqual([2, 3, 4]);
    for (const v of vectors) {
      const cells = v.box_side ** 4;
      expect(v.givens).toHaveLength(cells);
      expect(v.solution).toHaveLength(cells);
      expect(hexBytes(v.wallet)).toHaveLength(32);
      expect(hexBytes(v.entropy)).toHaveLength(32);
      expect(hexBytes(v.proof)).toHaveLength(192);
    }
    expect(new Set(vectors.map((v) => v.proof)).size).toBe(3);
  });

  it("the module, called with a vector's statement and entropy, gives exactly its proof", async () => {
    await init({
      module_or_path: readFileSync(file("../../provers/arkworks/generated/prover_bg.wasm")),
    });
    for (const v of vectors) {
      const key = new Uint8Array(readFileSync(fileURLToPath(PROVING_KEYS[v.box_side].url())));
      const prover = new Prover(key);
      const proof = prover.prove(
        v.box_side,
        Uint8Array.from(v.givens),
        Uint8Array.from(v.solution),
        hexBytes(v.wallet),
        hexBytes(v.entropy),
      );
      expect(toHex(proof), `${v.name}: the module is stale, or the vectors are`).toBe(v.proof);
      prover.free();
    }
  }, 120_000);

  it("another entropy, another wallet or another given gives another proof: the vectors are not satisfied by a constant", async () => {
    await init({
      module_or_path: readFileSync(file("../../provers/arkworks/generated/prover_bg.wasm")),
    });
    const [v] = vectors;
    if (v === undefined) throw new Error("no vectors");
    const key = new Uint8Array(readFileSync(fileURLToPath(PROVING_KEYS[v.box_side].url())));
    const prover = new Prover(key);
    const make = (changes: Partial<{ entropy: string; wallet: string; givens: number[] }>) =>
      toHex(
        prover.prove(
          v.box_side,
          Uint8Array.from(changes.givens ?? v.givens),
          Uint8Array.from(v.solution),
          hexBytes(changes.wallet ?? v.wallet),
          hexBytes(changes.entropy ?? v.entropy),
        ),
      );
    expect(make({})).toBe(v.proof);
    expect(make({ entropy: `${v.entropy.slice(0, 62)}00` })).not.toBe(v.proof);
    expect(make({ wallet: `${v.wallet.slice(0, 62)}00` })).not.toBe(v.proof);
    // One blank given filled in with the solution's value: the statement changes.
    const index = v.givens.indexOf(0);
    const filled = v.givens.map((g, i) => (i === index ? (v.solution[i] as number) : g));
    expect(make({ givens: filled })).not.toBe(v.proof);
    prover.free();
  });
});
