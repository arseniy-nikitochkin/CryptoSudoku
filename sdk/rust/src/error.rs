//! Typed errors (spec 7.2 "Typed errors").

use std::fmt;

use num_traits::FromPrimitive;
use solana_address::Address;
use solana_instruction::error::InstructionError;
use solana_signature::Signature;
use solana_transaction_error::TransactionError;
use sudoku_bounty_client::errors::SudokuBountyError as ProgramError;
use sudoku_core::BoardError;

use crate::transport::ReadError;

/// The result of a call to the SDK.
pub type Result<T, E = Error> = std::result::Result<T, E>;

/// Every error the SDK returns.
#[derive(Debug, Clone, thiserror::Error)]
#[non_exhaustive]
pub enum Error {
    /// An argument is out of range. Nothing was sent.
    #[error("{field}: {message}")]
    InvalidInput {
        /// The argument.
        field: &'static str,
        /// What is wrong with it.
        message: String,
    },
    /// The givens or a solution break the rules of a sudoku (the board's checks, which the program runs as well). Nothing was sent.
    #[error("{message}")]
    InvalidBoard {
        /// The rule, as the program names it.
        reason: BoardError,
        /// What is wrong.
        message: String,
    },
    /// The schedule breaks a limit: see [`Schedule`](crate::Schedule). Nothing was sent.
    #[error("{0}")]
    InvalidSchedule(String),
    /// A proof-mode schedule names a scheme that is not in the SDK's table
    /// ([`PROOF_SCHEMES`](crate::PROOF_SCHEMES)), or one without this board size (`docs/spec.md`
    /// 7.5). Nothing was sent. Whether the deployed program accepts a scheme of the table is the
    /// program's answer, [`ProgramError::UnsupportedScheme`].
    #[error("{message}")]
    UnsupportedScheme {
        /// The scheme.
        scheme: u16,
        /// The board's box side.
        box_side: u8,
        /// What is wrong.
        message: String,
    },
    /// No prover registered with the client proves the bounty's scheme for its board size
    /// (`docs/spec.md` 7.5). Nothing was proved or sent. Register one with
    /// [`ClientBuilder::prover`](crate::ClientBuilder::prover). For a scheme of the table that
    /// this SDK has no prover for, schemes 2 to 4, the message says that it can only be proved in a
    /// browser or with the TypeScript SDK.
    #[error("{}", prover_required_text(*scheme, *box_side))]
    ProverRequired {
        /// The bounty's scheme.
        scheme: u16,
        /// The board's box side.
        box_side: u8,
    },
    /// The prover failed. Nothing was sent for this proof.
    #[error("the prover of scheme {scheme} failed: {source}")]
    Prover {
        /// The bounty's scheme.
        scheme: u16,
        /// The board's box side.
        box_side: u8,
        /// What the prover reported.
        source: ProverError,
    },
    /// The mint cannot be used for a bounty, or is not one (`docs/spec.md` 5.6). Nothing was sent.
    #[error(transparent)]
    UnsupportedMint(Box<UnsupportedMint>),
    /// A token account is missing or would make the transfer fail. Nothing was sent,
    /// except what an uploaded proof had written before.
    #[error(transparent)]
    TokenAccount(Box<TokenAccountError>),
    /// The client has no wallet, and the action needs one. A separate fee payer does not stand in
    /// for it.
    #[error("this action needs a wallet, and the client has none")]
    WalletRequired,
    /// The wallet or the fee payer refused, or its signature does not fit the message. What it
    /// was asked to sign was not sent. Earlier transactions of a proof's upload can have landed.
    #[error("not signed: {0}")]
    SigningFailed(String),
    /// An account is missing or is not what the program writes. Nothing was sent, except
    /// what an uploaded proof had written before.
    #[error(transparent)]
    InvalidAccount(Box<InvalidAccount>),
    /// The chain's clock does not allow the action now. Nothing was sent, or nothing
    /// that was sent landed, except what an uploaded proof had written before.
    #[error(transparent)]
    WrongPhase(Box<WrongPhase>),
    /// A bounty with this `id` exists already: nothing was sent, so a repeated create cannot fund a
    /// second bounty.
    #[error(transparent)]
    BountyExists(Box<BountyExists>),
    /// Another call of this client (or of a clone) is committing for this bounty and solver right
    /// now. Nothing was sent. Wait for it, then call again.
    #[error("a commit of {solver} on {bounty} is still pending")]
    CommitPending {
        /// The bounty.
        bounty: Address,
        /// The solver.
        solver: Address,
    },
    /// Another `solve` of this client (or of a clone) is using this wallet's proof upload for the
    /// bounty right now. Nothing was sent. Wait for it, then call again.
    #[error("a solve of {solver} on {bounty} is using its proof upload")]
    UploadInUse {
        /// The bounty.
        bounty: Address,
        /// The solver.
        solver: Address,
    },
    /// The solver has committed a different solution, and the call did not agree to replace it.
    /// Nothing was sent. Agree with [`commit_with`](crate::SudokuBountyClient::commit_with) and
    /// [`Replace`](crate::Replace): `Replace::Commitment(existing_commitment)` names the one to
    /// replace, `Replace::Any` any.
    #[error(
        "a different solution is committed already; replacing it takes a later sequence number"
    )]
    ReplaceRequired {
        /// The commitment held on chain. Name it in [`Replace::Commitment`](crate::Replace).
        existing_commitment: [u8; 32],
        /// Its sequence number.
        seq: u32,
    },
    /// The solution store refused an operation.
    #[error(transparent)]
    SolutionStore(#[from] StoreError),
    /// No stored solution fits the commitment on chain, and none was given. Nothing was sent.
    #[error("no stored solution fits the commitment on chain")]
    SolutionNotFound {
        /// The commitment on chain.
        commitment: [u8; 32],
    },
    /// The solution given does not fit the commitment on chain. Nothing was sent.
    #[error("the solution does not fit the commitment on chain")]
    SolutionMismatch,
    /// The state on chain does not allow the action, for a reason other than the clock. Nothing
    /// was sent.
    #[error("{message}")]
    InvalidState {
        /// The reason.
        reason: StateReason,
        /// The reason in words.
        message: String,
    },
    /// The transaction failed its simulation or landed with an error, or no version of it landed
    /// within the signatures allowed.
    #[error(transparent)]
    TransactionFailed(Box<TransactionFailed>),
    /// The call stopped after a signature that may still land, and it is not known whether it did.
    /// Look the signatures up before trying again, and never send again on the `cause`: it is
    /// [`Error::Aborted`] or [`Error::Network`], which mean something else when they are the result
    /// of a call. A caller matches this variant first.
    #[error(transparent)]
    OutcomeUnknown(Box<OutcomeUnknown>),
    /// The call was aborted, and nothing it signed can still land. After a signature that may still
    /// land the result is [`Error::OutcomeUnknown`], which holds this as its `cause`.
    #[error("the call was aborted")]
    Aborted,
    /// Reads kept failing, and nothing the call signed can still land. After a signature that may
    /// still land the result is [`Error::OutcomeUnknown`], which holds this as its `cause`.
    #[error("{message}: {source}")]
    Network {
        /// What could not be read.
        message: String,
        /// The last failure.
        source: ReadError,
    },
}

/// The words of [`Error::ProverRequired`].
fn prover_required_text(scheme: u16, box_side: u8) -> String {
    match crate::provers::proof_scheme(scheme) {
        Some(known) if !crate::provers::has_native_prover(scheme) => format!(
            "scheme {scheme} ({}) has no prover in the Rust SDK: it can only be proved in a \
             browser or with the TypeScript SDK",
            known.name
        ),
        _ => format!(
            "no prover for scheme {scheme} and box side {box_side} is registered with this client"
        ),
    }
}

/// Why a mint cannot be used ([`Error::UnsupportedMint`]).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{mint} cannot be used for a bounty: {reason}")]
pub struct UnsupportedMint {
    /// The mint.
    pub mint: Address,
    /// The reason.
    pub reason: MintReason,
}

/// See [`UnsupportedMint`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MintReason {
    /// No account exists there.
    NotFound,
    /// It belongs to neither token program.
    WrongOwner,
    /// It is not a mint.
    Malformed,
    /// It is a mint that was never initialized.
    Uninitialized,
    /// It carries these extensions, which a bounty does not accept: names, or `unknown:<type>`.
    Extensions(Vec<String>),
}

impl fmt::Display for MintReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound => f.write_str("no account exists there"),
            Self::WrongOwner => f.write_str("it belongs to neither token program"),
            Self::Malformed => f.write_str("it is not a mint"),
            Self::Uninitialized => f.write_str("it is not initialized"),
            Self::Extensions(names) => write!(f, "extensions not accepted: {}", names.join(", ")),
        }
    }
}

/// A token account that cannot be used ([`Error::TokenAccount`]).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct TokenAccountError {
    /// What the action uses the account for.
    pub role: TokenAccountRole,
    /// The account.
    pub account: Address,
    /// The reason.
    pub reason: TokenAccountReason,
    /// The reason in words.
    pub message: String,
}

/// What an action uses a token account for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenAccountRole {
    /// The creator deposits the prize from it.
    Source,
    /// A prize or a refund goes to it.
    Destination,
    /// It holds the bounty's prizes.
    Vault,
}

/// Why a token account cannot be used.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenAccountReason {
    /// It does not exist.
    Missing,
    /// It holds less than the deposit.
    InsufficientBalance,
    /// Its `CpiGuard` is on, which makes the deposit fail.
    CpiGuard,
    /// It is frozen.
    Frozen,
    /// It requires a memo with every incoming transfer.
    MemoRequired,
    /// It is not a token account of the bounty's token program.
    Malformed,
    /// It has been given to another owner.
    WrongOwner,
    /// It holds another mint.
    WrongMint,
}

/// An account that is missing or is not what the program writes ([`Error::InvalidAccount`]).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{address}: {reason}")]
pub struct InvalidAccount {
    /// The address.
    pub address: Address,
    /// The reason.
    pub reason: AccountReason,
}

/// See [`InvalidAccount`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountReason {
    /// No account of the program exists there. Lamports sent to the address do not make one.
    NotFound,
    /// It has another type.
    WrongDiscriminator,
    /// It has another size, or a box side no board has.
    WrongSize,
    /// It has a layout version this SDK does not read.
    UnsupportedVersion(u8),
    /// It has an admission mode this SDK does not know.
    UnsupportedMode(u8),
    /// It has an unknown asset.
    UnsupportedAsset(u8),
    /// It has an unknown state.
    UnsupportedState(u8),
}

impl fmt::Display for AccountReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound => f.write_str("no such account of the program"),
            Self::WrongDiscriminator => f.write_str("an account of another type"),
            Self::WrongSize => f.write_str("an account of another size"),
            Self::UnsupportedVersion(v) => write!(f, "layout version {v} is not supported"),
            Self::UnsupportedMode(m) => write!(f, "admission mode {m} is not supported"),
            Self::UnsupportedAsset(a) => write!(f, "asset {a} is not supported"),
            Self::UnsupportedState(s) => write!(f, "state {s} is not supported"),
        }
    }
}

/// The clock does not allow an action ([`Error::WrongPhase`]).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct WrongPhase {
    /// The error the program would give.
    pub program_error: ProgramError,
    /// The chain's clock, in unix seconds.
    pub now: i64,
    /// When the action opens, if it is still to open.
    pub opens_at: Option<i64>,
    /// When the action closed, if it has.
    pub closed_at: Option<i64>,
    /// The reason in words.
    pub message: String,
}

/// A bounty with the given `id` exists already ([`Error::BountyExists`]). It may be the one that
/// an earlier create with an unknown outcome was making.
#[derive(Debug, Clone, thiserror::Error)]
#[error("a bounty with id {id} exists already at {bounty}")]
pub struct BountyExists {
    /// The bounty's address.
    pub bounty: Address,
    /// Its `id`.
    pub id: u64,
    /// The failure of the create this call signed, when the bounty appeared only after that. It
    /// carries the signature and says whether the create landed. `None` when nothing was signed.
    #[source]
    pub failed: Option<TransactionFailed>,
}

/// Why the state on chain does not allow an action ([`Error::InvalidState`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StateReason {
    /// The solver has no Submission here: none was committed, or it was paid or closed.
    NoSubmission,
    /// The Submission belongs to an earlier bounty at this address.
    StaleSubmission,
    /// The Submission has not been revealed.
    NotVerified,
    /// The Submission is verified already; a commit would throw the win away.
    AlreadyVerified,
    /// The winners list is full of lower sequence numbers.
    CannotWin,
    /// The Submission is not in the winners list.
    NotAWinner,
    /// Only the creator can do this.
    NotCreator,
    /// The Submission can still be revealed or paid, or the winner record's bounty instance still
    /// exists.
    NotRecoverable,
    /// Proof mode: every winner slot is taken.
    BountyFull,
    /// Proof mode: the wallet has won this bounty instance already.
    AlreadyWon,
    /// Another client of the same wallet closed or resized the proof upload while `solve` wrote it.
    UploadChanged,
    /// A part of the proof was not written within the signatures allowed to it.
    UploadIncomplete,
    /// The scheme's proof is uploaded in many transactions, so there is no instruction form of
    /// `solve` for it.
    UploadRequired,
}

/// Why a prover failed ([`Error::Prover`]).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[non_exhaustive]
pub enum ProverError {
    /// The proving key is not the one the prover carries for this scheme and board size: its
    /// SHA-256 differs.
    #[error("the proving key for box side {box_side} is not the one this prover carries")]
    KeyMismatch {
        /// The board's box side.
        box_side: u8,
    },
    /// The proving key could not be read.
    #[error("the proving key for box side {box_side} cannot be read: {message}")]
    KeyUnreadable {
        /// The board's box side.
        box_side: u8,
        /// What went wrong.
        message: String,
    },
    /// The prover does not prove boards of this size.
    #[error("the prover does not prove boards of box side {box_side}")]
    UnsupportedBoard {
        /// The board's box side.
        box_side: u8,
    },
    /// The solution does not solve the puzzle.
    #[error("the solution does not solve this puzzle")]
    InvalidSolution,
    /// The prover saw the abort signal and stopped.
    #[error("the proof was aborted")]
    Aborted,
    /// Any other failure, in words.
    #[error("{0}")]
    Failed(String),
}

/// The solution store refused an operation ([`Error::SolutionStore`]).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("the solution store refused to {operation}: {message}")]
pub struct StoreError {
    /// The operation.
    pub operation: StoreOperation,
    /// What the store reported.
    pub message: String,
}

/// An operation of a solution store.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoreOperation {
    /// Reading entries.
    Read,
    /// Writing a new entry.
    Write,
    /// Recording or clearing pending commits.
    Pending,
    /// Deleting an entry.
    Delete,
}

impl fmt::Display for StoreOperation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Read => "read",
            Self::Write => "write",
            Self::Pending => "record a commit",
            Self::Delete => "delete",
        })
    }
}

/// The error of a failed transaction, from a node or from LiteSVM.
#[derive(Debug, Clone, PartialEq)]
pub struct TransactionFailure {
    /// The error, or `None` when this version of the SDK does not know it.
    pub error: Option<TransactionError>,
    /// The position of the instruction that failed, when one did. Known also when `error` is not.
    pub instruction: Option<u8>,
    /// The error as it was reported.
    pub text: String,
}

/// Where a transaction failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailureStage {
    /// In the simulation of the first send. No fee was paid.
    Simulation,
    /// On chain: it landed, and its fee was paid.
    Execution,
    /// No version landed within the signatures allowed. No fee was paid.
    Expiry,
}

/// A failed transaction ([`Error::TransactionFailed`]).
#[derive(Debug, Clone, thiserror::Error)]
#[error("{message}")]
pub struct TransactionFailed {
    /// The last signature made.
    pub signature: Signature,
    /// Where it failed. Only at `Execution` did it land and pay its fee.
    pub stage: FailureStage,
    /// The error; `None` at `Expiry`.
    pub failure: Option<TransactionFailure>,
    /// The slot it landed in; `None` unless it landed.
    pub slot: Option<u64>,
    /// The failure in words.
    pub message: String,
    /// The position, in the transaction, of the instruction the action is about.
    pub(crate) anchor: Option<u8>,
}

impl TransactionFailed {
    /// The program's error, when the failure is one (spec 5.7).
    pub fn program_error(&self) -> Option<ProgramError> {
        self.failure
            .as_ref()
            .and_then(TransactionFailure::program_error)
    }
}

/// A signed transaction and the last block height at which it can land.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SignedAttempt {
    /// Its signature.
    pub signature: Signature,
    /// It can no longer land once the finalized block height is past this and no status exists.
    pub last_valid_block_height: u64,
}

/// A call that stopped before the outcome was known ([`Error::OutcomeUnknown`]).
#[derive(Debug, Clone, thiserror::Error)]
#[error("the call stopped before it was known whether its transaction landed: {cause}")]
pub struct OutcomeUnknown {
    /// Every signature made, or, for a commit that was waiting for earlier ones, theirs.
    pub attempts: Vec<SignedAttempt>,
    /// Why it stopped: [`Error::Aborted`] or [`Error::Network`].
    pub cause: Error,
    /// For a create: the bounty's address and its `id`. Calling again with the same `id` cannot
    /// fund a second bounty while this one exists.
    pub created: Option<(Address, u64)>,
}

impl TransactionFailure {
    /// A failure with the error a node or LiteSVM reported.
    pub fn new(error: TransactionError) -> Self {
        let instruction = match &error {
            TransactionError::InstructionError(index, _) => Some(*index),
            _ => None,
        };
        Self {
            text: error.to_string(),
            error: Some(error),
            instruction,
        }
    }

    /// A failure whose error this SDK does not know, as it was reported.
    pub fn unknown(text: impl Into<String>, instruction: Option<u8>) -> Self {
        Self {
            error: None,
            instruction,
            text: text.into(),
        }
    }

    /// The program's error, when the failure is one (spec 5.7).
    pub fn program_error(&self) -> Option<ProgramError> {
        match self.error {
            Some(TransactionError::InstructionError(_, InstructionError::Custom(code))) => {
                ProgramError::from_u32(code)
            }
            _ => None,
        }
    }

    /// An account that belongs to another program than the one called expects. For a submission from
    /// an upload this is what an upload that was closed meanwhile looks like.
    pub(crate) fn is_wrong_owner(&self) -> bool {
        matches!(
            self.error,
            Some(TransactionError::InstructionError(
                _,
                InstructionError::InvalidAccountOwner
            ))
        ) || self.names("InvalidAccountOwner")
    }

    /// Whether the text of an error this SDK does not know names `name`.
    fn names(&self, name: &str) -> bool {
        self.error.is_none() && self.text.contains(name)
    }

    /// An instruction that ran out of compute units: the runtime reports this as
    /// `ComputationalBudgetExceeded`, or as `ProgramFailedToComplete` when a program's own code, or
    /// a program it calls, runs out. Both count, also by name in an error this SDK does not know.
    pub(crate) fn is_compute_exhausted(&self) -> bool {
        matches!(
            self.error,
            Some(TransactionError::InstructionError(
                _,
                InstructionError::ComputationalBudgetExceeded
                    | InstructionError::ProgramFailedToComplete
            ))
        ) || self.names("ComputationalBudgetExceeded")
            || self.names("ProgramFailedToComplete")
    }

    /// A node that does not know the blockhash yet.
    pub(crate) fn is_blockhash_not_found(&self) -> bool {
        matches!(self.error, Some(TransactionError::BlockhashNotFound))
            || self.names("BlockhashNotFound")
    }

    /// A node that already processed the transaction: it landed.
    pub(crate) fn is_already_processed(&self) -> bool {
        matches!(self.error, Some(TransactionError::AlreadyProcessed))
            || self.names("AlreadyProcessed")
    }
}

impl fmt::Display for TransactionFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.text)
    }
}
