/**
 * Spec 7.2 "How a call ends": a landed error ends the call with that error, and
 * so does a refused signature or a failed simulation. One exception: a reveal
 * sent with a claim that fails on the claim is signed again alone.
 */

import { describe, expect, it } from "vitest";
import { TransactionFailedError } from "../../src/index.ts";
import { rejection, SOLUTION_A } from "../support/fake/fixtures.ts";
import {
  clientFor,
  type LimitedAction,
  limitedScenario,
  revealScenario,
  scenario,
} from "../support/fake/scenario.ts";
import { bySigning, programFailure } from "../support/fake/world.ts";

const CODES: Record<LimitedAction, [number, string]> = {
  create: [6006, "InvalidSchedule"],
  claim: [6023, "NotAWinner"],
  close: [6018, "CloseNotAllowed"],
  recoverRent: [6027, "NotVerified"],
};

describe.each(Object.entries(CODES))(
  "%s: a landed error ends the call with the named program error",
  (action, [code, name]) => {
    it("ends with that error after one signature", async () => {
      const s = await limitedScenario(action as LimitedAction);
      s.world.policy = () => ({ kind: "land", err: programFailure(code, 2) });
      const error = await rejection(s.run());
      expect(error).toBeInstanceOf(TransactionFailedError);
      const failed = error as TransactionFailedError;
      expect(failed.programError).toEqual({ name, code });
      expect(failed.landed).toBe(true);
      expect(failed.stage).toBe("execution");
      expect(s.world.signatures).toHaveLength(1);
      expect(failed.signature).toBe(s.world.signatures[0]);
      // The call is over: nothing is signed or sent afterwards.
      const sends = s.world.sent.length;
      s.world.advance(1_000_000);
      expect(s.world.sent).toHaveLength(sends);
    });
  },
);

describe("a landed error", () => {
  it("on a commit ends the call: CommitClosed, one signature, never signed again", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "land", err: programFailure(6014, 2) });
    const error = await rejection(
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(error).toBeInstanceOf(TransactionFailedError);
    expect((error as TransactionFailedError).programError).toEqual({
      name: "CommitClosed",
      code: 6014,
    });
    expect(s.world.signatures).toHaveLength(1);
  });

  it("on a later signature carries that signature", async () => {
    const s = await scenario();
    s.world.policy = bySigning([{ kind: "drop" }], { kind: "land", err: programFailure(6014, 2) });
    const error = await rejection(
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(s.world.signatures).toHaveLength(2);
    expect((error as TransactionFailedError).signature).toBe(s.world.signatures[1]);
  });

  it("with a code that is not the program's has no program error but keeps the raw failure", async () => {
    const s = await scenario();
    const failure = {
      ...programFailure(7_777, 2),
      raw: { InstructionError: [2, { Custom: 7_777 }] },
    };
    s.world.policy = () => ({ kind: "land", err: failure });
    const error = (await rejection(
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    )) as TransactionFailedError;
    expect(error).toBeInstanceOf(TransactionFailedError);
    expect(error.programError).toBeNull();
    expect(error.failure?.raw).toEqual(failure.raw);
  });

  it("from the node's simulation ends the call at the first send with no landing", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "preflight-failed", failure: programFailure(6014, 2) });
    const error = (await rejection(
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    )) as TransactionFailedError;
    expect(error).toBeInstanceOf(TransactionFailedError);
    expect(error.stage).toBe("preflight");
    expect(error.landed).toBe(false);
    expect(error.programError).toEqual({ name: "CommitClosed", code: 6014 });
    expect(s.world.sent).toHaveLength(1);
    expect(s.world.landedSignatures()).toHaveLength(0);
  });
});

describe("a reveal sent with a claim", () => {
  it("that fails on the claim is signed again alone", async () => {
    const s = await revealScenario();
    // Instructions: 0 and 1 compute budget, 2 reveal, 3 claim.
    s.world.policy = bySigning([{ kind: "land", err: programFailure(6017, 3) }], { kind: "land" });
    const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(s.world.signatures).toHaveLength(2);
    const [first, second] = s.world.signatures.map((sig) => s.world.sendsOf(sig)[0]);
    expect(first?.parsed.programInstructions).toHaveLength(2);
    expect(second?.parsed.programInstructions).toHaveLength(1);
    // The one that remains is the reveal: same program, same accounts as the first reveal instruction.
    expect(second?.parsed.programInstructions[0]).toEqual(first?.parsed.programInstructions[0]);
    expect(result.claimed).toBe(false);
    expect(result.claimSkipped).toEqual({ reason: "claim-failed", programError: "ClaimNotOpen" });
    expect(result.signature).toBe(s.world.signatures[1]);
  });

  it("that fails on the reveal ends the call with that error and is not signed again", async () => {
    const s = await revealScenario();
    s.world.policy = () => ({ kind: "land", err: programFailure(6019, 2) });
    const error = (await rejection(
      clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }),
    )) as TransactionFailedError;
    expect(error).toBeInstanceOf(TransactionFailedError);
    expect(error.programError).toEqual({ name: "CommitmentMismatch", code: 6019 });
    expect(s.world.signatures).toHaveLength(1);
  });

  it("whose lone reveal then fails too ends with the second error", async () => {
    const s = await revealScenario();
    s.world.policy = bySigning([{ kind: "land", err: programFailure(6017, 3) }], {
      kind: "land",
      err: programFailure(6016, 2),
    });
    const error = (await rejection(
      clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }),
    )) as TransactionFailedError;
    expect(error.programError).toEqual({ name: "RevealClosed", code: 6016 });
    expect(s.world.signatures).toHaveLength(2);
  });

  it("with no claim part (sequence number not below N) is one instruction and an error is final", async () => {
    const s = await revealScenario({ seq: 5 });
    s.world.policy = () => ({ kind: "land", err: programFailure(6023, 2) });
    const error = (await rejection(
      clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }),
    )) as TransactionFailedError;
    expect(error.programError?.name).toBe("NotAWinner");
    expect(s.world.signatures).toHaveLength(1);
    expect(s.world.sent[0]?.parsed.programInstructions).toHaveLength(1);
  });
});
