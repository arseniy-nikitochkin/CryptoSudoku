/**
 * Spec 7.2 "Solution storage" and "Pending commits": a commit that fails leaves its entry in
 * place, because the same solution may have been committed through another client that shares
 * the store. What that client recorded (its pending commit, or the slot of its landed one) is
 * still on the entry afterwards. The failures without effect, one by one, are asserted in
 * `commit.test.ts`.
 */

import { describe, expect, it } from "vitest";
import {
  OutcomeUnknownError,
  SigningFailedError,
  TransactionFailedError,
} from "../../src/index.ts";
import { commitmentOf, rejection, SOLUTION_A } from "../support/fake/fixtures.ts";
import { clientFor, type Scenario, scenario } from "../support/fake/scenario.ts";
import { partialWallet } from "../support/fake/wallets.ts";
import { programFailure } from "../support/fake/world.ts";

/**
 * A client whose wallet, when asked to sign, first lets `meanwhile` run (another client's commit
 * of the same solution) and then refuses. Its commit has written the entry by then.
 */
function refusingAfter(s: Scenario, meanwhile: () => Promise<void>) {
  const base = partialWallet(s.solver);
  const wallet = {
    ...base,
    async signTransactions() {
      await meanwhile();
      throw new Error("the wallet refused");
    },
  };
  return clientFor(s, { wallet: wallet as never });
}

const commitInput = (s: Scenario) => ({ bounty: s.bounty.address, solution: SOLUTION_A });

describe("a failed commit and the same solution committed through another client", () => {
  it("(a) the other commit has landed: the entry is kept, with its landed slot", async () => {
    const s = await scenario();
    const other = clientFor(s);
    let landedSlot: bigint | undefined;
    const failing = refusingAfter(s, async () => {
      // The entry the failing commit wrote is there when the other client commits.
      expect(await s.store.inner.list()).toHaveLength(1);
      const result = await other.sudokuBounty.commit(commitInput(s));
      landedSlot = result.transaction?.slot;
    });
    const error = await rejection(failing.sudokuBounty.commit(commitInput(s)));
    expect(error).toBeInstanceOf(SigningFailedError);
    expect(landedSlot).toBeDefined();
    const stored = await s.store.inner.list();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.solution).toEqual(SOLUTION_A);
    expect(stored[0]?.landedSlot).toBe(landedSlot);
    expect(stored[0]?.pending).toEqual([]);
    // One signature, made by the other client: its simulation and its send. The failing client
    // signed and sent nothing.
    expect(s.world.signatures).toHaveLength(1);
    expect(new Set(s.world.sent.map((x) => x.signature))).toEqual(new Set(s.world.signatures));
  });

  it("(b) the other commit is still pending: the entry is kept, with its pending record", async () => {
    const s = await scenario();
    const other = clientFor(s);
    s.world.policy = () => ({ kind: "drop" });
    s.world.failReads("always", { methods: ["getSignatureStatuses"] });
    let unknown: OutcomeUnknownError | undefined;
    const failing = refusingAfter(s, async () => {
      expect(await s.store.inner.list()).toHaveLength(1);
      const error = await rejection(other.sudokuBounty.commit(commitInput(s)));
      expect(error).toBeInstanceOf(OutcomeUnknownError);
      unknown = error as OutcomeUnknownError;
    });
    const error = await rejection(failing.sudokuBounty.commit(commitInput(s)));
    expect(error).toBeInstanceOf(SigningFailedError);
    expect(unknown?.attempts.length).toBeGreaterThan(0);
    const stored = await s.store.inner.list();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.solution).toEqual(SOLUTION_A);
    expect(stored[0]?.pending).toEqual(unknown?.attempts);
    expect(stored[0]?.landedSlot).toBeUndefined();
    expect(stored[0]?.commitment).toEqual(
      await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A),
    );
  });

  it("(c) the failing client signed and its own transaction fails with a known error: only its own record goes, the other client's stays", async () => {
    const s = await scenario();
    const other = clientFor(s);
    const base = partialWallet(s.solver);
    let ran = false;
    let unknown: OutcomeUnknownError | undefined;
    const wallet = {
      ...base,
      async signTransactions(txs: never) {
        if (!ran) {
          ran = true;
          // Move the chain on, so that the other client's transaction has another blockhash.
          s.world.advance(2_000);
          // The other client sends a commit of the same solution whose outcome stays unknown.
          s.world.policy = () => ({ kind: "drop" });
          s.world.failReads("always", { methods: ["getSignatureStatuses"] });
          const error = await rejection(other.sudokuBounty.commit(commitInput(s)));
          expect(error).toBeInstanceOf(OutcomeUnknownError);
          unknown = error as OutcomeUnknownError;
          s.world.heal();
          // This client's own transaction is included with an error.
          s.world.policy = () => ({ kind: "land", err: programFailure(6014, 2) });
        }
        return base.signTransactions(txs);
      },
    };
    const failing = clientFor(s, { wallet: wallet as never });
    const error = await rejection(failing.sudokuBounty.commit(commitInput(s)));
    expect(error).toBeInstanceOf(TransactionFailedError);
    expect(unknown?.attempts.length).toBeGreaterThan(0);
    // The failing client signed too (its blockhash may have expired while the other client
    // waited, so more than once), never the other client's transaction.
    const mine = s.world.signatures.filter(
      (sig) => !unknown?.attempts.some((a) => a.signature === sig),
    );
    expect(mine.length).toBeGreaterThan(0);
    expect(s.world.signatures).toHaveLength((unknown?.attempts.length ?? 0) + mine.length);
    const stored = await s.store.inner.list();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.pending).toEqual(unknown?.attempts);
    expect(stored[0]?.landedSlot).toBeUndefined();
    expect(stored[0]?.solution).toEqual(SOLUTION_A);
  });
});
