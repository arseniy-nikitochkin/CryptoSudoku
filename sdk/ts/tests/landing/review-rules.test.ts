/**
 * The rules added to spec 7.2, 7.3 and 8 on 2026-12-28 (change log): failed
 * reads, old answers, a simulation that fails on the claim or on an unknown
 * blockhash, revealing again, the single finalized answer for deletion, and a
 * fee payer without a wallet.
 */

import { createClient, extendClient } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  createMemorySolutionStore,
  createSudokuBountyClient,
  NetworkError,
  SudokuBountyError,
  sudokuBounty,
  WalletRequiredError,
} from "../../src/index.ts";
import {
  buildSubmission,
  commitmentOf,
  entry,
  makeClient,
  PROGRAM,
  putBounty,
  rejection,
  SOLUTION_A,
} from "../support/fake/fixtures.ts";
import {
  clientFor,
  limitedScenario,
  revealScenario,
  type Scenario,
  scenario,
} from "../support/fake/scenario.ts";
import { newKey, partialWallet, type WalletProbe } from "../support/fake/wallets.ts";
import { bySigning, type FakeWorld, type Fate, tooManyRequests } from "../support/fake/world.ts";

const CLOCK = "SysvarC1ock11111111111111111111111111111111";

const notReached = () =>
  Object.assign(new Error("Minimum context slot has not been reached"), { code: -32016 });
const malformed = () =>
  Object.assign(new Error("Invalid params: malformed request"), { code: -32602 });

describe("failed reads (7.2)", () => {
  it("before anything is signed, failures that last 100 seconds are repeated and the call succeeds", async () => {
    const s = await scenario();
    s.world.failReads("always", { when: (w) => w.now < 100_000 });
    const result = await clientFor(s).sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(result.transaction?.signatures).toHaveLength(1);
    expect(s.world.now).toBeGreaterThanOrEqual(100_000);
  });

  it("a commit whose Bounty can never be read ends with a network error after about two minutes, nothing signed (7.2 Failed reads: the deadline is not read yet)", async () => {
    const s = await scenario({ commitIn: 600 });
    const probe: WalletProbe = { asked: 0, returned: [] };
    s.world.failReads("always", { methods: ["getAccount", "getAccounts"] });
    const error = await rejection(
      clientFor(s, { wallet: partialWallet(s.solver, { probe }) }).sudokuBounty.commit({
        bounty: s.bounty.address,
        solution: SOLUTION_A,
      }),
    );
    expect(error).toBeInstanceOf(NetworkError);
    expect(s.world.now / 1000).toBeGreaterThanOrEqual(100);
    expect(s.world.now / 1000).toBeLessThanOrEqual(180);
    expect(probe.asked).toBe(0);
    expect(s.world.sent).toHaveLength(0);
  });

  it("a commit that has read its deadline goes on past two minutes of failing reads until the deadline (7.2 Failed reads)", async () => {
    const s = await scenario({ commitIn: 600 });
    const probe: WalletProbe = { asked: 0, returned: [] };
    // The Bounty is read once; after that the blockhash and every account read fail for good.
    s.world.failReads("always", {
      methods: ["getLatestBlockhash", "getAccount", "getAccounts"],
      when: (w) => w.accountReads.length >= 1,
    });
    const error = await rejection(
      clientFor(s, { wallet: partialWallet(s.solver, { probe }) }).sudokuBounty.commit({
        bounty: s.bounty.address,
        solution: SOLUTION_A,
      }),
    );
    expect(error).toBeInstanceOf(SudokuBountyError);
    expect(s.world.now / 1000).toBeGreaterThan(180);
    expect(s.world.now / 1000).toBeGreaterThanOrEqual(590);
    expect(s.world.now / 1000).toBeLessThanOrEqual(700);
    expect(probe.asked).toBe(0);
    expect(s.world.sent).toHaveLength(0);
  });

  it("a reveal whose Bounty can never be read ends with a network error after about two minutes, nothing sent", async () => {
    const s = await revealScenario({ commitIn: -100, revealWindow: 600 });
    s.world.failReads("always", { methods: ["getAccount", "getAccounts"] });
    const error = await rejection(clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(NetworkError);
    expect(s.world.now / 1000).toBeGreaterThanOrEqual(100);
    expect(s.world.now / 1000).toBeLessThanOrEqual(180);
    expect(s.world.sent).toHaveLength(0);
  });

  it("a reveal that has read its deadline goes on past two minutes of failing reads until the deadline", async () => {
    const s = await revealScenario({ commitIn: -100, revealWindow: 600 });
    s.world.failReads("always", {
      methods: ["getLatestBlockhash", "getAccount", "getAccounts"],
      when: (w) => w.accountReads.length >= 1,
    });
    const error = await rejection(clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(SudokuBountyError);
    expect(s.world.now / 1000).toBeGreaterThan(180);
    expect(s.world.sent).toHaveLength(0);
  });

  it("a close, before anything is signed, ends with a network error after about two minutes of failing reads (7.2 Failed reads)", async () => {
    const s = await limitedScenario("close");
    const probe: WalletProbe = { asked: 0, returned: [] };
    s.world.failReads("always");
    const error = await rejection(
      clientFor(s, { wallet: partialWallet(s.creator, { probe }) }).sudokuBounty.closeBounty({
        bounty: s.bounty.address,
      }),
    );
    expect(error).toBeInstanceOf(NetworkError);
    expect(s.world.now / 1000).toBeGreaterThanOrEqual(100);
    expect(s.world.now / 1000).toBeLessThanOrEqual(180);
    expect(probe.asked).toBe(0);
    expect(s.world.sent).toHaveLength(0);
  });

  it.each([
    ["a 429", tooManyRequests],
    ["a node that has not reached the slot asked for", notReached],
  ])("repeats %s", async (_name, error) => {
    const s = await scenario();
    s.world.failReads(4, { methods: ["getClock"], error });
    const result = await clientFor(s).sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(result.transaction?.signatures).toHaveLength(1);
    expect(s.world.callCount("getClock")).toBeGreaterThan(4);
  });

  it("does not repeat a malformed request: the call ends at once", async () => {
    const s = await scenario();
    s.world.failReads("always", { methods: ["getClock"], error: malformed });
    const error = await rejection(
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(error).toBeInstanceOf(NetworkError);
    expect(s.world.callCount("getClock")).toBe(1);
    expect(s.world.now).toBeLessThan(5_000);
  });

  it("repeats with growing pauses", async () => {
    const s = await scenario();
    s.world.failReads("always", { methods: ["getClock"], error: tooManyRequests });
    await rejection(
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    const times = s.world.calls.filter((c) => c.method === "getClock").map((c) => c.atMs);
    const gaps = times.slice(1).map((t, i) => t - (times[i] ?? 0));
    expect(gaps.length).toBeGreaterThan(3);
    expect(gaps.at(-1) ?? 0).toBeGreaterThan(gaps[0] ?? 0);
    for (let i = 1; i < gaps.length; i++)
      expect(gaps[i] ?? 0).toBeGreaterThanOrEqual(gaps[i - 1] ?? 0);
    // No pause above 10 seconds unless the node asks for it (7.2 Failed reads).
    for (const gap of gaps) expect(gap).toBeLessThanOrEqual(10_000);
  });

  /** True once the first reads of the Bounty and of the clock have been answered. */
  const ready = (w: FakeWorld) =>
    w.accountReads.length >= 1 &&
    (w.clockReads >= 1 || w.accountReads.some((r) => r.addresses.includes(CLOCK as never)));

  it.each([100_000, 300_000])(
    "a reveal that is waiting for its opening goes on through an outage of reads that ends at %i ms, then is sent, never before the finalized clock is past the opening (7.2 Failed reads)",
    async (until) => {
      const s = await revealScenario({ commitIn: 3_600 });
      s.world.clockLag.finalized = 30;
      s.world.setUnix(s.opensAt - 10);
      s.world.failReads("always", { when: (w) => ready(w) && w.now < until });
      const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
      expect(result.signatures).toHaveLength(1);
      expect(s.world.signatures).toHaveLength(1);
      expect(s.world.sent[0]?.atMs).toBeGreaterThanOrEqual(until);
      expect(s.world.sent[0]?.clock.finalized).toBeGreaterThanOrEqual(s.opensAt);
    },
  );

  it("a reveal that is waiting for its opening ends only when it is aborted", async () => {
    const s = await revealScenario({ commitIn: 3_600 });
    s.world.clockLag.finalized = 30;
    s.world.setUnix(s.opensAt - 10);
    s.world.failReads("always", { when: ready });
    const controller = new AbortController();
    s.world.after(900_000, () => controller.abort());
    const error = await rejection(
      clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }, { signal: controller.signal }),
    );
    expect(error).toBeDefined();
    expect(s.world.now).toBeGreaterThanOrEqual(900_000);
    expect(s.world.sent).toHaveLength(0);
  });

  it("a reveal that has read its deadline goes on past two minutes of failing reads until the deadline", async () => {
    const s = await revealScenario({ commitIn: -100, revealWindow: 600 });
    s.world.failReads("always", { when: ready });
    const error = await rejection(clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(SudokuBountyError);
    expect(s.world.now / 1000).toBeGreaterThan(180);
    expect(s.world.sent).toHaveLength(0);
  });

  it("reads that fail from the very start end a reveal after about two minutes with NetworkError, nothing signed", async () => {
    const s = await revealScenario({ commitIn: -100, revealWindow: 600 });
    const probe: WalletProbe = { asked: 0, returned: [] };
    s.world.failReads("always");
    const error = await rejection(
      clientFor(s, { wallet: partialWallet(s.solver, { probe }) }).sudokuBounty.reveal({
        bounty: s.bounty.address,
      }),
    );
    expect(error).toBeInstanceOf(NetworkError);
    expect(s.world.now / 1000).toBeGreaterThanOrEqual(100);
    expect(s.world.now / 1000).toBeLessThanOrEqual(180);
    expect(probe.asked).toBe(0);
    expect(s.world.sent).toHaveLength(0);
  });
});

describe("old answers: a repeated commit on a lagging node (7.2 Old answers, Committing again)", () => {
  async function landed(honor: boolean) {
    const s = await scenario();
    s.world.honorMinContextSlot = honor;
    const commitment = await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A);
    const sub = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment,
      seq: 3,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.policy = () => ({
      kind: "land",
      effect: (w) => w.setAccount(sub.address, sub.snapshot, "now"),
    });
    const client = clientFor(s);
    const first = await client.sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(first.transaction?.signatures).toHaveLength(1);
    // From now on account reads come from a node 40 seconds behind, until 60 seconds pass.
    s.world.accountLagBlocks = 100;
    s.world.after(60_000, () => {
      s.world.accountLagBlocks = 0;
    });
    return { s, client };
  }

  it.each([true, false])(
    "sends nothing for a repeat of the landed commit (node honours the minimum slot: %s)",
    async (honor) => {
      const { s, client } = await landed(honor);
      const sentBefore = s.world.sent.length;
      const again = await client.sudokuBounty.commit({
        bounty: s.bounty.address,
        solution: SOLUTION_A,
      });
      expect(again.alreadyCommitted).toBe(true);
      expect(s.world.sent).toHaveLength(sentBefore);
      expect(s.world.signatures).toHaveLength(1);
    },
  );

  it.each([true, false])(
    "also after a restart (node honours the minimum slot: %s)",
    async (honor) => {
      const { s } = await landed(honor);
      const sentBefore = s.world.sent.length;
      const restarted = clientFor(s);
      const again = await restarted.sudokuBounty.commit({
        bounty: s.bounty.address,
        solution: SOLUTION_A,
      });
      expect(again.alreadyCommitted).toBe(true);
      expect(s.world.sent).toHaveLength(sentBefore);
    },
  );
});

describe("how a call ends (7.2)", () => {
  it("a reveal whose claim fails the simulation is signed again alone", async () => {
    const s = await revealScenario();
    const claimFails: Fate = {
      kind: "preflight-failed",
      failure: {
        raw: { InstructionError: [3, { Custom: 6017 }] },
        instructionIndex: 3,
        customCode: 6017,
        summary: "Instruction 3 failed with custom error 6017.",
      },
    };
    s.world.policy = bySigning([claimFails], { kind: "land" });
    const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(s.world.signatures).toHaveLength(2);
    const [first, second] = s.world.signatures.map((sig) => s.world.sendsOf(sig)[0]);
    expect(first?.parsed.programInstructions).toHaveLength(2);
    expect(second?.parsed.programInstructions).toHaveLength(1);
    expect(result.claimed).toBe(false);
    expect(result.claimSkipped).toMatchObject({ reason: "claim-failed" });
    expect(s.world.landedSignatures()).toEqual([s.world.signatures[1]]);
    // "At once": no pause between the failed simulation and the second signature.
    expect((second?.atMs ?? 0) - (first?.atMs ?? 0)).toBeLessThan(2_000);
    expect(result.signature).toBe(s.world.signatures[1]);
  });

  it("a simulation that fails only on an unknown blockhash is resent, not ended", async () => {
    const s = await scenario();
    s.world.policy = (tx) =>
      tx.sendIndex < 3
        ? {
            kind: "preflight-failed",
            failure: {
              raw: "BlockhashNotFound",
              instructionIndex: null,
              customCode: null,
              summary: "Blockhash not found",
            },
          }
        : { kind: "land" };
    const result = await clientFor(s).sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(s.world.signatures).toHaveLength(1);
    const sends = s.world.sendsOf(s.world.signatures[0] as never);
    expect(sends.length).toBeGreaterThanOrEqual(3);
    for (const send of sends)
      expect(Buffer.from(send.parsed.wire)).toEqual(Buffer.from(sends[0]?.parsed.wire ?? []));
    expect(result.transaction?.signatures).toEqual(s.world.signatures);
  });
});

describe("revealing again (7.2)", () => {
  it("sends nothing when the Submission at confirmed commitment is already Verified", async () => {
    const s = await revealScenario();
    const done = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: s.commitment,
      state: 2,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.advance(20_000);
    // Verified at confirmed, not yet finalized: an earlier reveal has landed but is not finalized.
    s.world.setAccountAt(done.address, done.snapshot, ["confirmed"]);
    const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(s.world.sent).toHaveLength(0);
    expect(result.sent).toBe(false);
    expect(result.notSent).toBe("already-verified");
    expect(result.signature).toBeNull();
    expect(result.slot).toBeNull();
    expect(result.feeLamports).toBe(0n);
    expect(result.winner).toBe(true);
  });

  it("sends nothing when the Submission is gone at confirmed commitment because the prize was paid", async () => {
    const s = await revealScenario();
    const sub = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: s.commitment,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.advance(20_000);
    s.world.setAccountAt(sub.address, null, ["confirmed"]);
    const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(s.world.sent).toHaveLength(0);
    expect(result.sent).toBe(false);
    expect(result.notSent).toBe("submission-closed");
    expect(result.signature).toBeNull();
    expect(result.slot).toBeNull();
    expect(result.feeLamports).toBe(0n);
    expect(result.winner).toBeNull();
  });

  it("still sends when the Submission is Committed at confirmed commitment", async () => {
    const s = await revealScenario();
    const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(result.signatures).toHaveLength(1);
    expect(result.sent).toBe(true);
    expect(result.notSent).toBeNull();
  });
});

describe("deleting a stored solution rests on one finalized answer (8)", () => {
  async function pastCommit(): Promise<Scenario & { commitment: Uint8Array }> {
    const s = await scenario({ commitIn: 3_600 });
    const commitment = await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A);
    await s.store.inner.put(
      entry({
        bounty: s.bounty.address,
        solver: s.solver.address,
        createdSlot: s.createdSlot,
        commitment,
        solution: SOLUTION_A,
      }),
    );
    const sub = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.setAccount(sub.address, sub.snapshot);
    s.world.pinClock("finalized", s.commitDeadline + 100);
    return { ...s, commitment };
  }

  it("reads the clock, the Bounty and the Submission in one request at finalized commitment", async () => {
    const s = await pastCommit();
    await clientFor(s).sudokuBounty.pruneSolutions();
    const finalized = s.world.accountReads.filter((r) => r.commitment === "finalized");
    const together = finalized.find(
      (r) => r.addresses.includes(CLOCK as never) && r.addresses.includes(s.bounty.address),
    );
    expect(together).toBeDefined();
    expect(finalized.some((r) => r.addresses.length >= 3)).toBe(true);
  });

  it.each([true, false])(
    "keeps an entry whose Bounty a finalized answer from before its creation does not show (node honours the minimum slot: %s)",
    async (honor) => {
      const s = await scenario();
      s.world.honorMinContextSlot = honor;
      s.world.advance(10_000);
      const created = s.world.slotAt("processed");
      await putBounty(
        s.world,
        {
          creator: s.creator.address,
          commitDeadline: s.commitDeadline,
          revealDeadline: s.revealDeadline,
          createdSlot: created,
        },
        "now",
      );
      const commitment = await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A);
      await s.store.inner.put(
        entry({
          bounty: s.bounty.address,
          solver: s.solver.address,
          createdSlot: created,
          commitment,
          solution: SOLUTION_A,
        }),
      );
      // Finalized head is still before the creation slot: the answer shows no Bounty.
      expect(s.world.slotAt("finalized")).toBeLessThan(created);
      const result = await clientFor(s).sudokuBounty.pruneSolutions();
      expect(result.deleted).toHaveLength(0);
      expect((await s.store.inner.list()).length).toBe(1);
    },
  );
});

describe("a fee payer without a wallet never acts (7.3)", () => {
  it("createSudokuBountyClient with only a feePayer refuses an action as with no wallet", async () => {
    const s = await scenario();
    const payer = await newKey();
    const client = await createSudokuBountyClient({
      feePayer: payer.signer,
      transport: s.world,
      scheduler: s.world,
      store: createMemorySolutionStore(),
    });
    const error = await rejection(
      client.sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(error).toBeInstanceOf(WalletRequiredError);
    expect(s.world.sent).toHaveLength(0);
  });

  it("a client composed with a payer and no identity refuses an action", async () => {
    const s = await scenario();
    const payer = await newKey();
    const client = createClient()
      .use((c) => extendClient(c, { payer: payer.signer }))
      .use(
        sudokuBounty({
          transport: s.world,
          scheduler: s.world,
          store: createMemorySolutionStore(),
        }),
      );
    const error = await rejection(
      client.sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(error).toBeInstanceOf(WalletRequiredError);
    expect(s.world.sent).toHaveLength(0);
  });

  it("with a wallet and a separate feePayer, the fee payer pays and both sign", async () => {
    const s = await scenario();
    const payer = await newKey();
    const client = await createSudokuBountyClient({
      wallet: s.solver.signer,
      feePayer: payer.signer,
      transport: s.world,
      scheduler: s.world,
      store: createMemorySolutionStore(),
    });
    await client.sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A });
    const tx = s.world.sent[0]?.parsed;
    expect(tx?.feePayer).toBe(payer.address);
    expect(tx?.signers).toContain(s.solver.address);
    expect(PROGRAM).toBeDefined();
    expect(makeClient).toBeDefined();
  });
});
