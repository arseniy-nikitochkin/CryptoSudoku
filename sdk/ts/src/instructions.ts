/**
 * Instruction builders in task terms (spec 7.2 "Task terms"). Each validates
 * its input at run time (callers may use plain JavaScript), reads what it
 * needs from the chain, derives every address and returns the program's
 * instructions with the compute limit for them. Nothing is signed or sent.
 *
 * They call the generated instruction functions directly, always with the
 * token program passed explicitly. They do not use the generated plugin.
 */

import type { Address, Instruction, TransactionSigner } from "@solana/kit";
import { getCreateAssociatedTokenIdempotentInstruction } from "@solana-program/token";
import {
  getClaimSolInstruction,
  getClaimTokenInstruction,
  getCloseBountySolInstruction,
  getCloseBountyTokenInstruction,
  getCloseProofUploadInstruction,
  getCloseSubmissionInstruction,
  getCloseWinnerRecordInstruction,
  getCommitInstruction,
  getCreateBountySolInstruction,
  getCreateBountyTokenInstruction,
  getResizeProofUploadInstruction,
  getRevealInstruction,
  getSubmitProofSolInstruction,
  getSubmitProofTokenInstruction,
  getSubmitUploadedProofSolInstruction,
  getSubmitUploadedProofTokenInstruction,
  getWriteProofUploadInstruction,
} from "@sudoku-bounty/client";
import {
  type BountyAccount,
  type Derived,
  deriveBounty,
  deriveProofUpload,
  deriveSubmission,
  deriveWinnerRecord,
  type SubmissionAccount,
  tokenProgramOf,
  type WinnerRecordAccount,
} from "./accounts.ts";
import {
  type AssetDescription,
  assertCanReceive,
  assertMintAccepted,
  associatedTokenFor,
  interpretTokenAccount,
  readMint,
  readSnapshot,
  readSnapshots,
  readTokenAccount,
  tokenVariant,
} from "./assets.ts";
import { assertValidSolution, Board, boardSide, cellCount } from "./board.ts";
import { readClock } from "./chain.ts";
import { MAX_RESIZE, MAX_WINNERS, PROOF_UPLOAD_HEADER } from "./constants.ts";
import type { SdkContext } from "./context.ts";
import {
  InvalidInputError,
  TokenAccountError,
  UnsupportedMintError,
  UnsupportedSchemeError,
} from "./errors.ts";
import { type ComputeWork, computeUnitLimit, type TokenVariant } from "./fees.ts";
import { ASSOCIATED_TOKEN_PROGRAM, SYSTEM_PROGRAM } from "./programs.ts";
import { proofScheme } from "./provers.ts";
import { resolveSchedule, type ScheduleInput, scheduleMode } from "./schedule.ts";

const U64_MAX = 2n ** 64n - 1n;

/** The prize: SOL or a mint, as an amount per winner or a total (spec 5.6 "Amounts"). */
export type PrizeInput =
  | { readonly asset: "SOL"; readonly perWinner: bigint }
  | { readonly asset: "SOL"; readonly total: bigint }
  | { readonly mint: Address; readonly perWinner: bigint }
  | { readonly mint: Address; readonly total: bigint };

/** How a total prize is split: the program deposits `perWinner * winners`. */
export interface PrizeSplit {
  readonly perWinner: bigint;
  /** What is deposited: `perWinner * winners`. */
  readonly deposited: bigint;
  /** What the total leaves out because it does not divide evenly; stays with the creator. */
  readonly remainder: bigint;
}

/**
 * Splits a total over `winners`, rounding down.
 *
 * @throws InvalidInputError when `winners` is not 1 to 32 or the total is below `winners`.
 */
export function splitPrize(total: bigint, winners: number): PrizeSplit {
  assertWinners(winners);
  if (typeof total !== "bigint" || total < BigInt(winners)) {
    throw new InvalidInputError(
      "prize",
      "The total prize must be a bigint of at least one unit per winner.",
    );
  }
  const perWinner = total / BigInt(winners);
  const deposited = perWinner * BigInt(winners);
  return { perWinner, deposited, remainder: total - deposited };
}

function assertWinners(winners: number): void {
  if (!Number.isInteger(winners) || winners < 1 || winners > MAX_WINNERS) {
    throw new InvalidInputError(
      "winners",
      `winners must be a whole number from 1 to ${MAX_WINNERS}.`,
    );
  }
}

/** The inputs of `createBounty`. */
export interface CreateBountyInput {
  readonly board: Board;
  readonly prize: PrizeInput;
  readonly winners: number;
  /**
   * When the bounty closes. A schedule that names a `scheme` makes it a proof-mode bounty
   * (spec 7.5 "Creating"); the scheme must be in the SDK's table for the board size.
   */
  readonly schedule: ScheduleInput;
  /** The `id` seed; random when absent (spec 5.1). */
  readonly id?: bigint;
}

/** What `buildCreate` returns. */
export interface BuiltCreate {
  readonly instructions: readonly Instruction[];
  readonly computeUnits: number;
  readonly bounty: Address;
  readonly id: bigint;
  /** `0` commit-reveal, `1` proof mode. */
  readonly mode: 0 | 1;
  /** The proof scheme; `0` in commit-reveal. */
  readonly scheme: number;
  /** `0` in proof mode. */
  readonly commitDeadline: number;
  /** In proof mode the expiry. */
  readonly revealDeadline: number;
  readonly asset: "sol" | "token";
  readonly prizePerWinner: bigint;
  readonly split: PrizeSplit | null;
  /** The mint of a token bounty as read for this create, with its freeze and close authorities; null for SOL. */
  readonly mintDescription: AssetDescription | null;
}

/** A random `u64` for a bounty id. */
export function randomId(): bigint {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return new DataView(bytes.buffer).getBigUint64(0, true);
}

/**
 * Validates the plain-data parts of a create input, the scheme of a proof-mode schedule included
 * (spec 7.5 "Creating").
 *
 * @throws InvalidInputError, InvalidBoardError, UnsupportedSchemeError.
 */
export function validateCreateInput(input: CreateBountyInput): {
  mint: Address | null;
  perWinner: bigint;
  split: PrizeSplit | null;
  mode: 0 | 1;
  scheme: number;
} {
  if (!input || !(input.board instanceof Board)) {
    throw new InvalidInputError("board", "board must be a Board.");
  }
  input.board.checkGivens();
  const { mode, scheme } = scheduleMode(input.schedule);
  if (mode === 1) {
    const known = proofScheme(scheme);
    if (known === null) throw new UnsupportedSchemeError(scheme, input.board.boxSide, "unknown");
    if (!known.boxSides.includes(input.board.boxSide)) {
      throw new UnsupportedSchemeError(scheme, input.board.boxSide, "board-size");
    }
  }
  assertWinners(input.winners);
  const prize = input.prize as Record<string, unknown> | undefined;
  if (!prize || typeof prize !== "object")
    throw new InvalidInputError("prize", "prize is required.");
  const mint = "mint" in prize ? (prize.mint as Address) : null;
  if (mint === null && prize.asset !== "SOL") {
    throw new InvalidInputError("prize", 'prize needs { asset: "SOL" } or { mint }.');
  }
  if (mint !== null && typeof mint !== "string") {
    throw new InvalidInputError("prize", "mint must be an address string.");
  }
  let perWinner: bigint;
  let split: PrizeSplit | null = null;
  if ("total" in prize) {
    split = splitPrize(prize.total as bigint, input.winners);
    perWinner = split.perWinner;
  } else {
    perWinner = prize.perWinner as bigint;
  }
  if (typeof perWinner !== "bigint" || perWinner <= 0n) {
    throw new InvalidInputError("prize", "The prize per winner must be a bigint above zero.");
  }
  if (perWinner * BigInt(input.winners) > U64_MAX) {
    throw new InvalidInputError("prize", "The total prize overflows a u64.");
  }
  if (
    input.id !== undefined &&
    (typeof input.id !== "bigint" || input.id < 0n || input.id > U64_MAX)
  ) {
    throw new InvalidInputError("id", "id must be a u64 bigint.");
  }
  return { mint, perWinner, split, mode, scheme };
}

/**
 * Builds `create_bounty_sol` or `create_bounty_token` for one signature. Reads
 * the chain's clock at confirmed commitment to resolve a relative schedule
 * (spec 7.2 "Schedule", 7.5 "Creating"), and for a token the mint and the
 * creator's token account, which must be able to pay (no `CpiGuard`, not
 * frozen, enough). A proof-mode schedule gives `mode` 1, its scheme and
 * `commit_deadline` 0.
 *
 * @throws InvalidInputError, InvalidBoardError, InvalidScheduleError,
 * UnsupportedSchemeError, UnsupportedMintError, TokenAccountError, NetworkError.
 */
export async function buildCreate(
  ctx: SdkContext,
  input: CreateBountyInput,
  creator: TransactionSigner,
  id: bigint,
): Promise<BuiltCreate> {
  const { mint, perWinner, split, mode, scheme } = validateCreateInput(input);
  const { board } = input;
  const clock = await readClock(ctx, "confirmed");
  const { commitDeadline, revealDeadline } = resolveSchedule(input.schedule, clock.now);
  const bounty = await deriveBounty(creator.address, id, ctx.program);
  const base = {
    id,
    boxSide: board.boxSide,
    maxWinners: input.winners,
    mode,
    scheme,
    prizePerWinner: perWinner,
    commitDeadline,
    revealDeadline,
    cells: board.cells,
  };
  const config = { programAddress: ctx.program };
  const givens = board.cells.reduce((count, cell) => (cell === 0 ? count : count + 1), 0);
  if (mint === null) {
    const work: ComputeWork = {
      instructions: [{ name: "createBountySol", boxSide: board.boxSide, givens, scheme }],
      searchBumps: [bounty.bump],
      tokenAccountsCreated: [],
    };
    return {
      instructions: [
        getCreateBountySolInstruction(
          { creator, bounty: bounty.address, systemProgram: SYSTEM_PROGRAM, ...base },
          config,
        ),
      ],
      computeUnits: computeUnitLimit(work),
      bounty: bounty.address,
      id,
      mode,
      scheme,
      commitDeadline,
      revealDeadline,
      asset: "sol",
      prizePerWinner: perWinner,
      split,
      mintDescription: null,
    };
  }
  const read = await readMint(ctx.transport, mint, "confirmed");
  assertMintAccepted(read);
  const { tokenProgram, kind } = read.description;
  const vault = await associatedTokenFor(bounty.address, mint, kind);
  const source = await associatedTokenFor(creator.address, mint, kind);
  const sourceRead = await readTokenAccount(
    ctx.transport,
    source.address,
    kind,
    "source",
    "confirmed",
  );
  if (sourceRead.account === null) {
    throw new TokenAccountError(
      "source",
      source.address,
      "missing",
      `The creator has no token account for ${mint}, so there is nothing to deposit.`,
    );
  }
  const total = perWinner * BigInt(input.winners);
  if (sourceRead.account.cpiGuard) {
    throw new TokenAccountError(
      "source",
      source.address,
      "cpi-guard",
      "The creator's token account has CpiGuard on, which makes the deposit fail. Turn it off first.",
    );
  }
  if (sourceRead.account.frozen) {
    throw new TokenAccountError(
      "source",
      source.address,
      "frozen",
      "The creator's token account is frozen.",
    );
  }
  if (sourceRead.account.amount < total) {
    throw new TokenAccountError(
      "source",
      source.address,
      "insufficient-balance",
      `The creator's token account holds ${sourceRead.account.amount}, below the ${total} to deposit.`,
    );
  }
  const work: ComputeWork = {
    instructions: [
      {
        name: "createBountyToken",
        boxSide: board.boxSide,
        givens,
        scheme,
        token: mintVariant(kind, read.parsed.extensionTypes.length),
      },
    ],
    // The program searches the bounty address and the vault's associated address,
    // and the Associated Token Account program searches the vault's again (`fees.ts`).
    searchBumps: [bounty.bump, vault.bump],
    associatedSearchBumps: [vault.bump],
    tokenAccountsCreated: [],
  };
  return {
    instructions: [
      getCreateBountyTokenInstruction(
        {
          creator,
          bounty: bounty.address,
          mint,
          creatorTokenAccount: source.address,
          vault: vault.address,
          tokenProgram,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM,
          systemProgram: SYSTEM_PROGRAM,
          ...base,
        },
        config,
      ),
    ],
    computeUnits: computeUnitLimit(work),
    bounty: bounty.address,
    id,
    mode,
    scheme,
    commitDeadline,
    revealDeadline,
    asset: "token",
    prizePerWinner: perWinner,
    split,
    mintDescription: read.description,
  };
}

/** The compute variant of a token program and a mint with `extensions` extensions. */
function mintVariant(kind: "spl-token" | "token-2022", extensions: number): TokenVariant {
  if (kind === "spl-token") return "spl-token";
  return extensions === 0 ? "token-2022" : "token-2022-extensions";
}

/** What a builder of a bounty action returns. */
export interface Built {
  readonly instructions: readonly Instruction[];
  readonly computeUnits: number;
}

/**
 * Builds `commit`.
 *
 * @throws InvalidInputError when the commitment is not 32 bytes.
 */
export async function buildCommit(
  ctx: SdkContext,
  bounty: BountyAccount,
  solver: TransactionSigner,
  commitment: Uint8Array,
): Promise<Built & { submission: Address }> {
  if (!(commitment instanceof Uint8Array) || commitment.length !== 32) {
    throw new InvalidInputError("commitment", "A commitment is exactly 32 bytes.");
  }
  const submission = await deriveSubmission(bounty.address, solver.address, ctx.program);
  return {
    instructions: [
      getCommitInstruction(
        {
          solver,
          bounty: bounty.address,
          submission: submission.address,
          systemProgram: SYSTEM_PROGRAM,
          commitment,
        },
        { programAddress: ctx.program },
      ),
    ],
    computeUnits: computeUnitLimit({
      instructions: [{ name: "commit", boxSide: bounty.boxSide }],
      searchBumps: [submission.bump],
      tokenAccountsCreated: [],
    }),
    submission: submission.address,
  };
}

/** Why a claim could not be put with a reveal. */
export type ClaimSkipReason =
  | "not-requested"
  | "seq-not-below-winners"
  | "destination-frozen"
  | "destination-memo-required"
  | "destination-wrong-owner"
  | "destination-unusable"
  | "vault-frozen";

/** The claim part of an action: its instructions, or why there are none. */
export interface ClaimPart {
  readonly instructions: readonly Instruction[];
  readonly work: ComputeWork["instructions"];
  readonly searchBumps: readonly number[];
  readonly associatedSearchBumps: readonly number[];
  readonly tokenAccountsCreated: readonly TokenVariant[];
}

/** Where a token prize goes, and the instructions that make the destination ready. */
export interface TokenPayout {
  readonly tokenProgram: Address;
  /** The winner's associated token account. */
  readonly destination: Derived;
  /** The idempotent creation of the destination when it is missing; else empty. */
  readonly instructions: readonly Instruction[];
  /** The token program and mint, for the compute limit. */
  readonly variant: TokenVariant;
  /** The destination's variant when it is created here; else empty. */
  readonly tokenAccountsCreated: readonly TokenVariant[];
}

/**
 * The token account checks of a payout to `winner`, shared by a claim and a proof (spec 7.5
 * "solve": "as a claim does"). Reads the vault, the winner's associated token account and the mint
 * in one request, and refuses, before anything is signed, a payout that would fail: a frozen vault,
 * or a destination that is frozen, requires memos, holds another mint or has been given another
 * owner. A missing destination is created idempotently, paid for by `payer`.
 *
 * @throws TokenAccountError for a vault or destination that cannot be paid from or into.
 */
export async function prepareTokenPayout(
  ctx: SdkContext,
  bounty: BountyAccount & { readonly asset: 1 | 2 },
  winner: Address,
  payer: TransactionSigner,
): Promise<TokenPayout> {
  const kind = bounty.asset === 1 ? "spl-token" : "token-2022";
  const tokenProgram = tokenProgramOf(bounty.asset);
  const destination = await associatedTokenFor(winner, bounty.mint, kind);
  const { value } = await readSnapshots(
    ctx.transport,
    [bounty.vault, destination.address, bounty.mint],
    "confirmed",
  );
  const [vaultSnapshot = null, destinationSnapshot = null, mintSnapshot = null] = value;
  const vault = interpretTokenAccount(vaultSnapshot, bounty.vault, kind, "vault");
  if (vault.account === null) {
    throw new TokenAccountError(
      "vault",
      bounty.vault,
      "missing",
      `The bounty's vault ${bounty.vault} holds no token account, so no prize can be paid.`,
    );
  }
  if (vault.account.frozen) {
    throw new TokenAccountError(
      "vault",
      bounty.vault,
      "frozen",
      "The bounty's vault is frozen by the mint's freeze authority, so no prize can be paid from it.",
    );
  }
  const read = interpretTokenAccount(destinationSnapshot, destination.address, kind, "destination");
  const variant = tokenVariant(kind, mintSnapshot);
  const instructions: Instruction[] = [];
  const created: TokenVariant[] = [];
  if (read.account === null) {
    instructions.push(
      getCreateAssociatedTokenIdempotentInstruction({
        payer,
        ata: destination.address,
        owner: winner,
        mint: bounty.mint,
        systemProgram: SYSTEM_PROGRAM,
        tokenProgram,
      }),
    );
    created.push(variant);
  } else {
    assertCanReceive(destination.address, read.account, bounty.mint, winner);
  }
  return { tokenProgram, destination, instructions, variant, tokenAccountsCreated: created };
}

/** Whether a bounty pays in a token. */
function isTokenBounty(bounty: BountyAccount): bounty is BountyAccount & { asset: 1 | 2 } {
  return bounty.asset !== 0;
}

/**
 * Builds the instructions that pay `solver` their prize: for a token bounty
 * the solver's associated token account, created idempotently when missing.
 * A claim never pays another account. For a token bounty it reads the vault,
 * the destination and the mint in one request and refuses, before anything is
 * signed, a claim that would fail: a frozen vault, or a destination that is
 * frozen, requires memos, holds another mint or has been given another owner.
 *
 * @param payer Pays for a token account that has to be created.
 * @param solverSigner The solver's signer when the solver signs, else null.
 * @throws TokenAccountError for a vault or destination that cannot be paid from or into.
 */
export async function buildClaimPart(
  ctx: SdkContext,
  bounty: BountyAccount,
  submission: SubmissionAccount,
  solverSigner: TransactionSigner | null,
  payer: TransactionSigner,
): Promise<ClaimPart> {
  const solver = solverSigner ?? submission.solver;
  const config = { programAddress: ctx.program };
  if (!isTokenBounty(bounty)) {
    return {
      instructions: [
        getClaimSolInstruction(
          { solver, bounty: bounty.address, submission: submission.address },
          config,
        ),
      ],
      work: [{ name: "claimSol", boxSide: bounty.boxSide }],
      searchBumps: [],
      associatedSearchBumps: [],
      tokenAccountsCreated: [],
    };
  }
  const payout = await prepareTokenPayout(ctx, bounty, submission.solver, payer);
  const { destination, variant, tokenAccountsCreated: created } = payout;
  const instructions: Instruction[] = [
    ...payout.instructions,
    getClaimTokenInstruction(
      {
        solver,
        bounty: bounty.address,
        submission: submission.address,
        mint: bounty.mint,
        vault: bounty.vault,
        solverTokenAccount: destination.address,
        tokenProgram: payout.tokenProgram,
      },
      config,
    ),
  ];
  return {
    instructions,
    work: [{ name: "claimToken", boxSide: bounty.boxSide, token: variant }],
    // A claim sent by someone else makes the program search the destination's address;
    // the creation of the account searches it in the Associated Token Account program.
    searchBumps: [destination.bump],
    associatedSearchBumps: created.length > 0 ? [destination.bump] : [],
    tokenAccountsCreated: created,
  };
}

/**
 * Builds `reveal`, with the claim of the same solver when `claim` is given.
 *
 * @throws InvalidBoardError when the solution breaks 5.5 for this bounty.
 */
export function buildReveal(
  ctx: SdkContext,
  bounty: BountyAccount,
  submission: SubmissionAccount,
  solver: TransactionSigner,
  solution: Uint8Array,
  claim: ClaimPart | null,
): Built {
  assertValidSolution(bounty.boxSide, bounty.cells, solution);
  const instruction = getRevealInstruction(
    { solver, bounty: bounty.address, submission: submission.address, solution },
    { programAddress: ctx.program },
  );
  return {
    instructions: [instruction, ...(claim?.instructions ?? [])],
    computeUnits: computeUnitLimit({
      instructions: [{ name: "reveal", boxSide: bounty.boxSide }, ...(claim?.work ?? [])],
      searchBumps: claim?.searchBumps ?? [],
      associatedSearchBumps: claim?.associatedSearchBumps ?? [],
      tokenAccountsCreated: claim?.tokenAccountsCreated ?? [],
    }),
  };
}

/** Builds a claim alone. */
export function buildClaim(claim: ClaimPart): Built {
  return {
    instructions: claim.instructions,
    computeUnits: computeUnitLimit({
      instructions: claim.work,
      searchBumps: claim.searchBumps,
      associatedSearchBumps: claim.associatedSearchBumps,
      tokenAccountsCreated: claim.tokenAccountsCreated,
    }),
  };
}

/**
 * Builds `close_bounty_*`. For a token bounty the creator's associated token
 * account is created only when the close transfers tokens (a refund, or a
 * vault balance to sweep), and the mint is read only then, so the final close
 * works after the issuer has closed the mint (spec 5.3).
 *
 * @param vaultBalance The vault's token balance, for a token bounty.
 * @throws TokenAccountError when a transfer is made to a frozen or memo-required account.
 * @throws UnsupportedMintError when a transfer is made and the mint cannot be read.
 */
export async function buildClose(
  ctx: SdkContext,
  bounty: BountyAccount,
  creator: TransactionSigner,
  payer: TransactionSigner,
  vaultBalance: bigint | null,
): Promise<Built & { refund: bigint; closesAccounts: boolean }> {
  const refund = bounty.refunded
    ? 0n
    : BigInt(bounty.maxWinners - bounty.winnersLen) * bounty.prizePerWinner;
  const closesAccounts = bounty.claimed === bounty.winnersLen;
  const config = { programAddress: ctx.program };
  if (bounty.asset === 0) {
    return {
      instructions: [getCloseBountySolInstruction({ creator, bounty: bounty.address }, config)],
      computeUnits: computeUnitLimit({
        instructions: [{ name: "closeBountySol", boxSide: bounty.boxSide }],
        searchBumps: [],
        tokenAccountsCreated: [],
      }),
      refund,
      closesAccounts,
    };
  }
  const kind = bounty.asset === 1 ? "spl-token" : "token-2022";
  const tokenProgram = tokenProgramOf(bounty.asset);
  const destination = await associatedTokenFor(creator.address, bounty.mint, kind);
  const left = vaultBalance === null ? 0n : vaultBalance - refund;
  const transfers = refund > 0n || (closesAccounts && left > 0n);
  const instructions: Instruction[] = [];
  const created: TokenVariant[] = [];
  // Without a transfer the mint is not read, so a mint the issuer has closed does not stop the
  // final close. A Token-2022 mint that is not read is sized as the dearest case.
  let variant: TokenVariant = kind === "spl-token" ? "spl-token" : "token-2022-extensions";
  if (transfers) {
    const { value } = await readSnapshots(
      ctx.transport,
      [bounty.mint, destination.address],
      "confirmed",
    );
    const [mintSnapshot = null, destinationSnapshot = null] = value;
    if (mintSnapshot === null) {
      throw new UnsupportedMintError(
        bounty.mint,
        "not-found",
        `No mint exists at ${bounty.mint}, so tokens cannot be transferred out of the vault.`,
      );
    }
    variant = tokenVariant(kind, mintSnapshot);
    const read = interpretTokenAccount(
      destinationSnapshot,
      destination.address,
      kind,
      "destination",
    );
    if (read.account === null) {
      instructions.push(
        getCreateAssociatedTokenIdempotentInstruction({
          payer,
          ata: destination.address,
          owner: creator.address,
          mint: bounty.mint,
          systemProgram: SYSTEM_PROGRAM,
          tokenProgram,
        }),
      );
      created.push(variant);
    } else {
      assertCanReceive(destination.address, read.account, bounty.mint, creator.address);
    }
  }
  instructions.push(
    getCloseBountyTokenInstruction(
      {
        creator,
        bounty: bounty.address,
        mint: bounty.mint,
        vault: bounty.vault,
        creatorTokenAccount: destination.address,
        tokenProgram,
      },
      config,
    ),
  );
  return {
    instructions,
    computeUnits: computeUnitLimit({
      instructions: [
        {
          name: "closeBountyToken",
          boxSide: bounty.boxSide,
          token: variant,
        },
      ],
      searchBumps: [],
      associatedSearchBumps: created.length > 0 ? [destination.bump] : [],
      tokenAccountsCreated: created,
    }),
    refund,
    closesAccounts,
  };
}

/** Builds `close_submission`; `bounty` is the address stored in the submission, which may hold no account. */
export function buildCloseSubmission(
  ctx: SdkContext,
  solver: TransactionSigner,
  submission: SubmissionAccount,
  boxSide: 2 | 3 | 4,
): Built {
  return {
    instructions: [
      getCloseSubmissionInstruction(
        { solver, submission: submission.address, bounty: submission.bounty },
        { programAddress: ctx.program },
      ),
    ],
    computeUnits: computeUnitLimit({
      instructions: [{ name: "closeSubmission", boxSide }],
      searchBumps: [],
      tokenAccountsCreated: [],
    }),
  };
}

/**
 * Builds `submit_proof_sol` or `submit_proof_token` for `solver`, the wallet the proof was made
 * for (spec 15.10). For a token bounty the prize goes to the solver's associated token account,
 * created first when missing, after the checks a claim makes (`prepareTokenPayout`). The compute
 * limit is the measured cost for the board size, the token and the scheme, plus the address searches, plus 10%
 * (spec 7.5).
 *
 * With `proof` null the proof is in the solver's upload on the bounty: `submit_uploaded_proof_*`,
 * then `close_proof_upload`, which returns the upload's rent.
 *
 * @param payer Pays for a token account that has to be created.
 * @throws TokenAccountError for a vault or destination that cannot be paid from or into.
 */
export async function buildSubmitProof(
  ctx: SdkContext,
  bounty: BountyAccount,
  solver: TransactionSigner,
  payer: TransactionSigner,
  proof: Uint8Array | null,
): Promise<Built & { winnerRecord: Address }> {
  const upload = (await deriveProofUpload(bounty.address, solver.address, ctx.program)).address;
  const { boxSide } = bounty;
  const uploadWork =
    proof === null
      ? [
          { name: "readProofUpload", boxSide } as const,
          { name: "closeProofUpload", boxSide } as const,
        ]
      : [];
  const record = await deriveWinnerRecord(bounty.address, solver.address, ctx.program);
  const config = { programAddress: ctx.program };
  if (!isTokenBounty(bounty)) {
    return {
      instructions:
        proof === null
          ? [
              getSubmitUploadedProofSolInstruction(
                {
                  solver,
                  bounty: bounty.address,
                  winnerRecord: record.address,
                  proofUpload: upload,
                  systemProgram: SYSTEM_PROGRAM,
                },
                config,
              ),
              getCloseProofUploadInstruction({ solver, proofUpload: upload }, config),
            ]
          : [
              getSubmitProofSolInstruction(
                {
                  solver,
                  bounty: bounty.address,
                  winnerRecord: record.address,
                  systemProgram: SYSTEM_PROGRAM,
                  proof,
                },
                config,
              ),
            ],
      computeUnits: computeUnitLimit({
        instructions: [{ name: "submitProofSol", boxSide, scheme: bounty.scheme }, ...uploadWork],
        searchBumps: [record.bump],
        tokenAccountsCreated: [],
      }),
      winnerRecord: record.address,
    };
  }
  const payout = await prepareTokenPayout(ctx, bounty, solver.address, payer);
  const created = payout.tokenAccountsCreated;
  const accounts = {
    solver,
    bounty: bounty.address,
    winnerRecord: record.address,
    mint: bounty.mint,
    vault: bounty.vault,
    solverTokenAccount: payout.destination.address,
    tokenProgram: payout.tokenProgram,
    systemProgram: SYSTEM_PROGRAM,
  };
  return {
    instructions:
      proof === null
        ? [
            ...payout.instructions,
            getSubmitUploadedProofTokenInstruction({ ...accounts, proofUpload: upload }, config),
            getCloseProofUploadInstruction({ solver, proofUpload: upload }, config),
          ]
        : [...payout.instructions, getSubmitProofTokenInstruction({ ...accounts, proof }, config)],
    computeUnits: computeUnitLimit({
      instructions: [
        {
          name: "submitProofToken",
          boxSide,
          token: payout.variant,
          scheme: bounty.scheme,
        },
        ...uploadWork,
      ],
      // The solver signs, so the program does not derive the destination (spec 15.10); creating
      // it searches its address in the Associated Token Account program.
      searchBumps: [record.bump],
      associatedSearchBumps: created.length > 0 ? [payout.destination.bump] : [],
      tokenAccountsCreated: created,
    }),
    winnerRecord: record.address,
  };
}

/**
 * Builds the `resize_proof_upload` instructions that bring an upload to `length` bytes of proof,
 * from the `held` it has now, or from nothing. Each one goes as far as an instruction can (spec
 * 15.10).
 */
export async function buildResizeUpload(
  ctx: SdkContext,
  bounty: Address,
  solver: TransactionSigner,
  held: number | null,
  length: number,
): Promise<Built> {
  const { address, bump } = await deriveProofUpload(bounty, solver.address, ctx.program);
  const count =
    held === null
      ? Math.ceil((PROOF_UPLOAD_HEADER + length) / MAX_RESIZE)
      : Math.max(1, Math.ceil((length - held) / MAX_RESIZE));
  const instruction = getResizeProofUploadInstruction(
    { solver, bounty, proofUpload: address, systemProgram: SYSTEM_PROGRAM, length },
    { programAddress: ctx.program },
  );
  const each = <T>(value: T): T[] => new Array<T>(count).fill(value);
  return {
    instructions: each(instruction),
    computeUnits: computeUnitLimit({
      instructions: each({ name: "resizeProofUpload", boxSide: 2 } as const),
      searchBumps: each(bump),
      tokenAccountsCreated: [],
    }),
  };
}

/** Builds one `write_proof_upload`. */
export function buildWriteUpload(
  ctx: SdkContext,
  upload: Address,
  solver: TransactionSigner,
  offset: number,
  chunk: Uint8Array,
): Built {
  return {
    instructions: [
      getWriteProofUploadInstruction(
        { solver, proofUpload: upload, offset, chunk },
        { programAddress: ctx.program },
      ),
    ],
    computeUnits: computeUnitLimit({
      instructions: [{ name: "writeProofUpload", boxSide: 2 }],
      searchBumps: [],
      tokenAccountsCreated: [],
    }),
  };
}

/** Builds `close_proof_upload`. */
export function buildCloseUpload(
  ctx: SdkContext,
  upload: Address,
  solver: TransactionSigner,
): Built {
  return {
    instructions: [
      getCloseProofUploadInstruction(
        { solver, proofUpload: upload },
        { programAddress: ctx.program },
      ),
    ],
    computeUnits: computeUnitLimit({
      instructions: [{ name: "closeProofUpload", boxSide: 2 }],
      searchBumps: [],
      tokenAccountsCreated: [],
    }),
  };
}

/** Builds `close_winner_record`; `record.bounty` is the address passed, which may hold no account. */
export function buildCloseWinnerRecord(
  ctx: SdkContext,
  solver: TransactionSigner,
  record: WinnerRecordAccount,
  boxSide: 2 | 3 | 4,
): Built {
  return {
    instructions: [
      getCloseWinnerRecordInstruction(
        { solver, winnerRecord: record.address, bounty: record.bounty },
        { programAddress: ctx.program },
      ),
    ],
    computeUnits: computeUnitLimit({
      instructions: [{ name: "closeWinnerRecord", boxSide }],
      searchBumps: [],
      tokenAccountsCreated: [],
    }),
  };
}

/** Reads the token balance of a bounty's vault. @throws NetworkError. */
export async function readVaultBalance(
  ctx: SdkContext,
  bounty: BountyAccount,
): Promise<bigint | null> {
  if (bounty.asset === 0) return null;
  const snapshot = await readSnapshot(ctx.transport, bounty.vault, "confirmed");
  if (snapshot === null || snapshot.data.length < 72) return 0n;
  return new DataView(snapshot.data.buffer, snapshot.data.byteOffset).getBigUint64(64, true);
}

export { boardSide, cellCount };
