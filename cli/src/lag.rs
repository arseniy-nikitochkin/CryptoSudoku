//! A transport that keeps reads and sends at or after the slot in which the earlier steps of a
//! run landed. The nodes behind one endpoint lag each other, and the SDK's actions take no such
//! slot (spec 7.4, `e2e`).
//!
//! Only reads at processed or confirmed commitment are raised. A confirmed slot is not finalized
//! yet: a finalized read that asked for it would be answered "minimum context slot not reached"
//! until finalization catches up, and the SDK repeats such a read with growing pauses, which
//! would hold a step for no reason. The SDK's own rule for finalized reads (at or after the slot
//! of the finalized answers it has seen) stays as it is.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use solana_address::Address;
use solana_signature::Signature;
use solana_transaction::Transaction;
use sudoku_bounty_sdk::{
    AccountFilter, AccountSnapshot, Commitment, FinalizedBlock, LatestBlockhash, Read, ReadError,
    ReadFailure, ReadOptions, SendError, SendOptions, SignatureStatuses, Transport,
};

/// Wraps a transport.
pub struct Lagging {
    inner: Arc<dyn Transport>,
    floor: AtomicU64,
}

impl Lagging {
    /// Wraps `inner`, with no slot asked for yet.
    pub fn new(inner: Arc<dyn Transport>) -> Self {
        Self {
            inner,
            floor: AtomicU64::new(0),
        }
    }

    /// A step has landed in `slot`: later reads reflect it.
    pub fn landed(&self, slot: u64) {
        self.floor.fetch_max(slot, Ordering::SeqCst);
    }

    /// The slot reads must reflect: the higher of the caller's and the floor.
    fn raised(&self, options: ReadOptions) -> ReadOptions {
        if options.commitment == Commitment::Finalized {
            return options;
        }
        let floor = self.floor.load(Ordering::SeqCst);
        let wanted = match options.min_context_slot {
            Some(slot) => slot.max(floor),
            None => floor,
        };
        ReadOptions {
            min_context_slot: (wanted > 0).then_some(wanted),
            ..options
        }
    }
}

/// A node that ignores the slot asked for is held to it all the same.
fn check<T>(asked: ReadOptions, read: Read<T>) -> Result<Read<T>, ReadError> {
    match asked.min_context_slot {
        Some(slot) if read.context_slot < slot => Err(ReadError::new(
            ReadFailure::Behind,
            "the node answered at a slot before the one the read asked for",
        )),
        _ => Ok(read),
    }
}

impl Transport for Lagging {
    fn get_accounts(
        &self,
        addresses: &[Address],
        options: ReadOptions,
    ) -> Result<Read<Vec<Option<AccountSnapshot>>>, ReadError> {
        let asked = self.raised(options);
        check(asked, self.inner.get_accounts(addresses, asked)?)
    }

    fn get_program_accounts(
        &self,
        program: &Address,
        filters: &[AccountFilter],
        options: ReadOptions,
    ) -> Result<Read<Vec<AccountSnapshot>>, ReadError> {
        let asked = self.raised(options);
        check(
            asked,
            self.inner.get_program_accounts(program, filters, asked)?,
        )
    }

    fn get_latest_blockhash(&self, commitment: Commitment) -> Result<LatestBlockhash, ReadError> {
        self.inner.get_latest_blockhash(commitment)
    }

    fn get_finalized_block(&self) -> Result<FinalizedBlock, ReadError> {
        self.inner.get_finalized_block()
    }

    fn send_transaction(
        &self,
        transaction: &Transaction,
        options: SendOptions,
    ) -> Result<(), SendError> {
        let floor = self.floor.load(Ordering::SeqCst);
        let wanted = match options.min_context_slot {
            Some(slot) => slot.max(floor),
            None => floor,
        };
        self.inner.send_transaction(
            transaction,
            SendOptions {
                min_context_slot: (wanted > 0).then_some(wanted),
                ..options
            },
        )
    }

    fn get_signature_statuses(
        &self,
        signatures: &[Signature],
    ) -> Result<SignatureStatuses, ReadError> {
        self.inner.get_signature_statuses(signatures)
    }

    fn get_recent_prioritization_fees(&self, accounts: &[Address]) -> Result<Vec<u64>, ReadError> {
        self.inner.get_recent_prioritization_fees(accounts)
    }
}
