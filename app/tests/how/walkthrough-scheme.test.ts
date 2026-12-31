/**
 * One scheme per bounty in the walkthrough and the seed (spec 8, "Proof-mode preview in phase 1";
 * 15.2): the walkthrough's bounty accepts one scheme, a replay as another scheme accepts only
 * that one, and the seeded proof-mode bounty accepts one scheme.
 */

import { afterEach, describe, expect, it } from "vitest";
import { SCHEMES } from "../../src/chain/schemes.ts";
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
    expect(state.accepted).toEqual([1]);
    expect(state.scheme).toBe(1);
  });

  it("choosing a scheme for the bounty accepts exactly that one, and it is the one the solver proves with", () => {
    const w = fresh();
    w.setAccepted([65_003]);
    expect(w.getState().accepted).toEqual([65_003]);
    expect(w.getState().scheme).toBe(65_003);
    w.setAccepted([65_002]);
    expect(w.getState().accepted).toEqual([65_002]);
    expect(w.getState().scheme).toBe(65_002);
    w.setAccepted([3]);
    expect(w.getState().accepted).toEqual([3]);
    expect(w.getState().scheme).toBe(3);
  });

  it("a list of several offered at once keeps one scheme, never several", () => {
    const w = fresh();
    w.setAccepted([2, 3]);
    expect(w.getState().accepted).toHaveLength(1);
    expect(w.getState().accepted).toEqual([2]);
  });

  it("an empty choice changes nothing: the bounty still accepts its one scheme", () => {
    const w = fresh();
    w.setAccepted([3]);
    w.setAccepted([]);
    expect(w.getState().accepted).toEqual([3]);
  });

  it("a replay as another scheme accepts only that scheme, and does not add it to the list", () => {
    const w = fresh();
    w.replay({ scheme: 65_003 });
    expect(w.getState().accepted).toEqual([65_003]);
    expect(w.getState().scheme).toBe(65_003);
    w.replay({ scheme: 65_002 });
    expect(w.getState().accepted).toEqual([65_002]);
    w.replay({ scheme: 1 });
    expect(w.getState().accepted).toEqual([1]);
  });

  it("a replay with no scheme keeps the bounty's one scheme", () => {
    const w = fresh();
    w.setAccepted([65_003]);
    w.replay();
    expect(w.getState().accepted).toEqual([65_003]);
    expect(w.getState().run).toBe(2);
  });
});

describe("the seeded world", () => {
  it("has proof-mode bounties that each name one scheme the simulation knows", async () => {
    const gw = await createSimulatedGateway({ persist: false, bots: false });
    try {
      const all = await gw.listBounties();
      const proof = all.filter((b) => b.account.mode === 1);
      expect(proof.length).toBeGreaterThan(0);
      for (const b of proof) {
        expect(
          SCHEMES.map((x) => x.id),
          `scheme ${b.account.scheme} of ${b.account.address}`,
        ).toContain(b.account.scheme);
      }
    } finally {
      gw.dispose();
    }
  });
});
