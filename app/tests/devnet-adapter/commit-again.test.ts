/**
 * Spec 8 "Solver mode", "A guard on committing again", and 7.2 "Committing
 * again" and "Pending commits": the same solution sends nothing and is stored;
 * another solution without a confirmation, or with a confirmation for a
 * commitment the chain no longer holds, is refused with `submission-changed`
 * carrying the commitment held, also when an earlier commit lands while the
 * call waits; the right confirmation sends exactly one commit; no second commit
 * is sent while one is pending, from any tab. The chain is the real program.
 */

import { describe, expect, it } from "vitest";
import { computeCommitment, toHex } from "../../src/chain/commitment.ts";
import { ChainError } from "../../src/chain/errors.ts";
import {
  type Actor,
  type AdapterWorld,
  abortAfterSend,
  adapterWorld,
  createInput,
  DEVNET_SOLUTION_PREFIX,
  rejection,
  setupAdapterEnv,
  trace,
} from "../helpers/adapter/world.ts";

setupAdapterEnv();

/** A board with room for two solutions: only its first cell is given. */
const LOOSE = Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const SOL_A = Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1]);
const SOL_B = Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 4, 3, 2, 1, 2, 1, 4, 3]);
const SOL_C = Uint8Array.from([1, 2, 3, 4, 4, 3, 2, 1, 2, 1, 4, 3, 3, 4, 1, 2]);

async function scene(winners = 3) {
  const w = await adapterWorld();
  const gw = w.gateway();
  const t = trace(gw);
  const [creator, a, b] = await Promise.all([w.actor("creator"), w.actor("A"), w.actor("B")]);
  const created = await gw.createBounty(createInput({ givens: LOOSE, winners }), {
    signer: creator.signer,
  });
  const bounty = created.bounty;
  const commitmentOf = (who: Actor, solution: Uint8Array) =>
    computeCommitment(bounty, who.address, solution);
  return { w, gw, t, creator, a, b, created, bounty, commitmentOf };
}

const detail = (error: unknown) => {
  expect(error).toBeInstanceOf(ChainError);
  return (error as ChainError).detail;
};

/** The solution entries this browser holds. */
const entries = (w: AdapterWorld) => w.storage.keysWith(DEVNET_SOLUTION_PREFIX).length;

describe("committing the same solution again", () => {
  it("sends nothing, asks the wallet nothing, says so, and stores the solution as for a commit", async () => {
    const s = await scene();
    const first = await s.gw.commit({ bounty: s.bounty, solution: SOL_A }, { signer: s.a.signer });
    expect(first.alreadyCommitted).toBe(false);
    expect(first.seq).toBe(0);
    // The entry is gone from this browser: the repeat stores it again.
    for (const key of s.w.storage.keysWith(DEVNET_SOLUTION_PREFIX)) s.w.storage.removeItem(key);
    expect(entries(s.w)).toBe(0);
    const sent = s.w.net.count("sendTransaction");
    const asked = s.a.asked();
    const second = await s.gw.commit({ bounty: s.bounty, solution: SOL_A }, { signer: s.a.signer });
    expect(second.alreadyCommitted).toBe(true);
    expect(second.signatures).toEqual([]);
    expect(second.seq).toBe(0);
    expect(toHex(second.commitment)).toBe(toHex(await s.commitmentOf(s.a, SOL_A)));
    expect(s.w.net.count("sendTransaction")).toBe(sent);
    expect(s.a.asked()).toBe(asked);
    expect(entries(s.w)).toBeGreaterThan(0);
    expect((await s.gw.getSolverStatus(s.bounty, s.a.address))?.solutionStored).toBe(true);
    // The same submission and the same number: nothing on the chain moved.
    expect((await s.gw.getBounty(s.bounty))?.status.commits).toBe(1);
  });

  it("also when the confirmation was given for it: nothing is sent", async () => {
    const s = await scene();
    await s.gw.commit({ bounty: s.bounty, solution: SOL_A }, { signer: s.a.signer });
    const sent = s.w.net.count("sendTransaction");
    const again = await s.gw.commit(
      { bounty: s.bounty, solution: SOL_A, replaces: await s.commitmentOf(s.a, SOL_A) },
      { signer: s.a.signer },
    );
    expect(again.alreadyCommitted).toBe(true);
    expect(s.w.net.count("sendTransaction")).toBe(sent);
  });
});

describe("committing another solution", () => {
  it("with no confirmation is refused with the commitment held, and stores and sends nothing", async () => {
    const s = await scene();
    await s.gw.commit({ bounty: s.bounty, solution: SOL_A }, { signer: s.a.signer });
    const held = toHex(await s.commitmentOf(s.a, SOL_A));
    const sent = s.w.net.count("sendTransaction");
    const asked = s.a.asked();
    const stored = entries(s.w);
    const error = await rejection(
      s.gw.commit({ bounty: s.bounty, solution: SOL_B, replaces: null }, { signer: s.a.signer }),
    );
    expect(detail(error)).toEqual({
      kind: "submission-changed",
      bounty: s.bounty,
      solver: s.a.address,
      commitment: held,
    });
    expect(s.w.net.count("sendTransaction")).toBe(sent);
    expect(s.a.asked()).toBe(asked);
    expect(entries(s.w)).toBe(stored);
    expect((await s.gw.getBounty(s.bounty))?.status.commits).toBe(1);
  });

  it("with a confirmation for a commitment the chain no longer holds is refused with the one it holds", async () => {
    const s = await scene();
    await s.gw.commit({ bounty: s.bounty, solution: SOL_A }, { signer: s.a.signer });
    const held = toHex(await s.commitmentOf(s.a, SOL_A));
    const stale = await s.commitmentOf(s.a, SOL_C);
    const sent = s.w.net.count("sendTransaction");
    const stored = entries(s.w);
    const error = await rejection(
      s.gw.commit({ bounty: s.bounty, solution: SOL_B, replaces: stale }, { signer: s.a.signer }),
    );
    expect(detail(error)).toMatchObject({ kind: "submission-changed", commitment: held });
    expect(s.w.net.count("sendTransaction")).toBe(sent);
    expect(entries(s.w)).toBe(stored);
  });

  it("with the right confirmation sends exactly one commit, with a later sequence number", async () => {
    const s = await scene();
    await s.gw.commit({ bounty: s.bounty, solution: SOL_A }, { signer: s.a.signer });
    await s.gw.commit({ bounty: s.bounty, solution: SOL_A }, { signer: s.b.signer });
    const sent = s.w.net.count("sendTransaction");
    const result = await s.gw.commit(
      { bounty: s.bounty, solution: SOL_B, replaces: await s.commitmentOf(s.a, SOL_A) },
      { signer: s.a.signer },
    );
    expect(result.alreadyCommitted).toBe(false);
    expect(result.signatures).toHaveLength(1);
    expect(s.w.net.count("sendTransaction")).toBe(sent + 1);
    expect(result.seq).toBe(2);
    const status = await s.gw.getSolverStatus(s.bounty, s.a.address);
    expect(status?.seq).toBe(2);
    expect(toHex(status?.submission?.commitment ?? new Uint8Array())).toBe(
      toHex(await s.commitmentOf(s.a, SOL_B)),
    );
    expect((await s.gw.getBounty(s.bounty))?.status.commits).toBe(3);
  });

  it("with no confirmation asked for at all (absent) is refused like null, and stores and sends nothing", async () => {
    const s = await scene();
    await s.gw.commit({ bounty: s.bounty, solution: SOL_A }, { signer: s.a.signer });
    const held = toHex(await s.commitmentOf(s.a, SOL_A));
    const sent = s.w.net.count("sendTransaction");
    const stored = entries(s.w);
    const error = await rejection(
      s.gw.commit({ bounty: s.bounty, solution: SOL_B }, { signer: s.a.signer }),
    );
    expect(detail(error)).toEqual({
      kind: "submission-changed",
      bounty: s.bounty,
      solver: s.a.address,
      commitment: held,
    });
    expect(s.w.net.count("sendTransaction")).toBe(sent);
    expect(entries(s.w)).toBe(stored);
    expect((await s.gw.getBounty(s.bounty))?.status.commits).toBe(1);
  });

  it("the first commit of a solver needs no confirmation", async () => {
    const s = await scene();
    const result = await s.gw.commit(
      { bounty: s.bounty, solution: SOL_A, replaces: null },
      { signer: s.a.signer },
    );
    expect(result.alreadyCommitted).toBe(false);
    expect(result.seq).toBe(0);
  });
});

describe("an earlier commit lands while the call waits", () => {
  /** A commit sent and not known to have landed: its transaction is withheld. */
  async function pendingCommit(s: Awaited<ReturnType<typeof scene>>, solution: Uint8Array) {
    s.w.net.dropSendsWhen(() => true);
    const error = await abortAfterSend(s.gw, (signal) =>
      s.gw.commit({ bounty: s.bounty, solution }, { signer: s.a.signer, signal }),
    );
    s.w.net.dropSendsWhen(null);
    const d = detail(error);
    if (d.kind !== "outcome-unknown") throw new Error(`expected unknown, got ${d.kind}`);
    expect(s.w.net.withheld.size).toBe(1);
    const [signature] = d.signatures;
    return signature as string;
  }

  it("another solution with no confirmation is refused with the commitment that landed", async () => {
    for (const reload of [false, true]) {
      const s = await scene();
      const signature = await pendingCommit(s, SOL_A);
      const gateway = reload ? s.w.gateway() : s.gw;
      let delivered = false;
      s.w.net.beforeStatuses(async () => {
        s.w.net.beforeStatuses(null);
        delivered = true;
        await s.w.net.deliver(signature as never);
      });
      const sent = s.w.net.count("sendTransaction");
      const asked = s.a.asked();
      const error = await rejection(
        gateway.commit(
          { bounty: s.bounty, solution: SOL_B, replaces: null },
          { signer: s.a.signer },
        ),
      );
      expect(delivered).toBe(true);
      expect(detail(error)).toMatchObject({
        kind: "submission-changed",
        commitment: toHex(await s.commitmentOf(s.a, SOL_A)),
      });
      // Nothing of its own was signed or sent: only the earlier commit reached the chain.
      expect(s.w.net.count("sendTransaction")).toBe(sent);
      expect(s.a.asked()).toBe(asked);
      expect((await gateway.getBounty(s.bounty))?.status.commits).toBe(1);
    }
  });

  it("a confirmation for another commitment than the one that landed is refused the same way", async () => {
    const s = await scene();
    const signature = await pendingCommit(s, SOL_A);
    s.w.net.beforeStatuses(async () => {
      s.w.net.beforeStatuses(null);
      await s.w.net.deliver(signature as never);
    });
    const sent = s.w.net.count("sendTransaction");
    const error = await rejection(
      s.gw.commit(
        { bounty: s.bounty, solution: SOL_B, replaces: await s.commitmentOf(s.a, SOL_C) },
        { signer: s.a.signer },
      ),
    );
    expect(detail(error)).toMatchObject({
      kind: "submission-changed",
      commitment: toHex(await s.commitmentOf(s.a, SOL_A)),
    });
    expect(s.w.net.count("sendTransaction")).toBe(sent);
  });

  it("the same solution that landed meanwhile sends nothing more", async () => {
    const s = await scene();
    const signature = await pendingCommit(s, SOL_A);
    s.w.net.beforeStatuses(async () => {
      s.w.net.beforeStatuses(null);
      await s.w.net.deliver(signature as never);
    });
    const sent = s.w.net.count("sendTransaction");
    const result = await s.gw.commit(
      { bounty: s.bounty, solution: SOL_A, replaces: null },
      { signer: s.a.signer },
    );
    expect(result.alreadyCommitted).toBe(true);
    expect(s.w.net.count("sendTransaction")).toBe(sent);
    expect((await s.gw.getBounty(s.bounty))?.status.commits).toBe(1);
  });

  it("the confirmation that names the commitment that landed sends one more commit", async () => {
    const s = await scene();
    const signature = await pendingCommit(s, SOL_A);
    s.w.net.beforeStatuses(async () => {
      s.w.net.beforeStatuses(null);
      await s.w.net.deliver(signature as never);
    });
    const sent = s.w.net.count("sendTransaction");
    const result = await s.gw.commit(
      { bounty: s.bounty, solution: SOL_B, replaces: await s.commitmentOf(s.a, SOL_A) },
      { signer: s.a.signer },
    );
    expect(result.alreadyCommitted).toBe(false);
    expect(s.w.net.count("sendTransaction")).toBe(sent + 1);
    expect(result.seq).toBe(1);
  });
});

describe("no second commit while one is pending", () => {
  it("is refused from the same gateway and from another one over the same storage, and sends and signs nothing", async () => {
    const s = await scene();
    const tab = s.w.gateway();
    const hold = s.w.net.hold(["sendTransaction"]);
    const running = s.gw.commit({ bounty: s.bounty, solution: SOL_A }, { signer: s.a.signer });
    await hold.reached;
    const asked = s.a.asked();
    const sent = s.w.net.count("sendTransaction");
    const expected = { kind: "commit-pending", bounty: s.bounty, solver: s.a.address };
    // Also the very same solution, and also with a confirmation.
    for (const gateway of [s.gw, tab]) {
      for (const input of [
        { bounty: s.bounty, solution: SOL_B, replaces: null },
        { bounty: s.bounty, solution: SOL_A },
      ]) {
        const error = await rejection(gateway.commit(input, { signer: s.a.signer }));
        expect(detail(error)).toEqual(expected);
      }
    }
    expect(s.a.asked()).toBe(asked);
    expect(s.w.net.count("sendTransaction")).toBe(sent);
    // Another solver on the same bounty is not blocked.
    const other = await s.gw.commit({ bounty: s.bounty, solution: SOL_A }, { signer: s.b.signer });
    expect(other.alreadyCommitted).toBe(false);
    hold.release();
    const first = await running;
    expect(first.alreadyCommitted).toBe(false);
    expect((await s.gw.getBounty(s.bounty))?.status.commits).toBe(2);
    // Free again once the first call has ended.
    const again = await s.gw.commit({ bounty: s.bounty, solution: SOL_A }, { signer: s.a.signer });
    expect(again.alreadyCommitted).toBe(true);
  });
});

describe("a Submission left from an earlier instance of the bounty does not count", () => {
  it("an identical commit on a re-created bounty is sent, not skipped", async () => {
    const s = await scene(1);
    const id = s.created.id;
    await s.gw.commit({ bounty: s.bounty, solution: SOL_A }, { signer: s.a.signer });
    s.w.setUnix(s.created.revealDeadline + 1);
    const closed = await s.gw.closeBounty({ bounty: s.bounty }, { signer: s.creator.signer });
    expect(closed.closed).toBe(true);
    const again = await s.gw.createBounty(createInput({ givens: LOOSE, winners: 1, id }), {
      signer: s.creator.signer,
    });
    expect(again.bounty).toBe(s.bounty);
    const sent = s.w.net.count("sendTransaction");
    const result = await s.gw.commit(
      { bounty: s.bounty, solution: SOL_A, replaces: null },
      { signer: s.a.signer },
    );
    expect(result.alreadyCommitted).toBe(false);
    expect(s.w.net.count("sendTransaction")).toBe(sent + 1);
    expect(result.seq).toBe(0);
  });
});
