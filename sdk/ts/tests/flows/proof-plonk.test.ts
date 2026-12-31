// Scheme 4, PLONK over BLS12-381 with gnark (spec 15.2, 15.16), end to end through the SDK on LiteSVM
// with the build of `target/deploy-devnet`: the real prover proves in the call, the program verifies
// 624 bytes and pays; another wallet's proof and a bounty of other givens are refused with
// InvalidProof; every transaction fits 1,232 bytes with a separate fee payer, and the compute used
// leaves at least half of 1.4 million free and stays within the limit the SDK signed with.

import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { Board, type ProgressReport, TransactionFailedError } from "../../src/index.ts";
import { ASSET_KINDS } from "../support/svm/assets.ts";
import { givens, solution } from "../support/svm/boards.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import {
  api,
  createProofBounty,
  expectWin,
  proofFor,
  proofSetup,
  recordAddress,
  stubProver,
} from "../support/svm/proof.ts";

const PLONK_LENGTH = 624;
const TX_LIMIT = 1_232;
const LONG = 600_000;

/** What the SDK signed with and what the chain used, from the progress reports. */
function budget(reports: readonly ProgressReport[]) {
  const signed = reports.find((r) => r.type === "signed");
  const confirmed = reports.find((r) => r.type === "confirmed" || r.type === "finalized");
  if (signed?.type !== "signed") throw new Error("nothing was signed");
  if (confirmed === undefined || !("computeUnitsConsumed" in confirmed)) {
    throw new Error("nothing was confirmed");
  }
  return { limit: signed.computeUnitLimit, used: Number(confirmed.computeUnitsConsumed) };
}

describe("scheme 4 through solve", () => {
  for (const kind of ASSET_KINDS) {
    for (const side of [2, 3] as const) {
      it(
        `${kind} ${side * side}x${side * side}: it proves, submits and is paid; 624 bytes, within the limit and the size of a transaction`,
        async () => {
          const s = await proofSetup({ kind, side, scheme: 4, winners: 1, solvers: 1 });
          const created = await createProofBounty(s, { winners: 1 });
          const reports: ProgressReport[] = [];
          const result = await api(s, 0).solve(
            { bounty: created.bounty, solution: s.solution },
            { onProgress: (r) => reports.push(r) },
          );
          if (result?.mode !== "proof") throw new Error("expected proof mode");
          expect(result.scheme).toBe(4);
          expect(result.proofBytes).toBe(PLONK_LENGTH);
          expect(result.alreadyWon).toBe(false);
          expectWin(s, created, s.people[0]?.address as Address);
          await s.ledger.check("paid");

          const sent = s.world.sent.at(-1);
          expect(sent?.size).toBeLessThanOrEqual(TX_LIMIT);
          const { limit, used } = budget(reports);
          expect(used).toBeLessThan(limit);
          // Spec 15.16 "First steps": at most half of the transaction's 1.4 million.
          expect(used).toBeLessThanOrEqual(700_000);
          // The verifier alone costs about 378,000 (4x4) and 405,000 (9x9).
          expect(used).toBeGreaterThan(side === 2 ? 370_000 : 395_000);
        },
        LONG,
      );
    }
  }

  it(
    "two wallets each win with their own proof, and the proofs differ",
    async () => {
      const s = await proofSetup({ scheme: 4, winners: 2, solvers: 2 });
      const created = await createProofBounty(s);
      for (const i of [0, 1]) {
        await api(s, i).solve({ bounty: created.bounty, solution: s.solution });
        expectWin(s, created, s.people[i]?.address as Address);
      }
      await s.ledger.check("both paid once");
      const proofs = s.spy
        .versions()
        .map((v) => Buffer.from(v.proof as Uint8Array).toString("hex"));
      expect(new Set(proofs).size).toBe(2);
      for (const proof of proofs) expect(proof).toHaveLength(PLONK_LENGTH * 2);
      expect(
        await s.reader.sudokuBounty.listWinnerRecords({ bounty: created.bounty }),
      ).toHaveLength(2);
    },
    LONG,
  );

  it(
    "the program refuses a proof made for another wallet with InvalidProof, and pays nothing",
    async () => {
      const s0 = await proofSetup({ scheme: 4, winners: 1, solvers: 2 });
      const proof = await proofFor(4, {
        boxSide: 2,
        givens: givens(2),
        solution: solution(2),
        wallet: s0.people[0]?.address as Address,
      });
      const stub = stubProver(4, () => new Uint8Array(proof));
      const s = await proofSetup({ scheme: 4, winners: 1, solvers: 2, prover: stub.prover });
      const created = await createProofBounty(s, { winners: 1 });
      const e = await rejectsWith(
        api(s, 1).solve({ bounty: created.bounty, solution: s.solution }) as never,
        TransactionFailedError,
      );
      expect(e.programError).toEqual({ name: "InvalidProof", code: 6038 });
      await s.ledger.check("nothing was paid");
    },
    LONG,
  );

  it(
    "the program refuses a proof for other givens with InvalidProof",
    async () => {
      const s0 = await proofSetup({ scheme: 4, winners: 1, solvers: 1 });
      const proof = await proofFor(4, {
        boxSide: 2,
        givens: givens(2),
        solution: solution(2),
        wallet: s0.people[0]?.address as Address,
      });
      const stub = stubProver(4, () => new Uint8Array(proof));
      const s = await proofSetup({ scheme: 4, winners: 1, solvers: 1, prover: stub.prover });
      const changed = givens(2);
      const blank = changed.indexOf(0);
      changed[blank] = solution(2)[blank] as number;
      const created = await s.creatorClient.sudokuBounty.createBounty({
        board: Board.fromCells(changed, 2),
        prize: s.asset.prize(s.prize),
        winners: 1,
        schedule: { scheme: 4, expiresIn: 7_200 },
      });
      const e = await rejectsWith(
        api(s, 0).solve({ bounty: created.bounty, solution: s.solution }) as never,
        TransactionFailedError,
      );
      expect(e.programError).toEqual({ name: "InvalidProof", code: 6038 });
    },
    LONG,
  );

  it(
    "a proof of the wrong length is refused by the program with InvalidProofLength, 192 bytes of Groth16 included",
    async () => {
      for (const length of [192, PLONK_LENGTH - 1, PLONK_LENGTH + 1]) {
        const stub = stubProver(4, () => new Uint8Array(length));
        const s = await proofSetup({ scheme: 4, winners: 1, solvers: 1, prover: stub.prover });
        const created = await createProofBounty(s, { winners: 1 });
        const e = await rejectsWith(
          api(s, 0).solve({ bounty: created.bounty, solution: s.solution }) as never,
          TransactionFailedError,
          String(length),
        );
        expect(e.programError?.name, String(length)).toBe("InvalidProofLength");
      }
    },
    LONG,
  );

  it(
    "a Groth16 proof is not taken for a PLONK proof, nor the other way",
    async () => {
      const wallet = (await proofSetup({ scheme: 2, solvers: 1 })).people[0]?.address as Address;
      const groth = await proofFor(2, {
        boxSide: 2,
        givens: givens(2),
        solution: solution(2),
        wallet,
      });
      expect(groth).toHaveLength(192);
      const plonkProof = await proofFor(4, {
        boxSide: 2,
        givens: givens(2),
        solution: solution(2),
        wallet,
      });
      const swapped = await proofSetup({
        scheme: 2,
        winners: 1,
        solvers: 1,
        prover: stubProver(2, () => new Uint8Array(plonkProof)).prover,
      });
      const created = await createProofBounty(swapped, { winners: 1 });
      const e = await rejectsWith(
        api(swapped, 0).solve({ bounty: created.bounty, solution: swapped.solution }) as never,
        TransactionFailedError,
      );
      expect(e.programError?.name).toBe("InvalidProofLength");
      expect(
        swapped.world.exists(await recordAddress(created.bounty, wallet)),
        "no record was made",
      ).toBe(false);
    },
    LONG,
  );
});
