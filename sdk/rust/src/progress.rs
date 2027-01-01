//! Progress reports, in the order they happen, on the thread of the call.

use std::sync::Arc;
use std::time::Duration;

use solana_address::Address;
use solana_hash::Hash;
use solana_signature::Signature;

use crate::error::{FailureStage, TransactionFailure};
use crate::transport::Commitment;

/// Receives progress reports, in order, on the thread of the call.
pub type ProgressCallback = Arc<dyn Fn(&Progress) + Send + Sync>;

/// What a transaction is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransactionLabel {
    /// Creates a bounty.
    CreateBounty,
    /// Commits a solution.
    Commit,
    /// Reveals a solution.
    Reveal,
    /// Reveals a solution and claims its prize.
    RevealAndClaim,
    /// Claims a prize.
    Claim,
    /// Refunds or closes a bounty.
    CloseBounty,
    /// Closes a submission that will not be paid.
    CloseSubmission,
    /// Submits a proof: the winner record and the prize, in one transaction.
    SubmitProof,
    /// Closes a winner record whose bounty is gone.
    CloseWinnerRecord,
    /// Brings a proof upload to the size of the proof, creating it when there is none.
    OpenProofUpload,
    /// Writes one part of a proof to its upload.
    WriteProofUpload,
    /// Closes a proof upload that won nothing.
    CloseProofUpload,
}

/// An action of the client.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    /// `create_bounty`.
    CreateBounty,
    /// `commit`.
    Commit,
    /// `reveal`.
    Reveal,
    /// `claim`.
    Claim,
    /// `close_bounty`.
    CloseBounty,
    /// `recover_rent`.
    RecoverRent,
    /// `solve` in proof mode. In commit-reveal it reports as [`Action::Commit`].
    Solve,
}

/// How an action ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// Its transaction landed.
    Landed,
    /// It ended with an error.
    Failed,
    /// A signed transaction may still land.
    Unknown,
    /// Nothing was sent, because nothing was needed; or `solve` found a win that it did not land
    /// itself. The versions it signed were reported by [`Progress::Signed`].
    NotSent,
}

/// One report. The reports of one transaction share its `transaction` number, also when it is
/// signed again.
#[derive(Debug, Clone, PartialEq)]
#[non_exhaustive]
pub enum Progress {
    /// A signature was made.
    Signed {
        /// The transaction's number within the client.
        transaction: u64,
        /// What it is for.
        label: TransactionLabel,
        /// 1 for its first signature, 2 for the next.
        signing: u32,
        /// The signature.
        signature: Signature,
        /// Its blockhash.
        blockhash: Hash,
        /// The last block height at which it can land.
        last_valid_block_height: u64,
        /// Its compute limit.
        compute_unit_limit: u32,
        /// Its price in micro-lamports per compute unit.
        price_micro_lamports: u64,
        /// Its whole fee in lamports, base and priority.
        fee_lamports: u64,
        /// Who pays the fee.
        fee_payer: Address,
        /// Whether the cap on the priority fee lowered the price.
        capped: bool,
    },
    /// The transaction counts as sent: its first send has answered, or five seconds have passed.
    /// Reported once for each signature, unless the simulation failed.
    Sent {
        /// The transaction's number.
        transaction: u64,
        /// The signature.
        signature: Signature,
        /// Whether the node has said that it took the transaction.
        accepted: bool,
    },
    /// The node took an unchanged resend.
    Resent {
        /// The transaction's number.
        transaction: u64,
        /// The signature.
        signature: Signature,
        /// 1 for the first resend taken, 2 for the next.
        resend: u32,
    },
    /// A status reached this level for the first time.
    Reached {
        /// The transaction's number.
        transaction: u64,
        /// The signature.
        signature: Signature,
        /// The level.
        commitment: Commitment,
        /// The slot the transaction ran in.
        slot: u64,
    },
    /// The transaction can no longer land. The call signs again or ends.
    Expired {
        /// The transaction's number.
        transaction: u64,
        /// The signature.
        signature: Signature,
        /// The last block height at which it could land.
        last_valid_block_height: u64,
    },
    /// Signing, the simulation or the transaction failed.
    Failed {
        /// The transaction's number.
        transaction: u64,
        /// The signature; `None` when a signer refused.
        signature: Option<Signature>,
        /// Where it failed; `None` when a signer refused.
        stage: Option<FailureStage>,
        /// The error, when there is one.
        failure: Option<TransactionFailure>,
        /// The failure in words.
        message: String,
    },
    /// Proving started: nothing is signed yet.
    ProvingStarted {
        /// The proof scheme.
        scheme: u16,
        /// The board's box side.
        box_side: u8,
    },
    /// Proving ended with a proof.
    Proved {
        /// The proof scheme.
        scheme: u16,
        /// The board's box side.
        box_side: u8,
        /// How long it took.
        duration: Duration,
        /// The proof's size in bytes.
        proof_len: usize,
    },
    /// How much of the proof its upload holds, by a read of the upload: before each round of
    /// writing, and when all of it is there.
    Uploaded {
        /// Parts that are written.
        written: u32,
        /// Parts of the proof, one transaction each.
        parts: u32,
    },
    /// The last report of an action. Only a `Reached` at finalized commitment can follow, from the
    /// [`Finalization`](crate::Finalization) handle.
    Ended {
        /// The action.
        action: Action,
        /// How it ended.
        outcome: Outcome,
        /// Its signatures, as far as they matter for the outcome.
        signatures: Vec<Signature>,
    },
}
