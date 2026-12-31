// The PLONK prover of scheme 4 (spec 7.5, 15.16 "Proof" and "Prover"), run in Node with `worker: false`:
// it proves 4x4 and 9x9 and gives exactly 624 bytes in the one accepted form (nine compressed points of
// 48 bytes, then six field elements of 32 bytes below the prime), with fresh randomness each time; it has
// no key for 16x16 and says so; it refuses a wrong solution before proving and a key file whose hash is
// not the pinned one; it ends on an abort; and it runs beside the Groth16 gnark prover in one process,
// each with its own global. Whether the program accepts a proof is tested on the program (flows).

import { fileURLToPath } from "node:url";
import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import "../../provers/gnark/generated/wasm_exec.js";
import { gnarkGroth16 } from "../../provers/gnark/index.ts";
import { gnarkPlonk } from "../../provers/gnark-plonk/index.ts";
import { FILES } from "../../provers/gnark-plonk/keys.ts";
import { goProver } from "../../provers/shared/go.ts";
import { AbortedError } from "../../src/index.ts";
import { brokenSolution, givens, solution } from "../support/svm/boards.ts";
import { hex, walletPool } from "../support/svm/proof.ts";

/** The order of the scalar field of BLS12-381, from spec 15.11. */
const PRIME = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;
const PLONK_LENGTH = 624;
const LONG = 600_000;

async function wallet(i = 0): Promise<Address> {
  const [first, second] = await walletPool(2);
  return ((i === 0 ? first : second) as { address: Address }).address;
}

const statement = async (boxSide: 2 | 3, i = 0) => ({
  boxSide,
  givens: givens(boxSide),
  solution: solution(boxSide),
  wallet: await wallet(i),
});

/** Spec 15.16 "Proof": nine G1 points, compressed as in 15.11, then six elements below the prime. */
function expectForm(proof: Uint8Array) {
  expect(proof).toHaveLength(PLONK_LENGTH);
  for (let i = 0; i < 9; i++) {
    const flags = (proof[i * 48] as number) & 0xe0;
    // The compression bit is set, the infinity bit is not; the sort bit may be either.
    expect(flags & 0x80, `point ${i} compressed`).toBe(0x80);
    expect(flags & 0x40, `point ${i} is not infinity`).toBe(0);
  }
  for (let i = 0; i < 6; i++) {
    const at = 9 * 48 + i * 32;
    const value = BigInt(`0x${hex(proof.slice(at, at + 32))}`);
    expect(value < PRIME, `element ${i} is below the prime`).toBe(true);
  }
}

describe("the PLONK prover", () => {
  const prover = gnarkPlonk({ worker: false });

  it("is scheme 4 and supports 4x4 and 9x9 only", () => {
    expect(prover.scheme).toBe(4);
    expect(prover.supports(2)).toBe(true);
    expect(prover.supports(3)).toBe(true);
    expect(prover.supports(4)).toBe(false);
  });

  it(
    "proves 4x4 in 624 bytes of the one accepted form, and two proofs of one statement differ",
    async () => {
      const input = await statement(2);
      const a = new Uint8Array(await prover.prove(input));
      const b = new Uint8Array(await prover.prove(input));
      expectForm(a);
      expectForm(b);
      expect(hex(a)).not.toBe(hex(b));
    },
    LONG,
  );

  it(
    "proves 9x9 in 624 bytes of the one accepted form, and two proofs of one statement differ",
    async () => {
      const input = await statement(3);
      const a = new Uint8Array(await prover.prove(input));
      const b = new Uint8Array(await prover.prove(input));
      expectForm(a);
      expectForm(b);
      expect(hex(a)).not.toBe(hex(b));
    },
    LONG,
  );

  it(
    "proofs for two wallets differ",
    async () => {
      const a = new Uint8Array(await prover.prove(await statement(2, 0)));
      const b = new Uint8Array(await prover.prove(await statement(2, 1)));
      expect(hex(a)).not.toBe(hex(b));
    },
    LONG,
  );

  it("has no key for 16x16: it refuses, and says so", async () => {
    await expect(
      prover.prove({
        boxSide: 4,
        givens: givens(4),
        solution: solution(4),
        wallet: await wallet(),
      }),
    ).rejects.toThrow(/no key for this board size/);
  });

  it(
    "refuses a wrong solution before proving, for both board sizes",
    async () => {
      for (const side of [2, 3] as const) {
        const input = await statement(side);
        await expect(prover.prove({ ...input, solution: brokenSolution(side) })).rejects.toThrow();
        // A given that the solution does not have.
        const wrongGiven = givens(side);
        wrongGiven[1] = (((wrongGiven[1] as number) % (side * side)) + 1) as number;
        await expect(prover.prove({ ...input, givens: wrongGiven })).rejects.toThrow();
      }
    },
    LONG,
  );

  it(
    "refuses a statement of the wrong length",
    async () => {
      const input = await statement(2);
      await expect(prover.prove({ ...input, solution: input.solution.slice(1) })).rejects.toThrow();
      await expect(
        prover.prove({ ...input, givens: Uint8Array.from([...input.givens, 0]) }),
      ).rejects.toThrow();
    },
    LONG,
  );

  it(
    "a signal aborted before the call rejects with AbortedError, and one aborted during the proof does once it is made",
    async () => {
      const before = new AbortController();
      before.abort();
      await expect(
        prover.prove({ ...(await statement(2)), signal: before.signal }),
      ).rejects.toBeInstanceOf(AbortedError);
      const during = new AbortController();
      const pending = prover.prove({ ...(await statement(2)), signal: during.signal });
      during.abort();
      await expect(pending).rejects.toBeInstanceOf(AbortedError);
    },
    LONG,
  );
});

describe("the key files are checked against their pinned hash", () => {
  const wasm = () => new URL("../../provers/gnark-plonk/generated/prover.wasm", import.meta.url);

  it(
    "a key whose SHA-256 is not the pinned one is refused, and not used to prove",
    async () => {
      const wrong = {
        2: { ...FILES[2], key: { ...FILES[2].key, sha256: "0".repeat(64) } },
      };
      const prove = goProver("sudokuBountyPlonk", wasm, wrong);
      await expect(prove({ ...(await statement(2)), wallet: new Uint8Array(32) })).rejects.toThrow(
        /not the one this SDK was built with/,
      );
    },
    LONG,
  );

  it(
    "a constraint system whose SHA-256 is not the pinned one is refused",
    async () => {
      const wrong = {
        2: { ...FILES[2], system: { ...FILES[2].system, sha256: "f".repeat(64) } },
      };
      const prove = goProver("sudokuBountyPlonk", wasm, wrong);
      await expect(prove({ ...(await statement(2)), wallet: new Uint8Array(32) })).rejects.toThrow(
        /not the one this SDK was built with/,
      );
    },
    LONG,
  );

  it("the key of 4x4 is not taken for 9x9: a key file of another board size has another pinned hash", () => {
    expect(FILES[2].key.sha256).not.toBe(FILES[3].key.sha256);
    expect(fileURLToPath(FILES[2].key.url())).not.toBe(fileURLToPath(FILES[3].key.url()));
  });
});

describe("two Go provers in one process", () => {
  it(
    "the PLONK prover and the Groth16 gnark prover run side by side, each with its own global, and give 624 and 192 bytes",
    async () => {
      const plonk = gnarkPlonk({ worker: false });
      const groth = gnarkGroth16({ worker: false });
      const input = await statement(2);
      const [p1, g1] = await Promise.all([plonk.prove(input), groth.prove(input)]);
      expect(p1).toHaveLength(PLONK_LENGTH);
      expect(g1).toHaveLength(192);
      const scope = globalThis as unknown as Record<string, unknown>;
      expect(typeof scope.sudokuBountyPlonk).toBe("function");
      expect(typeof scope.sudokuBountyGnark).toBe("function");
      expect(scope.sudokuBountyPlonk).not.toBe(scope.sudokuBountyGnark);
      // Each goes on after the other has run: one proof of each again, in the other order.
      const g2 = await groth.prove(input);
      const p2 = await plonk.prove(input);
      expect(g2).toHaveLength(192);
      expect(p2).toHaveLength(PLONK_LENGTH);
      expect(hex(new Uint8Array(p2))).not.toBe(hex(new Uint8Array(p1)));
    },
    LONG,
  );
});
