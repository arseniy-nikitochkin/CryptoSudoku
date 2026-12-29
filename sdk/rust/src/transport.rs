//! Everything the SDK needs from the network goes through [`Transport`], and all waiting goes
//! through [`Scheduler`]. Two transports ship: [`RpcTransport`](crate::RpcTransport)
//! and, behind the `litesvm` feature, `litesvm::LiteSvmTransport`. A test can pass its own: a fake
//! that drops, delays and lands transactions as it chooses.
//!
//! The SDK never reads the local clock for a decision. Chain time comes from the Clock sysvar,
//! read as an account; the passing of real time comes from the `Scheduler`.
//!
//! Every method blocks until it can answer or fails. The SDK runs each call on a thread of its
//! own, so a method may take as long as it needs: after 30 seconds, or on an abort, the call
//! goes on without it and drops a late answer. A method that panics counts as failed.
//!
//! A failed read proves nothing: the SDK never concludes from one that a transaction did not
//! land or that a deadline passed. It repeats the read (`docs/spec.md` 7.2, "Failed reads"), so an
//! implementation must not repeat anything by itself.

use std::time::Duration;

use solana_address::Address;
use solana_hash::Hash;
use solana_signature::Signature;
use solana_transaction::Transaction;

use crate::abort::{pause, AbortSignal, Aborted, Request, Waited};
use crate::error::TransactionFailure;

/// How final an answer is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Commitment {
    /// Seen by the node that answers.
    Processed,
    /// Voted on by most of the stake. A transaction has landed at this level.
    Confirmed,
    /// Cannot be rolled back.
    Finalized,
}

/// An account as read from the chain.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountSnapshot {
    /// Its address.
    pub address: Address,
    /// The program that owns it.
    pub owner: Address,
    /// Its balance.
    pub lamports: u64,
    /// Its data.
    pub data: Vec<u8>,
}

/// An answer and the slot it reflects (the RPC's `context.slot`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Read<T> {
    /// The answer.
    pub value: T,
    /// The slot it reflects.
    pub context_slot: u64,
}

/// Options of an account read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReadOptions {
    /// The level the answer must be at.
    pub commitment: Commitment,
    /// The answer must reflect this slot or a later one. A node that has not reached it fails
    /// with [`ReadFailure::Behind`] or answers with a lower `context_slot`; the SDK repeats the
    /// read in both cases.
    pub min_context_slot: Option<u64>,
}

/// A filter of [`Transport::get_program_accounts`]. All filters must match.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccountFilter {
    /// The account has this many bytes of data.
    DataSize(usize),
    /// Its data holds `bytes` at `offset`.
    Bytes {
        /// Where the bytes start.
        offset: usize,
        /// The bytes.
        bytes: Vec<u8>,
    },
}

/// A blockhash and the last block height at which a transaction that uses it can land.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LatestBlockhash {
    /// The blockhash.
    pub blockhash: Hash,
    /// The last block height it is valid at.
    pub last_valid_block_height: u64,
}

/// The finalized block.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FinalizedBlock {
    /// Its height.
    pub block_height: u64,
    /// Its slot.
    pub slot: u64,
}

/// What a node knows about a signature.
#[derive(Debug, Clone, PartialEq)]
pub struct SignatureStatus {
    /// The slot the transaction ran in.
    pub slot: u64,
    /// How final it is. At `Confirmed` or `Finalized` the transaction has landed.
    pub commitment: Commitment,
    /// The error it ran into, or `None` for success.
    pub error: Option<TransactionFailure>,
}

/// The answer of [`Transport::get_signature_statuses`].
#[derive(Debug, Clone, PartialEq)]
pub struct SignatureStatuses {
    /// The slot the answer reflects.
    pub context_slot: u64,
    /// One entry per signature, in the order asked; `None` when the node knows nothing of it.
    pub statuses: Vec<Option<SignatureStatus>>,
}

/// Options of [`Transport::send_transaction`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SendOptions {
    /// Whether the node simulates the transaction first. True for the first send only.
    pub simulate: bool,
    /// The simulation must reflect this slot or a later one.
    pub min_context_slot: Option<u64>,
}

/// Why a read failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadFailure {
    /// The node's rate limit.
    RateLimited,
    /// The node has not reached the slot asked for, or is unhealthy.
    Behind,
    /// The request failed, or the node answered with a server error.
    Unavailable,
    /// The node refused the request itself. A repeat changes nothing, so the call ends.
    Refused,
}

/// A failed read.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct ReadError {
    /// Why it failed.
    pub failure: ReadFailure,
    /// What the transport reported.
    pub message: String,
    /// The pause the node asked for before a repeat (`Retry-After`).
    pub retry_after: Option<Duration>,
}

impl ReadError {
    /// A failure without a pause asked for.
    pub fn new(failure: ReadFailure, message: impl Into<String>) -> Self {
        Self {
            failure,
            message: message.into(),
            retry_after: None,
        }
    }
}

/// Why a send failed.
#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum SendError {
    /// The node's simulation failed, so the node did not forward the transaction.
    #[error("the simulation failed: {0}")]
    SimulationFailed(TransactionFailure),
    /// The node refused the transaction for another reason and did not forward it.
    #[error("the node refused the transaction: {0}")]
    Rejected(String),
    /// The request failed, so whether the node took the transaction is not known.
    #[error("the send got no answer: {0}")]
    Unknown(String),
}

/// The network, as the SDK sees it.
pub trait Transport: Send + Sync {
    /// Accounts at one commitment, in the order asked; `None` for one that does not exist. All of
    /// them reflect the slot of the answer. The SDK asks for at least one and at most 100, and
    /// reads the Clock sysvar through this method as well.
    fn get_accounts(
        &self,
        addresses: &[Address],
        options: ReadOptions,
    ) -> Result<Read<Vec<Option<AccountSnapshot>>>, ReadError>;

    /// The accounts of `program` that match every filter.
    fn get_program_accounts(
        &self,
        program: &Address,
        filters: &[AccountFilter],
        options: ReadOptions,
    ) -> Result<Read<Vec<AccountSnapshot>>, ReadError>;

    /// A recent blockhash at `commitment`.
    fn get_latest_blockhash(&self, commitment: Commitment) -> Result<LatestBlockhash, ReadError>;

    /// The height and slot of the finalized block.
    fn get_finalized_block(&self) -> Result<FinalizedBlock, ReadError>;

    /// Sends a signed transaction once. It must not send again by itself: the SDK resends, and
    /// decides when it may sign again.
    fn send_transaction(
        &self,
        transaction: &Transaction,
        options: SendOptions,
    ) -> Result<(), SendError>;

    /// What the node knows about these signatures, its transaction history included.
    fn get_signature_statuses(
        &self,
        signatures: &[Signature],
    ) -> Result<SignatureStatuses, ReadError>;

    /// Recent prioritization fees in micro-lamports per compute unit, one per recent slot, of
    /// transactions that write to all of `accounts`. May be empty.
    fn get_recent_prioritization_fees(&self, accounts: &[Address]) -> Result<Vec<u64>, ReadError>;
}

/// All waiting, and the threads that requests run on.
///
/// A test that must not wait in real time replaces [`sleep`](Scheduler::sleep) and
/// [`wait`](Scheduler::wait); it replaces [`spawn`](Scheduler::spawn) only when it must control
/// the order in which requests run.
///
/// The LiteSVM scheduler (feature `litesvm`) moves the slot by one on each `sleep` and leaves the
/// unix time alone. A `reveal` before its time therefore does not end by itself: set the Clock
/// sysvar first, or call with `wait_for_opening: false`.
pub trait Scheduler: Send + Sync {
    /// Pauses for `duration`, or until `abort` is aborted.
    fn sleep(&self, duration: Duration, abort: &AbortSignal) -> Result<(), Aborted>;

    /// Waits until `request` has answered, `limit` has passed or `abort` is aborted.
    fn wait(&self, request: &Request, limit: Duration, abort: &AbortSignal) -> Waited {
        request.wait(limit, abort)
    }

    /// Runs one request on its own thread.
    fn spawn(&self, task: Box<dyn FnOnce() + Send>) {
        // When the system has no thread to give, the task is dropped, which counts as a request
        // that ended without an answer.
        let _ = std::thread::Builder::new()
            .name("sudoku-bounty".into())
            .spawn(task);
    }
}

/// The scheduler on real time.
#[derive(Debug, Clone, Copy, Default)]
pub struct RealScheduler;

impl Scheduler for RealScheduler {
    fn sleep(&self, duration: Duration, abort: &AbortSignal) -> Result<(), Aborted> {
        pause(duration, abort)
    }
}
