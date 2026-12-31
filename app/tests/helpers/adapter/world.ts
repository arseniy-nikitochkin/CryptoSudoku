/**
 * A world for the devnet adapter's tests: the real program on LiteSVM with the
 * real token programs (the SDK's own test world, reused by import), seen by the
 * adapter through a transport that counts every request and can fail, hold,
 * delay, rate-limit, drop and answer from an older state. Nothing here reaches a
 * network: `fetch` is replaced by a stub that fails the test when it is called.
 */

import {
  type Address,
  generateKeyPairSigner,
  getTransactionDecoder,
  getTransactionEncoder,
  type KeyPairSigner,
  type Signature,
  type Transaction,
  type TransactionPartialSigner,
} from "@solana/kit";
import type { AccountSnapshot, Read, ReadOptions, Transport } from "@sudoku-bounty/sdk";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { LiteSVM } from "../../../../sdk/ts/node_modules/litesvm/dist/index.js";
import { givens, solved } from "../../../../sdk/ts/tests/support/svm/boards.ts";
import {
  createWorld,
  NOW,
  PROGRAM_ID,
  type World,
} from "../../../../sdk/ts/tests/support/svm/world.ts";
import { findSubmissionAddress } from "../../../src/chain/addresses.ts";
import type { DevnetGatewayOptions } from "../../../src/chain/devnet/devnet-gateway.ts";
import {
  createDevnetGateway,
  type DevnetGateway,
} from "../../../src/chain/devnet/devnet-gateway.ts";
import type { ChainEvent } from "../../../src/chain/events.ts";
import type { CreateBountyInput } from "../../../src/chain/gateway.ts";
import type { Signer } from "../../../src/chain/types.ts";
import { type AssetKind, makeAsset, type TestAsset } from "./assets.ts";
import { stubWebLocks } from "./locks.ts";

// Vite names a file outside the app's root "/@fs/<path>", and the SDK's test world builds the
// program's path from that name. The built program is where it always was: the prefix is dropped.
const addProgram = LiteSVM.prototype.addProgramFromFile;
LiteSVM.prototype.addProgramFromFile = function (this: unknown, programId: string, path: string) {
  return addProgram.call(this, programId as never, path.replace(/^\/@fs\//, "/"));
} as typeof addProgram;

export { NOW, PROGRAM_ID };
export const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const OTHER_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const CREATE_RECORD_PREFIX = "sudoku-bounty/devnet/create/v1/";
export const SUBMISSION_RECORD_PREFIX = "sudoku-bounty/devnet/submissions/v1/";
export const DEVNET_SOLUTION_PREFIX = "sudoku-bounty/devnet/solution/";

export const BOUNTY_SIZE = 536;
export const SUBMISSION_SIZE = 112;
export const COMMIT_FOR = 600;
export const REVEAL_FOR = 7_200;
export const GAP = 60;

export type Method = keyof Transport;

// ------------------------------------------------------------------ the page

/** A `Storage` that can refuse writes or reads, as a browser does. */
export class TestStorage implements Storage {
  private readonly map = new Map<string, string>();
  refuseWrites = false;
  refuseReads = false;
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.refuseReads) throw new DOMException("denied", "SecurityError");
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.refuseWrites) throw new DOMException("quota", "QuotaExceededError");
    this.map.set(key, String(value));
  }
  keys(): string[] {
    return [...this.map.keys()];
  }
  keysWith(prefix: string): string[] {
    return this.keys().filter((k) => k.startsWith(prefix));
  }
}

/** Replaces `fetch` by a stub that records the call and throws; the test fails if any call was made. */
export function setupAdapterEnv(): { readonly fetchCalls: string[] } {
  const fetchCalls: string[] = [];
  beforeEach(() => {
    fetchCalls.length = 0;
    stubWebLocks();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        fetchCalls.push(String(input));
        throw new TypeError("fetch is not allowed in the adapter tests");
      }),
    );
  });
  afterEach(() => {
    const calls = [...fetchCalls];
    vi.unstubAllGlobals();
    expect(calls, "a real fetch was attempted").toEqual([]);
  });
  return { fetchCalls };
}

// ------------------------------------------------------------------ the transport

export interface Req {
  readonly method: Method;
  readonly addresses?: readonly Address[];
  readonly commitment?: string;
  readonly minContextSlot?: bigint | undefined;
}

interface Fault {
  readonly methods: readonly Method[] | "all";
  remaining: number;
  readonly make: () => Error;
}

interface Hold {
  readonly methods: readonly Method[] | "all";
  readonly gate: Promise<void>;
  release(): void;
  reached: Promise<void>;
  reachedNow(): void;
  hits: number;
  times: number;
}

/** What a lagging node answers from. */
export interface Stale {
  readonly contextSlot: bigint;
  /** Accounts by address; an address not listed is answered live. `null`: no account. */
  readonly accounts: ReadonlyMap<Address, AccountSnapshot | null>;
  /** `getProgramAccounts` answers by the filters' key, as last seen when captured. */
  readonly program: ReadonlyMap<string, readonly AccountSnapshot[]>;
}

export interface SentRecord {
  readonly signature: Signature;
  readonly transaction: Transaction;
  readonly forwarded: boolean;
}

const filterKey = (filters: unknown): string =>
  JSON.stringify(filters, (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? Array.from(v) : v,
  );

function matches(method: Method, methods: readonly Method[] | "all"): boolean {
  return methods === "all" || methods.includes(method);
}

export function wrapTransport(inner: Transport) {
  const log: Req[] = [];
  const faults: Fault[] = [];
  const holds: Hold[] = [];
  const sent: SentRecord[] = [];
  const withheld = new Map<Signature, Transaction>();
  let dropWhen: ((signature: Signature, transaction: Transaction) => boolean) | null = null;
  let beforeSend: ((signature: Signature, transaction: Transaction) => Promise<void>) | null = null;
  let beforeStatuses: ((signatures: readonly Signature[]) => Promise<void>) | null = null;
  let stale: Stale | null = null;
  const lastProgram = new Map<string, readonly AccountSnapshot[]>();

  async function enter(req: Req): Promise<void> {
    log.push(req);
    const hold = holds.find((h) => matches(req.method, h.methods) && h.hits < h.times);
    if (hold) {
      hold.hits++;
      hold.reachedNow();
      await hold.gate;
    }
    const fault = faults.find((f) => f.remaining > 0 && matches(req.method, f.methods));
    if (fault) {
      fault.remaining--;
      throw fault.make();
    }
  }

  const transport: Transport = {
    async getClock(commitment, signal) {
      await enter({ method: "getClock", commitment });
      return inner.getClock(commitment, signal);
    },
    async getAccount(address, options: ReadOptions) {
      await enter({
        method: "getAccount",
        addresses: [address],
        commitment: options.commitment,
        minContextSlot: options.minContextSlot,
      });
      if (stale?.accounts.has(address)) {
        return { value: stale.accounts.get(address) ?? null, contextSlot: stale.contextSlot };
      }
      return inner.getAccount(address, options);
    },
    async getAccounts(addresses, options: ReadOptions) {
      await enter({
        method: "getAccounts",
        addresses,
        commitment: options.commitment,
        minContextSlot: options.minContextSlot,
      });
      const s = stale;
      if (s && addresses.some((a) => s.accounts.has(a))) {
        const live = await inner.getAccounts(addresses, options);
        const value = addresses.map((a, i) =>
          s.accounts.has(a) ? (s.accounts.get(a) ?? null) : (live.value[i] ?? null),
        );
        return { value, contextSlot: s.contextSlot } satisfies Read<
          readonly (AccountSnapshot | null)[]
        >;
      }
      return inner.getAccounts(addresses, options);
    },
    async getProgramAccounts(program, filters, options: ReadOptions) {
      await enter({
        method: "getProgramAccounts",
        commitment: options.commitment,
        minContextSlot: options.minContextSlot,
      });
      const key = filterKey(filters);
      const old = stale?.program.get(key);
      if (stale && old) return { value: old, contextSlot: stale.contextSlot };
      const live = await inner.getProgramAccounts(program, filters, options);
      lastProgram.set(key, live.value);
      return live;
    },
    async getLatestBlockhash(commitment, signal) {
      await enter({ method: "getLatestBlockhash", commitment });
      return inner.getLatestBlockhash(commitment, signal);
    },
    async getFinalizedBlock(signal) {
      await enter({ method: "getFinalizedBlock" });
      return inner.getFinalizedBlock(signal);
    },
    async sendTransaction(transaction, signature, options) {
      await enter({ method: "sendTransaction" });
      if (beforeSend) await beforeSend(signature, transaction);
      if (dropWhen?.(signature, transaction)) {
        withheld.set(signature, transaction);
        sent.push({ signature, transaction, forwarded: false });
        return { preflight: "passed" };
      }
      sent.push({ signature, transaction, forwarded: true });
      return inner.sendTransaction(transaction, signature, options);
    },
    async getSignatureStatuses(signatures, options) {
      await enter({ method: "getSignatureStatuses" });
      if (beforeStatuses) await beforeStatuses(signatures);
      return inner.getSignatureStatuses(signatures, options);
    },
    async getRecentPrioritizationFees(accounts, signal) {
      await enter({ method: "getRecentPrioritizationFees" });
      return inner.getRecentPrioritizationFees(accounts, signal);
    },
    async getMinimumBalanceForRentExemption(size, signal) {
      await enter({ method: "getMinimumBalanceForRentExemption" });
      return inner.getMinimumBalanceForRentExemption(size, signal);
    },
  };

  return {
    transport,
    log,
    sent,
    withheld,
    count: (method: Method) => log.filter((r) => r.method === method).length,
    total: () => log.length,
    clearLog: () => {
      log.length = 0;
    },
    /** Fails the next `times` requests of these methods with `make()`. */
    fail(methods: readonly Method[] | "all", make: () => Error, times = Number.POSITIVE_INFINITY) {
      const fault: Fault = { methods, remaining: times, make };
      faults.push(fault);
      return () => {
        fault.remaining = 0;
      };
    },
    healAll() {
      for (const f of faults) f.remaining = 0;
    },
    /** Holds the next `times` requests of these methods until `release()`. */
    hold(methods: readonly Method[] | "all", times = 1) {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reachedNow = () => {};
      const reached = new Promise<void>((resolve) => {
        reachedNow = resolve;
      });
      const hold: Hold = { methods, gate, release, reached, reachedNow, hits: 0, times };
      holds.push(hold);
      return { reached, release, hits: () => hold.hits };
    },
    /** Does not forward transactions this says yes to: they are answered as sent, and kept in `withheld`. */
    dropSendsWhen(f: ((signature: Signature, transaction: Transaction) => boolean) | null) {
      dropWhen = f;
    },
    /** Runs before each transaction is forwarded or dropped. */
    beforeSend(f: ((signature: Signature, transaction: Transaction) => Promise<void>) | null) {
      beforeSend = f;
    },
    beforeStatuses(f: ((signatures: readonly Signature[]) => Promise<void>) | null) {
      beforeStatuses = f;
    },
    /** Forwards a dropped transaction to the chain, as a node that was slow. */
    async deliver(signature: Signature): Promise<void> {
      const tx = withheld.get(signature);
      if (!tx) throw new Error("no such withheld transaction");
      withheld.delete(signature);
      await inner.sendTransaction(tx, signature);
    },
    /** What the chain holds now at these addresses and the last program listings, to answer from later. */
    async capture(addresses: readonly Address[], contextSlot: bigint): Promise<Stale> {
      const read = await inner.getAccounts(addresses, { commitment: "confirmed" });
      const accounts = new Map<Address, AccountSnapshot | null>();
      addresses.forEach((a, i) => {
        accounts.set(a, read.value[i] ?? null);
      });
      return { contextSlot, accounts, program: new Map(lastProgram) };
    },
    serveStale(s: Stale | null) {
      stale = s;
    },
    /** An answer of a given slot with these accounts hidden or shown. */
    makeStale(s: Stale) {
      return s;
    },
  };
}

export type WrappedTransport = ReturnType<typeof wrapTransport>;

// ------------------------------------------------------------------ the world

export interface Actor {
  readonly key: KeyPairSigner;
  readonly address: Address;
  readonly signer: Signer;
  /** How many times the wallet was asked to sign a transaction. */
  readonly asked: () => number;
  /** Makes the wallet refuse the next signatures. */
  refuse(on: boolean): void;
  /** Called each time the wallet is asked, before it answers. */
  onSign: (() => void) | null;
}

/** The Submission address of a solver on a bounty, for the SDK's program address. */
export async function submissionOf(bounty: Address, solver: Address): Promise<Address> {
  return (await findSubmissionAddress(bounty, solver, PROGRAM_ID)).address;
}

export interface Trace {
  readonly events: ChainEvent[];
  /** The events of one operation as short strings, in order. */
  of(operationId: string): string[];
  ops(): string[];
  lastOp(): string;
  stop(): void;
}

export function trace(gateway: DevnetGateway): Trace {
  const events: ChainEvent[] = [];
  const off = gateway.subscribe((e) => events.push(e));
  const label = (e: ChainEvent): string => {
    if (e.type === "check") return `check:${e.instruction}.${e.checkId}:${e.status}`;
    if (e.type === "operation.finished")
      return `operation.finished:${e.outcome}${e.error ? `:${e.error.kind}` : ""}`;
    if (e.type === "tx.failed") return `tx.failed:${e.error.kind}:landed=${e.landed}`;
    return e.type;
  };
  return {
    events,
    of: (id) => events.filter((e) => e.operationId === id).map(label),
    ops: () => events.filter((e) => e.type === "operation.started").map((e) => e.operationId),
    lastOp: () => {
      const started = events.filter((e) => e.type === "operation.started");
      return started[started.length - 1]?.operationId ?? "";
    },
    stop: off,
  };
}

/** The fees each address paid, from the events: a landed transaction pays, a refused one does not. */
export function feesPaid(t: Trace): Map<Address, bigint> {
  const actor = new Map<string, Address>();
  const fees = new Map<Address, bigint>();
  const add = (operationId: string, fee: bigint) => {
    const who = actor.get(operationId);
    if (who) fees.set(who, (fees.get(who) ?? 0n) + fee);
  };
  for (const e of t.events) {
    if (e.type === "operation.started" && e.operation.actor.address) {
      actor.set(e.operationId, e.operation.actor.address);
    }
    if (e.type === "tx.processed") add(e.operationId, e.feeLamports);
    if (e.type === "tx.failed" && e.landed) add(e.operationId, e.feeLamports);
  }
  return fees;
}

export interface AdapterWorld {
  readonly base: World;
  readonly svm: World["svm"];
  readonly net: WrappedTransport;
  readonly storage: TestStorage;
  /** The genesis hash the endpoint reports; change it to test another cluster. */
  genesis: { hash: string | null };
  readonly appReads: { clock: number; balance: number; endpoint: number };
  gateway(options?: Partial<DevnetGatewayOptions>): DevnetGateway;
  actor(label?: string, options?: { kind?: "wallet" | "demo"; sol?: bigint }): Promise<Actor>;
  asset(kind: AssetKind): Promise<TestAsset>;
  /** Moves chain time to `unix` seconds (the slot moves with it). */
  setUnix(unix: number): void;
  advance(seconds: number): void;
  unix(): number;
  slot(): bigint;
  bountiesOnChain(): Address[];
  disposables: DevnetGateway[];
  dispose(): void;
}

/** A program id check, to find Bounty accounts of the program in LiteSVM. */
export async function adapterWorld(
  options: { storage?: TestStorage; build?: "plain" | "devnet" } = {},
): Promise<AdapterWorld> {
  const base = await createWorld(options.build ? { build: options.build } : {});
  const net = wrapTransport(base.transport);
  const storage = options.storage ?? new TestStorage();
  const genesis: { hash: string | null } = { hash: DEVNET_GENESIS };
  const appReads = { clock: 0, balance: 0, endpoint: 0 };
  const disposables: DevnetGateway[] = [];

  function gateway(over: Partial<DevnetGatewayOptions> = {}): DevnetGateway {
    const g = createDevnetGateway({
      transport: net.transport,
      scheduler: base.scheduler,
      storage,
      clockFreshMs: 0,
      checkEndpoint: async () => {
        appReads.endpoint++;
        if (genesis.hash === null) throw new TypeError("genesis hash cannot be read");
        return { genesisHash: genesis.hash, devnet: genesis.hash === DEVNET_GENESIS };
      },
      readClock: async () => {
        appReads.clock++;
        const c = base.svm.getClock();
        return { slot: Number(c.slot), unixTimestamp: Number(c.unixTimestamp) };
      },
      readBalance: async (owner) => {
        appReads.balance++;
        return base.svm.getBalance(owner) ?? 0n;
      },
      ...over,
    });
    disposables.push(g);
    return g;
  }

  async function actor(
    label = "actor",
    opts: { kind?: "wallet" | "demo"; sol?: bigint } = {},
  ): Promise<Actor> {
    const key = await generateKeyPairSigner();
    base.fund(key.address, opts.sol ?? 100_000_000_000n);
    let asked = 0;
    let refusing = false;
    const hooks: { onSign: (() => void) | null } = { onSign: null };
    const inner: TransactionPartialSigner = {
      address: key.address,
      async signTransactions(transactions, config) {
        asked++;
        hooks.onSign?.();
        if (refusing) throw new Error("User rejected the request.");
        return key.signTransactions(transactions, config);
      },
    };
    const signer: Signer = {
      address: key.address,
      kind: opts.kind ?? "wallet",
      label,
      network: "devnet",
      transactionSigner: inner,
    };
    return {
      key,
      address: key.address,
      signer,
      asked: () => asked,
      refuse: (on) => {
        refusing = on;
      },
      get onSign() {
        return hooks.onSign;
      },
      set onSign(f) {
        hooks.onSign = f;
      },
    };
  }

  const bountiesOnChain = (): Address[] =>
    base.svm
      .getProgramAccounts(PROGRAM_ID)
      .filter((a) => a.data.length === BOUNTY_SIZE)
      .map((a) => a.address as Address);

  return {
    base,
    svm: base.svm,
    net,
    storage,
    genesis,
    appReads,
    gateway,
    actor,
    asset: (kind) => makeAsset(base, kind),
    setUnix: (unix) => base.setUnix(BigInt(unix)),
    advance: (seconds) => base.advance(seconds),
    unix: () => Number(base.unix()),
    slot: () => base.svm.getClock().slot,
    bountiesOnChain,
    disposables,
    dispose: () => {
      for (const g of disposables) g.dispose();
    },
  };
}

// ------------------------------------------------------------------ inputs

export function createInput(over: Partial<CreateBountyInput> = {}): CreateBountyInput {
  return {
    boxSide: 2,
    givens: givens(2),
    prize: { asset: "SOL", perWinner: 1_000_000n },
    winners: 2,
    schedule: { commitFor: COMMIT_FOR, revealFor: REVEAL_FOR },
    ...over,
  };
}

export const SOLUTION = solved(2);
export { givens, solved };

/** A transaction's bytes round trip, to rebuild a Transaction from the wire. */
export function cloneTransaction(tx: Transaction): Transaction {
  return getTransactionDecoder().decode(getTransactionEncoder().encode(tx));
}

/** Rejects with the value `p` rejects with; fails when it resolves. */
export async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

/**
 * Runs `run` and aborts it as soon as its first transaction has been sent, the way a closed
 * page or a cancelled call ends: signed, sent, and not known to have landed. Returns what it
 * rejected with.
 */
export async function abortAfterSend(
  gateway: DevnetGateway,
  run: (signal: AbortSignal) => Promise<unknown>,
): Promise<unknown> {
  const controller = new AbortController();
  const off = gateway.subscribe((e) => {
    if (e.type === "tx.sent") controller.abort();
  });
  try {
    await run(controller.signal);
  } catch (error) {
    return error;
  } finally {
    off();
  }
  throw new Error("the call was expected to end unknown");
}
