/**
 * The simulated `ChainGateway` (spec 8 "Before the SDK exists"): an
 * in-browser model of the program that drives every screen until the SDK
 * (M7) and the devnet deployment (M8) exist. It follows the checks of 5.3,
 * the timing of 5.4 and the errors of 5.7, never touches a network, and
 * marks everything it returns and emits as simulated.
 *
 * It acts for a connected wallet's address without asking the wallet to
 * sign, or for a key made in the browser (spec 8). Proof mode is a
 * provisional preview with stub provers (spec 8, 15).
 */

import type { Address } from "@solana/kit";
import { checkGivens, checkSolution } from "../../sudoku/rules.ts";
import {
  findAssociatedTokenAddress,
  findBountyAddress,
  findProofBufferAddress,
  findSubmissionAddress,
  findWinnerRecordAddress,
} from "../addresses.ts";
import { LAMPORTS_PER_SOL } from "../amounts.ts";
import { bytesEqual, computeCommitment, fromHex, toHex } from "../commitment.ts";
import { ChainError } from "../errors.ts";
import {
  type ChainEvent,
  type ChainEventInput,
  createEmitter,
  EventLog,
  type EventParams,
  type OperationActor,
  type OperationKind,
  type StepKind,
  type TxLabel,
  type Unsubscribe,
} from "../events.ts";
import type {
  ActionOptions,
  ActionResult,
  BountyFilter,
  ChainGateway,
  ClaimResult,
  ClockTarget,
  CloseBountyResult,
  CloseSubmissionResult,
  CommitResult,
  CreateBountyInput,
  CreateBountyResult,
  FaultSettings,
  ProveAndSubmitResult,
  RevealResult,
  ScheduleInput,
  SimulationControls,
} from "../gateway.ts";
import {
  type ErrorName,
  type InstructionName,
  MAX_TRANSACTION_SIZE,
  MAX_WINNERS,
  REVEAL_GAP,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "../program.ts";
import { schemeById } from "../schemes.ts";
import { createBrowserSolutionStore, type SolutionStore } from "../solution-store.ts";
import { bountyPhase, computeBountyStatus, computeSolverStatus } from "../status.ts";
import {
  type Asset,
  type AssetKind,
  type Balances,
  type BountyStatus,
  type BountyView,
  type ChainClock,
  KNOWN_MODES,
  REJECTED_MINT_EXTENSIONS,
  type Signer,
  SOL,
  type SolverStatus,
  type TokenAsset,
  type WinnerEntry,
} from "../types.ts";
import { type BotActor, type BotHost, SimBots } from "./bots.ts";
import { FINALITY_SLOTS, SimClock, SLOT_MS } from "./clock.ts";
import type { SimIx } from "./execution.ts";
import {
  airdropIx,
  claimIx,
  closeBountyIx,
  closeSubmissionIx,
  closeWinnerRecordIx,
  commitIx,
  createBountyIx,
  createIdempotentIx,
  mintToIx,
  openProofBufferIx,
  proofScheduleValid,
  proofSchemesValid,
  revealIx,
  scheduleValid,
  submitBufferedProofIx,
  submitProofIx,
  type TokenIxAccounts,
  U64_MAX,
  verifyProofStepIx,
  writeProofChunkIx,
} from "./instructions.ts";
import {
  fundLamports,
  fundTokens,
  newKeyAddress,
  randomBountyId,
  STARTER_LAMPORTS,
  STARTER_TOKENS,
  seedHandles,
  seedWorld,
} from "./seed.ts";
import { createStubProver, StubProverCancelled, StubWitnessError } from "./stub-prover.ts";
import {
  type PipelineHost,
  sendTransaction,
  type TxOutcome,
  transactionSize,
} from "./transactions.ts";
import {
  deleteWorld,
  emptyWorld,
  loadWorld,
  restoreWorld,
  type SimBounty,
  type SimMint,
  type SimSubmission,
  type SimWinnerRecord,
  saveWorld,
  WORLD_STORAGE_KEY,
  type WorldState,
} from "./world.ts";

/** Seconds added to relative schedules so the deadlines still satisfy 5.2 when the transaction lands. Provisional. */
export const SCHEDULE_ALLOWANCE_SECONDS = 20;
/** Chunk uploads in flight at once (plan 2.3 "a few at a time"). */
export const CHUNK_CONCURRENCY = 4;

/** Options of `createSimulatedGateway`. */
export interface SimulatedGatewayOptions {
  /** Keep the world in `localStorage` (default true; memory only when storage is missing). */
  readonly persist?: boolean;
  /** Let simulated creators and solvers act (default: as last saved, initially true). */
  readonly bots?: boolean;
  /** Start the slot clock at once (default true). */
  readonly autoStart?: boolean;
  /** Where the user's solutions are kept between commit and reveal (default: browser storage, namespace "simulation"). */
  readonly solutionStore?: SolutionStore;
  /** Multiplies the stub provers' placeholder durations (default 1). */
  readonly proverTimeScale?: number;
}

interface Actor {
  readonly address: Address;
  readonly role: OperationActor["role"];
  /** Who signs the transactions. */
  readonly signerKind: "demo" | "wallet" | "simulated";
  readonly name: string | null;
  readonly unchecked: boolean;
  readonly paced: boolean;
  readonly signal: AbortSignal | undefined;
  readonly bot: boolean;
}

interface Op {
  readonly id: string;
  readonly actor: Actor;
  steps: number;
  txs: number;
  readonly signatures: string[];
  lastSlot: number;
}

interface StepHandle {
  readonly stepId: string;
  readonly step: StepKind;
  readonly started: number;
}

interface SendOptions {
  readonly feePayer?: Address;
  readonly signerKind?: "demo" | "wallet" | "simulated";
  readonly computeBudget?: boolean;
  readonly solPrize?: bigint | null;
  readonly txId?: string;
  readonly onSent?: (signature: string, attempt: number) => void;
  readonly onProcessed?: (signature: string, slot: number) => void;
}

/** Modes this client shows; a listing leaves out any other (spec 7.2). */
const KNOWN_MODES_SET: ReadonlySet<number> = new Set<number>(KNOWN_MODES);

const DEFAULT_FAULTS: FaultSettings = { dropNext: false, dropRate: 0, congestion: "none" };

function precheck(
  error: ErrorName,
  instruction: InstructionName | null,
  checkId: string | null,
): never {
  throw new ChainError({ kind: "precheck", error, instruction, checkId });
}

function tokenProgramOf(mint: SimMint): Address {
  return mint.program === "token-2022" ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
}

function errorNameOf(error: unknown): string {
  if (error instanceof ChainError) return error.errorName ?? error.detail.kind;
  return error instanceof Error ? error.name : "Error";
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 10);
}

/** Deadlines from a `ScheduleInput`, before the 5.2 bounds are checked. */
function scheduleFrom(
  schedule: ScheduleInput,
  mode: number,
  now: number,
): { commitDeadline: number; revealDeadline: number } {
  const base = now + SCHEDULE_ALLOWANCE_SECONDS;
  let commitDeadline: number;
  let revealDeadline: number;
  if ("commitFor" in schedule) {
    commitDeadline = base + schedule.commitFor;
    revealDeadline = commitDeadline + REVEAL_GAP + schedule.revealFor;
  } else if ("commitDeadline" in schedule) {
    commitDeadline = schedule.commitDeadline;
    revealDeadline = schedule.revealDeadline;
  } else if ("expiresIn" in schedule) {
    commitDeadline = revealDeadline = base + schedule.expiresIn;
  } else {
    commitDeadline = revealDeadline = schedule.expiry;
  }
  if (mode === 1) commitDeadline = revealDeadline;
  return { commitDeadline: Math.floor(commitDeadline), revealDeadline: Math.floor(revealDeadline) };
}

/** The simulation. Create it with `createSimulatedGateway`. */
export class SimulatedGateway implements ChainGateway, BotHost {
  readonly network = "simulation" as const;
  readonly simulated = true;
  readonly available = true;
  readonly simulation: SimulationControls;
  readonly world: WorldState;
  readonly clock: SimClock;

  private readonly emitter = createEmitter<ChainEvent>();
  private readonly log = new EventLog<ChainEvent>();
  private readonly store: SolutionStore;
  private readonly persist: boolean;
  private readonly proverTimeScale: number;
  private readonly bots: SimBots;
  private readonly host: PipelineHost;
  private readonly unsubscribeClock: Unsubscribe;
  private faults: FaultSettings = DEFAULT_FAULTS;
  private eventSeq = 0;
  private opSeq = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(world: WorldState, clock: SimClock, options: SimulatedGatewayOptions) {
    this.world = world;
    this.clock = clock;
    this.persist = options.persist ?? true;
    this.store = options.solutionStore ?? createBrowserSolutionStore({ namespace: "simulation" });
    this.proverTimeScale = options.proverTimeScale ?? 1;
    this.bots = new SimBots(this);
    this.host = {
      world,
      clock,
      emit: (input) => this.emit(input),
      faults: () => this.faults,
      takeDropNext: () => {
        if (!this.faults.dropNext) return false;
        this.faults = { ...this.faults, dropNext: false };
        return true;
      },
      landed: () => this.persistSoon(),
    };
    this.unsubscribeClock = clock.subscribe((c) => {
      if (c.slot % 25 === 0) this.persistSoon();
    });
    this.simulation = this.makeControls();
  }

  // ---------------------------------------------------------------- events

  private emit(input: ChainEventInput): void {
    const event = {
      ...input,
      seq: ++this.eventSeq,
      at: Date.now(),
      slot: this.clock.slot,
      unixTimestamp: this.clock.unixTimestamp,
      simulated: true,
    } as ChainEvent;
    this.log.push(event);
    this.emitter.emit(event);
  }

  subscribe(listener: (event: ChainEvent) => void): Unsubscribe {
    return this.emitter.subscribe(listener);
  }

  recentEvents(
    filter: { readonly operationId?: string; readonly limit?: number } = {},
  ): readonly ChainEvent[] {
    const id = filter.operationId;
    const list = this.log.list(id ? (e) => e.operationId === id : undefined);
    return filter.limit !== undefined ? list.slice(-filter.limit) : list;
  }

  // ---------------------------------------------------------------- persistence

  /** Saves the world now. */
  persistNow(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (this.persist) saveWorld(this.world);
  }

  private persistSoon(): void {
    if (!this.persist || this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.persistNow(), 250);
  }

  // ---------------------------------------------------------------- operations

  private actorFrom(options: ActionOptions): Actor {
    return {
      address: options.signer.address,
      role: "user",
      signerKind: options.signer.kind,
      name: options.signer.label,
      unchecked: options.unchecked ?? false,
      paced: true,
      signal: options.signal,
      bot: false,
    };
  }

  private botActor(actor: BotActor): Actor {
    return {
      address: actor.address,
      role: actor.role,
      signerKind: "simulated",
      name: actor.label,
      unchecked: false,
      paced: false,
      signal: undefined,
      bot: true,
    };
  }

  private testerActor(address: Address | null): Actor {
    return {
      address: address ?? seedHandles(this.world).faucet,
      role: "tester",
      signerKind: "simulated",
      name: null,
      unchecked: false,
      paced: false,
      signal: undefined,
      bot: false,
    };
  }

  private result(op: Op): ActionResult {
    return {
      operationId: op.id,
      signatures: [...op.signatures],
      slot: op.lastSlot,
      simulated: true,
    };
  }

  private async operate<V>(
    kind: OperationKind,
    actor: Actor,
    bounty: Address | null,
    params: EventParams,
    scheme: number | null,
    body: (op: Op) => Promise<{ readonly value: V; readonly result: EventParams }>,
  ): Promise<{ readonly value: V; readonly op: Op }> {
    const op: Op = {
      id: `op-${++this.opSeq}-${randomId()}`,
      actor,
      steps: 0,
      txs: 0,
      signatures: [],
      lastSlot: this.clock.slot,
    };
    this.emit({
      type: "operation.started",
      operationId: op.id,
      operation: {
        id: op.id,
        kind,
        actor: {
          address: actor.role === "tester" ? null : actor.address,
          role: actor.role,
          signerKind: actor.role === "tester" ? null : actor.signerKind,
          name: actor.name,
        },
        bounty,
        scheme,
        params,
      },
    });
    try {
      if (actor.signal?.aborted) throw new ChainError({ kind: "cancelled" });
      const { value, result } = await body(op);
      this.emit({
        type: "operation.finished",
        operationId: op.id,
        kind,
        outcome: "succeeded",
        error: null,
        result,
      });
      return { value, op };
    } catch (error) {
      const detail = error instanceof ChainError ? error.detail : null;
      this.emit({
        type: "operation.finished",
        operationId: op.id,
        kind,
        outcome: detail?.kind === "cancelled" ? "cancelled" : "failed",
        error: detail,
        result: null,
      });
      throw error;
    }
  }

  private startStep(op: Op, step: StepKind, detail: EventParams, placeholder = false): StepHandle {
    const stepId = `${op.id}/step-${++op.steps}`;
    this.emit({ type: "step.started", operationId: op.id, stepId, step, detail, placeholder });
    return { stepId, step, started: Date.now() };
  }

  private finishStep(op: Op, handle: StepHandle, ok: boolean, detail: EventParams): void {
    this.emit({
      type: "step.finished",
      operationId: op.id,
      stepId: handle.stepId,
      step: handle.step,
      ok,
      detail,
      durationMs: Date.now() - handle.started,
    });
  }

  private progress(op: Op, handle: StepHandle, fraction: number): void {
    this.emit({
      type: "step.progress",
      operationId: op.id,
      stepId: handle.stepId,
      step: handle.step,
      fraction,
    });
  }

  /** Runs a local step between `step.started` and `step.finished`. */
  private async step<V>(
    op: Op,
    step: StepKind,
    detail: EventParams,
    fn: (handle: StepHandle) => Promise<V> | V,
    finish?: (value: V) => EventParams,
  ): Promise<V> {
    const handle = this.startStep(op, step, detail);
    try {
      const value = await fn(handle);
      this.finishStep(op, handle, true, finish ? finish(value) : {});
      if (op.actor.paced) await this.clock.sleep(120);
      return value;
    } catch (error) {
      this.finishStep(op, handle, false, { error: errorNameOf(error) });
      throw error;
    }
  }

  private nextTxId(op: Op): string {
    return `${op.id}/tx-${++op.txs}`;
  }

  private async send(
    op: Op,
    label: TxLabel,
    instructions: readonly SimIx[],
    options: SendOptions = {},
  ): Promise<TxOutcome> {
    const actor = op.actor;
    const outcome = await sendTransaction(this.host, {
      operationId: op.id,
      txId: options.txId ?? this.nextTxId(op),
      label,
      feePayer: options.feePayer ?? actor.address,
      signerKind: options.signerKind ?? actor.signerKind,
      instructions,
      computeBudget: options.computeBudget ?? true,
      solPrize: options.solPrize ?? null,
      skipPreflight: actor.unchecked,
      paced: actor.paced,
      signal: actor.signal,
      ...(options.onSent ? { onSent: options.onSent } : {}),
      ...(options.onProcessed ? { onProcessed: options.onProcessed } : {}),
    });
    op.signatures.push(outcome.signature);
    op.lastSlot = Math.max(op.lastSlot, outcome.landedSlot);
    return outcome;
  }

  // ---------------------------------------------------------------- reading the world

  private requireBounty(address: Address): SimBounty {
    const b = this.world.bounties.get(address);
    if (!b) throw new ChainError({ kind: "not-found", what: "bounty", address });
    return b;
  }

  private findSubmission(bounty: Address, solver: Address): SimSubmission | undefined {
    for (const s of this.world.submissions.values())
      if (s.bounty === bounty && s.solver === solver) return s;
    return undefined;
  }

  private findRecord(bounty: Address, solver: Address): SimWinnerRecord | undefined {
    for (const r of this.world.winnerRecords.values())
      if (r.bounty === bounty && r.solver === solver) return r;
    return undefined;
  }

  private tokenAsset(m: SimMint): TokenAsset {
    return {
      kind: m.program,
      mint: m.address,
      tokenProgram: tokenProgramOf(m),
      symbol: m.symbol,
      name: m.name,
      decimals: m.decimals,
      freezeAuthority: m.freezeAuthority,
      closeAuthority: m.closeAuthority,
      extensions: [...m.extensions],
      wellKnown: m.wellKnown,
      simulated: true,
    };
  }

  private assetOf(b: SimBounty): Asset {
    if (b.asset === 0) return SOL;
    const m = this.world.mints.get(b.mint);
    if (m) return this.tokenAsset(m);
    return {
      kind: b.asset === 2 ? "token-2022" : "spl-token",
      mint: b.mint,
      tokenProgram: b.asset === 2 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID,
      symbol: "?",
      name: "Unknown mint",
      decimals: 0,
      freezeAuthority: null,
      closeAuthority: null,
      extensions: [],
      wellKnown: false,
      simulated: true,
    };
  }

  private async tokenAccountsFor(
    b: SimBounty,
    owner: Address,
  ): Promise<{ readonly token: TokenIxAccounts; readonly exists: boolean } | null> {
    if (b.asset === 0) return null;
    const m = this.world.mints.get(b.mint);
    const tokenProgram = m
      ? tokenProgramOf(m)
      : b.asset === 2
        ? TOKEN_2022_PROGRAM_ID
        : TOKEN_PROGRAM_ID;
    const account = await findAssociatedTokenAddress(owner, tokenProgram, b.mint);
    return {
      token: { mint: b.mint, tokenProgram, vault: b.vault, account },
      exists: this.world.tokenAccounts.has(account),
    };
  }

  private sameBoardInCommit(b: SimBounty): Address[] {
    const now = this.clock.unixTimestamp;
    const out: Address[] = [];
    for (const other of this.world.bounties.values()) {
      if (
        other.address === b.address ||
        other.mode !== 0 ||
        other.boxSide !== b.boxSide ||
        now >= other.commitDeadline
      )
        continue;
      if (bytesEqual(other.cells, b.cells)) out.push(other.address);
    }
    return out;
  }

  private copyBounty(b: SimBounty): SimBounty {
    return { ...b, winners: [...b.winners], cells: new Uint8Array(b.cells) };
  }

  private statusOf(b: SimBounty, open: boolean, clock: ChainClock): BountyStatus {
    return computeBountyStatus({
      account: this.copyBounty(b),
      asset: this.assetOf(b),
      clock,
      accountOpen: open,
      sameBoardInCommit: open ? this.sameBoardInCommit(b) : [],
      simulated: true,
    });
  }

  private winnersOf(b: SimBounty, open: boolean, now: number): WinnerEntry[] {
    return b.winners.map((seq): WinnerEntry => {
      if (b.mode === 1) {
        let solver: Address | null = null;
        for (const r of this.world.winnerRecords.values()) {
          if (
            r.bounty === b.address &&
            r.bountyCreatedSlot === b.createdSlot &&
            r.slotIndex === seq
          )
            solver = r.solver;
        }
        return { seq, solver, paid: true, claimableNow: false };
      }
      const payout = this.world.payouts.find(
        (p) => p.bounty === b.address && p.bountyCreatedSlot === b.createdSlot && p.seq === seq,
      );
      let solver: Address | null = payout?.solver ?? null;
      if (!solver) {
        for (const s of this.world.submissions.values()) {
          if (s.bounty === b.address && s.bountyCreatedSlot === b.createdSlot && s.seq === seq)
            solver = s.solver;
        }
      }
      const paid = payout !== undefined;
      return {
        seq,
        solver,
        paid,
        claimableNow: !paid && open && (seq < b.maxWinners || now >= b.revealDeadline),
      };
    });
  }

  private view(b: SimBounty, open: boolean, clock: ChainClock): BountyView {
    return {
      account: this.copyBounty(b),
      asset: this.assetOf(b),
      status: this.statusOf(b, open, clock),
      winners: this.winnersOf(b, open, clock.unixTimestamp),
      preview: b.mode === 1,
    };
  }

  private involves(b: SimBounty, solver: Address): boolean {
    const w = this.world;
    for (const s of w.submissions.values())
      if (s.bounty === b.address && s.solver === solver) return true;
    for (const r of w.winnerRecords.values())
      if (r.bounty === b.address && r.solver === solver) return true;
    return w.payouts.some((p) => p.bounty === b.address && p.solver === solver);
  }

  private matchesAsset(b: SimBounty, filter: AssetKind | Address): boolean {
    if (filter === "sol") return b.asset === 0;
    if (filter === "spl-token") return b.asset === 1;
    if (filter === "token-2022") return b.asset === 2;
    return b.mint === filter;
  }

  // ---------------------------------------------------------------- ChainGateway: reads

  async getClock(): Promise<ChainClock> {
    return this.clock.snapshot();
  }

  subscribeClock(listener: (clock: ChainClock) => void): Unsubscribe {
    return this.clock.subscribe(listener);
  }

  async listAssets(): Promise<readonly Asset[]> {
    return [SOL, ...[...this.world.mints.values()].map((m) => this.tokenAsset(m))];
  }

  async getAsset(mint: Address): Promise<TokenAsset | null> {
    const m = this.world.mints.get(mint);
    return m ? this.tokenAsset(m) : null;
  }

  async getBalances(owner: Address): Promise<Balances> {
    const tokens: Balances["tokens"][number][] = [];
    for (const t of this.world.tokenAccounts.values()) {
      if (t.owner !== owner) continue;
      const m = this.world.mints.get(t.mint);
      if (m) tokens.push({ asset: this.tokenAsset(m), account: t.address, amount: t.amount });
    }
    return { owner, lamports: this.world.lamports.get(owner) ?? 0n, tokens };
  }

  async listBounties(filter: BountyFilter = {}): Promise<readonly BountyView[]> {
    const clock = this.clock.snapshot();
    const now = clock.unixTimestamp;
    const phases =
      filter.phase === undefined
        ? null
        : Array.isArray(filter.phase)
          ? filter.phase
          : [filter.phase];
    const rows: [SimBounty, boolean][] = [...this.world.bounties.values()].map((b) => [b, true]);
    if (filter.includeClosed) {
      for (const b of this.world.closedBounties.values())
        if (!this.world.bounties.has(b.address)) rows.push([b, false]);
    }
    const out: BountyView[] = [];
    for (const [b, open] of rows) {
      if (!KNOWN_MODES_SET.has(b.mode)) continue;
      if (filter.boxSide !== undefined && b.boxSide !== filter.boxSide) continue;
      if (filter.mode !== undefined && b.mode !== filter.mode) continue;
      if (filter.creator !== undefined && b.creator !== filter.creator) continue;
      if (filter.asset !== undefined && !this.matchesAsset(b, filter.asset)) continue;
      if (filter.solver !== undefined && !this.involves(b, filter.solver)) continue;
      if (phases && !phases.includes(bountyPhase(b, now, open))) continue;
      out.push(this.view(b, open, clock));
    }
    out.sort((x, y) => y.account.createdSlot - x.account.createdSlot);
    return out;
  }

  async getBounty(bounty: Address): Promise<BountyView | null> {
    const clock = this.clock.snapshot();
    const live = this.world.bounties.get(bounty);
    if (live) return KNOWN_MODES_SET.has(live.mode) ? this.view(live, true, clock) : null;
    const closed = this.world.closedBounties.get(bounty);
    return closed && KNOWN_MODES_SET.has(closed.mode) ? this.view(closed, false, clock) : null;
  }

  async getBountyStatus(bounty: Address): Promise<BountyStatus | null> {
    return (await this.getBounty(bounty))?.status ?? null;
  }

  private async hasStoredSolution(bounty: Address, solver: Address): Promise<boolean> {
    if (this.world.botSolutions.has(`${bounty}/${solver}`)) return true;
    return (await this.store.get(bounty, solver)) !== null;
  }

  async getSolverStatus(bounty: Address, solver: Address): Promise<SolverStatus | null> {
    const clock = this.clock.snapshot();
    const live = this.world.bounties.get(bounty);
    const b = live ?? this.world.closedBounties.get(bounty) ?? null;
    const sub = this.findSubmission(bounty, solver) ?? null;
    const record = this.findRecord(bounty, solver) ?? null;
    if (!b && !sub && !record) return null;
    const payout = b
      ? [...this.world.payouts]
          .reverse()
          .find(
            (p) =>
              p.bounty === bounty && p.solver === solver && p.bountyCreatedSlot === b.createdSlot,
          )
      : undefined;
    return computeSolverStatus({
      bountyAddress: bounty,
      solver,
      bounty: b ? this.copyBounty(b) : null,
      accountOpen: live !== undefined,
      submission: sub ? { ...sub, commitment: new Uint8Array(sub.commitment) } : null,
      winnerRecord: record ? { ...record } : null,
      paid: payout
        ? { amount: payout.amount, slot: payout.slot, signature: payout.signature }
        : null,
      solutionStored: await this.hasStoredSolution(bounty, solver),
      clock,
      sameBoardInCommit: live ? this.sameBoardInCommit(live) : [],
      simulated: true,
    });
  }

  async listSolverStatuses(solver: Address): Promise<readonly SolverStatus[]> {
    const bounties = new Set<Address>();
    for (const s of this.world.submissions.values())
      if (s.solver === solver) bounties.add(s.bounty);
    for (const r of this.world.winnerRecords.values())
      if (r.solver === solver) bounties.add(r.bounty);
    for (const p of this.world.payouts) if (p.solver === solver) bounties.add(p.bounty);
    const out: SolverStatus[] = [];
    for (const bounty of bounties) {
      const status = await this.getSolverStatus(bounty, solver);
      if (status) out.push(status);
    }
    return out;
  }

  // ---------------------------------------------------------------- ChainGateway: actions

  createBounty(input: CreateBountyInput, options: ActionOptions): Promise<CreateBountyResult> {
    return this.doCreate(input, this.actorFrom(options));
  }

  commit(
    input: { readonly bounty: Address; readonly solution: Uint8Array },
    options: ActionOptions,
  ): Promise<CommitResult> {
    return this.doCommit(input.bounty, input.solution, this.actorFrom(options));
  }

  reveal(
    input: { readonly bounty: Address; readonly solution?: Uint8Array },
    options: ActionOptions,
  ): Promise<RevealResult> {
    return this.doReveal(input.bounty, input.solution ?? null, this.actorFrom(options));
  }

  claim(
    input: { readonly bounty: Address; readonly solver?: Address },
    options: ActionOptions,
  ): Promise<ClaimResult> {
    return this.doClaim(
      input.bounty,
      input.solver ?? options.signer.address,
      this.actorFrom(options),
    );
  }

  closeBounty(
    input: { readonly bounty: Address },
    options: ActionOptions,
  ): Promise<CloseBountyResult> {
    return this.doCloseBounty(input.bounty, this.actorFrom(options));
  }

  closeSubmission(
    input: { readonly bounty: Address },
    options: ActionOptions,
  ): Promise<CloseSubmissionResult> {
    return this.doCloseSubmission(input.bounty, this.actorFrom(options));
  }

  proveAndSubmit(
    input: { readonly bounty: Address; readonly solution: Uint8Array; readonly scheme: number },
    options: ActionOptions,
  ): Promise<ProveAndSubmitResult> {
    return this.doProve(
      input.bounty,
      input.solution,
      input.scheme,
      this.actorFrom(options),
      this.proverTimeScale,
    );
  }

  // ---------------------------------------------------------------- BotHost

  commitAs(actor: BotActor, bounty: Address, solution: Uint8Array): Promise<unknown> {
    return this.doCommit(bounty, solution, this.botActor(actor));
  }

  revealAs(actor: BotActor, bounty: Address, solution: Uint8Array): Promise<unknown> {
    return this.doReveal(bounty, solution, this.botActor(actor));
  }

  claimAs(actor: BotActor, bounty: Address, solver: Address): Promise<unknown> {
    return this.doClaim(bounty, solver, this.botActor(actor));
  }

  closeBountyAs(actor: BotActor, bounty: Address): Promise<unknown> {
    return this.doCloseBounty(bounty, this.botActor(actor));
  }

  closeSubmissionAs(actor: BotActor, bounty: Address): Promise<unknown> {
    return this.doCloseSubmission(bounty, this.botActor(actor));
  }

  createBountyAs(actor: BotActor, input: CreateBountyInput): Promise<unknown> {
    return this.doCreate(input, this.botActor(actor));
  }

  proveAs(
    actor: BotActor,
    bounty: Address,
    solution: Uint8Array,
    scheme: number,
  ): Promise<unknown> {
    return this.doProve(bounty, solution, scheme, this.botActor(actor), 0.1);
  }

  // ---------------------------------------------------------------- action bodies

  private async doCreate(input: CreateBountyInput, actor: Actor): Promise<CreateBountyResult> {
    const mode = input.mode === "proof" ? 1 : 0;
    const schemes =
      mode === 1 ? (input.schemes ?? []).reduce((mask, id) => mask | (1 << id), 0) : 0;
    const prizeMint = "mint" in input.prize ? input.prize.mint : null;
    const perWinner = input.prize.perWinner;
    const name: InstructionName = prizeMint ? "create_bounty_token" : "create_bounty_sol";
    const params: EventParams = {
      boxSide: input.boxSide,
      maxWinners: input.winners,
      prizePerWinner: perWinner,
      mode,
      schemes,
      asset: prizeMint ?? "SOL",
    };
    const { value, op } = await this.operate(
      "create-bounty",
      actor,
      null,
      params,
      null,
      async (op) => {
        await this.step(
          op,
          "validate-board",
          { boxSide: input.boxSide, cells: input.givens.length },
          () => {
            if (actor.unchecked) return;
            if (mode === 1 && !proofSchemesValid(schemes, input.boxSide))
              precheck("UnsupportedMode", name, "mode-proof");
            const givens = checkGivens(input.boxSide, input.givens);
            if (!givens.ok)
              precheck(
                givens.error,
                name,
                givens.error === "InvalidBoard" ? "board-size" : "givens",
              );
            if (
              !Number.isInteger(input.winners) ||
              input.winners < 1 ||
              input.winners > MAX_WINNERS
            )
              precheck("InvalidWinnerCount", name, "winner-count");
            if (perWinner <= 0n) precheck("InvalidPrize", name, "prize");
            if (perWinner * BigInt(input.winners) > U64_MAX)
              precheck("AmountOverflow", name, "total");
          },
        );
        const schedule = await this.step(
          op,
          "check-schedule",
          { mode },
          () => {
            const s = scheduleFrom(input.schedule, mode, this.clock.unixTimestamp);
            if (!actor.unchecked) {
              // The bounds are checked against the time the transaction should land, a little after now.
              const landing = this.clock.unixTimestamp + 2;
              const safe =
                Number.isSafeInteger(s.commitDeadline) && Number.isSafeInteger(s.revealDeadline);
              const ok =
                mode === 1
                  ? proofScheduleValid(s.revealDeadline, landing)
                  : scheduleValid(s.commitDeadline, s.revealDeadline, landing);
              if (!safe || !ok)
                precheck("InvalidSchedule", name, mode === 1 ? "schedule-proof" : "schedule");
            }
            return s;
          },
          (s) => ({ commitDeadline: s.commitDeadline, revealDeadline: s.revealDeadline }),
        );
        let mint: SimMint | null = null;
        if (prizeMint) {
          mint = await this.step(
            op,
            "check-mint",
            { mint: prizeMint },
            () => {
              const m = this.world.mints.get(prizeMint);
              if (!m) throw new ChainError({ kind: "not-found", what: "mint", address: prizeMint });
              const rejected = REJECTED_MINT_EXTENSIONS as readonly string[];
              if (!actor.unchecked && m.extensions.some((e) => rejected.includes(e)))
                precheck("UnsupportedMintExtension", name, "mint-extensions");
              return m;
            },
            (m) => ({ symbol: m.symbol, program: m.program, decimals: m.decimals }),
          );
        }
        const derived = await this.step(
          op,
          "derive-addresses",
          {},
          async () => {
            const id = input.id ?? randomBountyId();
            const pda = await findBountyAddress(actor.address, id);
            let token: TokenIxAccounts | null = null;
            if (mint) {
              const tokenProgram = tokenProgramOf(mint);
              token = {
                mint: mint.address,
                tokenProgram,
                vault: await findAssociatedTokenAddress(pda.address, tokenProgram, mint.address),
                account: await findAssociatedTokenAddress(
                  actor.address,
                  tokenProgram,
                  mint.address,
                ),
              };
            }
            return { id, address: pda.address, bump: pda.bump, token };
          },
          (d) => ({ bounty: d.address, vault: d.token?.vault ?? null, id: d.id }),
        );
        await this.send(
          op,
          "create-bounty",
          [
            createBountyIx({
              creator: actor.address,
              bounty: derived.address,
              bump: derived.bump,
              id: derived.id,
              boxSide: input.boxSide,
              maxWinners: input.winners,
              mode,
              schemes,
              prizePerWinner: perWinner,
              commitDeadline: schedule.commitDeadline,
              revealDeadline: schedule.revealDeadline,
              cells: input.givens,
              token: derived.token,
            }),
          ],
          { solPrize: prizeMint ? null : perWinner },
        );
        return {
          value: {
            bounty: derived.address,
            id: derived.id,
            commitDeadline: schedule.commitDeadline,
            revealDeadline: schedule.revealDeadline,
          },
          result: {
            bounty: derived.address,
            id: derived.id,
            commitDeadline: schedule.commitDeadline,
            revealDeadline: schedule.revealDeadline,
          },
        };
      },
    );
    return { ...this.result(op), ...value };
  }

  private async storeSolution(
    actor: Actor,
    b: SimBounty,
    solution: Uint8Array,
    commitment: Uint8Array,
  ): Promise<{ readonly storage: "local-storage" | "memory"; readonly undo: () => Promise<void> }> {
    const key = `${b.address}/${actor.address}`;
    if (actor.bot) {
      const previous = this.world.botSolutions.get(key);
      this.world.botSolutions.set(key, toHex(solution));
      return {
        storage: "memory",
        undo: async () => {
          if (previous) this.world.botSolutions.set(key, previous);
          else this.world.botSolutions.delete(key);
        },
      };
    }
    const previous = await this.store.get(b.address, actor.address);
    await this.store.put({
      bounty: b.address,
      solver: actor.address,
      boxSide: b.boxSide,
      solution: new Uint8Array(solution),
      commitment: toHex(commitment),
      storedAt: Date.now(),
    });
    return {
      storage: this.store.kind(),
      undo: async () => {
        if (previous) await this.store.put(previous);
        else await this.store.delete(b.address, actor.address);
      },
    };
  }

  private async doCommit(
    bounty: Address,
    solution: Uint8Array,
    actor: Actor,
  ): Promise<CommitResult> {
    const { value, op } = await this.operate("commit", actor, bounty, {}, null, async (op) => {
      const b = await this.step(
        op,
        "read-accounts",
        { bounty },
        () => this.requireBounty(bounty),
        (b) => ({ mode: b.mode, commitDeadline: b.commitDeadline, commitCount: b.commitCount }),
      );
      if (!actor.unchecked && b.mode !== 0) precheck("UnsupportedMode", "commit", "mode");
      await this.step(op, "validate-solution", { cells: solution.length }, () => {
        if (actor.unchecked) return;
        if (solution.length !== b.cells.length)
          precheck("InvalidSolutionLength", "reveal", "length");
        if (!checkSolution(b.boxSide, b.cells, solution).ok)
          precheck("InvalidSolution", "reveal", "solution");
      });
      const submission = await this.step(
        op,
        "derive-addresses",
        {},
        () => findSubmissionAddress(bounty, actor.address),
        (d) => ({ submission: d.address }),
      );
      const commitment = await this.step(
        op,
        "compute-commitment",
        {},
        () => computeCommitment(bounty, actor.address, solution),
        (c) => ({ commitment: toHex(c) }),
      );
      const stored = await this.step(
        op,
        "store-solution",
        {},
        () => this.storeSolution(actor, b, solution, commitment),
        (s) => ({ storage: s.storage }),
      );
      let tx: TxOutcome;
      try {
        tx = await this.send(op, "commit", [
          commitIx({
            solver: actor.address,
            bounty,
            submission: submission.address,
            bump: submission.bump,
            commitment,
          }),
        ]);
      } catch (error) {
        await stored.undo();
        throw error;
      }
      const seq = tx.results.seq ?? -1;
      return {
        value: { seq, commitment, storage: stored.storage },
        result: { seq, commitment: toHex(commitment) },
      };
    });
    return { ...this.result(op), ...value };
  }

  private async waitForFinalizedClock(op: Op, opens: number): Promise<void> {
    if (this.clock.snapshot().finalizedUnixTimestamp >= opens) return;
    await this.step(
      op,
      "wait-for-finalized-clock",
      { until: opens, finalizedUnixTimestamp: this.clock.snapshot().finalizedUnixTimestamp },
      async (handle) => {
        const startGap = opens - this.clock.snapshot().finalizedUnixTimestamp;
        while (this.clock.snapshot().finalizedUnixTimestamp < opens) {
          if (op.actor.signal?.aborted) throw new ChainError({ kind: "cancelled" });
          await this.clock.waitSlots(1);
          const gap = opens - this.clock.snapshot().finalizedUnixTimestamp;
          this.progress(op, handle, Math.min(1, Math.max(0, 1 - gap / Math.max(1, startGap))));
        }
      },
      () => ({ finalizedUnixTimestamp: this.clock.snapshot().finalizedUnixTimestamp }),
    );
  }

  private async doReveal(
    bounty: Address,
    given: Uint8Array | null,
    actor: Actor,
  ): Promise<RevealResult> {
    const b0 = this.world.bounties.get(bounty);
    const sub0 = this.findSubmission(bounty, actor.address);
    const alsoClaims =
      b0 !== undefined && sub0 !== undefined && b0.mode === 0 && sub0.seq < b0.maxWinners;
    const kind: OperationKind = alsoClaims ? "reveal-and-claim" : "reveal";
    const { value, op } = await this.operate(
      kind,
      actor,
      bounty,
      { seq: sub0?.seq ?? null },
      null,
      async (op) => {
        const { b, sub } = await this.step(
          op,
          "read-accounts",
          { bounty },
          async () => {
            const b = this.requireBounty(bounty);
            const sub = this.findSubmission(bounty, actor.address);
            if (!sub) {
              const { address } = await findSubmissionAddress(bounty, actor.address);
              throw new ChainError({ kind: "not-found", what: "submission", address });
            }
            return { b, sub };
          },
          ({ b, sub }) => ({
            mode: b.mode,
            seq: sub.seq,
            state: sub.state,
            submission: sub.address,
          }),
        );
        if (!actor.unchecked && b.mode !== 0) precheck("UnsupportedMode", "reveal", "mode");
        const solution = await this.step(
          op,
          "load-solution",
          { source: given ? "given" : "stored" },
          async () => {
            if (given) return given;
            const key = `${bounty}/${actor.address}`;
            const botHex = this.world.botSolutions.get(key);
            if (actor.bot && botHex) return fromHex(botHex);
            const stored = actor.bot ? null : await this.store.get(bounty, actor.address);
            if (!stored)
              throw new ChainError({ kind: "solution-missing", bounty, solver: actor.address });
            return stored.solution;
          },
          (s) => ({ bytes: s.length }),
        );
        const hash = await this.step(
          op,
          "compute-commitment",
          {},
          () => computeCommitment(bounty, actor.address, solution),
          (h) => ({ commitment: toHex(h), matches: bytesEqual(h, sub.commitment) }),
        );
        if (!actor.unchecked) {
          await this.step(op, "validate-solution", { cells: solution.length }, () => {
            if (solution.length !== b.cells.length)
              precheck("InvalidSolutionLength", "reveal", "length");
            if (!bytesEqual(hash, sub.commitment))
              precheck("CommitmentMismatch", "reveal", "commitment");
            if (!checkSolution(b.boxSide, b.cells, solution).ok)
              precheck("InvalidSolution", "reveal", "solution");
          });
          const opens = b.commitDeadline + REVEAL_GAP;
          await this.step(op, "check-phase", { opens, closes: b.revealDeadline }, () => {
            if (this.clock.unixTimestamp < opens) precheck("RevealNotOpen", "reveal", "opened");
          });
          await this.waitForFinalizedClock(op, opens);
        }
        const ixs: SimIx[] = [
          revealIx(
            {
              solver: actor.address,
              bounty,
              submission: sub.address,
              solution,
              solutionCommitment: hash,
            },
            b.boxSide,
          ),
        ];
        if (alsoClaims) {
          const token = await this.tokenAccountsFor(b, actor.address);
          if (token && !token.exists) {
            ixs.push(
              createIdempotentIx({
                payer: actor.address,
                account: token.token.account,
                owner: actor.address,
                mint: token.token.mint,
                tokenProgram: token.token.tokenProgram,
              }),
            );
          }
          ixs.push(
            claimIx({
              solver: actor.address,
              bounty,
              submission: sub.address,
              token: token?.token ?? null,
            }),
          );
        }
        const tx = await this.send(op, alsoClaims ? "reveal-and-claim" : "reveal", ixs, {
          solPrize: b.asset === 0 ? b.prizePerWinner : null,
        });
        if (!given || !actor.bot) {
          await this.step(op, "delete-solution", {}, async () => {
            if (actor.bot) this.world.botSolutions.delete(`${bounty}/${actor.address}`);
            else await this.store.delete(bounty, actor.address);
          });
        } else {
          this.world.botSolutions.delete(`${bounty}/${actor.address}`);
        }
        const winner = tx.results.winner ?? false;
        const prize = alsoClaims ? (tx.results.prize ?? null) : null;
        return {
          value: { seq: sub.seq, winner, claimed: alsoClaims, prize },
          result: { seq: sub.seq, winner, claimed: alsoClaims, prize },
        };
      },
    );
    return { ...this.result(op), ...value };
  }

  private async doClaim(bounty: Address, payee: Address, actor: Actor): Promise<ClaimResult> {
    const { value, op } = await this.operate(
      "claim",
      actor,
      bounty,
      { solver: payee },
      null,
      async (op) => {
        const { b, sub } = await this.step(
          op,
          "read-accounts",
          { bounty, solver: payee },
          async () => {
            const b = this.requireBounty(bounty);
            const sub = this.findSubmission(bounty, payee);
            if (!sub) {
              const { address } = await findSubmissionAddress(bounty, payee);
              throw new ChainError({ kind: "not-found", what: "submission", address });
            }
            return { b, sub };
          },
          ({ sub }) => ({ seq: sub.seq, state: sub.state, submission: sub.address }),
        );
        if (!actor.unchecked && b.mode !== 0)
          precheck("UnsupportedMode", b.asset === 0 ? "claim_sol" : "claim_token", "mode");
        const ixs: SimIx[] = [];
        const token = await this.tokenAccountsFor(b, payee);
        if (token && !token.exists) {
          ixs.push(
            createIdempotentIx({
              payer: actor.address,
              account: token.token.account,
              owner: payee,
              mint: token.token.mint,
              tokenProgram: token.token.tokenProgram,
            }),
          );
        }
        ixs.push(
          claimIx({ solver: payee, bounty, submission: sub.address, token: token?.token ?? null }),
        );
        const tx = await this.send(op, "claim", ixs, {
          solPrize: b.asset === 0 ? b.prizePerWinner : null,
        });
        const prize = tx.results.prize ?? 0n;
        const rentReturned = tx.results.rentReturned ?? 0n;
        return {
          value: { solver: payee, prize, rentReturned },
          result: { solver: payee, prize, rentReturned },
        };
      },
    );
    return { ...this.result(op), ...value };
  }

  private async doCloseBounty(bounty: Address, actor: Actor): Promise<CloseBountyResult> {
    const { value, op } = await this.operate(
      "close-bounty",
      actor,
      bounty,
      {},
      null,
      async (op) => {
        const b = await this.step(
          op,
          "read-accounts",
          { bounty },
          () => this.requireBounty(bounty),
          (b) => ({ winnersLen: b.winnersLen, claimed: b.claimed, refunded: b.refunded }),
        );
        const ixs: SimIx[] = [];
        const token = await this.tokenAccountsFor(b, actor.address);
        if (token && !token.exists) {
          const vault = this.world.tokenAccounts.get(b.vault);
          if (vault && vault.amount > 0n) {
            ixs.push(
              createIdempotentIx({
                payer: actor.address,
                account: token.token.account,
                owner: actor.address,
                mint: token.token.mint,
                tokenProgram: token.token.tokenProgram,
              }),
            );
          }
        }
        ixs.push(closeBountyIx({ creator: actor.address, bounty, token: token?.token ?? null }));
        const tx = await this.send(op, "close-bounty", ixs);
        const refunded = tx.results.refunded ?? 0n;
        const closed = tx.results.closed ?? false;
        return { value: { refunded, closed }, result: { refunded, closed } };
      },
    );
    return { ...this.result(op), ...value };
  }

  private async doCloseSubmission(bounty: Address, actor: Actor): Promise<CloseSubmissionResult> {
    const { value, op } = await this.operate(
      "close-submission",
      actor,
      bounty,
      {},
      null,
      async (op) => {
        const found = await this.step(
          op,
          "read-accounts",
          { bounty },
          async () => {
            const sub = this.findSubmission(bounty, actor.address);
            if (sub) return { kind: "submission" as const, address: sub.address };
            const record = this.findRecord(bounty, actor.address);
            if (record) return { kind: "record" as const, address: record.address };
            const { address } = await findSubmissionAddress(bounty, actor.address);
            throw new ChainError({ kind: "not-found", what: "submission", address });
          },
          (f) => ({ account: f.address, kind: f.kind }),
        );
        const tx =
          found.kind === "submission"
            ? await this.send(op, "close-submission", [
                closeSubmissionIx({ solver: actor.address, submission: found.address, bounty }),
              ])
            : await this.send(op, "close-winner-record", [
                closeWinnerRecordIx({ solver: actor.address, record: found.address, bounty }),
              ]);
        const rentReturned = tx.results.rentReturned ?? 0n;
        return { value: { rentReturned }, result: { rentReturned } };
      },
    );
    return { ...this.result(op), ...value };
  }

  private async doProve(
    bounty: Address,
    solution: Uint8Array,
    scheme: number,
    actor: Actor,
    timeScale: number,
  ): Promise<ProveAndSubmitResult> {
    const { value, op } = await this.operate(
      "prove-and-submit",
      actor,
      bounty,
      { scheme },
      scheme,
      async (op) => {
        const b = await this.step(
          op,
          "read-accounts",
          { bounty },
          () => this.requireBounty(bounty),
          (b) => ({
            mode: b.mode,
            schemes: b.schemes,
            winnersLen: b.winnersLen,
            maxWinners: b.maxWinners,
          }),
        );
        const info = schemeById(scheme);
        const chunked = info?.delivery === "chunked";
        const token = b.asset !== 0;
        const ixName: InstructionName = chunked
          ? token
            ? "submit_buffered_proof_token"
            : "submit_buffered_proof_sol"
          : token
            ? "submit_proof_token"
            : "submit_proof_sol";
        if (!info) precheck("SchemeNotAccepted", ixName, "scheme");
        if (!actor.unchecked) {
          if (b.mode !== 1) precheck("UnsupportedMode", ixName, "mode");
          if ((b.schemes & info.bit) === 0) precheck("SchemeNotAccepted", ixName, "scheme");
        }

        // The stub prover's stages, each a local step with placeholder durations (spec 8).
        const prover = createStubProver(info.id, { timeScale });
        const placeholderMs: Record<string, number> = {
          "load-prover": info.stub.loadProverMs,
          "compute-witness": info.stub.witnessMs,
          prove: info.stub.proveMs,
          serialise: info.stub.serialiseMs,
        };
        const stages: { current: StepHandle | null } = { current: null };
        let proof: Uint8Array;
        try {
          proof = await prover.prove(
            { givens: b.cells, solution, wallet: actor.address },
            (stage, fraction) => {
              let handle = stages.current;
              if (!handle || handle.step !== stage) {
                if (handle) this.finishStep(op, handle, true, {});
                handle = this.startStep(
                  op,
                  stage,
                  { scheme: info.id, placeholderMs: (placeholderMs[stage] ?? 0) * timeScale },
                  true,
                );
                stages.current = handle;
              }
              this.progress(op, handle, fraction);
            },
            actor.signal,
          );
          if (stages.current) this.finishStep(op, stages.current, true, {});
        } catch (error) {
          if (stages.current)
            this.finishStep(op, stages.current, false, { error: errorNameOf(error) });
          if (error instanceof StubWitnessError) precheck("InvalidSolution", ixName, null);
          if (error instanceof StubProverCancelled) throw new ChainError({ kind: "cancelled" });
          throw error;
        }
        const chunkBytes = chunked ? info.stub.chunkBytes : 0;
        const chunks = chunked ? Math.ceil(proof.length / chunkBytes) : 0;
        this.emit({
          type: "proof.generated",
          operationId: op.id,
          scheme: info.id,
          bytes: proof.length,
          stub: true,
          delivery: info.delivery,
          chunks,
        });

        const addresses = await this.step(
          op,
          "derive-addresses",
          {},
          async () => ({
            record: (await findWinnerRecordAddress(bounty, actor.address)).address,
            buffer: chunked ? (await findProofBufferAddress(bounty, actor.address)).address : null,
            token: await this.tokenAccountsFor(b, actor.address),
          }),
          (a) => ({ winnerRecord: a.record, proofBuffer: a.buffer }),
        );
        const tokenIx = addresses.token?.token ?? null;
        const createAta =
          addresses.token && !addresses.token.exists
            ? createIdempotentIx({
                payer: actor.address,
                account: addresses.token.token.account,
                owner: actor.address,
                mint: addresses.token.token.mint,
                tokenProgram: addresses.token.token.tokenProgram,
              })
            : null;
        const solPrize = b.asset === 0 ? b.prizePerWinner : null;
        let transactions = 0;
        let prize = 0n;

        if (!chunked) {
          const submit = submitProofIx({
            solver: actor.address,
            bounty,
            record: addresses.record,
            scheme: info.id,
            proof,
            token: tokenIx,
          });
          let ixs: SimIx[] = createAta ? [createAta, submit] : [submit];
          if (
            createAta &&
            transactionSize(actor.address, ixs).sizeBytes + 32 > MAX_TRANSACTION_SIZE
          ) {
            // Too large with the token account creation next to the proof: create it first.
            await this.send(op, "create-token-account", [createAta]);
            transactions += 1;
            ixs = [submit];
          }
          const tx = await this.send(op, "submit-proof", ixs, { solPrize });
          transactions += 1;
          prize = tx.results.prize ?? 0n;
        } else {
          const buffer = addresses.buffer;
          if (!buffer) throw new Error("unreachable");
          const steps = info.stub.verifyTransactions;
          await this.send(op, "open-proof-buffer", [
            openProofBufferIx({
              solver: actor.address,
              bounty,
              buffer,
              record: addresses.record,
              scheme: info.id,
              proofBytes: proof.length,
              chunkBytes,
              verifySteps: steps,
            }),
          ]);
          transactions += 1;
          transactions += await this.step(
            op,
            "upload-proof",
            { chunks, bytes: proof.length, chunkBytes },
            (handle) => this.uploadChunks(op, handle, buffer, proof, chunkBytes),
            (n) => ({ chunks: n }),
          );
          await this.step(op, "verify-proof", { steps }, async (handle) => {
            const units = Math.ceil(info.stub.verifyComputeUnits / steps);
            for (let i = 0; i < steps; i++) {
              const txId = this.nextTxId(op);
              this.emit({
                type: "verify.step",
                operationId: op.id,
                txId,
                buffer,
                index: i,
                total: steps,
                computeUnits: units,
                stage: "sending",
                provisional: true,
              });
              try {
                await this.send(
                  op,
                  "verify-proof-step",
                  [
                    verifyProofStepIx({
                      solver: actor.address,
                      bounty,
                      buffer,
                      step: i,
                      computeUnits: units,
                    }),
                  ],
                  {
                    txId,
                    onProcessed: () =>
                      this.emit({
                        type: "verify.step",
                        operationId: op.id,
                        txId,
                        buffer,
                        index: i,
                        total: steps,
                        computeUnits: units,
                        stage: "passed",
                        provisional: true,
                      }),
                  },
                );
              } catch (error) {
                this.emit({
                  type: "verify.step",
                  operationId: op.id,
                  txId,
                  buffer,
                  index: i,
                  total: steps,
                  computeUnits: units,
                  stage: "failed",
                  provisional: true,
                });
                throw error;
              }
              this.emit({
                type: "verify.step",
                operationId: op.id,
                txId,
                buffer,
                index: i,
                total: steps,
                computeUnits: units,
                stage: "confirmed",
                provisional: true,
              });
              transactions += 1;
              this.progress(op, handle, (i + 1) / steps);
            }
          });
          const finalIxs: SimIx[] = [
            ...(createAta ? [createAta] : []),
            submitBufferedProofIx({
              solver: actor.address,
              bounty,
              record: addresses.record,
              buffer,
              token: tokenIx,
            }),
          ];
          const tx = await this.send(op, "submit-buffered-proof", finalIxs, { solPrize });
          transactions += 1;
          prize = tx.results.prize ?? 0n;
        }
        return {
          value: {
            scheme: info.id,
            proofBytes: proof.length,
            prize,
            transactions,
            provisional: true as const,
          },
          result: { scheme: info.id, proofBytes: proof.length, prize, transactions, stub: true },
        };
      },
    );
    return { ...this.result(op), ...value };
  }

  /** Uploads a proof in chunks, a few transactions in flight at once (plan 2.3). Provisional and illustrative. */
  private async uploadChunks(
    op: Op,
    handle: StepHandle,
    buffer: Address,
    proof: Uint8Array,
    chunkBytes: number,
  ): Promise<number> {
    const total = Math.ceil(proof.length / chunkBytes);
    const chunkEvent = (
      index: number,
      txId: string | null,
      stage: "queued" | "sending" | "written" | "confirmed" | "failed",
    ) =>
      this.emit({
        type: "chunk",
        operationId: op.id,
        txId,
        buffer,
        index,
        total,
        offset: index * chunkBytes,
        bytes: Math.min(chunkBytes, proof.length - index * chunkBytes),
        stage,
        provisional: true,
      });
    for (let i = 0; i < total; i++) chunkEvent(i, null, "queued");
    let next = 0;
    let done = 0;
    let failed = false;
    const worker = async () => {
      while (!failed && next < total) {
        const index = next++;
        const txId = this.nextTxId(op);
        const offset = index * chunkBytes;
        const bytes = proof.subarray(offset, Math.min(proof.length, offset + chunkBytes));
        chunkEvent(index, txId, "sending");
        try {
          await this.send(
            op,
            "write-proof-chunk",
            [writeProofChunkIx({ solver: op.actor.address, buffer, index, offset, bytes })],
            {
              txId,
              onProcessed: () => chunkEvent(index, txId, "written"),
            },
          );
        } catch (error) {
          failed = true;
          chunkEvent(index, txId, "failed");
          throw error;
        }
        chunkEvent(index, txId, "confirmed");
        done += 1;
        this.progress(op, handle, done / total);
      }
    };
    const results = await Promise.allSettled(
      Array.from({ length: Math.min(CHUNK_CONCURRENCY, total) }, () => worker()),
    );
    const rejected = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (rejected) throw rejected.reason;
    return total;
  }

  // ---------------------------------------------------------------- simulation controls

  private demoIdentitySigners(): Signer[] {
    return this.world.identities
      .filter((i) => i.kind === "demo")
      .map((i): Signer => ({ address: i.address, kind: "demo", label: i.label }));
  }

  private async fundStarter(owner: Address): Promise<void> {
    fundLamports(this.world, this.clock, owner, STARTER_LAMPORTS);
    for (const m of this.world.mints.values()) {
      const whole = STARTER_TOKENS[m.symbol];
      if (whole)
        await fundTokens(this.world, this.clock, owner, m, whole * 10n ** BigInt(m.decimals));
    }
    this.persistSoon();
  }

  private async moveClock(seconds: number, reason: "advance" | "jump"): Promise<ChainClock> {
    if (!(seconds > 0)) return this.clock.snapshot();
    await this.operate(
      "move-clock",
      this.testerActor(null),
      null,
      { seconds: Math.ceil(seconds) },
      null,
      async (op) => {
        const from = { slot: this.clock.slot, unixTimestamp: this.clock.unixTimestamp };
        this.clock.advance(Math.ceil(seconds));
        const to = { slot: this.clock.slot, unixTimestamp: this.clock.unixTimestamp };
        this.emit({ type: "clock.moved", operationId: op.id, from, to, reason });
        this.persistSoon();
        return {
          value: null,
          result: { fromSlot: from.slot, toSlot: to.slot, toUnixTimestamp: to.unixTimestamp },
        };
      },
    );
    return this.clock.snapshot();
  }

  private makeControls(): SimulationControls {
    return {
      storageKey: WORLD_STORAGE_KEY,
      demoSigners: () => this.demoIdentitySigners(),
      addDemoSigner: async (label) => {
        const address = await newKeyAddress();
        const count = this.world.identities.filter((i) => i.kind === "demo").length;
        const name = label ?? `Demo key ${count + 1}`;
        this.world.identities.push({ address, label: name, kind: "demo" });
        await this.fundStarter(address);
        return { address, kind: "demo", label: name };
      },
      adoptWallet: async (address, label) => {
        const existing = this.world.identities.find((i) => i.address === address);
        if (!existing) {
          this.world.identities.push({
            address,
            label: label ?? "Connected wallet",
            kind: "wallet",
          });
          await this.fundStarter(address);
        }
        return { address, kind: "wallet", label: label ?? existing?.label ?? "Connected wallet" };
      },
      airdrop: async (owner, lamports = 2n * LAMPORTS_PER_SOL) => {
        const { faucet } = seedHandles(this.world);
        const { op } = await this.operate(
          "airdrop",
          this.testerActor(owner),
          null,
          { owner, lamports },
          null,
          async (op) => {
            await this.send(op, "airdrop", [airdropIx({ faucet, to: owner, lamports })], {
              feePayer: faucet,
              signerKind: "simulated",
              computeBudget: false,
            });
            return { value: null, result: { owner, lamports } };
          },
        );
        return this.result(op);
      },
      mintTestTokens: async (owner, mintAddress, amount) => {
        const mint = this.world.mints.get(mintAddress);
        if (!mint) throw new ChainError({ kind: "not-found", what: "mint", address: mintAddress });
        const units = amount ?? 1_000n * 10n ** BigInt(mint.decimals);
        const { issuer } = seedHandles(this.world);
        const { op } = await this.operate(
          "mint-test-tokens",
          this.testerActor(owner),
          null,
          { owner, mint: mintAddress, amount: units },
          null,
          async (op) => {
            const tokenProgram = tokenProgramOf(mint);
            const account = await findAssociatedTokenAddress(owner, tokenProgram, mint.address);
            await this.send(
              op,
              "mint-test-tokens",
              [
                createIdempotentIx({
                  payer: issuer,
                  account,
                  owner,
                  mint: mint.address,
                  tokenProgram,
                }),
                mintToIx({ authority: issuer, mint: mint.address, account, amount: units }),
              ],
              { feePayer: issuer, signerKind: "simulated" },
            );
            return { value: null, result: { owner, mint: mintAddress, amount: units } };
          },
        );
        return this.result(op);
      },
      getSpeed: () => this.clock.getSpeed(),
      setSpeed: (speed) => this.clock.setSpeed(speed),
      isPaused: () => this.clock.isPaused(),
      setPaused: (paused) => this.clock.setPaused(paused),
      advanceClock: (seconds) => this.moveClock(seconds, "advance"),
      jumpTo: async (bounty, target: ClockTarget) => {
        const b = this.world.bounties.get(bounty) ?? this.world.closedBounties.get(bounty);
        if (!b) throw new ChainError({ kind: "not-found", what: "bounty", address: bounty });
        const time =
          target === "commit-deadline"
            ? b.commitDeadline
            : target === "reveal-opens"
              ? b.commitDeadline + REVEAL_GAP
              : b.revealDeadline;
        // One second past the target on the finalized clock, so a reveal can go at once (7.2).
        const required = time + 1 + Math.ceil((FINALITY_SLOTS * SLOT_MS) / 1000);
        return this.moveClock(required - this.clock.unixTimestamp, "jump");
      },
      getFaults: () => this.faults,
      setFaults: (faults) => {
        this.faults = { ...this.faults, ...faults };
      },
      botsEnabled: () => this.world.botsEnabled,
      setBotsEnabled: (enabled) => {
        this.world.botsEnabled = enabled;
        if (enabled) this.bots.start();
        else this.bots.stop();
        this.persistSoon();
      },
      reset: async () => {
        const bots = this.world.botsEnabled;
        this.bots.stop();
        this.clock.stop();
        await this.store.clear();
        deleteWorld();
        restoreWorld(this.world, emptyWorld(0, Date.now()));
        await seedWorld(this.world, this.clock);
        this.world.botsEnabled = bots;
        this.log.clear();
        this.faults = DEFAULT_FAULTS;
        await this.operate("reset", this.testerActor(null), null, {}, null, async () => ({
          value: null,
          result: {},
        }));
        this.persistNow();
        if (!this.disposed) {
          this.clock.start();
          if (bots) this.bots.start();
        }
      },
    };
  }

  /** Starts the clock and, if enabled, the simulated actors. */
  start(bots: boolean): void {
    this.clock.start();
    if (bots && this.world.botsEnabled) this.bots.start();
  }

  dispose(): void {
    this.disposed = true;
    this.bots.stop();
    this.clock.stop();
    this.unsubscribeClock();
    this.persistNow();
  }
}

/** Loads the persisted world or seeds a new one, and returns the running simulation. */
export async function createSimulatedGateway(
  options: SimulatedGatewayOptions = {},
): Promise<SimulatedGateway> {
  const persist = options.persist ?? true;
  const loaded = persist ? loadWorld() : null;
  const world = loaded ?? emptyWorld(0, Date.now());
  const clock = new SimClock(world);
  if (!loaded) {
    await seedWorld(world, clock);
  } else {
    // The simulated chain kept time while the page was closed.
    const elapsed = (Date.now() - world.savedAt) / 1000;
    if (elapsed >= 1) clock.advance(Math.floor(elapsed));
  }
  if (options.bots !== undefined) world.botsEnabled = options.bots;
  const gateway = new SimulatedGateway(world, clock, options);
  gateway.persistNow();
  if (options.autoStart ?? true) gateway.start(world.botsEnabled);
  return gateway;
}
