//! A transport and a scheduler over LiteSVM, for tests (feature `litesvm`).

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use litesvm::LiteSVM;
use solana_address::{address, Address};
use solana_signature::Signature;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;

use crate::abort::{AbortSignal, Aborted};
use crate::error::TransactionFailure;
use crate::transport::*;

const CLOCK: Address = address!("SysvarC1ock11111111111111111111111111111111");
/// How many slots a blockhash stays valid.
const BLOCKHASH_SLOTS: u64 = 150;

fn lock(svm: &Mutex<LiteSVM>) -> MutexGuard<'_, LiteSVM> {
    // A test that panicked while it held the lock leaves a usable instance.
    svm.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The current slot: the first eight bytes of the Clock sysvar's data.
fn slot_of(svm: &LiteSVM) -> u64 {
    svm.get_account(&CLOCK)
        .and_then(|account| Some(u64::from_le_bytes(account.data.get(..8)?.try_into().ok()?)))
        .unwrap_or(0)
}

/// A [`Transport`] over a LiteSVM instance into which the program is loaded.
///
/// - Every commitment reads the current state, and every answer reflects the current slot. Move
///   the time with `LiteSVM::set_sysvar`.
/// - A sent transaction runs at once and is finalized at once. One that ran and failed has landed
///   with its error; one that was refused before it ran is a failed simulation.
/// - The block height equals the slot, and a blockhash is valid for 150 slots.
#[derive(Clone)]
pub struct LiteSvmTransport {
    svm: Arc<Mutex<LiteSVM>>,
    statuses: Arc<Mutex<HashMap<Signature, SignatureStatus>>>,
    fees: Vec<u64>,
}

impl LiteSvmTransport {
    /// A transport over `svm`.
    pub fn new(svm: Arc<Mutex<LiteSVM>>) -> Self {
        Self {
            svm,
            statuses: Arc::default(),
            fees: Vec::new(),
        }
    }

    /// The same transport with these answers to `get_recent_prioritization_fees`.
    pub fn with_recent_fees(self, fees: Vec<u64>) -> Self {
        Self { fees, ..self }
    }
}

/// A [`Scheduler`] that does not wait: `sleep` moves LiteSVM's slot forward by one instead. The
/// unix time stays as it is.
#[derive(Clone)]
pub struct LiteSvmScheduler {
    svm: Arc<Mutex<LiteSVM>>,
}

impl LiteSvmScheduler {
    /// A scheduler over `svm`.
    pub fn new(svm: Arc<Mutex<LiteSVM>>) -> Self {
        Self { svm }
    }
}

impl Scheduler for LiteSvmScheduler {
    fn sleep(&self, _duration: Duration, abort: &AbortSignal) -> Result<(), Aborted> {
        if abort.is_aborted() {
            return Err(Aborted);
        }
        let mut svm = lock(&self.svm);
        let slot = slot_of(&svm);
        svm.warp_to_slot(slot.saturating_add(1));
        Ok(())
    }
}

fn snapshot(svm: &LiteSVM, address: &Address) -> Option<AccountSnapshot> {
    svm.get_account(address).map(|account| AccountSnapshot {
        address: *address,
        owner: account.owner,
        lamports: account.lamports,
        data: account.data,
    })
}

impl Transport for LiteSvmTransport {
    fn get_accounts(
        &self,
        addresses: &[Address],
        _options: ReadOptions,
    ) -> Result<Read<Vec<Option<AccountSnapshot>>>, ReadError> {
        let svm = lock(&self.svm);
        let value = addresses
            .iter()
            .map(|address| snapshot(&svm, address))
            .collect();
        Ok(Read {
            value,
            context_slot: slot_of(&svm),
        })
    }

    fn get_program_accounts(
        &self,
        program: &Address,
        filters: &[AccountFilter],
        _options: ReadOptions,
    ) -> Result<Read<Vec<AccountSnapshot>>, ReadError> {
        let svm = lock(&self.svm);
        let value = svm
            .get_program_accounts(program)
            .into_iter()
            .filter(|(_, account)| {
                filters.iter().all(|filter| match filter {
                    AccountFilter::DataSize(size) => account.data.len() == *size,
                    AccountFilter::Bytes { offset, bytes } => account
                        .data
                        .get(*offset..offset.saturating_add(bytes.len()))
                        .is_some_and(|found| found == bytes.as_slice()),
                })
            })
            .map(|(address, account)| AccountSnapshot {
                address,
                owner: account.owner,
                lamports: account.lamports,
                data: account.data,
            })
            .collect();
        Ok(Read {
            value,
            context_slot: slot_of(&svm),
        })
    }

    fn get_latest_blockhash(&self, _commitment: Commitment) -> Result<LatestBlockhash, ReadError> {
        let svm = lock(&self.svm);
        Ok(LatestBlockhash {
            blockhash: svm.latest_blockhash(),
            last_valid_block_height: slot_of(&svm).saturating_add(BLOCKHASH_SLOTS),
        })
    }

    fn get_finalized_block(&self) -> Result<FinalizedBlock, ReadError> {
        let slot = slot_of(&lock(&self.svm));
        Ok(FinalizedBlock {
            block_height: slot,
            slot,
        })
    }

    fn send_transaction(
        &self,
        transaction: &Transaction,
        _options: SendOptions,
    ) -> Result<(), SendError> {
        let signature = transaction.signatures.first().copied().unwrap_or_default();
        let mut statuses = self
            .statuses
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // The same transaction again changes nothing.
        if statuses.contains_key(&signature) {
            return Ok(());
        }
        let mut svm = lock(&self.svm);
        let slot = slot_of(&svm);
        let error = match svm.send_transaction(transaction.clone()) {
            Ok(_) => None,
            Err(failed) => match failed.err {
                // It ran: its fee is paid, and it has landed with its error.
                error @ TransactionError::InstructionError(..) => Some(error),
                error => return Err(SendError::SimulationFailed(TransactionFailure::new(error))),
            },
        };
        statuses.insert(
            signature,
            SignatureStatus {
                slot,
                commitment: Commitment::Finalized,
                error: error.map(TransactionFailure::new),
            },
        );
        Ok(())
    }

    fn get_signature_statuses(
        &self,
        signatures: &[Signature],
    ) -> Result<SignatureStatuses, ReadError> {
        let statuses = self
            .statuses
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Ok(SignatureStatuses {
            context_slot: slot_of(&lock(&self.svm)),
            statuses: signatures
                .iter()
                .map(|s| statuses.get(s).cloned())
                .collect(),
        })
    }

    fn get_recent_prioritization_fees(&self, _accounts: &[Address]) -> Result<Vec<u64>, ReadError> {
        Ok(self.fees.clone())
    }
}
