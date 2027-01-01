/**
 * Decoding and finding the program's accounts (spec 5.1, 5.3 "Existence").
 *
 * An account counts only when it is owned by the program, has the right size
 * and discriminator, and its `version` is 1. A Bounty must also have a `mode`
 * this SDK knows, commit-reveal or proof mode (spec 7.2 "Mode-aware"). Anything
 * else is reported with a reason; actions throw it, listings leave the account out.
 */

import {
  type Address,
  getBase58Decoder,
  getBase58Encoder,
  type ProgramDerivedAddress,
} from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";
import {
  findBountyPda,
  findProofUploadPda,
  findSubmissionPda,
  findWinnerRecordPda,
  getBountyDecoder,
  getProofUploadDecoder,
  getSubmissionDecoder,
  getWinnerRecordDecoder,
} from "@sudoku-bounty/client";
import { type BoxSide, boardSide, isBoxSide } from "./board.ts";
import {
  BOUNTY_DISCRIMINATOR,
  BOUNTY_SIZE,
  LAYOUT_VERSION,
  MODE_COMMIT_REVEAL,
  MODE_PROOF,
  PROOF_UPLOAD_DISCRIMINATOR,
  PROOF_UPLOAD_HEADER,
  STATE_COMMITTED,
  STATE_VERIFIED,
  SUBMISSION_DISCRIMINATOR,
  SUBMISSION_SIZE,
  WINNER_RECORD_DISCRIMINATOR,
  WINNER_RECORD_SIZE,
} from "./constants.ts";
import { InvalidAccountError } from "./errors.ts";
import { SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from "./programs.ts";
import type { AccountSnapshot } from "./transport.ts";

/** `Bounty.asset`: 0 SOL, 1 SPL Token, 2 Token-2022 (spec 5.1). */
export type AssetCode = 0 | 1 | 2;
/** The asset kinds of spec 5.6. */
export type AssetKind = "sol" | "spl-token" | "token-2022";

/** The kind for an asset code. */
export function assetKindOf(code: AssetCode): AssetKind {
  return code === 0 ? "sol" : code === 1 ? "spl-token" : "token-2022";
}

/** A bounty's admission method (spec 5.1 `mode`): `0` commit-reveal, `1` proof mode. */
export type BountyMode = "commit-reveal" | "proof";

/** The mode name of a `mode` value this SDK knows. */
export function modeName(mode: 0 | 1): BountyMode {
  return mode === MODE_PROOF ? "proof" : "commit-reveal";
}

/** The token program for a token asset code (1 or 2). */
export function tokenProgramOf(code: 1 | 2): Address {
  return code === 1 ? SPL_TOKEN_PROGRAM : TOKEN_2022_PROGRAM;
}

/** A decoded Bounty account (spec 5.1). */
export interface BountyAccount {
  readonly address: Address;
  readonly bump: number;
  readonly asset: AssetCode;
  readonly boxSide: BoxSide;
  readonly maxWinners: number;
  readonly winnersLen: number;
  readonly claimed: number;
  /** True once the unwon prizes have gone back to the creator. */
  readonly refunded: boolean;
  /** `0` commit-reveal, `1` proof mode; the decoder refuses any other value. */
  readonly mode: 0 | 1;
  /** The one proof scheme a proof-mode bounty accepts (spec 15.2); `0` in commit-reveal. */
  readonly scheme: number;
  readonly creator: Address;
  /** The token mint; the all-zero address for SOL. */
  readonly mint: Address;
  /** The token vault; the all-zero address for SOL. */
  readonly vault: Address;
  readonly id: bigint;
  readonly prizePerWinner: bigint;
  /** The slot of creation; ties submissions to this instance of the bounty. */
  readonly createdSlot: bigint;
  /** Unix seconds; `0` in proof mode. */
  readonly commitDeadline: number;
  /** Unix seconds; in proof mode the expiry (spec 15.10). */
  readonly revealDeadline: number;
  readonly commitCount: number;
  /** Sequence numbers, ascending; `winnersLen` of them, or none in proof mode (spec 15.10). */
  readonly winners: readonly number[];
  /** The givens, `n * n` cells. */
  readonly cells: Uint8Array;
}

/** A decoded Submission account (spec 5.1). */
export interface SubmissionAccount {
  readonly address: Address;
  readonly bump: number;
  /** `1` Committed, `2` Verified. */
  readonly state: 1 | 2;
  readonly bounty: Address;
  readonly solver: Address;
  readonly commitment: Uint8Array;
  readonly seq: number;
  /** The Bounty's `created_slot` at commit time. */
  readonly bountyCreatedSlot: bigint;
  /** Lamports held, the rent returned when it closes. */
  readonly lamports: bigint;
}

/** A decoded ProofUpload account (spec 15.10). Whether the whole proof is written is not in it. */
export interface ProofUploadAccount {
  readonly address: Address;
  readonly bump: number;
  /** The address of the bounty it was opened for, which may hold no account. */
  readonly bounty: Address;
  /** The solver, the only one who can write or close it. */
  readonly solver: Address;
  /** The bytes it has for the proof. */
  readonly proofLength: number;
  /** Its rent, returned to the solver when it closes. */
  readonly lamports: bigint;
}

/** A decoded WinnerRecord account (spec 15.10). */
export interface WinnerRecordAccount {
  readonly address: Address;
  readonly bump: number;
  /** The bounty that was won. */
  readonly bounty: Address;
  /** The wallet that won. */
  readonly solver: Address;
  /** The Bounty's `created_slot` when it was won. */
  readonly bountyCreatedSlot: bigint;
  /** Lamports held, the rent returned when it closes. */
  readonly lamports: bigint;
}

/** Why an account was refused: the error an action throws. */
export type AccountResult<T> =
  | { readonly ok: true; readonly account: T }
  | { readonly ok: false; readonly error: InvalidAccountError };

function refuse<T>(
  address: Address,
  reason: InvalidAccountError["reason"],
  message: string,
  value: number | null = null,
): AccountResult<T> {
  return { ok: false, error: new InvalidAccountError(address, reason, message, value) };
}

/**
 * The one account reader (spec 5.3 "Existence"). Absent (`not-found`): no
 * account, or one not owned by the program. Otherwise typed errors, never
 * "absent". Decodes a Bounty: owned by `program`, 536 bytes, have
 * discriminator 1, `version` 1, a known `asset` and a `mode` this SDK handles
 * (0 or 1).
 */
export function decodeBounty(
  address: Address,
  snapshot: AccountSnapshot | null,
  program: Address,
): AccountResult<BountyAccount> {
  // Existence (spec 5.3): an account not owned by the program is absent, however many
  // lamports it holds. Owned by the program but malformed is an error, never absent.
  if (snapshot === null || snapshot.owner !== program) {
    return refuse(address, "not-found", `No bounty exists at ${address}.`);
  }
  const data = snapshot.data;
  if (data[0] !== BOUNTY_DISCRIMINATOR) {
    return refuse(address, "wrong-discriminator", `${address} is not a Bounty account.`);
  }
  if (data.length !== BOUNTY_SIZE) {
    return refuse(
      address,
      "wrong-size",
      `${address} has ${data.length} bytes, not ${BOUNTY_SIZE}.`,
    );
  }
  if (data[1] !== LAYOUT_VERSION) {
    return refuse(
      address,
      "unsupported-version",
      `The Bounty at ${address} has layout version ${data[1]}, which this SDK does not read.`,
      data[1] ?? null,
    );
  }
  const raw = getBountyDecoder().decode(data);
  if (raw.mode !== MODE_COMMIT_REVEAL && raw.mode !== MODE_PROOF) {
    return refuse(
      address,
      "unsupported-mode",
      `The Bounty at ${address} has admission mode ${raw.mode}, which this SDK does not handle.`,
      raw.mode,
    );
  }
  if (raw.asset > 2) {
    return refuse(
      address,
      "unsupported-asset",
      `The Bounty at ${address} has asset ${raw.asset}.`,
      raw.asset,
    );
  }
  if (!isBoxSide(raw.boxSide)) {
    return refuse(address, "wrong-size", `The Bounty at ${address} has box side ${raw.boxSide}.`);
  }
  const boxSide = raw.boxSide;
  const cellTotal = boardSide(boxSide) ** 2;
  return {
    ok: true,
    account: {
      address,
      bump: raw.bump,
      asset: raw.asset as AssetCode,
      boxSide,
      maxWinners: raw.maxWinners,
      winnersLen: raw.winnersLen,
      claimed: raw.claimed,
      refunded: raw.refunded !== 0,
      mode: raw.mode as 0 | 1,
      scheme: raw.scheme,
      creator: raw.creator,
      mint: raw.mint,
      vault: raw.vault,
      id: raw.id,
      prizePerWinner: raw.prizePerWinner,
      createdSlot: raw.createdSlot,
      commitDeadline: Number(raw.commitDeadline),
      revealDeadline: Number(raw.revealDeadline),
      commitCount: raw.commitCount,
      winners: raw.mode === MODE_PROOF ? [] : raw.winners.slice(0, raw.winnersLen),
      cells: Uint8Array.from(raw.cells.subarray(0, cellTotal)),
    },
  };
}

/**
 * Decodes a Submission. The account must be owned by `program`, 112 bytes,
 * have discriminator 2, `version` 1 and a known `state`.
 */
export function decodeSubmission(
  address: Address,
  snapshot: AccountSnapshot | null,
  program: Address,
): AccountResult<SubmissionAccount> {
  if (snapshot === null || snapshot.owner !== program) {
    return refuse(address, "not-found", `No submission exists at ${address}.`);
  }
  const data = snapshot.data;
  if (data[0] !== SUBMISSION_DISCRIMINATOR) {
    return refuse(address, "wrong-discriminator", `${address} is not a Submission account.`);
  }
  if (data.length !== SUBMISSION_SIZE) {
    return refuse(
      address,
      "wrong-size",
      `${address} has ${data.length} bytes, not ${SUBMISSION_SIZE}.`,
    );
  }
  if (data[1] !== LAYOUT_VERSION) {
    return refuse(
      address,
      "unsupported-version",
      `The Submission at ${address} has layout version ${data[1]}, which this SDK does not read.`,
      data[1] ?? null,
    );
  }
  const raw = getSubmissionDecoder().decode(data);
  if (raw.state !== STATE_COMMITTED && raw.state !== STATE_VERIFIED) {
    return refuse(
      address,
      "unsupported-state",
      `The Submission at ${address} has state ${raw.state}.`,
      raw.state,
    );
  }
  return {
    ok: true,
    account: {
      address,
      bump: raw.bump,
      state: raw.state,
      bounty: raw.bounty,
      solver: raw.solver,
      commitment: Uint8Array.from(raw.commitment),
      seq: raw.seq,
      bountyCreatedSlot: raw.bountyCreatedSlot,
      lamports: snapshot.lamports,
    },
  };
}

/**
 * Decodes a WinnerRecord, with the rules of a Submission (spec 15.10): owned by `program`,
 * 75 bytes, discriminator 3 and `version` 1.
 */
export function decodeWinnerRecord(
  address: Address,
  snapshot: AccountSnapshot | null,
  program: Address,
): AccountResult<WinnerRecordAccount> {
  if (snapshot === null || snapshot.owner !== program) {
    return refuse(address, "not-found", `No winner record exists at ${address}.`);
  }
  const data = snapshot.data;
  if (data[0] !== WINNER_RECORD_DISCRIMINATOR) {
    return refuse(address, "wrong-discriminator", `${address} is not a WinnerRecord account.`);
  }
  if (data.length !== WINNER_RECORD_SIZE) {
    return refuse(
      address,
      "wrong-size",
      `${address} has ${data.length} bytes, not ${WINNER_RECORD_SIZE}.`,
    );
  }
  if (data[1] !== LAYOUT_VERSION) {
    return refuse(
      address,
      "unsupported-version",
      `The WinnerRecord at ${address} has layout version ${data[1]}, which this SDK does not read.`,
      data[1] ?? null,
    );
  }
  const raw = getWinnerRecordDecoder().decode(data);
  return {
    ok: true,
    account: {
      address,
      bump: raw.bump,
      bounty: raw.bounty,
      solver: raw.solver,
      bountyCreatedSlot: raw.bountyCreatedSlot,
      lamports: snapshot.lamports,
    },
  };
}

/**
 * Decodes a ProofUpload, with the rules of a Submission (spec 15.10): owned by `program`, at least
 * its 68 byte header, discriminator 4 and `version` 1. `proof` is the bytes after the header.
 */
export function decodeProofUpload(
  address: Address,
  snapshot: AccountSnapshot | null,
  program: Address,
): AccountResult<ProofUploadAccount & { readonly proof: Uint8Array }> {
  if (snapshot === null || snapshot.owner !== program) {
    return refuse(address, "not-found", `No proof upload exists at ${address}.`);
  }
  const data = snapshot.data;
  if (data[0] !== PROOF_UPLOAD_DISCRIMINATOR) {
    return refuse(address, "wrong-discriminator", `${address} is not a ProofUpload account.`);
  }
  if (data.length < PROOF_UPLOAD_HEADER) {
    return refuse(
      address,
      "wrong-size",
      `${address} has ${data.length} bytes, fewer than the ${PROOF_UPLOAD_HEADER} of a header.`,
    );
  }
  if (data[1] !== LAYOUT_VERSION) {
    return refuse(
      address,
      "unsupported-version",
      `The ProofUpload at ${address} has layout version ${data[1]}, which this SDK does not read.`,
      data[1] ?? null,
    );
  }
  const raw = getProofUploadDecoder().decode(data);
  return {
    ok: true,
    account: {
      address,
      bump: raw.bump,
      bounty: raw.bounty,
      solver: raw.solver,
      proofLength: data.length - PROOF_UPLOAD_HEADER,
      lamports: snapshot.lamports,
      proof: data.subarray(PROOF_UPLOAD_HEADER),
    },
  };
}

/**
 * Refuses an action of one mode on a bounty of the other (spec 7.2 "Mode-aware"), with the
 * error that refuses an unknown mode, before anything is sent.
 *
 * @throws InvalidAccountError "unsupported-mode", carrying the bounty's mode.
 */
export function requireMode(bounty: BountyAccount, mode: 0 | 1, action: string): void {
  if (bounty.mode === mode) return;
  throw new InvalidAccountError(
    bounty.address,
    "unsupported-mode",
    bounty.mode === MODE_PROOF
      ? `The Bounty at ${bounty.address} is in proof mode: ${action} is a commit-reveal action. Use solve.`
      : `The Bounty at ${bounty.address} is in commit-reveal mode: ${action} is a proof-mode action.`,
    bounty.mode,
  );
}

/** The value of a result, or the error thrown. @throws InvalidAccountError. */
export function unwrapAccount<T>(result: AccountResult<T>): T {
  if (!result.ok) throw result.error;
  return result.account;
}

/** The addresses the program derives, and the bump of each search. */
export interface Derived {
  readonly address: Address;
  /** The canonical bump; the search tries `256 - bump` candidates. */
  readonly bump: number;
}

function toDerived(pda: ProgramDerivedAddress): Derived {
  return { address: pda[0], bump: pda[1] };
}

/** The Bounty address for `(creator, id)`. */
export async function deriveBounty(
  creator: Address,
  id: bigint,
  program: Address,
): Promise<Derived> {
  return toDerived(await findBountyPda({ creator, id }, { programAddress: program }));
}

/** The Submission address for `(bounty, solver)`. */
export async function deriveSubmission(
  bounty: Address,
  solver: Address,
  program: Address,
): Promise<Derived> {
  return toDerived(await findSubmissionPda({ bounty, solver }, { programAddress: program }));
}

/** The WinnerRecord address for `(bounty, solver)`. */
export async function deriveWinnerRecord(
  bounty: Address,
  solver: Address,
  program: Address,
): Promise<Derived> {
  return toDerived(await findWinnerRecordPda({ bounty, solver }, { programAddress: program }));
}

/** The ProofUpload address for `(bounty, solver)`. */
export async function deriveProofUpload(
  bounty: Address,
  solver: Address,
  program: Address,
): Promise<Derived> {
  return toDerived(await findProofUploadPda({ bounty, solver }, { programAddress: program }));
}

/** The associated token account of `owner` for `mint` under `tokenProgram`. */
export async function deriveAssociatedToken(
  owner: Address,
  mint: Address,
  tokenProgram: Address,
): Promise<Derived> {
  return toDerived(await findAssociatedTokenPda({ owner, mint, tokenProgram }));
}

/** The 32 raw bytes of an address. */
export function addressBytes(address: Address): Uint8Array {
  return new Uint8Array(getBase58Encoder().encode(address));
}

/** The address of 32 raw bytes. */
export function addressFromBytes(bytes: Uint8Array): Address {
  return getBase58Decoder().decode(bytes) as Address;
}

/** Byte offsets of fields the listings filter on (spec 5.1). */
export const BOUNTY_OFFSET = {
  mode: 9,
  creator: 12,
} as const;
/** Byte offsets in a Submission (spec 5.1). */
export const SUBMISSION_OFFSET = {
  bounty: 4,
  solver: 36,
} as const;
/** Byte offsets in a WinnerRecord (spec 15.10). */
export const WINNER_RECORD_OFFSET = {
  bounty: 3,
  solver: 35,
} as const;
/** Byte offsets in a ProofUpload (spec 15.10). */
export const PROOF_UPLOAD_OFFSET = {
  bounty: 4,
  solver: 36,
} as const;
