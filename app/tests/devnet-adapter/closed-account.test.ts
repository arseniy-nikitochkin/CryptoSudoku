/**
 * Spec 8 "Devnet", "What a closed account no longer tells": a claim closes the
 * winner's Submission, so the app records in this browser the sequence number
 * of each Submission it reads or makes, with the bounty's `created_slot` and
 * the latest slot at which it was seen. That the Submission is gone is decided
 * only on one answer that holds the Bounty and the Submission's address and
 * was given at or after that slot. When it is gone and its number is in the
 * winners list of the same bounty instance, the result is won and paid; so it
 * is when a claim sent from this browser landed. When it is gone and its number
 * is not in the list, or the bounty is closed, the app says that the submission
 * is closed and does not guess the result. And 7.3 / 8: a losing solver whose
 * bounty is already closed can still recover the rent of the Submission.
 *
 * Two "browsers" are two gateways over separate storages on one chain.
 */

import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { ChainError } from "../../src/chain/errors.ts";
import {
  type Actor,
  type AdapterWorld,
  adapterWorld,
  createInput,
  GAP,
  rejection,
  SOLUTION,
  SUBMISSION_RECORD_PREFIX,
  setupAdapterEnv,
  submissionOf,
  TestStorage,
} from "../helpers/adapter/world.ts";

setupAdapterEnv();

const PRIZE = 1_000_000n;

/** A browser: a gateway over a storage of its own. `reload` is a new gateway over the same storage. */
function browser(w: AdapterWorld, storage = new TestStorage()) {
  return {
    storage,
    gw: w.gateway({ storage }),
    reload() {
      return w.gateway({ storage });
    },
  };
}

interface Seen {
  seq: number | null;
  createdSlot: string;
  seenSlot: string;
  paid: unknown;
}
const recordOf = (storage: TestStorage, solver: Address, bounty: Address): Seen | null => {
  const text = storage.getItem(SUBMISSION_RECORD_PREFIX + solver);
  if (text === null) return null;
  return (JSON.parse(text) as Record<string, Seen>)[bounty] ?? null;
};

/** A two-winner bounty and four solvers, each commit made from the solver's own browser. */
async function scene(winners = 2) {
  const w = await adapterWorld();
  const creatorBrowser = browser(w);
  const creator = await w.actor("creator");
  const created = await creatorBrowser.gw.createBounty(createInput({ winners }), {
    signer: creator.signer,
  });
  const bounty = created.bounty;
  const solvers: { actor: Actor; browser: ReturnType<typeof browser> }[] = [];
  for (const label of ["A", "B", "C", "D"]) {
    solvers.push({ actor: await w.actor(label), browser: browser(w) });
  }
  const commitAll = async (count: number) => {
    for (const s of solvers.slice(0, count)) {
      // The screen reads the bounty first, as the page does.
      await s.browser.gw.getBounty(bounty);
      await s.browser.gw.commit({ bounty, solution: SOLUTION }, { signer: s.actor.signer });
    }
  };
  return { w, creator, creatorBrowser, created, bounty, solvers, commitAll };
}

describe("won and paid", () => {
  it("from the winners list: another browser sent the claim, this one still recorded the number", async () => {
    const s = await scene(2);
    await s.commitAll(3);
    const [, , c] = s.solvers;
    if (!c) throw new Error("no solver");
    // C is seq 2, not below N = 2: its reveal wins a place and its claim waits for the deadline.
    s.w.setUnix(s.created.commitDeadline + GAP + 1);
    const status = await c.browser.gw.getSolverStatus(s.bounty, c.actor.address);
    expect(status?.nextAction).toMatchObject({ kind: "reveal", alsoClaims: false });
    const revealed = await c.browser.gw.reveal({ bounty: s.bounty }, { signer: c.actor.signer });
    expect(revealed.claimDue).toBe(true);
    expect(revealed.claimed).toBe(false);
    expect(recordOf(c.browser.storage, c.actor.address, s.bounty)?.seq).toBe(2);
    expect(recordOf(c.browser.storage, c.actor.address, s.bounty)?.paid).toBeNull();
    // The creator's browser pays C after the reveal deadline: this browser sends nothing.
    s.w.setUnix(s.created.revealDeadline + 1);
    await s.creatorBrowser.gw.claim(
      { bounty: s.bounty, solver: c.actor.address },
      { signer: s.creator.signer },
    );
    expect(s.w.base.exists(await submissionOf(s.bounty, c.actor.address))).toBe(false);
    const later = c.browser.reload();
    const after = await later.getSolverStatus(s.bounty, c.actor.address);
    expect(after?.outcome).toBe("won-paid");
    expect(after?.isWinner).toBe(true);
    expect(after?.seq).toBe(2);
    expect(after?.submission).toBeNull();
    // What the chain no longer tells is not made up: the prize is the bounty's, the signature is unknown.
    expect(after?.paid).toEqual({ amount: PRIZE, slot: null, signature: null });
  });

  it("from a claim this browser landed: the payout it made is known, with its signature", async () => {
    const s = await scene(2);
    await s.commitAll(1);
    const [a] = s.solvers;
    if (!a) throw new Error("no solver");
    s.w.setUnix(s.created.commitDeadline + GAP + 1);
    await a.browser.gw.getSolverStatus(s.bounty, a.actor.address);
    const revealed = await a.browser.gw.reveal({ bounty: s.bounty }, { signer: a.actor.signer });
    expect(revealed.claimed).toBe(true);
    const later = a.browser.reload();
    const status = await later.getSolverStatus(s.bounty, a.actor.address);
    expect(status?.outcome).toBe("won-paid");
    expect(status?.paid?.amount).toBe(PRIZE);
    expect(status?.paid?.signature).toBe(revealed.signatures[revealed.signatures.length - 1]);
    // Still known when the bounty has closed meanwhile.
    s.w.setUnix(s.created.revealDeadline + 1);
    await s.creatorBrowser.gw.closeBounty({ bounty: s.bounty }, { signer: s.creator.signer });
    expect(s.w.base.exists(s.bounty)).toBe(false);
    const closed = await a.browser.reload().getSolverStatus(s.bounty, a.actor.address);
    expect(closed?.outcome).toBe("won-paid");
    expect(closed?.paid?.amount).toBe(PRIZE);
  });

  it("a claim for another solver that landed here is recorded for that solver", async () => {
    const s = await scene(2);
    await s.commitAll(3);
    const [, , c] = s.solvers;
    if (!c) throw new Error("no solver");
    s.w.setUnix(s.created.commitDeadline + GAP + 1);
    await s.creatorBrowser.gw.getSolverStatus(s.bounty, c.actor.address);
    await c.browser.gw.reveal({ bounty: s.bounty }, { signer: c.actor.signer });
    s.w.setUnix(s.created.revealDeadline + 1);
    const claim = await s.creatorBrowser.gw.claim(
      { bounty: s.bounty, solver: c.actor.address },
      { signer: s.creator.signer },
    );
    const status = await s.creatorBrowser.reload().getSolverStatus(s.bounty, c.actor.address);
    expect(status?.outcome).toBe("won-paid");
    expect(status?.paid?.signature).toBe(claim.signatures[claim.signatures.length - 1]);
  });
});

describe("closed, and not known", () => {
  it("gone while the bounty is open and its number is not in the list", async () => {
    const s = await scene(1);
    await s.commitAll(2);
    const [, b] = s.solvers;
    if (!b) throw new Error("no solver");
    await b.browser.gw.getSolverStatus(s.bounty, b.actor.address);
    s.w.setUnix(s.created.revealDeadline + 1);
    // B (seq 1, not below N = 1) lost; another browser of the same solver recovers the rent.
    const other = browser(s.w);
    await other.gw.closeSubmission({ bounty: s.bounty }, { signer: b.actor.signer });
    expect(s.w.base.exists(s.bounty)).toBe(true);
    const status = await b.browser.reload().getSolverStatus(s.bounty, b.actor.address);
    expect(status?.outcome).toBe("closed-unknown");
    expect(status?.isWinner).toBe(false);
    expect(status?.paid).toBeNull();
    expect(status?.submission).toBeNull();
    expect(status?.seq).toBe(1);
  });

  it("a paid winner of a closed bounty whose claim another browser sent: not guessed", async () => {
    const s = await scene(2);
    await s.commitAll(3);
    const [, , c] = s.solvers;
    if (!c) throw new Error("no solver");
    s.w.setUnix(s.created.commitDeadline + GAP + 1);
    await c.browser.gw.getSolverStatus(s.bounty, c.actor.address);
    await c.browser.gw.reveal({ bounty: s.bounty }, { signer: c.actor.signer });
    s.w.setUnix(s.created.revealDeadline + 1);
    await s.creatorBrowser.gw.claim(
      { bounty: s.bounty, solver: c.actor.address },
      { signer: s.creator.signer },
    );
    const closed = await s.creatorBrowser.gw.closeBounty(
      { bounty: s.bounty },
      { signer: s.creator.signer },
    );
    expect(closed.closed).toBe(true);
    const status = await c.browser.reload().getSolverStatus(s.bounty, c.actor.address);
    expect(status?.outcome).toBe("closed-unknown");
    expect(status?.paid).toBeNull();
    expect(status?.isWinner).toBe(false);
  });

  it("a solver this browser never saw is not known at all", async () => {
    const s = await scene(2);
    await s.commitAll(1);
    const stranger = browser(s.w);
    const [a] = s.solvers;
    if (!a) throw new Error("no solver");
    s.w.setUnix(s.created.revealDeadline + 1);
    await s.creatorBrowser.gw.closeBounty({ bounty: s.bounty }, { signer: s.creator.signer });
    // The Submission is still there (it never won), so the chain itself answers; with nothing recorded and nothing there, null.
    await stranger.gw
      .closeSubmission({ bounty: s.bounty }, { signer: a.actor.signer })
      .catch(() => undefined);
    const fresh = browser(s.w);
    expect(await fresh.gw.getSolverStatus(s.bounty, a.actor.address)).toBeNull();
  });
});

describe("a re-created bounty at the same address does not inherit the result", () => {
  it("the earlier instance's payout is not the new instance's", async () => {
    const s = await scene(1);
    await s.commitAll(1);
    const [a] = s.solvers;
    if (!a) throw new Error("no solver");
    s.w.setUnix(s.created.commitDeadline + GAP + 1);
    await a.browser.gw.getSolverStatus(s.bounty, a.actor.address);
    const revealed = await a.browser.gw.reveal({ bounty: s.bounty }, { signer: a.actor.signer });
    expect(revealed.claimed).toBe(true);
    s.w.setUnix(s.created.revealDeadline + 1);
    await s.creatorBrowser.gw.closeBounty({ bounty: s.bounty }, { signer: s.creator.signer });
    expect(s.w.base.exists(s.bounty)).toBe(false);
    const again = await s.creatorBrowser.gw.createBounty(
      createInput({ winners: 1, id: s.created.id }),
      {
        signer: s.creator.signer,
      },
    );
    expect(again.bounty).toBe(s.bounty);
    const status = await a.browser.reload().getSolverStatus(s.bounty, a.actor.address);
    expect(status?.outcome).not.toBe("won-paid");
    expect(status?.isWinner).toBe(false);
    expect(status?.paid).toBeNull();
    expect(status?.submission).toBeNull();
  });

  it("a number recorded for the old instance is not looked up in the new winners list", async () => {
    const s = await scene(2);
    await s.commitAll(3);
    const [, , c] = s.solvers;
    if (!c) throw new Error("no solver");
    s.w.setUnix(s.created.commitDeadline + GAP + 1);
    await c.browser.gw.getSolverStatus(s.bounty, c.actor.address);
    await c.browser.gw.reveal({ bounty: s.bounty }, { signer: c.actor.signer });
    s.w.setUnix(s.created.revealDeadline + 1);
    await s.creatorBrowser.gw.claim(
      { bounty: s.bounty, solver: c.actor.address },
      { signer: s.creator.signer },
    );
    await s.creatorBrowser.gw.closeBounty({ bounty: s.bounty }, { signer: s.creator.signer });
    // The new bounty's winners list will hold number 2 too, once three solvers have won there.
    await s.creatorBrowser.gw.createBounty(createInput({ winners: 2, id: s.created.id }), {
      signer: s.creator.signer,
    });
    const status = await c.browser.reload().getSolverStatus(s.bounty, c.actor.address);
    expect(status?.outcome).not.toBe("won-paid");
    expect(status?.paid).toBeNull();
  });
});

describe("gone only on an answer at or after the slot at which the Submission was last seen", () => {
  it("an older answer from a lagging node, showing no Submission, keeps what was known; one at that slot decides", async () => {
    const s = await scene(2);
    await s.commitAll(2);
    const [, b] = s.solvers;
    if (!b) throw new Error("no solver");
    const seen = await b.browser.gw.getSolverStatus(s.bounty, b.actor.address);
    expect(seen?.submission).not.toBeNull();
    const record = recordOf(b.browser.storage, b.actor.address, s.bounty);
    expect(record).not.toBeNull();
    const seenSlot = BigInt(record?.seenSlot ?? "0");
    const submission = await submissionOf(s.bounty, b.actor.address);

    const lagging = b.browser.reload();
    // A node behind the slot at which the Submission was seen answers that none is there.
    s.w.net.serveStale({
      contextSlot: seenSlot - 1n,
      accounts: new Map([[submission, null]]),
      program: new Map(),
    });
    const error = await rejection(lagging.getSolverStatus(s.bounty, b.actor.address));
    expect(error).toBeInstanceOf(ChainError);
    expect((error as ChainError).detail.kind).toBe("network");
    // Nothing was concluded from it: the record is as it was.
    expect(recordOf(b.browser.storage, b.actor.address, s.bounty)).toEqual(record);

    // An answer at that slot is one that may decide.
    s.w.net.serveStale({
      contextSlot: seenSlot,
      accounts: new Map([[submission, null]]),
      program: new Map(),
    });
    const decided = await b.browser.reload().getSolverStatus(s.bounty, b.actor.address);
    expect(decided?.submission).toBeNull();
    expect(decided?.outcome).toBe("closed-unknown");
    s.w.net.serveStale(null);
  });

  it("the question is one request that holds the Bounty and the Submission's address", async () => {
    const s = await scene(2);
    await s.commitAll(1);
    const [a] = s.solvers;
    if (!a) throw new Error("no solver");
    const fresh = a.browser.reload();
    s.w.net.clearLog();
    await fresh.getSolverStatus(s.bounty, a.actor.address);
    const submission = await submissionOf(s.bounty, a.actor.address);
    const holding = s.w.net.log.filter(
      (r) =>
        r.method === "getAccounts" &&
        r.addresses?.includes(s.bounty) &&
        r.addresses.includes(submission),
    );
    expect(holding.length).toBeGreaterThan(0);
  });
});

describe("a losing solver whose bounty is already closed", () => {
  it("still sees that the rent can be recovered, and recovers it", async () => {
    const s = await scene(1);
    await s.commitAll(2);
    const [a, b] = s.solvers;
    if (!a || !b) throw new Error("no solver");
    s.w.setUnix(s.created.commitDeadline + GAP + 1);
    // A wins; B (seq 1, not below N = 1) never reveals and loses.
    await a.browser.gw.getSolverStatus(s.bounty, a.actor.address);
    await a.browser.gw.reveal({ bounty: s.bounty }, { signer: a.actor.signer });
    s.w.setUnix(s.created.revealDeadline + 1);
    const closed = await s.creatorBrowser.gw.closeBounty(
      { bounty: s.bounty },
      { signer: s.creator.signer },
    );
    expect(closed.closed).toBe(true);
    expect(s.w.base.exists(s.bounty)).toBe(false);
    const subB = await submissionOf(s.bounty, b.actor.address);
    expect(s.w.base.exists(subB)).toBe(true);

    const status = await b.browser.reload().getSolverStatus(s.bounty, b.actor.address);
    expect(status?.nextAction.kind).toBe("close-submission");
    expect(status?.isWinner).toBe(false);
    // It is in the solver's list of submissions too, with the same next action.
    const listed = await b.browser.reload().listSolverStatuses(b.actor.address);
    expect(listed.find((x) => x.bounty === s.bounty)?.nextAction.kind).toBe("close-submission");

    const before = s.w.svm.getBalance(b.actor.address) ?? 0n;
    const rent = s.w.base.lamportsOf(subB);
    const recovered = await b.browser.gw.closeSubmission(
      { bounty: s.bounty },
      { signer: b.actor.signer },
    );
    expect(recovered.rentReturned).toBe(rent);
    expect(s.w.base.exists(subB)).toBe(false);
    expect((s.w.svm.getBalance(b.actor.address) ?? 0n) - before).toBeGreaterThan(rent - 20_000n);
    // Afterwards nothing is left to do.
    const after = await b.browser.reload().getSolverStatus(s.bounty, b.actor.address);
    expect(after?.nextAction.kind).not.toBe("close-submission");
  });

  it("also a solver who committed and never revealed, when nobody won at all", async () => {
    const s = await scene(2);
    await s.commitAll(1);
    const [a] = s.solvers;
    if (!a) throw new Error("no solver");
    s.w.setUnix(s.created.revealDeadline + 1);
    const closed = await s.creatorBrowser.gw.closeBounty(
      { bounty: s.bounty },
      { signer: s.creator.signer },
    );
    expect(closed.closed).toBe(true);
    expect(closed.refunded).toBe(PRIZE * 2n);
    const status = await a.browser.reload().getSolverStatus(s.bounty, a.actor.address);
    expect(status?.nextAction.kind).toBe("close-submission");
    const recovered = await a.browser.gw.closeSubmission(
      { bounty: s.bounty },
      { signer: a.actor.signer },
    );
    expect(recovered.rentReturned).toBeGreaterThan(0n);
  });
});
