/**
 * Spec 6 rows 6 and 15, from the SDK's side. Rows 3 and 20 are in reveal.test.ts
 * and fees.test.ts.
 */

import { describe, expect, it } from "vitest";
import { InvalidStateError, WrongPhaseError } from "../../src/index.ts";
import {
  buildSubmission,
  commitmentOf,
  putBounty,
  putSubmission,
  rejection,
  SOLUTION_A,
} from "../support/fake/fixtures.ts";
import { clientFor, revealScenario, scenario } from "../support/fake/scenario.ts";

describe("row 6: junk commits that push an honest solver past N", () => {
  it("a reveal with a sequence number of N or more is sent alone, and says why", async () => {
    const s = await revealScenario({ seq: 5 });
    const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(result.claimed).toBe(false);
    expect(result.claimSkipped).toBe("seq-not-below-winners");
    expect(s.world.sent[0]?.parsed.programInstructions).toHaveLength(1);
  });

  it("its prize cannot be claimed before reveal_deadline, and is claimed after", async () => {
    const s = await scenario({ commitIn: -4_000, winners: [5] });
    const commitment = await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A);
    await putSubmission(s.world, {
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment,
      state: 2,
      seq: 5,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.pinClock("confirmed", s.revealDeadline - 5);
    const client = clientFor(s);
    const early = await rejection(client.sudokuBounty.claim({ bounty: s.bounty.address }));
    expect(early).toBeInstanceOf(WrongPhaseError);
    expect((early as WrongPhaseError).programError).toBe("ClaimNotOpen");
    expect(s.world.sent).toHaveLength(0);
    s.world.pinClock("confirmed", s.revealDeadline);
    const result = await client.sudokuBounty.claim({ bounty: s.bounty.address });
    expect(result.signatures).toHaveLength(1);
  });

  it("an accidental second commit of another solution is refused unless replacing is asked for", async () => {
    const s = await scenario();
    const existing = new Uint8Array(32).fill(7);
    await putSubmission(s.world, {
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: existing,
      seq: 1,
      bountyCreatedSlot: s.createdSlot,
    });
    const error = await rejection(
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect((error as { kind: string }).kind).toBe("replace-required");
    expect(s.world.sent).toHaveLength(0);
  });
});

describe("row 15: a bounty closed and re-created at the same address, with a leftover Submission", () => {
  it("claim refuses the leftover and sends nothing", async () => {
    const s = await scenario({ commitIn: -4_000, winners: [0] });
    const old = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: new Uint8Array(32).fill(1),
      state: 2,
      seq: 0,
      bountyCreatedSlot: s.createdSlot - 1n,
    });
    s.world.setAccount(old.address, old.snapshot);
    const error = await rejection(clientFor(s).sudokuBounty.claim({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(InvalidStateError);
    expect((error as InvalidStateError).programError).toBe("StaleSubmission");
    expect(s.world.sent).toHaveLength(0);
  });

  it("the status says the Submission is not of this instance and offers it no win", async () => {
    const s = await scenario({ winners: [0] });
    const old = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: new Uint8Array(32).fill(1),
      state: 2,
      seq: 0,
      bountyCreatedSlot: s.createdSlot - 1n,
    });
    s.world.setAccount(old.address, old.snapshot);
    const status = await clientFor(s).sudokuBounty.getStatus(s.bounty.address);
    expect(status.solver?.belongsToThisInstance).toBe(false);
    expect(status.solver?.isWinner).toBe(false);
    expect(status.solver?.solutionStored).toBeNull();
  });

  it("a re-created bounty at the same address has its own created_slot, so a commit is fresh", async () => {
    const s = await scenario();
    await putBounty(s.world, {
      creator: s.creator.address,
      commitDeadline: s.commitDeadline,
      revealDeadline: s.revealDeadline,
      createdSlot: 999n,
    });
    const old = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A),
      seq: 0,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.setAccount(old.address, old.snapshot);
    const result = await clientFor(s).sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(result.alreadyCommitted).toBe(false);
    const [stored] = await s.store.inner.list();
    expect(stored?.createdSlot).toBe(999n);
  });
});
