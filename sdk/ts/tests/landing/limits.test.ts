/**
 * Spec 7.2 "Signing again": a commit and a reveal are signed again until their
 * deadline, any other action at most three times in all.
 */

import { describe, expect, it } from "vitest";
import { TransactionFailedError, WrongPhaseError } from "../../src/index.ts";
import { rejection, SOLUTION_A } from "../support/fake/fixtures.ts";
import {
  clientFor,
  type LimitedAction,
  limitedScenario,
  revealScenario,
  scenario,
} from "../support/fake/scenario.ts";
import { bySigning } from "../support/fake/world.ts";

const ACTIONS: LimitedAction[] = ["create", "claim", "close", "recoverRent"];

describe.each(ACTIONS)("%s: at most three signatures", (action) => {
  it("signs three times when each version expires, then fails with the expiry", async () => {
    const s = await limitedScenario(action);
    s.world.policy = () => ({ kind: "drop" });
    const error = await rejection(s.run());
    expect(error).toBeInstanceOf(TransactionFailedError);
    const failed = error as TransactionFailedError;
    expect(failed.stage).toBe("expiry");
    expect(failed.landed).toBe(false);
    expect(s.world.signatures).toHaveLength(3);
    expect(failed.signature).toBe(s.world.signatures[2]);
    // Each signature carries a doubled price.
    const prices = s.world.signatures.map(
      (sig) => s.world.sendsOf(sig)[0]?.parsed.priceMicroLamports,
    );
    expect(prices).toEqual([1_000n, 2_000n, 4_000n]);
    // A fourth signature never appears, however long the world runs on.
    s.world.advance(1_000_000);
    expect(s.world.signatures).toHaveLength(3);
  });

  it("lands on the third signature when the first two expire", async () => {
    const s = await limitedScenario(action);
    s.world.policy = bySigning([{ kind: "drop" }, { kind: "drop" }], { kind: "land" });
    const result = (await s.run()) as { signatures: string[] };
    expect(s.world.signatures).toHaveLength(3);
    expect(result.signatures).toEqual(s.world.signatures);
    expect(s.world.landedSignatures()).toEqual([s.world.signatures[2]]);
  });
});

describe("commit and reveal are signed again until their deadline", () => {
  it("a commit is signed again more than three times, and never once the chain's clock has reached commit_deadline", async () => {
    const s = await scenario({ commitIn: 400 });
    s.world.policy = () => ({ kind: "drop" });
    const error = await rejection(
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(error).toBeInstanceOf(WrongPhaseError);
    expect((error as WrongPhaseError).programError).toBe("CommitClosed");
    expect(s.world.signatures.length).toBeGreaterThan(3);
    for (const sig of s.world.signatures) {
      expect(s.world.sendsOf(sig)[0]?.clock.confirmed).toBeLessThan(s.commitDeadline);
    }
    // The call ended because the deadline passed, and nothing was signed after it.
    expect(s.world.unix("confirmed")).toBeGreaterThanOrEqual(s.commitDeadline);
    const count = s.world.signatures.length;
    s.world.advance(1_000_000);
    expect(s.world.signatures).toHaveLength(count);
  });

  it("a reveal is signed again more than three times, and never once the chain's clock has reached reveal_deadline", async () => {
    const s = await revealScenario({ revealWindow: 500 });
    s.world.policy = () => ({ kind: "drop" });
    const error = await rejection(clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(WrongPhaseError);
    expect((error as WrongPhaseError).programError).toBe("RevealClosed");
    expect(s.world.signatures.length).toBeGreaterThan(3);
    for (const sig of s.world.signatures) {
      expect(s.world.sendsOf(sig)[0]?.clock.confirmed).toBeLessThan(s.revealDeadline);
    }
    expect(s.world.unix("confirmed")).toBeGreaterThanOrEqual(s.revealDeadline);
  });

  it("a commit that lands on a late signature (after more than three) succeeds", async () => {
    const s = await scenario({ commitIn: 3_600 });
    s.world.policy = bySigning(
      [{ kind: "drop" }, { kind: "drop" }, { kind: "drop" }, { kind: "drop" }],
      { kind: "land" },
    );
    const result = await clientFor(s).sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(s.world.signatures).toHaveLength(5);
    expect(result.transaction?.signatures).toEqual(s.world.signatures);
  });
});
