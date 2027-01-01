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
import { type ProofUploadAccount, requireMode } from "./accounts.ts";
import {
  type ActionResult,
  buildRecover,
  type ClaimInput,
  type ClaimResult,
  type CloseBountyResult,
  type CommitInput,
  type CommitResult,
  type CreateBountyResult,
  claim,
  claimUpload,
  closeBounty,
  commit,
  createBounty,
  isUploaded,
  type RecoverRentResult,
  type RevealInput,
  type RevealResult,
  readBountyForReveal,
  readForSolve,
  recoverChecks,
  recoverRent,
  reveal,
  runProver,
  type SolveInput,
  type SolveResult,
  solve,
  solveChecks,
} from "./actions.ts";
import type { AssetDescription } from "./assets.ts";
import { assertValidSolution } from "./board.ts";
import { bytesEqual } from "./bytes.ts";
import { readBounty, readClock, readSubmission } from "./chain.ts";
import { computeCommitment } from "./commitment.ts";
import { MODE_COMMIT_REVEAL, REVEAL_GAP } from "./constants.ts";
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
  buildCommit,
  buildCreate,
  buildReveal,
  buildSubmitProof,
  type CreateBountyInput,
  randomId,
  readVaultBalance,
} from "./instructions.ts";
import type { LandingEnvironment } from "./landing.ts";
import { assertProvers, type SolutionProver } from "./provers.ts";
import {
  type BountyFilter,
  type BountyStatus,
  type CommitRevealBountyStatus,
  describeAsset,
  type GetStatusOptions,
  getStatus,
  listBounties,
  listProofUploads,
  listSubmissions,
  listWinnerRecords,
  type ProofBountyStatus,
  type PruneResult,
  pruneSolutions,
  type SubmissionListing,
  type WinnerRecordListing,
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
   * storage where `localStorage` exists, else memory (lost when the process ends). One store must
   * hold the solutions of one cluster only: the default browser store is the same one for every
   * cluster, so with more than one cluster pass each client its own
   * `createBrowserSolutionStore({ prefix })`, with prefixes that do not begin with one another.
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
  /**
   * The provers `solve` may use in proof mode, for example `[arkworksGroth16()]` from
   * `@sudoku-bounty/sdk/provers/arkworks` (spec 7.5 "Provers"). Without one, everything but
   * proving works. The first that supports a bounty's scheme and board size is used.
   */
  readonly provers?: readonly SolutionProver[];
}

/** A built action with no signature: the instructions and the compute limit. */
export type BuiltInstructions = Built;

/** What `instructions.solve` builds; `mode` says which. */
export type BuiltSolve =
  | (Built & {
      readonly mode: "commit-reveal";
      /** The commitment the `commit` carries. */
      readonly commitment: Uint8Array;
    })
  | (Built & {
      readonly mode: "proof";
      readonly scheme: number;
      readonly provingMs: number;
      readonly proofBytes: number;
      readonly winnerRecord: Address;
    });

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
  /**
   * `close_proof_upload`, `close_submission` or `close_winner_record`, by the checks of
   * `recoverRent`; `closes` says which.
   */
  recoverRent(input: { bounty: Address }): Promise<Built & { closes: RecoverRentResult["closed"] }>;
  /**
   * By the bounty's mode: in commit-reveal `commit` for the solution, without the guards of
   * `commit`; in proof mode the checks of `solve`, the proof from the registered prover (the
   * signal ends it), and `submit_proof_*` with the solver's token account created when missing. A
   * scheme whose proof is uploaded is refused before proving (`InvalidStateError`
   * "upload-required"): use the client's `solve`.
   */
  solve(
    input: { bounty: Address; solution: Uint8Array },
    options?: ReadCallOptions,
  ): Promise<BuiltSolve>;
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
  /** The provers registered with the client. */
  readonly provers: readonly SolutionProver[];
  createBounty(input: CreateBountyInput, options?: ActionOptions): Promise<CreateBountyResult>;
  /** Commits in commit-reveal; proves, submits and is paid in proof mode (spec 7.5). */
  solve(input: SolveInput, options?: ActionOptions): Promise<SolveResult>;
  commit(input: CommitInput, options?: ActionOptions): Promise<CommitResult>;
  reveal(input: RevealInput, options?: ActionOptions): Promise<RevealResult>;
  claim(input: ClaimInput, options?: ActionOptions): Promise<ClaimResult>;
  closeBounty(input: { bounty: Address }, options?: ActionOptions): Promise<CloseBountyResult>;
  recoverRent(input: { bounty: Address }, options?: ActionOptions): Promise<RecoverRentResult>;
  getStatus(bounty: Address, options?: GetStatusOptions): Promise<BountyStatus>;
  listBounties(
    filter: BountyFilter & { mode: "commit-reveal" },
    options?: ReadCallOptions,
  ): Promise<CommitRevealBountyStatus[]>;
  listBounties(
    filter: BountyFilter & { mode: "proof" },
    options?: ReadCallOptions,
  ): Promise<ProofBountyStatus[]>;
  listBounties(filter?: BountyFilter, options?: ReadCallOptions): Promise<BountyStatus[]>;
  listSubmissions(
    input: { bounty: Address; winnersOnly?: boolean },
    options?: ReadCallOptions,
  ): Promise<SubmissionListing[]>;
  /** Winner records by bounty (its winners) or by solver (those whose rent can be recovered). */
  listWinnerRecords(
    input: { bounty: Address } | { solver: Address },
    options?: ReadCallOptions,
  ): Promise<WinnerRecordListing[]>;
  /** The proof uploads of a solver, whose rent `recoverRent` returns. */
  listProofUploads(
    input: { solver: Address },
    options?: ReadCallOptions,
  ): Promise<ProofUploadAccount[]>;
  describeAsset(mint: Address, options?: ReadCallOptions): Promise<AssetDescription>;
  /**
   * Deletes stored solutions that spec 8 allows deleting, judged on one finalized read of the
   * clock, the Bounty and the Submission answered at or after the entry's `created_slot`.
   * One store must hold the solutions of one cluster only: a bounty of another cluster does not
   * exist on the one the client is connected to, so its entries would be deleted.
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
    provers: assertProvers(config.provers),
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
    uploading: new Set(),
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
      requireMode(bounty, MODE_COMMIT_REVEAL, "commit");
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
      const bounty = await readBountyForReveal(ctx, input.bounty, false, undefined);
      requireMode(bounty, MODE_COMMIT_REVEAL, "reveal");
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
      requireMode(bounty, MODE_COMMIT_REVEAL, "claim");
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
      const target = await recoverChecks(ctx, input.bounty, identity.address);
      // As the action: not while a `solve` of this client writes the upload. One that starts after
      // this returns is not seen.
      if (target.kind === "proof-upload") claimUpload(ctx, input.bounty, identity.address)();
      return { ...buildRecover(ctx, identity, target), closes: target.kind };
    },
    async solve(input, options) {
      if (!input || typeof input.bounty !== "string") {
        throw new InvalidInputError("bounty", "bounty must be an address.");
      }
      if (!(input.solution instanceof Uint8Array)) {
        throw new InvalidInputError("solution", "solution must be a Uint8Array.");
      }
      const ctx = scope(root, options?.signal);
      const { payer, identity } = ctx.signers();
      const read = await readForSolve(ctx, input.bounty, identity.address);
      const { bounty } = read;
      if (bounty.mode === MODE_COMMIT_REVEAL) {
        assertValidSolution(bounty.boxSide, bounty.cells, input.solution);
        const commitment = await computeCommitment(input.bounty, identity.address, input.solution);
        const built = await buildCommit(ctx, bounty, identity, commitment);
        return { ...built, mode: "commit-reveal", commitment };
      }
      if (isUploaded(bounty.scheme)) {
        throw new InvalidStateError(
          "upload-required",
          "The proof of this bounty's scheme does not fit one transaction. Use the client's solve, which uploads it first.",
          null,
        );
      }
      const prover = await solveChecks(ctx, read, input.solution, payer, identity.address);
      const { proof, provingMs } = await runProver(
        prover,
        bounty,
        input.solution,
        identity.address,
        options?.signal,
      );
      const built = await buildSubmitProof(ctx, bounty, identity, payer, proof);
      return {
        instructions: built.instructions,
        computeUnits: built.computeUnits,
        mode: "proof",
        scheme: bounty.scheme,
        provingMs,
        proofBytes: proof.length,
        winnerRecord: built.winnerRecord,
      };
    },
  };
}

/** The API over a context. */
export function createApi(ctx: SdkContext): SudokuBountyApi {
  return {
    programAddress: ctx.program,
    store: ctx.store,
    provers: ctx.provers,
    createBounty: (input, options) => createBounty(ctx, input, options),
    solve: (input, options) => solve(ctx, input, options),
    commit: (input, options) => commit(ctx, input, options),
    reveal: (input, options) => reveal(ctx, input, options),
    claim: (input, options) => claim(ctx, input, options),
    closeBounty: (input, options) => closeBounty(ctx, input, options),
    recoverRent: (input, options) => recoverRent(ctx, input, options),
    getStatus: (bounty, options) => getStatus(ctx, bounty, options),
    // One implementation behind the overloads, which narrow the result by the mode filter.
    listBounties: ((filter?: BountyFilter, options?: ReadCallOptions) =>
      listBounties(ctx, filter, "confirmed", options?.signal)) as SudokuBountyApi["listBounties"],
    listSubmissions: (input, options) => listSubmissions(ctx, input, "confirmed", options?.signal),
    listWinnerRecords: (input, options) =>
      listWinnerRecords(ctx, input, "confirmed", options?.signal),
    listProofUploads: (input, options) =>
      listProofUploads(ctx, input, "confirmed", options?.signal),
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
