/**
 * Two tabs over one persisted world (`world.ts`, the gateway's sync): a
 * transaction that landed in one tab is never lost to the other tab's save.
 * Two gateway instances share one `localStorage`. The storage event, which a
 * browser sends to the other tabs only, is dispatched by hand.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createMemorySolutionStore,
  type ExternalChange,
  type Signer,
} from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { readWorldText, WORLD_STORAGE_KEY } from "../../src/chain/simulated/world.ts";
import { createInput, puzzle } from "../helpers/sim.ts";

let open: SimulatedGateway[] = [];
beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  for (const gw of open) gw.dispose();
  open = [];
  localStorage.clear();
});

async function tab(): Promise<SimulatedGateway> {
  const gw = await createSimulatedGateway({
    persist: true,
    bots: false,
    solutionStore: createMemorySolutionStore(),
  });
  gw.simulation.setSpeed(16);
  open.push(gw);
  return gw;
}

/** What a browser does when another tab saved: tells this tab's listeners. */
function otherTabSaved(): void {
  window.dispatchEvent(new StorageEvent("storage", { key: WORLD_STORAGE_KEY }));
}

const commitsOf = (gw: SimulatedGateway, bounty: string): number =>
  [...gw.world.submissions.values()].filter((s) => s.bounty === bounty).length;

async function twoTabsWithABounty() {
  const a = await tab();
  const b = await tab();
  const creator = await a.simulation.addDemoSigner("creator");
  const p = puzzle(2, 6);
  const made = await a.createBounty(createInput(p), { signer: creator });
  otherTabSaved();
  expect(b.world.bounties.has(made.bounty)).toBe(true);
  const s1 = await a.simulation.addDemoSigner("solver 1");
  const s2 = await b.simulation.addDemoSigner("solver 2");
  return { a, b, made, p, s1, s2 };
}

describe("a bounty created in one tab", () => {
  it("is known to the other after its storage event, and the other tab is told", async () => {
    const a = await tab();
    const b = await tab();
    // b's clock saves on its own every few slots, and a save adopts a's bounty before the storage event.
    b.simulation.setPaused(true);
    const changes: ExternalChange[] = [];
    b.subscribeChanges((c) => changes.push(c));
    const creator = await a.simulation.addDemoSigner();
    const made = await a.createBounty(createInput(puzzle(2, 6)), { signer: creator });
    expect(b.world.bounties.has(made.bounty)).toBe(false);
    otherTabSaved();
    expect(b.world.bounties.has(made.bounty)).toBe(true);
    expect(await b.getBounty(made.bounty)).not.toBeNull();
    expect(changes).toContainEqual({ source: "other-tab", accounts: null });
  });
});

describe("both tabs commit on one bounty", () => {
  it("each tab's commit survives the other's save, and both tabs hold both submissions", async () => {
    const { a, b, made, p, s1, s2 } = await twoTabsWithABounty();
    await a.commit({ bounty: made.bounty, solution: p.solution }, { signer: s1 as Signer });
    // Tab b has not heard of it yet; its own commit must not erase it.
    await b.commit({ bounty: made.bounty, solution: p.solution }, { signer: s2 as Signer });
    otherTabSaved();
    expect(commitsOf(b, made.bounty)).toBe(2);
    expect(commitsOf(a, made.bounty)).toBe(2);
    expect((await a.getBountyStatus(made.bounty))?.commits).toBe(2);
    expect((await b.getBountyStatus(made.bounty))?.commits).toBe(2);
    // Distinct sequence numbers: nothing was applied twice or over the other.
    const seqs = [...a.world.submissions.values()]
      .filter((s) => s.bounty === made.bounty)
      .map((s) => s.seq)
      .sort();
    expect(seqs).toEqual([0, 1]);
  });

  it("a save that lost the other tab's transaction is repaired by the storage event", async () => {
    const { a, b, made, p, s1, s2 } = await twoTabsWithABounty();
    await a.commit({ bounty: made.bounty, solution: p.solution }, { signer: s1 as Signer });
    // a's clock saves on its own every few slots, and such a save would adopt b's commit by itself.
    // Stop the clock, then flush a pending save, so a looks at storage only on the storage events below.
    a.simulation.setPaused(true);
    a.persistNow();
    const savedByA = readWorldText();
    otherTabSaved();
    await b.commit({ bounty: made.bounty, solution: p.solution }, { signer: s2 as Signer });
    expect(commitsOf(b, made.bounty)).toBe(2);
    // The two saves raced: a's older world is what storage holds now, without b's commit.
    if (savedByA === null) throw new Error("nothing saved");
    localStorage.setItem(WORLD_STORAGE_KEY, savedByA);
    expect(commitsOf(a, made.bounty)).toBe(1);

    otherTabSaved();
    // b saw a save that lacks its transaction and wrote its world back; a then adopted it.
    expect(commitsOf(b, made.bounty)).toBe(2);
    otherTabSaved();
    expect(commitsOf(a, made.bounty)).toBe(2);
    expect((await a.getBountyStatus(made.bounty))?.commits).toBe(2);
  });
});
