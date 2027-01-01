// The STARK prover of scheme 5 (spec 7.5 "Provers", 15.17 "Proof", "Prover"), run in Node with
// `worker: false`: it proves 4x4 boards only and has no key; its proof is a whole number of 32-bit
// words of 24,212 to 48,660 bytes, with fresh randomness each time; it refuses a wrong solution and
// a board of another size; it ends on an abort; and the program accepts what it makes from the wallet
// it was made for and refuses it from another.

import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { plonky3Stark } from "../../provers/plonky3/index.ts";
import {
  AbortedError,
  InvalidBoardError,
  PROOF_SCHEMES,
  TransactionFailedError,
} from "../../src/index.ts";
import { brokenSolution, givens, solution } from "../support/svm/boards.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import {
  api,
  createProofBounty,
  expectWin,
  hex,
  proofSetup,
  stubProver,
  walletPool,
} from "../support/svm/proof.ts";
import { MAX_PROOF, sendsOf, UPLOAD_HEADER } from "../support/svm/upload.ts";

const MIN_PROOF = 24_212;
const prover = plonky3Stark({ worker: false });

async function wallet(i = 0): Promise<Address> {
  const [first, second] = await walletPool(2);
  return ((i === 0 ? first : second) as { address: Address }).address;
}

const statement = async (i = 0) => ({
  boxSide: 2 as const,
  givens: givens(2),
  solution: solution(2),
  wallet: await wallet(i),
});

/** Two proofs of one statement and one of another wallet's, made once for the tests below. */
const proofs = (async () => {
  const base = await statement(0);
  const a = new Uint8Array(await prover.prove(base));
  const b = new Uint8Array(await prover.prove(base));
  const other = new Uint8Array(await prover.prove(await statement(1)));
  return { a, b, other };
})();
proofs.catch(() => {});

describe("the prover's shape", () => {
  it("is the prover of scheme 5 for 4x4 boards and for no other size", () => {
    expect(prover.scheme).toBe(5);
    expect(prover.supports(2)).toBe(true);
    expect(prover.supports(3)).toBe(false);
    expect(prover.supports(4)).toBe(false);
  });

  it("agrees with the table: scheme 5 is uploaded, has 4x4 only and needs no one-party setup", () => {
    const scheme = PROOF_SCHEMES.find((x) => x.id === prover.scheme);
    expect(scheme?.uploaded).toBe(true);
    expect([...(scheme?.boxSides ?? [])]).toEqual([2]);
    expect(scheme?.onePartySetup).toBe(false);
  });
});

describe("a proof", () => {
  it("has 24,212 bytes and a whole number of 32-byte digests, at most 48,660 in all, and starts at a multiple of four once the header is in front", async () => {
    const { a, b, other } = await proofs;
    for (const proof of [a, b, other]) {
      expect(proof.length).toBeGreaterThanOrEqual(MIN_PROOF);
      expect(proof.length).toBeLessThanOrEqual(MAX_PROOF);
      expect((proof.length - MIN_PROOF) % 32).toBe(0);
      expect(proof.length % 4).toBe(0);
      expect(UPLOAD_HEADER % 4).toBe(0);
    }
  });

  it("is new each time: two proofs of one statement differ, and so do those of two wallets", async () => {
    const { a, b, other } = await proofs;
    expect(hex(a)).not.toBe(hex(b));
    expect(hex(a)).not.toBe(hex(other));
  });

  it("does not hold the solution in the clear: no run of its cells is in the proof's bytes", async () => {
    const { a } = await proofs;
    expect(hex(a)).not.toContain(hex(solution(2)));
  });

  it("is accepted by the program from the wallet it was made for, twice, and the prize is paid both times", async () => {
    const { a, b } = await proofs;
    for (const proof of [a, b]) {
      const stub = stubProver(5, () => new Uint8Array(proof));
      const s = await proofSetup({ scheme: 5, prover: stub.prover, solvers: 1, winners: 1 });
      const created = await createProofBounty(s, { winners: 1 });
      const result = await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
      expect(result.mode === "proof" && result.alreadyWon).toBe(false);
      expect(result.mode === "proof" && result.proofBytes).toBe(proof.length);
      expectWin(s, created, (s.people[0] as { address: Address }).address);
      await s.ledger.check("paid");
    }
  });

  it("is refused from another wallet: InvalidProof from the verifier, nothing paid, the upload closed", async () => {
    const { a } = await proofs;
    const stub = stubProver(5, () => new Uint8Array(a));
    const s = await proofSetup({ scheme: 5, prover: stub.prover, solvers: 2, winners: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const e = await rejectsWith(
      api(s, 1).solve({ bounty: created.bounty, solution: s.solution }),
      TransactionFailedError,
    );
    expect(e.programError).toEqual({ name: "InvalidProof", code: 6038 });
    await s.ledger.check("nothing was paid");
    expect(sendsOf(s.spy.sends, "close_proof_upload")).toHaveLength(1);
  });

  it("is refused with one word changed: the verifier says InvalidProof, and the call ends with it", async () => {
    const { a } = await proofs;
    const changed = Uint8Array.from(a);
    // A word of the values at the out-of-domain point.
    changed[24 * 4 + 40] = (changed[24 * 4 + 40] ?? 0) ^ 1;
    const stub = stubProver(5, () => changed);
    const s = await proofSetup({ scheme: 5, prover: stub.prover, solvers: 1, winners: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      TransactionFailedError,
    );
    expect(e.programError?.name).toBe("InvalidProof");
    await s.ledger.check("nothing was paid");
  });
});

describe("what the prover refuses", () => {
  it("a solution that breaks a rule, before proving", async () => {
    await expect(
      prover.prove({ ...(await statement()), solution: brokenSolution(2) }),
    ).rejects.toThrow();
  });

  it("a solution that is not a grid of values from 1 to 4: a blank, a value above 4", async () => {
    const base = await statement();
    for (const changed of [
      Uint8Array.from(solution(2), (v, i) => (i === 5 ? 0 : v)),
      Uint8Array.from(solution(2), (v, i) => (i === 5 ? 5 : v)),
    ]) {
      await expect(prover.prove({ ...base, solution: changed })).rejects.toThrow();
    }
  });

  it("a given that the solution does not have", async () => {
    const base = await statement();
    const wrong = givens(2);
    wrong[1] = ((wrong[1] as number) % 4) + 1;
    await expect(prover.prove({ ...base, givens: wrong })).rejects.toThrow();
  });

  it("a board of the wrong length: one cell short or long, or empty", async () => {
    const base = await statement();
    const cases: [string, Partial<typeof base>][] = [
      ["givens short", { givens: base.givens.slice(1) }],
      ["givens long", { givens: Uint8Array.from([...base.givens, 0]) }],
      ["solution short", { solution: base.solution.slice(1) }],
      ["solution long", { solution: Uint8Array.from([...base.solution, 1]) }],
      ["givens empty", { givens: new Uint8Array(0) }],
      ["solution empty", { solution: new Uint8Array(0) }],
    ];
    for (const [label, change] of cases) {
      await expect(prover.prove({ ...base, ...change }), label).rejects.toThrow();
    }
  });

  it("a board of 9x9 or 16x16: it proves 4x4 only, and says so", async () => {
    const wallet0 = await wallet();
    for (const boxSide of [3, 4] as const) {
      await expect(
        prover.prove({
          boxSide,
          givens: givens(boxSide),
          solution: solution(boxSide),
          wallet: wallet0,
        }),
        String(boxSide),
      ).rejects.toThrow(/4x4/);
    }
  });

  it("through solve, a wrong solution is refused by the SDK before the prover runs and before anything is sent", async () => {
    const counted = stubProver(5, async (input) => prover.prove(input));
    const s = await proofSetup({ scheme: 5, prover: counted.prover, solvers: 1, winners: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const sent = s.world.sent.length;
    await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: brokenSolution(2) }),
      InvalidBoardError,
    );
    expect(counted.calls.inputs).toHaveLength(0);
    expect(s.world.sent.length).toBe(sent);
  });
});

describe("an abort", () => {
  it("before the call: AbortedError, nothing proved", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      prover.prove({ ...(await statement()), signal: controller.signal }),
    ).rejects.toBeInstanceOf(AbortedError);
  });

  it("during the call: AbortedError, and the proof that was made is dropped", async () => {
    const controller = new AbortController();
    const running = prover.prove({ ...(await statement()), signal: controller.signal });
    controller.abort();
    await expect(running).rejects.toBeInstanceOf(AbortedError);
  });

  it("through solve, ends the call with AbortedError and opens no upload", async () => {
    const s = await proofSetup({ scheme: 5, prover, solvers: 1, winners: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const sent = s.world.sent.length;
    const controller = new AbortController();
    await rejectsWith(
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        {
          signal: controller.signal,
          onProgress: (r) => {
            if (r.type === "proving") controller.abort();
          },
        },
      ),
      AbortedError,
    );
    expect(sendsOf(s.spy.sends, "resize_proof_upload")).toHaveLength(0);
    expect(s.world.sent.length, "no transaction was sent").toBe(sent);
  });
});
