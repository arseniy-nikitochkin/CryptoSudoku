/**
 * The devnet `ChainGateway` (spec 8 "Devnet"): an adapter over the
 * TypeScript SDK, at the SDK's program address.
 *
 * Nothing is read from the program, signed or sent until the endpoint's
 * genesis hash is devnet's: every read and action waits for that check, and so
 * does every request of the transport the SDK is given. The app's own reads,
 * the chain's clock and SOL balances, go through Kit's RPC client: the Clock
 * sysvar at confirmed and at finalized commitment, polled only while something
 * listens and the page is visible; `getClock` answers from the last reading
 * while it is fresh, so that screens which read the clock before each query do
 * not each cost a request.
 *
 * The modules: `session.ts` (SDK clients, store, records), `reads.ts` (the
 * shared cached reads and the refresh rule), `views.ts` (the SDK's status as
 * the app's views), `actions.ts` (actions, locks, records), `progress.ts`
 * (progress reports as events), `error-map.ts` (errors), `signer.ts` (the
 * demo key's check), `tokens.ts` (mints), `transport.ts` (the wrapped
 * transport).
 */

import type { Address, Commitment, Signature } from "@solana/kit";
import type { Scheduler, SolutionProver, Transport } from "@sudoku-bounty/sdk";
import { ChainError } from "../errors.ts";
import {
  type ChainEvent,
  type ChainEventInput,
  createEmitter,
  EventLog,
  type Unsubscribe,
} from "../events.ts";
import type {
  ActionOptions,
  BountyFilter,
  ChainGateway,
  ClaimResult,
  CloseBountyResult,
  CloseSubmissionResult,
  CommitOptions,
  CommitResult,
  CreateBountyInput,
  CreateBountyOptions,
  CreateBountyResult,
  ExternalChange,
  ProveAndSubmitResult,
  RevealResult,
} from "../gateway.ts";
import {
  type Asset,
  type Balances,
  type BountyStatus,
  type BountyView,
  type ChainClock,
  type ProofUploadAccount,
  SOL,
  type SolverStatus,
  type TokenAsset,
} from "../types.ts";
import { DevnetActions } from "./actions.ts";
import { checkEndpoint, type EndpointCluster } from "./cluster.ts";
import { type ErrorContext, toChainError } from "./error-map.ts";
import { DevnetReads } from "./reads.ts";
import {
  type ClockReading,
  type DevnetPreviewRpc,
  getPreviewRpc,
  getSdkRpc,
  readBalance,
  readClockSysvar,
  readComputeUnits,
  readSignal,
  toReadError,
} from "./rpc.ts";
import { DevnetSession, defaultSession } from "./session.ts";
import { Tokens, WELL_KNOWN_DEVNET_MINTS } from "./tokens.ts";

/** Solana's target slot time, used until two readings give a measured one. */
const DEFAULT_MS_PER_SLOT = 400;

/** Options of {@link createDevnetGateway}. */
export interface DevnetGatewayOptions {
  /** The RPC client of the app's own reads. Defaults to the one for the configured endpoint (`RPC_URL`). */
  readonly rpc?: DevnetPreviewRpc;
  /** How often the clock is read while something listens to it, in ms. Default 5,000. */
  readonly clockPollMs?: number;
  /** `getClock` answers from a reading younger than this, in ms. Default 2,000. */
  readonly clockFreshMs?: number;
  /** A read that has not answered after this long fails with "timeout", in ms. Default 15,000. */
  readonly readTimeoutMs?: number;
  /** Says which cluster the endpoint serves. Defaults to reading its genesis hash (`checkEndpoint`). */
  readonly checkEndpoint?: () => Promise<EndpointCluster>;
  /** Reads the Clock sysvar. Defaults to `rpc`. */
  readonly readClock?: (commitment: Commitment, signal: AbortSignal) => Promise<ClockReading>;
  /** Reads a SOL balance at confirmed commitment. Defaults to `rpc`. */
  readonly readBalance?: (owner: Address, signal: AbortSignal) => Promise<bigint>;
  /**
   * Reads the compute units a landed transaction used. Defaults to the
   * configured endpoint with the default session, and to no read (null)
   * with a session of the options.
   */
  readonly readComputeUnits?: (signature: Signature, signal: AbortSignal) => Promise<number | null>;
  /**
   * The SDK's network, timers, storage (null: memory only) and program
   * address. When none of these nor `checkEndpoint` is given, the gateway uses
   * the session over the configured endpoint, kept for the page's life.
   */
  readonly transport?: Transport;
  readonly scheduler?: Scheduler;
  readonly storage?: Storage | null;
  readonly programAddress?: Address;
  /** The provers of proof mode. Default: one per scheme of the app, loaded on the first proof (`provers.ts`). */
  readonly provers?: readonly SolutionProver[];
}

function notDevnet(cluster: EndpointCluster): ChainError {
  return new ChainError({
    kind: "network",
    reason: "rpc-error",
    raw: `The RPC endpoint is not devnet: its genesis hash is ${cluster.genesisHash}.`,
    txId: null,
    mayHaveLanded: false,
  });
}

/** The gate of the default session: the configured endpoint is devnet. */
async function configuredEndpointIsDevnet(): Promise<void> {
  const cluster = await checkEndpoint(getPreviewRpc());
  if (!cluster.devnet) throw notDevnet(cluster);
}

/** The devnet gateway over the SDK. */
export class DevnetGateway implements ChainGateway {
  readonly network = "devnet" as const;
  readonly simulated = false;
  readonly available = true;
  readonly simulation = null;

  private readonly emitter = createEmitter<ChainEvent>();
  private readonly log = new EventLog<ChainEvent>();
  private readonly clockPollMs: number;
  private readonly clockFreshMs: number;
  private readonly readTimeoutMs: number;
  private readonly checkEndpoint: () => Promise<EndpointCluster>;
  private readonly readClockAt: (
    commitment: Commitment,
    signal: AbortSignal,
  ) => Promise<ClockReading>;
  private readonly readBalanceOf: (owner: Address, signal: AbortSignal) => Promise<bigint>;
  private readonly abort = new AbortController();
  private readonly clockListeners = new Set<(clock: ChainClock) => void>();
  private readonly changeListeners = new Set<(change: ExternalChange) => void>();
  private readonly session: DevnetSession;
  private readonly tokens: Tokens;
  private readonly reads: DevnetReads;
  private readonly actions: DevnetActions;
  private disposed = false;
  private used = false;
  private seq = 0;
  private latest: ChainClock | null = null;
  private reading: Promise<ChainClock> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private msPerSlot = DEFAULT_MS_PER_SLOT;

  constructor(options: DevnetGatewayOptions = {}) {
    const rpc = options.rpc ?? getPreviewRpc();
    this.clockPollMs = options.clockPollMs ?? 5_000;
    this.clockFreshMs = options.clockFreshMs ?? 2_000;
    this.readTimeoutMs = options.readTimeoutMs ?? 15_000;
    this.checkEndpoint = options.checkEndpoint ?? (() => checkEndpoint(rpc));
    this.readClockAt =
      options.readClock ?? ((commitment, signal) => readClockSysvar(rpc, commitment, signal));
    this.readBalanceOf =
      options.readBalance ?? ((owner, signal) => readBalance(rpc, owner, signal));
    const own =
      options.transport !== undefined ||
      options.scheduler !== undefined ||
      options.storage !== undefined ||
      options.programAddress !== undefined ||
      options.provers !== undefined ||
      options.checkEndpoint !== undefined;
    this.session = own
      ? new DevnetSession({
          gate: () => this.assertDevnet(),
          ...(options.transport ? { transport: options.transport } : {}),
          ...(options.scheduler ? { scheduler: options.scheduler } : {}),
          ...(options.storage !== undefined ? { storage: options.storage } : {}),
          ...(options.programAddress ? { programAddress: options.programAddress } : {}),
          ...(options.provers ? { provers: options.provers } : {}),
        })
      : defaultSession(configuredEndpointIsDevnet);
    this.tokens = new Tokens(() => this.session.reader);
    this.reads = new DevnetReads({
      session: this.session,
      tokens: this.tokens,
      gate: () => this.use(),
      clock: () => this.getClock(),
      mapError: (error, bounty, solver) => this.readError(error, bounty, solver),
      emitChange: (change) => {
        for (const listener of [...this.changeListeners]) listener(change);
      },
      shouldPoll: () => this.changeListeners.size > 0 && this.visible(),
    });
    this.actions = new DevnetActions({
      session: this.session,
      reads: this.reads,
      tokens: this.tokens,
      signal: this.abort.signal,
      gate: () => this.use(),
      emit: (event) => this.emit(event),
      latestSlot: () => this.latest?.slot ?? 0,
      readComputeUnits:
        options.readComputeUnits ??
        (own
          ? async () => null
          : async (signature, signal) => {
              await this.assertDevnet();
              return readComputeUnits(
                getSdkRpc(),
                signature,
                readSignal(this.readTimeoutMs, signal),
              );
            }),
    });
  }

  /** Resolves when the endpoint is devnet; rejects with a `ChainError` otherwise. */
  private async assertDevnet(): Promise<void> {
    const cluster = await this.checkEndpoint();
    if (!cluster.devnet) throw notDevnet(cluster);
  }

  /**
   * The gate before every program read and every action. The first time the
   * gateway is used, stored solutions the spec allows deleting are pruned.
   */
  private async use(): Promise<void> {
    if (this.disposed) throw new ChainError({ kind: "cancelled" });
    try {
      await this.assertDevnet();
    } catch (error) {
      throw toReadError(error, this.disposed);
    }
    if (!this.used) {
      this.used = true;
      this.session.reader.pruneSolutions().catch(() => {
        // Kept: pruning is tried again after an action.
      });
    }
  }

  private readError(error: unknown, bounty: Address | null, solver: Address | null): ChainError {
    if (this.disposed) return new ChainError({ kind: "cancelled" });
    const context: ErrorContext = {
      action: null,
      program: this.session.program,
      signer: solver,
      bounty,
      submission: null,
      asset: null,
      tokenProgram: null,
      txIdOf: () => null,
      attemptsOf: () => 0,
      instructionsOf: () => null,
    };
    return toChainError(error, context);
  }

  private visible(): boolean {
    return (
      !this.disposed && (typeof document === "undefined" || document.visibilityState !== "hidden")
    );
  }

  // ---------------------------------------------------------------- events

  private emit(input: ChainEventInput): void {
    const clock = this.latest;
    const event = {
      ...input,
      seq: ++this.seq,
      at: Date.now(),
      slot: clock?.slot ?? 0,
      unixTimestamp: clock?.unixTimestamp ?? 0,
      simulated: false,
    } as ChainEvent;
    this.log.push(event);
    this.emitter.emit(event);
  }

  subscribe(listener: (event: ChainEvent) => void): Unsubscribe {
    return this.emitter.subscribe(listener);
  }

  recentEvents(filter?: {
    readonly operationId?: string;
    readonly limit?: number;
  }): readonly ChainEvent[] {
    const id = filter?.operationId;
    const events = this.log.list(id === undefined ? undefined : (e) => e.operationId === id);
    return filter?.limit === undefined ? events : events.slice(-filter.limit);
  }

  /** Other actors' changes, found by reading the program's bounties every 20 seconds while the page is visible. */
  subscribeChanges(listener: (change: ExternalChange) => void): Unsubscribe {
    if (this.disposed) return () => {};
    this.changeListeners.add(listener);
    if (this.changeListeners.size === 1 && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onChangesVisibility);
    }
    this.reads.updatePolling();
    return () => {
      if (!this.changeListeners.delete(listener)) return;
      if (this.changeListeners.size === 0 && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", this.onChangesVisibility);
      }
      this.reads.updatePolling();
    };
  }

  private readonly onChangesVisibility = () => this.reads.updatePolling();

  // ---------------------------------------------------------------- clock

  getClock(): Promise<ChainClock> {
    if (this.disposed) return Promise.reject(new ChainError({ kind: "cancelled" }));
    const latest = this.latest;
    if (latest && Date.now() - latest.observedAt < this.clockFreshMs) {
      return Promise.resolve(latest);
    }
    return this.readClock();
  }

  /** Reads the clock while `listener` is subscribed: every `clockPollMs` while the page is visible. */
  subscribeClock(listener: (clock: ChainClock) => void): Unsubscribe {
    if (this.disposed) return () => {};
    this.clockListeners.add(listener);
    if (this.clockListeners.size === 1) this.startPolling();
    return () => {
      if (!this.clockListeners.delete(listener)) return;
      if (this.clockListeners.size === 0) this.stopPolling();
    };
  }

  /** One read of the Clock sysvar at both commitments, shared by concurrent callers. */
  private readClock(): Promise<ChainClock> {
    if (this.reading) return this.reading;
    const pending = this.fetchClock();
    this.reading = pending;
    const clear = () => {
      if (this.reading === pending) this.reading = null;
    };
    pending.then(clear, clear);
    return pending;
  }

  private async fetchClock(): Promise<ChainClock> {
    let confirmed: ClockReading;
    let finalized: ClockReading;
    try {
      await this.assertDevnet();
      const signal = readSignal(this.readTimeoutMs, this.abort.signal);
      [confirmed, finalized] = await Promise.all([
        this.readClockAt("confirmed", signal),
        this.readClockAt("finalized", signal),
      ]);
    } catch (error) {
      const failure = toReadError(error, this.disposed);
      if (failure.detail.kind === "network" && failure.detail.reason === "rate-limited") {
        this.reads.rateLimited(null);
      }
      throw failure;
    }
    if (this.disposed) throw new ChainError({ kind: "cancelled" });
    const observedAt = Date.now();
    const previous = this.latest;
    // The endpoint may be served by several nodes, and one that lags would
    // move the clock back. Chain time never decreases (spec 12.7), so a
    // reading behind the last one is dropped and the last one stays.
    if (previous && (confirmed.slot < previous.slot || finalized.slot < previous.finalizedSlot)) {
      return previous;
    }
    if (previous && confirmed.slot > previous.slot && observedAt - previous.observedAt >= 2_000) {
      const measured = (observedAt - previous.observedAt) / (confirmed.slot - previous.slot);
      const smoothed = this.msPerSlot * 0.7 + measured * 0.3;
      this.msPerSlot = Math.round(Math.min(1_000, Math.max(250, smoothed)));
    }
    const clock: ChainClock = {
      slot: confirmed.slot,
      unixTimestamp: confirmed.unixTimestamp,
      finalizedSlot: finalized.slot,
      finalizedUnixTimestamp: finalized.unixTimestamp,
      observedAt,
      msPerSlot: this.msPerSlot,
      speed: 1,
      paused: false,
    };
    this.latest = clock;
    // Reads that a deadline just changed are read again before the screens ask.
    this.reads.onClock(clock);
    for (const listener of [...this.clockListeners]) listener(clock);
    return clock;
  }

  private readonly onVisibility = () => {
    this.stopTimer();
    if (document.visibilityState === "visible") this.poll();
  };

  private startPolling(): void {
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibility);
    }
    this.poll();
  }

  private stopPolling(): void {
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibility);
    }
    this.stopTimer();
  }

  private stopTimer(): void {
    if (this.pollTimer !== null) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private polling(): boolean {
    return this.clockListeners.size > 0 && this.visible();
  }

  /** Reads now, then again after `clockPollMs`, while someone listens and the page is visible. */
  private poll(): void {
    if (!this.polling()) return;
    const next = () => {
      if (!this.polling() || this.pollTimer !== null) return;
      this.pollTimer = setTimeout(() => {
        this.pollTimer = null;
        this.poll();
      }, this.clockPollMs);
    };
    this.readClock().then(next, next);
  }

  // ---------------------------------------------------------------- assets and balances

  /** SOL, then the app's well-known devnet mints. */
  async listAssets(): Promise<readonly Asset[]> {
    if (WELL_KNOWN_DEVNET_MINTS.length === 0) return [SOL];
    await this.use();
    const mints = await Promise.all(
      WELL_KNOWN_DEVNET_MINTS.map((m) => this.tokens.get(m.mint).catch(() => null)),
    );
    return [SOL, ...mints.filter((m): m is TokenAsset => m !== null)];
  }

  /** Any mint by address (spec 7.2 "Asset detection"); null when the address holds no mint. */
  async getAsset(mint: Address): Promise<TokenAsset | null> {
    await this.use();
    try {
      return await this.tokens.get(mint);
    } catch (error) {
      throw this.readError(error, null, null);
    }
  }

  /** The SOL balance at confirmed commitment. Token balances are not read. */
  async getBalances(owner: Address): Promise<Balances> {
    if (this.disposed) throw new ChainError({ kind: "cancelled" });
    try {
      await this.assertDevnet();
      const lamports = await this.readBalanceOf(
        owner,
        readSignal(this.readTimeoutMs, this.abort.signal),
      );
      return { owner, lamports, tokens: [] };
    } catch (error) {
      throw toReadError(error, this.disposed);
    }
  }

  // ---------------------------------------------------------------- program accounts

  listBounties(filter?: BountyFilter): Promise<readonly BountyView[]> {
    return this.reads.listBounties(filter);
  }

  getBounty(bounty: Address): Promise<BountyView | null> {
    return this.reads.getBounty(bounty);
  }

  async getBountyStatus(bounty: Address): Promise<BountyStatus | null> {
    return (await this.reads.getBounty(bounty))?.status ?? null;
  }

  getSolverStatus(bounty: Address, solver: Address): Promise<SolverStatus | null> {
    return this.reads.getSolverStatus(bounty, solver);
  }

  listSolverStatuses(solver: Address): Promise<readonly SolverStatus[]> {
    return this.reads.listSolverStatuses(solver);
  }

  listProofUploads(solver: Address): Promise<readonly ProofUploadAccount[]> {
    return this.reads.listProofUploads(solver);
  }

  // ---------------------------------------------------------------- actions

  createBounty(
    input: CreateBountyInput,
    options: CreateBountyOptions,
  ): Promise<CreateBountyResult> {
    return this.actions.createBounty(input, options);
  }

  commit(
    input: {
      readonly bounty: Address;
      readonly solution: Uint8Array;
      readonly replaces?: Uint8Array | null;
    },
    options: CommitOptions,
  ): Promise<CommitResult> {
    return this.actions.commit(input, options);
  }

  reveal(
    input: { readonly bounty: Address; readonly solution?: Uint8Array },
    options: ActionOptions,
  ): Promise<RevealResult> {
    return this.actions.reveal(input, options);
  }

  claim(
    input: { readonly bounty: Address; readonly solver?: Address },
    options: ActionOptions,
  ): Promise<ClaimResult> {
    return this.actions.claim(input, options);
  }

  closeBounty(
    input: { readonly bounty: Address },
    options: ActionOptions,
  ): Promise<CloseBountyResult> {
    return this.actions.closeBounty(input, options);
  }

  closeSubmission(
    input: { readonly bounty: Address },
    options: ActionOptions,
  ): Promise<CloseSubmissionResult> {
    return this.actions.closeSubmission(input, options);
  }

  proveAndSubmit(
    input: { readonly bounty: Address; readonly solution: Uint8Array },
    options: ActionOptions,
  ): Promise<ProveAndSubmitResult> {
    return this.actions.proveAndSubmit(input, options);
  }

  /**
   * Stops the clock polling and the refresh, and aborts reads and actions in
   * flight: an action that has signed nothing rejects with "cancelled"; one
   * that has signed ends with its outcome unknown.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopPolling();
    this.clockListeners.clear();
    if (this.changeListeners.size > 0 && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onChangesVisibility);
    }
    this.changeListeners.clear();
    this.reads.dispose();
    this.abort.abort();
  }
}

/** The devnet gateway. */
export function createDevnetGateway(options: DevnetGatewayOptions = {}): DevnetGateway {
  return new DevnetGateway(options);
}
