/**
 * `@sudoku-bounty/sdk`: the TypeScript SDK of Sudoku Bounty (spec 7).
 *
 * Node-only code is behind `@sudoku-bounty/sdk/node` (the file store) and
 * `@sudoku-bounty/sdk/litesvm` (the LiteSVM transport). A prover comes from its
 * own entry point, `@sudoku-bounty/sdk/provers/arkworks` (spec 7.5).
 */

export type {
  AccountResult,
  AssetCode,
  AssetKind,
  BountyAccount,
  BountyMode,
  ProofUploadAccount,
  SubmissionAccount,
  WinnerRecordAccount,
} from "./accounts.ts";
export { decodeBounty, decodeSubmission, decodeWinnerRecord } from "./accounts.ts";
export type {
  ActionResult,
  ClaimInput,
  ClaimResult,
  CloseBountyResult,
  CommitInput,
  CommitResult,
  CommitSolveResult,
  CreateBountyResult,
  ProofSolveResult,
  RecoverRentResult,
  RevealInput,
  RevealNotSentReason,
  RevealResult,
  SolveInput,
  SolveResult,
} from "./actions.ts";
export type {
  AdmissionMethod,
  BountyPhase,
  CommitRevealNextAction,
  CommitRevealPhase,
  CreatorAction,
  ProofAdmissionMethod,
  ProofNextAction,
  ProofPhase,
  ProofSolverOutcome,
  SolverNextAction,
  SolverOutcome,
} from "./admission.ts";
export { canStillWin, commitReveal, isWinner, proofMode } from "./admission.ts";
export type { AssetDescription } from "./assets.ts";
export type { BoardFormat, BoxSide } from "./board.ts";
export { Board } from "./board.ts";
export type {
  BuiltSolve,
  Cluster,
  CreateSudokuBountyClientOptions,
  ReadCallOptions,
  SudokuBountyApi,
  SudokuBountyConfig,
  SudokuBountyInstructions,
} from "./client.ts";
export { createApi, createSudokuBountyClient, sudokuBounty } from "./client.ts";
export { commitmentPreimage, computeCommitment } from "./commitment.ts";
export {
  MAX_SCHEDULE,
  MAX_WINNERS,
  MIN_COMMIT_FOR,
  MIN_COMMIT_WINDOW,
  MIN_EXPIRES_IN,
  MIN_PROOF_WINDOW,
  MIN_REVEAL_WINDOW,
  REVEAL_GAP,
} from "./constants.ts";
export type { ActionOptions, SdkContext, Signers } from "./context.ts";
export * from "./errors.ts";
export { programErrorName } from "./errors.ts";
export type {
  Built,
  ClaimSkipReason,
  CreateBountyInput,
  PrizeInput,
  PrizeSplit,
} from "./instructions.ts";
export { splitPrize } from "./instructions.ts";
export type {
  Landed,
  LandingEnvironment,
  LandingSpec,
  ProgressCallback,
  ProgressReport,
  TxLabel,
} from "./landing.ts";
export { landTransaction } from "./landing.ts";
export type { ProofScheme, ProveInput, SolutionProver } from "./provers.ts";
export { PROOF_SCHEMES, proofScheme } from "./provers.ts";
export type {
  BountyFilter,
  BountyStatus,
  CommitRevealBountyStatus,
  CommitRevealSolverStatus,
  Deadlines,
  GetStatusOptions,
  ProofBountyStatus,
  ProofDeadlines,
  ProofSolverStatus,
  PruneResult,
  SolverStatus,
  SubmissionListing,
  WinnerRecordListing,
} from "./reads.ts";
export type { RetryPolicy } from "./retry.ts";
export { DEFAULT_READ_TIMEOUT_MS, withRetries } from "./retry.ts";
export type { SudokuRpcApi } from "./rpc.ts";
export { createRpcTransport, normalizeFailure } from "./rpc.ts";
export type {
  Deadlines as ResolvedDeadlines,
  ProofScheduleInput,
  ScheduleInput,
  Seconds,
} from "./schedule.ts";
export { days, hours, minutes, resolveSchedule } from "./schedule.ts";
export type {
  SolutionIdentity,
  SolutionStore,
  SolutionStoreKind,
  StoredSolution,
} from "./stores.ts";
export {
  createBrowserSolutionStore,
  createMemorySolutionStore,
  identityKey,
  parseEntry,
  serializeEntry,
} from "./stores.ts";
export type {
  AccountFilter,
  AccountSnapshot,
  ClockSnapshot,
  Commitment,
  FinalizedBlock,
  LatestBlockhash,
  Read,
  ReadFailureReason,
  ReadOptions,
  Scheduler,
  SendFailureKind,
  SendResult,
  SignatureStatus,
  SignatureStatuses,
  Transport,
} from "./transport.ts";
export {
  realScheduler,
  TransportReadError,
  TransportSendError,
} from "./transport.ts";
