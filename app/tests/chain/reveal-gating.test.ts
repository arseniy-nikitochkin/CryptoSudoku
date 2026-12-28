/**
 * The reveal's wait for the finalized clock (spec 7.2, threat row 3) and the
 * client's early refusal of a mode it does not support (7.2 "Early failure",
 * 8). The clock is moved with `advanceClock`, which moves the processed and
 * the finalized view together by wall-clock math; the finalized view of the
 * simulation lags 32 slots (12.8 s), so a move that lands just past the
 * opening leaves the finalized clock below it.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChainEvent } from "../../src/chain/index.ts";
import { boot, createInput, createSol, puzzle, type Sim } from "../helpers/sim.ts";

const REVEAL_GAP = 60;

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
});
afterEach(() => sim.gw.dispose());

const types = (type: ChainEvent["type"]) => sim.events.filter((e) => e.type === type);

describe("reveal waits for the finalized clock (7.2, threat row 3)", () => {
  async function committed() {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    return { made, solver, opens: made.commitDeadline + REVEAL_GAP };
  }

  it("sends nothing while the finalized clock is below the opening, then sends once it reaches it", async () => {
    const { made, solver, opens } = await committed();
    // Freeze slots, then put the processed clock one second past the opening.
    sim.gw.simulation.setPaused(true);
    const now = (await sim.gw.getClock()).unixTimestamp;
    await sim.gw.simulation.advanceClock(opens + 1 - now);
    const clock = await sim.gw.getClock();
    expect(clock.unixTimestamp).toBeGreaterThanOrEqual(opens);
    expect(clock.finalizedUnixTimestamp).toBeLessThan(opens);

    const sentBefore = types("tx.sent").length;
    const eventsBefore = sim.events.length;
    const revealed = sim.gw.reveal({ bounty: made.bounty }, { signer: solver });
    // Give every pending promise and the pacing timers time to run; slots do not tick.
    await new Promise((r) => setTimeout(r, 300));

    const mine = sim.events.slice(eventsBefore);
    const waitStarted = mine.find(
      (e) => e.type === "step.started" && e.step === "wait-for-finalized-clock",
    );
    expect(waitStarted).toBeDefined();
    expect(waitStarted).toMatchObject({ detail: { until: opens } });
    expect(
      mine.some((e) => e.type === "step.finished" && e.step === "wait-for-finalized-clock"),
    ).toBe(false);
    expect(types("tx.sent").length).toBe(sentBefore);
    expect(mine.some((e) => e.type === "tx.built")).toBe(false);

    // Slots tick again: finalized time reaches the opening, then the reveal goes.
    sim.gw.simulation.setPaused(false);
    const result = await revealed;
    expect(result.winner).toBe(true);

    const all = sim.events.slice(eventsBefore);
    const finishedAt = all.findIndex(
      (e) => e.type === "step.finished" && e.step === "wait-for-finalized-clock",
    );
    const sentAt = all.findIndex((e) => e.type === "tx.sent");
    expect(finishedAt).toBeGreaterThanOrEqual(0);
    expect(sentAt).toBeGreaterThan(finishedAt);
    expect((await sim.gw.getClock()).finalizedUnixTimestamp).toBeGreaterThanOrEqual(opens);
    expect(
      all.find((e) => e.type === "step.finished" && e.step === "wait-for-finalized-clock"),
    ).toMatchObject({ ok: true });
  });

  it("a reveal after jumpTo(reveal-opens) sends at once, with no wait step", async () => {
    const { made, solver } = await committed();
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    const eventsBefore = sim.events.length;
    const result = await sim.gw.reveal({ bounty: made.bounty }, { signer: solver });
    expect(result.winner).toBe(true);
    const mine = sim.events.slice(eventsBefore);
    expect(
      mine.some((e) => e.type === "step.started" && e.step === "wait-for-finalized-clock"),
    ).toBe(false);
    expect(mine.some((e) => e.type === "tx.sent")).toBe(true);
  });
});

describe("a mode the client does not support is refused before anything is sent", () => {
  const sent = () => types("tx.built").length + types("tx.sent").length;

  it("commit on a proof-mode bounty, without unchecked: UnsupportedMode at check mode, nothing sent", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await sim.gw.createBounty(
      createInput(p, { mode: "proof", schemes: [0], schedule: { expiresIn: 3_600 } }),
      { signer: creator },
    );
    const before = sent();
    const caught = await sim.gw
      .commit({ bounty: made.bounty, solution: p.solution }, { signer: solver })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(caught).toMatchObject({
      detail: {
        kind: "precheck",
        error: "UnsupportedMode",
        instruction: "commit",
        checkId: "mode",
      },
    });
    expect(sent()).toBe(before);
  });

  it("reveal on a proof-mode bounty, without unchecked: UnsupportedMode at check mode, nothing sent", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    // The reveal needs a submission, which a proof-mode bounty never gets: switch the mode afterwards.
    const account = sim.gw.world.bounties.get(made.bounty);
    if (!account) throw new Error("missing bounty");
    account.mode = 1;
    const before = sent();
    const caught = await sim.gw.reveal({ bounty: made.bounty }, { signer: solver }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(caught).toMatchObject({
      detail: {
        kind: "precheck",
        error: "UnsupportedMode",
        instruction: "reveal",
        checkId: "mode",
      },
    });
    expect(sent()).toBe(before);
  });
});
