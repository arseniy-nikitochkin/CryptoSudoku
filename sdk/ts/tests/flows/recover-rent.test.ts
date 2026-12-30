// `recoverRent`, in the action and at the instruction level (spec 7.2 "Recovering rent"): a
// Submission that can still be revealed or paid is refused with one typed error by both, and a
// Submission that will never be paid is allowed by both (reveal window over, a refund made, the
// bounty gone, a Submission of an earlier bounty instance, one that can no longer win).

import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { InvalidStateError } from "../../src/index.ts";
import { board, solution } from "../support/svm/boards.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import {
  addr,
  COMMIT_FOR,
  commitAll,
  create,
  GAP,
  REVEAL_FOR,
  sdk,
  setup,
  submissionAddress,
} from "../support/svm/lifecycle.ts";
import { createWorld, NOW, SUBMISSION_SIZE } from "../support/svm/world.ts";

type Fixture = Awaited<ReturnType<typeof setup>>;

/** The call under test: the action, or the instruction form sent by the test itself. */
type Way = "action" | "instruction";

/** Closes the Submission the way `way` does, and returns the lamports of rent it gave back. */
async function recover(s: Fixture, i: number, bounty: Address, way: Way) {
  const api = sdk(s, i);
  const address = await submissionAddress(bounty, addr(s, i));
  const before = s.world.lamportsOf(addr(s, i));
  if (way === "action") {
    const done = await api.recoverRent({ bounty: bounty });
    expect(done.rentReturned).toBe(s.world.rent(SUBMISSION_SIZE));
  } else {
    const built = await api.instructions.recoverRent({ bounty: bounty });
    const result = await s.world.sendRaw(s.world.relayer, built.instructions);
    if (!result.ok) throw new Error(`the built instruction failed: ${result.error}`);
  }
  expect(s.world.exists(address), "the Submission is closed").toBe(false);
  // The relayer pays the fee, so the solver's balance moves by the rent alone.
  expect(s.world.lamportsOf(addr(s, i))).toBe(before + s.world.rent(SUBMISSION_SIZE));
}

/**
 * Both ways refuse with the same typed error, and the action sends nothing. Returns the error
 * of the action.
 */
async function refused(s: Fixture, i: number, bounty: Address, label: string) {
  const api = sdk(s, i);
  const sent = s.world.sent.length;
  const action = await rejectsWith(
    api.recoverRent({ bounty: bounty }),
    InvalidStateError,
    `${label}: the action`,
  );
  const form = await rejectsWith(
    api.instructions.recoverRent({ bounty: bounty }),
    InvalidStateError,
    `${label}: the instruction`,
  );
  expect(action.reason, label).toBe("not-recoverable");
  expect(form.reason, label).toBe(action.reason);
  expect(form.programError, label).toBe(action.programError);
  expect(form.message, label).toBe(action.message);
  expect(s.world.sent.length, `${label}: nothing was sent`).toBe(sent);
  expect(
    s.world.exists(await submissionAddress(bounty, addr(s, i))),
    `${label}: the Submission is still there`,
  ).toBe(true);
  return action;
}

const WAYS: Way[] = ["action", "instruction"];

describe("recoverRent refuses a Submission that can still be revealed or paid", () => {
  it("a Committed Submission before the reveal deadline that can still win, at each moment of the schedule", async () => {
    const s = await setup("sol", 2, 2);
    const c = await create(s, 2);
    await commitAll(s, c, [0, 1]);
    for (const [label, at] of [
      ["commit phase", BigInt(NOW)],
      ["last second of commits", BigInt(c.commitDeadline) - 1n],
      ["the commit deadline", BigInt(c.commitDeadline)],
      ["the gap", BigInt(c.commitDeadline) + GAP - 1n],
      ["reveals open", BigInt(c.commitDeadline) + GAP],
      ["one second before the reveal deadline", BigInt(c.revealDeadline) - 1n],
    ] as const) {
      s.world.setUnix(at);
      await refused(s, 0, c.bounty, label);
      await refused(s, 1, c.bounty, label);
    }
  });

  it("a verified winner, before the reveal deadline and at it, before the claim", async () => {
    const s = await setup("sol", 2, 2);
    const c = await create(s, 2);
    await commitAll(s, c, [0, 1]);
    s.world.setUnix(BigInt(c.commitDeadline) + GAP);
    await sdk(s, 0).reveal({ bounty: c.bounty, claim: false });
    await refused(s, 0, c.bounty, "verified winner, reveals open");
    s.world.setUnix(BigInt(c.revealDeadline) - 1n);
    await refused(s, 0, c.bounty, "verified winner, last second");
    s.world.setUnix(BigInt(c.revealDeadline));
    await refused(s, 0, c.bounty, "verified winner, reveal deadline");
    // After a refund of the unwon prizes the winner is still unpaid, so still refused.
    s.world.setUnix(BigInt(c.revealDeadline) + 5n);
    await s.creatorClient.sudokuBounty.closeBounty({ bounty: c.bounty });
    await refused(s, 0, c.bounty, "verified winner, after the refund");
  });

  it("the same refusal for a token bounty", async () => {
    const s = await setup("spl", 1, 2);
    const c = await create(s, 1);
    await commitAll(s, c, [0]);
    s.world.setUnix(BigInt(c.commitDeadline) + GAP);
    await refused(s, 0, c.bounty, "token bounty, can still win");
  });

  it("a Committed Submission that is the only one past the first N, before reveals open, is still refused", async () => {
    // Before reveals open nobody knows who wins: even seq 1 of N = 1 can still take the place.
    const s = await setup("sol", 2, 2);
    const c = await create(s, 1);
    await commitAll(s, c, [0, 1]);
    s.world.setUnix(BigInt(c.commitDeadline) + GAP - 1n);
    await refused(s, 1, c.bounty, "seq 1 of one place, before reveals open");
  });
});

describe("recoverRent allows a Submission that will never be paid", () => {
  for (const way of WAYS) {
    it(`${way}: the reveal window is over`, async () => {
      const s = await setup("sol", 2, 2);
      const c = await create(s, 2);
      await commitAll(s, c, [0, 1]);
      s.world.setUnix(BigInt(c.revealDeadline));
      await recover(s, 0, c.bounty, way);
      // Later too, with the bounty still open.
      s.world.setUnix(BigInt(c.revealDeadline) + 100_000n);
      await recover(s, 1, c.bounty, way);
    });

    it(`${way}: a Committed Submission that can no longer win while reveals are open`, async () => {
      const s = await setup("sol", 2, 2);
      const c = await create(s, 1);
      await commitAll(s, c, [0, 1]);
      s.world.setUnix(BigInt(c.commitDeadline) + GAP);
      await sdk(s, 0).reveal({ bounty: c.bounty, claim: false });
      expect(s.world.unix()).toBeLessThan(BigInt(c.revealDeadline));
      await recover(s, 1, c.bounty, way);
    });

    it(`${way}: a verified Submission that lost its place`, async () => {
      const s = await setup("sol", 2, 2);
      const c = await create(s, 1);
      await commitAll(s, c, [0, 1]);
      s.world.setUnix(BigInt(c.commitDeadline) + GAP);
      await sdk(s, 1).reveal({ bounty: c.bounty, claim: false });
      await refused(s, 1, c.bounty, "seq 1 holds the only place");
      await sdk(s, 0).reveal({ bounty: c.bounty, claim: false });
      await recover(s, 1, c.bounty, way);
    });

    it(`${way}: after the creator refunded unwon prizes and the bounty stays open for an unpaid winner`, async () => {
      const s = await setup("sol", 2, 2);
      const c = await create(s, 2);
      await commitAll(s, c, [0, 1]);
      s.world.setUnix(BigInt(c.commitDeadline) + GAP);
      await sdk(s, 0).reveal({ bounty: c.bounty, claim: false });
      s.world.setUnix(BigInt(c.revealDeadline));
      const refund = await s.creatorClient.sudokuBounty.closeBounty({ bounty: c.bounty });
      expect(refund).toMatchObject({ closed: false, unpaidWinners: 1 });
      expect(s.world.exists(c.bounty)).toBe(true);
      await recover(s, 1, c.bounty, way);
      // The unpaid winner is still not recoverable.
      await refused(s, 0, c.bounty, "unpaid winner after the refund");
    });

    it(`${way}: the bounty is gone`, async () => {
      const s = await setup("sol", 2, 2);
      const c = await create(s, 2);
      await commitAll(s, c, [0, 1]);
      s.world.setUnix(BigInt(c.revealDeadline));
      await s.creatorClient.sudokuBounty.closeBounty({ bounty: c.bounty });
      expect(s.world.exists(c.bounty)).toBe(false);
      await recover(s, 0, c.bounty, way);
      await recover(s, 1, c.bounty, way);
    });

    it(`${way}: a Submission of an earlier bounty instance, while the new one is in its commit phase`, async () => {
      const world = await createWorld();
      const creator = await world.actor();
      const [old, fresh] = await Promise.all([world.actor(), world.actor()]);
      const input = {
        board: board(2),
        prize: { asset: "SOL" as const, perWinner: 1_000_000n },
        winners: 2,
        schedule: { commitFor: COMMIT_FOR, revealFor: REVEAL_FOR },
        id: 31n,
      };
      const owner = world.client(creator).sudokuBounty;
      const first = await owner.createBounty(input);
      await world.client(old).sudokuBounty.commit({ bounty: first.bounty, solution: solution(2) });
      world.setUnix(BigInt(first.revealDeadline));
      await owner.closeBounty({ bounty: first.bounty });
      world.advance(10);
      const second = await owner.createBounty(input);
      expect(second.bounty).toBe(first.bounty);
      expect(world.unix()).toBeLessThan(BigInt(second.commitDeadline));
      // A Submission of the new instance, in the same bounty, is refused.
      await world
        .client(fresh)
        .sudokuBounty.commit({ bounty: second.bounty, solution: solution(2) });
      const sent = world.sent.length;
      const current = await rejectsWith(
        world.client(fresh).sudokuBounty.recoverRent({ bounty: second.bounty }),
        InvalidStateError,
      );
      expect(current.reason).toBe("not-recoverable");
      expect(world.sent.length).toBe(sent);
      // The leftover of the earlier instance is not: it will never be paid.
      const api = world.client(old).sudokuBounty;
      const leftover = await submissionAddress(second.bounty, old.address);
      const before = world.lamportsOf(old.address);
      if (way === "action") {
        await api.recoverRent({ bounty: second.bounty });
      } else {
        const built = await api.instructions.recoverRent({ bounty: second.bounty });
        const result = await world.sendRaw(world.relayer, built.instructions);
        if (!result.ok) throw new Error(`the built instruction failed: ${result.error}`);
      }
      expect(world.exists(leftover)).toBe(false);
      expect(world.lamportsOf(old.address)).toBe(before + world.rent(SUBMISSION_SIZE));
    });
  }
});
