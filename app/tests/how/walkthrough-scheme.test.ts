/**
 * One scheme per bounty in the walkthrough and the seed (spec 8, "Proof-mode preview in phase 1";
 * 15.2): the walkthrough's bounty accepts one scheme, a replay as another scheme accepts only
 * that one, and the seeded proof-mode bounty accepts one scheme.
 */

import { afterEach, describe, expect, it } from "vitest";
import { createSimulatedGateway } from "../../src/chain/simulated/simulated-gateway.ts";
import { Walkthrough } from "../../src/features/how/controller.ts";

let walk: Walkthrough | null = null;
afterEach(() => {
  walk?.dispose();
  walk = null;
});
const fresh = () => {
  walk = new Walkthrough();
  return walk;
};

describe("the walkthrough's bounty", () => {
  it("accepts one scheme from the start, Groth16 with arkworks, and the solver proves with it", () => {
    const state = fresh().getState();
    expect(state.accepted).toEqual([0]);
    expect(state.scheme).toBe(0);
  });

  it("choosing a scheme for the bounty accepts exactly that one, and it is the one the solver proves with", () => {
    const w = fresh();
    w.setAccepted([5]);
    expect(w.getState().accepted).toEqual([5]);
    expect(w.getState().scheme).toBe(5);
    w.setAccepted([4]);
    expect(w.getState().accepted).toEqual([4]);
    expect(w.getState().scheme).toBe(4);
  });

  it("a list of several offered at once keeps one scheme, never several", () => {
    const w = fresh();
    w.setAccepted([0, 5]);
    expect(w.getState().accepted).toHaveLength(1);
    expect(w.getState().accepted).toEqual([0]);
  });

  it("an empty choice changes nothing: the bounty still accepts its one scheme", () => {
    const w = fresh();
    w.setAccepted([4]);
    w.setAccepted([]);
    expect(w.getState().accepted).toEqual([4]);
  });

  it("a replay as another scheme accepts only that scheme, and does not add it to the list", () => {
    const w = fresh();
    w.replay({ scheme: 5 });
    expect(w.getState().accepted).toEqual([5]);
    expect(w.getState().scheme).toBe(5);
    w.replay({ scheme: 4 });
    expect(w.getState().accepted).toEqual([4]);
    w.replay({ scheme: 0 });
    expect(w.getState().accepted).toEqual([0]);
  });

  it("a replay with no scheme keeps the bounty's one scheme", () => {
    const w = fresh();
    w.setAccepted([5]);
    w.replay();
    expect(w.getState().accepted).toEqual([5]);
    expect(w.getState().run).toBe(2);
  });
});

describe("the seeded world", () => {
  it("has proof-mode bounties that each accept exactly one known scheme", async () => {
    const gw = await createSimulatedGateway({ persist: false, bots: false });
    try {
      const all = await gw.listBounties();
      const proof = all.filter((b) => b.account.mode === 1);
      expect(proof.length).toBeGreaterThan(0);
      for (const b of proof) {
        const mask = b.account.schemes;
        expect(mask).toBeGreaterThan(0);
        expect(mask & (mask - 1), "a single bit").toBe(0);
      }
    } finally {
      gw.dispose();
    }
  });
});
