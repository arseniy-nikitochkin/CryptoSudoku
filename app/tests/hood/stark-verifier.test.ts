/**
 * Soundness of the lab's toy STARK verifier (spec 8, "Proof lab": a wrong
 * solution has no valid witness, so no valid proof can exist; a proof made for
 * one wallet and sent from another fails, "at the out-of-domain check
 * (STARK)"). The verifier reads only the public inputs (the givens and the
 * wallet) and the proof bytes.
 *
 * - An honest proof is accepted by all four groups of checks.
 * - Flipping any one byte of a sample of the proof's bytes, spread over every
 *   part of it and over every one of its segments, is rejected.
 * - A proof made for one sample wallet fails for the other, at the
 *   out-of-domain check, because the two verifiers' challenges differ.
 * - Givens that differ in one cell are rejected.
 * - A proof of the wrong length is rejected.
 */

import { beforeAll, describe, expect, it } from "vitest";
import {
  labInput,
  SAMPLE_GIVENS,
  SAMPLE_SOLUTION,
  SAMPLE_WALLET_A,
  SAMPLE_WALLET_B,
  SAMPLE_WRONG_SOLUTION,
} from "../../src/features/hood/sample.ts";
import {
  prepareStark,
  proofAnatomy,
  STARK_SAMPLE,
  STARK_SAMPLE_WALLETS,
  verifyStarkProof,
} from "../../src/features/hood/stark/index.ts";
import { starkTrack } from "../../src/features/hood/stark/track.ts";
import type { StarkRun, StarkVerification } from "../../src/features/hood/stark/types.ts";

let good: StarkRun;
let proof: Uint8Array;

beforeAll(async () => {
  const data = await starkTrack.prepare(labInput("valid"));
  if (!data?.proof) throw new Error("no proof for the valid sample");
  good = data;
  proof = data.proof.bytes;
}, 30_000);

const verify = (
  bytes: Uint8Array,
  givens: Uint8Array | readonly number[] = SAMPLE_GIVENS,
  wallet = SAMPLE_WALLET_A,
) => verifyStarkProof(bytes, givens, wallet);

/** The group and check that failed, for a message that says where. */
const where = (v: StarkVerification) =>
  v.firstFailure ? `${v.firstFailure.id} (group ${v.firstFailure.group})` : "accepted";

describe("an honest proof", () => {
  it("is accepted for the givens and wallet it was made for, by all four groups of checks", async () => {
    const v = await verify(proof);
    expect(where(v)).toBe("accepted");
    expect(v.accepted).toBe(true);
    expect(v.groups).toHaveLength(4);
    expect(v.groups.map((g) => g.outcome)).toEqual(Array(4).fill("pass"));
    expect(v.groups.map((g) => g.index)).toEqual([0, 1, 2, 3]);
    expect(v.groups.every((g) => g.checks.length > 0)).toBe(true);
  });

  it("is accepted from the verifier's side alone: only the givens, the wallet and the bytes are read", async () => {
    // A fresh copy of the bytes: nothing the prover kept is needed.
    const v = await verify(new Uint8Array(proof));
    expect(v.accepted).toBe(true);
  });
});

describe("flipping one byte of the proof", () => {
  const anatomy = proofAnatomy();

  /** The sample: the first, last and middle byte of every segment, and every 11th byte besides. */
  const positions = (() => {
    const set = new Set<number>();
    for (const s of anatomy.segments) {
      set.add(s.offset);
      set.add(s.offset + Math.floor(s.length / 2));
      set.add(s.offset + s.length - 1);
    }
    for (let i = 0; i < anatomy.total; i += 11) set.add(i);
    return [...set].sort((a, b) => a - b);
  })();

  it("the sample spans every segment of the proof: roots, values, salts, paths and the nonce", () => {
    expect(anatomy.total).toBe(proof.length);
    expect(positions.length).toBeGreaterThan(anatomy.segments.length * 3 - 3);
    const kinds = new Set(anatomy.segments.map((s) => s.kind));
    expect(kinds).toEqual(new Set(["root", "values", "salt", "path", "nonce"]));
  });

  it("every byte of the sample, flipped, is rejected", async () => {
    const accepted: number[] = [];
    for (const at of positions) {
      const copy = new Uint8Array(proof);
      copy[at] = (copy[at] as number) ^ 0x01;
      const v = await verify(copy);
      if (v.accepted) accepted.push(at);
    }
    expect(accepted, `bytes whose flip was accepted, of ${positions.length} tried`).toEqual([]);
  }, 120_000);

  it("a flip in each kind of segment fails at the check that owns it: paths at the Merkle path group, the nonce never accepted", async () => {
    const firstOfKind = (kind: string, query: number | null = 0) =>
      anatomy.segments.find((s) => s.kind === kind && (s.query === null || s.query === query));
    const failure = async (at: number) => {
      const copy = new Uint8Array(proof);
      copy[at] = (copy[at] as number) ^ 0x80;
      return verify(copy);
    };
    // A salt of the first query's trace opening: that leaf's path no longer reaches the root.
    const salt = anatomy.segments.find(
      (s) => s.kind === "salt" && s.query === 0 && s.opening === "trace",
    );
    expect(salt).toBeDefined();
    const bySalt = await failure((salt as { offset: number }).offset);
    expect(bySalt.firstFailure?.kind).toBe("trace-path");
    expect(bySalt.firstFailure?.group).toBe(3);
    // The quotient opening's path.
    const path = anatomy.segments.find(
      (s) => s.kind === "path" && s.query === 0 && s.opening === "quotient",
    );
    const byPath = await failure((path as { offset: number }).offset);
    expect(byPath.firstFailure?.kind).toBe("quotient-path");
    expect(byPath.firstFailure?.group).toBe(3);
    // The nonce: grinding fails (or, with 1 in 256, the new queries' paths do), never accepted.
    const nonce = firstOfKind("nonce");
    const byNonce = await failure((nonce as { offset: number }).offset);
    expect(byNonce.accepted).toBe(false);
    // A root: it is absorbed into the transcript, so every challenge changes.
    const root = firstOfKind("root");
    const byRoot = await failure((root as { offset: number }).offset);
    expect(byRoot.accepted).toBe(false);
    expect([0, 3]).toContain(byRoot.firstFailure?.group);
  });

  it("a proof one byte short or one byte long is rejected at its layout", async () => {
    for (const bytes of [proof.slice(0, -1), Uint8Array.from([...proof, 0])]) {
      const v = await verify(bytes);
      expect(v.accepted).toBe(false);
      expect(v.firstFailure?.kind).toBe("layout");
      expect(v.firstFailure?.group).toBe(0);
    }
  });

  it("an empty proof and a proof of zeros are rejected", async () => {
    expect((await verify(new Uint8Array(0))).accepted).toBe(false);
    expect((await verify(new Uint8Array(proof.length))).accepted).toBe(false);
  });
});

describe("a proof made for one wallet and sent from another", () => {
  it("made for sample wallet A, verified for B, fails at the out-of-domain check, in the first group, with a different ζ", async () => {
    const forB = await verify(proof, SAMPLE_GIVENS, SAMPLE_WALLET_B);
    expect(forB.accepted).toBe(false);
    expect(forB.firstFailure?.id).toBe("ood");
    expect(forB.firstFailure?.kind).toBe("out-of-domain");
    expect(forB.firstFailure?.group).toBe(0);
    expect(forB.outOfDomain?.holds).toBe(false);
    // The first group fails; the verifier stops there, so the later groups are not reached.
    expect(forB.groups[0]?.outcome).toBe("fail");
    expect(forB.groups.slice(1).map((g) => g.outcome)).toEqual(Array(3).fill("not-reached"));
    const forA = await verify(proof);
    expect(forB.challenges?.zeta).not.toBe(forA.challenges?.zeta);
    expect(forA.outOfDomain?.holds).toBe(true);
  });

  it("made for B and verified for A fails the same way", async () => {
    const made = await prepareStark({
      givens: SAMPLE_GIVENS,
      solution: SAMPLE_SOLUTION,
      wallet: SAMPLE_WALLET_B,
      otherWallet: SAMPLE_WALLET_A,
      variation: "valid",
    });
    const bytes = made.proof?.bytes as Uint8Array;
    expect((await verify(bytes, SAMPLE_GIVENS, SAMPLE_WALLET_B)).accepted).toBe(true);
    const forA = await verify(bytes, SAMPLE_GIVENS, SAMPLE_WALLET_A);
    expect(forA.accepted).toBe(false);
    expect(forA.firstFailure?.id).toBe("ood");
    expect(forA.firstFailure?.group).toBe(0);
  });

  it("the other pair of fixed sample wallets, and the other board, behave the same", async () => {
    const [a, b] = STARK_SAMPLE_WALLETS;
    const made = await prepareStark({
      givens: STARK_SAMPLE.givens,
      solution: STARK_SAMPLE.solution,
      wallet: a.address,
      otherWallet: b.address,
      variation: "copied-proof",
    });
    expect(made.verdict.outcome).toBe("rejected");
    expect(made.verification?.firstFailure?.id).toBe("ood");
    expect(made.verification?.firstFailure?.group).toBe(0);
  });

  it("the copied-proof variation of the lab: the proof is rejected in the first group, with the two transcripts parting at the wallet", async () => {
    const run = (await starkTrack.prepare(labInput("copied-proof"))) as StarkRun;
    expect(run.verdict.outcome).toBe("rejected");
    expect(run.verification?.firstFailure?.id).toBe("ood");
    expect(run.divergence?.label).toMatch(/wallet/);
    const zeta = run.divergence?.challenges.find((c) => c.symbol === "ζ");
    expect(zeta?.prover).not.toBeNull();
    expect(zeta?.verifier).not.toBeNull();
    expect(zeta?.prover).not.toBe(zeta?.verifier);
    // The prover's ζ is the honest run's.
    expect(zeta?.prover).toBe(good.prover?.challenges.zeta);
    // The failure is at the out-of-domain check: the equation does not hold at the verifier's ζ.
    expect(run.verification?.outOfDomain?.holds).toBe(false);
  });
});

describe("givens that differ in one cell", () => {
  it("every single-cell change of the givens, to any other value 0 to 4, is rejected", async () => {
    const accepted: string[] = [];
    for (let cell = 0; cell < 16; cell++) {
      for (let value = 0; value <= 4; value++) {
        if (value === SAMPLE_GIVENS[cell]) continue;
        const other = SAMPLE_GIVENS.slice();
        other[cell] = value;
        const v = await verify(proof, other);
        if (v.accepted) accepted.push(`cell ${cell} = ${value}`);
      }
    }
    expect(accepted).toEqual([]);
  }, 120_000);

  it("a change of the givens fails at the out-of-domain check: the public columns, which only the verifier computes, differ", async () => {
    const other = SAMPLE_GIVENS.slice();
    other[0] = 2; // the solution's own value at an empty cell: still not the statement the proof was made for
    const v = await verify(proof, other);
    expect(v.firstFailure?.id).toBe("ood");
    expect(v.firstFailure?.group).toBe(0);
  });

  it("givens of the wrong length are refused rather than read", () => {
    expect(() => verify(proof, SAMPLE_GIVENS.slice(0, 15))).toThrow(RangeError);
  });
});

describe("a wrong solution makes no proof", () => {
  it("the prover stops at the trace and no bytes exist to verify", async () => {
    const run = (await starkTrack.prepare(labInput("wrong-solution"))) as StarkRun;
    expect(Array.from(run.statement.solution)).toEqual(Array.from(SAMPLE_WRONG_SOLUTION));
    expect(run.proof).toBeNull();
    expect(run.prover).toBeNull();
    expect(run.verification).toBeNull();
    expect(run.refusal?.stage).toBe("trace");
    expect(run.verdict.outcome).toBe("refused");
  });

  it("every single-cell change of the solution fails at the trace, whichever cell and value", async () => {
    // Property: a valid solution passes; any one cell changed to another value 1 to 4 cannot be proved.
    const failures: string[] = [];
    for (let cell = 0; cell < 16; cell++) {
      for (let value = 1; value <= 4; value++) {
        if (value === SAMPLE_SOLUTION[cell]) continue;
        const wrong = SAMPLE_SOLUTION.slice();
        wrong[cell] = value;
        const run = await prepareStark({
          givens: SAMPLE_GIVENS,
          solution: SAMPLE_SOLUTION,
          wrongSolution: wrong,
          wallet: SAMPLE_WALLET_A,
          otherWallet: SAMPLE_WALLET_B,
          variation: "wrong-solution",
        });
        if (run.proof !== null || run.refusal === null) failures.push(`cell ${cell} = ${value}`);
      }
    }
    expect(failures).toEqual([]);
  }, 120_000);
});
