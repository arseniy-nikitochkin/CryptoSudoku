/**
 * The simulated `ChainGateway` (spec 8 "Before the SDK exists"): an
 * in-browser model of the program that drives every screen until the SDK
 * (M7) and the devnet deployment (M8) exist. It follows the checks of 5.3,
 * the timing of 5.4 and the errors of 5.7, never touches a network, and
 * marks everything it returns and emits as simulated.
 *
 * It acts for a connected wallet's address without asking the wallet to
 * sign, or for a key made in the browser (spec 8). Proof mode follows 15.10
 * with stub provers and a stub verifier (spec 8 "Proof mode").
 *
 * Several tabs share the persisted world, its clock included (spec 8). A
 * tab runs each transaction on the latest saved world and saves the result in
 * the same step, under a Web Lock the other tabs wait for, so transactions
 * apply one at a time and none is lost or reuses a sequence number. Every
 * other save takes the same lock. A tab also adopts a world another tab saved
 * as soon as it hears of it (a `storage` event). Only the tab holding another
 * Web Lock runs the simulated actors. Without Web Locks the lock holds within
 * the page only, and each landing still reads, applies and saves in one
 * synchronous step; a save the browser refuses is the one case in which a
 * transaction can be lost to another tab's world.
 *
 * Stored solutions follow the rule on `ChainGateway`: entries keyed by
 * commitment and the bounty's `created_slot`, one commit at a time per bounty
 * and signer across tabs, a failed commit removes only the entry it wrote and
 * only when the world does not hold its commitment, and an entry goes only
 * once one of the conditions of spec 8 holds on finalized state.
 */

import type { Address } from "@solana/kit";
import { markMemoryHeld } from "../../lib/memoryHeld.ts";
import { checkGivens, checkSolution } from "../../sudoku/rules.ts";
import {
  type DerivedAddress,
  findAssociatedTokenAddress,
  findBountyAddress,
  findProofUploadAddress,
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
  CommitOptions,
  CommitResult,
  CreateBountyInput,
  CreateBountyResult,
  ExternalChange,
  FaultSettings,
  ProveAndSubmitResult,
  RevealResult,
  SimulationControls,
} from "../gateway.ts";
import { withLock, withLockIfFree } from "../locks.ts";
import {
  type ErrorName,
  type InstructionName,
  MAX_ACCOUNT_GROWTH,
  MAX_TRANSACTION_SIZE,
  MAX_WINNERS,
  PROOF_UPLOAD_HEADER_SIZE,
  REVEAL_GAP,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "../program.ts";
import { provingSignal } from "../proving-signal.ts";
import { sameBoard } from "../same-board.ts";
import { scheduleFrom } from "../schedule.ts";
import { schemeById } from "../schemes.ts";
import {
  createBrowserSolutionStore,
  probeStorage,
  type SolutionIdentity,
  type SolutionStore,
  type StoredSolution,
} from "../solution-store.ts";
import {
  bountyPhase,
  computeBountyStatus,
  computeSolverStatus,
  type SolverStatusInput,
} from "../status.ts";
import {
  type Asset,
  type AssetKind,
  type Balances,
  type BountyStatus,
  type BountyView,
  type ChainClock,
  disallowedMintExtensions,
  KNOWN_MODES,
  type ProofUploadAccount,
  type Signer,
  SOL,
  type SolutionStorageKind,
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
  closeProofUploadIx,
  closeSubmissionIx,
  closeWinnerRecordIx,
  commitIx,
  createBountyIx,
  createIdempotentIx,
  mintToIx,
  proofScheduleValid,
  proofSchemeValid,
  resizeProofUploadIx,
  revealIx,
  scheduleValid,
  submitProofIx,
  submitUploadedProofIx,
  type TokenIxAccounts,
  U64_MAX,
  writeProofUploadIx,
} from "./instructions.ts";
import {
  fundLamports,
  fundTokensTo,
  newKeyAddress,
  randomBountyId,
  STARTER_LAMPORTS,
  STARTER_TOKENS,
  seedHandles,
  seedWorld,
} from "./seed.ts";
import { createStubProver, StubProverCancelled, StubWitnessError } from "./stub-prover.ts";
import {
  type AppliedTransaction,
  type LandingStep,
  type PipelineHost,
  sendTransaction,
  type TxOutcome,
  transactionSize,
} from "./transactions.ts";
import {
  APPLIED_SIGNATURES_KEPT,
  deleteWorld,
  emptyWorld,
  loadWorld,
  parseWorld,
  readWorldText,
  restoreWorld,
  type SimBounty,
  type SimMint,
  type SimProofUpload,
  type SimSubmission,
  type SimWinnerRecord,
  saveWorld,
  WORLD_STORAGE_KEY,
  type WorldState,
} from "./world.ts";

export { SCHEDULE_ALLOWANCE_SECONDS } from "../schedule.ts";
/** Chunk uploads in flight at once (plan 2.3 "a few at a time"). */
export const CHUNK_CONCURRENCY = 4;

/** The Web Lock held by the one tab that runs the simulated actors. */
const BOTS_LOCK = "sudoku-bounty/sim/bots";
/** The Web Lock under which a tab reads, changes and saves the shared world (spec 8). */
const WORLD_LOCK = "sudoku-bounty/sim/world";
/** Newest applied signatures compared to tell whether another tab's world has transactions this one lacks. */
const COMPARED_SIGNATURES = 128;
/** Slots between sweeps of the stored solutions. */
const SWEEP_SLOTS = 25;

/**
 * Options of the simulated gateway's actions: the shared `ActionOptions` and
 * the simulation's testing aids, which no other gateway offers.
 */
export interface SimulatedActionOptions extends ActionOptions {
  /**
   * A testing aid: skip the client's early checks (7.2 "Early failure") and
   * the RPC preflight, so the transaction lands and the program's own checks
   * decide, fee paid. Not on `ActionOptions`: on a real network an unchecked
   * reveal would publish a solution before it is safe (6, row 3).
   */
  readonly unchecked?: boolean;
}

/** Options of `createSimulatedGateway`. */
export interface SimulatedGatewayOptions {
  /** Keep the world in `localStorage` (default true; memory only when storage is missing). */
  readonly persist?: boolean;
  /**
   * A private chain that the page does not depend on, as the walkthrough's: what it keeps in
   * memory does not stop the page from reloading itself after a deploy (spec 8).
   */
  readonly isolated?: boolean;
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

/** Resolves as `promise` does, or rejects with "cancelled" as soon as `signal` aborts, even while the clock is paused. */
function orCancelled<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new ChainError({ kind: "cancelled" }));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new ChainError({ kind: "cancelled" }));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** What `storeSolution` stored, and how to take it back after a failed commit. */
interface CommitStorage {
  readonly storage: SolutionStorageKind;
  /** False when an entry with this identity was stored before this commit: it is kept whatever happens. */
  readonly created: boolean;
  /** Removes the entry this commit wrote, when the rule of `ChainGateway` allows it. */
  readonly undo: () => Promise<void>;
}

/** A stored solution as a sweep sees it: a user's entry with its identity, or a simulated solver's. */
interface SweptEntry {
  readonly bounty: Address;
  readonly solver: Address;
  /** Null for a simulated solver's entry, which is one per bounty and solver. */
  readonly id: SolutionIdentity | null;
}

/** An `AbortSignal` that aborts when either of two does, and a function that unhooks it from both. */
function linkSignals(
  first: AbortSignal,
  second: AbortSignal | undefined,
): { readonly signal: AbortSignal; readonly release: () => void } {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (first.aborted || second?.aborted) controller.abort();
  first.addEventListener("abort", abort, { once: true });
  second?.addEventListener("abort", abort, { once: true });
  return {
    signal: controller.signal,
    release: () => {
      first.removeEventListener("abort", abort);
      second?.removeEventListener("abort", abort);
    },
  };
}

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
  private readonly isolated: boolean;
  private readonly proverTimeScale: number;
  private readonly bots: SimBots;
  private readonly host: PipelineHost;
  private readonly unsubscribeClock: Unsubscribe;
  private faults: FaultSettings = DEFAULT_FAULTS;
  private eventSeq = 0;
  private opSeq = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  /** Aborted by `dispose`: every action still running settles as cancelled. */
  private readonly disposal = new AbortController();

  /** This tab, as the `writer` of the worlds it saves. */
  private readonly tabId = `tab-${randomId()}${randomId()}`;
  /** The world text this tab last wrote or adopted. */
  private lastWorldText: string | null = null;
  /** Local `Date.now()` of this tab's last save. */
  private lastWriteAt = 0;
  private readonly changes = createEmitter<ExternalChange>();
  private removeStorageListener: (() => void) | null = null;

  /** The tail of each (bounty, signer) queue: operations on one bounty by one signer run one at a time. */
  private readonly lanes = new Map<string, Promise<void>>();
  /** The slot at which a sweep first found a stored solution unusable, by `sweptKey`. */
  private readonly unusableSince = new Map<string, number>();
  /** Deletions queued by a sweep and not yet run. */
  private readonly pendingDeletions = new Set<string>();
  private sweeping = false;
  private lastClockSlot: number;

  /** True in the tab that runs the simulated actors. */
  private botsLeader = false;
  /** True once `start` or `setBotsEnabled` asked for the simulated actors. */
  private botsRequested = false;
  private botLock: AbortController | null = null;
  private releaseBotLock: (() => void) | null = null;

  constructor(world: WorldState, clock: SimClock, options: SimulatedGatewayOptions) {
    this.world = world;
    this.clock = clock;
    this.persist = options.persist ?? true;
    this.isolated = options.isolated ?? false;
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
      sync: () => this.syncAndRepair(),
      land: (step) => this.land(step),
    };
    this.lastClockSlot = clock.slot;
    this.unsubscribeClock = clock.subscribe((c) => {
      // Sweeps run on the clock's own ticks, never on a jump, so an action taken right after a jump finds its solution.
      const ticked = c.slot === this.lastClockSlot + 1;
      this.lastClockSlot = c.slot;
      if (c.slot % SWEEP_SLOTS === 0) {
        this.persistSoon();
        if (ticked) void this.sweepStoredSolutions();
      }
    });
    this.simulation = this.makeControls();
    if (this.persist) this.listenToOtherTabs();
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

  // ---------------------------------------------------------------- persistence and other tabs

  /**
   * Runs `change` on the latest saved world and saves the result in the same
   * step, under the lock the tabs share (spec 8). Without persistence it runs
   * `change` at once. Without Web Locks the step runs at once and
   * synchronously, so a caller in this page sees its effect as soon as this
   * returns.
   */
  private inWorld<T>(change: () => T): Promise<T> {
    if (!this.persist) {
      try {
        return Promise.resolve(change());
      } catch (error) {
        return Promise.reject(error);
      }
    }
    return withLock(WORLD_LOCK, () => {
      this.syncFromStorage();
      const value = change();
      this.writeWorld();
      return value;
    });
  }

  /** Saves the world now, after adopting what another tab saved since this tab last looked. */
  persistNow(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.persist) return;
    this.inWorld(() => undefined).catch((error: unknown) =>
      console.error("saving the simulated world failed", error),
    );
  }

  private persistSoon(): void {
    if (!this.persist || this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.persistNow(), 250);
  }

  /** Writes this tab's world. Called only under the world's lock (`inWorld`), or by `reset` under it. */
  private writeWorld(): void {
    if (!this.persist) return;
    this.world.revision += 1;
    this.world.writer = this.tabId;
    const text = saveWorld(this.world);
    if (text !== null) {
      this.lastWorldText = text;
      this.lastWriteAt = this.world.savedAt;
    }
  }

  private listenToOtherTabs(): void {
    if (typeof window === "undefined") return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === WORLD_STORAGE_KEY || event.key === null) this.syncAndRepair();
    };
    window.addEventListener("storage", onStorage);
    this.removeStorageListener = () => window.removeEventListener("storage", onStorage);
  }

  subscribeChanges(listener: (change: ExternalChange) => void): Unsubscribe {
    return this.changes.subscribe(listener);
  }

  /**
   * A transaction lands (`PipelineHost.land`): it runs on the latest saved
   * world, and is recorded and saved in the same step, under the lock.
   */
  private land<T>(step: LandingStep<T>): Promise<T> {
    return this.inWorld(() => {
      const { applied, value } = step();
      if (applied) this.recordApplied(applied.signature);
      return value;
    });
  }

  private recordApplied(signature: string): void {
    this.world.applied.push(signature);
    if (this.world.applied.length > APPLIED_SIGNATURES_KEPT)
      this.world.applied.splice(0, this.world.applied.length - APPLIED_SIGNATURES_KEPT);
  }

  /**
   * Adopts the world another tab saved, when it holds transactions this
   * tab's world lacks, or a reset. Chain time only moves forward. Writes
   * nothing: returns true when the saved world lacks something of this tab's
   * and should be written again.
   */
  private syncFromStorage(): boolean {
    if (!this.persist) return false;
    const text = readWorldText();
    if (text === null || text === this.lastWorldText) return false;
    const incoming = parseWorld(text);
    // Unreadable, or saved by another version: this tab's world replaces it.
    if (!incoming) return true;
    this.lastWorldText = text;
    if (incoming.seededAt !== this.world.seededAt) {
      // A world from before the last reset is replaced; a newer reset is adopted.
      if (incoming.seededAt < this.world.seededAt) return true;
      this.adoptReset(incoming);
      return false;
    }
    const mine = new Set(this.world.applied);
    const theirs = new Set(incoming.applied);
    const news = incoming.applied.slice(-COMPARED_SIGNATURES).some((s) => !mine.has(s));
    const lacking = this.world.applied.slice(-COMPARED_SIGNATURES).some((s) => !theirs.has(s));
    // A setting saved after this tab's last save is the newer one.
    const botsEnabled =
      incoming.savedAt >= this.lastWriteAt ? incoming.botsEnabled : this.world.botsEnabled;
    if (!news) {
      this.world.botsEnabled = botsEnabled;
      this.mergeIdentities(incoming.identities);
      this.clock.catchUp(incoming.slot, incoming.unixMs);
      this.updateBots();
      return lacking;
    }
    if (lacking) {
      // Every landing reads and saves under the lock, so only a save the browser refused gets here.
      console.warn(
        "another tab's simulated world lacks a transaction of this tab whose save failed; it is lost",
      );
    }
    const slot = this.world.slot;
    const unixMs = this.world.unixMs;
    const identities = this.world.identities;
    const botSolutions = this.world.botSolutions;
    restoreWorld(this.world, incoming);
    this.world.slot = slot;
    this.world.unixMs = unixMs;
    this.world.botsEnabled = botsEnabled;
    this.mergeIdentities(identities);
    // The simulated actors run in one tab, whose memory of their solutions is the current one.
    if (this.botsLeader) this.world.botSolutions = new Map(botSolutions);
    this.clock.catchUp(incoming.slot, incoming.unixMs);
    this.updateBots();
    this.changes.emit({ source: "other-tab", accounts: null });
    return false;
  }

  /** Adopts what another tab saved, and saves this tab's world again when the saved one lacks some of it. */
  private syncAndRepair(): void {
    if (this.syncFromStorage()) this.persistNow();
  }

  private mergeIdentities(identities: readonly WorldState["identities"][number][]): void {
    for (const identity of identities)
      if (!this.world.identities.some((i) => i.address === identity.address))
        this.world.identities.push({ ...identity });
  }

  /** Another tab reset the simulation: its new world replaces this one. */
  private adoptReset(incoming: WorldState): void {
    restoreWorld(this.world, incoming);
    this.clock.setTime(this.world.slot, this.world.unixMs);
    this.unusableSince.clear();
    this.lastClockSlot = this.clock.slot;
    this.updateBots();
    this.changes.emit({ source: "other-tab", accounts: null });
  }

  /**
   * Asks for the bots lock: only the tab holding it runs the simulated
   * actors, so they act once however many tabs are open. Without Web Locks,
   * or without persistence, this tab runs them.
   */
  private claimBots(): void {
    if (this.botsLeader || this.botLock) return;
    const locks: LockManager | undefined =
      this.persist && typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (!locks) {
      this.botsLeader = true;
      return;
    }
    const controller = new AbortController();
    this.botLock = controller;
    locks
      .request(
        BOTS_LOCK,
        { signal: controller.signal },
        () =>
          new Promise<void>((release) => {
            this.releaseBotLock = release;
            this.botsLeader = true;
            this.updateBots();
          }),
      )
      .catch(() => {
        // Aborted by `dispose` before it was granted.
      });
  }

  private updateBots(): void {
    if (!this.disposed && this.botsRequested && this.botsLeader && this.world.botsEnabled)
      this.bots.start();
    else this.bots.stop();
  }

  // ---------------------------------------------------------------- operations

  private actorFrom(options: SimulatedActionOptions): Actor {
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
    // Disposing the gateway cancels the action as its own signal would (`ChainGateway.dispose`).
    const link = linkSignals(this.disposal.signal, actor.signal);
    const acting: Actor = { ...actor, signal: link.signal };
    const op: Op = {
      id: `op-${++this.opSeq}-${randomId()}`,
      actor: acting,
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
    // Operations on one bounty by one signer run one at a time (`ChainGateway`).
    const lane = bounty !== null && actor.role !== "tester" ? `${bounty}/${actor.address}` : null;
    try {
      if (acting.signal?.aborted) throw new ChainError({ kind: "cancelled" });
      // The unit of the amounts in the result. Kept from the start: a close removes the bounty.
      const target = bounty === null ? undefined : this.world.bounties.get(bounty);
      const mint = target && target.asset !== 0 ? this.world.mints.get(target.mint) : undefined;
      const assetFacts: EventParams = !target
        ? {}
        : target.asset === 0
          ? { asset: "SOL", decimals: 9 }
          : { asset: target.mint, decimals: mint?.decimals ?? null };
      const { value, result } = lane
        ? await this.inLane(lane, acting.signal, () => body(op))
        : await body(op);
      this.emit({
        type: "operation.finished",
        operationId: op.id,
        kind,
        outcome: "succeeded",
        error: null,
        result: { ...result, ...assetFacts },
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
    } finally {
      link.release();
    }
  }

  /**
   * Runs `fn` once every earlier task queued under `key` has finished, in
   * call order. The wait ends early, with "cancelled", if `signal` aborts; a
   * task cancelled while it waits still holds its place, so the task after it
   * waits for every task before it.
   */
  private async inLane<V>(
    key: string,
    signal: AbortSignal | undefined,
    fn: () => Promise<V>,
  ): Promise<V> {
    const previous = this.lanes.get(key) ?? Promise.resolve();
    let release = () => {};
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The tail settles once this task and every task before it have finished.
    const tail = previous.then(() => done);
    this.lanes.set(key, tail);
    try {
      await orCancelled(previous, signal);
      return await fn();
    } finally {
      release();
      // The lane goes only once its tail has settled and nothing was queued behind it meanwhile.
      void tail.then(() => {
        if (this.lanes.get(key) === tail) this.lanes.delete(key);
      });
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

  private findUpload(bounty: Address, solver: Address): SimProofUpload | undefined {
    for (const u of this.world.proofUploads.values())
      if (u.bounty === bounty && u.solver === solver) return u;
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

  /**
   * Other bounties with this board that still take solutions: commit-reveal
   * ones in their commit phase, and proof-mode ones still taking proofs (spec
   * 8). Only a commit-reveal bounty's reveal makes the solution public, so
   * for any other bounty this is empty.
   */
  private sameBoardInCommit(b: SimBounty): Address[] {
    if (b.mode !== 0) return [];
    const now = this.clock.unixTimestamp;
    const out: Address[] = [];
    for (const other of this.world.bounties.values()) {
      if (other.address === b.address) continue;
      const open =
        other.mode === 0
          ? now < other.commitDeadline
          : other.mode === 1 &&
            now < other.revealDeadline &&
            !other.refunded &&
            other.winnersLen < other.maxWinners;
      if (open && sameBoard(b, other)) out.push(other.address);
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
    if (b.mode === 1) {
      // Proof mode has no sequence numbers: each winner has a record and was paid as it won (15.10).
      return this.world.payouts
        .filter((p) => p.bounty === b.address && p.bountyCreatedSlot === b.createdSlot)
        .map(
          (p, index): WinnerEntry => ({
            seq: index,
            solver: p.solver,
            paid: true,
            claimableNow: false,
          }),
        );
    }
    return b.winners.map((seq): WinnerEntry => {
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

  /** Null when no bounty is at the address; a mode this client does not know is refused (7.2, REVIEW 8). */
  async getBounty(bounty: Address): Promise<BountyView | null> {
    const clock = this.clock.snapshot();
    const live = this.world.bounties.get(bounty);
    const b = live ?? this.world.closedBounties.get(bounty);
    if (!b) return null;
    if (!KNOWN_MODES_SET.has(b.mode))
      throw new ChainError({ kind: "unsupported-mode", bounty, mode: b.mode });
    return this.view(b, live !== undefined, clock);
  }

  async getBountyStatus(bounty: Address): Promise<BountyStatus | null> {
    return (await this.getBounty(bounty))?.status ?? null;
  }

  /**
   * The solution kept for the solver's reveal, as `computeSolverStatus`
   * compares it with the submission: the entry that matches the submission's
   * commitment and `bounty_created_slot`, else the newest entry, which then
   * shows as not matching.
   */
  private async storedSolutionOf(
    bounty: Address,
    solver: Address,
    sub: SimSubmission | null,
  ): Promise<SolverStatusInput["storedSolution"]> {
    const botHex = this.world.botSolutions.get(`${bounty}/${solver}`);
    if (botHex !== undefined) {
      const commitment = await computeCommitment(bounty, solver, fromHex(botHex));
      return { commitment: toHex(commitment), storage: "memory" };
    }
    const id = sub ? this.identityOfSubmission(sub) : null;
    const entry =
      (id ? await this.store.get(bounty, solver, id) : null) ??
      (await this.store.get(bounty, solver));
    if (!entry) return null;
    const own: SolutionIdentity = {
      commitment: entry.commitment,
      bountyCreatedSlot: entry.bountyCreatedSlot ?? null,
    };
    const storage = (await this.store.where(bounty, solver, own)) ?? this.store.kind();
    return {
      commitment: entry.commitment,
      bountyCreatedSlot: entry.bountyCreatedSlot ?? null,
      storage,
    };
  }

  /** The identity of the stored entry a submission's reveal needs (spec 8 "Stored solutions"). */
  private identityOfSubmission(sub: SimSubmission): SolutionIdentity {
    return { commitment: toHex(sub.commitment), bountyCreatedSlot: sub.bountyCreatedSlot };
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
      storedSolution: await this.storedSolutionOf(bounty, solver, sub),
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
      const b = this.world.bounties.get(bounty) ?? this.world.closedBounties.get(bounty);
      if (b && !KNOWN_MODES_SET.has(b.mode)) continue;
      const status = await this.getSolverStatus(bounty, solver);
      if (status) out.push(status);
    }
    return out;
  }

  async listProofUploads(solver: Address): Promise<readonly ProofUploadAccount[]> {
    return [...this.world.proofUploads.values()]
      .filter((u) => u.solver === solver)
      .map((u) => ({
        address: u.address,
        bounty: u.bounty,
        solver: u.solver,
        proofBytes: u.proofBytes,
        lamports: this.world.lamports.get(u.address) ?? 0n,
      }));
  }

  // ---------------------------------------------------------------- ChainGateway: actions

  createBounty(
    input: CreateBountyInput,
    options: SimulatedActionOptions,
  ): Promise<CreateBountyResult> {
    return this.doCreate(input, this.actorFrom(options));
  }

  async commit(
    input: {
      readonly bounty: Address;
      readonly solution: Uint8Array;
      readonly replaces?: Uint8Array | null;
    },
    options: SimulatedActionOptions & CommitOptions,
  ): Promise<CommitResult> {
    const actor = this.actorFrom(options);
    // Asked before the lock is taken and before the operation starts, so that an answer that never
    // comes holds up nothing, and a cancelled question leaves no operation in the activity view
    // (as on devnet). The question is about this call's own account, bounty and solution.
    if (options.onStorage) {
      try {
        await options.onStorage(probeStorage());
      } catch {
        throw new ChainError({ kind: "cancelled" });
      }
      if (options.signal?.aborted) throw new ChainError({ kind: "cancelled" });
    }
    // One commit at a time per bounty and signer, across this browser's tabs: refused, never queued (spec 8).
    return withLockIfFree(
      this.commitLockName(input.bounty, actor.address),
      async () => {
        // The walkthrough's private chain keeps nothing the page depends on.
        if (actor.bot || this.isolated)
          return this.doCommit(input.bounty, input.solution, actor, input.replaces);
        // Whatever the outcome, the solution may now be kept in memory only (spec 8 "After a deploy").
        try {
          const result = await this.doCommit(input.bounty, input.solution, actor, input.replaces);
          if (result.storage === "memory") markMemoryHeld();
          return result;
        } finally {
          if (probeStorage() === "memory") markMemoryHeld();
        }
      },
      () => new ChainError({ kind: "commit-pending", bounty: input.bounty, solver: actor.address }),
    );
  }

  /**
   * The lock a commit holds from the start of the action until it is
   * confirmed, failed or expired. The persisted simulation shares it with the
   * other tabs; a private one (the walkthrough, tests) keeps its own.
   */
  private commitLockName(bounty: Address, solver: Address): string {
    const chain = this.persist ? "simulation" : `private-${this.tabId}`;
    return `sudoku-bounty/commit/${chain}/${bounty}/${solver}`;
  }

  reveal(
    input: { readonly bounty: Address; readonly solution?: Uint8Array },
    options: SimulatedActionOptions,
  ): Promise<RevealResult> {
    return this.doReveal(input.bounty, input.solution ?? null, this.actorFrom(options));
  }

  claim(
    input: { readonly bounty: Address; readonly solver?: Address },
    options: SimulatedActionOptions,
  ): Promise<ClaimResult> {
    return this.doClaim(
      input.bounty,
      input.solver ?? options.signer.address,
      this.actorFrom(options),
    );
  }

  closeBounty(
    input: { readonly bounty: Address },
    options: SimulatedActionOptions,
  ): Promise<CloseBountyResult> {
    return this.doCloseBounty(input.bounty, this.actorFrom(options));
  }

  closeSubmission(
    input: { readonly bounty: Address },
    options: SimulatedActionOptions,
  ): Promise<CloseSubmissionResult> {
    return this.doCloseSubmission(input.bounty, this.actorFrom(options));
  }

  proveAndSubmit(
    input: { readonly bounty: Address; readonly solution: Uint8Array },
    options: SimulatedActionOptions,
  ): Promise<ProveAndSubmitResult> {
    return this.doProve(
      input.bounty,
      input.solution,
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

  proveAs(actor: BotActor, bounty: Address, solution: Uint8Array): Promise<unknown> {
    return this.doProve(bounty, solution, this.botActor(actor), 0.1);
  }

  // ---------------------------------------------------------------- action bodies

  private async doCreate(input: CreateBountyInput, actor: Actor): Promise<CreateBountyResult> {
    const mode = input.mode === "proof" ? 1 : 0;
    const scheme = input.scheme ?? 0;
    const prizeMint = "mint" in input.prize ? input.prize.mint : null;
    const perWinner = input.prize.perWinner;
    const name: InstructionName = prizeMint ? "create_bounty_token" : "create_bounty_sol";
    const params: EventParams = {
      boxSide: input.boxSide,
      maxWinners: input.winners,
      prizePerWinner: perWinner,
      mode,
      scheme,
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
            // The checks of 5.3 and 15.10 that depend on the arguments, in the program's order.
            if (mode === 0 && scheme !== 0) precheck("UnsupportedMode", name, "mode");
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
            if (mode === 1 && !proofSchemeValid(scheme, input.boxSide))
              precheck("UnsupportedScheme", name, "scheme");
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
                  ? proofScheduleValid(s.commitDeadline, s.revealDeadline, landing)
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
              // The program accepts only the extensions it knows (5.6); so does this check.
              if (!actor.unchecked && disallowedMintExtensions(m.extensions).length > 0)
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
              scheme,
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

  /**
   * Stores the solution before the commit is sent (7.2, 8 "Stored
   * solutions"), under its identity: the commitment and the bounty's
   * `created_slot`. It never touches an entry with another identity. The
   * returned `undo` follows the rule of `ChainGateway`: it removes the entry
   * only when this commit wrote it and the world does not hold its
   * commitment on this bounty instance. Simulated solvers keep one solution
   * per bounty in the world instead.
   */
  private async storeSolution(
    actor: Actor,
    b: SimBounty,
    solution: Uint8Array,
    commitment: Uint8Array,
  ): Promise<CommitStorage> {
    const heldByChain = () => {
      const sub = this.findSubmission(b.address, actor.address);
      return (
        sub !== undefined &&
        sub.bountyCreatedSlot === b.createdSlot &&
        bytesEqual(sub.commitment, commitment)
      );
    };
    if (actor.bot) {
      const key = `${b.address}/${actor.address}`;
      const previous = this.world.botSolutions.get(key);
      const own = toHex(solution);
      this.world.botSolutions.set(key, own);
      return {
        storage: "memory",
        created: previous !== own,
        undo: async () => {
          if (this.world.botSolutions.get(key) !== own || heldByChain()) return;
          if (previous !== undefined) this.world.botSolutions.set(key, previous);
          else this.world.botSolutions.delete(key);
        },
      };
    }
    const id: SolutionIdentity = {
      commitment: toHex(commitment),
      bountyCreatedSlot: b.createdSlot,
    };
    const entry: StoredSolution = {
      bounty: b.address,
      solver: actor.address,
      boxSide: b.boxSide,
      solution: new Uint8Array(solution),
      commitment: id.commitment,
      bountyCreatedSlot: b.createdSlot,
      storedAt: Date.now(),
    };
    const put = await this.store.put(entry);
    return {
      storage: put.storage,
      created: put.created,
      undo: async () => {
        // The commit lock is held: no other commit with this commitment, which binds bounty and solver, is pending.
        if (!put.created || heldByChain()) return;
        await this.store.delete(b.address, actor.address, id);
      },
    };
  }

  /** The solver's Submission in state Committed on this bounty instance, or null: what the guard counts (spec 8). */
  private committedSubmission(b: SimBounty, solver: Address): SimSubmission | null {
    const sub = this.findSubmission(b.address, solver);
    return sub && sub.state === 1 && sub.bountyCreatedSlot === b.createdSlot ? sub : null;
  }

  private async doCommit(
    bounty: Address,
    solution: Uint8Array,
    actor: Actor,
    replaces?: Uint8Array | null,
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
      // The app's own check before a commit, which the program cannot make (5.3 commit takes only a hash).
      await this.step(op, "validate-solution", { cells: solution.length }, () => {
        if (actor.unchecked) return;
        if (solution.length !== b.cells.length) precheck("InvalidSolutionLength", null, "length");
        if (!checkSolution(b.boxSide, b.cells, solution).ok)
          precheck("InvalidSolution", null, "solution");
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
      // The guard on committing again (spec 8), a check of the client's: `unchecked` skips it.
      const guard = actor.unchecked
        ? null
        : await this.step(
            op,
            "check-earlier-commit",
            {},
            () => {
              // Another tab may have committed since this tab last read the saved world.
              this.syncAndRepair();
              const current = this.committedSubmission(
                this.world.bounties.get(bounty) ?? b,
                actor.address,
              );
              if (current === null) return { earlier: "none" as const, same: null };
              if (bytesEqual(current.commitment, commitment))
                return { earlier: "same" as const, same: current };
              // Replacing a commitment needs the solver's confirmation of that very one.
              // An omitted `replaces` is refused like null.
              if (replaces == null || !bytesEqual(current.commitment, replaces))
                throw new ChainError({
                  kind: "submission-changed",
                  bounty,
                  solver: actor.address,
                  commitment: toHex(current.commitment),
                });
              return { earlier: "replaced" as const, same: null };
            },
            (g) => ({ earlier: g.earlier }),
          );
      const earlier = guard?.same ?? null;
      const stored = await this.step(
        op,
        "store-solution",
        { alreadyCommitted: earlier !== null },
        () => this.storeSolution(actor, b, solution, commitment),
        (s) => ({ storage: s.storage, created: s.created, alreadyCommitted: earlier !== null }),
      );
      if (earlier) {
        // The same commitment is on chain already: nothing is sent.
        return {
          value: {
            seq: earlier.seq,
            commitment,
            storage: stored.storage,
            alreadyCommitted: true,
          },
          result: { seq: earlier.seq, commitment: toHex(commitment), alreadyCommitted: true },
        };
      }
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
        // The simulated chain is the world, so whether this commit landed is known: a cancelled
        // or dropped send never lands later, and a landed failure changed nothing. `undo` still
        // keeps the entry if the world holds its commitment or the entry was there before.
        await stored.undo();
        throw error;
      }
      const seq = tx.results.seq ?? -1;
      return {
        value: { seq, commitment, storage: stored.storage, alreadyCommitted: false },
        result: { seq, commitment: toHex(commitment), alreadyCommitted: false },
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
          // Raced against the signal: while the clock is paused no slot comes, and cancel must still work.
          await orCancelled(this.clock.waitSlots(1), op.actor.signal);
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
        const opens = b.commitDeadline + REVEAL_GAP;
        if (!actor.unchecked) {
          // The window first, both ends of it, as the program checks it first (5.3).
          await this.step(op, "check-phase", { opens, closes: b.revealDeadline }, () => {
            if (this.clock.unixTimestamp < opens) precheck("RevealNotOpen", "reveal", "opened");
            if (this.clock.unixTimestamp >= b.revealDeadline || b.refunded)
              precheck("RevealClosed", "reveal", "not-closed");
          });
        }
        const solution = await this.step(
          op,
          "load-solution",
          { source: given ? "given" : "stored" },
          async () => {
            if (given) return given;
            const key = `${bounty}/${actor.address}`;
            const botHex = this.world.botSolutions.get(key);
            if (actor.bot && botHex) return fromHex(botHex);
            // The entry that matches the Submission's commitment and bounty_created_slot (spec 8).
            // Reveals open after the commit deadline, past which the Submission cannot change,
            // so the state read here is the finalized one.
            const stored = actor.bot
              ? null
              : await this.store.get(bounty, actor.address, this.identityOfSubmission(sub));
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
          if (this.clock.snapshot().finalizedUnixTimestamp < opens) {
            await this.waitForFinalizedClock(op, opens);
            // The wait can outlast the window, or the creator can refund meanwhile (5.3).
            await this.step(
              op,
              "check-phase",
              { opens, closes: b.revealDeadline, again: true },
              () => {
                const current = this.world.bounties.get(bounty);
                if (
                  !current ||
                  this.clock.unixTimestamp >= current.revealDeadline ||
                  current.refunded
                )
                  precheck("RevealClosed", "reveal", "not-closed");
              },
            );
          }
        }
        // The simulated program hashes the revealed solution itself (5.4, 5.5).
        const ixs: SimIx[] = [
          revealIx({ solver: actor.address, bounty, submission: sub.address, solution }, b.boxSide),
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
        this.checkOnceFinalized(tx.finalized, bounty, actor);
        const winner = tx.results.winner ?? false;
        const prize = alsoClaims ? (tx.results.prize ?? null) : null;
        return {
          // The simulation always sends the reveal; a winner not paid with it claims later.
          value: {
            seq: sub.seq,
            winner,
            claimed: alsoClaims,
            prize,
            notSent: null,
            claimDue: winner && !alsoClaims,
          },
          result: { seq: sub.seq, winner, claimed: alsoClaims, prize },
        };
      },
    );
    return { ...this.result(op), ...value };
  }

  // ---------------------------------------------------------------- deleting stored solutions

  private sweptKey(entry: SweptEntry): string {
    const pair = `${entry.bounty}/${entry.solver}`;
    return entry.id
      ? `${pair}/${entry.id.commitment}/${entry.id.bountyCreatedSlot ?? "-"}`
      : `bot:${pair}`;
  }

  /**
   * True when one of the conditions of spec 8 ("Stored solutions") holds for
   * the entry, on the world as this tab holds it and the finalized clock:
   * - no Bounty exists at the entry's bounty address, or its `created_slot`
   *   differs from the entry's;
   * - the Bounty's `refunded` is set;
   * - the finalized clock is at or after `reveal_deadline`;
   * - the finalized clock is at or after `commit_deadline`, and the solver's
   *   Submission is not Committed with the entry's commitment and slot.
   * An entry stored by an earlier version of the app has no slot; it counts
   * as of the bounty instance now at its address, as the reveal reads it. A
   * simulated solver's entry is compared by state and slot only.
   */
  private storedSolutionUnusable(entry: SweptEntry): boolean {
    const b = this.world.bounties.get(entry.bounty);
    if (!b) return true;
    const slot = entry.id ? (entry.id.bountyCreatedSlot ?? b.createdSlot) : b.createdSlot;
    if (slot !== b.createdSlot) return true;
    if (b.refunded) return true;
    const finalized = this.clock.snapshot().finalizedUnixTimestamp;
    if (finalized >= b.revealDeadline) return true;
    if (finalized < b.commitDeadline) return false;
    const sub = this.findSubmission(entry.bounty, entry.solver);
    const holds =
      sub !== undefined &&
      sub.state === 1 &&
      sub.bountyCreatedSlot === slot &&
      (entry.id === null || toHex(sub.commitment) === entry.id.commitment);
    return !holds;
  }

  /** The stored entries of `(bounty, solver)` as a sweep sees them. */
  private async sweptEntriesOf(
    bounty: Address,
    solver: Address,
    bot: boolean,
  ): Promise<SweptEntry[]> {
    if (bot)
      return this.world.botSolutions.has(`${bounty}/${solver}`)
        ? [{ bounty, solver, id: null }]
        : [];
    return (await this.store.entries(bounty, solver)).map((entry) => ({
      bounty,
      solver,
      id: { commitment: entry.commitment, bountyCreatedSlot: entry.bountyCreatedSlot ?? null },
    }));
  }

  /**
   * Once the reveal or `close_submission` whose transaction landed with
   * `finalized` is finalized, checks the signer's entries on that bounty
   * against the conditions of `storedSolutionUnusable` and deletes those that
   * meet one, queued behind the signer's operations on that bounty. The rule
   * is the sweep's; only the moment differs: the state that change made is
   * finalized now, so no further wait is needed, and an entry goes soon after
   * its reveal rather than at a later sweep.
   */
  private checkOnceFinalized(finalized: Promise<void>, bounty: Address, actor: Actor): void {
    finalized
      .then(() =>
        this.inLane(`${bounty}/${actor.address}`, undefined, async () => {
          if (this.disposed) return;
          for (const entry of await this.sweptEntriesOf(bounty, actor.address, actor.bot))
            if (this.storedSolutionUnusable(entry)) await this.deleteStoredSolution(entry);
        }),
      )
      .catch((error: unknown) => {
        // A disposed simulation never finalizes it: nothing to check.
        if (!(error instanceof ChainError && error.detail.kind === "cancelled"))
          console.error("deleting a stored solution failed", error);
      });
  }

  private async deleteStoredSolution(entry: SweptEntry): Promise<void> {
    if (entry.id) await this.store.delete(entry.bounty, entry.solver, entry.id);
    else this.world.botSolutions.delete(`${entry.bounty}/${entry.solver}`);
    this.unusableSince.delete(this.sweptKey(entry));
  }

  /**
   * Deletes the stored solutions that can no longer be used, of this
   * browser's keys and wallets and of the simulated solvers, under the
   * conditions of `storedSolutionUnusable`. Those must hold on finalized
   * state (spec 8); the simulated chain has no forks, so the state a sweep
   * reads becomes finalized FINALITY_SLOTS slots later. An entry therefore
   * goes on the first sweep at least FINALITY_SLOTS slots after a sweep first
   * found it unusable, if it still is, and the deletion is queued behind the
   * signer's operations on that bounty.
   */
  private async sweepStoredSolutions(): Promise<void> {
    if (this.sweeping || this.disposed) return;
    this.sweeping = true;
    try {
      const entries: SweptEntry[] = [];
      for (const key of this.world.botSolutions.keys()) {
        const [bounty, solver] = key.split("/");
        if (bounty && solver)
          entries.push({ bounty: bounty as Address, solver: solver as Address, id: null });
      }
      for (const identity of this.world.identities) {
        if (identity.kind !== "demo" && identity.kind !== "wallet") continue;
        for (const entry of await this.store.list(identity.address))
          entries.push({
            bounty: entry.bounty,
            solver: identity.address,
            id: {
              commitment: entry.commitment,
              bountyCreatedSlot: entry.bountyCreatedSlot ?? null,
            },
          });
      }
      const finalizedSlot = this.clock.snapshot().finalizedSlot;
      const present = new Set<string>();
      for (const entry of entries) {
        const key = this.sweptKey(entry);
        present.add(key);
        if (!this.storedSolutionUnusable(entry)) {
          this.unusableSince.delete(key);
          continue;
        }
        const since = this.unusableSince.get(key);
        if (since === undefined) {
          this.unusableSince.set(key, this.clock.slot);
          continue;
        }
        if (finalizedSlot < since || this.pendingDeletions.has(key)) continue;
        this.pendingDeletions.add(key);
        void this.inLane(`${entry.bounty}/${entry.solver}`, undefined, async () => {
          if (this.disposed) return;
          // Judged again on the latest saved world, which holds what other tabs did.
          this.syncAndRepair();
          if (this.storedSolutionUnusable(entry)) await this.deleteStoredSolution(entry);
        })
          .catch((error: unknown) => console.error("deleting a stored solution failed", error))
          .finally(() => this.pendingDeletions.delete(key));
      }
      for (const key of [...this.unusableSince.keys()])
        if (!present.has(key)) this.unusableSince.delete(key);
    } catch (error) {
      console.error("sweeping stored solutions failed", error);
    } finally {
      this.sweeping = false;
    }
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
            // A proof upload first, at any time; the others once their bounty is done (7.5).
            const upload = this.findUpload(bounty, actor.address);
            if (upload) return { kind: "upload" as const, address: upload.address };
            const sub = this.findSubmission(bounty, actor.address);
            if (sub) return { kind: "submission" as const, address: sub.address };
            const record = this.findRecord(bounty, actor.address);
            if (record) return { kind: "record" as const, address: record.address };
            const { address } = await findSubmissionAddress(bounty, actor.address);
            throw new ChainError({ kind: "not-found", what: "submission", address });
          },
          (f) => ({ account: f.address, kind: f.kind }),
        );
        const tx = await this.send(
          op,
          found.kind === "upload"
            ? "close-proof-upload"
            : found.kind === "submission"
              ? "close-submission"
              : "close-winner-record",
          [
            found.kind === "upload"
              ? closeProofUploadIx({ solver: actor.address, upload: found.address })
              : found.kind === "submission"
                ? closeSubmissionIx({ solver: actor.address, submission: found.address, bounty })
                : closeWinnerRecordIx({ solver: actor.address, record: found.address, bounty }),
          ],
        );
        if (found.kind === "submission") this.checkOnceFinalized(tx.finalized, bounty, actor);
        const rentReturned = tx.results.rentReturned ?? 0n;
        const closed: CloseSubmissionResult["closed"] =
          found.kind === "upload"
            ? "proof-upload"
            : found.kind === "submission"
              ? "submission"
              : "winner-record";
        return { value: { closed, rentReturned }, result: { closed, rentReturned } };
      },
    );
    return { ...this.result(op), ...value };
  }

  private async doProve(
    bounty: Address,
    solution: Uint8Array,
    actor: Actor,
    timeScale: number,
  ): Promise<ProveAndSubmitResult> {
    const proving = provingSignal(actor.signal);
    // The bounty names the scheme; the instruction takes none (15.2).
    const named = this.world.bounties.get(bounty)?.scheme ?? null;
    const { value, op } = await this.operate(
      "prove-and-submit",
      { ...actor, signal: proving.signal },
      bounty,
      named === null ? {} : { scheme: named },
      named,
      async (op) => {
        const b = await this.step(
          op,
          "read-accounts",
          { bounty },
          () => this.requireBounty(bounty),
          (b) => ({
            mode: b.mode,
            scheme: b.scheme,
            winnersLen: b.winnersLen,
            maxWinners: b.maxWinners,
          }),
        );
        const info = schemeById(b.scheme);
        const chunked = info?.delivery === "chunked";
        const token = b.asset !== 0;
        const ixName: InstructionName = chunked
          ? token
            ? "submit_uploaded_proof_token"
            : "submit_uploaded_proof_sol"
          : token
            ? "submit_proof_token"
            : "submit_proof_sol";
        // What `solve` refuses before proving, in its order (7.5 step 1), with the errors the
        // program would give. A scheme without a stub cannot be proved even unchecked.
        if (!actor.unchecked) {
          const now = this.clock.unixTimestamp;
          if (b.mode !== 1) precheck("UnsupportedMode", ixName, "mode");
          const record = this.findRecord(bounty, actor.address);
          if (record && record.bountyCreatedSlot === b.createdSlot)
            precheck("AlreadyWon", ixName, "one-per-wallet");
          if (now >= b.revealDeadline || b.refunded) precheck("BountyExpired", ixName, "open");
          if (b.winnersLen >= b.maxWinners) precheck("BountyFull", ixName, "free-slot");
        }
        if (!info?.boxSides.includes(b.boxSide)) precheck("UnsupportedScheme", ixName, "scheme");
        // The board is checked before proving starts (spec 8, 5.5).
        await this.step(op, "validate-solution", { cells: solution.length }, () => {
          if (actor.unchecked) return;
          if (solution.length !== b.cells.length) precheck("InvalidSolutionLength", null, "length");
          if (!checkSolution(b.boxSide, b.cells, solution).ok)
            precheck("InvalidSolution", null, "solution");
        });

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
        const provingStarted = performance.now();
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
            op.actor.signal,
          );
          if (stages.current) this.finishStep(op, stages.current, true, {});
        } catch (error) {
          if (stages.current)
            this.finishStep(op, stages.current, false, { error: errorNameOf(error) });
          if (error instanceof StubWitnessError) precheck("InvalidSolution", ixName, null);
          if (error instanceof StubProverCancelled) throw new ChainError({ kind: "cancelled" });
          throw error;
        }
        const provingMs = Math.round(performance.now() - provingStarted);
        if (op.actor.signal?.aborted) throw new ChainError({ kind: "cancelled" });
        proving.proved();
        const chunkBytes = chunked ? info.stub.chunkBytes : 0;
        const chunks = chunked ? Math.ceil(proof.length / chunkBytes) : 0;
        this.emit({
          type: "proof.generated",
          operationId: op.id,
          scheme: info.id,
          bytes: proof.length,
          stub: true,
          provingMs,
          delivery: info.delivery,
          chunks,
        });

        const addresses = await this.step(
          op,
          "derive-addresses",
          {},
          async () => {
            const record = await findWinnerRecordAddress(bounty, actor.address);
            return {
              record: record.address,
              recordBump: record.bump,
              upload: chunked ? await findProofUploadAddress(bounty, actor.address) : null,
              token: await this.tokenAccountsFor(b, actor.address),
            };
          },
          (a) => ({ winnerRecord: a.record, proofUpload: a.upload?.address ?? null }),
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
        let computeUnits: number | null = null;

        if (!chunked) {
          const submit = submitProofIx({
            solver: actor.address,
            bounty,
            record: addresses.record,
            recordBump: addresses.recordBump,
            proof,
            token: tokenIx,
            cost: { scheme: b.scheme, boxSide: b.boxSide },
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
          computeUnits = tx.computeUnits;
        } else {
          const upload = addresses.upload;
          if (!upload) throw new Error("unreachable");
          const sent = await this.viaUpload(
            op,
            bounty,
            upload,
            proof,
            chunkBytes,
            [
              ...(createAta ? [createAta] : []),
              submitUploadedProofIx({
                solver: actor.address,
                bounty,
                record: addresses.record,
                recordBump: addresses.recordBump,
                upload: upload.address,
                token: tokenIx,
              }),
              closeProofUploadIx({ solver: actor.address, upload: upload.address }),
            ],
            solPrize,
          );
          transactions += sent.transactions;
          prize = sent.tx.results.prize ?? 0n;
          computeUnits = sent.tx.computeUnits;
        }
        return {
          value: {
            scheme: info.id,
            proofBytes: proof.length,
            provingMs,
            prize,
            transactions,
            computeUnits,
            alreadyWon: false,
            stub: true,
          },
          result: {
            scheme: info.id,
            proofBytes: proof.length,
            provingMs,
            prize,
            transactions,
            computeUnits,
            stub: true,
          },
        };
      },
    );
    return { ...this.result(op), ...value };
  }

  /**
   * Opens the upload, writes the proof and lands `submit` (7.5 steps 1 to 3).
   * A run that fails closes its upload, as the SDK does, unless it was cancelled.
   */
  private async viaUpload(
    op: Op,
    bounty: Address,
    upload: DerivedAddress,
    proof: Uint8Array,
    chunkBytes: number,
    submit: SimIx[],
    solPrize: bigint | null,
  ) {
    const solver = op.actor.address;
    let submitting = false;
    /** The upload exists: this run opened it, or an earlier one left it. */
    let opened = false;
    try {
      let transactions = 1;
      if (this.findUpload(bounty, solver)?.proofBytes !== proof.length) {
        const resize = resizeProofUploadIx({
          solver,
          bounty,
          upload: upload.address,
          uploadBump: upload.bump,
          length: proof.length,
        });
        // As many as the size takes, 10,240 bytes each (15.10).
        const times = Math.ceil((PROOF_UPLOAD_HEADER_SIZE + proof.length) / MAX_ACCOUNT_GROWTH);
        await this.send(op, "open-proof-upload", new Array<SimIx>(times).fill(resize));
        transactions += 1;
      }
      opened = true;
      transactions += await this.step(
        op,
        "upload-proof",
        {
          chunks: Math.ceil(proof.length / chunkBytes),
          bytes: proof.length,
          chunkBytes,
        },
        (handle) => this.uploadChunks(op, handle, upload.address, proof, chunkBytes),
        (n) => ({ chunks: n }),
      );
      submitting = true;
      return { tx: await this.send(op, "submit-proof", submit, { solPrize }), transactions };
    } catch (error) {
      if (!op.actor.signal?.aborted && this.findUpload(bounty, solver)) {
        await this.send(op, "close-proof-upload", [
          closeProofUploadIx({ solver, upload: upload.address }),
        ]).catch(() => {
          // The upload stays; `closeSubmission` can close it later.
        });
      }
      // The proof had an upload and did not win: the error says what became of the deposit.
      if (error instanceof ChainError && opened) {
        const { detail } = error;
        const upload = this.findUpload(bounty, solver) ? "left" : "closed";
        const submitSent =
          submitting && (detail.kind === "expired" || ("landed" in detail && detail.landed));
        throw new ChainError({ ...detail, upload, ...(submitSent ? { submitSent } : {}) });
      }
      throw error;
    }
  }

  /** Writes a proof to its upload, a few transactions in flight at once. */
  private async uploadChunks(
    op: Op,
    handle: StepHandle,
    upload: Address,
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
        upload,
        index,
        total,
        offset: index * chunkBytes,
        bytes: Math.min(chunkBytes, proof.length - index * chunkBytes),
        stage,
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
            "write-proof-upload",
            [writeProofUploadIx({ solver: op.actor.address, upload, offset, bytes })],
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
      .map(
        (i): Signer => ({
          address: i.address,
          kind: "demo",
          label: i.label,
          network: "simulation",
        }),
      );
  }

  private async fundStarter(owner: Address): Promise<void> {
    // The token accounts are derived first, so that the step under the world's lock is synchronous.
    const accounts = new Map<Address, Address>();
    for (const m of this.world.mints.values())
      if (STARTER_TOKENS[m.symbol])
        accounts.set(
          m.address,
          await findAssociatedTokenAddress(owner, tokenProgramOf(m), m.address),
        );
    // Applied and recorded like landed transactions, so another tab's world gets them too.
    await this.inWorld(() => {
      const applied = (transaction: AppliedTransaction) =>
        this.recordApplied(transaction.signature);
      fundLamports(this.world, this.clock, owner, STARTER_LAMPORTS, applied);
      for (const m of this.world.mints.values()) {
        const whole = STARTER_TOKENS[m.symbol];
        const account = accounts.get(m.address);
        if (whole && account)
          fundTokensTo(
            this.world,
            this.clock,
            owner,
            m,
            account,
            whole * 10n ** BigInt(m.decimals),
            applied,
          );
      }
    });
  }

  /** Moves the clock forward by `secondsFrom()`, read on the latest saved clock, under the world's lock. */
  private async moveClock(
    secondsFrom: () => number,
    reason: "advance" | "jump",
  ): Promise<ChainClock> {
    const seconds = secondsFrom();
    if (!(seconds > 0)) return this.clock.snapshot();
    await this.operate(
      "move-clock",
      this.testerActor(null),
      null,
      { seconds: Math.ceil(seconds) },
      null,
      async (op) => {
        const { from, to } = await this.inWorld(() => {
          const from = { slot: this.clock.slot, unixTimestamp: this.clock.unixTimestamp };
          const by = secondsFrom();
          if (by > 0) this.clock.advance(Math.ceil(by));
          const to = { slot: this.clock.slot, unixTimestamp: this.clock.unixTimestamp };
          return { from, to };
        });
        this.emit({ type: "clock.moved", operationId: op.id, from, to, reason });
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
        return { address, kind: "demo", label: name, network: "simulation" };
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
        return {
          address,
          kind: "wallet",
          label: label ?? existing?.label ?? "Connected wallet",
          network: "simulation",
        };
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
      advanceClock: (seconds) => {
        // Measured from where the clock stood when asked, even if another tab moved it meanwhile.
        const target = this.clock.unixTimestamp + seconds;
        return this.moveClock(() => target - this.clock.unixTimestamp, "advance");
      },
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
        return this.moveClock(() => required - this.clock.unixTimestamp, "jump");
      },
      getFaults: () => this.faults,
      setFaults: (faults) => {
        this.faults = { ...this.faults, ...faults };
      },
      botsEnabled: () => this.world.botsEnabled,
      setBotsEnabled: (enabled) => {
        this.world.botsEnabled = enabled;
        if (enabled) {
          this.botsRequested = true;
          this.claimBots();
        }
        this.updateBots();
        if (!this.persist) return;
        // Set again on the latest saved world, under the lock: a save another tab made
        // while this one waited for the lock does not undo the setting.
        this.inWorld(() => {
          this.world.botsEnabled = enabled;
        }).then(
          () => this.updateBots(),
          (error: unknown) => console.error("saving the simulated world failed", error),
        );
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
        this.unusableSince.clear();
        this.lastClockSlot = this.clock.slot;
        await this.operate("reset", this.testerActor(null), null, {}, null, async () => ({
          value: null,
          result: {},
        }));
        // Written without adopting, under the world's lock: the new world replaces every tab's.
        if (this.persist) await withLock(WORLD_LOCK, () => this.writeWorld());
        if (!this.disposed) {
          this.clock.start();
          this.updateBots();
        }
      },
    };
  }

  /** Starts the clock and, if enabled, the simulated actors (in the one tab that runs them). */
  start(bots: boolean): void {
    this.clock.start();
    if (bots) this.botsRequested = true;
    this.claimBots();
    this.updateBots();
    void this.sweepStoredSolutions();
  }

  /** Stops the clock, the simulated actors and the listeners; actions still running settle as cancelled. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposal.abort();
    this.bots.stop();
    this.clock.dispose();
    this.unsubscribeClock();
    this.removeStorageListener?.();
    this.botLock?.abort();
    this.releaseBotLock?.();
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
