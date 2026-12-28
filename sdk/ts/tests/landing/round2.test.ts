/**
 * Spec 7.2 as revised on 2026-12-28 (round 2): failed reads with a retry-after,
 * old answers, which sends are simulated, a claim that fails after the reveal,
 * a limit that is too low, pending commits of another solution, revealing
 * again, and what the wallet changed with a separate fee payer (6, row 31).
 */

import type { Signature } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  NetworkError,
  OutcomeUnknownError,
  SudokuBountyError,
  TransportReadError,
  WalletChangedTransactionError,
} from "../../src/index.ts";
import {
  buildSubmission,
  commitmentOf,
  rejection,
  SOLUTION_A,
  SOLUTION_B,
} from "../support/fake/fixtures.ts";
import {
  clientFor,
  limitedScenario,
  revealScenario,
  type Scenario,
  scenario,
} from "../support/fake/scenario.ts";
import {
  addTransfer,
  modifyingWallet,
  newKey,
  partialWallet,
  replaceBlockhash,
  replacePrice,
  type WalletProbe,
} from "../support/fake/wallets.ts";
import {
  alreadyProcessed,
  bySigning,
  type Failure,
  type FakeWorld,
  type Fate,
  outOfCompute,
  programFailure,
} from "../support/fake/world.ts";

const failsAt = (failure: Failure): Fate => ({ kind: "preflight-failed", failure });
const landsWith = (err: Failure): Fate => ({ kind: "land", err });

describe("failed reads: pauses (7.2 Failed reads)", () => {
  it("pauses as long as the node asks for, and no longer than that", async () => {
    const s = await scenario();
    s.world.failReads(2, {
      methods: ["getClock"],
      error: () => new TransportReadError("rate-limited", "429", { retryAfterMs: 25_000 }),
    });
    await clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A });
    const times = s.world.calls.filter((c) => c.method === "getClock").map((c) => c.atMs);
    expect(times.length).toBeGreaterThanOrEqual(3);
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(25_000);
    expect((times[2] ?? 0) - (times[1] ?? 0)).toBeGreaterThanOrEqual(25_000);
  });

  it("does not repeat a refusal that a repeat cannot change", async () => {
    const s = await scenario();
    s.world.failReads("always", {
      methods: ["getClock"],
      error: () => new TransportReadError("refused", "the request is refused"),
    });
    const error = await rejection(
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(error).toBeInstanceOf(NetworkError);
    expect(s.world.callCount("getClock")).toBe(1);
    expect(s.world.sent).toHaveLength(0);
  });
});

describe("old answers within a call (7.2 Old answers)", () => {
  it.each([true, false])(
    "reveal: an answer older than the finalized read that opened reveals is not believed (node honours the minimum slot: %s)",
    async (honor) => {
      const s = await revealScenario();
      s.world.honorMinContextSlot = honor;
      const sub = await buildSubmission({
        bounty: s.bounty.address,
        solver: s.solver.address,
        commitment: s.commitment,
        bountyCreatedSlot: s.createdSlot,
      });
      // The Submission exists from now on; a node 80 seconds behind does not show it.
      s.world.setAccount(sub.address, null, "all");
      s.world.advance(1_000);
      s.world.setAccount(sub.address, sub.snapshot, "now");
      s.world.advance(30_000);
      // Finalized reads come from a current node, confirmed reads from a lagging one for a while.
      s.world.accountLagFn = ({ commitment }) =>
        commitment === "confirmed" && s.world.now < 60_000 ? 200 : 0;
      const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
      // The lagging answer shows no Submission: believing it would end the call as "closed".
      expect(result.sent).toBe(true);
      expect(result.notSent).toBeNull();
      expect(s.world.signatures).toHaveLength(1);
    },
  );

  it("no read asks for a slot that only a stronger or later answer can give: a confirmed slot does not hold up finalized reads", async () => {
    const s = await revealScenario();
    s.world.policy = bySigning([failsAt(programFailure(6017, 3))], { kind: "land" });
    await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    const rank = { processed: 0, confirmed: 1, finalized: 2 } as const;
    const seen = { processed: 0n, confirmed: 0n, finalized: 0n };
    for (const read of s.world.accountReads) {
      if (read.minContextSlot !== undefined) {
        let allowed = 0n;
        for (const c of ["processed", "confirmed", "finalized"] as const) {
          if (rank[c] >= rank[read.commitment] && seen[c] > allowed) allowed = seen[c];
        }
        expect(read.minContextSlot).toBeLessThanOrEqual(allowed);
      }
      if (read.contextSlot > seen[read.commitment]) seen[read.commitment] = read.contextSlot;
    }
  });
});

describe("which sends are simulated (7.2 Simulation)", () => {
  it("only the first send of a signed transaction asks for the simulation", async () => {
    const s = await scenario();
    s.world.policy = (tx) => (tx.sendIndex < 3 ? { kind: "drop" } : { kind: "land" });
    await clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A });
    const sends = s.world.sendsOf(s.world.signatures[0] as Signature);
    expect(sends.length).toBeGreaterThanOrEqual(3);
    expect(sends[0]?.simulate).toBe(true);
    for (const send of sends.slice(1)) expect(send.simulate).toBe(false);
  });

  it("a node that has not reached the slot asked for says nothing about the transaction: it is sent again", async () => {
    const s = await scenario();
    s.world.failReads(2, {
      methods: ["sendTransaction"],
      error: () =>
        Object.assign(new Error("Minimum context slot has not been reached"), { code: -32016 }),
    });
    const result = await clientFor(s).sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(s.world.signatures).toHaveLength(1);
    expect(s.world.sendsOf(s.world.signatures[0] as Signature).length).toBeGreaterThanOrEqual(3);
    expect(result.transaction?.signatures).toEqual(s.world.signatures);
  });

  it("a send answered with 'already processed' means it landed: no error, no new signature", async () => {
    const s = await scenario();
    const commitment = await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A);
    const sub = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.policy = (tx) =>
      tx.sendIndex === 1
        ? {
            kind: "land",
            alreadyProcessed: true,
            effect: (w: FakeWorld) => w.setAccount(sub.address, sub.snapshot, "now"),
          }
        : { kind: "land" };
    const client = clientFor(s);
    const result = await client.sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(alreadyProcessed.raw).toBe("AlreadyProcessed");
    expect(s.world.signatures).toHaveLength(1);
    expect(result.transaction?.signatures).toEqual(s.world.signatures);
    // The record is settled and the slot of the landed commit is kept; a repeat sends nothing.
    const [stored] = await s.store.inner.list();
    expect(stored?.pending).toEqual([]);
    expect(stored?.landedSlot).toBeDefined();
    const sentBefore = s.world.sent.length;
    s.world.advance(30_000);
    const again = await client.sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(again.alreadyCommitted).toBe(true);
    expect(s.world.sent).toHaveLength(sentBefore);
  });
});

describe("a claim that fails after the reveal (7.2 A claim that fails)", () => {
  const failures: [string, Failure][] = [
    ["a program error of the claim", programFailure(6017, 3)],
    ["another program error of the claim", programFailure(6010, 3)],
    [
      "a runtime error of the claim",
      {
        raw: { InstructionError: [3, "InsufficientFunds"] },
        instructionIndex: 3,
        customCode: null,
        summary: "Instruction 3 failed: insufficient funds.",
      },
    ],
  ];

  it.each(failures)(
    "in the simulation (%s): the reveal is signed again alone, at once; its outcome is the result",
    async (_name, failure) => {
      const s = await revealScenario();
      s.world.policy = bySigning([failsAt(failure)], { kind: "land" });
      const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
      expect(s.world.signatures).toHaveLength(2);
      const [first, second] = s.world.signatures.map((sig) => s.world.sendsOf(sig)[0]);
      expect(first?.parsed.programInstructions).toHaveLength(2);
      expect(second?.parsed.programInstructions).toHaveLength(1);
      expect((second?.atMs ?? 0) - (first?.atMs ?? 0)).toBeLessThan(2_000);
      expect(result.signature).toBe(s.world.signatures[1]);
      expect(result.claimed).toBe(false);
      expect(result.claimSkipped).toMatchObject({ reason: "claim-failed" });
    },
  );

  it.each(failures)(
    "after landing (%s): the reveal is signed again alone, at once; its outcome is the result",
    async (_name, failure) => {
      const s = await revealScenario();
      s.world.policy = bySigning([landsWith(failure)], { kind: "land" });
      const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
      expect(s.world.signatures).toHaveLength(2);
      const [first, second] = s.world.signatures.map((sig) => s.world.sendsOf(sig)[0]);
      expect(second?.parsed.programInstructions).toHaveLength(1);
      // Signed as soon as the landed error is known: well before a new blockhash would be needed.
      expect((second?.atMs ?? 0) - (first?.atMs ?? 0)).toBeLessThan(10_000);
      expect(result.signature).toBe(s.world.signatures[1]);
      expect(result.claimSkipped).toMatchObject({ reason: "claim-failed" });
    },
  );

  it("a landed AlreadyVerified of the combined version is not an error: nothing is revealed again", async () => {
    const s = await revealScenario();
    s.world.policy = bySigning([landsWith(programFailure(6021, 2))], { kind: "land" });
    const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(s.world.signatures).toHaveLength(1);
    expect(result.sent).toBe(false);
    expect(result.notSent).toBe("already-verified");
  });

  it("AlreadyVerified in the simulation is answered the same way", async () => {
    const s = await revealScenario();
    s.world.policy = bySigning([failsAt(programFailure(6021, 2))], { kind: "land" });
    const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(s.world.signatures).toHaveLength(1);
    expect(result.sent).toBe(false);
    expect(result.notSent).toBe("already-verified");
  });
});

describe("a limit that is too low (7.2 A limit that is too low)", () => {
  const actions = ["create", "claim", "close", "recoverRent"] as const;

  it.each(actions)(
    "%s: a simulation that ran out of compute gets one more signature with twice the limit",
    async (action) => {
      const s = await limitedScenario(action);
      s.world.policy = bySigning([failsAt(outOfCompute(2))], { kind: "land" });
      await s.run();
      expect(s.world.signatures).toHaveLength(2);
      const [first, second] = s.world.signatures.map((sig) => s.world.sendsOf(sig)[0]?.parsed);
      expect(second?.computeUnitLimit).toBe((first?.computeUnitLimit ?? 0) * 2);
    },
  );

  it.each(actions)(
    "%s: a landed out-of-compute error gets one more signature with twice the limit",
    async (action) => {
      const s = await limitedScenario(action);
      s.world.policy = bySigning([landsWith(outOfCompute(2))], { kind: "land" });
      await s.run();
      expect(s.world.signatures).toHaveLength(2);
      const [first, second] = s.world.signatures.map((sig) => s.world.sendsOf(sig)[0]?.parsed);
      expect(second?.computeUnitLimit).toBe((first?.computeUnitLimit ?? 0) * 2);
    },
  );

  it("a second out-of-compute ends the call: no third signature, and the signatures count as signatures of the call", async () => {
    const s = await limitedScenario("close");
    s.world.policy = () => landsWith(outOfCompute(2));
    const error = await rejection(s.run());
    expect(error).toBeInstanceOf(SudokuBountyError);
    expect(s.world.signatures).toHaveLength(2);
  });

  it("a commit and a reveal also get one larger limit", async () => {
    const s = await scenario();
    s.world.policy = bySigning([failsAt(outOfCompute(2))], { kind: "land" });
    await clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A });
    const [first, second] = s.world.signatures.map((sig) => s.world.sendsOf(sig)[0]?.parsed);
    expect(s.world.signatures).toHaveLength(2);
    expect(second?.computeUnitLimit).toBe((first?.computeUnitLimit ?? 0) * 2);

    const r = await revealScenario();
    r.world.policy = bySigning([landsWith(outOfCompute(2))], { kind: "land" });
    await clientFor(r).sudokuBounty.reveal({ bounty: r.bounty.address });
    const [a, b] = r.world.signatures.map((sig) => r.world.sendsOf(sig)[0]?.parsed);
    expect(r.world.signatures).toHaveLength(2);
    expect(b?.computeUnitLimit).toBe((a?.computeUnitLimit ?? 0) * 2);
  });
});

describe("pending commits of another solution (7.2 Pending commits)", () => {
  async function interruptedWithA(s: Scenario) {
    s.world.policy = () => ({ kind: "drop" });
    const controller = new AbortController();
    s.world.after(1_000, () => controller.abort());
    const error = await rejection(
      clientFor(s).sudokuBounty.commit(
        { bounty: s.bounty.address, solution: SOLUTION_A },
        { signal: controller.signal },
      ),
    );
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    return error as OutcomeUnknownError;
  }

  it("a commit of another solution waits until the earlier one can no longer land, then removes its record", async () => {
    const s = await scenario();
    const first = await interruptedWithA(s);
    const old = first.attempts[0];
    s.world.policy = () => ({ kind: "land" });
    const sentBefore = s.world.sent.length;
    const result = await clientFor(s).sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_B,
    });
    expect(result.transaction?.signatures).toHaveLength(1);
    const fresh = s.world.sent[sentBefore];
    expect(s.world.heightAtMs(fresh?.atMs ?? 0, "finalized")).toBeGreaterThan(
      old?.lastValidBlockHeight ?? 0n,
    );
    // The old record is gone from its entry; nothing is left pending.
    for (const stored of await s.store.inner.list()) {
      expect(stored.pending.map((p) => p.signature)).not.toContain(old?.signature);
    }
    for (const send of s.world.sendsOf(old?.signature as Signature)) {
      expect(send.atMs).toBeLessThan(fresh?.atMs ?? 0);
    }
  });

  it("an unknown outcome of an earlier commit stops a commit of another solution; nothing new is signed", async () => {
    const s = await scenario();
    await interruptedWithA(s);
    const sentBefore = s.world.sent.length;
    s.world.failReads("always", { methods: ["getSignatureStatuses"] });
    const probe: WalletProbe = { asked: 0, returned: [] };
    const error = await rejection(
      clientFor(s, { wallet: partialWallet(s.solver, { probe }) }).sudokuBounty.commit({
        bounty: s.bounty.address,
        solution: SOLUTION_B,
      }),
    );
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect(probe.asked).toBe(0);
    expect(s.world.sent).toHaveLength(sentBefore);
  });

  it("only the slot of a landed commit stays in the entry once it is settled", async () => {
    const s = await scenario();
    const commitment = await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A);
    const sub = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.policy = () => ({
      kind: "land",
      effect: (w: FakeWorld) => w.setAccount(sub.address, sub.snapshot, "now"),
    });
    await clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A });
    const [stored] = await s.store.inner.list();
    expect(stored?.pending).toEqual([]);
    const landed = s.world.landing(s.world.signatures[0] as Signature);
    expect(stored?.landedSlot).toBe((landed?.height ?? 0n) + s.world.slotOffset);
  });
});

describe("revealing again (7.2 Revealing again)", () => {
  it("a Verified Submission of an earlier bounty instance does not count as an earlier reveal", async () => {
    const s = await revealScenario();
    const stale = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: s.commitment,
      state: 2,
      bountyCreatedSlot: s.createdSlot - 1n,
    });
    s.world.advance(20_000);
    s.world.setAccountAt(stale.address, stale.snapshot, ["confirmed"]);
    const outcome = await clientFor(s)
      .sudokuBounty.reveal({ bounty: s.bounty.address })
      .then(
        (result) => result.notSent,
        () => "threw",
      );
    expect(outcome).not.toBe("already-verified");
  });
});

describe("what the wallet changed, with a separate fee payer (7.2, 6 row 31)", () => {
  async function withPayer(mutate?: NonNullable<Parameters<typeof modifyingWallet>[1]>["mutate"]) {
    const s = await scenario();
    const payer = await newKey();
    const payerProbe: WalletProbe = { asked: 0, returned: [] };
    const walletProbe: WalletProbe = { asked: 0, returned: [] };
    const wallet = modifyingWallet(s.solver, {
      probe: walletProbe,
      ...(mutate ? { mutate } : {}),
    });
    const client = clientFor(s, {
      wallet,
      feePayer: partialWallet(payer, { probe: payerProbe }),
    });
    return { s, payer, payerProbe, walletProbe, client };
  }

  it("a wallet that changes nothing works: the fee payer pays and signs, both sign", async () => {
    const { s, payer, payerProbe, client } = await withPayer();
    await client.sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A });
    expect(payerProbe.asked).toBe(1);
    const tx = s.world.sent[0]?.parsed;
    expect(tx?.feePayer).toBe(payer.address);
    expect(tx?.signers).toContain(s.solver.address);
  });

  it.each([
    ["adds an instruction", addTransfer(1_000_000n)],
    ["changes the fee", replacePrice(9_999_999n)],
  ])(
    "a wallet that %s: the fee payer is never asked and nothing is sent",
    async (_name, mutate) => {
      const { s, payerProbe, walletProbe, client } = await withPayer(mutate);
      const error = await rejection(
        client.sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
      );
      expect(error).toBeInstanceOf(WalletChangedTransactionError);
      expect((error as WalletChangedTransactionError).changedBy).toBe("wallet");
      expect(walletProbe.asked).toBe(1);
      expect(payerProbe.asked).toBe(0);
      expect(s.world.sent).toHaveLength(0);
    },
  );

  it("a wallet that replaces the blockhash: the fee payer is never asked and nothing is sent", async () => {
    const s = await scenario();
    const payer = await newKey();
    const payerProbe: WalletProbe = { asked: 0, returned: [] };
    const other = s.world.blockhashAtHeight(s.world.heightAt("processed") - 3n);
    const client = clientFor(s, {
      wallet: modifyingWallet(s.solver, { mutate: replaceBlockhash(other) }),
      feePayer: partialWallet(payer, { probe: payerProbe }),
    });
    const error = await rejection(
      client.sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(error).toBeInstanceOf(SudokuBountyError);
    expect(payerProbe.asked).toBe(0);
    expect(s.world.sent).toHaveLength(0);
  });

  it("without a separate fee payer, an added instruction is sent as returned", async () => {
    const s = await scenario();
    const client = clientFor(s, {
      wallet: modifyingWallet(s.solver, { mutate: addTransfer(1n) }),
    });
    await client.sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A });
    const tx = s.world.sent[0]?.parsed;
    expect(tx?.instructions.some((ix) => ix.program === "11111111111111111111111111111111")).toBe(
      true,
    );
  });
});
