/**
 * Spec 7.2 "Schedule": a relative schedule is computed before each signature
 * from the chain's clock at confirmed commitment; commitFor of at least 90
 * seconds, revealFor of at least one hour; a signed create is no longer resent
 * once the clock is less than 60 seconds before its commit_deadline; signing
 * again recomputes the schedule and keeps the id.
 */

import { getCreateBountySolInstructionDataDecoder } from "@sudoku-bounty/client";
import { describe, expect, it } from "vitest";
import { Board, InvalidScheduleError } from "../../src/index.ts";
import { GIVENS, rejection } from "../support/fake/fixtures.ts";
import { clientFor, type Scenario, scenario } from "../support/fake/scenario.ts";
import type { SentTx } from "../support/fake/world.ts";
import { bySigning } from "../support/fake/world.ts";

const board = () => Board.fromCells(GIVENS, 2);

const create = (s: Scenario, schedule: { commitFor: number; revealFor: number }, options = {}) =>
  clientFor(s, { wallet: s.creator.signer }).sudokuBounty.createBounty(
    {
      board: board(),
      prize: { asset: "SOL", perWinner: 1_000_000n },
      winners: 2,
      schedule,
      id: 42n,
    },
    options,
  );

function decoded(tx: SentTx) {
  const ix = tx.parsed.programInstructions[0];
  if (!ix) throw new Error("no program instruction");
  return getCreateBountySolInstructionDataDecoder().decode(ix.data);
}

describe("the minimum windows", () => {
  it("refuses commitFor of 89 seconds before anything is signed or sent", async () => {
    const s = await scenario();
    const error = await rejection(create(s, { commitFor: 89, revealFor: 3_600 }));
    expect(error).toBeInstanceOf(InvalidScheduleError);
    expect(s.world.sent).toHaveLength(0);
  });

  it("accepts commitFor of 90 seconds", async () => {
    const s = await scenario();
    const result = await create(s, { commitFor: 90, revealFor: 3_600 });
    expect(s.world.signatures).toHaveLength(1);
    expect(result.signatures).toHaveLength(1);
  });

  it("refuses revealFor one second under the reveal window minimum (3,599)", async () => {
    const s = await scenario();
    const error = await rejection(create(s, { commitFor: 90, revealFor: 3_599 }));
    expect(error).toBeInstanceOf(InvalidScheduleError);
    expect(s.world.sent).toHaveLength(0);
  });

  it("accepts revealFor of 3,600 seconds", async () => {
    const s = await scenario();
    await create(s, { commitFor: 90, revealFor: 3_600 });
    expect(s.world.signatures).toHaveLength(1);
  });

  it("refuses 89 whatever the clock says at other commitments", async () => {
    const s = await scenario();
    s.world.pinClock("finalized", s.world.unix("confirmed") - 10_000);
    const error = await rejection(create(s, { commitFor: 89, revealFor: 3_600 }));
    expect(error).toBeInstanceOf(InvalidScheduleError);
  });
});

describe("the relative schedule", () => {
  it("is computed from the clock at confirmed commitment, and reveal_deadline adds the gap and revealFor", async () => {
    const s = await scenario();
    const confirmed = s.world.unix("confirmed");
    s.world.pinClock("confirmed", confirmed);
    s.world.pinClock("finalized", confirmed - 500);
    s.world.pinClock("processed", confirmed + 500);
    const result = await create(s, { commitFor: 600, revealFor: 7_200 });
    expect(result.commitDeadline).toBe(confirmed + 600);
    expect(result.revealDeadline).toBe(confirmed + 600 + 60 + 7_200);
    const data = decoded(s.world.sent[0] as SentTx);
    expect(data.commitDeadline).toBe(BigInt(confirmed + 600));
    expect(data.revealDeadline).toBe(BigInt(confirmed + 600 + 60 + 7_200));
  });
});

describe("a signed create near its commit deadline", () => {
  it("is no longer resent once the clock is less than 60 seconds before commit_deadline, and signing again keeps the id with a recomputed schedule", async () => {
    const s = await scenario();
    s.world.policy = bySigning([{ kind: "drop" }], { kind: "land" });
    const result = await create(s, { commitFor: 90, revealFor: 3_600 });
    expect(s.world.signatures).toHaveLength(2);
    const [first, second] = s.world.signatures.map((sig) => s.world.sendsOf(sig));
    const a = decoded(first?.[0] as SentTx);
    const b = decoded(second?.[0] as SentTx);

    // It was resent while there was time, and never after the margin fell under 60 seconds.
    expect(first?.length).toBeGreaterThan(2);
    const margins = (first ?? [])
      .slice(1)
      .map((tx) => Number(a.commitDeadline) - tx.clock.confirmed);
    expect(Math.min(...margins)).toBeGreaterThanOrEqual(60);
    expect(Math.min(...margins)).toBeLessThanOrEqual(62);
    // The first version expired later still, with the margin well under 60: no resend in between.
    const expiredAt = second?.[0]?.clock.confirmed ?? 0;
    expect(Number(a.commitDeadline) - expiredAt).toBeLessThan(60);

    // The second signature: same id, same bounty address, schedule recomputed from the clock then.
    expect(b.id).toBe(a.id);
    expect(b.id).toBe(42n);
    expect(second?.[0]?.parsed.programInstructions[0]?.accounts[1]).toBe(
      first?.[0]?.parsed.programInstructions[0]?.accounts[1],
    );
    expect(b.commitDeadline).toBe(BigInt((second?.[0]?.clock.confirmed ?? 0) + 90));
    expect(b.commitDeadline).toBeGreaterThan(a.commitDeadline);
    expect(b.revealDeadline - b.commitDeadline).toBe(BigInt(60 + 3_600));
    expect(result.commitDeadline).toBe(Number(b.commitDeadline));
    expect(s.world.landedSignatures()).toEqual([s.world.signatures[1]]);
  });

  it("is resent freely while the deadline is far", async () => {
    const s = await scenario();
    s.world.policy = (tx) => (tx.sendIndex < 6 ? { kind: "drop" } : { kind: "land" });
    await create(s, { commitFor: 86_400, revealFor: 3_600 });
    expect(s.world.signatures).toHaveLength(1);
    expect(s.world.sent.length).toBe(6);
  });
});
