/**
 * `@sudoku-bounty/sdk`: the TypeScript SDK of Sudoku Bounty (spec 7).
 *
 * Node-only code is behind `@sudoku-bounty/sdk/node` (the file store) and
 * `@sudoku-bounty/sdk/litesvm` (the LiteSVM transport).
 */

export type {
  AccountResult,
  AssetCode,
  AssetKind,
  BountyAccount,
  SubmissionAccount,
} from "./accounts.ts";
export { decodeBounty, decodeSubmission } from "./accounts.ts";
export type {
  ActionResult,
  ClaimInput,
  ClaimResult,
  CloseBountyResult,
  CommitInput,
  CommitResult,
  CreateBountyResult,
  RecoverRentResult,
  RevealInput,
  RevealNotSentReason,
  RevealResult,
} from "./actions.ts";
export type {
  AdmissionMethod,
  BountyPhase,
  CreatorAction,
  SolverNextAction,
  SolverOutcome,
} from "./admission.ts";
export { canStillWin, commitReveal, isWinner } from "./admission.ts";
export type { AssetDescription } from "./assets.ts";
export type { BoardFormat, BoxSide } from "./board.ts";
export { Board } from "./board.ts";
export type {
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
export type {
  BountyFilter,
  BountyStatus,
  Deadlines,
  GetStatusOptions,
  PruneResult,
  SolverStatus,
  SubmissionListing,
} from "./reads.ts";
export type { RetryPolicy } from "./retry.ts";
export { DEFAULT_READ_TIMEOUT_MS, withRetries } from "./retry.ts";
export type { SudokuRpcApi } from "./rpc.ts";
export { createRpcTransport, normalizeFailure } from "./rpc.ts";
export type { Deadlines as ResolvedDeadlines, ScheduleInput, Seconds } from "./schedule.ts";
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
