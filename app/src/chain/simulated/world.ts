/**
 * The simulated world: every account the simulated program and ledger hold,
 * persisted in `localStorage` under a versioned key (spec 8 "Before the SDK
 * exists"). Nothing here touches a network.
 *
 * A persisted world is loaded only if every field has the shape this version
 * writes; anything else, such as a world saved by an older deploy, is
 * replaced by a fresh seed rather than loaded and failing later.
 *
 * Several tabs share one persisted world. Each save carries a revision, the
 * saving tab's id and the signatures of recently applied transactions, so a
 * tab can adopt a newer world and re-apply its own transactions that the
 * newer world lacks (`simulated-gateway.ts`).
 */

import { type Address, getAddressDecoder } from "@solana/kit";
import { fromHex, toHex } from "../commitment.ts";
import {
  ALLOWED_MINT_EXTENSIONS,
  type BountyAccount,
  type MintExtension,
  type ProofBufferAccount,
  REJECTED_MINT_EXTENSIONS,
  type SubmissionAccount,
  type WinnerRecordAccount,
} from "../types.ts";

/**
 * The `localStorage` key of the world; the version changes when the layout
 * does. Version 3 has the program's proof mode: one `scheme` per bounty and
 * the winner record of 15.10. A world saved before it is replaced (spec 8).
 */
export const WORLD_STORAGE_KEY = "sudoku-bounty/sim/world/v3";
/** Keys of earlier layouts, removed when a world is loaded. */
const LEGACY_WORLD_KEYS: readonly string[] = [
  "sudoku-bounty/sim/world/v1",
  "sudoku-bounty/sim/world/v2",
];
/** Signatures of applied transactions a world remembers, newest last. */
export const APPLIED_SIGNATURES_KEPT = 1_024;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** A Bounty the simulated program writes. */
export type SimBounty = Mutable<BountyAccount>;
/** A Submission the simulated program writes. */
export type SimSubmission = Mutable<SubmissionAccount>;
/** A winner record (15.10). */
export type SimWinnerRecord = Mutable<WinnerRecordAccount>;

/** A proof buffer of the chunked STARK preview (illustrative, simulation only). */
export interface SimProofBuffer extends Mutable<ProofBufferAccount> {
  /** Which chunks have landed. */
  chunks: boolean[];
  /** The stub tag the verifier expects, hex (see `stub-prover.ts`). */
  expectedTag: string;
  /** The tag carried by chunk 0, hex, once written. */
  writtenTag: string | null;
  rentLamports: bigint;
}

/** A simulated mint (spec 5.6). */
export interface SimMint {
  address: Address;
  program: "spl-token" | "token-2022";
  symbol: string;
  name: string;
  decimals: number;
  freezeAuthority: Address | null;
  closeAuthority: Address | null;
  extensions: MintExtension[];
  wellKnown: boolean;
  supply: bigint;
}

/** A simulated token account: the associated token account of `owner` for `mint`. */
export interface SimTokenAccount {
  address: Address;
  mint: Address;
  owner: Address;
  amount: bigint;
  program: "spl-token" | "token-2022";
  /** 165 under SPL Token, 170 with Token-2022's `ImmutableOwner` (5.6). */
  dataBytes: number;
}

/** A prize paid, kept so that statuses can say "won and paid" after the submission closed. */
export interface PayoutRecord {
  bounty: Address;
  bountyCreatedSlot: number;
  solver: Address;
  seq: number | null;
  amount: bigint;
  slot: number;
  signature: string;
}

/** Who exists in the world. */
export interface SimIdentity {
  address: Address;
  label: string;
  /** "issuer": the faucet and the test mints' authority. */
  kind: "demo" | "wallet" | "simulated-creator" | "simulated-solver" | "issuer";
}

/** Everything the simulation persists. */
export interface WorldState {
  version: 3;
  /** Local `Date.now()` when the world was seeded; a reset makes a new world with a new value. */
  seededAt: number;
  /** Local `Date.now()` when the world was last saved; on load the chain clock catches up from it. */
  savedAt: number;
  /** Increases by one on every save. */
  revision: number;
  /** The id of the tab that saved it last. */
  writer: string;
  /** Signatures of the transactions applied to this world, newest last, at most `APPLIED_SIGNATURES_KEPT`. */
  applied: string[];
  slot: number;
  /** Chain time in milliseconds; `Clock.unix_timestamp` is its floor in seconds. */
  unixMs: number;
  lamports: Map<string, bigint>;
  bounties: Map<string, SimBounty>;
  submissions: Map<string, SimSubmission>;
  mints: Map<string, SimMint>;
  tokenAccounts: Map<string, SimTokenAccount>;
  winnerRecords: Map<string, SimWinnerRecord>;
  proofBuffers: Map<string, SimProofBuffer>;
  /** Last state of each bounty whose accounts were closed. */
  closedBounties: Map<string, SimBounty>;
  payouts: PayoutRecord[];
  identities: SimIdentity[];
  /** What simulated solvers remember: `${bounty}/${solver}` to the hex of their solution. */
  botSolutions: Map<string, string>;
  botsEnabled: boolean;
}

/** An empty world at the given chain time. */
export function emptyWorld(slot: number, unixMs: number): WorldState {
  return {
    version: 3,
    seededAt: Date.now(),
    savedAt: Date.now(),
    revision: 0,
    writer: "",
    applied: [],
    slot,
    unixMs,
    lamports: new Map(),
    bounties: new Map(),
    submissions: new Map(),
    mints: new Map(),
    tokenAccounts: new Map(),
    winnerRecords: new Map(),
    proofBuffers: new Map(),
    closedBounties: new Map(),
    payouts: [],
    identities: [],
    botSolutions: new Map(),
    botsEnabled: true,
  };
}

/** A deep copy, for atomic execution and preflight. */
export function cloneWorld(state: WorldState): WorldState {
  return structuredClone(state);
}

/** Replaces every field of `target` with those of `source`, in place. */
export function restoreWorld(target: WorldState, source: WorldState): void {
  Object.assign(target, source);
}

/** A random address from bytes (no key behind it). */
export function addressFromBytes(bytes: Uint8Array): Address {
  return getAddressDecoder().decode(bytes);
}

// ---------------------------------------------------------------- persistence

function replacer(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return { $bigint: value.toString() };
  if (value instanceof Uint8Array) return { $bytes: toHex(value) };
  if (value instanceof Map) return { $map: [...value.entries()] };
  return value;
}

function reviver(_key: string, value: unknown): unknown {
  if (value && typeof value === "object") {
    const v = value as { $bigint?: string; $bytes?: string; $map?: [string, unknown][] };
    if (typeof v.$bigint === "string") return BigInt(v.$bigint);
    if (typeof v.$bytes === "string") return fromHex(v.$bytes);
    if (Array.isArray(v.$map)) return new Map(v.$map);
  }
  return value;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function storage(): StorageLike | null {
  try {
    return (globalThis as { localStorage?: StorageLike }).localStorage ?? null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- validation

type Check = (value: unknown) => boolean;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Map);
const isStr: Check = (v) => typeof v === "string";
const isAddr: Check = (v) => typeof v === "string" && v.length > 0;
const isNum: Check = (v) => typeof v === "number" && Number.isFinite(v);
const isInt: Check = (v) => Number.isSafeInteger(v);
const isNat: Check = (v) => Number.isSafeInteger(v) && (v as number) >= 0;
const isBig: Check = (v) => typeof v === "bigint" && v >= 0n;
const isBool: Check = (v) => typeof v === "boolean";
const isBytes: Check = (v) => v instanceof Uint8Array;
const nullable =
  (check: Check): Check =>
  (v) =>
    v === null || check(v);
const oneOf =
  (...values: readonly unknown[]): Check =>
  (v) =>
    values.includes(v);
const arrayOf =
  (check: Check): Check =>
  (v) =>
    Array.isArray(v) && v.every(check);
const mapOf =
  (check: Check): Check =>
  (v) =>
    v instanceof Map && [...v.entries()].every(([k, x]) => typeof k === "string" && check(x));

/** A record whose fields are exactly the given ones, each of its shape. */
function shape(fields: Readonly<Record<string, Check>>): Check {
  const names = Object.keys(fields);
  return (v) =>
    isRecord(v) &&
    Object.keys(v).length === names.length &&
    names.every((name) => name in v && (fields[name] as Check)(v[name]));
}

const NAMED_EXTENSIONS: readonly string[] = [
  ...ALLOWED_MINT_EXTENSIONS,
  ...REJECTED_MINT_EXTENSIONS,
];
const isExtension: Check = (v) =>
  typeof v === "string" && (NAMED_EXTENSIONS.includes(v) || /^unknown:\d+$/.test(v));
const isTokenProgram = oneOf("spl-token", "token-2022");

const isBounty = shape({
  address: isAddr,
  discriminator: oneOf(1),
  version: oneOf(1),
  bump: isNat,
  asset: oneOf(0, 1, 2),
  boxSide: oneOf(2, 3, 4),
  maxWinners: isNat,
  winnersLen: isNat,
  claimed: isNat,
  refunded: isBool,
  mode: isNat,
  scheme: isNat,
  creator: isAddr,
  mint: isAddr,
  vault: isAddr,
  id: isBig,
  prizePerWinner: isBig,
  createdSlot: isNat,
  commitDeadline: isInt,
  revealDeadline: isInt,
  commitCount: isNat,
  winners: arrayOf(isNat),
  cells: isBytes,
});

const isSubmission = shape({
  address: isAddr,
  discriminator: oneOf(2),
  version: oneOf(1),
  bump: isNat,
  state: oneOf(1, 2),
  bounty: isAddr,
  solver: isAddr,
  commitment: (v) => v instanceof Uint8Array && v.length === 32,
  seq: isNat,
  bountyCreatedSlot: isNat,
});

const isMint = shape({
  address: isAddr,
  program: isTokenProgram,
  symbol: isStr,
  name: isStr,
  decimals: isNat,
  freezeAuthority: nullable(isAddr),
  closeAuthority: nullable(isAddr),
  extensions: arrayOf(isExtension),
  wellKnown: isBool,
  supply: isBig,
});

const isTokenAccount = shape({
  address: isAddr,
  mint: isAddr,
  owner: isAddr,
  amount: isBig,
  program: isTokenProgram,
  dataBytes: isNat,
});

const isWinnerRecord = shape({
  address: isAddr,
  discriminator: oneOf(3),
  version: oneOf(1),
  bump: isNat,
  bounty: isAddr,
  solver: isAddr,
  bountyCreatedSlot: isNat,
});

const isProofBuffer = shape({
  address: isAddr,
  provisional: oneOf(true),
  bounty: isAddr,
  owner: isAddr,
  bountyCreatedSlot: isNat,
  scheme: isNat,
  proofBytes: isNat,
  chunkBytes: isNat,
  chunksWritten: isNat,
  chunkCount: isNat,
  verifySteps: isNat,
  verifyStepsDone: isNat,
  chunks: arrayOf(isBool),
  expectedTag: isStr,
  writtenTag: nullable(isStr),
  rentLamports: isBig,
});

const isPayout = shape({
  bounty: isAddr,
  bountyCreatedSlot: isNat,
  solver: isAddr,
  seq: nullable(isNat),
  amount: isBig,
  slot: isNat,
  signature: isStr,
});

const isIdentity = shape({
  address: isAddr,
  label: isStr,
  kind: oneOf("demo", "wallet", "simulated-creator", "simulated-solver", "issuer"),
});

const isWorld = shape({
  version: oneOf(3),
  seededAt: isNum,
  savedAt: isNum,
  revision: isNat,
  writer: isStr,
  applied: arrayOf(isStr),
  slot: isNat,
  unixMs: isNum,
  lamports: mapOf(isBig),
  bounties: mapOf(isBounty),
  submissions: mapOf(isSubmission),
  mints: mapOf(isMint),
  tokenAccounts: mapOf(isTokenAccount),
  winnerRecords: mapOf(isWinnerRecord),
  proofBuffers: mapOf(isProofBuffer),
  closedBounties: mapOf(isBounty),
  payouts: arrayOf(isPayout),
  identities: arrayOf(isIdentity),
  botSolutions: mapOf(isStr),
  botsEnabled: isBool,
});

/** Whether a parsed value has exactly the shape of a `WorldState` of this version. */
export function isWorldState(value: unknown): value is WorldState {
  return isWorld(value);
}

/** A world from its saved text, or null when it is unreadable or of another shape. */
export function parseWorld(text: string): WorldState | null {
  try {
    const parsed: unknown = JSON.parse(text, reviver);
    return isWorldState(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The saved text of the world, or null when storage is missing or unreadable. */
export function readWorldText(): string | null {
  try {
    return storage()?.getItem(WORLD_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

/**
 * The persisted world, or null when absent, unreadable, of another version or
 * of another shape: the caller then seeds a fresh one. Removes the worlds of
 * earlier layouts.
 */
export function loadWorld(): WorldState | null {
  const s = storage();
  for (const key of LEGACY_WORLD_KEYS) {
    try {
      s?.removeItem(key);
    } catch {
      // Left in place; it is never read.
    }
  }
  const text = readWorldText();
  return text ? parseWorld(text) : null;
}

/**
 * Writes the world and returns the text written; null when storage is missing
 * or full (the world then lives in memory only).
 */
export function saveWorld(state: WorldState): string | null {
  const s = storage();
  if (!s) return null;
  try {
    state.savedAt = Date.now();
    const text = JSON.stringify(state, replacer);
    s.setItem(WORLD_STORAGE_KEY, text);
    return text;
  } catch {
    return null;
  }
}

/** Deletes the persisted world. */
export function deleteWorld(): void {
  try {
    storage()?.removeItem(WORLD_STORAGE_KEY);
  } catch {
    // Nothing to delete from a store that cannot be reached.
  }
}
