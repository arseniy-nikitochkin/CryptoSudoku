/**
 * `ChainGateway`: the one interface the app talks to the chain through
 * (spec 8 "Stack"). It mirrors the SDK's shape (spec 7.3) in task terms, so
 * an adapter over the TypeScript SDK can implement it after M7; until then
 * the simulation does, and the devnet gateway rejects every action.
 *
 * Every action emits events while it runs (`events.ts`, which says which
 * events an adapter must emit), resolves once its last transaction is
 * confirmed, and rejects with a `ChainError`.
 *
 * Screens refresh their reads on `operation.finished`, on `clock.moved`, and
 * on `subscribeChanges`. The first two cover this client's own actions. On a
 * real network other people's transactions arrive as no event, so an
 * implementation must report account changes made by other actors through
 * `subscribeChanges`, from an account subscription or by polling.
 */

import type { Address } from "@solana/kit";
import type { BoxSide } from "../sudoku/board.ts";
import type { ChainEvent, Unsubscribe } from "./events.ts";
import type {
  AdmissionMode,
  Asset,
  AssetKind,
  Balances,
  BountyPhase,
  BountyStatus,
  BountyView,
  ChainClock,
  ModeName,
  NetworkName,
  ProofUploadAccount,
  Signer,
  SolutionStorageKind,
  SolverStatus,
  TokenAsset,
} from "./types.ts";

/** Listing filters (spec 7.3 `listBounties`, 8 "mine" views). */
export interface BountyFilter {
  readonly phase?: BountyPhase | readonly BountyPhase[];
  readonly boxSide?: BoxSide;
  /** An asset kind, or a mint address. */
  readonly asset?: AssetKind | Address;
  readonly mode?: AdmissionMode;
  readonly creator?: Address;
  /** Bounties where this address has a submission, a winner record or a payout. */
  readonly solver?: Address;
  /**
   * Include bounties whose accounts are closed. The simulation remembers
   * them; an implementation that can list only open accounts, as a
   * `getProgramAccounts` listing can (spec 8), ignores this.
   */
  readonly includeClosed?: boolean;
}

/**
 * Options every action takes, on every network. Testing aids that exist only
 * in the simulation, such as sending without the early checks, are options of
 * the simulated gateway alone (`SimulatedActionOptions`): on a real network
 * skipping the reveal's checks would publish a solution early (6, row 3).
 */
export interface ActionOptions {
  /**
   * Who acts. The simulation never asks a wallet to sign (spec 8); an adapter
   * signs with `signer.transactionSigner`, and acts only for a signer of its
   * own network.
   */
  readonly signer: Signer;
  /** Cancels the action before its next transaction is sent, including while it waits for the clock. */
  readonly signal?: AbortSignal;
}

/** Where the devnet adapter recorded a create's `id` (spec 8 "One deposit per create"). */
export interface CreateRecorded {
  /** "memory": the browser refused storage, so closing or reloading the page, or another tab, loses the protection. */
  readonly storage: SolutionStorageKind;
  readonly bounty: Address;
  readonly id: bigint;
}

/** Options of `createBounty`. */
export interface CreateBountyOptions extends ActionOptions {
  /**
   * Devnet: called once the create's `id` is recorded, before the wallet is
   * asked to sign, with where the record is kept. The create waits for what
   * it returns, so that the app can warn and ask first when the record is in
   * memory only; a rejection ends the create with "cancelled", with nothing
   * signed. The simulation records nothing and never calls it.
   */
  readonly onRecorded?: (record: CreateRecorded) => void | Promise<void>;
}

/** Options of `commit`. */
export interface CommitOptions extends ActionOptions {
  /**
   * Called before anything is signed, with where the solution would be kept.
   * The commit waits for what it returns; a rejection ends it with
   * "cancelled", with nothing signed or sent (spec 8 "Warnings"). The app
   * asks the person when the answer is "memory".
   */
  readonly onStorage?: (storage: SolutionStorageKind) => void | Promise<void>;
}

/** The prize (spec 7.3): SOL or a mint, in base units per winner. */
export type PrizeInput =
  | { readonly asset: "SOL"; readonly perWinner: bigint }
  | { readonly mint: Address; readonly perWinner: bigint };

/**
 * The schedule, in seconds.
 * - `commitFor`/`revealFor`: commit deadline = now + commitFor;
 *   reveal deadline = commit deadline + REVEAL_GAP + revealFor, so revealFor
 *   is how long reveals stay open (5.2).
 * - absolute deadlines in unix seconds, to test the schedule check.
 * - proof mode (15.10): one expiry, `expiresIn` seconds from now or at
 *   `expiry`; the commit deadline is 0.
 */
export type ScheduleInput =
  | { readonly commitFor: number; readonly revealFor: number }
  | { readonly commitDeadline: number; readonly revealDeadline: number }
  | { readonly expiresIn: number }
  | { readonly expiry: number };

/** Inputs of `createBounty` (spec 7.3). */
export interface CreateBountyInput {
  readonly boxSide: BoxSide;
  readonly givens: Uint8Array;
  readonly prize: PrizeInput;
  readonly winners: number;
  readonly schedule: ScheduleInput;
  /** Default "commit-reveal". */
  readonly mode?: ModeName;
  /** Proof mode: the bounty's one scheme id (spec 15.2, `schemes.ts`); 0 or absent in commit-reveal. */
  readonly scheme?: number;
  /** The `id` seed; random when absent (5.1). */
  readonly id?: bigint;
}

/** Fields every action result has. */
export interface ActionResult {
  readonly operationId: string;
  /** Signatures of the landed transactions, in order. */
  readonly signatures: readonly string[];
  /** Slot of the last landed transaction. */
  readonly slot: number;
  readonly simulated: boolean;
}

export interface CreateBountyResult extends ActionResult {
  readonly bounty: Address;
  readonly id: bigint;
  readonly commitDeadline: number;
  readonly revealDeadline: number;
}

export interface CommitResult extends ActionResult {
  /** Null when it landed and the number could not be read back. */
  readonly seq: number | null;
  readonly commitment: Uint8Array;
  /** Where the solution was stored for the reveal (7.2); also in `SolverStatus.solutionStorage`. */
  readonly storage: SolutionStorageKind;
  /**
   * True when the signer's Submission on this bounty instance already held
   * this commitment: nothing was sent, `signatures` is empty, and the solution
   * was stored as for a commit (spec 8, "A guard on committing again").
   */
  readonly alreadyCommitted: boolean;
}

export interface RevealResult extends ActionResult {
  /** Null when the submission was gone before it could be read. */
  readonly seq: number | null;
  /** True when it is in the winners list; null when the submission is gone, so it is not known. */
  readonly winner: boolean | null;
  /** Why no reveal was sent, when an earlier one had landed (spec 7.2 "Revealing again"); null when it was sent. */
  readonly notSent: "already-verified" | "submission-closed" | null;
  /** True when the reveal landed and the prize is still to be claimed. */
  readonly claimDue: boolean;
  /**
   * True when a transaction this call sent paid the prize: the reveal's own
   * (seq < N, 5.4), or, when `notSent` is set, a claim sent alone.
   */
  readonly claimed: boolean;
  /** The prize paid, when claimed. */
  readonly prize: bigint | null;
}

export interface ClaimResult extends ActionResult {
  readonly solver: Address;
  readonly prize: bigint;
  /** Submission rent returned to the solver. */
  readonly rentReturned: bigint;
}

export interface CloseBountyResult extends ActionResult {
  /** Unwon prizes returned now. */
  readonly refunded: bigint;
  /** True when the accounts were closed. */
  readonly closed: boolean;
}

export interface CloseSubmissionResult extends ActionResult {
  /** Which account was closed: a proof upload first, else the Submission, else the winner record (7.5, 15.10). */
  readonly closed: "proof-upload" | "submission" | "winner-record";
  readonly rentReturned: bigint;
}

export interface ProveAndSubmitResult extends ActionResult {
  /** The bounty's scheme. */
  readonly scheme: number;
  readonly proofBytes: number;
  /** How long proving took, in milliseconds: in this browser on devnet, the stub's wait on the simulation. */
  readonly provingMs: number;
  /** The prize paid, in base units. */
  readonly prize: bigint;
  /** Transactions that landed: one inline, about 50 for a proof that is uploaded (7.5). */
  readonly transactions: number;
  /** Compute units the paying transaction used, once it was read; null when not known. */
  readonly computeUnits: number | null;
  /**
   * True when this wallet's win of the bounty instance landed from elsewhere
   * before this call's transaction could: nothing of this call landed (7.5).
   */
  readonly alreadyWon: boolean;
  /** True when a stub prover made the proof: the simulation's (spec 8). */
  readonly stub: boolean;
}

/** Where `jumpTo` moves the simulation's clock: one second past that time. */
export type ClockTarget = "commit-deadline" | "reveal-opens" | "reveal-deadline" | "expiry";

/** Faults the simulation can inject (testing aids). */
export interface FaultSettings {
  /** Drop the next transaction sent: it expires and is resent with a higher fee. */
  readonly dropNext: boolean;
  /** Chance from 0 to 1 that any first attempt is dropped. */
  readonly dropRate: number;
  /** Slower landing and confirmation, and higher fees. */
  readonly congestion: "none" | "busy" | "congested";
}

/** Controls only the simulation has (spec 8: its clock can be moved forward). */
export interface SimulationControls {
  /** The `localStorage` key of the persisted world. */
  readonly storageKey: string;
  /** Keys made in the browser for the simulation. */
  demoSigners(): readonly Signer[];
  addDemoSigner(label?: string): Promise<Signer>;
  /** Acts for a connected wallet's address without asking it to sign; funds it the first time. */
  adoptWallet(address: Address, label?: string): Promise<Signer>;
  /** Default 2 SOL. */
  airdrop(owner: Address, lamports?: bigint): Promise<ActionResult>;
  /** Simulated mints only. Default: 1,000 whole tokens. */
  mintTestTokens(owner: Address, mint: Address, amount?: bigint): Promise<ActionResult>;
  getSpeed(): number;
  /** Slot speed factor, 0.25 to 16. */
  setSpeed(speed: number): void;
  isPaused(): boolean;
  setPaused(paused: boolean): void;
  /** Moves chain time forward (never back), like LiteSVM's clock in the program tests. */
  advanceClock(seconds: number): Promise<ChainClock>;
  /** Moves the clock just past a bounty's deadline; no effect if already past. */
  jumpTo(bounty: Address, target: ClockTarget): Promise<ChainClock>;
  getFaults(): FaultSettings;
  setFaults(faults: Partial<FaultSettings>): void;
  /** Simulated creators and solvers acting on their own. */
  botsEnabled(): boolean;
  setBotsEnabled(enabled: boolean): void;
  /** Deletes the persisted world and seeds a new one. */
  reset(): Promise<void>;
}

/** Something changed on chain that this client's own operations did not report. */
export interface ExternalChange {
  /**
   * "other-tab": another tab of this browser changed the simulated world.
   * "subscription" or "poll": a real network's account subscription or poll.
   */
  readonly source: "other-tab" | "subscription" | "poll";
  /** Accounts known to have changed, or null when any may have. */
  readonly accounts: readonly Address[] | null;
}

/**
 * The app's single way to the chain (spec 8).
 *
 * The stored solution (spec 7.2 "Solution storage", 8 "Stored solutions"),
 * a rule every implementation follows, so that no solution and no prize is
 * lost:
 * - An entry is identified by its commitment and the bounty's `created_slot`
 *   at the commit. `commit` writes its entry before the wallet is asked to
 *   sign, or, on the simulation, before the action runs. It never overwrites
 *   an entry with another identity, and a write the browser refuses leaves
 *   every earlier copy in place.
 * - While a commit from one signer on one bounty is pending, until it is
 *   confirmed, failed or its blockhash has expired, no other commit from that
 *   signer on that bounty is sent from any tab of this browser: `commit`
 *   refuses with "commit-pending" and never queues. Other operations on one
 *   bounty by one signer run one at a time, in the order they were called.
 * - On the simulation, after a failed commit, the entry that commit wrote is
 *   removed only when no commit with that commitment is pending in any tab,
 *   and the transaction is known to have had no effect: the wallet refused to
 *   sign, it was refused before sending, it was included with an error, or the
 *   block height passed the last valid block height of every transaction
 *   sent for it with none of their signatures having a status. A `network`
 *   failure leaves it unknown and keeps the entry; so does a timeout. An
 *   entry with the same identity that existed before the commit is kept. On
 *   devnet the entry always stays, and only this call's records come off it
 *   (spec 7.2).
 * - The reveal uses the entry that matches the Submission's commitment and
 *   `bounty_created_slot`, read at finalized commitment.
 * - Otherwise an entry is deleted only on state read successfully at
 *   finalized commitment, and only when one of these holds: no Bounty exists
 *   at its bounty address, or its `created_slot` differs from the entry's;
 *   the Bounty's `refunded` is set; the finalized clock is at or after
 *   `reveal_deadline`; or the finalized clock is at or after
 *   `commit_deadline` and the solver's Submission is not Committed with the
 *   entry's commitment and slot. An entry for a bounty the implementation
 *   cannot read is kept. A leftover plaintext solution is exposure: the same
 *   board may be open elsewhere.
 */
export interface ChainGateway {
  readonly network: NetworkName;
  /** True for the simulation: every screen marks it so (spec 8). */
  readonly simulated: boolean;
  /** False when no action can run on it. */
  readonly available: boolean;
  readonly simulation: SimulationControls | null;

  /** The chain's clock (spec 7.2). */
  getClock(): Promise<ChainClock>;
  /** Called on every slot. */
  subscribeClock(listener: (clock: ChainClock) => void): Unsubscribe;
  /** Every event, as it happens. */
  subscribe(listener: (event: ChainEvent) => void): Unsubscribe;
  /**
   * Account changes this client's own operations did not report: other
   * actors' transactions on a real network, another tab's in the simulation.
   * An implementation must call it, from a subscription or by polling;
   * screens refetch on it.
   */
  subscribeChanges(listener: (change: ExternalChange) => void): Unsubscribe;
  /** Events kept from before a view mounted, oldest first. */
  recentEvents(filter?: {
    readonly operationId?: string;
    readonly limit?: number;
  }): readonly ChainEvent[];

  /** SOL and the mints this gateway knows. */
  listAssets(): Promise<readonly Asset[]>;
  /** Reads a mint (spec 7.2 "Asset detection"). */
  getAsset(mint: Address): Promise<TokenAsset | null>;
  getBalances(owner: Address): Promise<Balances>;

  /** Bounties of both modes, leaving out modes this client does not know (7.2, 7.5 "Listings"). */
  listBounties(filter?: BountyFilter): Promise<readonly BountyView[]>;
  /**
   * One bounty, or null when the address holds none. A bounty in a mode this
   * client does not know is refused with `ChainError` "unsupported-mode"
   * (7.2 "Mode-aware", REVIEW 8), never reported as absent.
   */
  getBounty(bounty: Address): Promise<BountyView | null>;
  /** The status of `getBounty`, with the same refusal. */
  getBountyStatus(bounty: Address): Promise<BountyStatus | null>;
  /**
   * The solver's submission and next action on one bounty (7.2). The stored
   * solution counts only when it matches the submission's commitment.
   */
  getSolverStatus(bounty: Address, solver: Address): Promise<SolverStatus | null>;
  /**
   * Every bounty the solver has a submission, record or payout on (spec 8 "A
   * list of the solver's submissions"), leaving out modes this client does
   * not know (7.2).
   */
  listSolverStatuses(solver: Address): Promise<readonly SolverStatus[]>;
  /**
   * The solver's proof uploads that are still open, left by runs that ended
   * early (7.5). `closeSubmission` closes one and returns its deposit.
   */
  listProofUploads(solver: Address): Promise<readonly ProofUploadAccount[]>;

  /** Validates, derives addresses and sends `create_bounty_*` (5.3). */
  createBounty(input: CreateBountyInput, options: CreateBountyOptions): Promise<CreateBountyResult>;
  /**
   * Checks the solution, computes the commitment, stores the solution, sends
   * `commit` (5.3, 7.2), with the guard of spec 8 ("A guard on committing
   * again"), which counts only a Submission of this bounty instance in state
   * Committed:
   * - When that Submission already holds this commitment, nothing is sent:
   *   the solution is stored and the result says `alreadyCommitted`.
   * - `replaces` is the commitment the solver confirmed replacing after the
   *   repeat-commit warning, or null when they saw no Committed Submission.
   *   When the Submission holds another commitment than both, nothing is
   *   stored or sent, and the commit is refused with "submission-changed".
   *   Absent, it counts as null: a Committed Submission with another
   *   commitment refuses the commit. The simulation skips the whole guard
   *   for a call with its testing option `unchecked`: nothing is checked
   *   against an earlier Submission, and the commit is always sent, also for
   *   the commitment already held. Every other call, and the simulated
   *   solvers, go through it.
   *   On devnet the commitment is passed on to the SDK, which reads the
   *   Submission after any earlier commit has settled (spec 7.2).
   * - A repeat commit that is sent replaces the commitment and takes a later
   *   sequence number (5.3).
   * - Refused with "commit-pending" while another commit from this signer on
   *   this bounty is pending in any tab of this browser.
   */
  commit(
    input: {
      readonly bounty: Address;
      readonly solution: Uint8Array;
      readonly replaces?: Uint8Array | null;
    },
    options: CommitOptions,
  ): Promise<CommitResult>;
  /**
   * Sends `reveal`, with `claim_*` in the same transaction when seq < N
   * (5.4), once the finalized clock has passed the opening time (7.2). Uses
   * the stored entry that matches the Submission's commitment and
   * `bounty_created_slot` unless a solution is given; the early check
   * compares the solution's hash with the commitment.
   */
  reveal(
    input: { readonly bounty: Address; readonly solution?: Uint8Array },
    options: ActionOptions,
  ): Promise<RevealResult>;
  /** Pays a winner: the signer, or a named solver (5.3 `claim_*`). */
  claim(
    input: { readonly bounty: Address; readonly solver?: Address },
    options: ActionOptions,
  ): Promise<ClaimResult>;
  /** Refunds unwon prizes and closes once every winner is paid (5.3 `close_bounty_*`). */
  closeBounty(
    input: { readonly bounty: Address },
    options: ActionOptions,
  ): Promise<CloseBountyResult>;
  /** Recovers the rent of a proof upload, of a submission that will never be paid, or of a winner record (7.5). */
  closeSubmission(
    input: { readonly bounty: Address },
    options: ActionOptions,
  ): Promise<CloseSubmissionResult>;
  /**
   * Proof mode (7.5 `solve`): checks the board, proves with the bounty's
   * scheme in this browser, sends `submit_proof_*` and is paid in it. The
   * solution is held for the call only, never stored or reported (spec 8).
   * An abort before the proof is made ends the call and sends nothing. On
   * the simulation the prover is a stub (spec 8).
   */
  proveAndSubmit(
    input: { readonly bounty: Address; readonly solution: Uint8Array },
    options: ActionOptions,
  ): Promise<ProveAndSubmitResult>;

  /**
   * Stops timers and listeners. Actions still running settle rather than
   * hang: each rejects with "cancelled" before it sends or, on the
   * simulation, lands another transaction. On devnet "cancelled" is only for
   * an action that signed nothing; one that signed rejects with
   * "outcome-unknown".
   */
  dispose(): void;
}
