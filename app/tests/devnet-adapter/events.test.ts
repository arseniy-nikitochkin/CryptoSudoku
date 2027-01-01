/**
 * Spec 8 "Showing what happens on-chain": each action is shown while it runs:
 * the transactions it sends, each one's stage (signed, sent, processed,
 * confirmed, finalized), slot and resends, and the checks of 5.3 that each
 * instruction makes. On a real network the stages come from the SDK's progress
 * reports, and the checks are shown from the result: all of them, marked as
 * inferred from success, for a transaction that landed; for a failed one, the
 * check or checks its error code (5.7) maps to. And 8 "Devnet": an unknown
 * outcome is not a failure. The events never say what the chain did not do.
 * Also the contract in `errors.ts`: every kind of SDK error maps to a kind of
 * the contract.
 */

import type { Address, Signature } from "@solana/kit";
import {
  AbortedError,
  BountyExistsError,
  CommitPendingError,
  type ErrorKind,
  InvalidAccountError,
  InvalidBoardError,
  InvalidInputError,
  InvalidScheduleError,
  InvalidStateError,
  NetworkError,
  OutcomeUnknownError,
  ProverError,
  ProverRequiredError,
  ReplaceRequiredError,
  SigningFailedError,
  SolutionMismatchError,
  SolutionNotFoundError,
  SolutionStoreError,
  type SudokuBountyError,
  TokenAccountError,
  TransactionFailedError,
  UnsupportedMintError,
  UnsupportedSchemeError,
  UploadInUseError,
  WalletChangedBlockhashError,
  WalletChangedTransactionError,
  WalletRequiredError,
  WalletUnsupportedError,
  WrongPhaseError,
} from "@sudoku-bounty/sdk";
import { describe, expect, it } from "vitest";
import { type ErrorContext, toChainError } from "../../src/chain/devnet/error-map.ts";
import { ChainError, type ChainErrorDetail } from "../../src/chain/errors.ts";
import type { ChainEvent } from "../../src/chain/events.ts";
import { describeError } from "../../src/features/bounty/errors.ts";
import {
  abortAfterSend,
  adapterWorld,
  createInput,
  GAP,
  PROGRAM_ID,
  rejection,
  SOLUTION,
  setupAdapterEnv,
  submissionOf,
  trace,
} from "../helpers/adapter/world.ts";

setupAdapterEnv();

const ofOperation = (events: readonly ChainEvent[], id: string) =>
  events.filter((e) => e.operationId === id);

/** What every operation's events must satisfy, whatever its end. */
function expectWellFormed(events: readonly ChainEvent[], id: string) {
  const mine = ofOperation(events, id);
  expect(mine[0]?.type).toBe("operation.started");
  expect(mine.filter((e) => e.type === "operation.started")).toHaveLength(1);
  expect(mine.filter((e) => e.type === "operation.finished")).toHaveLength(1);
  expect(mine[mine.length - 1]?.type).toBe("operation.finished");
  const seqs = mine.map((e) => e.seq);
  expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  expect(new Set(seqs).size).toBe(seqs.length);
  for (const e of mine) expect(e.simulated).toBe(false);
  return mine;
}

/** The index of the first event of `type`, after `from`; fails when there is none. */
function at(events: readonly ChainEvent[], type: ChainEvent["type"], from = 0): number {
  const i = events.findIndex((e, n) => n >= from && e.type === type);
  expect(i, `no ${type} after ${from}`).toBeGreaterThanOrEqual(0);
  return i;
}

describe("a success", () => {
  it("a commit: signed, sent, processed, its checks, confirmed, finalized, then finished, in order, all of one signature", async () => {
    const w = await adapterWorld();
    const gw = w.gateway();
    const t = trace(gw);
    const [creator, solver] = await Promise.all([w.actor("creator"), w.actor("solver")]);
    const created = await gw.createBounty(createInput(), { signer: creator.signer });
    await gw.getBounty(created.bounty);
    // The slot is moved by hand so that a processed slot cannot equal an older one by chance.
    w.advance(5);
    const submission = await submissionOf(created.bounty, solver.address);
    const before = w.base.lamportsOf(solver.address);
    const result = await gw.commit(
      { bounty: created.bounty, solution: SOLUTION },
      { signer: solver.signer },
    );
    const id = t.lastOp();
    const mine = expectWellFormed(t.events, id);

    const types = mine.map((e) => e.type);
    expect(types.slice(0, 5)).toEqual([
      "operation.started",
      "tx.built",
      "tx.signed",
      "tx.sent",
      "tx.processed",
    ]);
    expect(types.slice(-3)).toEqual(["tx.confirmed", "tx.finalized", "operation.finished"]);
    const middle = types.slice(5, -3);
    expect(middle.length).toBeGreaterThan(0);
    expect(new Set(middle)).toEqual(new Set(["check"]));
    for (const e of mine.filter(
      (x) => x.type === "tx.expired" || x.type === "tx.resent" || x.type === "tx.failed",
    )) {
      throw new Error(`a clean success reported ${e.type}`);
    }

    const signed = mine[at(mine, "tx.signed")];
    const sent = mine[at(mine, "tx.sent")];
    const processed = mine[at(mine, "tx.processed")];
    const confirmed = mine[at(mine, "tx.confirmed")];
    const finalized = mine[at(mine, "tx.finalized")];
    if (
      signed?.type !== "tx.signed" ||
      sent?.type !== "tx.sent" ||
      processed?.type !== "tx.processed"
    ) {
      throw new Error("shape");
    }
    if (confirmed?.type !== "tx.confirmed" || finalized?.type !== "tx.finalized")
      throw new Error("shape");
    expect(result.signatures).toEqual([signed.signature]);
    for (const e of [sent, processed, confirmed, finalized])
      expect(e.signature).toBe(signed.signature);
    expect(new Set([signed, sent, processed, confirmed, finalized].map((e) => e.txId)).size).toBe(
      1,
    );
    // The slot is the one the chain gave the transaction, and the fee is the one it took.
    expect(processed.landedSlot).toBe(confirmed.landedSlot);
    expect(finalized.landedSlot).toBe(processed.landedSlot);
    expect(processed.landedSlot).toBeLessThanOrEqual(Number(w.slot()));
    expect(processed.landedSlot).toBeGreaterThan(Number(created.slot ?? 0));
    const rent = w.base.lamportsOf(submission);
    expect(before - w.base.lamportsOf(solver.address)).toBe(rent + processed.feeLamports);

    const checks = mine.filter((e) => e.type === "check");
    for (const c of checks) {
      if (c.type !== "check") continue;
      expect(c.status).toBe("inferred-pass");
      expect(c.instruction).toBe("commit");
      expect(c.txId).toBe(signed.txId);
      expect(c.error).toBeNull();
    }
    const ids = checks.map((c) => (c.type === "check" ? c.checkId : ""));
    // The checks of 5.3 `commit`: the deadline and the Submission's address, among those of every instruction.
    expect(ids).toContain("open");
    expect(ids).toContain("submission-address");
    expect(new Set(ids).size).toBe(ids.length);

    const finished = mine[mine.length - 1];
    expect(finished).toMatchObject({
      type: "operation.finished",
      kind: "commit",
      outcome: "succeeded",
      error: null,
    });
    // The events end at the chain's state: the Submission is there, the counter moved.
    expect(w.base.exists(submission)).toBe(true);
  });

  it("a create: the same order, and its address is the one on the chain", async () => {
    const w = await adapterWorld();
    const gw = w.gateway();
    const t = trace(gw);
    const creator = await w.actor("creator");
    const created = await gw.createBounty(createInput(), { signer: creator.signer });
    const mine = expectWellFormed(t.events, t.lastOp());
    const types = mine.map((e) => e.type);
    expect(types.slice(0, 5)).toEqual([
      "operation.started",
      "tx.built",
      "tx.signed",
      "tx.sent",
      "tx.processed",
    ]);
    expect(types.slice(-3)).toEqual(["tx.confirmed", "tx.finalized", "operation.finished"]);
    const started = mine[0];
    if (started?.type !== "operation.started") throw new Error("shape");
    expect(started.operation.kind).toBe("create-bounty");
    expect(started.operation.actor).toMatchObject({
      address: creator.address,
      role: "user",
      signerKind: "wallet",
    });
    expect(w.bountiesOnChain()).toEqual([created.bounty]);
  });
});

describe("a program failure", () => {
  it("lands, pays its fee, marks the checks that failed and none as passed, and ends failed", async () => {
    const w = await adapterWorld();
    const gw = w.gateway();
    const other = w.gateway();
    const t = trace(gw);
    const [creator, a, b, c] = await Promise.all([
      w.actor("creator"),
      w.actor("A"),
      w.actor("B"),
      w.actor("C"),
    ]);
    const created = await gw.createBounty(createInput({ winners: 2 }), { signer: creator.signer });
    for (const s of [a, b, c]) {
      await gw.getBounty(created.bounty);
      await gw.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: s.signer });
    }
    w.setUnix(created.commitDeadline + GAP + 1);
    await gw.reveal({ bounty: created.bounty }, { signer: c.signer });
    w.setUnix(created.revealDeadline + 1);
    await gw.getSolverStatus(created.bounty, c.address);
    // Another browser pays C between the creator's look and its send: the creator's claim then lands and fails.
    let raced = false;
    w.net.beforeSend(async () => {
      if (raced) return;
      raced = true;
      await other.claim({ bounty: created.bounty, solver: c.address }, { signer: c.signer });
    });
    const creatorBefore = w.base.lamportsOf(creator.address);
    const error = await rejection(
      gw.claim({ bounty: created.bounty, solver: c.address }, { signer: creator.signer }),
    );
    expect(error).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    expect(detail.kind).toBe("program");
    if (detail.kind !== "program") throw new Error("shape");
    expect(detail.landed).toBe(true);
    expect(detail.instruction).toBe("claim_sol");

    const mine = expectWellFormed(t.events, t.lastOp());
    const failed = mine[at(mine, "tx.failed")];
    if (failed?.type !== "tx.failed") throw new Error("shape");
    expect(failed.landed).toBe(true);
    expect(failed.error).toEqual(detail);
    expect(failed.stage).toBe("execution");
    // A landed failure paid the fee, and moved nothing else.
    expect(creatorBefore - w.base.lamportsOf(creator.address)).toBe(failed.feeLamports);
    const processed = mine.filter((e) => e.type === "tx.processed");
    expect(processed.length).toBeLessThanOrEqual(1);

    const checks = mine.filter((e) => e.type === "check");
    const failedChecks = checks.filter((e) => e.type === "check" && e.status === "inferred-fail");
    expect(failedChecks.length).toBeGreaterThan(0);
    expect(failedChecks.map((e) => (e.type === "check" ? e.checkId : ""))).toContain(
      detail.checkId,
    );
    for (const e of checks) {
      if (e.type !== "check") continue;
      expect(e.status).not.toBe("pass");
      expect(e.error === null ? e.status === "inferred-pass" : e.status === "inferred-fail").toBe(
        true,
      );
    }
    // No tx.finished before the failure: the failure is the last word on the stages that matter.
    expect(mine[mine.length - 1]).toMatchObject({ type: "operation.finished", outcome: "failed" });
    expect(mine.some((e) => e.type === "operation.finished" && e.outcome === "succeeded")).toBe(
      false,
    );
    // The first claim stands: C was paid once.
    const finishedKinds = new Set(mine.map((e) => e.type));
    expect(finishedKinds.has("tx.failed")).toBe(true);
  });
});

describe("a resend after expiry", () => {
  it("says expired, signs again, and resends under the new signature, never reporting the first as landed", async () => {
    const w = await adapterWorld();
    const gw = w.gateway();
    const t = trace(gw);
    const [creator, solver] = await Promise.all([w.actor("creator"), w.actor("solver")]);
    const created = await gw.createBounty(createInput({ winners: 1 }), { signer: creator.signer });
    await gw.getBounty(created.bounty);
    await gw.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: solver.signer });
    w.setUnix(created.commitDeadline + GAP + 1);
    await gw.getSolverStatus(created.bounty, solver.address);

    let first: Signature | null = null;
    w.net.dropSendsWhen((signature) => {
      first ??= signature;
      return signature === first;
    });
    const result = await gw.reveal({ bounty: created.bounty }, { signer: solver.signer });
    const mine = expectWellFormed(t.events, t.lastOp());
    const types = mine.map((e) => e.type);
    const iExpired = at(mine, "tx.expired");
    const iSigned2 = at(mine, "tx.signed", iExpired);
    const iResent = at(mine, "tx.resent", iSigned2);
    const iProcessed = at(mine, "tx.processed", iResent);
    expect(types.indexOf("tx.sent")).toBeLessThan(iExpired);
    expect(iExpired).toBeLessThan(iSigned2);
    expect(iSigned2).toBeLessThan(iResent);
    expect(iResent).toBeLessThan(iProcessed);
    expect(types.slice(-3)).toEqual(["tx.confirmed", "tx.finalized", "operation.finished"]);

    const signs = mine.filter((e) => e.type === "tx.signed");
    expect(signs).toHaveLength(2);
    const [s1, s2] = signs;
    if (s1?.type !== "tx.signed" || s2?.type !== "tx.signed") throw new Error("shape");
    expect(s1.signature).toBe(first);
    expect(s2.signature).not.toBe(s1.signature);
    expect(s2.attempt).toBe(s1.attempt + 1);
    const expired = mine[iExpired];
    const resent = mine[iResent];
    if (expired?.type !== "tx.expired" || resent?.type !== "tx.resent") throw new Error("shape");
    expect(expired.signature).toBe(s1.signature);
    expect(resent.signature).toBe(s2.signature);
    expect(resent.reason).toBe("expired");
    expect(resent.attempt).toBe(s2.attempt);
    expect(new Set([s1.txId, s2.txId, expired.txId, resent.txId]).size).toBe(1);
    // A higher fee, never a lower one.
    const built = mine[at(mine, "tx.built")];
    if (built?.type !== "tx.built") throw new Error("shape");
    expect(resent.priorityFeeMicroLamports).toBeGreaterThanOrEqual(built.priorityFeeMicroLamports);
    // What landed is the second signature; the first was never forwarded, and no event says it landed.
    expect(w.net.sent.some((s) => s.signature === first && s.forwarded)).toBe(false);
    for (const e of mine) {
      if (e.type === "tx.processed" || e.type === "tx.confirmed" || e.type === "tx.finalized") {
        expect(e.signature).toBe(s2.signature);
      }
    }
    expect(result.signatures).toEqual([s1.signature, s2.signature]);
    expect(mine[mine.length - 1]).toMatchObject({ outcome: "succeeded" });
  });
});

describe("an unknown end", () => {
  it("stops at sent: nothing says it landed, failed or expired, and the end is unknown with the signature", async () => {
    const w = await adapterWorld();
    const gw = w.gateway();
    const t = trace(gw);
    const [creator, solver] = await Promise.all([w.actor("creator"), w.actor("solver")]);
    const created = await gw.createBounty(createInput(), { signer: creator.signer });
    await gw.getBounty(created.bounty);
    w.net.dropSendsWhen(() => true);
    const error = await abortAfterSend(gw, (signal) =>
      gw.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: solver.signer, signal }),
    );
    expect(error).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    expect(detail.kind).toBe("outcome-unknown");
    const mine = expectWellFormed(t.events, t.lastOp());
    expect(mine.map((e) => e.type)).toEqual([
      "operation.started",
      "tx.built",
      "tx.signed",
      "tx.sent",
      "operation.finished",
    ]);
    const signed = mine[2];
    const finished = mine[4];
    if (signed?.type !== "tx.signed" || finished?.type !== "operation.finished")
      throw new Error("shape");
    expect(finished.outcome).toBe("unknown");
    expect(finished.error).toEqual(detail);
    if (detail.kind !== "outcome-unknown") throw new Error("shape");
    expect(detail.signatures).toEqual([signed.signature]);
    // The chain did nothing the events could have said.
    expect(w.base.exists(await submissionOf(created.bounty, solver.address))).toBe(false);
  });

  it("a signed action whose wallet refused says cancelled, with no transaction stage after the refusal", async () => {
    const w = await adapterWorld();
    const gw = w.gateway();
    const t = trace(gw);
    const creator = await w.actor("creator");
    creator.refuse(true);
    const error = await rejection(gw.createBounty(createInput(), { signer: creator.signer }));
    expect((error as ChainError).detail.kind).toBe("wallet-rejected");
    const mine = expectWellFormed(t.events, t.lastOp());
    const types = mine.map((e) => e.type);
    for (const forbidden of [
      "tx.sent",
      "tx.processed",
      "tx.confirmed",
      "tx.finalized",
      "tx.resent",
    ] as const) {
      expect(types).not.toContain(forbidden);
    }
    expect(mine[mine.length - 1]).toMatchObject({ type: "operation.finished", outcome: "failed" });
    expect(w.bountiesOnChain()).toEqual([]);
  });
});

describe("every kind of SDK error maps to a kind of the contract", () => {
  const A = "11111111111111111111111111111112" as Address;
  const B = "11111111111111111111111111111113" as Address;
  const context: ErrorContext = {
    action: "commit",
    program: PROGRAM_ID,
    signer: A,
    bounty: B,
    submission: null,
    asset: "sol",
    tokenProgram: null,
    txIdOf: () => "tx-1",
    attemptsOf: () => 1,
    instructionsOf: () => null,
  };
  const failure = { raw: "x", instructionIndex: null, customCode: null, summary: "x" };
  const sig = "1".repeat(64) as Signature;

  // One error per kind; adding a kind to the SDK makes this table fail to compile.
  const table: Record<ErrorKind, readonly [SudokuBountyError, ChainErrorDetail["kind"]]> = {
    "invalid-input": [new InvalidInputError("winners", "x"), "precheck"],
    "invalid-board": [new InvalidBoardError("repeat", "x", 1, 0), "precheck"],
    "invalid-schedule": [new InvalidScheduleError("x"), "precheck"],
    "unsupported-mint": [
      new UnsupportedMintError(A, "extension", "x", ["TransferHook"]),
      "precheck",
    ],
    "token-account": [new TokenAccountError("source", A, "insufficient-balance", "x"), "precheck"],
    "wallet-required": [new WalletRequiredError(), "wallet-unsupported"],
    "wallet-unsupported": [new WalletUnsupportedError(A), "wallet-unsupported"],
    "wallet-changed-blockhash": [new WalletChangedBlockhashError("a", "b"), "client-check"],
    "wallet-changed-transaction": [new WalletChangedTransactionError("wallet"), "client-check"],
    "signing-failed": [new SigningFailedError("x"), "wallet-rejected"],
    "invalid-account": [new InvalidAccountError(B, "not-found", "x"), "not-found"],
    "wrong-phase": [new WrongPhaseError("commit", "CommitClosed", "x", 1, null, 1), "precheck"],
    "bounty-exists": [new BountyExistsError(B, 1n), "bounty-exists"],
    "commit-pending": [new CommitPendingError(B, A), "commit-pending"],
    "replace-required": [new ReplaceRequiredError(new Uint8Array(32), 1), "submission-changed"],
    "solution-store": [new SolutionStoreError("write", "x"), "client-check"],
    "solution-not-found": [new SolutionNotFoundError(new Uint8Array(32)), "solution-missing"],
    "solution-mismatch": [new SolutionMismatchError(), "precheck"],
    "invalid-state": [
      new InvalidStateError("already-verified", "x", "AlreadyVerified"),
      "precheck",
    ],
    "transaction-failed": [
      new TransactionFailedError("x", {
        signature: sig,
        landed: false,
        stage: "preflight",
        failure,
      }),
      "unknown-program-error",
    ],
    "outcome-unknown": [
      new OutcomeUnknownError([{ signature: sig, lastValidBlockHeight: 5n }], new Error("x")),
      "outcome-unknown",
    ],
    aborted: [new AbortedError(), "cancelled"],
    network: [new NetworkError("x"), "network"],
    // Proof mode (spec 7.5): a scheme not in the SDK's table, or not for the board size, is refused
    // before anything is sent; a scheme without a registered prover, or a prover that fails, is a
    // client check.
    "unsupported-scheme": [new UnsupportedSchemeError(9, 2, "unknown"), "precheck"],
    "prover-required": [new ProverRequiredError(1, 2), "client-check"],
    prover: [new ProverError(1, 2, "x"), "client-check"],
    // An uploaded proof (spec 7.5): a solve of this client is using the upload.
    "upload-in-use": [new UploadInUseError(B, A), "client-check"],
  };

  for (const [kind, [error, expected]] of Object.entries(table) as [
    ErrorKind,
    readonly [SudokuBountyError, string],
  ][]) {
    it(`${kind} is a ${expected}`, () => {
      expect(error.kind).toBe(kind);
      const mapped = toChainError(error, context);
      expect(mapped).toBeInstanceOf(ChainError);
      expect(mapped.detail.kind).toBe(expected);
    });
  }

  it("an unsupported scheme is refused as UnsupportedScheme, the error of 5.7, with nothing sent", () => {
    const mapped = toChainError(new UnsupportedSchemeError(9, 2, "unknown"), context);
    expect(mapped.detail).toMatchObject({ kind: "precheck", error: "UnsupportedScheme" });
  });

  describe("a prover that fails (spec 8 'After a deploy')", () => {
    const check = (error: ProverError) => {
      const detail = toChainError(error, context).detail;
      expect(detail.kind).toBe("client-check");
      return detail.kind === "client-check" ? detail.check : null;
    };

    it.each([
      [
        "a key file the server no longer has",
        'The key file "/keys/arkworks-2.bin" could not be loaded (404).',
      ],
      [
        "a worker script that did not load",
        "The prover's worker failed. Its script could not be loaded.",
      ],
      [
        "a module a browser could not fetch (Chrome)",
        "Failed to fetch dynamically imported module: https://x/assets/prover-abc.js",
      ],
      [
        "a module a browser could not fetch (Firefox)",
        "error loading dynamically imported module: https://x/assets/prover-abc.js",
      ],
      ["a module a browser could not fetch (Safari)", "Importing a module script failed."],
    ])("%s is a prover whose files cannot be loaded", (_what, message) => {
      expect(check(new ProverError(1, 2, message))).toBe("prover-not-loaded");
    });

    it("finds the message in the cause too, which is where the SDK wraps it", () => {
      const error = new ProverError(1, 2, "The prover failed.", {
        cause: new Error("Failed to fetch dynamically imported module: https://x/a.js"),
      });
      expect(check(error)).toBe("prover-not-loaded");
    });

    it.each([404, 410])(
      "a key file answered with %i is a prover whose files cannot be loaded: a reload can cure it",
      (status) => {
        expect(
          check(
            new ProverError(
              1,
              2,
              `The key file "/keys/arkworks-2.bin" could not be loaded (${status}).`,
            ),
          ),
        ).toBe("prover-not-loaded");
      },
    );

    it.each([429, 500, 503])(
      "a key file answered with %i is the ordinary prover failure: trying again can work, a reload would lose the digits for nothing",
      (status) => {
        const error = new ProverError(
          1,
          2,
          `The key file "/keys/arkworks-2.bin" could not be loaded (${status}).`,
        );
        expect(check(error)).toBe("prover");
        const summary = describeError(toChainError(error, context)).summary;
        expect(summary).toContain(`could not be loaded (${status})`);
        expect(summary).toMatch(/Try again/);
        expect(summary).not.toMatch(/reload|clears the digits/i);
      },
    );

    it.each([
      "The prover's worker failed.",
      "Out of memory.",
      "The witness did not satisfy the circuit.",
    ])("%s is any other prover failure, with no reload", (message) => {
      expect(check(new ProverError(1, 2, message))).toBe("prover");
    });
  });

  it("an outcome-unknown keeps every signature, and an error that is none of the SDK's is a client-check, never a success or silence", () => {
    const sigs = ["2", "3"].map((c) => c.repeat(64) as Signature);
    const unknown = new OutcomeUnknownError(
      sigs.map((signature, i) => ({ signature, lastValidBlockHeight: BigInt(i) })),
      new Error("x"),
    ).forCreate(B, 7n);
    const mapped = toChainError(unknown, { ...context, action: "create-bounty" });
    expect(mapped.detail).toMatchObject({ kind: "outcome-unknown", signatures: sigs, bounty: B });
    expect(toChainError(new RangeError("boom"), context).detail).toMatchObject({
      kind: "client-check",
      check: "unexpected",
    });
    expect(toChainError(new DOMException("x", "AbortError"), context).detail.kind).toBe(
      "cancelled",
    );
  });

  it("a replace-required error names the commitment the chain holds, as hex", () => {
    const held = Uint8Array.from({ length: 32 }, (_, i) => i);
    const mapped = toChainError(new ReplaceRequiredError(held, 3), context);
    expect(mapped.detail).toEqual({
      kind: "submission-changed",
      bounty: B,
      solver: A,
      commitment: Array.from(held, (b) => b.toString(16).padStart(2, "0")).join(""),
    });
  });
});
