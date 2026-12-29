/**
 * Spec 7.2 "Pending commits", "Committing again", "Solution storage" and 8
 * "A guard on committing again", "Stored solutions" (the parts a commit does).
 */

import type { Signature } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  CommitPendingError,
  createMemorySolutionStore,
  InvalidStateError,
  identityKey,
  OutcomeUnknownError,
  ReplaceRequiredError,
  type SolutionIdentity,
  SolutionStoreError,
  serializeEntry,
  TransactionFailedError,
  WalletUnsupportedError,
  WrongPhaseError,
} from "../../src/index.ts";
import {
  attempt,
  buildSubmission,
  commitmentOf,
  entry,
  rejection,
  SOLUTION_A,
  SOLUTION_B,
} from "../support/fake/fixtures.ts";
import { clientFor, type Scenario, scenario } from "../support/fake/scenario.ts";
import { spyStore } from "../support/fake/stores.ts";
import { partialWallet, sendOnlyWallet, type WalletProbe } from "../support/fake/wallets.ts";
import { bySigning, type Fate, programFailure } from "../support/fake/world.ts";

const identity = (
  s: Scenario,
  commitment: Uint8Array,
  createdSlot = s.createdSlot,
): SolutionIdentity => ({
  bounty: s.bounty.address,
  solver: s.solver.address,
  createdSlot,
  commitment,
});

const commitA = (
  s: Scenario,
  extra: { replace?: boolean; allowMemoryOnly?: boolean } = {},
  options = {},
) =>
  clientFor(s).sudokuBounty.commit(
    { bounty: s.bounty.address, solution: SOLUTION_A, ...extra },
    options,
  );

const aCommitment = (s: Scenario) => commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A);
const bCommitment = (s: Scenario) => commitmentOf(s.bounty.address, s.solver.address, SOLUTION_B);

/** A fate in which the commit lands and the Submission appears. */
async function landsAndCreates(s: Scenario, commitment: Uint8Array, seq = 0): Promise<Fate> {
  const { address, snapshot } = await buildSubmission({
    bounty: s.bounty.address,
    solver: s.solver.address,
    commitment,
    seq,
    bountyCreatedSlot: s.createdSlot,
  });
  return {
    kind: "land",
    afterMs: 5_000,
    effect: (w) => w.setAccount(address, snapshot, "now"),
  };
}

describe("storing before signing, recording before sending", () => {
  it("writes the solution, then signs, then records signature and last valid height, then sends", async () => {
    const s = await scenario();
    const wallet = partialWallet(s.solver, { onSign: () => s.world.log.push("sign") });
    let during: ReturnType<typeof s.store.inner.list> | null = null;
    s.world.policy = () => {
      during ??= s.store.inner.list();
      return { kind: "land" };
    };
    await clientFor(s, { wallet }).sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    const log = s.world.log;
    const put = log.indexOf("store:put");
    const sign = log.indexOf("sign");
    const pending = log.indexOf("store:addPending");
    const send = log.findIndex((line) => line.startsWith("send:"));
    expect(put).toBeGreaterThanOrEqual(0);
    expect(put).toBeLessThan(sign);
    expect(sign).toBeLessThan(pending);
    expect(pending).toBeLessThan(send);

    const first = s.world.sent[0];
    expect(s.store.pendingWrites).toEqual([
      { signature: first?.signature, lastValidBlockHeight: first?.lastValidBlockHeight },
    ]);
    // At the moment of the first send the stored entry held the solution and the pending record.
    const entries = await (during as unknown as Promise<ReturnType<typeof entry>[]>);
    expect(entries).toHaveLength(1);
    expect(Array.from(entries[0]?.solution ?? [])).toEqual(Array.from(SOLUTION_A));
    expect(entries[0]?.pending).toEqual([
      { signature: first?.signature, lastValidBlockHeight: first?.lastValidBlockHeight },
    ]);
  });

  it("records every signature it makes, each before that signature is sent", async () => {
    const s = await scenario();
    s.world.policy = bySigning([{ kind: "drop" }], { kind: "land" });
    await commitA(s);
    expect(s.store.pendingWrites.map((a) => a.signature)).toEqual(s.world.signatures);
    const writes = s.world.log.reduce<string[]>((acc, line) => {
      if (line === "store:addPending" || line.startsWith("send:")) acc.push(line);
      return acc;
    }, []);
    // Each addPending comes before the first send of its signature.
    expect(writes[0]).toBe("store:addPending");
    const secondPending = writes.indexOf("store:addPending", 1);
    const firstOfSecond = writes.findIndex(
      (line, i) => i > 0 && line === `send:${s.world.signatures[1]}`,
    );
    expect(secondPending).toBeLessThan(firstOfSecond);
  });

  it("clears the pending record once the commit has landed, keeping the solution", async () => {
    const s = await scenario();
    await commitA(s);
    const [stored] = await s.store.inner.list();
    expect(Array.from(stored?.solution ?? [])).toEqual(Array.from(SOLUTION_A));
    expect(stored?.pending).toEqual([]);
  });

  it("keeps the pending record when the call ends with an unknown outcome", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "drop" });
    const controller = new AbortController();
    s.world.after(2_000, () => controller.abort());
    const error = await rejection(commitA(s, {}, { signal: controller.signal }));
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    const [stored] = await s.store.inner.list();
    expect(stored?.pending).toEqual([
      {
        signature: s.world.sent[0]?.signature,
        lastValidBlockHeight: s.world.sent[0]?.lastValidBlockHeight,
      },
    ]);
  });

  it("is stopped by a store that refuses the write: nothing is signed or sent", async () => {
    const s = await scenario();
    const probe: WalletProbe = { asked: 0, returned: [] };
    s.store.refuse("put");
    const error = await rejection(
      clientFor(s, { wallet: partialWallet(s.solver, { probe }) }).sudokuBounty.commit({
        bounty: s.bounty.address,
        solution: SOLUTION_A,
      }),
    );
    expect(error).toBeInstanceOf(SolutionStoreError);
    expect((error as SolutionStoreError).operation).toBe("write");
    expect(probe.asked).toBe(0);
    expect(s.world.sent).toHaveLength(0);
  });

  it("is stopped by a store that refuses the pending record: nothing is sent", async () => {
    const s = await scenario();
    s.store.refuse("addPending");
    const error = await rejection(commitA(s));
    expect(error).toBeInstanceOf(SolutionStoreError);
    expect((error as SolutionStoreError).operation).toBe("pending");
    expect(s.world.sent).toHaveLength(0);
  });

  it("is stopped by a store that cannot be read, because pending commits could not be checked", async () => {
    const s = await scenario();
    s.store.refuse("list");
    const error = await rejection(commitA(s));
    expect(error).toBeInstanceOf(SolutionStoreError);
    expect(s.world.sent).toHaveLength(0);
  });

  it("keeps the solution in memory when the store refuses and the caller allowed memory only", async () => {
    const s = await scenario();
    s.store.refuse("put");
    s.store.refuse("list");
    const result = await commitA(s, { allowMemoryOnly: true });
    expect(result.storage).toBe("memory");
    expect(result.transaction?.signatures).toHaveLength(1);
    expect(await s.store.inner.list()).toHaveLength(0);
  });

  it("is refused for a wallet that cannot be used before anything is sent, leaving its entry without a record", async () => {
    const s = await scenario();
    const { wallet } = sendOnlyWallet(s.solver);
    const error = await rejection(
      clientFor(s, { wallet }).sudokuBounty.commit({
        bounty: s.bounty.address,
        solution: SOLUTION_A,
      }),
    );
    expect(error).toBeInstanceOf(WalletUnsupportedError);
    expect(s.world.sent).toHaveLength(0);
    const stored = await s.store.inner.list();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.pending).toEqual([]);
    expect(stored[0]?.landedSlot).toBeUndefined();
  });
});

describe("a second commit for the same bounty and solver while one is pending", () => {
  it("is refused with CommitPendingError and sends nothing of its own", async () => {
    const s = await scenario();
    const client = clientFor(s);
    let second: Promise<unknown> | null = null;
    s.world.policy = () => {
      second ??= client.sudokuBounty
        .commit({ bounty: s.bounty.address, solution: SOLUTION_B, replace: true })
        .then(
          () => null,
          (e: unknown) => e,
        );
      return { kind: "land" };
    };
    await client.sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A });
    const error = await (second as unknown as Promise<unknown>);
    expect(error).toBeInstanceOf(CommitPendingError);
    expect(s.world.signatures).toHaveLength(1);
    // B was never written either.
    expect(await s.store.inner.list()).toHaveLength(1);
  });

  it("is refused even for the very same solution", async () => {
    const s = await scenario();
    const client = clientFor(s);
    let second: Promise<unknown> | null = null;
    s.world.policy = () => {
      second ??= client.sudokuBounty
        .commit({ bounty: s.bounty.address, solution: SOLUTION_A })
        .then(
          () => null,
          (e: unknown) => e,
        );
      return { kind: "land" };
    };
    await client.sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A });
    expect(await (second as unknown as Promise<unknown>)).toBeInstanceOf(CommitPendingError);
  });

  it("is allowed again once the first call has ended, also after it failed", async () => {
    const s = await scenario();
    const client = clientFor(s);
    s.world.policy = bySigning([{ kind: "land", err: programFailure(6014, 2) }], { kind: "land" });
    await rejection(client.sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }));
    const result = await client.sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(result.transaction?.signatures).toHaveLength(1);
  });

  it("does not block another solver on the same bounty", async () => {
    const s = await scenario();
    const other = await (await import("../support/fake/wallets.ts")).newKey();
    const first = clientFor(s);
    const second = (await import("../support/fake/fixtures.ts")).makeClient({
      world: s.world,
      wallet: other.signer,
      store: createMemorySolutionStore(),
    });
    let blocked: unknown = null;
    s.world.policy = (tx) => {
      if (tx.sendIndex === 1 && tx.parsed.feePayer === s.solver.address) {
        blocked = second.sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A });
      }
      return { kind: "land" };
    };
    await first.sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A });
    const result = (await blocked) as { transaction: unknown };
    expect(result.transaction).not.toBeNull();
  });
});

describe("after a restart (a new client on the same store)", () => {
  async function interrupted(s: Scenario, fate: Fate | ((n: number) => Fate), abortAt = 1_000) {
    s.world.policy = typeof fate === "function" ? (tx) => fate(tx.signingIndex) : () => fate;
    const controller = new AbortController();
    s.world.after(abortAt, () => controller.abort());
    const error = await rejection(commitA(s, {}, { signal: controller.signal }));
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    return error as OutcomeUnknownError;
  }

  it("a pending commit that landed is settled first: the same solution is then already committed and nothing is sent", async () => {
    const s = await scenario();
    const fate = await landsAndCreates(s, await aCommitment(s));
    const first = await interrupted(s, fate);
    const sentBefore = s.world.sent.length;
    const result = await commitA(s);
    expect(result.alreadyCommitted).toBe(true);
    expect(result.transaction).toBeNull();
    expect(s.world.sent).toHaveLength(sentBefore);
    expect(s.world.signatures).toEqual(first.attempts.map((a) => a.signature));
    expect(s.world.landedSignatures()).toEqual(s.world.signatures);
  });

  it("a pending commit that expired is settled first, never sent again, and then a new one is signed", async () => {
    const s = await scenario();
    const first = await interrupted(s, (n) => (n === 0 ? { kind: "drop" } : { kind: "land" }));
    const restartAt = s.world.now;
    const result = await commitA(s);
    expect(s.world.signatures).toHaveLength(2);
    const [old, fresh] = s.world.signatures as [Signature, Signature];
    expect(first.attempts[0]?.signature).toBe(old);
    for (const send of s.world.sendsOf(old)) expect(send.atMs).toBeLessThanOrEqual(restartAt);
    // The new version was signed only after the old one was proven expired.
    const second = s.world.sendsOf(fresh)[0];
    expect(s.world.heightAtMs(second?.atMs ?? 0, "finalized")).toBeGreaterThan(
      first.attempts[0]?.lastValidBlockHeight ?? 0n,
    );
    expect(result.transaction?.signatures).toEqual([fresh]);
    expect(s.world.landedSignatures()).toEqual([fresh]);
  });

  it("a pending commit whose outcome is unknown stops the new commit: OutcomeUnknown, nothing new is signed or sent", async () => {
    const s = await scenario();
    const first = await interrupted(s, { kind: "drop" });
    const sentBefore = s.world.sent.length;
    s.world.failReads("always", { methods: ["getSignatureStatuses"] });
    const probe: WalletProbe = { asked: 0, returned: [] };
    const error = await rejection(
      clientFor(s, { wallet: partialWallet(s.solver, { probe }) }).sudokuBounty.commit({
        bounty: s.bounty.address,
        solution: SOLUTION_A,
      }),
    );
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect((error as OutcomeUnknownError).attempts).toEqual(first.attempts);
    expect(probe.asked).toBe(0);
    expect(s.world.sent).toHaveLength(sentBefore);
    // The record is still there for the next try.
    const [stored] = await s.store.inner.list();
    expect(stored?.pending).toEqual(first.attempts);
  });

  it("a pending commit that landed with an error does not block: the same solution is signed again", async () => {
    const s = await scenario();
    await interrupted(s, (n) =>
      n === 0 ? { kind: "land", afterMs: 5_000, err: programFailure(6014, 2) } : { kind: "land" },
    );
    const result = await commitA(s);
    expect(s.world.signatures).toHaveLength(2);
    expect(result.alreadyCommitted).toBe(false);
  });

  it("settling reads the pending record from the store, not from the old client", async () => {
    const s = await scenario();
    const shared = createMemorySolutionStore();
    const store = spyStore(shared, s.world);
    const first = clientFor(s, { store });
    s.world.policy = () => ({ kind: "drop" });
    const controller = new AbortController();
    s.world.after(1_000, () => controller.abort());
    await rejection(
      first.sudokuBounty.commit(
        { bounty: s.bounty.address, solution: SOLUTION_A },
        { signal: controller.signal },
      ),
    );
    const restarted = clientFor(s, { store: spyStore(shared, s.world) });
    s.world.policy = bySigning([{ kind: "drop" }], { kind: "land" });
    const result = await restarted.sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(result.transaction?.signatures).toHaveLength(1);
    expect(s.world.signatures).toHaveLength(2);
  });

  it("ignores the pending commits of another bounty", async () => {
    const s = await scenario();
    const foreign = "5".repeat(87) as Signature;
    await s.store.inner.put(
      entry({
        bounty: s.creator.address,
        solver: s.solver.address,
        createdSlot: 1n,
        commitment: new Uint8Array(32).fill(3),
        solution: SOLUTION_A,
        pending: [attempt(foreign, 1n << 40n)],
      }),
    );
    await commitA(s);
    expect(s.world.statusQueries.every((q) => !q.signatures.includes(foreign))).toBe(true);
    expect(s.world.signatures).toHaveLength(1);
  });
});

describe("the guard on committing again", () => {
  it("sends nothing for the same solution, stores it and says so", async () => {
    const s = await scenario();
    const commitment = await aCommitment(s);
    const probe: WalletProbe = { asked: 0, returned: [] };
    const { address, snapshot } = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment,
      seq: 4,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.setAccount(address, snapshot);
    const result = await clientFor(s, {
      wallet: partialWallet(s.solver, { probe }),
    }).sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(result.alreadyCommitted).toBe(true);
    expect(result.transaction).toBeNull();
    expect(result.seq).toBe(4);
    expect(Array.from(result.commitment)).toEqual(Array.from(commitment));
    expect(s.world.sent).toHaveLength(0);
    expect(probe.asked).toBe(0);
    const stored = await s.store.inner.get(identity(s, commitment));
    expect(Array.from(stored?.solution ?? [])).toEqual(Array.from(SOLUTION_A));
  });

  it("refuses a different solution with a typed error, sending nothing, unless replacing is asked for", async () => {
    const s = await scenario();
    const existing = await bCommitment(s);
    const { address, snapshot } = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: existing,
      seq: 3,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.setAccount(address, snapshot);
    const error = await rejection(commitA(s));
    expect(error).toBeInstanceOf(ReplaceRequiredError);
    expect(Array.from((error as ReplaceRequiredError).existingCommitment)).toEqual(
      Array.from(existing),
    );
    expect((error as ReplaceRequiredError).seq).toBe(3);
    expect(s.world.sent).toHaveLength(0);

    const result = await commitA(s, { replace: true });
    expect(result.alreadyCommitted).toBe(false);
    expect(s.world.signatures).toHaveLength(1);
    // The commitment sent is the new solution's.
    const stored = await s.store.inner.get(identity(s, await aCommitment(s)));
    expect(Array.from(stored?.solution ?? [])).toEqual(Array.from(SOLUTION_A));
  });

  it("does not count a Submission of an earlier bounty instance, whatever it holds", async () => {
    for (const [which, state] of [
      ["same", 1],
      ["other", 1],
      ["other", 2],
    ] as const) {
      const s = await scenario();
      const same = which === "same" ? await aCommitment(s) : new Uint8Array(32).fill(9);
      const { address, snapshot } = await buildSubmission({
        bounty: s.bounty.address,
        solver: s.solver.address,
        commitment: same,
        state,
        seq: 2,
        bountyCreatedSlot: s.createdSlot - 1n,
      });
      s.world.setAccount(address, snapshot);
      const result = await commitA(s);
      expect(result.alreadyCommitted).toBe(false);
      expect(s.world.signatures).toHaveLength(1);
    }
  });

  it("reads the Submission at confirmed commitment: seen at confirmed counts, seen only at processed does not", async () => {
    const seen = await scenario();
    const commitment = await aCommitment(seen);
    const built = await buildSubmission({
      bounty: seen.bounty.address,
      solver: seen.solver.address,
      commitment,
      bountyCreatedSlot: seen.createdSlot,
    });
    seen.world.advance(10_000);
    seen.world.setAccountAt(built.address, built.snapshot, ["confirmed"]);
    expect((await commitA(seen)).alreadyCommitted).toBe(true);

    const early = await scenario();
    const built2 = await buildSubmission({
      bounty: early.bounty.address,
      solver: early.solver.address,
      commitment: await aCommitment(early),
      bountyCreatedSlot: early.createdSlot,
    });
    early.world.advance(10_000);
    early.world.setAccountAt(built2.address, built2.snapshot, ["processed"]);
    const result = await commitA(early);
    expect(result.alreadyCommitted).toBe(false);
    expect(early.world.signatures).toHaveLength(1);
  });

  it("applies to nothing at the instruction level", async () => {
    const s = await scenario();
    const commitment = await aCommitment(s);
    const { address, snapshot } = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.setAccount(address, snapshot);
    const built = await clientFor(s).sudokuBounty.instructions.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(built.instructions).toHaveLength(1);
    expect(s.world.sent).toHaveLength(0);
  });
});

describe("solution storage identity", () => {
  it("never overwrites an entry with another identity, and keeps it byte for byte", async () => {
    const s = await scenario();
    const aC = await aCommitment(s);
    const bC = await bCommitment(s);
    const otherInstance = entry({
      bounty: s.bounty.address,
      solver: s.solver.address,
      createdSlot: s.createdSlot - 1n,
      commitment: aC,
      solution: Uint8Array.from(SOLUTION_B),
      pending: [],
    });
    const otherCommitment = entry({
      bounty: s.bounty.address,
      solver: s.solver.address,
      createdSlot: s.createdSlot,
      commitment: bC,
      solution: SOLUTION_B,
      pending: [],
    });
    await s.store.inner.put(otherInstance);
    await s.store.inner.put(otherCommitment);
    await commitA(s);
    expect(await s.store.inner.list()).toHaveLength(3);
    const a = await s.store.inner.get(otherInstance);
    const b = await s.store.inner.get(otherCommitment);
    expect(serializeEntry(a as never)).toBe(serializeEntry(otherInstance));
    expect(serializeEntry(b as never)).toBe(serializeEntry(otherCommitment));
    const mine = await s.store.inner.get(identity(s, aC));
    expect(Array.from(mine?.solution ?? [])).toEqual(Array.from(SOLUTION_A));
    expect(identityKey(mine as never)).not.toBe(identityKey(otherInstance));
  });

  it("keeps an earlier entry with the same identity as it was", async () => {
    const s = await scenario();
    const aC = await aCommitment(s);
    const earlier = entry({
      bounty: s.bounty.address,
      solver: s.solver.address,
      createdSlot: s.createdSlot,
      commitment: aC,
      solution: SOLUTION_A,
      pending: [],
    });
    await s.store.inner.put(earlier);
    s.world.policy = () => ({ kind: "land", err: programFailure(6014, 2) });
    await rejection(commitA(s));
    // The call did not write this entry, so a failure does not remove it.
    expect(await s.store.inner.get(earlier)).not.toBeNull();
  });
});

describe("what a failed commit does with the entry it wrote (spec 7.2 Solution storage and Pending commits)", () => {
  /** The entry is there, whole, with no record of this commit and no landed slot. */
  async function expectKeptClean(s: Scenario) {
    const stored = await s.store.inner.list();
    expect(stored).toHaveLength(1);
    expect(Array.from(stored[0]?.solution ?? [])).toEqual(Array.from(SOLUTION_A));
    expect(stored[0]?.pending).toEqual([]);
    expect(stored[0]?.landedSlot).toBeUndefined();
  }

  it("keeps it, without its records, when the transaction landed with an error", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "land", err: programFailure(6014, 2) });
    await rejection(commitA(s));
    expect(s.world.sent.length).toBeGreaterThan(0);
    await expectKeptClean(s);
  });

  it("keeps it, without its records, when the wallet refused to sign", async () => {
    const s = await scenario();
    const wallet = partialWallet(s.solver, { refuse: () => new Error("no") });
    await rejection(
      clientFor(s, { wallet }).sudokuBounty.commit({
        bounty: s.bounty.address,
        solution: SOLUTION_A,
      }),
    );
    await expectKeptClean(s);
    // Nothing was signed, so the entry is not rewritten: another process may be recording on it.
    expect(s.store.ops.filter((o) => o.op === "clearPending")).toEqual([]);
  });

  it("keeps it, without its records, when the node refused the transaction before sending it on", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "preflight-failed", failure: programFailure(6014, 2) });
    await rejection(commitA(s));
    await expectKeptClean(s);
  });

  it("keeps it, without its records, when every version expired with no status and the deadline passed", async () => {
    const s = await scenario({ commitIn: 300 });
    s.world.policy = () => ({ kind: "drop" });
    const error = await rejection(commitA(s));
    expect(error).toBeInstanceOf(WrongPhaseError);
    expect(s.world.signatures.length).toBeGreaterThan(0);
    await expectKeptClean(s);
  });

  it("keeps it when the outcome is unknown, with its pending record", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "drop" });
    s.world.failReads("always", { methods: ["getSignatureStatuses"] });
    const error = await rejection(commitA(s));
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    const [stored] = await s.store.inner.list();
    expect(stored?.pending).toHaveLength(1);
  });

  it("keeps it when a network error stopped the call", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "drop" });
    s.world.failReads("always", { methods: ["getFinalizedBlock"] });
    const error = await rejection(commitA(s));
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect(await s.store.inner.list()).toHaveLength(1);
  });

  it("touches nothing but its own entry when it fails on a landed error with another entry present", async () => {
    const s = await scenario();
    const bC = await bCommitment(s);
    const other = entry({
      bounty: s.bounty.address,
      solver: s.solver.address,
      createdSlot: s.createdSlot,
      commitment: bC,
      solution: SOLUTION_B,
    });
    await s.store.inner.put(other);
    s.world.policy = () => ({ kind: "land", err: programFailure(6014, 2) });
    const error = await rejection(commitA(s));
    expect(error).toBeInstanceOf(TransactionFailedError);
    expect(await s.store.inner.list()).toHaveLength(2);
    expect(serializeEntry((await s.store.inner.get(other)) as never)).toBe(serializeEntry(other));
    expect(await s.store.inner.get(identity(s, await aCommitment(s)))).not.toBeNull();
  });
});

describe("a commit's own checks", () => {
  it("does not take a Submission in state Verified of this instance for a reason to send again", async () => {
    const s = await scenario();
    const { address, snapshot } = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: await aCommitment(s),
      state: 2,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.setAccount(address, snapshot);
    const error = await rejection(commitA(s));
    expect(error).toBeInstanceOf(InvalidStateError);
    expect(s.world.sent).toHaveLength(0);
  });
});
