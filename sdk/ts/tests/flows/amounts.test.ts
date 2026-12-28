// Amounts and ids above 2^53, a total with a remainder (spec 5.6 "Amounts"), and the fee the SDK
// reports against the fee the chain charged (spec 7.2 "Priority fee").

import { describe, expect, it } from "vitest";
import { type ProgressReport, splitPrize } from "../../src/index.ts";
import { makeAsset } from "../support/svm/assets.ts";
import { board, solution, solved } from "../support/svm/boards.ts";
import { createWorld, NOW, SUBMISSION_SIZE } from "../support/svm/world.ts";

const SCHEDULE = { commitFor: 600, revealFor: 7_200 };

describe("ids above 2^53", () => {
  for (const id of [2n ** 53n + 1n, 2n ** 63n, 2n ** 64n - 1n, 0n]) {
    it(`id ${id}: the bounty is created, found and used`, async () => {
      const world = await createWorld();
      const creator = await world.actor();
      const solver = await world.actor();
      const api = world.client(creator).sudokuBounty;
      const created = await api.createBounty({
        board: board(2),
        prize: { asset: "SOL", perWinner: 1_000_000n },
        winners: 1,
        schedule: SCHEDULE,
        id,
      });
      expect(created.id).toBe(id);
      const status = await api.getStatus(created.bounty);
      expect(status.account.id).toBe(id);
      expect((await api.listBounties({ creator: creator.address }))[0]?.account.id).toBe(id);
      await world
        .client(solver)
        .sudokuBounty.commit({ bounty: created.bounty, solution: solution(2) });
      world.setUnix(NOW + 660n);
      expect(
        (await world.client(solver).sudokuBounty.reveal({ bounty: created.bounty })).claimed,
      ).toBe(true);
    });
  }

  it("a random id is a u64, and two creations get different addresses", async () => {
    const world = await createWorld();
    const creator = await world.actor();
    const api = world.client(creator).sudokuBounty;
    const input = {
      board: board(2),
      prize: { asset: "SOL" as const, perWinner: 1n },
      winners: 1,
      schedule: SCHEDULE,
    };
    const a = await api.createBounty(input);
    const b = await api.createBounty(input);
    expect(a.bounty).not.toBe(b.bounty);
    for (const id of [a.id, b.id]) {
      expect(id).toBeGreaterThanOrEqual(0n);
      expect(id).toBeLessThan(2n ** 64n);
    }
  });
});

describe("prizes above 2^53", () => {
  it("SOL: per winner 2^60, four winners (a total of 2^62), exact deposit and payout", async () => {
    const world = await createWorld();
    const total = 2n ** 62n;
    const creator = await world.actor(total + 10_000_000_000n);
    const solver = await world.actor();
    const api = world.client(creator).sudokuBounty;
    const before = world.lamportsOf(creator.address);
    const created = await api.createBounty({
      board: board(2),
      prize: { asset: "SOL", perWinner: 2n ** 60n },
      winners: 4,
      schedule: SCHEDULE,
    });
    expect(before - world.lamportsOf(creator.address)).toBe(total + world.rent(536));
    const status = await api.getStatus(created.bounty);
    expect(status.prize).toEqual({ perWinner: 2n ** 60n, total, refundable: total });
    await world
      .client(solver)
      .sudokuBounty.commit({ bounty: created.bounty, solution: solution(2) });
    world.setUnix(NOW + 660n);
    const before2 = world.lamportsOf(solver.address);
    const r = await world.client(solver).sudokuBounty.reveal({ bounty: created.bounty });
    expect(r.prize).toBe(2n ** 60n);
    expect(world.lamportsOf(solver.address)).toBe(
      before2 + 2n ** 60n + world.rent(SUBMISSION_SIZE),
    );
    // The refund of the three unwon prizes at the end.
    world.setUnix(BigInt(created.revealDeadline));
    const creatorBefore = world.lamportsOf(creator.address);
    const done = await api.closeBounty({ bounty: created.bounty });
    expect(done.refunded).toBe(3n * 2n ** 60n);
    expect(world.lamportsOf(creator.address)).toBe(
      creatorBefore + 3n * 2n ** 60n + world.rent(536),
    );
  });

  for (const kind of ["spl", "t22"] as const) {
    it(`${kind}: per winner 2^62, two winners (a total of 2^63), exact vault, payout and refund`, async () => {
      const world = await createWorld();
      const asset = await makeAsset(world, kind);
      const creator = await world.actor();
      const solver = await world.actor();
      await asset.fund(creator.address, 2n ** 63n + 5n);
      const api = world.client(creator).sudokuBounty;
      const created = await api.createBounty({
        board: board(2),
        prize: asset.prize(2n ** 62n),
        winners: 2,
        schedule: SCHEDULE,
      });
      const vault = (await asset.ata(created.bounty)) as never;
      expect(world.tokenBalance(vault)).toBe(2n ** 63n);
      expect(await asset.balance(creator.address)).toBe(5n);
      await world
        .client(solver)
        .sudokuBounty.commit({ bounty: created.bounty, solution: solution(2) });
      world.setUnix(NOW + 660n);
      await world.client(solver).sudokuBounty.reveal({ bounty: created.bounty });
      expect(await asset.balance(solver.address)).toBe(2n ** 62n);
      world.setUnix(BigInt(created.revealDeadline));
      await api.closeBounty({ bounty: created.bounty });
      expect(await asset.balance(creator.address)).toBe(5n + 2n ** 62n);
    });
  }
});

describe("a total with a remainder", () => {
  it("splitPrize rounds down and reports the rest", () => {
    expect(splitPrize(1_000_000_007n, 3)).toEqual({
      perWinner: 333_333_335n,
      deposited: 1_000_000_005n,
      remainder: 2n,
    });
    expect(splitPrize(10n, 5)).toEqual({ perWinner: 2n, deposited: 10n, remainder: 0n });
    expect(splitPrize(2n ** 63n + 1n, 32)).toEqual({
      perWinner: (2n ** 63n + 1n) / 32n,
      deposited: 2n ** 63n,
      remainder: 1n,
    });
    expect(splitPrize(7n, 7)).toEqual({ perWinner: 1n, deposited: 7n, remainder: 0n });
  });

  it("SOL and tokens: only the whole part is deposited, and the result says how it rounded", async () => {
    const world = await createWorld();
    const asset = await makeAsset(world, "spl");
    const creator = await world.actor();
    await asset.fund(creator.address, 2_000_000_000n);
    const api = world.client(creator).sudokuBounty;
    const before = world.lamportsOf(creator.address);
    const sol = await api.createBounty({
      board: board(2),
      prize: { asset: "SOL", total: 1_000_000_007n },
      winners: 3,
      schedule: SCHEDULE,
    });
    expect(sol.split).toEqual({
      perWinner: 333_333_335n,
      deposited: 1_000_000_005n,
      remainder: 2n,
    });
    expect(sol.prizePerWinner).toBe(333_333_335n);
    expect(before - world.lamportsOf(creator.address)).toBe(1_000_000_005n + world.rent(536));
    const token = await api.createBounty({
      board: board(2),
      prize: { mint: asset.mint as never, total: 1_000_000_007n },
      winners: 3,
      schedule: SCHEDULE,
    });
    expect(token.split?.remainder).toBe(2n);
    expect(world.tokenBalance((await asset.ata(token.bounty)) as never)).toBe(1_000_000_005n);
    expect(await asset.balance(creator.address)).toBe(2_000_000_000n - 1_000_000_005n);
    const status = await api.getStatus(token.bounty);
    expect(status.prize).toEqual({
      perWinner: 333_333_335n,
      total: 1_000_000_005n,
      refundable: 1_000_000_005n,
    });
  });
});

describe("the fee", () => {
  it("the fee the SDK reports is the fee the chain charged (one signature)", async () => {
    const world = await createWorld();
    const creator = await world.actor();
    const api = world.client(creator, { selfPay: true }).sudokuBounty;
    const before = world.lamportsOf(creator.address);
    const created = await api.createBounty({
      board: board(2),
      prize: { asset: "SOL", perWinner: 1_000_000n },
      winners: 1,
      schedule: SCHEDULE,
    });
    expect(before - world.lamportsOf(creator.address)).toBe(
      1_000_000n + world.rent(536) + created.feeLamports,
    );
  });

  it("the priority fee never exceeds the cap: 5,000 lamports for a small SOL prize, 10,000,000 for a large one", async () => {
    for (const [perWinner, cap] of [
      [100_000n, 5_000n],
      [10n ** 9n * 100n, 10_000_000n], // 100 SOL per winner: a hundredth is above the 10,000,000 ceiling
    ] as const) {
      const world = await createWorld({ recentFees: [10n ** 12n] });
      const creator = await world.actor(10n ** 12n);
      const api = world.client(creator, { selfPay: true }).sudokuBounty;
      const reports: ProgressReport[] = [];
      const created = await api.createBounty(
        { board: board(2), prize: { asset: "SOL", perWinner }, winners: 1, schedule: SCHEDULE },
        { onProgress: (r) => reports.push(r) },
      );
      const signed = reports.find((r) => r.type === "signed");
      expect(signed?.type === "signed" && signed.capped).toBe(true);
      expect(created.feeLamports - 5_000n).toBeLessThanOrEqual(cap);
      expect(created.feeLamports - 5_000n).toBeGreaterThan(cap - 10n);
    }
    void solved;
  });

  it("a cap the caller sets replaces the default", async () => {
    const world = await createWorld({ recentFees: [10n ** 12n] });
    const creator = await world.actor();
    const api = world.client(creator, { selfPay: true }).sudokuBounty;
    const created = await api.createBounty(
      {
        board: board(2),
        prize: { asset: "SOL", perWinner: 100_000n },
        winners: 1,
        schedule: SCHEDULE,
      },
      { maxPriorityFeeLamports: 777n },
    );
    expect(created.feeLamports - 5_000n).toBeLessThanOrEqual(777n);
    expect(created.feeLamports - 5_000n).toBeGreaterThan(767n);
  });
});
