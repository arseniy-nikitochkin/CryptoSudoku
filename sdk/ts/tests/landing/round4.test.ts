/**
 * Round 4 (spec 7.2, unchanged): reads repeated by an exported `landTransaction` given a plain
 * transport (N1), one read budget per call (L2), request timers that keep Node alive (L3), no
 * report after the outcome (L4), a create repeated while the first is in flight (L5), the landed
 * slot of a commit found on the chain (L6), a Submission read bound to the landing slot (L7), a
 * status node that keeps answering below the needed slot (L8), and `AbortSignal.any` missing (L9).
 */

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Instruction } from "@solana/kit";
import { describe, expect, it, vi } from "vitest";
import {
  AbortedError,
  BountyExistsError,
  type LandingEnvironment,
  landTransaction,
  OutcomeUnknownError,
  TransactionFailedError,
  TransportReadError,
} from "../../src/index.ts";
import { withRetries } from "../../src/retry.ts";
import {
  buildSubmission,
  commitmentOf,
  PROGRAM,
  rejection,
  SOLUTION_A,
} from "../support/fake/fixtures.ts";
import { clientFor, limitedScenario, revealScenario, scenario } from "../support/fake/scenario.ts";
import { newKey } from "../support/fake/wallets.ts";
import { type Failure, type Fate, programFailure } from "../support/fake/world.ts";

const NO_HANG = { timeout: 10_000 };
const failsAt = (failure: Failure): Fate => ({ kind: "preflight-failed", failure });
const landsWith = (err: Failure): Fate => ({ kind: "land", err });

// ------------------------------------------------------------------------------------------ N1

describe("N1: the exported landTransaction repeats failed reads by itself (LandingEnvironment.readTimeoutMs)", () => {
  async function land(
    s: Awaited<ReturnType<typeof scenario>>,
    transport: LandingEnvironment["transport"],
    readTimeoutMs?: number,
  ) {
    const payer = await newKey();
    const instruction: Instruction = {
      programAddress: PROGRAM,
      accounts: [],
      data: Uint8Array.of(9),
    };
    const environment: LandingEnvironment = {
      transport,
      scheduler: s.world,
      pollMs: 1_000,
      ...(readTimeoutMs === undefined ? {} : { readTimeoutMs }),
    };
    return landTransaction(environment, {
      label: "commit",
      txId: "tx-1",
      feePayer: payer.signer,
      signers: [payer.signer],
      feeAccounts: [s.bounty.address],
      feeCap: 1_000_000n,
      maxSignings: 3,
      prepare: async () => ({ instructions: [instruction], computeUnits: 10_000 }),
    });
  }

  it(
    "a plain transport that answers one status read with a 429 and Retry-After: the call goes on and lands",
    NO_HANG,
    async () => {
      const s = await scenario();
      s.world.failReads(1, {
        methods: ["getSignatureStatuses"],
        error: () => new TransportReadError("rate-limited", "429", { retryAfterMs: 2_000 }),
      });
      const landed = await land(s, s.world);
      expect(landed.signatures).toHaveLength(1);
      expect(s.world.landedSignatures()).toEqual(s.world.signatures);
      expect(s.world.callCount("getSignatureStatuses")).toBeGreaterThanOrEqual(2);
    },
  );

  // Spec 7.2 "Failed reads": pauses of 500 ms doubling, at most 10 s, each lengthened by a random
  // share of up to one half; the repeating goes on up to the limit (30 s here), so it stops once
  // the next pause no longer fits. It may thus end up to one largest pause (10 s) before the limit
  // (lower bound 20 s), never after it. The share is fixed at both ends so the test is not luck.
  //   share 0:      pauses taken 0.5, 1, 2, 4, 8, 10 s -> 25.5 s spent; the next 10 s would pass 30 s.
  //   share ~1 (x1.5): pauses taken 0.75, 1.5, 3, 6, 10 s -> 21.25 s spent; the next 10 s would pass 30 s.
  const LIMIT_S = 30;
  const MAX_PAUSE_S = 10;
  it.each([
    { name: "no random share", share: 0, expectedS: 25.5 },
    { name: "a random share just below 1", share: 0.999999, expectedS: 21.25 },
  ])(
    "a plain transport whose reads fail for good: the call ends as unknown after readTimeoutMs ($name)",
    NO_HANG,
    async ({ share, expectedS }) => {
      const s = await scenario();
      s.world.failReads("always", { methods: ["getSignatureStatuses"] });
      // Constant only around the call under test: vitest needs a working Math.random elsewhere.
      const spy = vi.spyOn(Math, "random").mockReturnValue(share);
      let outcome: unknown;
      try {
        outcome = await rejection(land(s, s.world, LIMIT_S * 1000));
      } finally {
        spy.mockRestore();
      }
      expect(outcome).toBeInstanceOf(OutcomeUnknownError);
      const endedS = s.world.now / 1000;
      // Goes on until no further pause fits: at least limit minus the largest pause ...
      expect(endedS).toBeGreaterThanOrEqual(LIMIT_S - MAX_PAUSE_S);
      // ... and, with the share fixed, at least the sum of the pauses taken, derived above (the call's own time is small).
      expect(endedS).toBeGreaterThanOrEqual(expectedS);
      // Never past the limit by more than the call's own time.
      expect(endedS).toBeLessThanOrEqual(LIMIT_S + 1);
    },
  );

  it(
    "a wrapped transport keeps its own policy and budget, not the environment's",
    NO_HANG,
    async () => {
      const s = await scenario();
      s.world.failReads("always", { methods: ["getSignatureStatuses"] });
      const wrapped = withRetries(s.world, { scheduler: s.world, timeoutMs: 5_000 });
      const error = await rejection(land(s, wrapped, 120_000));
      expect(error).toBeInstanceOf(OutcomeUnknownError);
      expect(s.world.now / 1000).toBeLessThanOrEqual(30);
    },
  );
});

// ------------------------------------------------------------------------------------------ L2

describe("L2: the instruction-level functions have one read budget per call (7.2 Failed reads)", () => {
  it(
    "each call gets its own two minutes, however many calls the client made before",
    NO_HANG,
    async () => {
      const s = await limitedScenario("claim");
      for (let i = 1; i <= 4; i++) {
        const start = s.world.now;
        // Reads fail for 100 seconds of each call: within one budget, but not within a shared one.
        const fault = s.world.failReads("always", { when: (w) => w.now < start + 100_000 });
        await s.client.sudokuBounty.instructions.claim({ bounty: s.bounty.address });
        fault.remaining = 0;
      }
      expect(s.world.now / 1000).toBeGreaterThanOrEqual(400);
    },
  );
});

// ------------------------------------------------------------------------------------------ L3

describe("L3: a request's timer keeps Node alive until the request ends (7.2 Failed reads)", () => {
  it("a child process does not exit in the middle of a call, and exits soon after it ends", {
    timeout: 15_000,
  }, async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const script = join(here, "child", "exit-child.ts");
    const started = Date.now();
    const child = spawn(process.execPath, [script], {
      cwd: join(here, "..", ".."),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let endedAt: number | null = null;
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (endedAt === null && stdout.includes("ended")) endedAt = Date.now();
    });
    const exit = await new Promise<{ code: number | null; at: number }>((resolve) => {
      const kill = setTimeout(() => child.kill("SIGKILL"), 8_000);
      child.on("exit", (code) => {
        clearTimeout(kill);
        resolve({ code, at: Date.now() - started });
      });
    });
    // It ran the whole call (the marker after it was printed), and it exited by itself.
    expect(stdout).toContain("started");
    expect(stdout).toContain("ended");
    expect(exit.code).toBe(0);
    // Soon after the end: no 30-second timer is left behind. (Starting the child takes about 4
    // seconds on this machine, so the time is measured from the child's last line, not from its start.)
    expect(endedAt).not.toBeNull();
    expect(Date.now() - (endedAt ?? 0)).toBeLessThan(1_500);
    expect(exit.at - (endedAt ?? 0) + started).toBeLessThan(1_500);
  });
});

// ------------------------------------------------------------------------------------------ L4

describe("L4: nothing is reported after the outcome except finalization (7.2 Progress)", () => {
  function recordInto(events: string[]) {
    return (r: { type: string }) => void events.push(r.type);
  }
  async function afterTheCall(s: Awaited<ReturnType<typeof scenario>>) {
    const events: string[] = [];
    const client = clientFor(s);
    await client.sudokuBounty.commit(
      { bounty: s.bounty.address, solution: SOLUTION_A },
      { onProgress: recordInto(events) as never },
    );
    const returned = events.length;
    s.world.advance(120_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    return { events, late: events.slice(returned) };
  }

  it("resends that answer slowly do not report after the outcome", NO_HANG, async () => {
    const s = await scenario();
    s.world.policy = (tx) =>
      tx.sendIndex === 1
        ? { kind: "land", afterMs: 6_000 }
        : { kind: "land", answerAfterMs: 40_000 };
    const { late } = await afterTheCall(s);
    // The precondition: a resend did go out, and its answer is still to come when the call ends.
    expect(s.world.sendsOf(s.world.signatures[0] as never).length).toBeGreaterThanOrEqual(2);
    expect(late.filter((type) => type !== "finalized")).toEqual([]);
  });

  it(
    "a first send that answers after the call ended does not report 'sent' late",
    NO_HANG,
    async () => {
      const s = await scenario();
      s.world.policy = (tx) =>
        tx.sendIndex === 1
          ? { kind: "land", afterMs: 800, answerAfterMs: 90_000 }
          : { kind: "land" };
      const { late } = await afterTheCall(s);
      expect(late.filter((type) => type !== "finalized")).toEqual([]);
    },
  );
});

// ------------------------------------------------------------------------------------------ L5

describe("L5: a create repeated with the same id while the first is in flight (7.2 How a call ends)", () => {
  it.each([
    ["a failed simulation", (f: Failure): Fate => failsAt(f)],
    ["a landed failure", (f: Failure): Fate => landsWith(f)],
  ])(
    "after %s at the create instruction, the address is read again, and an existing Bounty gives BountyExistsError",
    NO_HANG,
    async (_name, fate) => {
      const s = await limitedScenario("create");
      // The second call signs while the first may still land: the Bounty's address makes that safe (7.2).
      s.world.allowViolations = true;
      s.world.policy = () => ({ kind: "drop" });
      const controller = new AbortController();
      s.world.after(1_000, () => controller.abort());
      const unknown = (await rejection(
        s.run({ signal: controller.signal }),
      )) as OutcomeUnknownError & {
        bounty: import("@solana/kit").Address;
      };
      expect(unknown).toBeInstanceOf(OutcomeUnknownError);
      const template = await s.world.getAccount(s.bounty.address, { commitment: "processed" });
      const signedBefore = s.world.signatures.length;
      // The first version lands while the second call has already read that no Bounty exists.
      s.world.policy = (_tx, w) => {
        w.setAccount(unknown.bounty, {
          ...(template.value as NonNullable<typeof template.value>),
          address: unknown.bounty,
        });
        return fate(programFailure(6003, 2));
      };
      const error = await rejection(s.run());
      expect(error).toBeInstanceOf(BountyExistsError);
      expect((error as BountyExistsError).bounty).toBe(unknown.bounty);
      expect(s.world.signatures.length).toBe(signedBefore + 1);
    },
  );

  it("a failure at the create instruction with no Bounty there stands", NO_HANG, async () => {
    const s = await limitedScenario("create");
    s.world.policy = () => failsAt(programFailure(6003, 2));
    const error = await rejection(s.run());
    expect(error).toBeInstanceOf(TransactionFailedError);
  });
});

// ------------------------------------------------------------------------------------------ L6

describe("L6: a commit found on the chain records the slot of the Submission read (7.2 Old answers)", () => {
  it("alreadyCommitted: the entry has a landed slot, the slot of that read", async () => {
    const s = await scenario();
    const commitment = await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A);
    const sub = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.setAccount(sub.address, sub.snapshot);
    const result = await clientFor(s).sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(result.alreadyCommitted).toBe(true);
    const [stored] = await s.store.inner.list();
    expect(stored?.landedSlot).toBeDefined();
    const read = s.world.accountReads.find(
      (r) => r.commitment === "confirmed" && r.addresses.includes(sub.address),
    );
    expect(stored?.landedSlot).toBe(read?.contextSlot);
  });
});

// ------------------------------------------------------------------------------------------ L7

describe("L7: the Submission read after a landed failure of the reveal instruction is at or after that landing (7.2 Revealing again, Old answers)", () => {
  it.each([true, false])(
    "a lagging node's older answer is not believed (node honours the minimum slot: %s)",
    NO_HANG,
    async (honor) => {
      const s = await revealScenario();
      s.world.honorMinContextSlot = honor;
      const verified = await buildSubmission({
        bounty: s.bounty.address,
        solver: s.solver.address,
        commitment: s.commitment,
        state: 2,
        bountyCreatedSlot: s.createdSlot,
      });
      const owner: Failure = {
        raw: { InstructionError: [2, "IllegalOwner"] },
        instructionIndex: 2,
        customCode: null,
        summary: "Instruction 2 failed: IllegalOwner",
      };
      s.world.policy = () => ({
        kind: "land",
        err: owner,
        // Another version of the reveal landed first: the Submission is Verified from this block on.
        effect: (w) => w.setAccount(verified.address, verified.snapshot, "now"),
      });
      // After the landing, confirmed reads come from a node five blocks behind: older than the landing,
      // but not older than what the call had seen before it, so only a read bound to the landing's
      // slot sees through it.
      s.world.accountLagFn = ({ commitment }) =>
        commitment === "confirmed" && s.world.landedSignatures().length > 0 ? 5 : 0;
      const result = await clientFor(s).sudokuBounty.reveal({
        bounty: s.bounty.address,
        claim: false,
      });
      expect(result.sent).toBe(false);
      expect(result.notSent).toBe("already-verified");
    },
  );
});

// ------------------------------------------------------------------------------------------ L8

describe("L8: a status node that keeps answering below the needed slot (7.2 Failed reads, Resending)", () => {
  it(
    "a close: such answers count as failed reads, and the call ends as unknown after about two minutes",
    NO_HANG,
    async () => {
      const s = await limitedScenario("close");
      s.world.policy = () => ({ kind: "drop" });
      // A node stuck at an old height: every answer is below the slot of the finalized block.
      s.world.statusPinnedHeight = s.world.heightAt("processed") - 400n;
      const error = await rejection(s.run());
      expect(error).toBeInstanceOf(OutcomeUnknownError);
      expect(s.world.signatures).toHaveLength(1);
      // The expiry is reached after about 75 seconds; the proof then gets two minutes.
      expect(s.world.now / 1000).toBeLessThanOrEqual(75 + 120 + 40);
    },
  );

  it("a commit: until its deadline, then unknown", NO_HANG, async () => {
    const s = await scenario({ commitIn: 600 });
    s.world.policy = () => ({ kind: "drop" });
    s.world.statusPinnedHeight = s.world.heightAt("processed") - 400n;
    const error = await rejection(
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect(s.world.signatures).toHaveLength(1);
    expect(s.world.now / 1000).toBeGreaterThan(300);
    expect(s.world.now / 1000).toBeLessThanOrEqual(700);
  });
});

// ------------------------------------------------------------------------------------------ L9

describe("L9: AbortSignal.any is missing (Safari before 17.4)", () => {
  async function without<T>(run: () => Promise<T>): Promise<T> {
    const original = AbortSignal.any;
    Object.defineProperty(AbortSignal, "any", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      return await run();
    } finally {
      Object.defineProperty(AbortSignal, "any", {
        value: original,
        configurable: true,
        writable: true,
      });
    }
  }

  it("a call with a signal still lands", NO_HANG, async () => {
    const s = await scenario();
    const controller = new AbortController();
    await without(() =>
      clientFor(s).sudokuBounty.commit(
        { bounty: s.bounty.address, solution: SOLUTION_A },
        { signal: controller.signal },
      ),
    );
    expect(s.world.landedSignatures()).toEqual(s.world.signatures);
  });

  it("an abort still ends a call that waits for a hanging request", NO_HANG, async () => {
    const s = await limitedScenario("close");
    s.world.holdTimeouts = true;
    s.world.hangRequests("always");
    const reached = s.world.hangReached();
    const controller = new AbortController();
    const outcome = without(() =>
      s.run({ signal: controller.signal }).then(
        () => null,
        (e: unknown) => e,
      ),
    );
    await reached;
    controller.abort();
    expect(await outcome).toBeInstanceOf(AbortedError);
  });
});
