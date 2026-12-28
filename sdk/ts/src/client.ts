/**
 * The client: `sudokuBounty(config)`, a Solana Kit plugin that adds
 * `client.sudokuBounty`, and `createSudokuBountyClient`, a shortcut that
 * composes a client from a wallet and a cluster (spec 7.3).
 *
 * The plugin never touches `client.payer` or `client.identity` until an
 * action is about to sign, so reads work with no wallet connected.
 */

import {
  type Address,
  createClient,
  createSolanaRpc,
  extendClient,
  type Rpc,
  type TransactionSigner,
} from "@solana/kit";
import { rpcConnection } from "@solana/kit-plugin-rpc";
import { SUDOKU_BOUNTY_PROGRAM_ADDRESS } from "@sudoku-bounty/client";
import { type BountyAccount, decodeBounty } from "./accounts.ts";
import {
  type ActionResult,
  type ClaimInput,
  type ClaimResult,
  type CloseBountyResult,
  type CommitInput,
  type CommitResult,
  type CreateBountyResult,
  claim,
  closeBounty,
  commit,
  createBounty,
  type RecoverRentResult,
  type RevealInput,
  type RevealResult,
  recoverRent,
  reveal,
} from "./actions.ts";
import { type AssetDescription, readSnapshot } from "./assets.ts";
import { assertValidSolution } from "./board.ts";
import { bytesEqual } from "./bytes.ts";
import { readBounty, readClock, readSubmission } from "./chain.ts";
import { computeCommitment } from "./commitment.ts";
import { REVEAL_GAP } from "./constants.ts";
import { type ActionOptions, readSigners, type SdkContext, scope } from "./context.ts";
import {
  InvalidInputError,
  InvalidStateError,
  SolutionMismatchError,
  WalletRequiredError,
  WrongPhaseError,
} from "./errors.ts";
import {
  type Built,
  buildClaim,
  buildClaimPart,
  buildClose,
  buildCloseSubmission,
  buildCommit,
  buildCreate,
  buildReveal,
  type CreateBountyInput,
  randomId,
  readVaultBalance,
} from "./instructions.ts";
import type { LandingEnvironment } from "./landing.ts";
import {
  type BountyFilter,
  type BountyStatus,
  describeAsset,
  type GetStatusOptions,
  getStatus,
  listBounties,
  listSubmissions,
  type PruneResult,
  pruneSolutions,
  type SubmissionListing,
} from "./reads.ts";
import { DEFAULT_READ_TIMEOUT_MS } from "./retry.ts";
import { createRpcTransport, type SudokuRpcApi } from "./rpc.ts";
import {
  createBrowserSolutionStore,
  createMemorySolutionStore,
  type SolutionStore,
} from "./stores.ts";
import { realScheduler, type Scheduler, type Transport } from "./transport.ts";

/** Configuration of the plugin. */
export interface SudokuBountyConfig {
  /** Overrides the generated program address. Tests and local validators need it. */
  readonly programAddress?: Address;
  /** The network. Default: an RPC transport over `client.rpc`. */
  readonly transport?: Transport;
  /** All waiting. Default: real timers. */
  readonly scheduler?: Scheduler;
  /**
   * Where solutions are kept between commit and reveal. Default: browser
   * storage where `localStorage` exists, else memory (lost when the process ends).
   */
  readonly store?: SolutionStore;
  /** Milliseconds between status polls. Default 1,000. */
  readonly pollMs?: number;
  /**
   * Milliseconds of pauses a call spends repeating failed reads, in all, before it ends (spec 7.2
   * "Failed reads"); one budget for the whole call. Default 120,000. A `commit` and a `reveal`
   * that have read their deadline repeat until the deadline instead.
   */
  readonly readTimeoutMs?: number;
  /** @deprecated Ignored. Failed reads are repeated for `readTimeoutMs` (spec 7.2 "Failed reads"). */
  readonly readRetries?: number;
}

/** A built action with no signature: the instructions and the compute limit. */
export type BuiltInstructions = Built;

/** Instruction-level forms of the actions (spec 7.3). They read the chain, send nothing and report no progress. */
export interface SudokuBountyInstructions {
  /** `create_bounty_*` for the connected wallet, with the id given or random. */
  createBounty(input: CreateBountyInput): Promise<Built & { bounty: Address; id: bigint }>;
  /** `commit` for a solution or a ready commitment. Applies neither the repeat-commit guard nor the pending-commit guard. */
  commit(input: {
    bounty: Address;
    solution?: Uint8Array;
    commitment?: Uint8Array;
  }): Promise<Built>;
  /** `reveal`, with the claim when `seq < N` and it can be paid. Applies the reveal gate. */
  reveal(input: Omit<RevealInput, "waitForOpening">): Promise<Built>;
  /** `claim_*` for the caller or a named solver. */
  claim(input: ClaimInput): Promise<Built>;
  /** `close_bounty_*`. */
  closeBounty(input: { bounty: Address }): Promise<Built>;
  /** `close_submission`. */
  recoverRent(input: { bounty: Address }): Promise<Built>;
}

/** Options of the read functions. */
export interface ReadCallOptions {
  /** Stops the repeating of failed reads. */
  readonly signal?: AbortSignal;
}

/** What `client.sudokuBounty` offers. */
export interface SudokuBountyApi {
  readonly programAddress: Address;
  readonly store: SolutionStore;
  createBounty(input: CreateBountyInput, options?: ActionOptions): Promise<CreateBountyResult>;
  commit(input: CommitInput, options?: ActionOptions): Promise<CommitResult>;
  reveal(input: RevealInput, options?: ActionOptions): Promise<RevealResult>;
  claim(input: ClaimInput, options?: ActionOptions): Promise<ClaimResult>;
  closeBounty(input: { bounty: Address }, options?: ActionOptions): Promise<CloseBountyResult>;
  recoverRent(input: { bounty: Address }, options?: ActionOptions): Promise<RecoverRentResult>;
  getStatus(bounty: Address, options?: GetStatusOptions): Promise<BountyStatus>;
  listBounties(filter?: BountyFilter, options?: ReadCallOptions): Promise<BountyStatus[]>;
  listSubmissions(
    input: { bounty: Address; winnersOnly?: boolean },
    options?: ReadCallOptions,
  ): Promise<SubmissionListing[]>;
  describeAsset(mint: Address, options?: ReadCallOptions): Promise<AssetDescription>;
  /**
   * Deletes stored solutions that spec 8 allows deleting, judged on one finalized read of the
   * clock, the Bounty and the Submission answered at or after the entry's `created_slot`.
   */
  pruneSolutions(
    filter?: { bounty?: Address; solver?: Address },
    options?: ReadCallOptions,
  ): Promise<PruneResult>;
  readonly instructions: SudokuBountyInstructions;
}

function defaultStore(): SolutionStore {
  try {
    if (globalThis.localStorage) return createBrowserSolutionStore();
  } catch {
    // The browser refuses storage: fall through to memory.
  }
  return createMemorySolutionStore();
}

/** Builds the context from a client. */
function createContext(client: object, config: SudokuBountyConfig): SdkContext {
  const holder = client as { rpc?: Rpc<SudokuRpcApi>; payer?: unknown; identity?: unknown };
  const transport =
    config.transport ??
    (() => {
      if (!holder.rpc) {
        throw new InvalidInputError(
          "transport",
          "The client has no rpc: add an RPC plugin or pass a transport to sudokuBounty().",
        );
      }
      return createRpcTransport(holder.rpc);
    })();
  const env: LandingEnvironment = {
    transport,
    scheduler: config.scheduler ?? realScheduler,
    pollMs: config.pollMs ?? 1_000,
    readTimeoutMs: config.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS,
  };
  let counter = 0;
  return {
    transport,
    scheduler: env.scheduler,
    program: config.programAddress ?? (SUDOKU_BOUNTY_PROGRAM_ADDRESS as Address),
    store: config.store ?? defaultStore(),
    memoryStore: createMemorySolutionStore(),
    env,
    signers: () => readSigners(() => ({ payer: holder.payer, identity: holder.identity })),
    identityAddress() {
      try {
        // The actor is `identity`; the fee payer never stands in for it (spec 7.3).
        const identity = holder.identity as TransactionSigner | undefined;
        return identity?.address ?? null;
      } catch {
        return null;
      }
    },
    pendingCommits: new Set(),
    landedCommits: new Map(),
    readTimeoutMs: config.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS,
    nextTxId: () => `tx-${++counter}`,
  };
}

function buildInstructionApi(root: SdkContext): SudokuBountyInstructions {
  // Reads repeat on failure like those of the actions (spec 7.2 "Failed reads"), with one read
  // budget for each call of a function, not one for the client's life.
  const fresh = () => scope(root, undefined);
  return {
    async createBounty(input) {
      const ctx = fresh();
      const { identity } = ctx.signers();
      const built = await buildCreate(ctx, input, identity, input.id ?? randomId());
      return built;
    },
    async commit(input) {
      const ctx = fresh();
      const { identity } = ctx.signers();
      const bounty = await readBounty(ctx, input.bounty, "confirmed");
      let commitment = input.commitment;
      if (commitment === undefined) {
        if (!(input.solution instanceof Uint8Array)) {
          throw new InvalidInputError("solution", "Give a solution or a commitment.");
        }
        assertValidSolution(bounty.boxSide, bounty.cells, input.solution);
        commitment = await computeCommitment(input.bounty, identity.address, input.solution);
      }
      return buildCommit(ctx, bounty, identity, commitment);
    },
    async reveal(input) {
      const ctx = fresh();
      const { payer, identity } = ctx.signers();
      const bounty = await readBounty(ctx, input.bounty, "finalized");
      const clock = await readClock(ctx, "finalized");
      const opensAt = bounty.commitDeadline + REVEAL_GAP;
      if (clock.now < opensAt || clock.now >= bounty.revealDeadline) {
        throw new WrongPhaseError(
          "reveal",
          clock.now < opensAt ? "RevealNotOpen" : "RevealClosed",
          "Reveals are not open by the chain's finalized clock.",
          clock.now,
          clock.now < opensAt ? opensAt : null,
          clock.now < opensAt ? null : bounty.revealDeadline,
        );
      }
      const { submission } = await readSubmission(ctx, input.bounty, identity.address, "finalized");
      if (submission === null) {
        throw new InvalidStateError("no-submission", "This solver has no submission here.", null);
      }
      if (input.solution === undefined) {
        throw new InvalidInputError("solution", "The instruction-level reveal needs the solution.");
      }
      const given = await computeCommitment(input.bounty, identity.address, input.solution);
      if (!bytesEqual(given, submission.commitment)) throw new SolutionMismatchError();
      const claimPart =
        input.claim !== false && submission.seq < bounty.maxWinners
          ? await buildClaimPart(ctx, bounty, submission, identity, payer)
          : null;
      return buildReveal(ctx, bounty, submission, identity, input.solution, claimPart);
    },
    async claim(input) {
      const ctx = fresh();
      const { payer, identity } = ctx.signers();
      const bounty = await readBounty(ctx, input.bounty, "confirmed");
      const solver = input.solver ?? identity.address;
      const { submission } = await readSubmission(ctx, input.bounty, solver, "confirmed");
      if (submission === null) {
        throw new InvalidStateError("no-submission", "The solver has no submission here.", null);
      }
      const signer = solver === identity.address ? identity : null;
      return buildClaim(await buildClaimPart(ctx, bounty, submission, signer, payer));
    },
    async closeBounty(input) {
      const ctx = fresh();
      const { payer, identity } = ctx.signers();
      const bounty = await readBounty(ctx, input.bounty, "confirmed");
      return buildClose(ctx, bounty, identity, payer, await readVaultBalance(ctx, bounty));
    },
    async recoverRent(input) {
      const ctx = fresh();
      const { identity } = ctx.signers();
      const { submission } = await readSubmission(ctx, input.bounty, identity.address, "confirmed");
      if (submission === null) {
        throw new InvalidStateError("no-submission", "This solver has no submission here.", null);
      }
      const decoded = decodeBounty(
        input.bounty,
        await readSnapshot(ctx.transport, input.bounty, "confirmed"),
        ctx.program,
      );
      // Only a truly absent Bounty is absent (spec 5.3, 7.2); any other account is the typed error.
      let bounty: BountyAccount | null = null;
      if (decoded.ok) bounty = decoded.account;
      else if (decoded.error.reason !== "not-found") throw decoded.error;
      return buildCloseSubmission(ctx, identity, submission, bounty?.boxSide ?? 2);
    },
  };
}

/** The API over a context. */
export function createApi(ctx: SdkContext): SudokuBountyApi {
  return {
    programAddress: ctx.program,
    store: ctx.store,
    createBounty: (input, options) => createBounty(ctx, input, options),
    commit: (input, options) => commit(ctx, input, options),
    reveal: (input, options) => reveal(ctx, input, options),
    claim: (input, options) => claim(ctx, input, options),
    closeBounty: (input, options) => closeBounty(ctx, input, options),
    recoverRent: (input, options) => recoverRent(ctx, input, options),
    getStatus: (bounty, options) => getStatus(ctx, bounty, options),
    listBounties: (filter, options) => listBounties(ctx, filter, "confirmed", options?.signal),
    listSubmissions: (input, options) => listSubmissions(ctx, input, "confirmed", options?.signal),
    describeAsset: (mint, options) => describeAsset(ctx, mint, "confirmed", options?.signal),
    pruneSolutions: (filter, options) => pruneSolutions(ctx, filter, options),
    instructions: buildInstructionApi(ctx),
  };
}

/**
 * The Solana Kit plugin: `createClient().use(...).use(sudokuBounty())` adds
 * `client.sudokuBounty`. The client needs `rpc` (unless `config.transport` is
 * given) and, for actions that sign, `payer` (the fee payer) and `identity`
 * (the actor), both read only when an action is about to sign. Neither stands
 * in for the other: an action without an identity fails with `WalletRequiredError`.
 */
export function sudokuBounty(config: SudokuBountyConfig = {}) {
  return <T extends object>(client: T) =>
    extendClient(client, { sudokuBounty: createApi(createContext(client, config)) });
}

/** Cluster names `createSudokuBountyClient` knows. */
export type Cluster = "devnet" | "testnet" | "mainnet-beta" | "localnet";

const CLUSTER_URLS: Readonly<Record<Cluster, string>> = {
  devnet: "https://api.devnet.solana.com",
  testnet: "https://api.testnet.solana.com",
  "mainnet-beta": "https://api.mainnet-beta.solana.com",
  localnet: "http://127.0.0.1:8899",
};

/** Options of `createSudokuBountyClient`. */
export type CreateSudokuBountyClientOptions = SudokuBountyConfig & {
  /** A Kit `TransactionPartialSigner` or `TransactionModifyingSigner`. Optional: reads need none. */
  readonly wallet?: TransactionSigner;
  /** A separate fee payer; default the wallet. */
  readonly feePayer?: TransactionSigner;
} & (
    | { readonly cluster: Cluster; readonly rpcUrl?: never }
    | { readonly rpcUrl: string; readonly cluster?: never }
    | { readonly transport: Transport; readonly cluster?: never; readonly rpcUrl?: never }
  );

/**
 * Creates a client with one call: an RPC connection to `cluster` or `rpcUrl`
 * (or a given `transport`), the wallet as `payer` and `identity`, and the
 * plugin. A wallet that can only sign and send by itself is refused with
 * `WalletUnsupportedError` when an action is about to sign.
 *
 * Without a wallet, `client.payer` and `client.identity` throw
 * `WalletRequiredError`; reads work.
 */
export async function createSudokuBountyClient(options: CreateSudokuBountyClientOptions) {
  const base = createClient();
  const url =
    "cluster" in options && options.cluster ? CLUSTER_URLS[options.cluster] : options.rpcUrl;
  const withRpc =
    url === undefined
      ? base
      : (base.use(rpcConnection(createSolanaRpc(url))) as unknown as typeof base);
  // The fee payer pays fees and token-account rent only; it never acts as creator or solver (spec 7.3).
  const payer = options.feePayer ?? options.wallet;
  const identity = options.wallet;
  // Added through `use`: a later plugin is given the client that `use` belongs to,
  // so getters put on with a bare `extendClient` would not reach `sudokuBounty`.
  const withSigners = withRpc.use((client) =>
    extendClient(client, {
      get payer(): TransactionSigner {
        if (!payer) throw new WalletRequiredError();
        return payer;
      },
      get identity(): TransactionSigner {
        if (!identity) throw new WalletRequiredError();
        return identity;
      },
    }),
  );
  const {
    cluster: _cluster,
    rpcUrl: _rpcUrl,
    wallet: _wallet,
    feePayer: _feePayer,
    ...config
  } = options as SudokuBountyConfig & {
    cluster?: Cluster;
    rpcUrl?: string;
    wallet?: TransactionSigner;
    feePayer?: TransactionSigner;
  };
  return withSigners.use(sudokuBounty(config));
}

export type { ActionResult };
