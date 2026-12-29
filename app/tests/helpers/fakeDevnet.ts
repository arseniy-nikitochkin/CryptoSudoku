/**
 * A fake devnet gateway for the screens' tests (spec 8 "Devnet"): network
 * "devnet", `available` true, and every answer set by the test. It stands for
 * the adapter over the SDK, which is tested separately; nothing here is the
 * simulation. Every call is recorded with its arguments, so a test can assert
 * what a screen asked of the gateway, in order, and what it did not ask.
 *
 * An error a handler throws must be an instance of the `ChainError` of the
 * module graph the app runs in, which `mountApp` resets: build it with
 * `chainError`, which imports it at the time of the call.
 *
 * Builders (`makeBounty`, `makeSolverStatus`, `makeClock`) fill the shapes of
 * `chain/types.ts` with defaults a test overrides.
 */

import { type Address, getAddressDecoder, getAddressEncoder } from "@solana/kit";
import { vi } from "vitest";
import type { ChainErrorDetail } from "../../src/chain/errors.ts";
import type { ChainEvent } from "../../src/chain/events.ts";
import type {
  ChainGateway,
  CommitResult,
  CreateBountyResult,
  ExternalChange,
  RevealResult,
} from "../../src/chain/gateway.ts";
import type {
  Asset,
  Balances,
  BountyView,
  ChainClock,
  SolverStatus,
  SubmissionAccount,
} from "../../src/chain/types.ts";

/** Chain time of the mocked endpoint (`devnetRpc.ts`), in unix seconds. */
export const NOW = 1_800_000_000;
export const ZERO_ADDRESS = "11111111111111111111111111111111" as Address;
export const LAMPORTS_ENOUGH = 10_000_000_000n;

const decoder = getAddressDecoder();
const encoder = getAddressEncoder();

/** A distinct, valid address per number. */
export function addr(n: number): Address {
  return decoder.decode(new Uint8Array(32).fill(n));
}
export const CREATOR = addr(11);
export const SOLVER = addr(12);
export const OTHER_SOLVER = addr(13);
export const BOUNTY = addr(21);

export function makeClock(unixTimestamp = NOW): ChainClock {
  return {
    slot: 5_000,
    unixTimestamp,
    finalizedSlot: 4_970,
    finalizedUnixTimestamp: unixTimestamp - 12,
    observedAt: Date.now(),
    msPerSlot: 400,
    speed: 1,
    paused: false,
  };
}

const SOL_ASSET: Asset = { kind: "sol", symbol: "SOL", name: "SOL", decimals: 9 };

export interface BountyOptions {
  address?: Address;
  creator?: Address;
  phase?: BountyView["status"]["phase"];
  commits?: number;
  maxWinners?: number;
  winners?: BountyView["winners"];
  createdSlot?: number;
  commitDeadline?: number;
  prize?: bigint;
  cells?: Uint8Array;
  creatorAction?: BountyView["status"]["creatorAction"];
  unpaidWinners?: number;
}

/** A commit-reveal SOL bounty in its commit phase, unless the options say otherwise. */
export function makeBounty(o: BountyOptions = {}): BountyView {
  const address = o.address ?? BOUNTY;
  const commitDeadline = o.commitDeadline ?? NOW + 3_600;
  const revealOpens = commitDeadline + 60;
  const revealDeadline = revealOpens + 86_400;
  const winners = o.winners ?? [];
  const maxWinners = o.maxWinners ?? 2;
  const prize = o.prize ?? 500_000_000n;
  const createdSlot = o.createdSlot ?? 100;
  const clock = makeClock();
  return {
    account: {
      address,
      discriminator: 1,
      version: 1,
      bump: 255,
      asset: 0,
      boxSide: 2,
      maxWinners,
      winnersLen: winners.length,
      claimed: winners.filter((w) => w.paid).length,
      refunded: false,
      mode: 0,
      schemes: 0,
      creator: o.creator ?? CREATOR,
      mint: ZERO_ADDRESS,
      vault: ZERO_ADDRESS,
      id: 1n,
      prizePerWinner: prize,
      createdSlot,
      commitDeadline,
      revealDeadline,
      commitCount: o.commits ?? 0,
      winners: winners.map((w) => w.seq),
      cells: o.cells ?? new Uint8Array(16),
    },
    asset: SOL_ASSET,
    status: {
      bounty: address,
      mode: 0,
      phase: o.phase ?? "commit",
      clock,
      schedule: { kind: "commit-reveal", createdSlot, commitDeadline, revealOpens, revealDeadline },
      nextPhase: null,
      commits: o.commits ?? 0,
      winners: winners.map((w) => w.seq),
      winnersLen: winners.length,
      maxWinners,
      claimed: winners.filter((w) => w.paid).length,
      unpaidWinners: o.unpaidWinners ?? winners.filter((w) => !w.paid).length,
      openSlots: maxWinners - winners.length,
      refunded: false,
      winnersFinal: false,
      accountOpen: true,
      prize: {
        asset: SOL_ASSET,
        perWinner: prize,
        total: prize * BigInt(maxWinners),
        refundable: 0n,
      },
      creatorAction: o.creatorAction ?? { kind: "wait", until: revealDeadline },
      warnings: [],
      simulated: false,
    },
    winners,
    preview: false,
  };
}

export function makeSubmission(
  o: {
    bounty?: Address;
    solver?: Address;
    commitment: Uint8Array;
    seq?: number;
    createdSlot?: number;
    state?: 1 | 2;
  } = { commitment: new Uint8Array(32) },
): SubmissionAccount {
  return {
    address: addr(40),
    discriminator: 2,
    version: 1,
    bump: 255,
    state: o.state ?? 1,
    bounty: o.bounty ?? BOUNTY,
    solver: o.solver ?? SOLVER,
    commitment: o.commitment,
    seq: o.seq ?? 0,
    bountyCreatedSlot: o.createdSlot ?? 100,
  };
}

export function makeSolverStatus(o: Partial<SolverStatus> = {}): SolverStatus {
  return {
    bounty: BOUNTY,
    solver: SOLVER,
    mode: 0,
    submission: null,
    winnerRecord: null,
    seq: null,
    createdSlot: null,
    isWinner: false,
    paid: null,
    outcome: "none",
    nextAction: { kind: "commit", closesAt: NOW + 3_600 },
    solutionStored: false,
    solutionStorage: null,
    warnings: [],
    simulated: false,
    ...o,
  };
}

/** The status of a solver whose Submission is Committed with `commitment`. */
export function committedStatus(
  commitment: Uint8Array,
  over: { seq?: number; bounty?: Address; solver?: Address } = {},
): SolverStatus {
  const bounty = over.bounty ?? BOUNTY;
  const solver = over.solver ?? SOLVER;
  return makeSolverStatus({
    bounty,
    solver,
    submission: makeSubmission({ bounty, solver, commitment, seq: over.seq ?? 0 }),
    seq: over.seq ?? 0,
    outcome: "pending",
    nextAction: {
      kind: "wait",
      waitsFor: "reveal",
      opensAt: NOW + 3_660,
      commitAgainUntil: NOW + 3_600,
    },
    solutionStored: true,
    solutionStorage: "local-storage",
  });
}

/** SHA-256 of the commitment's preimage (spec 5.5), computed with Node, not with the app's port. */
export async function commitmentOf(
  bounty: Address,
  solver: Address,
  solution: Uint8Array,
): Promise<Uint8Array> {
  const { createHash } = await import("node:crypto");
  const hash = createHash("sha256");
  hash.update("sudoku-bounty/commit/v1");
  hash.update(new Uint8Array(encoder.encode(bounty)));
  hash.update(new Uint8Array(encoder.encode(solver)));
  hash.update(solution);
  return new Uint8Array(hash.digest());
}

/** The `ChainError` of the app's current module graph. */
export async function chainError(detail: ChainErrorDetail): Promise<Error> {
  const { ChainError } = await import("../../src/chain/errors.ts");
  return new ChainError(detail);
}

export const hex = (bytes: Uint8Array): string =>
  [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

type Handler = (...args: never[]) => unknown;

export interface Call {
  readonly method: string;
  readonly args: readonly unknown[];
}

export interface FakeDevnet extends ChainGateway {
  /** Every method called, in order, with its arguments. */
  readonly calls: Call[];
  callsOf(method: string): Call[];
  /** Sets what a method answers; a handler may throw or reject. */
  on(method: keyof ChainGateway, handler: Handler): void;
  /** Delivers an event to every subscriber, as an adapter does while an action runs. */
  emit(event: ChainEvent): void;
  /** Reports an account change that did not come from this client's own operations. */
  change(change?: ExternalChange): void;
  /** Delivers a clock reading to the subscribers of the clock. */
  tick(clock: ChainClock): void;
  readonly disposed: boolean;
}

const READS = [
  "getClock",
  "listAssets",
  "getAsset",
  "getBalances",
  "listBounties",
  "getBounty",
  "getBountyStatus",
  "getSolverStatus",
  "listSolverStatuses",
] as const;
const ACTIONS = [
  "createBounty",
  "commit",
  "reveal",
  "claim",
  "closeBounty",
  "closeSubmission",
  "proveAndSubmit",
] as const;

/** Reads a program account (or asks for a signature) that the genesis gate must hold back. */
export const PROGRAM_READS: readonly string[] = [
  "listAssets",
  "getAsset",
  "getBalances",
  "listBounties",
  "getBounty",
  "getBountyStatus",
  "getSolverStatus",
  "listSolverStatuses",
];
export const ACTION_METHODS: readonly string[] = ACTIONS;

export function createFakeDevnet(): FakeDevnet {
  const calls: Call[] = [];
  const handlers = new Map<string, Handler>();
  const eventListeners = new Set<(event: ChainEvent) => void>();
  const changeListeners = new Set<(change: ExternalChange) => void>();
  const clockListeners = new Set<(clock: ChainClock) => void>();
  const log: ChainEvent[] = [];
  let disposed = false;

  const defaults: Record<string, Handler> = {
    getClock: (() => makeClock()) as Handler,
    listAssets: (() => [SOL_ASSET]) as Handler,
    getAsset: (() => null) as Handler,
    getBalances: ((owner: Address): Balances => ({
      owner,
      lamports: LAMPORTS_ENOUGH,
      tokens: [],
    })) as Handler,
    listBounties: (() => []) as Handler,
    getBounty: (() => null) as Handler,
    getBountyStatus: (() => null) as Handler,
    getSolverStatus: (() => null) as Handler,
    listSolverStatuses: (() => []) as Handler,
  };

  const fake: Record<string, unknown> = {
    network: "devnet",
    simulated: false,
    available: true,
    simulation: null,
    calls,
    callsOf: (method: string) => calls.filter((c) => c.method === method),
    on: (method: string, handler: Handler) => handlers.set(method, handler),
    emit: (event: ChainEvent) => {
      log.push(event);
      for (const listener of [...eventListeners]) listener(event);
    },
    change: (change: ExternalChange = { source: "poll", accounts: null }) => {
      for (const listener of [...changeListeners]) listener(change);
    },
    tick: (clock: ChainClock) => {
      for (const listener of [...clockListeners]) listener(clock);
    },
    get disposed() {
      return disposed;
    },
    subscribeClock: (listener: (clock: ChainClock) => void) => {
      clockListeners.add(listener);
      return () => clockListeners.delete(listener);
    },
    subscribe: (listener: (event: ChainEvent) => void) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    subscribeChanges: (listener: (change: ExternalChange) => void) => {
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    recentEvents: () => [...log],
    dispose: () => {
      disposed = true;
    },
  };

  for (const method of [...READS, ...ACTIONS]) {
    fake[method] = vi.fn(async (...args: unknown[]) => {
      calls.push({ method, args });
      const handler = handlers.get(method) ?? defaults[method];
      if (!handler) throw new Error(`the fake devnet has no answer for ${method}`);
      return (handler as (...a: unknown[]) => unknown)(...args);
    });
  }
  return fake as unknown as FakeDevnet;
}

/** A commit result as the SDK gives it. */
export function commitResult(o: Partial<CommitResult> = {}): CommitResult {
  return {
    operationId: "op-commit",
    signatures: ["sigCommit1"],
    slot: 5_001,
    simulated: false,
    seq: 0,
    commitment: new Uint8Array(32),
    storage: "local-storage",
    alreadyCommitted: false,
    ...o,
  };
}

export function revealResult(o: Partial<RevealResult> = {}): RevealResult {
  return {
    operationId: "op-reveal",
    signatures: ["sigReveal1"],
    slot: 5_002,
    simulated: false,
    seq: 0,
    winner: true,
    notSent: null,
    claimDue: false,
    claimed: false,
    prize: null,
    ...o,
  };
}

export function createResult(o: Partial<CreateBountyResult> = {}): CreateBountyResult {
  return {
    operationId: "op-create",
    signatures: ["sigCreate1"],
    slot: 5_003,
    simulated: false,
    bounty: BOUNTY,
    id: 1n,
    commitDeadline: NOW + 3_600,
    revealDeadline: NOW + 90_000,
    ...o,
  };
}
