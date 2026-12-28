/**
 * Spec 6 row 3, 7.2 "Chain time, not local time", 8 "Stored solutions": the
 * reveal gate and the choice of the stored solution.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  InvalidStateError,
  SolutionMismatchError,
  SolutionNotFoundError,
  WrongPhaseError,
} from "../../src/index.ts";
import {
  buildSubmission,
  commitmentOf,
  entry,
  everything,
  mentionsSolution,
  recorder,
  rejection,
  SOLUTION_A,
  SOLUTION_B,
} from "../support/fake/fixtures.ts";
import { clientFor, revealScenario } from "../support/fake/scenario.ts";
import { containsBytes } from "../support/fake/wire.ts";
import { programFailure } from "../support/fake/world.ts";

type R = Awaited<ReturnType<typeof revealScenario>>;

afterEach(() => {
  vi.useRealTimers();
});

/** A reveal phase whose finalized clock is `delta` seconds from the opening second. */
async function gated(
  delta: number,
  options: Parameters<typeof revealScenario>[0] = {},
): Promise<R> {
  const s = await revealScenario({ commitIn: 3_600, ...options });
  s.world.pinClock("finalized", s.opensAt + delta);
  // The less final clocks are long past the opening: only the finalized one may decide.
  s.world.pinClock("confirmed", s.opensAt + 600);
  s.world.pinClock("processed", s.opensAt + 600);
  return s;
}

const reveal = (
  s: R,
  extra: { solution?: Uint8Array; waitForOpening?: boolean } = {},
  options = {},
) =>
  clientFor(s).sudokuBounty.reveal(
    { bounty: s.bounty.address, waitForOpening: false, ...extra },
    options,
  );

function solutionBytesIn(s: R, solution: Uint8Array): boolean {
  return s.world.sent.some((tx) =>
    tx.parsed.instructions.some((ix) => containsBytes(ix.data, solution)),
  );
}

describe("the reveal gate reads the finalized clock", () => {
  it("one second early: nothing containing the solution is sent, and reports and errors do not hold it", async () => {
    const s = await gated(-1);
    const { reports, onProgress } = recorder();
    const error = await rejection(reveal(s, {}, { onProgress }));
    expect(error).toBeInstanceOf(WrongPhaseError);
    expect((error as WrongPhaseError).programError).toBe("RevealNotOpen");
    expect((error as WrongPhaseError).opensAt).toBe(s.opensAt);
    expect(s.world.sent).toHaveLength(0);
    expect(solutionBytesIn(s, SOLUTION_A)).toBe(false);
    expect(s.world.statusQueries).toHaveLength(0);
    expect(mentionsSolution(everything(error), SOLUTION_A)).toBe(false);
    expect(mentionsSolution(everything(reports), SOLUTION_A)).toBe(false);
  });

  it("at the opening second: sent", async () => {
    const s = await gated(0);
    const result = await reveal(s);
    expect(result.signatures).toHaveLength(1);
    expect(s.world.sent.length).toBeGreaterThan(0);
    expect(solutionBytesIn(s, SOLUTION_A)).toBe(true);
    // Every transaction was sent with the finalized clock at or past the opening.
    for (const tx of s.world.sent) expect(tx.clock.finalized).toBeGreaterThanOrEqual(s.opensAt);
  });

  it("with the confirmed clock far past the opening but the finalized one a second short: not sent", async () => {
    const s = await gated(-1);
    expect(s.world.unix("confirmed")).toBeGreaterThan(s.opensAt + 500);
    await rejection(reveal(s));
    expect(s.world.sent).toHaveLength(0);
  });

  it("the instruction-level reveal applies the same gate", async () => {
    const early = await gated(-1);
    const error = await rejection(
      clientFor(early).sudokuBounty.instructions.reveal({
        bounty: early.bounty.address,
        solution: SOLUTION_A,
      }),
    );
    expect(error).toBeInstanceOf(WrongPhaseError);
    expect((error as WrongPhaseError).programError).toBe("RevealNotOpen");
    expect(mentionsSolution(everything(error), SOLUTION_A)).toBe(false);

    const open = await gated(0);
    const built = await clientFor(open).sudokuBounty.instructions.reveal({
      bounty: open.bounty.address,
      solution: SOLUTION_A,
    });
    expect(built.instructions.length).toBeGreaterThan(0);
  });

  it("when called without waitForOpening it waits for the finalized clock, then sends", async () => {
    const s = await revealScenario({ commitIn: 3_600 });
    // Confirmed already at the opening plus five seconds; finalized thirty seconds behind it.
    s.world.clockLag.finalized = 30;
    s.world.setUnix(s.opensAt + 5);
    expect(s.world.unix("finalized")).toBeLessThan(s.opensAt);
    const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(result.signatures).toHaveLength(1);
    const first = s.world.sent[0];
    expect(first?.clock.finalized).toBeGreaterThanOrEqual(s.opensAt);
    // It did not send at the moment the confirmed clock first allowed it.
    expect(first?.atMs).toBeGreaterThanOrEqual(20_000);
    for (const tx of s.world.sent) expect(tx.clock.finalized).toBeGreaterThanOrEqual(s.opensAt);
  });

  it("a local clock that is hours ahead does not open the gate", async () => {
    const s = await gated(-1);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date((s.opensAt + 6 * 3_600) * 1_000));
    const error = await rejection(reveal(s));
    expect(error).toBeInstanceOf(WrongPhaseError);
    expect(s.world.sent).toHaveLength(0);
  });

  it("a local clock that is hours behind does not close it", async () => {
    const s = await gated(0);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date((s.opensAt - 6 * 3_600) * 1_000));
    const result = await reveal(s);
    expect(result.signatures).toHaveLength(1);
  });

  it("neither progress reports nor errors of a landed failure contain the solution", async () => {
    const s = await gated(0);
    s.world.policy = () => ({ kind: "land", err: programFailure(6019, 2) });
    const { reports, onProgress } = recorder();
    const error = await rejection(reveal(s, {}, { onProgress }));
    expect(reports.length).toBeGreaterThan(0);
    expect(mentionsSolution(everything(reports), SOLUTION_A)).toBe(false);
    expect(mentionsSolution(everything(error), SOLUTION_A)).toBe(false);
  });

  it("a given solution that does not match is refused without being echoed", async () => {
    const s = await gated(0);
    const error = await rejection(reveal(s, { solution: SOLUTION_B }));
    expect(error).toBeInstanceOf(SolutionMismatchError);
    expect(mentionsSolution(everything(error), SOLUTION_B)).toBe(false);
    expect(s.world.sent).toHaveLength(0);
  });
});

describe("the reveal uses the entry that matches the finalized Submission", () => {
  it("picks the entry of this bounty instance and commitment among decoys, and sends its solution", async () => {
    const s = await revealScenario({ storeSolution: false });
    const commitment = await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A);
    // Same commitment, an earlier bounty instance, a different solution.
    await s.store.inner.put(
      entry({
        bounty: s.bounty.address,
        solver: s.solver.address,
        createdSlot: s.createdSlot - 1n,
        commitment,
        solution: SOLUTION_B,
      }),
    );
    // Another commitment on this instance.
    await s.store.inner.put(
      entry({
        bounty: s.bounty.address,
        solver: s.solver.address,
        createdSlot: s.createdSlot,
        commitment: await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_B),
        solution: SOLUTION_B,
      }),
    );
    await s.store.inner.put(
      entry({
        bounty: s.bounty.address,
        solver: s.solver.address,
        createdSlot: s.createdSlot,
        commitment,
        solution: SOLUTION_A,
      }),
    );
    await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(solutionBytesIn(s, SOLUTION_A)).toBe(true);
    expect(solutionBytesIn(s, SOLUTION_B)).toBe(false);
  });

  it("with only an entry of another bounty instance, finds none and refuses without sending", async () => {
    const s = await revealScenario({ storeSolution: false });
    await s.store.inner.put(
      entry({
        bounty: s.bounty.address,
        solver: s.solver.address,
        createdSlot: s.createdSlot - 1n,
        commitment: await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A),
        solution: SOLUTION_A,
      }),
    );
    const error = await rejection(clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(SolutionNotFoundError);
    expect(s.world.sent).toHaveLength(0);
  });

  it("with no entry, refuses a solution that does not give the commitment, and sends one that does", async () => {
    const s = await revealScenario({ storeSolution: false });
    const client = clientFor(s);
    expect(
      await rejection(client.sudokuBounty.reveal({ bounty: s.bounty.address })),
    ).toBeInstanceOf(SolutionNotFoundError);
    expect(
      await rejection(
        client.sudokuBounty.reveal({ bounty: s.bounty.address, solution: SOLUTION_B }),
      ),
    ).toBeInstanceOf(SolutionMismatchError);
    expect(s.world.sent).toHaveLength(0);
    const result = await client.sudokuBounty.reveal({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(result.signatures).toHaveLength(1);
    expect(solutionBytesIn(s, SOLUTION_A)).toBe(true);
  });

  it("reads the Submission at finalized commitment: a newer one seen only at confirmed does not pick the entry", async () => {
    const s = await revealScenario();
    const bCommitment = await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_B);
    await s.store.inner.put(
      entry({
        bounty: s.bounty.address,
        solver: s.solver.address,
        createdSlot: s.createdSlot,
        commitment: bCommitment,
        solution: SOLUTION_B,
      }),
    );
    const newer = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: bCommitment,
      seq: 1,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.advance(20_000);
    s.world.setAccountAt(newer.address, newer.snapshot, ["confirmed"]);
    await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(solutionBytesIn(s, SOLUTION_A)).toBe(true);
    expect(solutionBytesIn(s, SOLUTION_B)).toBe(false);
  });

  it("refuses a Submission left from an earlier bounty instance and sends nothing (threat model row 15)", async () => {
    const s = await revealScenario({ storeSolution: true });
    const stale = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: s.commitment,
      bountyCreatedSlot: s.createdSlot - 1n,
    });
    s.world.setAccount(stale.address, stale.snapshot);
    const error = await rejection(clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(InvalidStateError);
    expect((error as InvalidStateError).programError).toBe("StaleSubmission");
    expect(s.world.sent).toHaveLength(0);
  });

  describe("a Submission that is already verified (7.2 Revealing again)", () => {
    async function verified(options: { storeSolution?: boolean; seq?: number } = {}) {
      // A Verified Submission is in the Bounty's winners list.
      const s = await revealScenario({ ...options, winners: [options.seq ?? 0] });
      const done = await buildSubmission({
        bounty: s.bounty.address,
        solver: s.solver.address,
        commitment: s.commitment,
        state: 2,
        seq: options.seq ?? 0,
        bountyCreatedSlot: s.createdSlot,
      });
      s.world.setAccount(done.address, done.snapshot);
      return s;
    }

    it.each([true, false])(
      "no reveal is sent and nothing sent holds the solution; the claim that is due is sent (stored solution: %s)",
      async (storeSolution) => {
        const s = await verified({ storeSolution });
        const result = await clientFor(s).sudokuBounty.reveal({
          bounty: s.bounty.address,
        });
        expect(result.sent).toBe(false);
        expect(result.notSent).toBe("already-verified");
        expect(result.winner).toBe(true);
        expect(result.signature).toBe(s.world.signatures[0]);
        expect(result.slot).not.toBeNull();
        expect(result.feeLamports).toBeGreaterThan(0n);
        expect(solutionBytesIn(s, SOLUTION_A)).toBe(false);
        expect(s.world.signatures).toHaveLength(1);
        const claim = s.world.sent[0]?.parsed.programInstructions ?? [];
        expect(claim).toHaveLength(1);
      },
    );

    it("sends nothing at all with claim: false", async () => {
      const s = await verified();
      const result = await clientFor(s).sudokuBounty.reveal({
        bounty: s.bounty.address,
        claim: false,
      });
      expect(result.sent).toBe(false);
      expect(result.notSent).toBe("already-verified");
      expect(result.winner).toBe(true);
      expect(result.signature).toBeNull();
      expect(result.slot).toBeNull();
      expect(result.feeLamports).toBe(0n);
      expect(s.world.sent).toHaveLength(0);
    });

    it("sends no claim when seq is not below max_winners", async () => {
      const s = await verified({ seq: 5 });
      await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
      expect(s.world.sent).toHaveLength(0);
    });
  });

  it("finds, in memory, a solution that a memory-only commit kept, and a new client does not", async () => {
    const s = await revealScenario({ storeSolution: false, commitIn: 120 });
    const commitment = await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A);
    const created = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment,
      seq: 0,
      bountyCreatedSlot: s.createdSlot,
    });
    // The submission appears when the commit lands; before that there is none.
    s.world.setAccount(created.address, null);
    s.world.policy = () => ({
      kind: "land",
      effect: (w) => w.setAccount(created.address, created.snapshot, "all"),
    });
    const client = clientFor(s);
    s.store.refuse("put");
    s.store.refuse("list");
    const committed = await client.sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
      allowMemoryOnly: true,
    });
    expect(committed.storage).toBe("memory");
    s.store.allow("put");
    s.store.allow("list");
    // Let the chain pass the opening second at every commitment.
    s.world.advance((s.opensAt - s.world.unix("finalized") + 50) * 1_000);
    s.world.policy = () => ({ kind: "land" });
    await client.sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(solutionBytesIn(s, SOLUTION_A)).toBe(true);

    const fresh = clientFor(s);
    const error = await rejection(fresh.sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(SolutionNotFoundError);
  });
});
