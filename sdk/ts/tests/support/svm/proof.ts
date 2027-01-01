// Proof mode in LiteSVM (spec 7.5, 15.10): a world on the build with proof schemes 1 and 2, the real
// provers behind a cache so that a file makes each proof once, test provers for the cases that need
// one, and a transport that records every read and send and can drop or hide a send. Written from
// the spec; the SDK is used through its public API only.

import {
  type Address,
  generateKeyPairSigner,
  getCompiledTransactionMessageDecoder,
  type KeyPairSigner,
  type Signature,
  type Transaction,
} from "@solana/kit";
import {
  findWinnerRecordPda,
  getSubmitProofSolInstructionDataDecoder,
  getSubmitProofTokenInstructionDataDecoder,
} from "@sudoku-bounty/client";
import { arkworksGroth16 } from "../../../provers/arkworks/index.ts";
import { gnarkGroth16 } from "../../../provers/gnark/index.ts";
import { gnarkPlonk } from "../../../provers/gnark-plonk/index.ts";
import { plonky3Stark } from "../../../provers/plonky3/index.ts";
import {
  createMemorySolutionStore,
  type ProgressReport,
  type ProveInput,
  type SolutionProver,
  type SolutionStore,
  type SudokuBountyConfig,
  type Transport,
} from "../../../src/index.ts";
import { type AssetKind, makeAsset, type TestAsset } from "./assets.ts";
import { board, givens, type Side, solution } from "./boards.ts";
import { Ledger } from "./ledger.ts";
import { createWorld, NOW, PROGRAM_ID, type World } from "./world.ts";

export const EXPIRES_IN = 7_200;
export const EXPIRY = Number(NOW) + EXPIRES_IN;
export const WINNER_RECORD_SIZE = 75;
export const PROOF_LENGTH = 192;

/** The prize per winner of each asset: 0.1 SOL, or 5 tokens of 6 decimals. */
export const prizeOf = (kind: AssetKind): bigint => (kind === "sol" ? 100_000_000n : 5_000_000n);

export const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

// ---------------------------------------------------------------- wallets

let wallets: Promise<KeyPairSigner[]> | null = null;

/** Wallets made once per file, so that a proof made for one is reused in every test of the file. */
export async function walletPool(count: number): Promise<KeyPairSigner[]> {
  wallets ??= Promise.all(Array.from({ length: 12 }, () => generateKeyPairSigner()));
  return (await wallets).slice(0, count);
}

// ---------------------------------------------------------------- provers

const realProvers = new Map<number, SolutionProver>();

/** The real prover of a scheme, in the calling thread. */
export function realProver(scheme: number): SolutionProver {
  let found = realProvers.get(scheme);
  if (found === undefined) {
    found =
      scheme === 1
        ? arkworksGroth16({ worker: false })
        : scheme === 2
          ? gnarkGroth16({ worker: false })
          : scheme === 4
            ? gnarkPlonk({ worker: false })
            : scheme === 5
              ? plonky3Stark({ worker: false })
              : (() => {
                  throw new Error(`no real prover for scheme ${scheme}`);
                })();
    realProvers.set(scheme, found);
  }
  return found;
}

/** Proofs made by the real provers in this file, by statement. */
const proofCache = new Map<string, Promise<Uint8Array>>();

export function statementKey(scheme: number, input: ProveInput): string {
  return [scheme, input.boxSide, input.wallet, hex(input.givens), hex(input.solution)].join("|");
}

/** A proof for this statement, from the real prover; made once per file. */
export function proofFor(scheme: number, input: ProveInput): Promise<Uint8Array> {
  const key = statementKey(scheme, input);
  let found = proofCache.get(key);
  if (found === undefined) {
    const { signal: _signal, ...rest } = input;
    found = realProver(scheme).prove(rest);
    proofCache.set(key, found);
  }
  return found;
}

/** What a test prover was asked, and what it was given back. */
export interface Calls {
  readonly inputs: ProveInput[];
  /** Copies of the arrays of each call, as they were when the prover was called. */
  readonly seen: { givens: Uint8Array; solution: Uint8Array; wallet: Address }[];
}

/** A prover that gives the real prover's proof, made once per file for a statement, and records its calls. */
export function cachedProver(scheme: number): { prover: SolutionProver; calls: Calls } {
  const calls: Calls = { inputs: [], seen: [] };
  const prover: SolutionProver = {
    scheme,
    supports: (side) => side === 2 || side === 3 || side === 4,
    async prove(input) {
      calls.inputs.push(input);
      calls.seen.push({
        givens: new Uint8Array(input.givens),
        solution: new Uint8Array(input.solution),
        wallet: input.wallet,
      });
      return new Uint8Array(await proofFor(scheme, input));
    },
  };
  return { prover, calls };
}

/** A prover whose `prove` is `fn`, for the cases the real one cannot make. */
export function stubProver(
  scheme: number,
  fn: (input: ProveInput) => Promise<Uint8Array> | Uint8Array,
  supports: (side: 2 | 3 | 4) => boolean = () => true,
): { prover: SolutionProver; calls: Calls } {
  const calls: Calls = { inputs: [], seen: [] };
  const prover: SolutionProver = {
    scheme,
    supports,
    async prove(input) {
      calls.inputs.push(input);
      calls.seen.push({
        givens: new Uint8Array(input.givens),
        solution: new Uint8Array(input.solution),
        wallet: input.wallet,
      });
      return fn(input);
    },
  };
  return { prover, calls };
}

// -------------------------------------------------------------- transport

/** One send the client made. */
export interface Send {
  readonly signature: Signature;
  readonly transaction: Transaction;
  /** The proof bytes of its `submit_proof_*` instruction, null when it has none. */
  readonly proof: Uint8Array | null;
  /** Whether it was the first send of that signature (a resend is not). */
  readonly first: boolean;
}

export type SendAction = "drop" | "hide" | undefined;

export interface Spy {
  readonly transport: Transport;
  /** Every send, resends included. */
  readonly sends: Send[];
  /** The sends that carry a proof, the first of each signature. */
  readonly versions: () => Send[];
  /** Reads and progress reports in the order they happened. */
  readonly events: (
    | { type: "read"; addresses: readonly Address[] }
    | { type: "progress"; report: ProgressReport }
  )[];
  /** The progress callback that fills `events` and `reports`. */
  readonly progress: (report: ProgressReport) => void;
  readonly reports: ProgressReport[];
  /**
   * Decides what happens to each first send of a signature, in the order they are made, from 0.
   * `drop`: the node never sees it, nor any resend of it. `hide`: it lands, and the node never reports its status.
   * Returning nothing forwards it. The function may change the chain first.
   */
  onSend: ((version: number, send: Send) => Promise<SendAction> | SendAction) | null;
}

/** The proof of a `submit_proof_*` instruction in a transaction, or null. */
export function proofOf(transaction: Transaction): Uint8Array | null {
  // Legacy and version 0 messages, which the SDK builds, have these fields.
  const message = getCompiledTransactionMessageDecoder().decode(
    transaction.messageBytes,
  ) as unknown as {
    staticAccounts: readonly Address[];
    instructions: readonly { programAddressIndex: number; data?: Uint8Array }[];
  };
  const program = message.staticAccounts.indexOf(PROGRAM_ID);
  for (const instruction of message.instructions) {
    if (instruction.programAddressIndex !== program || instruction.data === undefined) continue;
    const data = new Uint8Array(instruction.data);
    if (data[0] === 9)
      return new Uint8Array(getSubmitProofSolInstructionDataDecoder().decode(data).proof);
    if (data[0] === 10) {
      return new Uint8Array(getSubmitProofTokenInstructionDataDecoder().decode(data).proof);
    }
  }
  return null;
}

/** Wraps a transport so that every read and send is recorded and a send can be dropped or hidden. */
export function spyOn(inner: Transport): Spy {
  const sends: Send[] = [];
  const events: Spy["events"] = [];
  const reports: ProgressReport[] = [];
  const hidden = new Set<Signature>();
  const dropped = new Set<Signature>();
  const seen = new Set<Signature>();
  let versions = 0;
  const spy: Spy = {
    transport: null as unknown as Transport,
    sends,
    versions: () => sends.filter((s) => s.first && s.proof !== null),
    events,
    reports,
    progress(report) {
      reports.push(report);
      events.push({ type: "progress", report });
    },
    onSend: null,
  };
  const transport: Transport = {
    ...inner,
    async getAccount(address, options) {
      events.push({ type: "read", addresses: [address] });
      return inner.getAccount(address, options);
    },
    async getAccounts(addresses, options) {
      events.push({ type: "read", addresses: [...addresses] });
      return inner.getAccounts(addresses, options);
    },
    async sendTransaction(transaction, signature, options) {
      const first = !seen.has(signature);
      seen.add(signature);
      const send: Send = { signature, transaction, proof: proofOf(transaction), first };
      sends.push(send);
      let action: SendAction;
      if (first) {
        if (spy.onSend !== null) action = await spy.onSend(versions, send);
        versions++;
      }
      // A dropped version stays dropped: its resends never reach the node either.
      if (action === "drop") dropped.add(signature);
      if (dropped.has(signature)) return { preflight: "passed" };
      if (action === "hide") hidden.add(signature);
      return inner.sendTransaction(transaction, signature, options);
    },
    async getSignatureStatuses(signatures, options) {
      const answer = await inner.getSignatureStatuses(signatures, options);
      return {
        ...answer,
        statuses: answer.statuses.map((status, i) => {
          const signature = signatures[i];
          return signature !== undefined && hidden.has(signature) ? null : status;
        }),
      };
    },
  };
  (spy as { transport: Transport }).transport = transport;
  return spy;
}

// ------------------------------------------------------------------ store

/** A memory store that records the name of every method called on it. */
export function recordingStore(): SolutionStore & { readonly calls: string[] } {
  const inner = createMemorySolutionStore();
  const calls: string[] = [];
  const note =
    <A extends unknown[], R>(name: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      calls.push(name);
      return fn(...args);
    };
  return {
    kind: inner.kind,
    calls,
    put: note("put", inner.put.bind(inner)),
    get: note("get", inner.get.bind(inner)),
    list: note("list", inner.list.bind(inner)),
    addPending: note("addPending", inner.addPending.bind(inner)),
    clearPending: note("clearPending", inner.clearPending.bind(inner)),
    delete: note("delete", inner.delete.bind(inner)),
  };
}

// ------------------------------------------------------------------ setup

export interface ProofSetupOptions {
  readonly kind?: AssetKind;
  readonly solvers?: number;
  readonly side?: Side;
  readonly scheme?: number;
  readonly winners?: number;
  /** The prover every solver's client registers; default: the real prover, cached. */
  readonly prover?: SolutionProver | null;
  readonly build?: "plain" | "devnet";
  /** The token mint has a freeze authority (SPL Token and Token-2022 without extensions). */
  readonly freeze?: boolean;
  readonly config?: Partial<SudokuBountyConfig>;
}

export async function proofSetup(options: ProofSetupOptions = {}) {
  const kind = options.kind ?? "sol";
  const side = options.side ?? 2;
  const scheme = options.scheme ?? 1;
  const world = await createWorld({ build: options.build ?? "devnet" });
  const asset = await makeAsset(world, kind, { freeze: options.freeze === true });
  const creator = await world.actor();
  if (!asset.isSol) await asset.fund(creator.address, 1_000_000_000n);
  const people = await walletPool(options.solvers ?? 2);
  for (const p of people) world.fund(p.address, 100_000_000_000n);
  const spy = spyOn(world.transport);
  const cached = options.prover === undefined ? cachedProver(scheme) : null;
  const prover =
    options.prover === undefined ? (cached as { prover: SolutionProver }).prover : options.prover;
  const provers = prover === null ? [] : [prover];
  const stores = people.map(() => recordingStore());
  const clients = people.map((p, i) =>
    world.client(p, {
      transport: spy.transport,
      store: stores[i] as SolutionStore,
      config: { provers, ...options.config },
    }),
  );
  const creatorClient = world.client(creator);
  const reader = world.readClient();
  const ledger = new Ledger(world, asset);
  await ledger.track(creator.address, "creator");
  for (const [i, p] of people.entries()) await ledger.track(p.address, `solver ${i}`);
  return {
    world,
    asset,
    kind,
    side,
    scheme,
    creator,
    people,
    clients,
    stores,
    creatorClient,
    reader,
    ledger,
    spy,
    calls: cached?.calls ?? null,
    board: board(side),
    givens: givens(side),
    solution: solution(side),
    prize: prizeOf(kind),
    winners: options.winners ?? 2,
  };
}

export type ProofSetup = Awaited<ReturnType<typeof proofSetup>>;

/** Creates the proof-mode bounty of the setup and checks the deposit exactly. */
export async function createProofBounty(
  s: ProofSetup,
  overrides: {
    winners?: number;
    id?: bigint;
    scheme?: number;
    expiresIn?: number;
    /** Leave the ledger alone: the test does its own accounting, or creates more than one bounty. */
    untracked?: boolean;
  } = {},
) {
  const winners = overrides.winners ?? s.winners;
  const created = await s.creatorClient.sudokuBounty.createBounty({
    board: s.board,
    prize: s.asset.prize(s.prize),
    winners,
    schedule: {
      scheme: overrides.scheme ?? s.scheme,
      expiresIn: overrides.expiresIn ?? EXPIRES_IN,
    },
    id: overrides.id ?? 2_000_003n,
  });
  const total = s.prize * BigInt(winners);
  const rentBounty = s.world.rent(536);
  if (overrides.untracked === true)
    return { ...created, vault: null as Address | null, total, rentBounty };
  await s.ledger.track(created.bounty, "bounty");
  let vault: Address | null = null;
  if (s.asset.isSol) {
    s.ledger.lamports(s.creator.address, -(rentBounty + total));
  } else {
    vault = await s.asset.ata(created.bounty);
    const rentVault = s.world.lamportsOf(vault as Address);
    s.ledger.lamports(s.creator.address, -(rentBounty + rentVault));
    s.ledger.tokens(s.creator.address, -total);
    await s.ledger.track(vault as Address, "vault");
  }
  await s.ledger.check("after create");
  return { ...created, vault, total, rentBounty };
}

export type ProofCreated = Awaited<ReturnType<typeof createProofBounty>>;

/** The winner record address of `(bounty, solver)`. */
export async function recordAddress(bounty: Address, solver: Address): Promise<Address> {
  return (await findWinnerRecordPda({ bounty, solver }))[0];
}

/** What one win moves, in the ledger: the prize in, the record's rent out, the bounty or vault down. */
export function expectWin(s: ProofSetup, created: ProofCreated, solver: Address) {
  s.ledger.prize(solver, s.prize);
  s.ledger.lamports(solver, -s.world.rent(WINNER_RECORD_SIZE));
  // The Bounty's entry holds the SOL prize, or the vault's tokens: the vault is the Bounty's token account.
  s.ledger.prize(created.bounty, -s.prize);
}

export type { TestAsset, World };

/** The SDK of solver `i` of the setup. */
export function api(s: ProofSetup, i: number) {
  const client = s.clients[i];
  if (client === undefined) throw new Error(`no solver ${i}`);
  return client.sudokuBounty;
}
