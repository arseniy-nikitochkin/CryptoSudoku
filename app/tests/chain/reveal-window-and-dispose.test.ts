/**
 * The reveal's window (spec 5.3, 8): RevealClosed comes before the stored
 * solution is loaded, and again after the wait for the finalized clock, which
 * can outlast the window or meet a refund. And `dispose` (the gateway
 * contract): actions in flight reject with cancelled.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isChainError } from "../../src/chain/index.ts";
import { boot, createSol, puzzle, type Sim } from "../helpers/sim.ts";

const REVEAL_GAP = 60;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
});
afterEach(() => sim.gw.dispose());

const settle = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (e: unknown) => e,
  );

async function committed() {
  const creator = await sim.signer();
  const solver = await sim.signer();
  const p = puzzle(2, 5);
  const made = await createSol(sim, creator, p);
  await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
  return { creator, solver, p, made, opens: made.commitDeadline + REVEAL_GAP };
}

describe("RevealClosed before the solution is loaded", () => {
  it("after reveal_deadline, with nothing stored: RevealClosed, not solution-missing, nothing sent", async () => {
    const { solver, made } = await committed();
    await sim.store.delete(made.bounty, solver.address);
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    const from = sim.events.length;
    const caught = await settle(sim.gw.reveal({ bounty: made.bounty }, { signer: solver }));
    expect(isChainError(caught) && caught.detail).toMatchObject({
      kind: "precheck",
      error: "RevealClosed",
    });
    const mine = sim.events.slice(from);
    expect(mine.some((e) => e.type === "tx.built")).toBe(false);
    // The solution was never looked up: the window is checked first.
    expect(mine.some((e) => e.type === "step.started" && e.step === "load-solution")).toBe(false);
  });

  it("after reveal_deadline, with a stored solution: RevealClosed, nothing sent", async () => {
    const { solver, made } = await committed();
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    const from = sim.events.length;
    const caught = await settle(sim.gw.reveal({ bounty: made.bounty }, { signer: solver }));
    expect(isChainError(caught) && caught.detail).toMatchObject({
      kind: "precheck",
      error: "RevealClosed",
    });
    expect(sim.events.slice(from).some((e) => e.type === "tx.built")).toBe(false);
  });

  it("refunded, with reveals still inside the window: RevealClosed", async () => {
    const { solver, made } = await committed();
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    // The program refunds only after reveal_deadline (5.3); the flag is set on the world directly.
    const live = sim.gw.world.bounties.get(made.bounty);
    if (!live) throw new Error("no bounty");
    live.refunded = true;
    const from = sim.events.length;
    const caught = await settle(sim.gw.reveal({ bounty: made.bounty }, { signer: solver }));
    expect(isChainError(caught) && caught.detail).toMatchObject({
      kind: "precheck",
      error: "RevealClosed",
    });
    expect(sim.events.slice(from).some((e) => e.type === "tx.built")).toBe(false);
  });
});

describe("RevealClosed after the wait for the finalized clock", () => {
  /** A reveal waiting for the finalized clock, the clock frozen one second past the opening. */
  async function waiting() {
    const s = await committed();
    sim.gw.simulation.setPaused(true);
    const now = (await sim.gw.getClock()).unixTimestamp;
    await sim.gw.simulation.advanceClock(s.opens + 1 - now);
    expect((await sim.gw.getClock()).finalizedUnixTimestamp).toBeLessThan(s.opens);
    const from = sim.events.length;
    const revealed = settle(sim.gw.reveal({ bounty: s.made.bounty }, { signer: s.solver }));
    await sleep(100);
    expect(
      sim.events
        .slice(from)
        .some((e) => e.type === "step.started" && e.step === "wait-for-finalized-clock"),
    ).toBe(true);
    return { ...s, revealed, from };
  }

  it("a wait that outlasts the window ends with RevealClosed, and sends nothing", async () => {
    const { made, revealed, from } = await waiting();
    const deadline = sim.gw.world.bounties.get(made.bounty)?.revealDeadline ?? 0;
    const now = (await sim.gw.getClock()).unixTimestamp;
    await sim.gw.simulation.advanceClock(deadline - now + 120);
    sim.gw.simulation.setPaused(false);
    const caught = await revealed;
    expect(isChainError(caught) && caught.detail).toMatchObject({
      kind: "precheck",
      error: "RevealClosed",
    });
    expect(sim.events.slice(from).some((e) => e.type === "tx.built")).toBe(false);
  });

  it("a refund during the wait ends with RevealClosed, and sends nothing", async () => {
    const { made, revealed, from } = await waiting();
    const live = sim.gw.world.bounties.get(made.bounty);
    if (!live) throw new Error("no bounty");
    live.refunded = true;
    sim.gw.simulation.setPaused(false);
    const caught = await revealed;
    expect(isChainError(caught) && caught.detail).toMatchObject({
      kind: "precheck",
      error: "RevealClosed",
    });
    expect(sim.events.slice(from).some((e) => e.type === "tx.built")).toBe(false);
  });

  it("control: a wait inside the window ends with the reveal sent", async () => {
    const { solver, revealed } = await waiting();
    sim.gw.simulation.setPaused(false);
    expect(await revealed).toBeNull();
    expect(solver.address).toBeDefined();
  });
});

describe("dispose rejects what is in flight with cancelled", () => {
  it("a reveal waiting for the finalized clock", async () => {
    const { made, solver, opens } = await committed();
    sim.gw.simulation.setPaused(true);
    const now = (await sim.gw.getClock()).unixTimestamp;
    await sim.gw.simulation.advanceClock(opens + 1 - now);
    const from = sim.events.length;
    const revealed = settle(sim.gw.reveal({ bounty: made.bounty }, { signer: solver }));
    await sleep(100);
    sim.gw.dispose();
    const caught = await revealed;
    expect(isChainError(caught) && caught.detail).toEqual({ kind: "cancelled" });
    expect(sim.events.slice(from).some((e) => e.type === "tx.sent")).toBe(false);
  });

  it("a commit whose transaction is never confirmed, and an action queued behind it", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    sim.gw.simulation.setFaults({ dropRate: 1 });
    const commit = settle(
      sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver }),
    );
    const queued = settle(sim.gw.reveal({ bounty: made.bounty }, { signer: solver }));
    await sleep(150);
    sim.gw.dispose();
    const [first, second] = await Promise.all([commit, queued]);
    expect(isChainError(first) && first.detail).toEqual({ kind: "cancelled" });
    expect(isChainError(second) && second.detail).toEqual({ kind: "cancelled" });
  });

  it("an action started after dispose is cancelled too", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    sim.gw.dispose();
    const caught = await settle(
      sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver }),
    );
    expect(isChainError(caught) && caught.detail).toEqual({ kind: "cancelled" });
  });
});
