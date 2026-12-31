/**
 * Chain types shared by every `ChainGateway`: the simulation now, an adapter
 * over the TypeScript SDK later (spec 7.3, 8).
 *
 * Number conventions: `bigint` for amounts (lamports and token base units)
 * and for `id`, which may exceed 2^53; `number` for unix seconds, slots,
 * counts and sequence numbers, which never do.
 */

import type { Address, TransactionSigner } from "@solana/kit";
import type { BoxSide } from "../sudoku/board.ts";

export type { Address };

// ---------------------------------------------------------------- assets

/** Value of `Bounty.asset` (spec 5.1): 0 SOL, 1 SPL Token, 2 Token-2022. */
export type AssetCode = 0 | 1 | 2;

/** The asset kinds of spec 5.6. */
export type AssetKind = "sol" | "spl-token" | "token-2022";

/** `AssetKind` to `Bounty.asset`. */
export const ASSET_CODES: Readonly<Record<AssetKind, AssetCode>> = {
  sol: 0,
  "spl-token": 1,
  "token-2022": 2,
};

/** `Bounty.asset` to `AssetKind`, or null for an unknown code. */
export function assetKindOf(code: number): AssetKind | null {
  return code === 0 ? "sol" : code === 1 ? "spl-token" : code === 2 ? "token-2022" : null;
}

/**
 * Token-2022 mint extensions a bounty accepts: the allowlist of spec 5.6
 * (table, "Allowed"). The program rejects every other extension, whether the
 * table names it or not, so this list alone decides.
 */
export const ALLOWED_MINT_EXTENSIONS = [
  "MintCloseAuthority",
  "InterestBearingConfig",
  "ScaledUiAmount",
  "MetadataPointer",
  "TokenMetadata",
  "GroupPointer",
  "TokenGroup",
  "GroupMemberPointer",
  "TokenGroupMember",
] as const;

/**
 * The extensions spec 5.6's table names as rejected. Nothing decides by this
 * list: the program, and the client's early check, reject any extension
 * outside `ALLOWED_MINT_EXTENSIONS`, these and unrecognised ones alike.
 */
export const REJECTED_MINT_EXTENSIONS = [
  "TransferFeeConfig",
  "TransferHook",
  "PermanentDelegate",
  "NonTransferable",
  "DefaultAccountState",
  "Pausable",
  "ConfidentialTransferMint",
  "ConfidentialTransferFeeConfig",
  "ConfidentialMintBurn",
  "PermissionedBurn",
] as const;

/** A Token-2022 mint extension named in spec 5.6. */
export type NamedMintExtension =
  (typeof ALLOWED_MINT_EXTENSIONS)[number] | (typeof REJECTED_MINT_EXTENSIONS)[number];

/**
 * A Token-2022 extension this client does not recognise, by its extension
 * type number, such as one added to Token-2022 after this release. The
 * program rejects it (spec 5.6), and so does the client.
 */
export type UnknownMintExtension = `unknown:${number}`;

/** A mint extension as the SDK reads it: a named one, or an unrecognised type. */
export type MintExtension = NamedMintExtension | UnknownMintExtension;

/** The value for an extension type this client does not recognise. */
export function unknownMintExtension(extensionType: number): UnknownMintExtension {
  return `unknown:${extensionType}`;
}

/** Whether a mint extension is on the allowlist of spec 5.6. */
export function isAllowedMintExtension(extension: MintExtension): boolean {
  return (ALLOWED_MINT_EXTENSIONS as readonly string[]).includes(extension);
}

/** The extensions that make the program refuse a mint: every one outside the allowlist (5.6). */
export function disallowedMintExtensions(extensions: readonly MintExtension[]): MintExtension[] {
  return extensions.filter((extension) => !isAllowedMintExtension(extension));
}

/** Native SOL (spec 5.6). */
export interface SolAsset {
  readonly kind: "sol";
  readonly symbol: "SOL";
  readonly name: "SOL";
  readonly decimals: 9;
}

/** An SPL Token or Token-2022 mint, as read by the SDK (spec 7.2 "Asset detection"). */
export interface TokenAsset {
  readonly kind: "spl-token" | "token-2022";
  readonly mint: Address;
  readonly tokenProgram: Address;
  /** On devnet the shortened address unless `wellKnown`: a mint's own name proves nothing (spec 8 "Tokens"). */
  readonly symbol: string;
  /** On devnet empty unless `wellKnown`. */
  readonly name: string;
  readonly decimals: number;
  /** Set when the mint can freeze token accounts (spec 5.6 "Freeze authority"); the app warns (spec 8). */
  readonly freezeAuthority: Address | null;
  /** Token-2022 `MintCloseAuthority`; the app warns (spec 5.6, 8). */
  readonly closeAuthority: Address | null;
  readonly extensions: readonly MintExtension[];
  /** On the app's list of well-known tokens; the app warns when not (spec 8). */
  readonly wellKnown: boolean;
  /** A mint that exists only in the simulation. */
  readonly simulated: boolean;
}

/** SOL or a token. */
export type Asset = SolAsset | TokenAsset;

/** The asset of an amount in events: `"SOL"` or a mint address. */
export type AssetRef = "SOL" | Address;

/** The single SOL asset value. */
export const SOL: SolAsset = { kind: "sol", symbol: "SOL", name: "SOL", decimals: 9 };

/** Why the app warns about a mint (spec 8 "Warnings the app shows", 5.6). */
export type AssetWarning =
  | { readonly kind: "freeze-authority"; readonly mint: Address; readonly authority: Address }
  | { readonly kind: "close-authority"; readonly mint: Address; readonly authority: Address }
  | { readonly kind: "not-well-known"; readonly mint: Address }
  /**
   * The mint carries extensions outside the allowlist of 5.6, named or
   * unrecognised; creation would fail with `UnsupportedMintExtension`.
   */
  | {
      readonly kind: "rejected-extensions";
      readonly mint: Address;
      readonly extensions: readonly MintExtension[];
    };

// ---------------------------------------------------------------- modes and schemes

/** Value of `Bounty.mode` (spec 5.1): 0 commit-reveal; 1 proof mode (spec 15.10). */
export type AdmissionMode = 0 | 1;

/** Commit-reveal (spec 5.3). */
export const MODE_COMMIT_REVEAL = 0;
/** Proof mode (spec 15.10). */
export const MODE_PROOF = 1;

/** Modes this client can show; a listing leaves out any other (spec 7.2). */
export const KNOWN_MODES: readonly AdmissionMode[] = [0, 1];

/** Name of a mode. */
export type ModeName = "commit-reveal" | "proof";

/** Name of a mode value, or null for one this client does not know. */
export function modeName(mode: number): ModeName | null {
  return mode === 0 ? "commit-reveal" : mode === 1 ? "proof" : null;
}

// ---------------------------------------------------------------- identities

/** Where chain actions run: the in-browser simulation, or devnet once M7 and M8 land (spec 8). */
export type NetworkName = "simulation" | "devnet";

/**
 * Who acts (spec 8): a connected wallet, or a demo key made in the browser.
 * The simulation acts for either address without asking a wallet to sign.
 */
export interface Signer {
  readonly address: Address;
  readonly kind: "demo" | "wallet";
  readonly label: string | null;
  /**
   * The network this signer was chosen on. A signer acts only there: a demo
   * key on the simulation is an identity in the simulated world, the devnet
   * demo key exists only on devnet, and each network remembers its own
   * account.
   */
  readonly network: NetworkName;
  /**
   * The Kit signer a gateway on a real network signs with: the connected
   * wallet's (Wallet Standard, through `@solana/kit-plugin-wallet`), or the
   * devnet demo key's guarded one, which signs only transactions the app's
   * own send functions approved and never a message. Absent on the
   * simulation, which never asks for a signature (spec 8). An adapter refuses
   * an action whose signer has none.
   */
  readonly transactionSigner?: TransactionSigner;
}

// ---------------------------------------------------------------- clock

/** The chain's clock as the chain sees it (spec 7.2 "Chain time, not local time"). */
export interface ChainClock {
  /** Latest slot the gateway reads: processed on the simulation, confirmed in the devnet preview. */
  readonly slot: number;
  /** `Clock.unix_timestamp` at that slot, in seconds. */
  readonly unixTimestamp: number;
  /** Latest finalized slot. */
  readonly finalizedSlot: number;
  /** `Clock.unix_timestamp` at the finalized slot; reveals wait for this one (spec 6 row 3, 7.2). */
  readonly finalizedUnixTimestamp: number;
  /** Local `Date.now()` when this was read, for interpolating countdowns. */
  readonly observedAt: number;
  /** Real milliseconds per slot at the current speed. */
  readonly msPerSlot: number;
  /** Simulation speed factor; 1 on a real network. */
  readonly speed: number;
  /** True when the simulation's clock is paused. */
  readonly paused: boolean;
}

// ---------------------------------------------------------------- accounts

/** Value of `Submission.state` (spec 5.1): 1 Committed, 2 Verified. */
export type SubmissionStateCode = 1 | 2;

/** A Bounty account, field for field (spec 5.1), plus its address. */
export interface BountyAccount {
  readonly address: Address;
  readonly discriminator: 1;
  readonly version: 1;
  readonly bump: number;
  readonly asset: AssetCode;
  readonly boxSide: BoxSide;
  readonly maxWinners: number;
  readonly winnersLen: number;
  readonly claimed: number;
  readonly refunded: boolean;
  readonly mode: number;
  /** The one proof scheme a proof-mode bounty accepts (15.2); 0 in commit-reveal. */
  readonly scheme: number;
  readonly creator: Address;
  /** All zeros (`11111111111111111111111111111111`) for SOL. */
  readonly mint: Address;
  /** All zeros for SOL. */
  readonly vault: Address;
  readonly id: bigint;
  readonly prizePerWinner: bigint;
  readonly createdSlot: number;
  /** Unix seconds. 0 in proof mode (15.10). */
  readonly commitDeadline: number;
  /** Unix seconds. In proof mode, the expiry (15.10). */
  readonly revealDeadline: number;
  readonly commitCount: number;
  /** Sequence numbers, ascending, `winnersLen` of them. */
  readonly winners: readonly number[];
  /** The givens, `n * n` bytes (the on-chain field holds 256 with a zero tail). */
  readonly cells: Uint8Array;
}

/** A Submission account (spec 5.1), plus its address. */
export interface SubmissionAccount {
  readonly address: Address;
  readonly discriminator: 2;
  readonly version: 1;
  readonly bump: number;
  readonly state: SubmissionStateCode;
  readonly bounty: Address;
  readonly solver: Address;
  readonly commitment: Uint8Array;
  readonly seq: number;
  readonly bountyCreatedSlot: number;
}

/** Proof mode's winner record: one per winning wallet and bounty instance (spec 15.10), plus its address. */
export interface WinnerRecordAccount {
  readonly address: Address;
  readonly discriminator: 3;
  readonly version: 1;
  readonly bump: number;
  readonly bounty: Address;
  readonly solver: Address;
  readonly bountyCreatedSlot: number;
}

/** A buffer that receives a chunked proof: the simulation's STARK preview only (spec 8, 15.7). */
export interface ProofBufferAccount {
  readonly address: Address;
  readonly provisional: true;
  readonly bounty: Address;
  readonly owner: Address;
  readonly bountyCreatedSlot: number;
  readonly scheme: number;
  readonly proofBytes: number;
  readonly chunkBytes: number;
  readonly chunksWritten: number;
  readonly chunkCount: number;
  readonly verifySteps: number;
  readonly verifyStepsDone: number;
}

// ---------------------------------------------------------------- phases and status

/** Commit-reveal phases, from the clock and the deadlines (spec 5.4). */
export type CommitRevealPhase = "commit" | "gap" | "reveal" | "settlement" | "closed";

/**
 * Proof-mode phases (spec 7.5 "Status"): `open` until the expiry or the last
 * slot, then `settlement` while prizes can be returned, `closed` once all N
 * are won or the unwon prizes were refunded.
 */
export type ProofPhase = "open" | "settlement" | "closed";

/** Any phase. */
export type BountyPhase = CommitRevealPhase | ProofPhase;

/** The deadlines of a commit-reveal bounty, in unix seconds (spec 5.2, 5.4). */
export interface CommitRevealSchedule {
  readonly kind: "commit-reveal";
  readonly createdSlot: number;
  readonly commitDeadline: number;
  /** `commitDeadline + REVEAL_GAP`. */
  readonly revealOpens: number;
  readonly revealDeadline: number;
}

/** The single deadline of a proof-mode bounty (15.10). */
export interface ProofSchedule {
  readonly kind: "proof";
  readonly createdSlot: number;
  readonly expiry: number;
}

/** Why the app warns about a bounty (spec 8 "Warnings the app shows"). */
export type BountyWarning =
  | AssetWarning
  /** N or more commits exist; commits may be junk, only verified reveals count. */
  | {
      readonly kind: "commits-at-least-winners";
      readonly commits: number;
      readonly maxWinners: number;
    }
  /**
   * Another bounty with the same board still takes commits: revealing here
   * publishes the solution there (spec 8, 14.1). Raised only on commit-reveal
   * bounties, the ones that have a reveal.
   */
  | { readonly kind: "same-board-in-commit"; readonly bounties: readonly Address[] }
  /**
   * The bounty's scheme has keys from a setup run by one party, who could
   * forge a proof and take the prizes: devnet only (spec 8, 15.6).
   */
  | { readonly kind: "one-party-setup"; readonly scheme: number }
  /**
   * The bounty's scheme has no such setup, but nobody outside the project has
   * audited its verifier: devnet only (spec 15.16).
   */
  | { readonly kind: "unaudited-verifier"; readonly scheme: number };

/** What the creator can do now (spec 5.3 `close_bounty_*`, spec 8 "Creator mode"). */
export type CreatorAction =
  /** Close: refunds unwon prizes once, and closes the accounts if every winner is paid. */
  | { readonly kind: "close"; readonly refund: bigint; readonly closesAccounts: boolean }
  /** The refund is done; winners are still unpaid. Pay them with `claim`, then close. */
  | { readonly kind: "pay-winners"; readonly unpaid: number }
  /** Nothing is allowed until `until` (unix seconds). */
  | { readonly kind: "wait"; readonly until: number }
  | { readonly kind: "nothing" };

/** A bounty's state as computed for the caller (spec 7.2 "Status computed for the caller"). */
export interface BountyStatus {
  readonly bounty: Address;
  readonly mode: number;
  readonly phase: BountyPhase;
  /** The clock the status was computed with. */
  readonly clock: ChainClock;
  readonly schedule: CommitRevealSchedule | ProofSchedule;
  /** The next phase change by the clock, if one is due. */
  readonly nextPhase: {
    readonly phase: BountyPhase;
    readonly at: number;
    readonly inSeconds: number;
  } | null;
  readonly commits: number;
  readonly winners: readonly number[];
  readonly winnersLen: number;
  readonly maxWinners: number;
  readonly claimed: number;
  /** Winners not yet paid: `winnersLen - claimed`. */
  readonly unpaidWinners: number;
  /** Slots nobody holds yet: `maxWinners - winnersLen`. */
  readonly openSlots: number;
  readonly refunded: boolean;
  /** The winners list can no longer change, so the refund and the close may run (plan 2.5 `winners_final`). */
  readonly winnersFinal: boolean;
  /** False once `close_bounty_*` has closed the accounts. */
  readonly accountOpen: boolean;
  readonly prize: {
    readonly asset: Asset;
    readonly perWinner: bigint;
    readonly total: bigint;
    /** What a refund would return now: `(maxWinners - winnersLen) * perWinner`, or 0 once refunded. */
    readonly refundable: bigint;
  };
  readonly creatorAction: CreatorAction;
  readonly warnings: readonly BountyWarning[];
  readonly simulated: boolean;
}

/** One entry of the winners list, with its solver where known. */
export interface WinnerEntry {
  readonly seq: number;
  /** Null when the solver is not known, e.g. on a real network after the submission closed. */
  readonly solver: Address | null;
  readonly paid: boolean;
  /** Claim allowed now: `seq < N` or past the reveal deadline (spec 5.3 `claim_*`). */
  readonly claimableNow: boolean;
}

/** A bounty with everything a screen needs. */
export interface BountyView {
  readonly account: BountyAccount;
  readonly asset: Asset;
  readonly status: BountyStatus;
  readonly winners: readonly WinnerEntry[];
  /** True for a proof-mode bounty whose scheme is a preview, not built (spec 8): the simulation's only. */
  readonly preview: boolean;
}

/** The solver's result (spec 8 "Solver mode"). */
export type SolverOutcome =
  /** No submission. */
  | "none"
  /** Committed or verified, result still open. */
  | "pending"
  | "won-paid"
  | "won-unpaid"
  /** Verified, but not among the N lowest sequence numbers. */
  | "not-a-winner"
  /** Never revealed before the deadline, or can no longer win. */
  | "missed"
  /** The submission this browser saw is closed and the chain no longer tells how it ended (spec 8 "Devnet"). */
  | "closed-unknown";

/** The solver's next allowed action and when it opens (spec 7.2, 8). Times are unix seconds. */
export type SolverNextAction =
  | { readonly kind: "commit"; readonly closesAt: number }
  /** Reveal; `alsoClaims` when `seq < N`, sent in the same transaction (spec 5.4). */
  | { readonly kind: "reveal"; readonly closesAt: number; readonly alsoClaims: boolean }
  | { readonly kind: "claim"; readonly reason: "seq-below-n" | "reveal-deadline-passed" }
  /**
   * Recover the rent of the submission (spec 5.3 `close_submission`) or, with
   * "winner-record", of a winner record whose bounty is closed (15.10).
   */
  | {
      readonly kind: "close-submission";
      readonly reason: "missed-reveal" | "cannot-win" | "not-a-winner" | "stale" | "winner-record";
    }
  /** Proof mode: prove with the bounty's scheme and submit, before the expiry (7.5). */
  | { readonly kind: "prove"; readonly closesAt: number; readonly scheme: number }
  | {
      readonly kind: "wait";
      readonly waitsFor: "reveal" | "claim";
      readonly opensAt: number;
      /**
       * While the commit phase lasts, a solver whose Submission on this bounty
       * instance is Committed may commit again, through the guard of spec 8
       * ("A guard on committing again"): the commit deadline. Null otherwise.
       */
      readonly commitAgainUntil: number | null;
    }
  | {
      readonly kind: "nothing";
      readonly reason:
        | "commit-closed"
        | "paid"
        | "bounty-closed"
        | "bounty-full"
        | "bounty-expired"
        | "unknown-mode";
    };

/** Where this browser keeps a solver's solution between commit and reveal (spec 7.2 "Solution storage"). */
export type SolutionStorageKind = "local-storage" | "memory";

/** Why the app warns the solver (spec 8). */
export type SolverWarning =
  /** The solution is stored only in this browser until reveal. Shown while a reveal is still due. */
  | { readonly kind: "solution-stored-locally" }
  /**
   * The browser refused storage, so the solution is held only in this tab's
   * memory: closing or reloading the tab loses it, and with it the reveal.
   */
  | { readonly kind: "solution-memory-only" }
  /**
   * No solution stored here gives the commitment on chain, so none can reveal.
   * Shown while commits are open, when committing the solution that was
   * committed stores it again without sending anything (spec 8).
   */
  | { readonly kind: "solution-mismatch" }
  /** The reveal needs the solution, and this browser has none that matches the commitment. */
  | { readonly kind: "solution-missing" }
  | { readonly kind: "same-board-in-commit"; readonly bounties: readonly Address[] };

/** The caller's own submission and next action on one bounty (spec 7.2). */
export interface SolverStatus {
  readonly bounty: Address;
  readonly solver: Address;
  readonly mode: number;
  readonly submission: SubmissionAccount | null;
  readonly winnerRecord: WinnerRecordAccount | null;
  readonly seq: number | null;
  /** The `created_slot` of the bounty instance `seq` and `paid` belong to; null without a submission or when not known. */
  readonly createdSlot: number | null;
  readonly isWinner: boolean;
  /** The payout, where known. `slot` and `signature` are null when the chain no longer tells them (spec 8 "Devnet"). */
  readonly paid: {
    readonly amount: bigint;
    readonly slot: number | null;
    readonly signature: string | null;
  } | null;
  readonly outcome: SolverOutcome;
  readonly nextAction: SolverNextAction;
  /**
   * True when this browser holds the solution for the reveal that is due: a
   * stored entry whose commitment and bounty `created_slot` equal those of
   * the solver's Committed submission (spec 8 "Stored solutions"). An entry
   * that does not match counts as not stored.
   */
  readonly solutionStored: boolean;
  /** Where that solution is kept; null when `solutionStored` is false. */
  readonly solutionStorage: SolutionStorageKind | null;
  readonly warnings: readonly SolverWarning[];
  readonly simulated: boolean;
}

// ---------------------------------------------------------------- balances

/** An address's balances as the gateway sees them. */
export interface Balances {
  readonly owner: Address;
  readonly lamports: bigint;
  readonly tokens: readonly {
    readonly asset: TokenAsset;
    /** The owner's associated token account for the mint. */
    readonly account: Address;
    readonly amount: bigint;
  }[];
}
