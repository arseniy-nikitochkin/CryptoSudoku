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
 * - proof mode (provisional, 13.16): one expiry.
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
  /** Default "commit-reveal". "proof" is the provisional preview, simulation only (spec 8). */
  readonly mode?: ModeName;
  /** Proof mode: accepted scheme ids (`schemes.ts`). */
  readonly schemes?: readonly number[];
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
  readonly seq: number;
  readonly commitment: Uint8Array;
  /** Where the solution was stored for the reveal (7.2); also in `SolverStatus.solutionStorage`. */
  readonly storage: SolutionStorageKind;
}

export interface RevealResult extends ActionResult {
  readonly seq: number;
  /** True when it entered the winners list. */
  readonly winner: boolean;
  /** True when the same transaction also claimed (seq < N, 5.4). */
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
  readonly rentReturned: bigint;
}

export interface ProveAndSubmitResult extends ActionResult {
  readonly scheme: number;
  readonly proofBytes: number;
  readonly prize: bigint;
  /** Transactions sent: one inline, many chunked. */
  readonly transactions: number;
  readonly provisional: true;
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
 * The stored solution (spec 7.2 "Solution storage"), a rule every
 * implementation follows, so that no solution and no prize is lost:
 * - `commit` stores the solution before it sends. Operations on one bounty
 *   by one signer run one at a time, in the order they were called.
 * - An implementation deletes a stored solution after a failed commit only
 *   when it knows the transaction did not land, and only its own entry, and
 *   only when the chain does not hold that entry's commitment. It then puts
 *   back the entry the commit replaced. On a real network an `expired`
 *   failure, a timeout or a `network` failure with `mayHaveLanded` can hide
 *   a landed commit, so the entry stays.
 * - Otherwise a stored solution is deleted only once it can no longer be
 *   used, read at finalized commitment: after its reveal is finalized, after
 *   a `closeSubmission` of its submission is finalized, once the reveal
 *   deadline has passed or the unwon prizes were refunded, once the commit
 *   deadline has passed with no submission of the solver, and once the
 *   bounty is closed. A deletion never removes an entry while a Committed
 *   submission of that solver can still be revealed, and an entry for a
 *   bounty the implementation cannot read is kept. A leftover plaintext
 *   solution is exposure: the same board may be open elsewhere.
 */
export interface ChainGateway {
  readonly network: NetworkName;
  /** True for the simulation: every screen marks it so (spec 8). */
  readonly simulated: boolean;
  /** False for devnet until M7 and M8 (spec 8 "A network switch shows devnet as not yet available"). */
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

  /** Bounties, leaving out modes this client does not know (7.2); proof-mode ones come marked as previews (8). */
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

  /** Validates, derives addresses and sends `create_bounty_*` (5.3). */
  createBounty(input: CreateBountyInput, options: ActionOptions): Promise<CreateBountyResult>;
  /**
   * Checks the solution, computes the commitment, stores the solution, sends
   * `commit` (5.3, 7.2). A repeat commit is sent like the first: it replaces
   * the commitment and takes a later sequence number (5.3).
   */
  commit(
    input: { readonly bounty: Address; readonly solution: Uint8Array },
    options: ActionOptions,
  ): Promise<CommitResult>;
  /**
   * Sends `reveal`, with `claim_*` in the same transaction when seq < N
   * (5.4), once the finalized clock has passed the opening time (7.2). Uses
   * the stored solution unless one is given; the early check compares the
   * solution's hash with the commitment.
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
  /** Recovers the rent of a submission that will never be paid, or of a proof-mode winner record (5.3, 15.2). */
  closeSubmission(
    input: { readonly bounty: Address },
    options: ActionOptions,
  ): Promise<CloseSubmissionResult>;
  /** Phase 2 preview: proves with a stub prover and submits (plan 2.3). Simulation only, provisional. */
  proveAndSubmit(
    input: { readonly bounty: Address; readonly solution: Uint8Array; readonly scheme: number },
    options: ActionOptions,
  ): Promise<ProveAndSubmitResult>;

  /** Stops timers and listeners. */
  dispose(): void;
}
