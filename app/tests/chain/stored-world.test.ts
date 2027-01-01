/**
 * The simulation's persisted world (spec 8 "Before the SDK exists"): a stored
 * world is loaded only when every field has the shape this version writes;
 * anything else is replaced by a fresh seed instead of loading and failing
 * later.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemorySolutionStore } from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { parseWorld, readWorldText, WORLD_STORAGE_KEY } from "../../src/chain/simulated/world.ts";
import { createSol, puzzle } from "../helpers/sim.ts";

let open: SimulatedGateway[] = [];
beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  for (const gw of open) gw.dispose();
  open = [];
  localStorage.clear();
});

async function start(): Promise<SimulatedGateway> {
  const gw = await createSimulatedGateway({
    persist: true,
    bots: false,
    solutionStore: createMemorySolutionStore(),
  });
  gw.simulation.setSpeed(16);
  open.push(gw);
  return gw;
}

/** A saved world with one bounty of ours, as text. */
async function savedWorldWithBounty() {
  const first = await start();
  const creator = await first.simulation.addDemoSigner();
  const made = await createSol(
    { gw: first } as unknown as Parameters<typeof createSol>[0],
    creator,
    puzzle(2, 4),
  );
  first.persistNow();
  const text = readWorldText();
  if (text === null) throw new Error("nothing saved");
  first.dispose();
  open = open.filter((g) => g !== first);
  return { text, bounty: made.bounty, seededAt: first.world.seededAt };
}

/** Edits the saved text's JSON (maps and bigints stay in their `$` forms). */
function edit(text: string, change: (world: Record<string, unknown>) => void): string {
  const world = JSON.parse(text) as Record<string, unknown>;
  change(world);
  return JSON.stringify(world);
}

describe("a stored world with a bad field is replaced by a fresh seed", () => {
  it("control: an untouched stored world is loaded, with its bounty", async () => {
    const saved = await savedWorldWithBounty();
    expect(parseWorld(saved.text)).not.toBeNull();
    const again = await start();
    expect(again.world.bounties.has(saved.bounty)).toBe(true);
    expect(again.world.seededAt).toBe(saved.seededAt);
  });

  const bad: [string, (w: Record<string, unknown>) => void][] = [
    [
      "a slot that is a string",
      (w) => {
        w.slot = "12";
      },
    ],
    [
      "a negative slot",
      (w) => {
        w.slot = -5;
      },
    ],
    [
      "a field of the wrong type (botsEnabled)",
      (w) => {
        w.botsEnabled = "yes";
      },
    ],
    [
      "a missing field (savedAt)",
      (w) => {
        delete w.savedAt;
      },
    ],
    [
      "an extra field",
      (w) => {
        w.extra = 1;
      },
    ],
    [
      "a version before this one (2)",
      (w) => {
        w.version = 2;
      },
    ],
    [
      "the version before this one (3), which has no proof uploads",
      (w) => {
        w.version = 3;
      },
    ],
    [
      "a later version (5)",
      (w) => {
        w.version = 5;
      },
    ],
    [
      "a bounty with the old `schemes` bitmask in place of `scheme` (a world of before proof mode named one scheme)",
      (w) => {
        const map = (w.bounties as { $map: [string, Record<string, unknown>][] }).$map;
        const first = map[0];
        if (!first) throw new Error("no bounty in the saved world");
        delete first[1].scheme;
        first[1].schemes = 0;
      },
    ],
    [
      "a bounty whose scheme is not a number",
      (w) => {
        const map = (w.bounties as { $map: [string, Record<string, unknown>][] }).$map;
        const first = map[0];
        if (!first) throw new Error("no bounty in the saved world");
        first[1].scheme = "1";
      },
    ],
    [
      "a bounty with a board size outside 5.5",
      (w) => {
        const map = (w.bounties as { $map: [string, Record<string, unknown>][] }).$map;
        const first = map[0];
        if (!first) throw new Error("no bounty in the saved world");
        first[1].boxSide = 5;
      },
    ],
    [
      "a mint with an extension nobody named",
      (w) => {
        const map = (w.mints as { $map: [string, Record<string, unknown>][] }).$map;
        const first = map[0];
        if (!first) throw new Error("no mint in the saved world");
        first[1].extensions = ["Bogus"];
      },
    ],
    [
      "a submission commitment of 31 bytes",
      (w) => {
        const map = (w.submissions as { $map: unknown[] }).$map;
        map.push([
          "x",
          {
            address: "x",
            discriminator: 2,
            version: 1,
            bump: 1,
            state: 1,
            bounty: "b",
            solver: "s",
            commitment: { $bytes: "00".repeat(31) },
            seq: 0,
            bountyCreatedSlot: 0,
          },
        ]);
      },
    ],
  ];
  for (const [name, change] of bad) {
    it(`${name}`, async () => {
      const saved = await savedWorldWithBounty();
      const corrupted = edit(saved.text, change);
      expect(parseWorld(corrupted)).toBeNull();
      localStorage.setItem(WORLD_STORAGE_KEY, corrupted);
      const gw = await start();
      // Fresh: not the stored world, so our bounty is not in it, and it was seeded anew.
      expect(gw.world.bounties.has(saved.bounty)).toBe(false);
      expect(gw.world.seededAt).toBeGreaterThanOrEqual(saved.seededAt);
      expect(gw.world.version).toBe(4);
      // It works, and what it saved is a valid world.
      expect((await gw.getClock()).slot).toBeGreaterThan(0);
      expect((await gw.listAssets()).length).toBeGreaterThan(1);
      gw.persistNow();
      const rewritten = readWorldText();
      expect(rewritten).not.toBeNull();
      expect(parseWorld(rewritten ?? "")).not.toBeNull();
    });
  }

  it("a world this version saves says version 4", async () => {
    const saved = await savedWorldWithBounty();
    expect((JSON.parse(saved.text) as { version: number }).version).toBe(4);
  });

  it("text that is not JSON is replaced too", async () => {
    localStorage.setItem(WORLD_STORAGE_KEY, "{broken");
    const gw = await start();
    expect((await gw.listAssets()).length).toBeGreaterThan(1);
    gw.persistNow();
    expect(parseWorld(readWorldText() ?? "")).not.toBeNull();
  });
});
