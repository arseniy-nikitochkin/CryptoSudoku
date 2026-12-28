/**
 * Accounts, boards, clients and recorders for the landing tests. Account bytes
 * are written with the generated encoders, so a test controls every field.
 */

import {
  type Address,
  createClient,
  extendClient,
  type Signature,
  type TransactionSigner,
} from "@solana/kit";
import {
  findBountyPda,
  findSubmissionPda,
  getBountyEncoder,
  getSubmissionEncoder,
  SUDOKU_BOUNTY_PROGRAM_ADDRESS,
} from "@sudoku-bounty/client";
import {
  type AccountSnapshot,
  computeCommitment,
  type ProgressReport,
  type SolutionStore,
  type StoredSolution,
  sudokuBounty,
} from "../../../src/index.ts";
import type { FakeWorld } from "./world.ts";

export const PROGRAM = SUDOKU_BOUNTY_PROGRAM_ADDRESS as Address;
export const ZERO_ADDRESS = "11111111111111111111111111111111" as Address;

/** Two different 4x4 solutions that agree on the first cell, the only given. */
export const SOLUTION_A = Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1]);
export const SOLUTION_B = Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 4, 3, 2, 1, 2, 1, 4, 3]);
export const GIVENS = Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

export interface BountyOptions {
  readonly creator: Address;
  readonly id?: bigint;
  readonly asset?: 0 | 1 | 2;
  readonly maxWinners?: number;
  readonly winners?: readonly number[];
  readonly claimed?: number;
  readonly refunded?: boolean;
  readonly createdSlot?: bigint;
  readonly commitDeadline: number;
  readonly revealDeadline: number;
  readonly commitCount?: number;
  readonly prizePerWinner?: bigint;
  readonly mint?: Address;
  readonly vault?: Address;
}

export interface BountyFixture {
  readonly address: Address;
  readonly options: BountyOptions;
}

/** Writes a Bounty into the world and returns its address. */
export async function putBounty(
  world: FakeWorld,
  options: BountyOptions,
  visible: "all" | "now" = "all",
): Promise<BountyFixture> {
  const id = options.id ?? 1n;
  const [address, bump] = await findBountyPda(
    { creator: options.creator, id },
    { programAddress: PROGRAM },
  );
  const winners = [...(options.winners ?? [])];
  const data = getBountyEncoder().encode({
    version: 1,
    bump,
    asset: options.asset ?? 0,
    boxSide: 2,
    maxWinners: options.maxWinners ?? 2,
    winnersLen: winners.length,
    claimed: options.claimed ?? 0,
    refunded: options.refunded ? 1 : 0,
    mode: 0,
    schemes: 0,
    creator: options.creator,
    mint: options.mint ?? ZERO_ADDRESS,
    vault: options.vault ?? ZERO_ADDRESS,
    id,
    prizePerWinner: options.prizePerWinner ?? 1_000_000n,
    createdSlot: options.createdSlot ?? 777n,
    commitDeadline: BigInt(options.commitDeadline),
    revealDeadline: BigInt(options.revealDeadline),
    commitCount: options.commitCount ?? 0,
    winners: [...winners, ...new Array<number>(32 - winners.length).fill(0)],
    cells: Uint8Array.from([...GIVENS, ...new Array<number>(256 - GIVENS.length).fill(0)]),
  });
  world.setAccount(
    address,
    {
      address,
      owner: PROGRAM,
      lamports: 5_000_000n,
      data: new Uint8Array(data),
      executable: false,
    },
    visible,
  );
  return { address, options };
}

export interface SubmissionOptions {
  readonly bounty: Address;
  readonly solver: Address;
  readonly commitment: Uint8Array;
  readonly state?: 1 | 2;
  readonly seq?: number;
  readonly bountyCreatedSlot?: bigint;
  readonly lamports?: bigint;
}

/** A Submission account, not yet in any world. */
export async function buildSubmission(
  options: SubmissionOptions,
): Promise<{ address: Address; snapshot: AccountSnapshot }> {
  const [address, bump] = await findSubmissionPda(
    { bounty: options.bounty, solver: options.solver },
    { programAddress: PROGRAM },
  );
  const data = getSubmissionEncoder().encode({
    version: 1,
    bump,
    state: options.state ?? 1,
    bounty: options.bounty,
    solver: options.solver,
    commitment: options.commitment,
    seq: options.seq ?? 0,
    bountyCreatedSlot: options.bountyCreatedSlot ?? 777n,
  });
  return {
    address,
    snapshot: {
      address,
      owner: PROGRAM,
      lamports: options.lamports ?? 1_500_000n,
      data: new Uint8Array(data),
      executable: false,
    },
  };
}

/** Writes a Submission into the world and returns its address. */
export async function putSubmission(
  world: FakeWorld,
  options: SubmissionOptions,
  visible: "all" | "now" = "all",
): Promise<Address> {
  const { address, snapshot } = await buildSubmission(options);
  world.setAccount(address, snapshot, visible);
  return address;
}

export async function submissionAddress(bounty: Address, solver: Address): Promise<Address> {
  return (await findSubmissionPda({ bounty, solver }, { programAddress: PROGRAM }))[0];
}

export async function commitmentOf(
  bounty: Address,
  solver: Address,
  solution: Uint8Array,
): Promise<Uint8Array> {
  return computeCommitment(bounty, solver, solution);
}

export interface ClientOptions {
  readonly world: FakeWorld;
  /** Payer and identity. Omitted: a client with no wallet. */
  readonly wallet?: TransactionSigner;
  /** A separate fee payer (`client.payer`); the wallet stays the identity. */
  readonly feePayer?: TransactionSigner;
  readonly store?: SolutionStore;
  readonly pollMs?: number;
  readonly readRetries?: number;
}

/** A client over the fake, composed by hand as in spec 7.3. */
export function makeClient(options: ClientOptions) {
  const wallet = options.wallet;
  // `use` hands a plugin the client it was called on, so the signers are added by a plugin.
  const withWallet = createClient().use((client) =>
    wallet ? extendClient(client, { payer: options.feePayer ?? wallet, identity: wallet }) : client,
  );
  return withWallet.use(
    sudokuBounty({
      transport: options.world,
      scheduler: options.world,
      ...(options.store ? { store: options.store } : {}),
      ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
      ...(options.readRetries === undefined ? {} : { readRetries: options.readRetries }),
    }),
  );
}

/** Collects progress reports. */
export function recorder() {
  const reports: ProgressReport[] = [];
  return { reports, onProgress: (r: ProgressReport) => void reports.push(r) };
}

export function of<T extends ProgressReport["type"]>(
  reports: readonly ProgressReport[],
  type: T,
): Extract<ProgressReport, { type: T }>[] {
  return reports.filter((r): r is Extract<ProgressReport, { type: T }> => r.type === type);
}

/** Runs `promise` to its rejection and returns the error; fails the test when it resolves. */
export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected the call to reject, but it resolved.");
}

function reviver(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) return Array.from(value);
  if (value instanceof Error) {
    return { name: value.name, message: value.message, cause: value.cause };
  }
  return value;
}

/** Everything about a value that could carry a secret, as text. */
export function everything(value: unknown): string {
  const seen = new Set<unknown>();
  const walk = (v: unknown, depth: number): string => {
    if (depth > 6 || v === null || v === undefined) return "";
    if (typeof v !== "object") return String(v);
    if (seen.has(v)) return "";
    seen.add(v);
    if (v instanceof Uint8Array) return Array.from(v).join(",");
    const parts: string[] = [];
    if (v instanceof Error) parts.push(v.name, v.message, v.stack ?? "");
    for (const key of Object.getOwnPropertyNames(v)) {
      parts.push(key, walk((v as Record<string, unknown>)[key], depth + 1));
    }
    return parts.join(" ");
  };
  return `${JSON.stringify(value, reviver) ?? ""} ${walk(value, 0)}`;
}

/** Whether text mentions a solution in any common rendering. */
export function mentionsSolution(text: string, solution: Uint8Array): boolean {
  const digits = Array.from(solution).join("");
  const comma = Array.from(solution).join(",");
  const commaSpace = Array.from(solution).join(", ");
  const hex = Buffer.from(solution).toString("hex");
  const b64 = Buffer.from(solution).toString("base64");
  return [digits, comma, commaSpace, hex, b64].some((needle) => text.includes(needle));
}

/** An entry for a store. */
export function entry(
  fields: Pick<StoredSolution, "bounty" | "solver" | "createdSlot" | "commitment" | "solution"> & {
    pending?: StoredSolution["pending"];
  },
): StoredSolution {
  return { ...fields, pending: fields.pending ?? [] };
}

export function attempt(signature: string, lastValidBlockHeight: bigint) {
  return { signature: signature as Signature, lastValidBlockHeight };
}
