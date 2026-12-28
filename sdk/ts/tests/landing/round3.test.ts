/**
 * Spec 7.2 as revised for round 3 (change log 2026-12-28, last row): the expiry
 * is looked for by the slots of the answers, not by planned pauses; one budget
 * of time per call; a request without an answer ends after 30 seconds and an
 * abort ends the wait; the slots seen hold for the whole call;
 * `ProgramFailedToComplete` is also running out of compute; an unknown outcome
 * of a create carries the address and the id; a reveal whose Submission is gone
 * or that fails at its own instruction; a fee payer is separate only when given.
 */

import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Address } from "@solana/kit";
import {
  SOLANA_ERROR__INSTRUCTION_ERROR__COMPUTATIONAL_BUDGET_EXCEEDED,
  SOLANA_ERROR__INSTRUCTION_ERROR__PROGRAM_FAILED_TO_COMPLETE,
  SolanaError,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import type { AccountSnapshot } from "../../src/index.ts";
import {
  AbortedError,
  createMemorySolutionStore,
  InvalidStateError,
  NetworkError,
  OutcomeUnknownError,
  SudokuBountyError,
  TransactionFailedError,
  TransportReadError,
  WalletChangedTransactionError,
} from "../../src/index.ts";
import { createFileSolutionStore } from "../../src/node.ts";
import {
  buildSubmission,
  commitmentOf,
  entry,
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
import { addTransfer, modifyingWallet, newKey } from "../support/fake/wallets.ts";
import {
  bySigning,
  type Failure,
  type FakeWorld,
  type Fate,
  outOfCompute,
  programFailedToComplete,
  programFailure,
} from "../support/fake/world.ts";

const failsAt = (failure: Failure): Fate => ({ kind: "preflight-failed", failure });
const landsWith = (err: Failure): Fate => ({ kind: "land", err });

/** How a promise ended. No real timer: a call that never ends fails by the test's own timeout. */
async function settle<T>(promise: Promise<T>) {
  return promise.then(
    (value) => ({ state: "resolved" as const, value }),
    (error: unknown) => ({ state: "rejected" as const, error }),
  );
}

const NO_HANG = { timeout: 5_000 };

// ------------------------------------------------------------------------------------------ H1

describe("H1: the next signature follows the proof of expiry by the requests that held it up, not by planned pauses (7.2 Resending)", () => {
  /**
   * Blocks between the earliest moment the first version is provably expired
   * (the finalized height past its last valid height) and the first send of the
   * second version.
   */
  async function blocksLate(s: Scenario, run: () => Promise<unknown>): Promise<number> {
    s.world.policy = (tx) => (tx.signingIndex === 0 ? { kind: "drop" } : { kind: "land" });
    await run();
    const [first, second] = s.world.signatures;
    expect(s.world.signatures).toHaveLength(2);
    const a = s.world.sendsOf(first as never)[0];
    const b = s.world.sendsOf(second as never)[0];
    const provable = (a?.lastValidBlockHeight ?? 0n) + BigInt(s.world.finalizedLag) + 1n;
    return Number(s.world.heightAtMs(b?.atMs ?? 0, "processed") - provable);
  }

  const rateLimited = (retryAfterMs: number, failing: (n: number) => boolean) => (s: Scenario) => {
    let n = 0;
    s.world.failReads("always", {
      methods: ["getSignatureStatuses"],
      when: () => failing(n++),
      error: () => new TransportReadError("rate-limited", "429", { retryAfterMs }),
    });
  };

  // `held` is the time, in blocks, that the requests holding the call up take; the allowance
  // on top of it is 15 blocks (6 seconds) for the poll that follows.
  const cases: [string, (s: Scenario) => void, number][] = [
    ["no trouble", () => {}, 0],
    [
      "a 429 with Retry-After 60 s on every second status read",
      rateLimited(60_000, (n) => n % 2 === 0),
      150,
    ],
    ["three 429s of 10 s before each answer", rateLimited(10_000, (n) => n % 4 !== 3), 75],
    [
      "status answers that take 20 s",
      (s) => {
        s.world.latencyMs.getSignatureStatuses = 20_000;
      },
      50,
    ],
    [
      "status answers that take 60 s",
      (s) => {
        s.world.latencyMs.getSignatureStatuses = 60_000;
      },
      150,
    ],
    [
      "timers that run 100 times late",
      (s) => {
        s.world.sleepSkew = (ms) => ms * 100;
      },
      250,
    ],
  ];

  it.each(cases)("commit, with %s", async (_name, setup, held) => {
    const s = await scenario();
    setup(s);
    const late = await blocksLate(s, () =>
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(late).toBeGreaterThanOrEqual(0);
    expect(late).toBeLessThanOrEqual(held + 15);
  });

  it.each(cases)("reveal, with %s", async (_name, setup, held) => {
    const s = await revealScenario();
    setup(s);
    const late = await blocksLate(s, () =>
      clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }),
    );
    expect(late).toBeGreaterThanOrEqual(0);
    expect(late).toBeLessThanOrEqual(held + 15);
  });
});

// ------------------------------------------------------------------------------------------ M1

describe("M1: running out of compute, by either name and in either form (7.2 A limit that is too low)", () => {
  const solanaError = (code: number, index: number): Failure => ({
    raw: new SolanaError(code as never, { index } as never),
    instructionIndex: index,
    customCode: null,
    summary: "ran out of compute",
  });
  const forms: [string, Failure][] = [
    ["ComputationalBudgetExceeded as JSON", outOfCompute(2)],
    ["ProgramFailedToComplete as JSON", programFailedToComplete(2)],
    [
      "ComputationalBudgetExceeded as a SolanaError",
      solanaError(SOLANA_ERROR__INSTRUCTION_ERROR__COMPUTATIONAL_BUDGET_EXCEEDED, 2),
    ],
    [
      "ProgramFailedToComplete as a SolanaError",
      solanaError(SOLANA_ERROR__INSTRUCTION_ERROR__PROGRAM_FAILED_TO_COMPLETE, 2),
    ],
  ];

  it.each(forms)(
    "a simulation that reports %s: one more signature, twice the limit",
    async (_n, failure) => {
      const s = await limitedScenario("close");
      s.world.policy = bySigning([failsAt(failure)], { kind: "land" });
      await s.run();
      expect(s.world.signatures).toHaveLength(2);
      const [a, b] = s.world.signatures.map((sig) => s.world.sendsOf(sig)[0]?.parsed);
      expect(b?.computeUnitLimit).toBe((a?.computeUnitLimit ?? 0) * 2);
    },
  );

  it.each(forms)("a landed error %s: one more signature, twice the limit", async (_n, failure) => {
    const s = await limitedScenario("close");
    s.world.policy = bySigning([landsWith(failure)], { kind: "land" });
    await s.run();
    expect(s.world.signatures).toHaveLength(2);
    const [a, b] = s.world.signatures.map((sig) => s.world.sendsOf(sig)[0]?.parsed);
    expect(b?.computeUnitLimit).toBe((a?.computeUnitLimit ?? 0) * 2);
  });

  it.each([
    ["ProgramFailedToComplete", programFailedToComplete(3)],
    ["ComputationalBudgetExceeded", outOfCompute(3)],
  ])(
    "a reveal with a claim that runs out of compute after the reveal instruction (%s): the reveal is signed again alone, at once, and the claim is still due",
    async (_name, failure) => {
      const s = await revealScenario();
      s.world.policy = bySigning([failsAt(failure)], { kind: "land" });
      const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
      expect(s.world.signatures).toHaveLength(2);
      const [first, second] = s.world.signatures.map((sig) => s.world.sendsOf(sig)[0]);
      expect(first?.parsed.programInstructions).toHaveLength(2);
      expect(second?.parsed.programInstructions).toHaveLength(1);
      expect((second?.atMs ?? 0) - (first?.atMs ?? 0)).toBeLessThan(2_000);
      expect(result.claimSkipped).toMatchObject({ reason: "claim-failed" });
    },
  );

  it("a reveal with a claim whose reveal instruction itself ran out: both are signed again together with twice the limit", async () => {
    const s = await revealScenario();
    s.world.policy = bySigning([failsAt(programFailedToComplete(2))], { kind: "land" });
    const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(s.world.signatures).toHaveLength(2);
    const [first, second] = s.world.signatures.map((sig) => s.world.sendsOf(sig)[0]?.parsed);
    expect(second?.programInstructions).toHaveLength(2);
    expect(second?.computeUnitLimit).toBe((first?.computeUnitLimit ?? 0) * 2);
    expect(result.claimed).toBe(true);
  });

  it("a reveal with a claim whose larger limit lands: it is the combined transaction", async () => {
    const s = await revealScenario();
    s.world.policy = bySigning([landsWith(programFailedToComplete(2))], { kind: "land" });
    const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(s.world.signatures).toHaveLength(2);
    const second = s.world.sendsOf(s.world.signatures[1] as never)[0]?.parsed;
    expect(second?.programInstructions).toHaveLength(2);
    expect(result.claimed).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------ M2

describe("M2: one set of slot marks for the whole call (7.2 Old answers)", () => {
  const rank = { processed: 0, confirmed: 1, finalized: 2 } as const;

  /** Every read asks for at least the highest slot the call has seen at its commitment or a stronger one. */
  function expectMarksKept(world: FakeWorld, fromRead = 0) {
    const seen = { processed: 0n, confirmed: 0n, finalized: 0n };
    world.accountReads.forEach((read, index) => {
      if (index >= fromRead) {
        let required = 0n;
        for (const c of ["processed", "confirmed", "finalized"] as const) {
          if (rank[c] >= rank[read.commitment] && seen[c] > required) required = seen[c];
        }
        expect(read.minContextSlot, `read ${index} at ${read.commitment}`).toBeDefined();
        expect(read.minContextSlot ?? 0n).toBeGreaterThanOrEqual(required);
      }
      if (read.contextSlot > seen[read.commitment]) seen[read.commitment] = read.contextSlot;
    });
  }

  it("a reveal that waited: every read after the finalized clock that opened reveals is at or after its slot", async () => {
    const s = await revealScenario({ commitIn: 120 });
    s.world.clockLag.finalized = 30;
    s.world.setUnix(s.opensAt - 40);
    await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    const opening = s.world.accountReads.findIndex(
      (r) => r.commitment === "finalized" && r.addresses.length > 0,
    );
    expect(opening).toBeGreaterThanOrEqual(0);
    const last = s.world.accountReads.map((r) => r.commitment).lastIndexOf("finalized");
    expectMarksKept(s.world, 1);
    expect(last).toBeGreaterThan(1);
  });

  it("a claim that follows an earlier reveal starts from the slots the call has seen", async () => {
    const s = await revealScenario();
    const done = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: s.commitment,
      state: 2,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.setAccount(done.address, done.snapshot);
    await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    // After the Submission was read as Verified, nothing is read below the slots already seen.
    const index = s.world.accountReads.findIndex((r) => r.commitment === "confirmed");
    expect(index).toBeGreaterThanOrEqual(0);
    expectMarksKept(s.world, 1);
    expect(index).toBeGreaterThanOrEqual(0);
  });
});

// ------------------------------------------------------------------------------------------ M3

describe("M3: a second reveal after the first reveal and claim landed (7.2 Revealing again)", () => {
  async function paidAndGone(landedSlot: bigint | null, createdSlot?: bigint) {
    const s = await revealScenario({ storeSolution: false });
    const sub = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: s.commitment,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.setAccount(sub.address, null);
    if (landedSlot !== null || createdSlot !== undefined) {
      await s.store.inner.put({
        ...entry({
          bounty: s.bounty.address,
          solver: s.solver.address,
          createdSlot: createdSlot ?? s.createdSlot,
          commitment: s.commitment,
          solution: SOLUTION_A,
        }),
        ...(landedSlot === null ? {} : { landedSlot }),
      });
    }
    return s;
  }

  it("with an entry that records a landed commit on this instance: nothing is sent, and the result says the Submission was paid or closed", async () => {
    const s = await paidAndGone(10_400n);
    const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(result.sent).toBe(false);
    expect(result.notSent).toBe("submission-closed");
    expect(s.world.sent).toHaveLength(0);
  });

  it("with no stored entry: the call fails, nothing is sent", async () => {
    const s = await paidAndGone(null);
    const error = await rejection(clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(InvalidStateError);
    expect((error as InvalidStateError).reason).toBe("no-submission");
    expect(s.world.sent).toHaveLength(0);
  });

  it("with an entry that records no landed commit: the call fails, nothing is sent", async () => {
    const s = await paidAndGone(null, 777n);
    const error = await rejection(clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(InvalidStateError);
    expect(s.world.sent).toHaveLength(0);
  });

  it("with an entry whose landed commit is of another instance of the bounty: the call fails", async () => {
    const s = await paidAndGone(10_400n, s_createdBefore());
    const error = await rejection(clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(InvalidStateError);
    expect(s.world.sent).toHaveLength(0);
  });
});

describe("M3, more: what counts as a record, and which answer (7.2 Revealing again)", () => {
  it("the error without a record names both possibilities", async () => {
    const s = await revealScenario({ storeSolution: false });
    const sub = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: s.commitment,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.setAccount(sub.address, null);
    const error = await rejection(clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(SudokuBountyError);
    const text = (error as Error).message;
    expect(text).toMatch(/no commit|not committed|never committed/i);
    expect(text).toMatch(/paid|closed/i);
  });

  it("a commit that landed with an error is no record: the Submission being gone then fails", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "land", err: programFailure(6003, 2) });
    await rejection(
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    for (const stored of await s.store.inner.list()) expect(stored.landedSlot).toBeUndefined();
    s.world.policy = () => ({ kind: "land" });
    s.world.advance(4_000_000);
    s.world.pinClock("finalized", s.opensAt + 100);
    s.world.pinClock("confirmed", s.opensAt + 100);
    s.world.pinClock("processed", s.opensAt + 100);
    const sentBefore = s.world.sent.length;
    const error = await rejection(clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(SudokuBountyError);
    expect(error).not.toBeInstanceOf(OutcomeUnknownError);
    expect(s.world.sent).toHaveLength(sentBefore);
  });

  it.each([true, false])(
    "a finalized answer from before the commit landed is not taken for 'gone': the reveal is sent (node honours the minimum slot: %s)",
    async (honor) => {
      const s = await revealScenario();
      s.world.honorMinContextSlot = honor;
      const sub = await buildSubmission({
        bounty: s.bounty.address,
        solver: s.solver.address,
        commitment: s.commitment,
        bountyCreatedSlot: s.createdSlot,
      });
      s.world.setAccount(sub.address, null, "all");
      s.world.advance(1_000);
      s.world.setAccount(sub.address, sub.snapshot, "now");
      s.world.advance(30_000);
      const [stored] = await s.store.inner.list();
      await s.store.inner.delete(stored as never);
      await s.store.inner.put({
        ...(stored as NonNullable<typeof stored>),
        landedSlot: s.world.slotAt("processed") - 60n,
      });
      s.world.accountLagFn = ({ commitment }) =>
        commitment === "finalized" && s.world.now < 80_000 ? 200 : 0;
      const result = await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
      expect(result.sent).toBe(true);
    },
  );
});

function s_createdBefore(): bigint {
  return 776n;
}

// ------------------------------------------------------------------------------------------ M5

describe("M5: an unknown outcome of a create carries the address and the id (7.2 How a call ends)", () => {
  it("the error holds both, and the address is the Bounty the transaction creates", async () => {
    const s = await limitedScenario("create");
    s.world.policy = () => ({ kind: "drop" });
    const controller = new AbortController();
    s.world.after(1_000, () => controller.abort());
    const error = await rejection(s.run({ signal: controller.signal }));
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    const unknown = error as OutcomeUnknownError & { bounty?: string; id?: bigint };
    expect(unknown.id).toBe(99n);
    expect(typeof unknown.bounty).toBe("string");
    const accounts = s.world.sent[0]?.parsed.programInstructions[0]?.accounts ?? [];
    expect(accounts).toContain(unknown.bounty);
  });
});

describe("M5, again with the same id (7.2 How a call ends)", () => {
  it("while that Bounty exists, a second call sends nothing and fails with a typed error that carries the address", async () => {
    const s = await limitedScenario("create");
    s.world.policy = () => ({ kind: "drop" });
    const controller = new AbortController();
    s.world.after(1_000, () => controller.abort());
    const unknown = (await rejection(
      s.run({ signal: controller.signal }),
    )) as OutcomeUnknownError & {
      bounty: Address;
    };
    expect(unknown).toBeInstanceOf(OutcomeUnknownError);
    // The first version landed after all: the Bounty exists.
    const template = await s.world.getAccount(s.bounty.address, { commitment: "processed" });
    s.world.setAccount(unknown.bounty, {
      ...(template.value as AccountSnapshot),
      address: unknown.bounty,
    });
    const signedBefore = s.world.signatures.length;
    s.world.policy = () => ({ kind: "land" });
    const error = await rejection(s.run());
    expect(error).toBeInstanceOf(SudokuBountyError);
    expect(error).not.toBeInstanceOf(OutcomeUnknownError);
    expect(error).not.toBeInstanceOf(NetworkError);
    expect(
      JSON.stringify(error, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) +
        String((error as Error).message),
    ).toContain(unknown.bounty);
    expect(s.world.signatures).toHaveLength(signedBefore);
  });
});

// ------------------------------------------------------------------------------------------ L1

describe("L1: after a failure at the reveal instruction the Submission is read again (7.2 Revealing again)", () => {
  async function sub(s: Awaited<ReturnType<typeof revealScenario>>, state: 1 | 2) {
    return buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: s.commitment,
      state,
      bountyCreatedSlot: s.createdSlot,
    });
  }
  const invalidOwner: Failure = {
    raw: { InstructionError: [2, "IllegalOwner"] },
    instructionIndex: 2,
    customCode: null,
    summary: "Instruction 2 failed: IllegalOwner",
  };

  it.each([
    ["a landed failure", (f: Failure): Fate => landsWith(f)],
    ["a failed simulation", (f: Failure): Fate => failsAt(f)],
  ])("%s with the Submission now Verified: answered as for an earlier reveal", async (_n, fate) => {
    const s = await revealScenario();
    const verified = await sub(s, 2);
    s.world.policy = (_tx, w) => {
      w.setAccount(verified.address, verified.snapshot, "all");
      return fate(invalidOwner);
    };
    const result = await clientFor(s).sudokuBounty.reveal({
      bounty: s.bounty.address,
      claim: false,
    });
    expect(result.sent).toBe(false);
    expect(result.notSent).toBe("already-verified");
    expect(s.world.signatures).toHaveLength(1);
  });

  it("a landed failure with the Submission now gone: answered as paid or closed", async () => {
    const s = await revealScenario();
    const committed = await sub(s, 1);
    s.world.policy = (_tx, w) => {
      w.setAccount(committed.address, null, "all");
      return landsWith(invalidOwner);
    };
    const result = await clientFor(s).sudokuBounty.reveal({
      bounty: s.bounty.address,
      claim: false,
    });
    expect(result.sent).toBe(false);
    expect(result.notSent).toBe("submission-closed");
  });

  it("a Verified Submission of an earlier bounty instance does not count: the failure stands", async () => {
    const s = await revealScenario();
    const stale = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: s.commitment,
      state: 2,
      bountyCreatedSlot: s.createdSlot - 1n,
    });
    s.world.policy = (_tx, w) => {
      w.setAccount(stale.address, stale.snapshot, "all");
      return landsWith(invalidOwner);
    };
    const outcome = await clientFor(s)
      .sudokuBounty.reveal({ bounty: s.bounty.address, claim: false })
      .then(
        (r) => r.notSent,
        () => "failed",
      );
    expect(outcome).not.toBe("already-verified");
  });

  it("a failure with the Submission still Committed is a failure", async () => {
    const s = await revealScenario();
    s.world.policy = () => landsWith(invalidOwner);
    const error = await rejection(
      clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address, claim: false }),
    );
    expect(error).toBeInstanceOf(TransactionFailedError);
  });
});

// ------------------------------------------------------------------------------------------ L2

describe("L2: a fee payer is separate only when the caller gave one (7.2 What the wallet changed)", () => {
  it("a claim for another solver without a feePayer is signed by the wallet as payer, and a change it makes is sent as returned", async () => {
    const s = await limitedScenario("claim");
    const other = await newKey();
    const client = clientFor(s, {
      wallet: modifyingWallet(other, { mutate: addTransfer(1n) }),
    });
    await client.sudokuBounty.claim({ bounty: s.bounty.address, solver: s.solver.address });
    const tx = s.world.sent[0]?.parsed;
    expect(tx?.feePayer).toBe(other.address);
    expect(tx?.signers).toEqual([other.address]);
    expect(tx?.instructions.some((ix) => ix.program === "11111111111111111111111111111111")).toBe(
      true,
    );
  });
});

// ------------------------------------------------------------------------------------------ L3

describe("L3: a request without an answer (7.2 Failed reads)", () => {
  it("an abort ends a call that waits for a hanging read, at once", NO_HANG, async () => {
    const s = await limitedScenario("close");
    s.world.holdTimeouts = true;
    s.world.hangRequests("always");
    const reached = s.world.hangReached();
    const controller = new AbortController();
    const call = settle(s.run({ signal: controller.signal }));
    await reached;
    controller.abort();
    const outcome = await call;
    expect(outcome.state).toBe("rejected");
    if (outcome.state === "rejected") expect(outcome.error).toBeInstanceOf(AbortedError);
    expect(s.world.sent).toHaveLength(0);
  });

  it(
    "an abort ends a commit that waits for a hanging send, at once, as unknown, with the signature",
    NO_HANG,
    async () => {
      const s = await scenario();
      s.world.holdTimeouts = true;
      s.world.hangRequests("always", ["sendTransaction"]);
      const reached = s.world.hangReached();
      const controller = new AbortController();
      const call = settle(
        clientFor(s).sudokuBounty.commit(
          { bounty: s.bounty.address, solution: SOLUTION_A },
          { signal: controller.signal },
        ),
      );
      await reached;
      controller.abort();
      const outcome = await call;
      expect(outcome.state).toBe("rejected");
      if (outcome.state === "rejected") {
        expect(outcome.error).toBeInstanceOf(OutcomeUnknownError);
        const attempts = (outcome.error as OutcomeUnknownError).attempts;
        expect(attempts.map((a) => a.signature)).toEqual(s.world.signatures);
      }
    },
  );

  it(
    "a read without an answer for 30 seconds counts as failed and is repeated",
    NO_HANG,
    async () => {
      const s = await scenario();
      s.world.hangRequests(1, ["getClock"]);
      const outcome = await settle(
        clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
      );
      expect(outcome.state).toBe("resolved");
      expect(s.world.now).toBeGreaterThanOrEqual(30_000);
      expect(s.world.now).toBeLessThan(45_000);
      expect(s.world.callCount("getClock")).toBeGreaterThanOrEqual(2);
    },
  );

  it("resends and status polls go on while one send hangs", NO_HANG, async () => {
    const s = await scenario();
    s.world.hangRequests(1, ["sendTransaction"]);
    s.world.policy = (tx) => (tx.sendIndex === 1 ? { kind: "drop" } : { kind: "land" });
    const outcome = await settle(
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(outcome.state).toBe("resolved");
    expect(s.world.signatures).toHaveLength(1);
    expect(s.world.sendsOf(s.world.signatures[0] as never).length).toBeGreaterThanOrEqual(2);
    expect(s.world.statusQueries.length).toBeGreaterThan(0);
    // The resend and the landing did not wait for the 30 seconds of the hung send. (The end of the
    // call is not measured: the SDK goes on watching for finalization after it returns.)
    const sends = s.world.sendsOf(s.world.signatures[0] as never);
    expect(sends[1]?.atMs ?? Number.POSITIVE_INFINITY).toBeLessThan(30_000);
    expect(
      s.world.landing(s.world.signatures[0] as never)?.atMs ?? Number.POSITIVE_INFINITY,
    ).toBeLessThan(30_000);
  });

  it(
    "a send without an answer counts as sent: the call goes on to the status and lands",
    NO_HANG,
    async () => {
      const s = await scenario();
      s.world.hangRequests(1, ["sendTransaction"]);
      const outcome = await settle(
        clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
      );
      expect(outcome.state).toBe("resolved");
      expect(s.world.signatures).toHaveLength(1);
      expect(s.world.landedSignatures()).toEqual(s.world.signatures);
    },
  );
});

// ------------------------------------------------------------------------------------------ L4

describe("L4: the file store survives a truncated file (7.2 Solution storage)", () => {
  async function directory() {
    return mkdtemp(join(tmpdir(), "sudoku-store-"));
  }
  const identity = async (s: Scenario) => {
    const commitment = await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A);
    return {
      value: entry({
        bounty: s.bounty.address,
        solver: s.solver.address,
        createdSlot: s.createdSlot,
        commitment,
        solution: SOLUTION_A,
      }),
    };
  };

  it("a truncated file does not block a new entry of the same identity, and its bytes are not silently deleted", async () => {
    const s = await scenario();
    const dir = await directory();
    const store = createFileSolutionStore(dir);
    const { value } = await identity(s);
    await store.put(value);
    const [name] = await readdir(dir);
    const truncated = (await readFile(join(dir, name as string), "utf8")).slice(0, 40);
    await writeFile(join(dir, name as string), truncated);
    const outcome = await store.put(value).then(
      (r) => r,
      (e: unknown) => e,
    );
    expect(outcome).not.toBeInstanceOf(Error);
    const stored = await store.get(value);
    expect(stored?.solution).toEqual(SOLUTION_A);
    const kept = await Promise.all((await readdir(dir)).map((f) => readFile(join(dir, f), "utf8")));
    expect(kept.some((text) => text === truncated)).toBe(true);
  });

  it("a partial temporary file left by a crash is neither read as an entry nor in the way", async () => {
    const s = await scenario();
    const dir = await directory();
    await mkdir(dir, { recursive: true });
    const store = createFileSolutionStore(dir);
    const { value } = await identity(s);
    await store.put(value);
    const [name] = await readdir(dir);
    await writeFile(join(dir, `${name}.tmp`), '{"partial":');
    await store.addPending(value, { signature: "sig" as never, lastValidBlockHeight: 5n });
    expect((await store.list()).length).toBe(1);
    expect((await store.get(value))?.pending).toHaveLength(1);
  });

  it("leaves one file per entry after writes", async () => {
    const s = await scenario();
    const dir = await directory();
    const store = createFileSolutionStore(dir);
    const { value } = await identity(s);
    await store.put(value);
    await store.addPending(value, { signature: "sig" as never, lastValidBlockHeight: 5n });
    await store.clearPending(value, ["sig" as never]);
    expect(await readdir(dir)).toHaveLength(1);
  });
});

// ------------------------------------------------------------------------------------------ L5

describe("L5: the time for failed reads is one budget per call (7.2 Failed reads)", () => {
  it("two reads that each recover within two minutes, one after the other, do not get two minutes each", async () => {
    const s = await limitedScenario("close");
    s.world.failReads("always", { methods: ["getClock"], when: (w) => w.now < 100_000 });
    s.world.failReads("always", {
      methods: ["getAccount", "getAccounts", "getFinalizedBlock", "getLatestBlockhash"],
      when: (w) => w.now >= 100_000 && w.now < 200_000,
    });
    const error = await rejection(s.run());
    expect(error).toBeInstanceOf(NetworkError);
    expect(s.world.now / 1000).toBeLessThanOrEqual(135);
    expect(s.world.sent).toHaveLength(0);
  });
});

describe("L5, more: time without failed reads is not counted (7.2 Failed reads)", () => {
  it("a create that needs three signatures and meets no failed read is not cut off after two minutes", async () => {
    const s = await limitedScenario("create");
    s.world.policy = bySigning([{ kind: "drop" }, { kind: "drop" }], { kind: "land" });
    await s.run();
    expect(s.world.signatures).toHaveLength(3);
    expect(s.world.now / 1000).toBeGreaterThan(120);
  });
});

describe("H1, more: the finalized block is not read on every status answer once the trigger has fired (7.2 Resending)", () => {
  it("a dropped commit: far fewer finalized reads than status queries", async () => {
    const s = await scenario();
    s.world.policy = (tx) => (tx.signingIndex === 0 ? { kind: "drop" } : { kind: "land" });
    await clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A });
    const finalizedReads = s.world.callCount("getFinalizedBlock");
    expect(s.world.statusQueries.length).toBeGreaterThan(30);
    expect(finalizedReads).toBeLessThanOrEqual(Math.ceil(s.world.statusQueries.length / 3));
  });
});

void createMemorySolutionStore;
void SudokuBountyError;
void WalletChangedTransactionError;
