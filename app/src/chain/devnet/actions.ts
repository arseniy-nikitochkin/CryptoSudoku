/**
 * The devnet gateway's actions over the SDK (spec 8 "Devnet").
 *
 * Every action: the genesis gate; the Kit signer of the account it was
 * started with, bound to that account's SDK client right before each SDK call;
 * its locks; the SDK's progress as events; its error as a `ChainError`. An
 * action whose outcome is unknown finishes with outcome "unknown", never
 * "cancelled" and never "failed".
 *
 * Locks, across the tabs of this browser (`locks.ts`):
 * - a create per creator: another create is refused with "create-pending";
 * - a commit per account and bounty: another is refused with "commit-pending";
 * - every action of one account on one bounty, a commit included, in the
 *   order the actions were called ("Order"); a proof among them.
 *
 * A proof (spec 8 "Proof mode"): the SDK's `solve` with the provers of the
 * session, after a read that the bounty is in proof mode, since `solve`
 * commits in commit-reveal. The solution is passed to the SDK for the call
 * only and kept nowhere.
 */

import type { Address, Signature, TransactionSigner } from "@solana/kit";
import {
  Board,
  BountyExistsError,
  InvalidAccountError,
  InvalidStateError,
  type ProgressReport,
  type BountyStatus as SdkStatus,
  type SudokuBountyApi,
  WrongPhaseError,
} from "@sudoku-bounty/sdk";
import { markMemoryHeld } from "../../lib/memoryHeld.ts";
import { findBountyAddress, findSubmissionAddress } from "../addresses.ts";
import { ChainError } from "../errors.ts";
import type { ChainEventInput, EventParams, OperationKind } from "../events.ts";
import type {
  ActionOptions,
  ActionResult,
  ClaimResult,
  CloseBountyResult,
  CloseSubmissionResult,
  CommitOptions,
  CommitResult,
  CreateBountyInput,
  CreateBountyOptions,
  CreateBountyResult,
  CreateRecorded,
  ProveAndSubmitResult,
  RevealResult,
} from "../gateway.ts";
import { withLockIfFree, withQueuedLock } from "../locks.ts";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../program.ts";
import { provingSignal } from "../proving-signal.ts";
import { schemeById } from "../schemes.ts";
import { askToPersist, probeStorage } from "../solution-store.ts";
import type { Signer } from "../types.ts";
import { afterSend } from "./after-send.ts";
import { type ErrorContext, failureDetail, toChainError } from "./error-map.ts";
import { ProgressMapper } from "./progress.ts";
import type { DevnetReads } from "./reads.ts";
import type { DevnetSession } from "./session.ts";
import { KitSigners } from "./signer.ts";
import type { Tokens } from "./tokens.ts";

/** What the actions need from the gateway. */
export interface ActionDeps {
  readonly session: DevnetSession;
  readonly reads: DevnetReads;
  readonly tokens: Tokens;
  /** Aborts when the gateway is disposed. */
  readonly signal: AbortSignal;
  gate(): Promise<void>;
  emit(event: ChainEventInput): void;
  /** The latest slot the gateway read. */
  latestSlot(): number;
  /** The compute units a landed transaction used, read from the node; null when not known. */
  readComputeUnits(signature: Signature, signal: AbortSignal): Promise<number | null>;
}

/** What an action's body is given. */
interface Body {
  readonly operationId: string;
  /** The account's SDK client with the action's signer bound: call it in the same step as the SDK call. */
  sdk(): SudokuBountyApi;
  readonly onProgress: (report: ProgressReport) => void;
  readonly signal: AbortSignal;
  /** Names the bounty a create is making, for an outcome that becomes unknown. */
  target(bounty: Address): void;
  /** Compute units a transaction of this action used, from its progress reports; null when none gave them. */
  computeUnitsOf(signature: string | null): number | null;
  /** Transactions of this action that landed without an error. */
  landedCount(): number;
}

/** What an action is, for its events and its errors. */
interface Described {
  readonly kind: OperationKind;
  readonly bounty: Address | null;
  /** The mint of a create, for naming a token program's error. */
  readonly mint?: Address;
  /** The proof scheme of a proof, when the bounty was read. */
  readonly scheme?: number | null;
}

interface Run<R> extends Described {
  readonly options: ActionOptions;
  readonly params: EventParams;
  readonly locks: (signer: Address, run: () => Promise<R>, signal: AbortSignal) => Promise<R>;
  body(body: Body): Promise<R>;
  /** Results for `operation.finished`. */
  summary(result: R): EventParams;
}

/** Why a bounty takes no more transactions, when the SDK's check before it signs again says so. */
function bountyOver(error: unknown): "full" | "gone" | null {
  if (error instanceof InvalidStateError && error.reason === "bounty-full") return "full";
  if (error instanceof InvalidAccountError && error.reason === "not-found") return "gone";
  return null;
}

/** Whether the action's proof is uploaded before it is submitted (spec 7.5). */
function uploads(run: Described): boolean {
  return schemeById(run.scheme ?? 0)?.delivery === "chunked";
}

function randomId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function randomU64(): bigint {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return new DataView(bytes.buffer).getBigUint64(0, true);
}

function anySignal(signals: readonly (AbortSignal | undefined)[]): AbortSignal {
  const present = signals.filter((s): s is AbortSignal => s !== undefined);
  if (typeof AbortSignal.any === "function") return AbortSignal.any(present);
  const controller = new AbortController();
  for (const s of present) {
    if (s.aborted) controller.abort(s.reason);
    else s.addEventListener("abort", () => controller.abort(s.reason), { once: true });
  }
  return controller.signal;
}

const lockName = (what: string, ...parts: string[]) =>
  `sudoku-bounty/devnet/${what}/${parts.join("/")}`;

/** The actions of one devnet gateway. */
export class DevnetActions {
  private opSeq = 0;
  private readonly acting = new Map<Address, number>();
  private readonly deps: ActionDeps;
  private readonly signers: KitSigners;

  constructor(deps: ActionDeps) {
    this.deps = deps;
    this.signers = new KitSigners(deps.session.program, this.isActing);
  }

  /** Whether an action of this gateway is running for `address` (the demo key's check). */
  readonly isActing = (address: Address): boolean => (this.acting.get(address) ?? 0) > 0;

  private base(
    operationId: string,
    signatures: readonly string[],
    slot: bigint | null,
  ): ActionResult {
    return {
      operationId,
      signatures: [...signatures],
      slot: slot === null ? this.deps.latestSlot() : Number(slot),
      simulated: false,
    };
  }

  /** Where a bounty's asset and token program come from, when the bounty was read. */
  private known(bounty: Address | null): SdkStatus | null {
    return bounty === null ? null : this.deps.reads.peek(bounty);
  }

  /** The asset of a bounty's amounts, for the activity's words; `decimals` is null when not known. */
  private async assetFacts(bounty: Address | null): Promise<EventParams> {
    const account = this.known(bounty)?.account;
    if (account === undefined) return {};
    if (account.asset === 0) return { asset: "SOL", decimals: 9 };
    const mint = await this.deps.tokens.peek(account.mint)?.catch(() => null);
    return { asset: account.mint, decimals: mint?.decimals ?? null };
  }

  private async errorContext(
    run: Described,
    signer: Address,
    mapper: ProgressMapper | null,
  ): Promise<ErrorContext> {
    const { session } = this.deps;
    const status = this.known(run.bounty);
    let asset: "sol" | "token" | null = null;
    let tokenProgram: Address | null = null;
    const mode = status?.account.mode ?? null;
    if (status !== null) {
      asset = status.account.asset === 0 ? "sol" : "token";
      if (status.account.asset !== 0) {
        tokenProgram = status.account.asset === 1 ? TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID;
      }
    } else if (run.kind === "create-bounty") {
      asset = run.mint === undefined ? "sol" : "token";
      if (run.mint !== undefined) {
        const mint = await this.deps.tokens.peek(run.mint)?.catch(() => null);
        tokenProgram = mint?.tokenProgram ?? null;
      }
    }
    const submission =
      run.bounty === null
        ? null
        : (await findSubmissionAddress(run.bounty, signer, session.program)).address;
    return {
      action: run.kind,
      program: session.program,
      signer,
      bounty: run.bounty,
      submission,
      asset,
      mode,
      uploads: uploads(run),
      tokenProgram,
      txIdOf: (signature) => mapper?.txIdOf(signature) ?? null,
      attemptsOf: (txId) => mapper?.attemptsOf(txId) ?? 0,
      instructionsOf: (signature) => session.observed.instructionsOf(signature),
    };
  }

  private async run<R>(run: Run<R>): Promise<R> {
    const { deps } = this;
    const signer: Signer = run.options.signer;
    const operationId = `op-${++this.opSeq}-${randomId()}`;
    deps.emit({
      type: "operation.started",
      operationId,
      operation: {
        id: operationId,
        kind: run.kind,
        actor: {
          address: signer.address,
          role: "user",
          signerKind: signer.kind,
          name: signer.label,
        },
        bounty: run.bounty,
        scheme: run.scheme ?? null,
        params: run.params,
      },
    });
    let mapper: ProgressMapper | null = null;
    let target = run.bounty;
    // The unit of the amounts in the result. Kept from the start: a close forgets the bounty.
    const assetFacts = await this.assetFacts(run.bounty);
    const finish = (
      outcome: "succeeded" | "failed" | "cancelled" | "unknown",
      error: ChainError | null,
      result: EventParams | null,
    ) => {
      // Screens read again on `operation.finished`: what they read must be new.
      deps.reads.invalidate();
      this.prune(run.bounty, signer.address);
      deps.emit({
        type: "operation.finished",
        operationId,
        kind: run.kind,
        outcome,
        error: error?.detail ?? null,
        result,
      });
    };
    try {
      if (deps.signal.aborted) throw new ChainError({ kind: "cancelled" });
      const kit: TransactionSigner = this.signers.for(signer);
      await deps.gate();
      const signal = anySignal([run.options.signal, deps.signal]);
      const result = await run.locks(
        signer.address,
        async () => {
          signal.throwIfAborted();
          this.acting.set(signer.address, (this.acting.get(signer.address) ?? 0) + 1);
          const current = new ProgressMapper({
            operationId,
            action: run.kind,
            program: deps.session.program,
            emit: deps.emit,
            instructionsOf: (signature) => deps.session.observed.instructionsOf(signature),
            sentOf: (signature) => deps.session.observed.sentOf(signature),
            onSend: (listener) => deps.session.observed.onSend(listener),
            failureDetail: (report, slot) =>
              failureDetail(
                report.error,
                {
                  txId: report.txId,
                  signature: report.signature,
                  landed: report.landed,
                  stage: report.stage,
                  slot,
                  message: report.message,
                },
                this.mapperContext(current, run, signer.address),
              ),
          });
          mapper = current;
          try {
            return await run.body({
              operationId,
              sdk: () => deps.session.bind(signer.address, kit),
              onProgress: current.onProgress,
              signal,
              target: (bounty) => {
                target = bounty;
              },
              computeUnitsOf: (signature) => current.computeUnitsOf(signature),
              landedCount: () => current.landedCount,
            });
          } finally {
            const left = (this.acting.get(signer.address) ?? 1) - 1;
            if (left > 0) this.acting.set(signer.address, left);
            else this.acting.delete(signer.address);
            current.flush();
          }
        },
        signal,
      );
      finish("succeeded", null, { ...run.summary(result), ...assetFacts });
      return result;
    } catch (error) {
      let chainError = toChainError(error, await this.errorContext(run, signer.address, mapper));
      // Stopped after something was signed (dispose, the drain limit, the
      // caller's signal), or a "nothing was sent" error after a send.
      const ran = mapper as ProgressMapper | null;
      const fate = ran?.sentFate() ?? { kind: "none" };
      const upload = ran?.uploadLeft ?? null;
      const shown = afterSend(chainError.detail, {
        action: run.kind,
        signatures: ran?.signatures ?? [],
        fate,
        uploading: upload !== null,
        stopped: (run.options.signal?.aborted ?? false) || this.deps.signal.aborted,
        phaseOver: error instanceof WrongPhaseError,
        bountyOver: bountyOver(error),
        bounty: target,
      });
      // The proof had an upload and did not win: the error says what became of the deposit.
      if (upload !== null && fate.kind !== "landed") {
        const submitSent = fate.kind !== "none" || shown.kind === "outcome-unknown";
        chainError = new ChainError({ ...shown, upload, ...(submitSent ? { submitSent } : {}) });
      } else if (shown !== chainError.detail) chainError = new ChainError(shown);
      const kind = chainError.detail.kind;
      finish(
        kind === "outcome-unknown" ? "unknown" : kind === "cancelled" ? "cancelled" : "failed",
        chainError,
        null,
      );
      throw chainError;
    }
  }

  /** The error context a failure report is mapped with, while the action runs. */
  private mapperContext(mapper: ProgressMapper, run: Described, signer: Address): ErrorContext {
    const status = this.known(run.bounty);
    const asset = status?.account.asset;
    return {
      action: run.kind,
      program: this.deps.session.program,
      signer,
      bounty: run.bounty,
      submission: null,
      asset:
        asset === undefined
          ? run.kind === "create-bounty"
            ? run.mint
              ? "token"
              : "sol"
            : null
          : asset === 0
            ? "sol"
            : "token",
      mode: status?.account.mode ?? null,
      uploads: uploads(run),
      tokenProgram: asset === 1 ? TOKEN_PROGRAM_ID : asset === 2 ? TOKEN_2022_PROGRAM_ID : null,
      txIdOf: (signature) => mapper.txIdOf(signature),
      attemptsOf: (txId) => mapper.attemptsOf(txId),
      instructionsOf: (signature) => this.deps.session.observed.instructionsOf(signature),
    };
  }

  /** Deletes stored solutions the spec allows deleting, in the background (spec 8 "Stored solutions"). */
  private prune(bounty: Address | null, solver: Address): void {
    const filter = bounty === null ? { solver } : { bounty, solver };
    this.deps
      .gate()
      .then(() => this.deps.session.reader.pruneSolutions(filter))
      .catch(() => {
        // Kept: pruning is tried again after the next action.
      });
  }

  private ordered<R>(bounty: Address) {
    return (signer: Address, run: () => Promise<R>, signal: AbortSignal) =>
      withQueuedLock(lockName("order", bounty, signer), run, signal);
  }

  // ---------------------------------------------------------------- create

  createBounty(
    input: CreateBountyInput,
    options: CreateBountyOptions,
  ): Promise<CreateBountyResult> {
    const schedule = input.schedule;
    const proof = input.mode === "proof";
    const scheme = input.scheme ?? 0;
    // Proof mode takes one expiry and a scheme; commit-reveal two deadlines and no scheme (7.5).
    if (proof !== ("expiresIn" in schedule || "expiry" in schedule) || (!proof && scheme !== 0)) {
      return Promise.reject(
        new ChainError({
          kind: "client-check",
          check: "invalid-input:schedule",
          raw: "A proof-mode bounty takes one expiry and a scheme; a commit-reveal bounty takes two deadlines and no scheme.",
          instruction: null,
        }),
      );
    }
    const prize = input.prize;
    const mint = "mint" in prize ? prize.mint : undefined;
    return this.run<CreateBountyResult>({
      kind: "create-bounty",
      options,
      bounty: null,
      ...(mint !== undefined ? { mint } : {}),
      params: {
        boxSide: input.boxSide,
        maxWinners: input.winners,
        prizePerWinner: prize.perWinner,
        asset: mint ?? "SOL",
        ...(proof ? { mode: "proof", scheme } : {}),
      },
      locks: (creator, run) =>
        withLockIfFree(
          lockName("create", creator),
          run,
          () => new ChainError({ kind: "create-pending", creator }),
        ),
      body: async ({ operationId, sdk, onProgress, signal, target }) => {
        const creator = options.signer.address;
        const { session } = this.deps;
        // The screens hear where the id is kept before the wallet is asked; when
        // they refuse, nothing is signed and the record stays.
        const recorded = async (record: CreateRecorded) => {
          try {
            await options.onRecorded?.(record);
          } catch {
            throw new ChainError({ kind: "cancelled" });
          }
          signal.throwIfAborted();
        };
        const board = Board.fromCells(input.givens, input.boxSide);
        const sdkSchedule =
          "expiresIn" in schedule
            ? { scheme, expiresIn: schedule.expiresIn }
            : "expiry" in schedule
              ? { scheme, expiresAt: schedule.expiry }
              : "commitFor" in schedule
                ? { commitFor: schedule.commitFor, revealFor: schedule.revealFor }
                : {
                    commitDeadline: schedule.commitDeadline,
                    revealDeadline: schedule.revealDeadline,
                  };
        const kept = session.creates.get(creator);
        let id: bigint;
        let bounty: Address;
        if (kept !== null) {
          // Every create of this creator uses the recorded id while the record is left.
          id = kept.record.id;
          bounty = kept.record.bounty;
          target(bounty);
          if (await this.bountyIsThere(bounty, signal)) {
            session.creates.remove(creator, bounty);
            throw new ChainError({ kind: "bounty-exists", bounty, signature: null, landed: false });
          }
          await recorded({ storage: kept.storage, bounty, id });
        } else {
          id = input.id ?? randomU64();
          bounty = (await findBountyAddress(creator, id, session.program)).address;
          target(bounty);
          const storage = session.creates.put({ creator, id, bounty });
          await recorded({ storage, bounty, id });
        }
        try {
          const result = await sdk().createBounty(
            {
              board,
              prize:
                mint === undefined
                  ? { asset: "SOL", perWinner: prize.perWinner }
                  : { mint, perWinner: prize.perWinner },
              winners: input.winners,
              schedule: sdkSchedule,
              id,
            },
            { onProgress, signal },
          );
          // `createBounty` resolves with this: the person is told.
          session.creates.remove(creator, result.bounty);
          this.deps.reads.noteLanded(result.bounty, result.slot);
          return {
            ...this.base(operationId, result.signatures, result.slot),
            bounty: result.bounty,
            id: result.id,
            commitDeadline: result.commitDeadline,
            revealDeadline: result.revealDeadline,
          };
        } catch (error) {
          // "bounty-exists" tells the person; no failure removes the record.
          if (error instanceof BountyExistsError) session.creates.remove(creator, error.bounty);
          throw error;
        }
      },
      summary: (r) => ({
        bounty: r.bounty,
        id: r.id,
        commitDeadline: r.commitDeadline,
        revealDeadline: r.revealDeadline,
      }),
    });
  }

  /**
   * Whether a Bounty is at the recorded address. Unreadable: the error, and
   * nothing is sent. Any account of this program there counts as a Bounty.
   */
  private async bountyIsThere(bounty: Address, signal: AbortSignal): Promise<boolean> {
    try {
      await this.deps.session.reader.getStatus(bounty, { signal });
      return true;
    } catch (error) {
      if (error instanceof InvalidAccountError && error.address === bounty) {
        return error.reason !== "not-found" && error.reason !== "wrong-owner";
      }
      throw error;
    }
  }

  // ---------------------------------------------------------------- commit

  async commit(
    input: {
      readonly bounty: Address;
      readonly solution: Uint8Array;
      readonly replaces?: Uint8Array | null;
    },
    options: CommitOptions,
  ): Promise<CommitResult> {
    const { bounty } = input;
    // Asked before any lock is taken and before the operation starts, so that an answer that
    // never comes holds up no other action, and a cancelled question leaves no operation behind.
    // The question is about this call's own account, bounty and solution (spec 8 "Warnings").
    const kind = probeStorage(this.deps.session.storage);
    if (options.onStorage) {
      try {
        await options.onStorage(kind);
      } catch {
        throw new ChainError({ kind: "cancelled" });
      }
      if (options.signal?.aborted) throw new ChainError({ kind: "cancelled" });
    }
    const replace: { replace?: boolean | Uint8Array } =
      input.replaces === undefined || input.replaces === null ? {} : { replace: input.replaces };
    return this.run<CommitResult>({
      kind: "commit",
      options,
      bounty,
      params: {},
      locks: (solver, run, signal) =>
        withLockIfFree(
          lockName("commit", bounty, solver),
          () => withQueuedLock(lockName("order", bounty, solver), run, signal),
          () => new ChainError({ kind: "commit-pending", bounty, solver }),
        ),
      body: async ({ operationId, sdk, onProgress, signal }) => {
        askToPersist();
        // From here the solution may be kept in memory only, whatever the outcome (spec 8 "After a deploy").
        if (kind === "memory") markMemoryHeld();
        let result: Awaited<ReturnType<ReturnType<typeof sdk>["commit"]>>;
        try {
          result = await sdk().commit(
            { bounty, solution: input.solution, allowMemoryOnly: kind === "memory", ...replace },
            { onProgress, signal },
          );
        } catch (error) {
          // A failed or unknown commit may have put its solution or pending record in memory when
          // the write was refused: the probe is longer than any entry, so it refuses then too.
          if (probeStorage(this.deps.session.storage) === "memory") markMemoryHeld();
          throw error;
        }
        if (result.storage === "memory" || probeStorage(this.deps.session.storage) === "memory")
          markMemoryHeld();
        const tx = result.transaction;
        if (tx !== null) this.deps.reads.noteLanded(bounty, tx.slot);
        if (result.seq !== null && tx !== null) {
          // The bounty instance is the one last read, or unknown (0) until a read records it.
          this.deps.session.submissions.seen(
            options.signer.address,
            bounty,
            this.known(bounty)?.account.createdSlot ?? 0n,
            result.seq,
            tx.slot,
          );
        }
        return {
          ...this.base(operationId, tx?.signatures ?? [], tx?.slot ?? null),
          seq: result.seq,
          commitment: result.commitment,
          storage: result.storage === "memory" ? "memory" : "local-storage",
          alreadyCommitted: result.alreadyCommitted,
        };
      },
      summary: (r) => ({ seq: r.seq, storage: r.storage, alreadyCommitted: r.alreadyCommitted }),
    });
  }

  // ---------------------------------------------------------------- reveal, claim, close

  reveal(
    input: { readonly bounty: Address; readonly solution?: Uint8Array },
    options: ActionOptions,
  ): Promise<RevealResult> {
    const { bounty } = input;
    const alsoClaims = this.deps.reads.peekAlsoClaims(bounty, options.signer.address);
    return this.run<RevealResult>({
      kind: alsoClaims ? "reveal-and-claim" : "reveal",
      options,
      bounty,
      params: {},
      locks: this.ordered(bounty),
      body: async ({ operationId, sdk, onProgress, signal }) => {
        const result = await sdk().reveal(
          { bounty, ...(input.solution ? { solution: input.solution } : {}) },
          { onProgress, signal },
        );
        const solver = options.signer.address;
        if (result.slot !== null) this.deps.reads.noteLanded(bounty, result.slot);
        if (result.claimed && result.prize !== null) {
          this.deps.session.submissions.paid(
            solver,
            bounty,
            this.known(bounty)?.account.createdSlot ?? null,
            result.seq,
            {
              amount: result.prize,
              slot: result.slot === null ? null : Number(result.slot),
              signature: result.signature,
            },
          );
        }
        return {
          ...this.base(operationId, result.signatures, result.slot),
          seq: result.seq,
          winner: result.winner,
          notSent: result.notSent,
          claimDue: result.claimDue,
          claimed: result.claimed,
          prize: result.prize,
        };
      },
      summary: (r) => ({
        seq: r.seq,
        winner: r.winner,
        claimed: r.claimed,
        prize: r.prize,
        notSent: r.notSent,
      }),
    });
  }

  claim(
    input: { readonly bounty: Address; readonly solver?: Address },
    options: ActionOptions,
  ): Promise<ClaimResult> {
    const { bounty } = input;
    return this.run<ClaimResult>({
      kind: "claim",
      options,
      bounty,
      params: input.solver ? { solver: input.solver } : {},
      locks: this.ordered(bounty),
      body: async ({ operationId, sdk, onProgress, signal }) => {
        const result = await sdk().claim(
          { bounty, ...(input.solver ? { solver: input.solver } : {}) },
          { onProgress, signal },
        );
        this.deps.reads.noteLanded(bounty, result.slot);
        this.deps.session.submissions.paid(
          result.solver,
          bounty,
          this.known(bounty)?.account.createdSlot ?? null,
          null,
          {
            amount: result.prize,
            slot: Number(result.slot),
            signature: result.signature,
          },
        );
        return {
          ...this.base(operationId, result.signatures, result.slot),
          solver: result.solver,
          prize: result.prize,
          rentReturned: result.rentReturned,
        };
      },
      summary: (r) => ({ solver: r.solver, prize: r.prize, rentReturned: r.rentReturned }),
    });
  }

  closeBounty(
    input: { readonly bounty: Address },
    options: ActionOptions,
  ): Promise<CloseBountyResult> {
    const { bounty } = input;
    return this.run<CloseBountyResult>({
      kind: "close-bounty",
      options,
      bounty,
      params: {},
      locks: this.ordered(bounty),
      body: async ({ operationId, sdk, onProgress, signal }) => {
        const result = await sdk().closeBounty({ bounty }, { onProgress, signal });
        this.deps.reads.noteLanded(bounty, result.slot);
        return {
          ...this.base(operationId, result.signatures, result.slot),
          refunded: result.refunded,
          closed: result.closed,
        };
      },
      summary: (r) => ({ refunded: r.refunded, closed: r.closed }),
    });
  }

  closeSubmission(
    input: { readonly bounty: Address },
    options: ActionOptions,
  ): Promise<CloseSubmissionResult> {
    const { bounty } = input;
    return this.run<CloseSubmissionResult>({
      kind: "close-submission",
      options,
      bounty,
      params: {},
      locks: this.ordered(bounty),
      body: async ({ operationId, sdk, onProgress, signal }) => {
        const result = await sdk().recoverRent({ bounty }, { onProgress, signal });
        this.deps.reads.noteLanded(bounty, result.slot);
        return {
          ...this.base(operationId, result.signatures, result.slot),
          closed: result.closed,
          rentReturned: result.rentReturned,
        };
      },
      summary: (r) => ({ closed: r.closed, rentReturned: r.rentReturned }),
    });
  }

  // ---------------------------------------------------------------- proof mode

  proveAndSubmit(
    input: { readonly bounty: Address; readonly solution: Uint8Array },
    options: ActionOptions,
  ): Promise<ProveAndSubmitResult> {
    const { bounty } = input;
    const known = this.known(bounty);
    const proving = provingSignal(options.signal);
    return this.run<ProveAndSubmitResult>({
      kind: "prove-and-submit",
      options: { ...options, signal: proving.signal },
      bounty,
      scheme: known?.account.mode === 1 ? known.account.scheme : null,
      params: {},
      locks: this.ordered(bounty),
      body: async ({ operationId, sdk, onProgress, signal, computeUnitsOf, landedCount }) => {
        // `solve` commits in commit-reveal: the mode is read first.
        // A bounty that is gone goes on to `solve`, which can still find this wallet's win (7.5).
        const status = await this.deps.session.reader
          .getStatus(bounty, { signal })
          .catch((error: unknown) => {
            if (error instanceof InvalidAccountError && error.reason === "not-found") return null;
            throw error;
          });
        if (status !== null && status.mode !== "proof") {
          throw new ChainError({ kind: "unsupported-mode", bounty, mode: status.account.mode });
        }
        signal.throwIfAborted();
        const result = await sdk().solve(
          { bounty, solution: input.solution },
          {
            onProgress: (report) => {
              if (report.type === "proved") proving.proved();
              onProgress(report);
            },
            signal,
          },
        );
        if (result.mode !== "proof") throw new Error("unreachable: solve committed");
        if (result.slot !== null) this.deps.reads.noteLanded(bounty, result.slot);
        let computeUnits = computeUnitsOf(result.signature);
        if (computeUnits === null && result.signature !== null) {
          // The node's status answers carry no compute: the transaction is read (spec 8).
          computeUnits = await this.deps
            .readComputeUnits(result.signature, signal)
            .catch(() => null);
        }
        return {
          ...this.base(operationId, result.signatures, result.slot),
          scheme: result.scheme,
          proofBytes: result.proofBytes,
          provingMs: result.provingMs,
          prize: result.prize,
          transactions: landedCount(),
          computeUnits,
          alreadyWon: result.alreadyWon,
          stub: false,
        };
      },
      summary: (r) => ({
        scheme: r.scheme,
        prize: r.prize,
        alreadyWon: r.alreadyWon,
        provingMs: Math.round(r.provingMs),
        proofBytes: r.proofBytes,
        computeUnits: r.computeUnits,
      }),
    });
  }
}
