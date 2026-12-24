/**
 * The devnet `ChainGateway` as a preview (spec 8 "Devnet preview before M7
 * and M8"): until the TypeScript SDK (M7) and the devnet deployment (M8)
 * exist, it reads the chain's clock and SOL balances from the configured RPC
 * endpoint and nothing else. It reads no account owned by the Sudoku Bounty
 * program and sends no transaction: listings, bounty reads and every action
 * reject with `NotWiredError`, and `available` stays false. M9 replaces it
 * with an adapter over the SDK that maps the SDK's progress reports onto the
 * same events (spec 7.2).
 *
 * Every read waits for the endpoint's genesis hash to be devnet's, and
 * rejects when it is not (spec 8: the preview runs only on devnet). The clock
 * is the Clock sysvar read at confirmed and at finalized commitment. It is polled only while something listens and the page is
 * visible; `getClock` answers from the last reading while it is fresh, so
 * that screens which read the clock before each query do not each cost a
 * request.
 */

import type { Address } from "@solana/kit";
import { ChainError, NotWiredError } from "../errors.ts";
import { type ChainEvent, createEmitter, type Unsubscribe } from "../events.ts";
import type {
  ActionOptions,
  BountyFilter,
  ChainGateway,
  ClaimResult,
  CloseBountyResult,
  CloseSubmissionResult,
  CommitResult,
  CreateBountyInput,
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
  SOL,
  type SolverStatus,
  type TokenAsset,
} from "../types.ts";
import { checkEndpoint, type EndpointCluster } from "./cluster.ts";
import {
  type ClockReading,
  type DevnetPreviewRpc,
  getPreviewRpc,
  readBalance,
  readClockSysvar,
  readSignal,
  toReadError,
} from "./rpc.ts";

/** Solana's target slot time, used until two readings give a measured one. */
const DEFAULT_MS_PER_SLOT = 400;

/** Options of {@link createDevnetGateway}. */
export interface DevnetGatewayOptions {
  /** The RPC client. Defaults to the one for the configured endpoint (`RPC_URL`). */
  readonly rpc?: DevnetPreviewRpc;
  /** How often the clock is read while something listens to it, in ms. Default 5,000. */
  readonly clockPollMs?: number;
  /** `getClock` answers from a reading younger than this, in ms. Default 2,000. */
  readonly clockFreshMs?: number;
  /** A read that has not answered after this long fails with "timeout", in ms. Default 15,000. */
  readonly readTimeoutMs?: number;
  /** Says which cluster the endpoint serves. Defaults to reading its genesis hash (`checkEndpoint`). */
  readonly checkEndpoint?: () => Promise<EndpointCluster>;
}

/** The devnet gateway before M7 and M8: balances and the clock only. */
export class DevnetGateway implements ChainGateway {
  readonly network = "devnet" as const;
  readonly simulated = false;
  readonly available = false;
  readonly simulation = null;

  private readonly emitter = createEmitter<ChainEvent>();
  private readonly rpc: DevnetPreviewRpc;
  private readonly clockPollMs: number;
  private readonly clockFreshMs: number;
  private readonly readTimeoutMs: number;
  private readonly checkEndpoint: () => Promise<EndpointCluster>;
  private readonly abort = new AbortController();
  private readonly clockListeners = new Set<(clock: ChainClock) => void>();
  private disposed = false;
  private latest: ChainClock | null = null;
  private reading: Promise<ChainClock> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private msPerSlot = DEFAULT_MS_PER_SLOT;

  constructor(options: DevnetGatewayOptions = {}) {
    this.rpc = options.rpc ?? getPreviewRpc();
    this.clockPollMs = options.clockPollMs ?? 5_000;
    this.clockFreshMs = options.clockFreshMs ?? 2_000;
    this.readTimeoutMs = options.readTimeoutMs ?? 15_000;
    const rpc = this.rpc;
    this.checkEndpoint = options.checkEndpoint ?? (() => checkEndpoint(rpc));
  }

  /** Resolves when the endpoint is devnet; rejects with a `ChainError` otherwise. */
  private async assertDevnet(): Promise<void> {
    const cluster = await this.checkEndpoint();
    if (!cluster.devnet) {
      throw new ChainError({
        kind: "network",
        reason: "rpc-error",
        raw: `The RPC endpoint is not devnet: its genesis hash is ${cluster.genesisHash}.`,
        txId: null,
        mayHaveLanded: false,
      });
    }
  }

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
        readClockSysvar(this.rpc, "confirmed", signal),
        readClockSysvar(this.rpc, "finalized", signal),
      ]);
    } catch (error) {
      throw toReadError(error, this.disposed);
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
    if (this.disposed || this.clockListeners.size === 0) return false;
    return typeof document === "undefined" || document.visibilityState !== "hidden";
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

  // ---------------------------------------------------------------- events

  /** No operation runs in the preview, so no event is ever emitted. */
  subscribe(listener: (event: ChainEvent) => void): Unsubscribe {
    return this.emitter.subscribe(listener);
  }

  /**
   * Nothing to report: the preview reads no program account. The no-SOL
   * banner reads its balance on its own schedule. The adapter that replaces
   * this must report other actors' account changes here, from an account
   * subscription or by polling (`ChainGateway.subscribeChanges`).
   */
  subscribeChanges(_listener: (change: ExternalChange) => void): Unsubscribe {
    return () => {};
  }

  recentEvents(): readonly ChainEvent[] {
    return [];
  }

  // ---------------------------------------------------------------- assets and balances

  /** SOL only: mints are not read in the preview. */
  async listAssets(): Promise<readonly Asset[]> {
    return [SOL];
  }

  getAsset(_mint: Address): Promise<TokenAsset | null> {
    return Promise.reject(new NotWiredError("getAsset"));
  }

  /** The SOL balance at confirmed commitment. Token balances are not read in the preview. */
  async getBalances(owner: Address): Promise<Balances> {
    if (this.disposed) throw new ChainError({ kind: "cancelled" });
    try {
      await this.assertDevnet();
      const lamports = await readBalance(
        this.rpc,
        owner,
        readSignal(this.readTimeoutMs, this.abort.signal),
      );
      return { owner, lamports, tokens: [] };
    } catch (error) {
      throw toReadError(error, this.disposed);
    }
  }

  // ---------------------------------------------------------------- program accounts: not read

  listBounties(_filter?: BountyFilter): Promise<readonly BountyView[]> {
    return Promise.reject(new NotWiredError("listBounties"));
  }

  getBounty(_bounty: Address): Promise<BountyView | null> {
    return Promise.reject(new NotWiredError("getBounty"));
  }

  getBountyStatus(_bounty: Address): Promise<BountyStatus | null> {
    return Promise.reject(new NotWiredError("getBountyStatus"));
  }

  getSolverStatus(_bounty: Address, _solver: Address): Promise<SolverStatus | null> {
    return Promise.reject(new NotWiredError("getSolverStatus"));
  }

  listSolverStatuses(_solver: Address): Promise<readonly SolverStatus[]> {
    return Promise.reject(new NotWiredError("listSolverStatuses"));
  }

  // ---------------------------------------------------------------- actions: nothing is sent

  createBounty(_input: CreateBountyInput, _options: ActionOptions): Promise<CreateBountyResult> {
    return Promise.reject(new NotWiredError("createBounty"));
  }

  commit(
    _input: { readonly bounty: Address; readonly solution: Uint8Array },
    _options: ActionOptions,
  ): Promise<CommitResult> {
    return Promise.reject(new NotWiredError("commit"));
  }

  reveal(
    _input: { readonly bounty: Address; readonly solution?: Uint8Array },
    _options: ActionOptions,
  ): Promise<RevealResult> {
    return Promise.reject(new NotWiredError("reveal"));
  }

  claim(
    _input: { readonly bounty: Address; readonly solver?: Address },
    _options: ActionOptions,
  ): Promise<ClaimResult> {
    return Promise.reject(new NotWiredError("claim"));
  }

  closeBounty(
    _input: { readonly bounty: Address },
    _options: ActionOptions,
  ): Promise<CloseBountyResult> {
    return Promise.reject(new NotWiredError("closeBounty"));
  }

  closeSubmission(
    _input: { readonly bounty: Address },
    _options: ActionOptions,
  ): Promise<CloseSubmissionResult> {
    return Promise.reject(new NotWiredError("closeSubmission"));
  }

  proveAndSubmit(
    _input: { readonly bounty: Address; readonly solution: Uint8Array; readonly scheme: number },
    _options: ActionOptions,
  ): Promise<ProveAndSubmitResult> {
    return Promise.reject(new NotWiredError("proveAndSubmit"));
  }

  /** Stops the clock polling and aborts reads in flight; they reject with "cancelled". */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopPolling();
    this.clockListeners.clear();
    this.abort.abort();
  }
}

/** The devnet preview gateway. */
export function createDevnetGateway(options: DevnetGatewayOptions = {}): DevnetGateway {
  return new DevnetGateway(options);
}
