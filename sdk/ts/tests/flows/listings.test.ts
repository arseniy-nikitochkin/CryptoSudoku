// Listings (spec 7.3, 8 "Where the data comes from"), submissions, reads without a wallet, and a
// bounty re-created at the same address with a leftover submission (threat row 15).

import { describe, expect, it } from "vitest";
import { InvalidAccountError, InvalidStateError, WalletRequiredError } from "../../src/index.ts";
import { makeAsset } from "../support/svm/assets.ts";
import { board, solution } from "../support/svm/boards.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import { createWorld, NOW, SUBMISSION_SIZE } from "../support/svm/world.ts";

describe("listings", () => {
  async function fixture() {
    const world = await createWorld();
    const spl = await makeAsset(world, "spl");
    const [c1, c2, s1, s2] = await Promise.all([
      world.actor(),
      world.actor(),
      world.actor(),
      world.actor(),
    ]);
    await spl.fund(c1.address, 1_000_000n);
    const api = (w: typeof c1) => world.client(w).sudokuBounty;
    const b1 = await api(c1).createBounty({
      board: board(2),
      prize: { asset: "SOL", perWinner: 1_000_000n },
      winners: 2,
      schedule: { commitFor: 600, revealFor: 7_200 },
    });
    const b2 = await api(c1).createBounty({
      board: board(3),
      prize: spl.prize(1_000n),
      winners: 2,
      schedule: { commitFor: 600, revealFor: 7_200 },
    });
    const b3 = await api(c2).createBounty({
      board: board(2),
      prize: { asset: "SOL", perWinner: 1_000_000n },
      winners: 1,
      schedule: { commitFor: 100 + 0, revealFor: 3_600 },
    });
    // commitFor 100 is above the SDK's minimum of 90.
    const sdk1 = api(s1);
    const sdk2 = api(s2);
    await sdk1.commit({ bounty: b1.bounty, solution: solution(2) });
    await sdk1.commit({ bounty: b3.bounty, solution: solution(2) });
    await sdk2.commit({ bounty: b2.bounty, solution: solution(3) });
    await sdk2.commit({ bounty: b1.bounty, solution: solution(2) });
    const reader = world.readClient().sudokuBounty;
    return { world, spl, c1, c2, s1, s2, b1, b2, b3, reader, sdk1, sdk2 };
  }
  const ids = (list: { bounty: string }[]) => list.map((b) => b.bounty).sort();

  it("filters by phase, creator, solver, asset and board, alone and combined, with no wallet connected", async () => {
    const f = await fixture();
    // b3 commits close at NOW + 100, reveals open at NOW + 160.
    f.world.setUnix(NOW + 200n);
    const all = [f.b1.bounty, f.b2.bounty, f.b3.bounty].sort();
    expect(ids(await f.reader.listBounties())).toEqual(all);
    expect(ids(await f.reader.listBounties({ phase: "commit" }))).toEqual(
      [f.b1.bounty, f.b2.bounty].sort(),
    );
    expect(ids(await f.reader.listBounties({ phase: "reveal" }))).toEqual([f.b3.bounty]);
    expect(ids(await f.reader.listBounties({ phase: ["commit", "reveal"] }))).toEqual(all);
    expect(await f.reader.listBounties({ phase: "settlement" })).toEqual([]);
    expect(ids(await f.reader.listBounties({ creator: f.c1.address }))).toEqual(
      [f.b1.bounty, f.b2.bounty].sort(),
    );
    expect(ids(await f.reader.listBounties({ creator: f.c2.address }))).toEqual([f.b3.bounty]);
    expect(await f.reader.listBounties({ creator: f.c1.address, phase: "reveal" })).toEqual([]);
    expect(ids(await f.reader.listBounties({ creator: f.c2.address, phase: "reveal" }))).toEqual([
      f.b3.bounty,
    ]);
    expect(ids(await f.reader.listBounties({ solver: f.s1.address }))).toEqual(
      [f.b1.bounty, f.b3.bounty].sort(),
    );
    expect(ids(await f.reader.listBounties({ solver: f.s2.address }))).toEqual(
      [f.b1.bounty, f.b2.bounty].sort(),
    );
    expect(ids(await f.reader.listBounties({ solver: f.s1.address, phase: "commit" }))).toEqual([
      f.b1.bounty,
    ]);
    expect(
      await f.reader.listBounties({ solver: f.s1.address, creator: f.c1.address, phase: "reveal" }),
    ).toEqual([]);
    expect(
      ids(await f.reader.listBounties({ solver: f.s2.address, creator: f.c1.address })),
    ).toEqual([f.b1.bounty, f.b2.bounty].sort());
    expect(ids(await f.reader.listBounties({ asset: "SOL" }))).toEqual(
      [f.b1.bounty, f.b3.bounty].sort(),
    );
    expect(ids(await f.reader.listBounties({ asset: "spl-token" }))).toEqual([f.b2.bounty]);
    expect(await f.reader.listBounties({ asset: "token-2022" })).toEqual([]);
    expect(ids(await f.reader.listBounties({ asset: f.spl.mint as never }))).toEqual([f.b2.bounty]);
    expect(ids(await f.reader.listBounties({ boxSide: 3 }))).toEqual([f.b2.bounty]);
    // A solver with no submission, and a creator with no bounty.
    const nobody = await f.world.actor();
    expect(await f.reader.listBounties({ solver: nobody.address })).toEqual([]);
    expect(await f.reader.listBounties({ creator: nobody.address })).toEqual([]);
    // Listed statuses are computed with the chain's clock.
    const listed = (await f.reader.listBounties({ creator: f.c2.address }))[0];
    expect(listed?.phase).toBe("reveal");
    expect(listed?.commits).toBe(1);
    expect(listed?.clock.now).toBe(Number(NOW) + 200);
  });

  it("reads need no wallet; actions throw WalletRequiredError", async () => {
    const f = await fixture();
    const status = await f.reader.getStatus(f.b1.bounty);
    expect(status.solver).toBeUndefined();
    expect(status.commits).toBe(2);
    expect((await f.reader.getStatus(f.b1.bounty, { solver: f.s1.address })).solver?.seq).toBe(0);
    expect((await f.reader.getStatus(f.b1.bounty, { solver: f.s2.address })).solver?.seq).toBe(1);
    await rejectsWith(f.reader.claim({ bounty: f.b1.bounty }), WalletRequiredError);
  });

  it("listSubmissions: every submission by sequence number, and only the unpaid winners on request", async () => {
    const f = await fixture();
    const both = await f.reader.listSubmissions({ bounty: f.b1.bounty });
    expect(both.map((l) => [l.submission.solver, l.submission.seq, l.submission.state])).toEqual([
      [f.s1.address, 0, 1],
      [f.s2.address, 1, 1],
    ]);
    expect(both.every((l) => l.belongsToThisInstance && !l.isWinner)).toBe(true);
    expect(await f.reader.listSubmissions({ bounty: f.b1.bounty, winnersOnly: true })).toEqual([]);
    // N = 2: both reveal; seq 1 reveals alone so that it stays unpaid.
    f.world.setUnix(NOW + 660n);
    await f.sdk2.reveal({ bounty: f.b1.bounty, claim: false });
    await f.sdk1.reveal({ bounty: f.b1.bounty });
    const winners = await f.reader.listSubmissions({ bounty: f.b1.bounty, winnersOnly: true });
    expect(winners.map((l) => l.submission.solver)).toEqual([f.s2.address]);
    expect(winners[0]).toMatchObject({ isWinner: true, claimableNow: true, unpaidWinner: true });
    expect(winners[0]?.submission.lamports).toBe(f.world.rent(SUBMISSION_SIZE));
    // Paid: the claim closed solver 1's submission, so it no longer lists.
    expect(
      (await f.reader.listSubmissions({ bounty: f.b1.bounty })).map((l) => l.submission.solver),
    ).toEqual([f.s2.address]);
    await rejectsWith(f.reader.listSubmissions({ bounty: f.c1.address }), InvalidAccountError);
  });
});

describe("a bounty re-created at the same address (threat row 15)", () => {
  it("a leftover submission does not count: not an instance member, not listed, not revealable, replaceable, recoverable", async () => {
    const world = await createWorld();
    const creator = await world.actor();
    const [s0, s1] = await Promise.all([world.actor(), world.actor()]);
    const api = world.client(creator).sudokuBounty;
    const sdk0 = world.client(s0).sudokuBounty;
    const sdk1 = world.client(s1).sudokuBounty;
    const reader = world.readClient().sudokuBounty;
    const input = {
      board: board(2),
      prize: { asset: "SOL" as const, perWinner: 1_000_000n },
      winners: 2,
      schedule: { commitFor: 600, revealFor: 7_200 },
      id: 9n,
    };
    const first = await api.createBounty(input);
    const firstSlot = (await reader.getStatus(first.bounty)).account.createdSlot;
    await sdk0.commit({ bounty: first.bounty, solution: solution(2) });
    await sdk1.commit({ bounty: first.bounty, solution: solution(2) });
    world.setUnix(BigInt(first.revealDeadline));
    expect(await api.closeBounty({ bounty: first.bounty })).toMatchObject({ closed: true });
    expect(world.exists(first.bounty)).toBe(false);

    world.advance(10);
    const second = await api.createBounty(input);
    expect(second.bounty).toBe(first.bounty);
    const status = await reader.getStatus(second.bounty, { solver: s0.address });
    expect(status.account.createdSlot).toBeGreaterThan(firstSlot);
    expect(status.commits).toBe(0);
    // The leftover is read, and reported as belonging to an earlier bounty.
    expect(status.solver?.submission?.bountyCreatedSlot).toBe(firstSlot);
    expect(status.solver?.belongsToThisInstance).toBe(false);
    expect(status.solver?.outcome).toBe("none");
    expect(status.solver?.isWinner).toBe(false);
    expect(["commit", "recover-rent"]).toContain(status.solver?.nextAction.kind);
    expect(await reader.listSubmissions({ bounty: second.bounty })).toEqual([]);

    // Solver 1 recovers the rent of its leftover.
    const before = world.lamportsOf(s1.address);
    expect(await sdk1.recoverRent({ bounty: second.bounty })).toMatchObject({
      rentReturned: world.rent(SUBMISSION_SIZE),
    });
    expect(world.lamportsOf(s1.address)).toBe(before + world.rent(SUBMISSION_SIZE));

    // Solver 0 commits the same solution again: the leftover counts as none, so a transaction is sent and the sequence restarts.
    const sent = world.sent.length;
    const again = await sdk0.commit({ bounty: second.bounty, solution: solution(2) });
    expect(again.alreadyCommitted).toBe(false);
    expect(again.seq).toBe(0);
    expect(world.sent.length).toBe(sent + 1);
    const now = await reader.getStatus(second.bounty, { solver: s0.address });
    expect(now.solver?.belongsToThisInstance).toBe(true);
    expect(now.solver?.submission?.bountyCreatedSlot).toBe(now.account.createdSlot);
  });

  it("revealing a leftover submission is refused as stale, before anything is sent", async () => {
    const world = await createWorld();
    const creator = await world.actor();
    const s0 = await world.actor();
    const api = world.client(creator).sudokuBounty;
    const sdk0 = world.client(s0).sudokuBounty;
    const input = {
      board: board(2),
      prize: { asset: "SOL" as const, perWinner: 1_000_000n },
      winners: 1,
      schedule: { commitFor: 600, revealFor: 7_200 },
      id: 4n,
    };
    const first = await api.createBounty(input);
    await sdk0.commit({ bounty: first.bounty, solution: solution(2) });
    world.setUnix(BigInt(first.revealDeadline));
    await api.closeBounty({ bounty: first.bounty });
    world.advance(5);
    const second = await api.createBounty(input);
    world.setUnix(BigInt(second.commitDeadline + 60));
    const sent = world.sent.length;
    const e = await rejectsWith(
      sdk0.reveal({ bounty: second.bounty, solution: solution(2) }),
      InvalidStateError,
    );
    expect(e.reason).toBe("stale-submission");
    expect(e.programError).toBe("StaleSubmission");
    expect(world.sent.length).toBe(sent);
  });
});
