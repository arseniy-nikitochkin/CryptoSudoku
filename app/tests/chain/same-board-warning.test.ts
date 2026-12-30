/**
 * The same-board warning (spec 8 "Warnings"): another bounty still in its commit
 * phase counts as the same board when the filled cells of one contain those of
 * the other, because a solution of the fuller board solves both. A bounty whose
 * own board has no filled cells is warned only about others like it. Another
 * size is never the same. Read through the status the screens read, on the
 * simulation and on the devnet adapter (the real program on LiteSVM).
 */

import { describe, expect, it } from "vitest";
import type { Address } from "../../src/chain/types.ts";
import {
  createInput as adapterInput,
  adapterWorld,
  COMMIT_FOR,
  setupAdapterEnv,
} from "../helpers/adapter/world.ts";
import { boot, createInput as simInput } from "../helpers/sim.ts";

setupAdapterEnv();

const cells = (size: number, filled: Record<number, number> = {}): Uint8Array => {
  const out = new Uint8Array(size);
  for (const [i, v] of Object.entries(filled)) out[Number(i)] = v;
  return out;
};

interface Case {
  readonly name: string;
  readonly own: { box: 2 | 3; givens: Uint8Array };
  readonly other: { box: 2 | 3; givens: Uint8Array };
  /** Whether `own`'s status warns about `other`. */
  readonly ownWarned: boolean;
  /** Whether `other`'s status warns about `own`. */
  readonly otherWarned: boolean;
}

const ONE = cells(16, { 0: 1 });
const TWO = cells(16, { 0: 1, 1: 2 });
const OTHER_DIGIT = cells(16, { 0: 2 });
const OTHER_CELL = cells(16, { 5: 1 });
const EMPTY = cells(16);

const CASES: readonly Case[] = [
  {
    name: "identical boards",
    own: { box: 2, givens: TWO },
    other: { box: 2, givens: cells(16, { 0: 1, 1: 2 }) },
    ownWarned: true,
    otherWarned: true,
  },
  {
    name: "the other has one more filled cell, and the other way round",
    own: { box: 2, givens: ONE },
    other: { box: 2, givens: TWO },
    ownWarned: true,
    otherWarned: true,
  },
  {
    name: "a cell filled differently",
    own: { box: 2, givens: ONE },
    other: { box: 2, givens: OTHER_DIGIT },
    ownWarned: false,
    otherWarned: false,
  },
  {
    name: "the same digit in another cell",
    own: { box: 2, givens: ONE },
    other: { box: 2, givens: OTHER_CELL },
    ownWarned: false,
    otherWarned: false,
  },
  {
    name: "each has a filled cell the other lacks",
    own: { box: 2, givens: cells(16, { 0: 1, 1: 2 }) },
    other: { box: 2, givens: cells(16, { 0: 1, 2: 3 }) },
    ownWarned: false,
    otherWarned: false,
  },
  {
    name: "another size",
    own: { box: 2, givens: cells(16, { 0: 1 }) },
    other: { box: 3, givens: cells(81, { 0: 1 }) },
    ownWarned: false,
    otherWarned: false,
  },
  {
    name: "another size, both empty",
    own: { box: 2, givens: EMPTY },
    other: { box: 3, givens: cells(81) },
    ownWarned: false,
    otherWarned: false,
  },
  {
    name: "own board empty, the other filled: own is not warned, the filled one is",
    own: { box: 2, givens: EMPTY },
    other: { box: 2, givens: TWO },
    ownWarned: false,
    otherWarned: true,
  },
  {
    name: "both empty",
    own: { box: 2, givens: EMPTY },
    other: { box: 2, givens: cells(16) },
    ownWarned: true,
    otherWarned: true,
  },
];

interface Net {
  create(spec: Case["own"]): Promise<Address>;
  warns(bounty: Address, about: Address): Promise<boolean>;
  /** Moves the clock past the commit deadline of `bounty`. */
  pastCommits(bounty: Address): Promise<void>;
  done(): void;
}

type WarnedBounty = {
  readonly status: {
    readonly warnings: readonly { kind: string; bounties?: readonly Address[] }[];
  };
} | null;

function warnsAbout(view: WarnedBounty, about: Address): boolean {
  if (!view) throw new Error("no bounty");
  return view.status.warnings.some(
    (w) => w.kind === "same-board-in-commit" && (w.bounties ?? []).includes(about),
  );
}

async function simulation(): Promise<Net> {
  const sim = await boot();
  const creator = await sim.signer();
  return {
    create: async (spec) => {
      const p = { box: spec.box, givens: spec.givens, solution: new Uint8Array(0) };
      return (await sim.gw.createBounty(simInput(p), { signer: creator })).bounty;
    },
    warns: async (bounty, about) => warnsAbout(await sim.gw.getBounty(bounty), about),
    pastCommits: (bounty) => sim.gw.simulation.jumpTo(bounty, "commit-deadline").then(() => {}),
    done: () => sim.gw.dispose(),
  };
}

async function adapter(): Promise<Net> {
  const w = await adapterWorld();
  const gateway = w.gateway();
  const creator = await w.actor("creator");
  return {
    create: async (spec) =>
      (
        await gateway.createBounty(adapterInput({ boxSide: spec.box, givens: spec.givens }), {
          signer: creator.signer,
        })
      ).bounty,
    warns: async (bounty, about) => warnsAbout(await gateway.getBounty(bounty), about),
    pastCommits: async () => w.advance(COMMIT_FOR + 1),
    done: () => w.dispose(),
  };
}

for (const [network, open] of [
  ["simulation", simulation],
  ["devnet adapter", adapter],
] as const) {
  describe(`same board, ${network}`, () => {
    for (const c of CASES) {
      it(c.name, async () => {
        const net = await open();
        try {
          const own = await net.create(c.own);
          const other = await net.create(c.other);
          expect(own).not.toBe(other);
          expect(await net.warns(own, other), "own warned about other").toBe(c.ownWarned);
          expect(await net.warns(other, own), "other warned about own").toBe(c.otherWarned);
        } finally {
          net.done();
        }
      });
    }

    it("a bounty with the same board whose commits have closed is not warned about", async () => {
      const net = await open();
      try {
        const other = await net.create({ box: 2, givens: ONE });
        await net.pastCommits(other);
        const own = await net.create({ box: 2, givens: ONE });
        expect(await net.warns(own, other)).toBe(false);
      } finally {
        net.done();
      }
    });
  });
}
