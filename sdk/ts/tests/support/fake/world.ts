/**
 * A fake network and scheduler for the landing tests, written from spec 7.2
 * and 9. It models:
 *
 * - blocks with processed, confirmed and finalized heights that advance only
 *   when the scheduler sleeps (no real waiting), one block per 400 ms;
 * - blockhash expiry 150 blocks after the block it names;
 * - transactions that are dropped, delayed, landed with or without an error, or
 *   refused by the node's simulation, decided per send by a policy;
 * - status queries with a context slot, with a lagging node that answers from
 *   an older slot, and a recent-status cache that only a history search passes;
 * - reads that fail once, several times or always;
 * - recent fees, accounts and the Clock sysvar per commitment;
 * - a count of signatures and a record of every raw transaction sent.
 */

import {
  type Address,
  getBase58Decoder,
  getBase58Encoder,
  type Signature,
  type Transaction,
} from "@solana/kit";
import { onTestFinished } from "vitest";
import type {
  AccountFilter,
  AccountSnapshot,
  ClockSnapshot,
  Commitment,
  FinalizedBlock,
  LatestBlockhash,
  Read,
  ReadOptions,
  Scheduler,
  SendResult,
  SignatureStatus,
  SignatureStatuses,
  Transport,
} from "../../../src/index.ts";
import { TransportSendError } from "../../../src/index.ts";
import type { SendOptions } from "../../../src/transport.ts";
import { type ParsedTx, parseWire, wireOf } from "./wire.ts";

/** What a failed transaction reports, as the SDK's transports normalise it. */
export interface Failure {
  readonly raw: unknown;
  readonly instructionIndex: number | null;
  readonly customCode: number | null;
  readonly summary: string;
}

/** A program error at an instruction. */
export function programFailure(code: number, instructionIndex: number): Failure {
  return {
    raw: { InstructionError: [instructionIndex, { Custom: code }] },
    instructionIndex,
    customCode: code,
    summary: `Instruction ${instructionIndex} failed with custom error ${code}.`,
  };
}

export const BLOCKS_VALID = 150n;

export type Fate =
  | { readonly kind: "drop" }
  | {
      readonly kind: "preflight-failed";
      readonly failure: Failure;
      /** The node answers this long (virtual milliseconds) after it was asked. */
      readonly answerAfterMs?: number;
    }
  | {
      readonly kind: "land";
      /** Virtual milliseconds from this send until the block that includes it. Default 800. */
      readonly afterMs?: number;
      readonly err?: Failure;
      /** Blocks from inclusion until the status reaches confirmed. Default: the world's lag. */
      readonly confirmAfterBlocks?: number;
      /** Blocks from inclusion until the status reaches finalized. Default: the world's lag. */
      readonly finalizeAfterBlocks?: number;
      /** Runs when the transaction is included, to change accounts. */
      readonly effect?: (world: FakeWorld, tx: SentTx) => void;
      /**
       * The transaction is included while this send is handled, and the send is
       * answered with "already processed", as when an earlier send of it landed
       * and the node has forgotten the first answer.
       */
      readonly alreadyProcessed?: boolean;
      /** The node answers this long (virtual milliseconds) after it was asked; the transaction is forwarded at once. */
      readonly answerAfterMs?: number;
    };

export interface SentTx {
  /** Index in `world.sent`. */
  readonly index: number;
  readonly parsed: ParsedTx;
  readonly signature: Signature;
  /** 1 for the first send of this signature. */
  readonly sendIndex: number;
  /** 0 for the first distinct signature of the world, 1 for the next, and so on. */
  readonly signingIndex: number;
  readonly atMs: number;
  /** The chain's clock at each commitment when it was sent. */
  readonly clock: Record<Commitment, number>;
  readonly lastValidBlockHeight: bigint;
  /** Whether the send asked for the node's simulation (the SDK's first send of a signature). */
  readonly simulate: boolean;
  readonly minContextSlot: bigint | undefined;
  outcome: "accepted" | "rejected" | "preflight-failed" | "network";
}

export type Policy = (tx: SentTx, world: FakeWorld) => Fate;

interface AccountVersion {
  readonly height: bigint;
  readonly snapshot: AccountSnapshot | null;
}

export interface Landing {
  readonly signature: Signature;
  readonly height: bigint;
  /** Virtual time of inclusion. */
  readonly atMs: number;
  readonly err: Failure | null;
  readonly confirmAtHeight: bigint;
  readonly finalizeAtHeight: bigint;
}

type Method = keyof Transport;

export interface Fault {
  readonly methods: readonly Method[] | "all";
  remaining: number;
  readonly error: () => Error;
  readonly when: ((world: FakeWorld) => boolean) | undefined;
  hits: number;
}

export interface WorldOptions {
  readonly startHeight?: bigint;
  readonly slotOffset?: bigint;
  readonly unixStart?: number;
  readonly confirmedLag?: number;
  readonly finalizedLag?: number;
}

/** The failure a node reports when the transaction was already processed. */
export const alreadyProcessed: Failure = {
  raw: "AlreadyProcessed",
  instructionIndex: null,
  customCode: null,
  summary: "This transaction has already been processed",
};

/** The failure of an instruction that ran out of compute units. */
export function outOfCompute(instructionIndex: number): Failure {
  return {
    raw: { InstructionError: [instructionIndex, "ComputationalBudgetExceeded"] },
    instructionIndex,
    customCode: null,
    summary: `Instruction ${instructionIndex} exceeded the compute budget.`,
  };
}

/** The runtime's other name for running out of compute: a program's own code ran out, or a token program it called. */
export function programFailedToComplete(instructionIndex: number): Failure {
  return {
    raw: { InstructionError: [instructionIndex, "ProgramFailedToComplete"] },
    instructionIndex,
    customCode: null,
    summary: `Instruction ${instructionIndex} failed to complete.`,
  };
}

export function connectionReset(): Error {
  return Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
}

export function tooManyRequests(): Error {
  return Object.assign(new Error("429 Too Many Requests"), { status: 429 });
}

const SLOT_MS = 400;
const CLOCK_SYSVAR = "SysvarC1ock11111111111111111111111111111111" as Address;

export class FakeWorld implements Transport, Scheduler {
  // ---- time and blocks
  readonly startHeight: bigint;
  readonly slotOffset: bigint;
  confirmedLag: number;
  finalizedLag: number;
  private elapsedMs = 0;
  private unixOffsetMs: number;
  private pins: Partial<Record<Commitment, number>> = {};
  /** Seconds the clock at a commitment runs behind the master clock. */
  clockLag: Record<Commitment, number> = { processed: 0, confirmed: 0, finalized: 0 };
  private events: { at: number; seq: number; run: () => void }[] = [];
  private eventSeq = 0;
  sleeps = 0;

  // ---- node behaviour
  /** The status node answers from this many blocks behind the processed head. */
  statusLagBlocks = 0;
  /** When set, status queries answer from exactly this height. */
  statusPinnedHeight: bigint | null = null;
  /** The finalized block answered by `getFinalizedBlock`, behind the head by `finalizedLag` unless pinned. */
  finalizedPinnedHeight: bigint | null = null;
  /** Account reads are answered from this many blocks behind the commitment's head. */
  accountLagBlocks = 0;
  /**
   * Overrides `accountLagBlocks` per read: returns how many blocks behind the
   * commitment's head this answer comes from (a pool of nodes at different heights).
   */
  accountLagFn:
    | ((read: { n: number; commitment: Commitment; address: readonly Address[] }) => number)
    | null = null;
  /** Number of `getClock` calls that were answered. */
  clockReads = 0;
  private readCount = 0;
  private currentLag = 0;
  /** Whether the node refuses a read whose `minContextSlot` it has not reached (else it answers anyway, from its older slot). */
  honorMinContextSlot = true;
  /**
   * Virtual milliseconds a request takes: the chain moves on while the node answers,
   * so a slow node delays every later step by that much.
   */
  latencyMs: Partial<Record<Method, number>> = {};
  /** How long a sleep really lasts, given the time asked for: a throttled or late timer. */
  sleepSkew: (ms: number) => number = (ms) => ms;
  /** Requests that are in flight in virtual time: hung ones, and answers that are still to come. */
  private outstanding = 0;
  private hangCount = 0;
  private hangWaiters: (() => void)[] = [];
  /** While true, `timeout` waits; `releaseTimeouts` lets them run. For tests that abort. */
  holdTimeouts = false;
  /** Versions signed while an earlier, broadcast version of the same action could still land (7.2 Resending). */
  readonly violations: string[] = [];
  /** A test that signs two versions on purpose says so. */
  allowViolations = false;
  private readonly hangs: { methods: readonly Method[] | "all"; remaining: number }[] = [];
  policy: Policy = () => ({ kind: "land" });
  fees: bigint[] = [];
  rentExempt = 1_000_000n;

  // ---- records
  readonly sent: SentTx[] = [];
  readonly calls: { method: Method; atMs: number }[] = [];
  readonly statusQueries: {
    signatures: readonly Signature[];
    searchTransactionHistory: boolean;
    contextSlot: bigint;
  }[] = [];
  readonly feeQueries: (readonly Address[])[] = [];
  /** Every account read: what was asked, and the slot it was answered at. */
  readonly accountReads: {
    method: "getAccount" | "getAccounts" | "getProgramAccounts";
    addresses: readonly Address[];
    commitment: Commitment;
    minContextSlot: bigint | undefined;
    contextSlot: bigint;
  }[] = [];
  readonly log: string[] = [];

  private readonly blockhashes = new Map<string, bigint>();
  private readonly signingOrder = new Map<Signature, number>();
  private readonly sendCounts = new Map<Signature, number>();
  private readonly scheduled = new Set<Signature>();
  private readonly landings = new Map<Signature, Landing>();
  private readonly accounts = new Map<Address, AccountVersion[]>();
  private readonly faults: Fault[] = [];
  private nextSleepLimit = 30_000;

  constructor(options: WorldOptions = {}) {
    this.startHeight = options.startHeight ?? 10_000n;
    this.slotOffset = options.slotOffset ?? 500n;
    this.confirmedLag = options.confirmedLag ?? 1;
    this.finalizedLag = options.finalizedLag ?? 32;
    this.unixOffsetMs = (options.unixStart ?? 1_800_000_000) * 1000;
    try {
      onTestFinished(() => {
        if (!this.allowViolations && this.violations.length > 0) {
          throw new Error(
            `Two versions of one action could both land:\n${this.violations.join("\n")}`,
          );
        }
      });
    } catch {
      // Built outside a test: nothing to check.
    }
  }

  // ------------------------------------------------------------ Scheduler.timeout

  private timers: { due: number; seq: number; fire: () => void }[] = [];
  private timerSeq = 0;
  private pumping = false;

  /**
   * Bounds the wait for one request. Each timer has a due time (now + `ms` when it is registered).
   * When a request is in flight (hung, or its answer is still to come in simulated time) and nothing
   * else can progress, simulated time moves to the earliest due time, whether a timer's or the
   * answer's, and only that one fires. Timers that overlap share the time that passes. When no
   * request is in flight the chain does not move. An aborted timer drops out. No real time is waited.
   */
  timeout(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const timer = {
        due: this.elapsedMs + ms,
        seq: this.timerSeq++,
        fire: () => {
          signal?.removeEventListener("abort", onAbort);
          setImmediate(resolve);
        },
      };
      const onAbort = () => {
        this.timers = this.timers.filter((t) => t !== timer);
        reject(signal?.reason);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.timers.push(timer);
      void this.pump();
    });
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    const idle = () => new Promise<void>((done) => setImmediate(() => setImmediate(done)));
    try {
      for (;;) {
        await idle();
        if (this.holdTimeouts || this.outstanding === 0 || this.timers.length === 0) return;
        const timer = [...this.timers].sort((a, b) => a.due - b.due || a.seq - b.seq)[0];
        if (!timer) return;
        const event = [...this.events].sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
        if (event && event.at < timer.due) {
          this.advance(Math.max(0, event.at - this.elapsedMs));
        } else {
          this.timers = this.timers.filter((t) => t !== timer);
          this.advance(Math.max(0, timer.due - this.elapsedMs));
          timer.fire();
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  releaseTimeouts(): void {
    this.holdTimeouts = false;
    void this.pump();
  }

  /** Resolves when the next request hangs (call before starting the call). */
  hangReached(): Promise<void> {
    return new Promise((resolve) => this.hangWaiters.push(resolve));
  }

  // ------------------------------------------------------------ time

  /** Virtual milliseconds since the world started. */
  get now(): number {
    return this.elapsedMs;
  }

  get processedHeight(): bigint {
    return this.startHeight + BigInt(Math.floor(this.elapsedMs / SLOT_MS));
  }

  /** The height of a commitment's head at a virtual time. */
  heightAtMs(ms: number, commitment: Commitment): bigint {
    const lag =
      commitment === "processed"
        ? 0
        : commitment === "confirmed"
          ? this.confirmedLag
          : this.finalizedLag;
    return this.startHeight + BigInt(Math.floor(ms / SLOT_MS)) - BigInt(lag);
  }

  heightAt(commitment: Commitment): bigint {
    const lag =
      commitment === "processed"
        ? 0
        : commitment === "confirmed"
          ? this.confirmedLag
          : this.finalizedLag;
    return this.processedHeight - BigInt(lag);
  }

  slotAt(commitment: Commitment): bigint {
    return this.heightAt(commitment) + this.slotOffset;
  }

  /** The chain's `Clock.unix_timestamp` at a commitment, in seconds. */
  unix(commitment: Commitment): number {
    const pinned = this.pins[commitment];
    if (pinned !== undefined) return pinned;
    return Math.floor((this.unixOffsetMs + this.elapsedMs) / 1000) - this.clockLag[commitment];
  }

  /** Sets the master clock so that the unpinned clocks read `seconds` now. */
  setUnix(seconds: number): void {
    this.unixOffsetMs = seconds * 1000 - this.elapsedMs;
  }

  /** Pins the clock of a commitment to a value; null unpins. Pinned clocks stand still. */
  pinClock(commitment: Commitment, seconds: number | null): void {
    if (seconds === null) delete this.pins[commitment];
    else this.pins[commitment] = seconds;
  }

  /** Runs `run` when `afterMs` more virtual milliseconds have passed. */
  after(afterMs: number, run: () => void): void {
    this.events.push({ at: this.elapsedMs + afterMs, seq: this.eventSeq++, run });
  }

  /** Advances time, landing transactions and running timed events on the way. */
  advance(ms: number): void {
    const target = this.elapsedMs + ms;
    for (;;) {
      const due = this.events
        .filter((e) => e.at <= target)
        .sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
      if (!due) break;
      this.events = this.events.filter((e) => e !== due);
      this.elapsedMs = Math.max(this.elapsedMs, due.at);
      due.run();
    }
    this.elapsedMs = target;
  }

  async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw signal.reason;
    if (++this.sleeps > this.nextSleepLimit) {
      throw new Error("The fake scheduler slept too often: a call does not end.");
    }
    // Let the event loop turn now and then, so that a call that never ends can be timed out by the test runner.
    if (this.sleeps % 100 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    this.advance(this.sleepSkew(ms));
    if (signal?.aborted) throw signal.reason;
  }

  // ------------------------------------------------------------ accounts

  /**
   * Sets an account. `visible: "all"` shows it at every commitment now;
   * `"now"` shows it from the block it is written in, so confirmed and
   * finalized reads see it only after their lag.
   */
  setAccount(
    address: Address,
    snapshot: AccountSnapshot | null,
    visible: "all" | "now" = "all",
  ): void {
    const versions = this.accounts.get(address) ?? [];
    const height = visible === "all" ? -1n : this.processedHeight;
    // An "all" write replaces what any commitment sees: it goes first in line.
    if (visible === "all") versions.length = 0;
    versions.push({ height, snapshot });
    this.accounts.set(address, versions);
  }

  /** Sets an account at one commitment's view only, from now on, leaving other views as they were. */
  setAccountAt(
    address: Address,
    snapshot: AccountSnapshot | null,
    commitments: readonly Commitment[],
  ): void {
    // Build views: versions are keyed by height, so write with the lag of the least final level.
    // To make only "confirmed"/"processed" see it, write now; "finalized" sees it after its lag.
    // This helper is for tests that need a difference between levels for a while.
    const lagOf = (c: Commitment) =>
      c === "processed" ? 0 : c === "confirmed" ? this.confirmedLag : this.finalizedLag;
    const smallest = Math.min(...commitments.map(lagOf));
    const versions = this.accounts.get(address) ?? [];
    versions.push({ height: this.processedHeight - BigInt(smallest), snapshot });
    this.accounts.set(address, versions);
  }

  private view(address: Address, commitment: Commitment): AccountSnapshot | null {
    const head = this.readHeight(commitment);
    if (address === CLOCK_SYSVAR) return this.clockAccount(head, commitment);
    let found: AccountSnapshot | null = null;
    for (const version of this.accounts.get(address) ?? []) {
      if (version.height <= head) found = version.snapshot;
    }
    return found;
  }

  private readHeight(commitment: Commitment): bigint {
    return this.heightAt(commitment) - BigInt(this.currentLag);
  }

  /** Fixes the lag of the answer about to be given. */
  private beginRead(commitment: Commitment, addresses: readonly Address[]): void {
    this.currentLag = this.accountLagFn
      ? this.accountLagFn({ n: this.readCount, commitment, address: addresses })
      : this.accountLagBlocks;
    this.readCount++;
  }

  /** The Clock sysvar as an account, as a node serves it. */
  private clockAccount(head: bigint, commitment: Commitment): AccountSnapshot {
    const data = new Uint8Array(40);
    const view = new DataView(data.buffer);
    const lagBlocks = this.heightAt(commitment) - head;
    view.setBigUint64(0, head + this.slotOffset, true);
    view.setBigInt64(8, 0n, true);
    view.setBigUint64(16, 0n, true);
    view.setBigUint64(24, 0n, true);
    const behind = Math.floor((Number(lagBlocks) * SLOT_MS) / 1000);
    view.setBigInt64(32, BigInt(this.unix(commitment) - behind), true);
    return {
      address: CLOCK_SYSVAR,
      owner: "Sysvar1111111111111111111111111111111111111" as Address,
      lamports: 1_169_280n,
      data,
      executable: false,
    };
  }

  // ------------------------------------------------------------ faults

  /**
   * Makes the next `times` calls of `methods` (all methods when omitted) fail,
   * or every call when `times` is `"always"`. `when` limits it to a condition.
   */
  failReads(
    times: number | "always",
    options: {
      methods?: readonly Method[];
      error?: () => Error;
      when?: (world: FakeWorld) => boolean;
    } = {},
  ): Fault {
    const fault: Fault = {
      methods: options.methods ?? "all",
      remaining: times === "always" ? Number.POSITIVE_INFINITY : times,
      error: options.error ?? connectionReset,
      when: options.when,
      hits: 0,
    };
    this.faults.push(fault);
    return fault;
  }

  /** Stops every fault. */
  heal(): void {
    this.faults.length = 0;
  }

  /** Makes the next `times` requests of `methods` never answer (a stuck node). */
  hangRequests(times: number | "always", methods: readonly Method[] | "all" = "all"): void {
    this.hangs.push({ methods, remaining: times === "always" ? Number.POSITIVE_INFINITY : times });
  }

  private hung(method: Method): boolean {
    for (const hang of this.hangs) {
      if (hang.remaining <= 0) continue;
      if (hang.methods !== "all" && !hang.methods.includes(method)) continue;
      hang.remaining--;
      this.calls.push({ method, atMs: this.elapsedMs });
      this.outstanding++;
      this.hangCount++;
      void this.pump();
      for (const wake of this.hangWaiters.splice(0)) wake();
      return true;
    }
    return false;
  }

  private enter(method: Method): void {
    this.calls.push({ method, atMs: this.elapsedMs });
    const latency = this.latencyMs[method];
    if (latency) this.advance(latency);
    for (const fault of this.faults) {
      if (fault.remaining <= 0) continue;
      if (fault.methods !== "all" && !fault.methods.includes(method)) continue;
      if (fault.when && !fault.when(this)) continue;
      fault.remaining--;
      fault.hits++;
      throw fault.error();
    }
  }

  callCount(method: Method): number {
    return this.calls.filter((c) => c.method === method).length;
  }

  // ------------------------------------------------------------ records

  /** Distinct signatures of everything sent. */
  get signatures(): readonly Signature[] {
    return [...new Set(this.sent.map((s) => s.signature))];
  }

  sendsOf(signature: Signature): SentTx[] {
    return this.sent.filter((s) => s.signature === signature);
  }

  /** Signatures that were included in a block. */
  landedSignatures(): Signature[] {
    return [...this.landings.keys()];
  }

  landing(signature: Signature): Landing | undefined {
    return this.landings.get(signature);
  }

  // ------------------------------------------------------------ Transport

  async getClock(commitment: Commitment): Promise<Read<ClockSnapshot>> {
    if (this.hung("getClock")) return new Promise<never>(() => {});
    this.enter("getClock");
    this.clockReads++;
    return {
      value: { slot: this.slotAt(commitment), unixTimestamp: BigInt(this.unix(commitment)) },
      contextSlot: this.slotAt(commitment),
    };
  }

  async getAccount(address: Address, options: ReadOptions): Promise<Read<AccountSnapshot | null>> {
    if (this.hung("getAccount")) return new Promise<never>(() => {});
    this.enter("getAccount");
    this.beginRead(options.commitment, [address]);
    const contextSlot = this.checkMinContext(options);
    this.accountReads.push({
      method: "getAccount",
      addresses: [address],
      commitment: options.commitment,
      minContextSlot: options.minContextSlot,
      contextSlot,
    });
    return { value: this.view(address, options.commitment), contextSlot };
  }

  async getAccounts(
    addresses: readonly Address[],
    options: ReadOptions,
  ): Promise<Read<readonly (AccountSnapshot | null)[]>> {
    if (this.hung("getAccounts")) return new Promise<never>(() => {});
    this.enter("getAccounts");
    this.beginRead(options.commitment, addresses);
    const contextSlot = this.checkMinContext(options);
    this.accountReads.push({
      method: "getAccounts",
      addresses,
      commitment: options.commitment,
      minContextSlot: options.minContextSlot,
      contextSlot,
    });
    return { value: addresses.map((a) => this.view(a, options.commitment)), contextSlot };
  }

  async getProgramAccounts(
    program: Address,
    filters: readonly AccountFilter[],
    options: ReadOptions,
  ): Promise<Read<readonly AccountSnapshot[]>> {
    if (this.hung("getProgramAccounts")) return new Promise<never>(() => {});
    this.enter("getProgramAccounts");
    this.beginRead(options.commitment, []);
    const contextSlot = this.checkMinContext(options);
    this.accountReads.push({
      method: "getProgramAccounts",
      addresses: [],
      commitment: options.commitment,
      minContextSlot: options.minContextSlot,
      contextSlot,
    });
    const out: AccountSnapshot[] = [];
    for (const address of this.accounts.keys()) {
      const snapshot = this.view(address, options.commitment);
      if (!snapshot || snapshot.owner !== program) continue;
      const ok = filters.every((f) =>
        "dataSize" in f
          ? snapshot.data.length === f.dataSize
          : f.bytes.every((b, i) => snapshot.data[f.offset + i] === b),
      );
      if (ok) out.push(snapshot);
    }
    return { value: out, contextSlot };
  }

  /** The slot a read is answered at; refuses when `minContextSlot` is not reached and the node honours it. */
  private checkMinContext(options: ReadOptions): bigint {
    const contextSlot = this.readHeight(options.commitment) + this.slotOffset;
    if (
      options.minContextSlot !== undefined &&
      contextSlot < options.minContextSlot &&
      this.honorMinContextSlot
    ) {
      throw Object.assign(new Error("Minimum context slot has not been reached"), { code: -32016 });
    }
    return contextSlot;
  }

  private blockhashFor(height: bigint): string {
    const bytes = new Uint8Array(32).fill(0xab);
    new DataView(bytes.buffer).setBigUint64(0, height, true);
    const hash = getBase58Decoder().decode(bytes);
    this.blockhashes.set(hash, height);
    return hash;
  }

  async getLatestBlockhash(commitment: Commitment): Promise<LatestBlockhash> {
    if (this.hung("getLatestBlockhash")) return new Promise<never>(() => {});
    this.enter("getLatestBlockhash");
    const height = this.heightAt(commitment);
    return { blockhash: this.blockhashFor(height), lastValidBlockHeight: height + BLOCKS_VALID };
  }

  /** A blockhash of the block at `height`, valid until `height + 150`. For wallets that replace it. */
  blockhashAtHeight(height: bigint): string {
    return this.blockhashFor(height);
  }

  async getFinalizedBlock(): Promise<FinalizedBlock> {
    if (this.hung("getFinalizedBlock")) return new Promise<never>(() => {});
    this.enter("getFinalizedBlock");
    const height = this.finalizedPinnedHeight ?? this.heightAt("finalized");
    return { blockHeight: height, slot: height + this.slotOffset };
  }

  async sendTransaction(
    transaction: Transaction,
    signature: Signature,
    options: SendOptions = {},
  ): Promise<SendResult> {
    const simulate = options.simulate !== false;
    const parsed = parseWire(wireOf(transaction));
    const count = (this.sendCounts.get(signature) ?? 0) + 1;
    this.sendCounts.set(signature, count);
    if (!this.signingOrder.has(signature)) this.signingOrder.set(signature, this.signingOrder.size);
    const height = this.blockhashes.get(parsed.blockhash);
    const record: SentTx = {
      index: this.sent.length,
      parsed,
      signature,
      sendIndex: count,
      signingIndex: this.signingOrder.get(signature) ?? 0,
      atMs: this.elapsedMs,
      clock: {
        processed: this.unix("processed"),
        confirmed: this.unix("confirmed"),
        finalized: this.unix("finalized"),
      },
      lastValidBlockHeight: (height ?? -1n) + BLOCKS_VALID,
      simulate,
      minContextSlot: options.minContextSlot,
      outcome: "accepted",
    };
    this.sent.push(record);
    this.log.push(`send:${signature}`);
    if (count === 1) this.checkVersions(record);
    if (this.hung("sendTransaction")) {
      // The node took the transaction and never answers.
      const fate = this.policy(record, this);
      if (fate.kind === "land" && !this.scheduled.has(signature)) {
        this.scheduled.add(signature);
        this.after(fate.afterMs ?? 800, () => this.include(record, fate));
      }
      return new Promise<never>(() => {});
    }
    try {
      this.enter("sendTransaction");
    } catch (error) {
      record.outcome = "network";
      throw new TransportSendError("network", (error as Error).message, { cause: error });
    }
    if (height === undefined || this.processedHeight > height + BLOCKS_VALID) {
      record.outcome = "rejected";
      throw new TransportSendError("rejected", "Blockhash not found");
    }
    if (this.landings.has(signature)) {
      record.outcome = "rejected";
      throw new TransportSendError("rejected", alreadyProcessed.summary, {
        failure: alreadyProcessed,
      });
    }
    let fate = this.policy(record, this);
    if (fate.kind === "preflight-failed" && !simulate) {
      // Without a simulation the node forwards the transaction: it lands with the failure,
      // unless the failure only says the node did not know the blockhash.
      const unknown = String(JSON.stringify(fate.failure.raw)).includes("BlockhashNotFound");
      fate = unknown ? { kind: "drop" } : { kind: "land", err: fate.failure };
    }
    if (fate.kind === "preflight-failed") {
      record.outcome = "preflight-failed";
      const failed = new TransportSendError("preflight-failed", fate.failure.summary, {
        failure: fate.failure,
      });
      if (fate.answerAfterMs !== undefined) {
        return this.answerLater(fate.answerAfterMs, () => {
          throw failed;
        });
      }
      throw failed;
    }
    if (fate.kind === "land" && !this.scheduled.has(signature)) {
      this.scheduled.add(signature);
      this.after(fate.afterMs ?? 800, () => this.include(record, fate));
    }
    if (fate.kind === "land" && fate.alreadyProcessed) {
      this.include(record, fate);
      record.outcome = "rejected";
      throw new TransportSendError("rejected", alreadyProcessed.summary, {
        failure: alreadyProcessed,
      });
    }
    const accepted: SendResult = { preflight: simulate ? "passed" : "skipped" };
    if (fate.kind === "land" && fate.answerAfterMs !== undefined) {
      return this.answerLater(fate.answerAfterMs, () => accepted);
    }
    return accepted;
  }

  /** Answers after `ms` of simulated time; the request counts as in flight until then. */
  private answerLater<T>(ms: number, answer: () => T): Promise<T> {
    this.outstanding++;
    void this.pump();
    return new Promise<T>((resolve, reject) => {
      this.after(ms, () => {
        this.outstanding--;
        try {
          resolve(answer());
        } catch (error) {
          reject(error);
        }
      });
    });
  }

  /**
   * Spec 7.2 "Resending": a version is signed only when no earlier, broadcast version of the same
   * action could still land. The reveal sent alone after its claim failed is the one exception.
   */
  private checkVersions(record: SentTx): void {
    const first = record.parsed.programInstructions[0];
    if (!first) return;
    const key = (tx: SentTx) => {
      const ix = tx.parsed.programInstructions[0];
      return `${tx.parsed.feePayer}|${ix?.program}|${ix?.data[0]}|${ix?.accounts.join(",")}`;
    };
    for (const signature of this.signingOrder.keys()) {
      if (signature === record.signature) continue;
      const earlier = this.sendsOf(signature);
      const head = earlier[0];
      if (!head || key(head) !== key(record)) continue;
      if (this.landings.has(signature)) continue;
      if (!earlier.some((send) => send.outcome === "accepted")) continue;
      if (this.heightAt("finalized") > head.lastValidBlockHeight) continue;
      // The reveal alone, after its claim failed: fewer program instructions than the version before.
      if (record.parsed.programInstructions.length < head.parsed.programInstructions.length)
        continue;
      this.violations.push(
        `signature ${record.signature} was signed at ${this.elapsedMs} ms while ${signature} (last valid height ${head.lastValidBlockHeight}, finalized height ${this.heightAt("finalized")}) could still land`,
      );
    }
  }

  private include(record: SentTx, fate: Extract<Fate, { kind: "land" }>): void {
    if (this.processedHeight > record.lastValidBlockHeight) {
      // The blockhash expired before the block that would have taken it.
      this.scheduled.delete(record.signature);
      return;
    }
    const height = this.processedHeight;
    const confirmAfter = fate.confirmAfterBlocks ?? this.confirmedLag;
    this.landings.set(record.signature, {
      signature: record.signature,
      height,
      atMs: this.elapsedMs,
      err: fate.err ?? null,
      confirmAtHeight: height + BigInt(confirmAfter),
      finalizeAtHeight:
        height +
        BigInt(fate.finalizeAfterBlocks ?? confirmAfter + (this.finalizedLag - this.confirmedLag)),
    });
    this.log.push(`land:${record.signature}`);
    fate.effect?.(this, record);
  }

  async getSignatureStatuses(
    signatures: readonly Signature[],
    options: { readonly searchTransactionHistory: boolean },
  ): Promise<SignatureStatuses> {
    if (this.hung("getSignatureStatuses")) return new Promise<never>(() => {});
    this.enter("getSignatureStatuses");
    const nodeHeight =
      this.statusPinnedHeight ?? this.processedHeight - BigInt(this.statusLagBlocks);
    const contextSlot = nodeHeight + this.slotOffset;
    this.statusQueries.push({
      signatures,
      searchTransactionHistory: options.searchTransactionHistory,
      contextSlot,
    });
    const statuses = signatures.map((signature): SignatureStatus | null => {
      const landing = this.landings.get(signature);
      if (!landing || landing.height > nodeHeight) return null;
      // Without a history search the node answers only from its recent cache.
      if (!options.searchTransactionHistory && nodeHeight - landing.height > 150n) return null;
      const confirmationStatus: Commitment =
        nodeHeight >= landing.finalizeAtHeight
          ? "finalized"
          : nodeHeight >= landing.confirmAtHeight
            ? "confirmed"
            : "processed";
      return {
        slot: landing.height + this.slotOffset,
        confirmationStatus,
        err: landing.err,
      };
    });
    return { contextSlot, statuses };
  }

  async getRecentPrioritizationFees(accounts: readonly Address[]): Promise<readonly bigint[]> {
    if (this.hung("getRecentPrioritizationFees")) return new Promise<never>(() => {});
    this.enter("getRecentPrioritizationFees");
    this.feeQueries.push(accounts);
    return [...this.fees];
  }

  async getMinimumBalanceForRentExemption(_dataSize: number): Promise<bigint> {
    if (this.hung("getMinimumBalanceForRentExemption")) return new Promise<never>(() => {});
    this.enter("getMinimumBalanceForRentExemption");
    return this.rentExempt;
  }

  // ------------------------------------------------------------ helpers

  /** The base58 text of 32 raw bytes, for building addresses in tests. */
  static address(bytes: Uint8Array): Address {
    return getBase58Decoder().decode(bytes) as Address;
  }

  static addressBytes(address: Address): Uint8Array {
    return new Uint8Array(getBase58Encoder().encode(address));
  }
}

/** A policy that picks the fate by the order of distinct signatures, then `rest`. */
export function bySigning(fates: readonly Fate[], rest: Fate = { kind: "land" }): Policy {
  return (tx) => fates[tx.signingIndex] ?? rest;
}
