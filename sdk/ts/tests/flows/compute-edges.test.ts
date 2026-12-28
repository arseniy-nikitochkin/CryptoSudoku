// Cases at the edges of the compute limit the SDK sets (spec 7.2 "Compute limit", 5.8, threat row
// 16): every cell given, lamports already at the addresses, tokens put into the vault after the
// SDK's read, and the forms of the close. Each action must land below the limit it sets.

import type { Address, Signature, Transaction } from "@solana/kit";
import { findBountyPda, findSubmissionPda } from "@sudoku-bounty/client";
import { describe, expect, it } from "vitest";
import { Board, type Transport } from "../../src/index.ts";
import { type AssetKind, makeAsset } from "../support/svm/assets.ts";
import { board, SIDES, type Side, solution, solved } from "../support/svm/boards.ts";
import { Recorder, type Row } from "../support/svm/compute.ts";
import { createWorld, NOW } from "../support/svm/world.ts";

const SCHEDULE = { commitFor: 600, revealFor: 7_200 };
const REVEAL_DEADLINE = NOW + 600n + 60n + 7_200n;
const bountyPda = async (creator: Address, id: bigint) => (await findBountyPda({ creator, id }))[0];
const submissionPda = async (bounty: Address, solver: Address) =>
  (await findSubmissionPda({ bounty, solver }))[0];
const sideName = (side: Side) => `${side * side}x${side * side}`;

/** Ids that differ in every byte, so that the bumps vary. */
const ids = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    BigInt.asUintN(64, (BigInt(i) + 1n) * 0x9e37_79b9_7f4a_7c15n),
  );

describe("create with every cell given", () => {
  for (const kind of ["sol", "t22ext"] as const) {
    for (const side of SIDES) {
      it(`${kind} ${sideName(side)}: 20 bounties land below the limit`, async () => {
        const world = await createWorld();
        const asset = await makeAsset(world, kind);
        const creator = await world.actor(1_000_000_000_000n);
        if (!asset.isSol) await asset.fund(creator.address, 1_000_000_000n);
        const rec = new Recorder(world, kind, side);
        const full = Board.fromCells(solved(side), side);
        for (const id of ids(20)) {
          const created = await rec.run("create", (o) =>
            world.client(creator).sudokuBounty.createBounty(
              {
                board: full,
                prize: asset.prize(asset.isSol ? 1_000_000n : 1_000n),
                winners: 2,
                schedule: SCHEDULE,
                id,
              },
              o,
            ),
          );
          expect(created, rec.problems.join("; ")).not.toBeNull();
        }
        expect(rec.rows).toHaveLength(20);
        expect(rec.problems).toEqual([]);
        expect(rec.ratios).toEqual([]);
      });
    }
  }
});

describe("a few lamports already at an address (threat row 16)", () => {
  const few = (i: number) => BigInt(1 + i * 7); // below any rent
  for (const kind of ["sol", "spl", "t22", "t22ext"] as const) {
    it(`${kind}: create with lamports at the Bounty address, 20 addresses`, async () => {
      const world = await createWorld();
      const asset = await makeAsset(world, kind);
      const creator = await world.actor(1_000_000_000_000n);
      if (!asset.isSol) await asset.fund(creator.address, 1_000_000_000n);
      const rec = new Recorder(world, kind, 2);
      for (const [i, id] of ids(20).entries()) {
        world.fund(await bountyPda(creator.address, id), few(i));
        const created = await rec.run("create", (o) =>
          world.client(creator).sudokuBounty.createBounty(
            {
              board: board(2),
              prize: asset.prize(asset.isSol ? 1_000_000n : 1_000n),
              winners: 2,
              schedule: SCHEDULE,
              id,
            },
            o,
          ),
        );
        expect(created).not.toBeNull();
      }
      expect(rec.problems).toEqual([]);
      expect(rec.ratios).toEqual([]);
    });

    if (kind !== "sol") {
      it(`${kind}: create with lamports at the vault's address, 20 addresses`, async () => {
        const world = await createWorld();
        const asset = await makeAsset(world, kind);
        const creator = await world.actor(1_000_000_000_000n);
        await asset.fund(creator.address, 1_000_000_000n);
        const rec = new Recorder(world, kind, 2);
        for (const [i, id] of ids(20).entries()) {
          const bounty = await bountyPda(creator.address, id);
          world.fund((await asset.ata(bounty)) as Address, few(i));
          const created = await rec.run("create", (o) =>
            world.client(creator).sudokuBounty.createBounty(
              {
                board: board(2),
                prize: asset.prize(1_000n),
                winners: 2,
                schedule: SCHEDULE,
                id,
              },
              o,
            ),
          );
          expect(created).not.toBeNull();
        }
        expect(rec.problems).toEqual([]);
        expect(rec.ratios).toEqual([]);
      });
    }

    it(`${kind}: commit with lamports at the Submission address, 20 addresses`, async () => {
      const world = await createWorld();
      const asset = await makeAsset(world, kind);
      const creator = await world.actor(1_000_000_000_000n);
      if (!asset.isSol) await asset.fund(creator.address, 1_000_000_000n);
      const created = await world.client(creator).sudokuBounty.createBounty({
        board: board(2),
        prize: asset.prize(asset.isSol ? 1_000_000n : 1_000n),
        winners: 2,
        schedule: SCHEDULE,
      });
      const rec = new Recorder(world, kind, 2);
      for (let i = 0; i < 20; i++) {
        const solver = await world.actor();
        world.fund(await submissionPda(created.bounty, solver.address), few(i));
        const committed = await rec.run("commit", (o) =>
          world
            .client(solver)
            .sudokuBounty.commit({ bounty: created.bounty, solution: solution(2) }, o),
        );
        expect(committed).not.toBeNull();
      }
      expect(rec.problems).toEqual([]);
      expect(rec.ratios).toEqual([]);
    });
  }
});

describe("close when tokens were put into the vault after the SDK's read", () => {
  for (const kind of ["spl", "t22", "t22ext"] as const) {
    it(`${kind}: the refund, the leftover and the close land below the limit`, async () => {
      const world = await createWorld();
      const asset = await makeAsset(world, kind);
      const creator = await world.actor();
      const winner = await world.actor();
      const donor = await world.actor();
      await asset.fund(creator.address, 10_000n);
      await asset.fund(donor.address, 5_000n);
      const mint = asset.mint as Address;
      const program = asset.program as Address;
      let armed = false;
      let donated = 0n;
      const transport: Transport = {
        ...world.transport,
        async sendTransaction(tx: Transaction, signature: Signature) {
          if (armed) {
            armed = false;
            const bounty = created.bounty;
            world.state.keepBlockhash = true;
            await world.transferTokens(
              program,
              mint,
              (await asset.ata(donor.address)) as Address,
              (await asset.ata(bounty)) as Address,
              donor,
              5_000n,
            );
            world.state.keepBlockhash = false;
            donated = 5_000n;
          }
          return world.transport.sendTransaction(tx, signature);
        },
      };
      const created = await world.client(creator).sudokuBounty.createBounty({
        board: board(2),
        prize: asset.prize(1_000n),
        winners: 2,
        schedule: SCHEDULE,
      });
      await world.client(winner).sudokuBounty.commit({
        bounty: created.bounty,
        solution: solution(2),
      });
      world.setUnix(NOW + 660n);
      await world.client(winner).sudokuBounty.reveal({ bounty: created.bounty });
      world.setUnix(REVEAL_DEADLINE);
      const before = await asset.balance(creator.address);
      const rec = new Recorder(world, kind, 2);
      armed = true;
      const closed = await rec.run("close", (o) =>
        world
          .client(creator, { transport })
          .sudokuBounty.closeBounty({ bounty: created.bounty }, o),
      );
      expect(closed, rec.problems.join("; ")).not.toBeNull();
      expect(donated).toBe(5_000n);
      // One prize was paid; the other, and the donation, return to the creator.
      expect(await asset.balance(creator.address)).toBe(before + 1_000n + 5_000n);
      expect(world.exists(created.bounty)).toBe(false);
      expect(rec.problems).toEqual([]);
    });
  }
});

/** The four forms of the close, as tests of their own. */
type Form = "refund and close" | "refund only" | "close only" | "refund, sweep and close";

async function closeForm(
  kind: AssetKind,
  form: Form,
): Promise<{ rows: Row[]; problems: string[] }> {
  const world = await createWorld();
  const asset = await makeAsset(world, kind);
  const creator = await world.actor();
  const winner = await world.actor();
  const donor = await world.actor();
  await asset.fund(creator.address, 10_000n);
  await asset.fund(donor.address, 1_000n);
  const winners = form === "close only" ? 1 : 2;
  const api = world.client(creator).sudokuBounty;
  const created = await api.createBounty({
    board: board(2),
    prize: asset.prize(1_000n),
    winners,
    schedule: SCHEDULE,
  });
  await world.client(winner).sudokuBounty.commit({ bounty: created.bounty, solution: solution(2) });
  world.setUnix(NOW + 660n);
  // "refund only": a winner who has not claimed, so the accounts stay open.
  await world
    .client(winner)
    .sudokuBounty.reveal({ bounty: created.bounty, claim: form !== "refund only" });
  if (form === "refund, sweep and close") {
    await world.transferTokens(
      asset.program as Address,
      asset.mint as Address,
      (await asset.ata(donor.address)) as Address,
      (await asset.ata(created.bounty)) as Address,
      donor,
      1_000n,
    );
  }
  world.setUnix(REVEAL_DEADLINE);
  const rec = new Recorder(world, kind, 2);
  const closed = await rec.run("close", (o) => api.closeBounty({ bounty: created.bounty }, o));
  expect(closed).not.toBeNull();
  const open = world.exists(created.bounty);
  expect(open).toBe(form === "refund only");
  return { rows: rec.rows, problems: rec.problems };
}

// The costliest form of the close of docs/compute.md, per kind: the SDK's limit may be up to three
// times this, since a close that moves no tokens always has to cover a leftover in the vault.
const COSTLIEST: Record<"spl" | "t22" | "t22ext", number> = {
  spl: 5_189,
  t22: 10_534,
  t22ext: 15_616,
};

describe("the forms of the close", () => {
  const forms: Form[] = [
    "refund and close",
    "refund only",
    "close only",
    "refund, sweep and close",
  ];
  for (const kind of ["spl", "t22", "t22ext"] as const) {
    for (const form of forms) {
      it(`${kind}: ${form}`, async () => {
        const { rows, problems } = await closeForm(kind, form);
        expect(rows).toHaveLength(1);
        expect(problems).toEqual([]);
        const [row] = rows as [Row];
        expect(row.limit).toBeLessThanOrEqual(3 * COSTLIEST[kind]);
      });
    }
  }
});
