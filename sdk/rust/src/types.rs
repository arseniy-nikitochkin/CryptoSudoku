//! Inputs and results of the actions, and what the reads return (spec 7.3).

use std::fmt;
use std::time::Duration;

use solana_address::Address;
use solana_instruction::Instruction;
use solana_signature::Signature;
use sudoku_bounty_client::errors::SudokuBountyError as ProgramError;

use crate::abort::AbortSignal;
use crate::board::Board;
use crate::landing::Finalization;
use crate::progress::ProgressCallback;
use crate::stores::StoreKind;
use crate::transport::Commitment;

// ------------------------------------------------------------------ inputs

/// Options common to all actions. `ActionOptions::default()` is what the short forms use.
#[derive(Clone, Default)]
pub struct ActionOptions {
    /// Receives progress reports.
    pub on_progress: Option<ProgressCallback>,
    /// Aborts the call. Once a signature was sent, the call ends with
    /// [`Error::OutcomeUnknown`](crate::Error::OutcomeUnknown). A signal stays aborted: give each
    /// call that should be abortable on its own a new [`AbortSignal`].
    pub abort: AbortSignal,
    /// The cap on the priority fee of one transaction, in lamports, in place of the default. The
    /// default for a SOL bounty is a hundredth of the prize per winner, at least 5,000 and at most
    /// 10,000,000; for a token bounty 10,000,000; for `recover_rent` a tenth of the rent it
    /// returns. The base fee of 5,000 lamports per signature comes on top.
    pub max_priority_fee_lamports: Option<u64>,
    /// Return only once the transaction is finalized, or once waiting for that has failed.
    pub wait_for_finalization: bool,
}

impl fmt::Debug for ActionOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ActionOptions")
            .field("on_progress", &self.on_progress.is_some())
            .field("abort", &self.abort)
            .field("max_priority_fee_lamports", &self.max_priority_fee_lamports)
            .field("wait_for_finalization", &self.wait_for_finalization)
            .finish()
    }
}

/// The prize of each winner.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Prize {
    /// SOL.
    Sol {
        /// Lamports.
        per_winner: u64,
    },
    /// A token of SPL Token or Token-2022. The SDK finds out which from the mint. `per_winner` is
    /// in base units: 1 token is `10^decimals` of them. The creator's associated token account
    /// must exist and hold `per_winner` times `winners`.
    Token {
        /// The mint.
        mint: Address,
        /// Base units of the token.
        per_winner: u64,
    },
}

/// When commits and reveals close, or, for a proof-mode bounty, its scheme and when it expires.
/// The form decides the mode: [`Relative`](Self::Relative) and [`Absolute`](Self::Absolute) make a
/// commit-reveal bounty, [`ProofRelative`](Self::ProofRelative) and
/// [`ProofAbsolute`](Self::ProofAbsolute) a proof-mode one.
///
/// In commit-reveal, commits stay open at least 90 seconds, reveals open a minute after commits
/// close and stay open at least an hour. In proof mode the bounty takes proofs for at least an
/// hour, and `expires_in` is at least an hour and 30 seconds. Either way the last deadline is at
/// most a year ahead (`docs/spec.md` 5.2, 7.2, 7.5, 15.10).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Schedule {
    /// From the chain's clock at each signature. Whole seconds.
    Relative {
        /// How long commits stay open: at least 90 seconds.
        commit_for: Duration,
        /// How long reveals stay open once they open, a minute after commits close: at least an
        /// hour.
        reveal_for: Duration,
    },
    /// In unix seconds.
    Absolute {
        /// When commits close.
        commit_deadline: i64,
        /// When reveals close.
        reveal_deadline: i64,
    },
    /// Proof mode: the bounty accepts proofs of `scheme` (see [`PROOF_SCHEMES`](crate::PROOF_SCHEMES))
    /// until `expires_in` after the chain's clock at each signature. Whole seconds.
    ProofRelative {
        /// The one proof scheme the bounty accepts.
        scheme: u16,
        /// How long it takes proofs: at least an hour and 30 seconds.
        expires_in: Duration,
    },
    /// Proof mode, with the expiry in unix seconds.
    ProofAbsolute {
        /// The one proof scheme the bounty accepts.
        scheme: u16,
        /// When it stops taking proofs.
        expires_at: i64,
    },
}

impl Schedule {
    /// The admission mode this form of the schedule makes.
    pub fn mode(&self) -> AdmissionMode {
        match self {
            Self::Relative { .. } | Self::Absolute { .. } => AdmissionMode::CommitReveal,
            Self::ProofRelative { .. } | Self::ProofAbsolute { .. } => AdmissionMode::Proof,
        }
    }

    /// The proof scheme; `None` in commit-reveal.
    pub fn scheme(&self) -> Option<u16> {
        match *self {
            Self::Relative { .. } | Self::Absolute { .. } => None,
            Self::ProofRelative { scheme, .. } | Self::ProofAbsolute { scheme, .. } => Some(scheme),
        }
    }
}

/// The input of `create_bounty`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreateBounty {
    /// The givens.
    pub board: Board,
    /// What each winner receives.
    pub prize: Prize,
    /// How many winners, 1 to 32.
    pub winners: u8,
    /// The deadlines.
    pub schedule: Schedule,
    /// The bounty's `id`, or `None` for a random one. Calling again with the same `id` after an
    /// unknown outcome cannot fund a second bounty while the first one exists.
    pub id: Option<u64>,
}

/// Whether a commit may replace a different solution committed before by the same solver. The
/// replacement takes the next sequence number, behind every commit made since: it can rank below
/// solvers the first commit would have beaten, it can lose immediate payment at the reveal, and the
/// solution of the first commit no longer reveals.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Replace {
    /// It may not.
    #[default]
    No,
    /// It may replace any.
    Any,
    /// It may replace the one with this commitment.
    Commitment([u8; 32]),
}

/// The input of `commit_with`.
#[derive(Clone, Copy)]
pub struct Commit<'a> {
    /// The bounty.
    pub bounty: Address,
    /// The solution: every cell, row by row, from 1 to the board's side.
    pub solution: &'a [u8],
    /// Whether to replace a different solution committed before.
    pub replace: Replace,
    /// Go on with the solution in memory only when the store refuses it. The commit is still sent,
    /// and a restart before the reveal loses the solution, and the prize with it.
    pub allow_memory_only: bool,
}

impl<'a> Commit<'a> {
    /// What the short form `commit` uses: nothing is replaced, and the store must take the
    /// solution.
    pub fn new(bounty: Address, solution: &'a [u8]) -> Self {
        Self {
            bounty,
            solution,
            replace: Replace::No,
            allow_memory_only: false,
        }
    }
}

impl fmt::Debug for Commit<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Commit")
            .field("bounty", &self.bounty)
            .field("replace", &self.replace)
            .field("allow_memory_only", &self.allow_memory_only)
            .finish_non_exhaustive()
    }
}

/// The input of `reveal_with`.
#[derive(Clone, Copy)]
pub struct Reveal<'a> {
    /// The bounty.
    pub bounty: Address,
    /// The solution, when the store does not have it. It must fit the commitment on chain.
    pub solution: Option<&'a [u8]>,
    /// Claim in the same transaction when the prize can be paid at once.
    pub claim: bool,
    /// Wait for reveals to open. When false, a call before that ends with
    /// [`Error::WrongPhase`](crate::Error::WrongPhase).
    pub wait_for_opening: bool,
}

impl Reveal<'_> {
    /// What the short form `reveal` uses: the stored solution, with the claim, after waiting for
    /// reveals to open.
    pub fn new(bounty: Address) -> Self {
        Self {
            bounty,
            solution: None,
            claim: true,
            wait_for_opening: true,
        }
    }
}

impl fmt::Debug for Reveal<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Reveal")
            .field("bounty", &self.bounty)
            .field("claim", &self.claim)
            .field("wait_for_opening", &self.wait_for_opening)
            .finish_non_exhaustive()
    }
}

/// The input of `solve_with`.
#[derive(Clone, Copy)]
pub struct Solve<'a> {
    /// The bounty.
    pub bounty: Address,
    /// The solution: every cell, row by row, from 1 to the board's side. In proof mode it is held
    /// for the call only, and never stored, sent or reported.
    pub solution: &'a [u8],
    /// Commit-reveal only, as in [`Commit`]: whether to replace a different solution committed
    /// before. Proof mode ignores it.
    pub replace: Replace,
    /// Commit-reveal only, as in [`Commit`]. Proof mode stores nothing and ignores it.
    pub allow_memory_only: bool,
}

impl<'a> Solve<'a> {
    /// What the short form `solve` uses: in commit-reveal, the defaults of [`Commit::new`].
    pub fn new(bounty: Address, solution: &'a [u8]) -> Self {
        Self {
            bounty,
            solution,
            replace: Replace::No,
            allow_memory_only: false,
        }
    }
}

impl fmt::Debug for Solve<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Solve")
            .field("bounty", &self.bounty)
            .field("replace", &self.replace)
            .field("allow_memory_only", &self.allow_memory_only)
            .finish_non_exhaustive()
    }
}

/// The input of `claim_with`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Claim {
    /// The bounty.
    pub bounty: Address,
    /// The solver to pay; `None` for the client's wallet. Anyone may pay a winner.
    pub solver: Option<Address>,
}

// ----------------------------------------------------------------- results

/// A transaction that landed without an error.
#[derive(Debug, Clone)]
pub struct Landed {
    /// Its signature.
    pub signature: Signature,
    /// Every signature made for the action, the landed one last.
    pub signatures: Vec<Signature>,
    /// The slot it ran in.
    pub slot: u64,
    /// The fee it paid in lamports, base and priority.
    pub fee_lamports: u64,
    /// Waits for finalization.
    pub finalization: Finalization,
}

/// The deadlines of a bounty, in unix seconds. A proof-mode bounty has one, its expiry, in
/// `reveal_deadline`, and the other two are 0.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Deadlines {
    /// Commits close.
    pub commit_deadline: i64,
    /// Reveals open: a minute after commits close.
    pub reveal_opens: i64,
    /// Reveals close; in proof mode the expiry.
    pub reveal_deadline: i64,
}

/// The result of `create_bounty`.
#[derive(Debug, Clone)]
pub struct CreatedBounty {
    /// The bounty's address.
    pub bounty: Address,
    /// Its `id`.
    pub id: u64,
    /// The deadlines the landed transaction carried.
    pub deadlines: Deadlines,
    /// For a token, its mint as read for the create, with the authorities worth a warning.
    pub mint: Option<AssetDescription>,
    /// The transaction.
    pub transaction: Landed,
}

/// The result of `commit`.
#[derive(Debug, Clone)]
pub struct CommitResult {
    /// The commitment on chain.
    pub commitment: [u8; 32],
    /// The sequence number, or `None` when it could not be read back.
    pub seq: Option<u32>,
    /// Where the solution is stored.
    pub storage: StoreKind,
    /// The transaction, or `None` when this bounty already held the same commitment, so that
    /// nothing was sent.
    pub transaction: Option<Landed>,
}

/// What a `reveal` found or did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RevealOutcome {
    /// This call revealed the solution.
    Revealed,
    /// An earlier reveal had landed, so nothing was revealed again.
    AlreadyVerified,
    /// The Submission no longer exists: it was paid or closed. Which one is not known.
    SubmissionClosed,
}

/// Why a reveal carried no claim.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClaimSkipped {
    /// The call did not ask for one.
    NotRequested,
    /// Lower sequence numbers may still be revealed. The claim opens at the reveal deadline.
    SeqNotBelowWinners,
    /// Lower sequence numbers took every prize.
    NotAWinner,
    /// The bounty's vault cannot pay.
    VaultUnusable,
    /// The solver's token account is frozen.
    DestinationFrozen,
    /// The solver's token account requires a memo.
    DestinationMemoRequired,
    /// The solver's token account has been given to another owner.
    DestinationWrongOwner,
    /// The solver's token account cannot be paid for another reason.
    DestinationUnusable,
    /// The claim failed, with this error when it is the program's.
    ClaimFailed(Option<ProgramError>),
}

/// The result of `reveal`.
#[derive(Debug, Clone)]
pub struct RevealResult {
    /// What the call found or did.
    pub outcome: RevealOutcome,
    /// The transaction that landed: the reveal, or a claim alone when an earlier reveal had
    /// landed. `None` when nothing was sent.
    pub transaction: Option<Landed>,
    /// The sequence number, or `None` when the Submission was gone before the call read it.
    pub seq: Option<u32>,
    /// Whether this call paid the prize.
    pub claimed: bool,
    /// Whether the prize is still to be claimed, now or once claims open.
    pub claim_due: bool,
    /// The prize this call paid.
    pub prize: Option<u64>,
    /// Why no claim was made, when none was.
    pub claim_skipped: Option<ClaimSkipped>,
}

/// The result of `claim`.
#[derive(Debug, Clone)]
pub struct ClaimResult {
    /// The solver who was paid.
    pub solver: Address,
    /// The prize.
    pub prize: u64,
    /// The Submission's rent, returned to the solver.
    pub rent_returned: u64,
    /// The transaction.
    pub transaction: Landed,
}

/// The result of `close_bounty`.
#[derive(Debug, Clone)]
pub struct CloseBountyResult {
    /// The unwon prizes this call returned to the creator.
    pub refunded: u64,
    /// Whether the bounty's accounts were closed.
    pub closed: bool,
    /// Winners still to be paid with `claim` before the accounts can be closed.
    pub unpaid_winners: u8,
    /// The transaction.
    pub transaction: Landed,
}

/// The account `recover_rent` closed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RentAccount {
    /// The solver's Submission.
    Submission,
    /// The solver's winner record.
    WinnerRecord,
    /// The solver's proof upload.
    ProofUpload,
}

/// The result of `recover_rent`.
#[derive(Debug, Clone)]
pub struct RecoverRentResult {
    /// Which account was closed.
    pub account: RentAccount,
    /// Its rent, returned to the solver.
    pub rent_returned: u64,
    /// The transaction.
    pub transaction: Landed,
}

/// How a proof-mode `solve` was paid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProofOutcome {
    /// This call's transaction landed: the proof was accepted and the prize paid.
    Won,
    /// A win of this wallet that this call did not land itself: a version signed earlier in the
    /// call, or another call of the same wallet. The winner record showed it before the next
    /// signature, or after a failure with `AlreadyWon` or `BountyFull`. The prize was paid; no
    /// signature is named for it.
    WonEarlier,
}

/// The result of `solve` in proof mode.
#[derive(Debug, Clone)]
pub struct ProofResult {
    /// How it was paid.
    pub outcome: ProofOutcome,
    /// The prize, in lamports or base units.
    pub prize: u64,
    /// The proof scheme.
    pub scheme: u16,
    /// How long proving took.
    pub proving_time: Duration,
    /// The proof's size in bytes.
    pub proof_len: usize,
    /// The winner record, whose rent `recover_rent` returns once the bounty is closed.
    pub winner_record: Address,
    /// The transaction; `None` for [`ProofOutcome::WonEarlier`].
    pub transaction: Option<Landed>,
}

/// The result of `solve`: which action it was.
#[derive(Debug, Clone)]
pub enum SolveResult {
    /// Commit-reveal: a commit. Go on with `reveal`.
    Committed(CommitResult),
    /// Proof mode: proved, submitted and paid.
    Proved(ProofResult),
}

impl SolveResult {
    /// The transaction that landed, when one did.
    pub fn transaction(&self) -> Option<&Landed> {
        match self {
            Self::Committed(result) => result.transaction.as_ref(),
            Self::Proved(result) => result.transaction.as_ref(),
        }
    }
}

/// Instructions of an action, not signed and not sent.
///
/// `Debug` leaves out the instruction data, which can hold the solution.
#[derive(Clone, PartialEq, Eq)]
pub struct BuiltInstructions {
    /// The program's instructions, and the creation of a token account where one is missing.
    pub instructions: Vec<Instruction>,
    /// The compute limit for them, the two compute budget instructions included.
    pub compute_units: u32,
}

impl fmt::Debug for BuiltInstructions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let instructions: Vec<String> = self
            .instructions
            .iter()
            .map(|i| {
                format!(
                    "{} ({} accounts, {} data bytes)",
                    i.program_id,
                    i.accounts.len(),
                    i.data.len()
                )
            })
            .collect();
        f.debug_struct("BuiltInstructions")
            .field("instructions", &instructions)
            .field("compute_units", &self.compute_units)
            .finish()
    }
}

/// The instructions of a create.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuiltCreate {
    /// The instructions.
    pub built: BuiltInstructions,
    /// The bounty's address.
    pub bounty: Address,
    /// Its `id`.
    pub id: u64,
    /// Its deadlines.
    pub deadlines: Deadlines,
}

// ------------------------------------------------------------------- reads

/// How a bounty decides its winners (`docs/spec.md` 5.3, 15).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AdmissionMode {
    /// Mode 0: solvers commit, then reveal; the lowest sequence numbers win.
    CommitReveal,
    /// Mode 1: a solver submits a proof of one scheme and is paid at once; the first N win.
    Proof,
}

/// What a bounty pays in: SOL, or a token of one of the two token programs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AssetKind {
    /// SOL.
    Sol,
    /// A mint of SPL Token.
    SplToken,
    /// A mint of Token-2022.
    Token2022,
}

/// A Bounty account, as the program stores it (`docs/spec.md` 5.1, 15.10).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BountyAccount {
    /// Its address.
    pub address: Address,
    /// How it decides its winners.
    pub mode: AdmissionMode,
    /// The proof scheme it accepts; `None` in commit-reveal. A scheme this SDK does not know is
    /// given all the same.
    pub scheme: Option<u16>,
    /// What it pays in.
    pub asset: AssetKind,
    /// The givens.
    pub board: Board,
    /// The number of prizes.
    pub max_winners: u8,
    /// How many prizes were paid.
    pub claimed: u8,
    /// Whether the unwon prizes went back to the creator.
    pub refunded: bool,
    /// Who created it.
    pub creator: Address,
    /// The token's mint; `None` for SOL.
    pub mint: Option<Address>,
    /// The token account that holds the prizes; `None` for SOL.
    pub vault: Option<Address>,
    /// The `id` in its address.
    pub id: u64,
    /// The prize of each winner, in lamports or base units.
    pub prize_per_winner: u64,
    /// The slot it was created in, which tells it from an earlier bounty at this address.
    pub created_slot: u64,
    /// When commits close, in unix seconds; 0 in proof mode.
    pub commit_deadline: i64,
    /// When reveals close, in unix seconds; in proof mode the expiry.
    pub reveal_deadline: i64,
    /// How many commits it took; 0 in proof mode.
    pub commit_count: u32,
    /// The winners' sequence numbers, ascending; empty in proof mode.
    pub winners: Vec<u32>,
    /// How many winners it has: the length of `winners` in commit-reveal, the proofs accepted in
    /// proof mode.
    pub winner_count: u8,
}

impl BountyAccount {
    /// The expiry of a proof-mode bounty, in unix seconds; `None` in commit-reveal.
    pub fn expires_at(&self) -> Option<i64> {
        (self.mode == AdmissionMode::Proof).then_some(self.reveal_deadline)
    }
}

/// The state of a Submission.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SubmissionState {
    /// A solution is committed.
    Committed,
    /// The solution was revealed and is correct.
    Verified,
}

/// A Submission account: a solver's commit on one bounty, with its commitment and sequence number
/// (`docs/spec.md` 5.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubmissionAccount {
    /// Its address.
    pub address: Address,
    /// Its state.
    pub state: SubmissionState,
    /// The bounty.
    pub bounty: Address,
    /// The solver.
    pub solver: Address,
    /// The commitment.
    pub commitment: [u8; 32],
    /// The sequence number.
    pub seq: u32,
    /// The bounty's `created_slot` at the commit.
    pub bounty_created_slot: u64,
    /// Its rent, returned to the solver when it closes.
    pub lamports: u64,
}

/// A WinnerRecord account: a wallet won one instance of a proof-mode bounty and was paid
/// (`docs/spec.md` 15.10). While that instance exists it keeps the wallet from winning again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinnerRecordAccount {
    /// Its address.
    pub address: Address,
    /// The bounty.
    pub bounty: Address,
    /// The winner.
    pub solver: Address,
    /// The bounty's `created_slot` when it was won.
    pub bounty_created_slot: u64,
    /// Its rent, returned to the winner when it closes.
    pub lamports: u64,
}

/// A ProofUpload account: the proof a solver collects when it is too large for one transaction
/// (`docs/spec.md` 15.10).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProofUploadAccount {
    /// Its address.
    pub address: Address,
    /// The address of the bounty it was opened for, which may hold no account.
    pub bounty: Address,
    /// The solver, the only one who can write or close it.
    pub solver: Address,
    /// The bytes it has for the proof. They may not all be written.
    pub proof_len: usize,
    /// Its rent, returned to the solver when it closes.
    pub lamports: u64,
}

/// A mint, with what a creator or a winner should know before using it: its decimals, who can
/// freeze or close it, and its extensions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetDescription {
    /// SPL Token or Token-2022.
    pub kind: AssetKind,
    /// The mint.
    pub mint: Address,
    /// Its decimals.
    pub decimals: u8,
    /// Its supply in base units.
    pub supply: u64,
    /// Who can freeze token accounts, the bounty's vault and a winner's account included.
    pub freeze_authority: Option<Address>,
    /// Who can close the mint (`MintCloseAuthority`).
    pub close_authority: Option<Address>,
    /// Its extensions: names, or `unknown:<type>`.
    pub extensions: Vec<String>,
    /// Those of them that a bounty does not accept. A bounty can use the mint when this is empty.
    pub rejected_extensions: Vec<String>,
}

/// The phase of a bounty by the chain's clock. In commit-reveal a solver can enter only in
/// `Commit`, and one who has committed reveals in `Reveal`. A proof-mode bounty is `Open`, then
/// `Settlement` or `Closed`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BountyPhase {
    /// Commits are open.
    Commit,
    /// Commits have closed and reveals are not open yet.
    Gap,
    /// Reveals are open.
    Reveal,
    /// Reveals have closed, or a proof-mode bounty has expired: winners are paid and unwon
    /// prizes go back.
    Settlement,
    /// Nothing is left to do but close the accounts.
    Closed,
    /// Proof mode: proofs are taken until the expiry or the last free slot.
    Open,
}

/// A solver's result so far. A paid winner's Submission is closed, so it reads as `None`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SolverOutcome {
    /// No Submission on this bounty.
    None,
    /// Committed, and can still win.
    Pending,
    /// Won, and not paid yet.
    WonUnpaid,
    /// Revealed, but not among the winners.
    NotAWinner,
    /// Not revealed in time, or can no longer win.
    Missed,
    /// Proof mode: won this bounty instance, and was paid in the same transaction.
    WonPaid,
}

/// What a solver can do next. Times are unix seconds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SolverAction {
    /// Commit a solution.
    Commit {
        /// Until when.
        closes_at: i64,
    },
    /// Reveal the solution.
    Reveal {
        /// Until when.
        closes_at: i64,
        /// Whether the reveal pays the prize at once.
        also_claims: bool,
    },
    /// Claim the prize.
    Claim,
    /// Recover the rent of a Submission that will not be paid.
    RecoverRent,
    /// Wait until reveals open.
    WaitForReveal {
        /// When they open.
        opens_at: i64,
        /// Until when another solution can still be committed.
        commit_again_until: Option<i64>,
    },
    /// Wait until claims open.
    WaitForClaim {
        /// When they open.
        opens_at: i64,
    },
    /// Nothing: commits have closed, or in proof mode the wallet has won, or the bounty is full or
    /// expired.
    Nothing,
    /// Proof mode: prove and submit a solution with `solve`.
    Solve {
        /// Until when: the expiry.
        closes_at: i64,
    },
}

/// What the creator can do next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CreatorAction {
    /// Wait until this time, or until every prize is paid.
    Wait {
        /// The reveal deadline, in unix seconds.
        until: i64,
    },
    /// Call `close_bounty`.
    Close {
        /// The unwon prizes it returns.
        refund: u64,
        /// Whether it also closes the accounts. It does not while winners are unpaid.
        closes_accounts: bool,
    },
    /// Pay the winners with `claim`, then close.
    PayWinners {
        /// How many are unpaid.
        unpaid: u8,
    },
}

/// A bounty's state, computed for the caller from the chain's clock and accounts.
#[derive(Debug, Clone, PartialEq)]
pub struct BountyStatus {
    /// The account.
    pub account: BountyAccount,
    /// The phase.
    pub phase: BountyPhase,
    /// The chain's clock the status was computed with, in unix seconds.
    pub now: i64,
    /// The slot the clock and the accounts were read at.
    pub context_slot: u64,
    /// The deadlines.
    pub deadlines: Deadlines,
    /// Winners not paid yet.
    pub unpaid_winners: u8,
    /// Whether the winners list can no longer change.
    pub winners_final: bool,
    /// What a refund would return now.
    pub refundable: u64,
    /// What the creator can do next.
    pub creator_action: CreatorAction,
    /// The mint of a token bounty. `None` for SOL, in listings, and when it cannot be read.
    pub mint: Option<AssetDescription>,
    /// The solver's side. `None` in listings, and without a wallet unless a solver was named.
    pub solver: Option<SolverStatus>,
}

/// A solver's side of a bounty.
#[derive(Debug, Clone, PartialEq)]
pub struct SolverStatus {
    /// The solver.
    pub solver: Address,
    /// Their Submission.
    pub submission: Option<SubmissionAccount>,
    /// Whether it belongs to this bounty and not to an earlier one at the same address.
    pub belongs_to_this_bounty: bool,
    /// The result so far.
    pub outcome: SolverOutcome,
    /// What they can do next.
    pub next_action: SolverAction,
    /// Where the solution of a `Committed` Submission of this bounty is stored; `None` when it is
    /// not stored, or there is no such Submission.
    pub solution_stored: Option<StoreKind>,
    /// Their winner record at this bounty's address, of this instance or an earlier one. Read for
    /// a proof-mode bounty only; `None` in commit-reveal.
    pub winner_record: Option<WinnerRecordAccount>,
}

/// Options of `status_with`.
#[derive(Debug, Clone)]
pub struct StatusOptions {
    /// Whose Submission to include; `None` for the client's wallet.
    pub solver: Option<Address>,
    /// The commitment to read at.
    pub commitment: Commitment,
    /// The answer must reflect this slot or a later one.
    pub min_context_slot: Option<u64>,
    /// Aborts the call.
    pub abort: AbortSignal,
}

impl Default for StatusOptions {
    /// The client's wallet, at confirmed commitment.
    fn default() -> Self {
        Self {
            solver: None,
            commitment: Commitment::Confirmed,
            min_context_slot: None,
            abort: AbortSignal::new(),
        }
    }
}

/// Which bounties `list_bounties` returns. The default is all of them, in both modes. A solver can
/// still enter only a bounty in the [`BountyPhase::Commit`] or [`BountyPhase::Open`] phase.
/// Accounts of other layout versions or admission modes are never returned.
#[derive(Debug, Clone, Default)]
pub struct BountyFilter {
    /// In this admission mode; `None` for both.
    pub mode: Option<AdmissionMode>,
    /// In one of these phases; empty for any.
    pub phases: Vec<BountyPhase>,
    /// With this box side: 2, 3 or 4.
    pub box_side: Option<u8>,
    /// That pay in this kind of asset.
    pub asset: Option<AssetKind>,
    /// That pay in this mint.
    pub mint: Option<Address>,
    /// Created by this address.
    pub creator: Option<Address>,
    /// On which this address has a Submission or a winner record.
    pub solver: Option<Address>,
}

/// One Submission in `list_submissions`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubmissionListing {
    /// The Submission.
    pub submission: SubmissionAccount,
    /// Whether it is among the winners. A winner that is listed has not been paid, because a
    /// claim closes the Submission.
    pub is_winner: bool,
    /// Whether its prize can be claimed now.
    pub claimable: bool,
}

/// Which winner records `list_winner_records` returns.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinnerRecordFilter {
    /// The winners of this proof-mode bounty: the records of its current instance.
    Bounty(Address),
    /// This solver's records whose rent can be recovered: those whose bounty instance no longer
    /// exists.
    Solver(Address),
}

/// One winner record in `list_winner_records`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinnerRecordListing {
    /// The record.
    pub record: WinnerRecordAccount,
    /// Whether `recover_rent` would close it now: no Bounty is at its address, or another
    /// instance is.
    pub recoverable: bool,
}
