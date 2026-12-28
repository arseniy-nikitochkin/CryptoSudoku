/**
 * Spec 8 "Stored solutions": the SDK deletes an entry only on state read
 * successfully at finalized commitment, and only when one of four conditions
 * holds; no other state deletes one.
 */

import { describe, expect, it } from "vitest";
import { NetworkError } from "../../src/index.ts";
import {
  buildSubmission,
  commitmentOf,
  entry,
  type PROGRAM,
  putBounty,
  rejection,
  SOLUTION_A,
  SOLUTION_B,
} from "../support/fake/fixtures.ts";
import { clientFor, type Scenario, scenario } from "../support/fake/scenario.ts";
import { bySigning, tooManyRequests } from "../support/fake/world.ts";

type Case = Scenario & { commitment: Uint8Array; stored: ReturnType<typeof entry> };

/** A commit-phase bounty with this solver's stored solution, finalized clock pinned at `at`. */
async function stored(
  at: (s: Scenario) => number,
  options: { submission?: "holds" | "none" } = {},
): Promise<Case> {
  const s = await scenario({ commitIn: 3_600 });
  const commitment = await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A);
  const e = entry({
    bounty: s.bounty.address,
    solver: s.solver.address,
    createdSlot: s.createdSlot,
    commitment,
    solution: SOLUTION_A,
  });
  await s.store.inner.put(e);
  if ((options.submission ?? "holds") === "holds") {
    const sub = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.setAccount(sub.address, sub.snapshot);
  }
  s.world.pinClock("finalized", at(s));
  return { ...s, commitment, stored: e };
}

const prune = (s: Scenario) => clientFor(s).sudokuBounty.pruneSolutions();
const count = async (s: Scenario) => (await s.store.inner.list()).length;

describe("an entry is deleted when", () => {
  it("no Bounty exists at its address", async () => {
    const s = await stored((x) => x.commitDeadline - 100);
    s.world.setAccount(s.bounty.address, null);
    const result = await prune(s);
    expect(result.deleted).toHaveLength(1);
    expect(await count(s)).toBe(0);
  });

  it("the account at its address is not a Bounty of the program (lamports sent to it)", async () => {
    const s = await stored((x) => x.commitDeadline - 100);
    s.world.setAccount(s.bounty.address, {
      address: s.bounty.address,
      owner: "11111111111111111111111111111111" as typeof PROGRAM,
      lamports: 10_000_000n,
      data: new Uint8Array(),
      executable: false,
    });
    expect((await prune(s)).deleted).toHaveLength(1);
  });

  it("the Bounty at its address has another created_slot", async () => {
    const s = await stored((x) => x.commitDeadline - 100);
    await putBounty(s.world, {
      creator: s.creator.address,
      commitDeadline: s.commitDeadline,
      revealDeadline: s.revealDeadline,
      createdSlot: s.createdSlot + 1n,
    });
    expect((await prune(s)).deleted).toHaveLength(1);
    expect(await count(s)).toBe(0);
  });

  it("the Bounty's refunded is set, even long before any deadline", async () => {
    const s = await stored((x) => x.commitDeadline - 1_000);
    await putBounty(s.world, {
      creator: s.creator.address,
      commitDeadline: s.commitDeadline,
      revealDeadline: s.revealDeadline,
      createdSlot: s.createdSlot,
      refunded: true,
    });
    expect((await prune(s)).deleted).toHaveLength(1);
  });

  it("the finalized clock is at reveal_deadline, though the Submission still holds the entry", async () => {
    const s = await stored((x) => x.revealDeadline);
    expect((await prune(s)).deleted).toHaveLength(1);
  });

  it.each([
    ["is absent", "none"],
    ["is Verified", "verified"],
    ["holds another commitment", "other-commitment"],
    ["is of another bounty instance", "other-slot"],
  ] as const)(
    "the finalized clock is at commit_deadline and the Submission %s",
    async (_name, kind) => {
      const s = await stored((x) => x.commitDeadline, { submission: "none" });
      if (kind !== "none") {
        const sub = await buildSubmission({
          bounty: s.bounty.address,
          solver: s.solver.address,
          commitment:
            kind === "other-commitment"
              ? await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_B)
              : s.commitment,
          state: kind === "verified" ? 2 : 1,
          bountyCreatedSlot: kind === "other-slot" ? s.createdSlot - 1n : s.createdSlot,
        });
        s.world.setAccount(sub.address, sub.snapshot);
      }
      const result = await prune(s);
      expect(result.deleted).toHaveLength(1);
      expect(await count(s)).toBe(0);
    },
  );
});

describe("an entry is kept when", () => {
  it("the Submission holds it in state Committed between the two deadlines", async () => {
    const s = await stored((x) => x.commitDeadline + 500);
    const result = await prune(s);
    expect(result.kept).toHaveLength(1);
    expect(await count(s)).toBe(1);
  });

  it("the Submission holds it, one second before reveal_deadline", async () => {
    const s = await stored((x) => x.revealDeadline - 1);
    expect((await prune(s)).kept).toHaveLength(1);
  });

  it("there is no Submission yet and the commit phase is still open (a commit may be on its way)", async () => {
    const s = await stored((x) => x.commitDeadline - 1, { submission: "none" });
    expect((await prune(s)).kept).toHaveLength(1);
  });

  it("the Submission holds it before commit_deadline", async () => {
    const s = await stored((x) => x.commitDeadline - 600);
    expect((await prune(s)).kept).toHaveLength(1);
  });

  it("the Submission is of another instance but the clock is one second before commit_deadline", async () => {
    const s = await stored((x) => x.commitDeadline - 1, { submission: "none" });
    const sub = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: s.commitment,
      bountyCreatedSlot: s.createdSlot - 1n,
    });
    s.world.setAccount(sub.address, sub.snapshot);
    expect((await prune(s)).kept).toHaveLength(1);
  });

  it("the condition holds only at confirmed commitment, and is deleted once it is finalized", async () => {
    const s = await stored((x) => x.commitDeadline - 600);
    s.world.advance(5_000);
    const refunded = await putBounty(
      s.world,
      {
        creator: s.creator.address,
        commitDeadline: s.commitDeadline,
        revealDeadline: s.revealDeadline,
        createdSlot: s.createdSlot,
        refunded: true,
      },
      "now",
    );
    expect(refunded.address).toBe(s.bounty.address);
    // Written a moment ago: confirmed sees it, finalized does not yet.
    s.world.advance(2_000);
    expect(s.world.heightAt("confirmed")).toBeGreaterThan(s.world.heightAt("finalized"));
    expect((await prune(s)).kept).toHaveLength(1);
    expect(await count(s)).toBe(1);
    // Once finalized, it goes.
    s.world.advance(20_000);
    expect((await prune(s)).deleted).toHaveLength(1);
  });

  it("only the confirmed clock has passed reveal_deadline", async () => {
    const s = await stored((x) => x.commitDeadline + 500);
    s.world.pinClock("confirmed", s.revealDeadline + 10_000);
    s.world.pinClock("processed", s.revealDeadline + 10_000);
    expect((await prune(s)).kept).toHaveLength(1);
  });

  it("the Bounty cannot be read: it is not taken for absent", async () => {
    const s = await stored((x) => x.revealDeadline + 10);
    s.world.failReads("always", {
      methods: ["getAccount", "getAccounts"],
      error: tooManyRequests,
    });
    const error = await rejection(prune(s));
    expect(error).toBeInstanceOf(NetworkError);
    expect(await count(s)).toBe(1);
  });

  it("the finalized clock cannot be read: the call fails and nothing is deleted", async () => {
    const s = await stored((x) => x.revealDeadline + 10);
    s.world.failReads("always", { methods: ["getClock", "getAccounts", "getAccount"] });
    const error = await rejection(prune(s));
    expect(error).toBeInstanceOf(NetworkError);
    expect(await count(s)).toBe(1);
  });
});

describe("no other state deletes an entry", () => {
  it("reading status, listing bounties and submissions leaves the store alone, past every deadline", async () => {
    const s = await stored((x) => x.revealDeadline + 10_000);
    s.world.setAccount(s.bounty.address, null);
    const client = clientFor(s);
    s.store.ops.length = 0;
    await rejection(client.sudokuBounty.getStatus(s.bounty.address));
    await client.sudokuBounty.listBounties();
    expect(s.store.ops.some((o) => o.op === "delete")).toBe(false);
    expect(await count(s)).toBe(1);
  });

  it("a successful reveal does not delete its entry", async () => {
    const s = await stored((x) => x.commitDeadline + 100);
    s.world.pinClock("finalized", s.opensAt + 1);
    s.world.pinClock("confirmed", s.opensAt + 1);
    await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(s.store.ops.some((o) => o.op === "delete")).toBe(false);
    expect(await count(s)).toBe(1);
  });

  it("a failed reveal does not delete its entry", async () => {
    const s = await stored((x) => x.commitDeadline + 100);
    s.world.pinClock("finalized", s.opensAt + 1);
    s.world.pinClock("confirmed", s.opensAt + 1);
    s.world.policy = () => ({
      kind: "land",
      err: { raw: {}, instructionIndex: 2, customCode: 6019, summary: "x" },
    });
    await rejection(clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(await count(s)).toBe(1);
  });

  it("a prune for one bounty does not touch the entries of another", async () => {
    const s = await stored((x) => x.revealDeadline + 10);
    const other = entry({
      bounty: s.creator.address,
      solver: s.solver.address,
      createdSlot: 5n,
      commitment: new Uint8Array(32).fill(4),
      solution: SOLUTION_B,
    });
    await s.store.inner.put(other);
    const result = await clientFor(s).sudokuBounty.pruneSolutions({ bounty: s.bounty.address });
    expect(result.deleted).toHaveLength(1);
    expect(await s.store.inner.get(other)).not.toBeNull();
  });

  it("settled pending commits do not keep an entry alive once a condition holds", async () => {
    const s = await stored((x) => x.commitDeadline - 600, { submission: "none" });
    await s.store.inner.delete(s.stored);
    // A commit that is interrupted, then restarted after its version expired, leaves a settled record.
    s.world.policy = bySigning([{ kind: "drop" }], { kind: "land" });
    const controller = new AbortController();
    s.world.pinClock("finalized", null);
    s.world.after(1_000, () => controller.abort());
    const client = clientFor(s);
    await rejection(
      client.sudokuBounty.commit(
        { bounty: s.bounty.address, solution: SOLUTION_A },
        { signal: controller.signal },
      ),
    );
    await clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A });
    // Long after reveal_deadline, nothing is pending any more.
    s.world.setAccount(s.bounty.address, null);
    s.world.advance(10_000);
    const result = await clientFor(s).sudokuBounty.pruneSolutions();
    expect(result.deleted).toHaveLength(1);
    expect(await count(s)).toBe(0);
  });
});
