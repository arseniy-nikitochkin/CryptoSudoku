/**
 * Constants of the program (spec 5.2) and of the SDK's own limits (spec 7.2).
 */

/** Reveals open this long after `commit_deadline`, in seconds (spec 5.2). */
export const REVEAL_GAP = 60;
/** `commit_deadline` is at least this far after creation, in seconds (spec 5.2). */
export const MIN_COMMIT_WINDOW = 60;
/** Reveals stay open at least this long, in seconds (spec 5.2). */
export const MIN_REVEAL_WINDOW = 3_600;
/** `reveal_deadline` is at most this far after creation, in seconds (spec 5.2). */
export const MAX_SCHEDULE = 365 * 86_400;
/** In proof mode the expiry is at least this far after creation, in seconds (spec 5.2, 15.10). */
export const MIN_PROOF_WINDOW = 3_600;
/** At most this many winners (spec 5.2). */
export const MAX_WINNERS = 32;
/** The smallest `commitFor` the SDK accepts: `MIN_COMMIT_WINDOW` plus 30 seconds to land (spec 7.2). */
export const MIN_COMMIT_FOR = MIN_COMMIT_WINDOW + 30;
/** The smallest `expiresIn` the SDK accepts: `MIN_PROOF_WINDOW` plus 30 seconds to land (spec 7.5). */
export const MIN_EXPIRES_IN = MIN_PROOF_WINDOW + 30;
/** Layout version this SDK reads (spec 5.1). */
export const LAYOUT_VERSION = 1;
/** `Bounty.mode` of commit-reveal (spec 5.1). */
export const MODE_COMMIT_REVEAL = 0;
/** `Bounty.mode` of proof mode (spec 5.1, 15). */
export const MODE_PROOF = 1;
/** Size of a Bounty account in bytes (spec 5.1). */
export const BOUNTY_SIZE = 536;
/** Size of a Submission account in bytes (spec 5.1). */
export const SUBMISSION_SIZE = 112;
/** Size of a WinnerRecord account in bytes (spec 15.10). */
export const WINNER_RECORD_SIZE = 75;
/** Size of a ProofUpload's header in bytes; the proof follows it (spec 15.10). */
export const PROOF_UPLOAD_HEADER = 68;
/** The most a ProofUpload can be created with, and grow by, in one instruction (spec 15.10). */
export const MAX_RESIZE = 10_240;
/** Bounty discriminator (spec 5.1). */
export const BOUNTY_DISCRIMINATOR = 1;
/** Submission discriminator (spec 5.1). */
export const SUBMISSION_DISCRIMINATOR = 2;
/** WinnerRecord discriminator (spec 15.10). */
export const WINNER_RECORD_DISCRIMINATOR = 3;
/** ProofUpload discriminator (spec 15.10). */
export const PROOF_UPLOAD_DISCRIMINATOR = 4;
/** `Submission.state` of a committed submission. */
export const STATE_COMMITTED = 1;
/** `Submission.state` of a verified submission. */
export const STATE_VERIFIED = 2;

/** The domain tag of the commitment hash (spec 5.5). */
export const COMMITMENT_DOMAIN = "sudoku-bounty/commit/v1";

/** Base fee per signature, in lamports. */
export const LAMPORTS_PER_SIGNATURE = 5_000n;

/** The lowest compute unit price the SDK starts from, in micro-lamports (spec 7.2). */
export const MIN_PRIORITY_PRICE = 1_000n;
/** Floor of the default priority fee cap on a SOL bounty, in lamports (spec 7.2). */
export const MIN_FEE_CAP_SOL = 5_000n;
/** Ceiling of the default priority fee cap, in lamports (spec 7.2). */
export const MAX_FEE_CAP = 10_000_000n;
/** Signatures allowed to an action other than commit and reveal (spec 7.2). */
export const MAX_SIGNINGS = 3;

/** Address of the Clock sysvar. */
export const CLOCK_SYSVAR_ADDRESS = "SysvarC1ock11111111111111111111111111111111";
