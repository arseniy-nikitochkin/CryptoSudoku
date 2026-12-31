// Each prover, each board size (spec 7.5 "Provers", 15.3 "Negative tests", 15.12, 15.14): a proof of
// 192 bytes that the program accepts from the wallet it was made for and refuses from another, and
// for other givens; a wrong solution, a wrong given and a board of the wrong length are refused by the
// prover; two proofs of one statement differ and both verify. The program is the build with the test
// keys of schemes 1 and 2, in LiteSVM. Real proofs: a 16x16 proof takes seconds.

import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { Board, TransactionFailedError } from "../../src/index.ts";
import { brokenSolution, givens, SIDES, type Side, solution } from "../support/svm/boards.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import {
  api,
  createProofBounty,
  expectWin,
  hex,
  PROOF_LENGTH,
  proofSetup,
  realProver,
  stubProver,
  walletPool,
} from "../support/svm/proof.ts";

const SCHEMES: [string, number][] = [
  ["arkworks", 1],
  ["gnark", 2],
];

for (const [name, scheme] of SCHEMES) {
  for (const side of SIDES) {
    const n = side * side;
    describe(`${name}, ${n}x${n}`, () => {
      const prover = realProver(scheme);
      const statementFor = async (wallet: Address) => ({
        boxSide: side,
        givens: givens(side),
        solution: solution(side),
        wallet,
      });
      /** Two proofs of the statement of the first wallet, made once for the tests below. */
      const proofs = (async () => {
        const [w0] = await walletPool(1);
        const statement = await statementFor((w0 as { address: Address }).address);
        const a = await prover.prove(statement);
        const b = await prover.prove(statement);
        return { a: new Uint8Array(a), b: new Uint8Array(b) };
      })();
      proofs.catch(() => {});

      it("supports the board size and the scheme it is for", () => {
        expect(prover.scheme).toBe(scheme);
        expect(prover.supports(side)).toBe(true);
      });

      it("makes a proof of 192 bytes; two proofs of one statement differ", async () => {
        const { a, b } = await proofs;
        expect(a).toHaveLength(PROOF_LENGTH);
        expect(b).toHaveLength(PROOF_LENGTH);
        expect(hex(a)).not.toBe(hex(b));
      }, 240_000);

      it("the program accepts the proof from the wallet it was made for, and the second proof of the same statement too", async () => {
        const { a, b } = await proofs;
        for (const proof of [a, b]) {
          const stub = stubProver(scheme, () => new Uint8Array(proof));
          const s = await proofSetup({ scheme, side, prover: stub.prover, solvers: 1, winners: 1 });
          const created = await createProofBounty(s, { winners: 1 });
          const result = await api(s, 0).solve({
            bounty: created.bounty,
            solution: s.solution,
          });
          expect(result?.mode === "proof" && result.alreadyWon).toBe(false);
          expectWin(s, created, (s.people[0] as { address: Address }).address);
          await s.ledger.check("paid");
        }
      }, 240_000);

      it("the program refuses it from another wallet with InvalidProof", async () => {
        const { a } = await proofs;
        const stub = stubProver(scheme, () => new Uint8Array(a));
        const s = await proofSetup({ scheme, side, prover: stub.prover, solvers: 2, winners: 1 });
        const created = await createProofBounty(s, { winners: 1 });
        // Wallet 1 sends the proof made for wallet 0.
        const e = await rejectsWith(
          api(s, 1).solve({
            bounty: created.bounty,
            solution: s.solution,
          }) as never,
          TransactionFailedError,
        );
        expect(e.programError).toEqual({ name: "InvalidProof", code: 6038 });
        await s.ledger.check("nothing was paid");
      }, 240_000);

      it("the program refuses it on a bounty whose givens differ in one cell with InvalidProof", async () => {
        const { a } = await proofs;
        const stub = stubProver(scheme, () => new Uint8Array(a));
        const s = await proofSetup({ scheme, side, prover: stub.prover, solvers: 1, winners: 1 });
        // The first blank given of the proof's statement is filled in with the solution's value.
        const changed = givens(side);
        const blank = changed.indexOf(0);
        changed[blank] = solution(side)[blank] as number;
        const created = await s.creatorClient.sudokuBounty.createBounty({
          board: Board.fromCells(changed, side),
          prize: s.asset.prize(s.prize),
          winners: 1,
          schedule: { scheme, expiresIn: 7_200 },
        });
        const e = await rejectsWith(
          api(s, 0).solve({
            bounty: created.bounty,
            solution: s.solution,
          }) as never,
          TransactionFailedError,
        );
        expect(e.programError).toEqual({ name: "InvalidProof", code: 6038 });
      }, 240_000);

      it("refuses a solution that breaks a rule", async () => {
        const [w0] = await walletPool(1);
        await expect(
          prover.prove({
            ...(await statementFor((w0 as { address: Address }).address)),
            solution: brokenSolution(side),
          }),
        ).rejects.toThrow();
      }, 240_000);

      it("refuses a solution that is not a grid of values from 1 to n: a blank, a value above n", async () => {
        const [w0] = await walletPool(1);
        const base = await statementFor((w0 as { address: Address }).address);
        for (const changed of [
          Uint8Array.from(solution(side), (v, i) => (i === 5 ? 0 : v)),
          Uint8Array.from(solution(side), (v, i) => (i === 5 ? n + 1 : v)),
        ]) {
          await expect(prover.prove({ ...base, solution: changed })).rejects.toThrow();
        }
      }, 240_000);

      it("refuses a given that the solution does not have: a valid grid with one given of another value", async () => {
        const [w0] = await walletPool(1);
        const base = await statementFor((w0 as { address: Address }).address);
        const wrongGiven = givens(side);
        // The second cell holds a given (every third cell is blank, this one is not): change its value.
        wrongGiven[1] = ((wrongGiven[1] as number) % n) + 1;
        await expect(prover.prove({ ...base, givens: wrongGiven })).rejects.toThrow();
      }, 240_000);

      it("refuses a board of the wrong length: givens or solution one cell short or long, or empty", async () => {
        const [w0] = await walletPool(1);
        const base = await statementFor((w0 as { address: Address }).address);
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
      }, 240_000);

      it("refuses a statement for another board size than the key of this one", async () => {
        const [w0] = await walletPool(1);
        const other: Side = side === 2 ? 3 : 2;
        // The key is chosen by `boxSide`: arrays of another size under this one do not fit.
        await expect(
          prover.prove({
            boxSide: side,
            givens: givens(other),
            solution: solution(other),
            wallet: (w0 as { address: Address }).address,
          }),
        ).rejects.toThrow();
      }, 240_000);
    });
  }
}
