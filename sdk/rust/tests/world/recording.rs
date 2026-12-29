//! A transport that passes everything to another one and keeps what was sent.

use std::sync::{Arc, Mutex};

use litesvm::LiteSVM;
use solana_address::Address;
use solana_signature::Signature;
use solana_transaction::Transaction;
use sudoku_bounty_sdk::{
    AccountFilter, AccountSnapshot, Commitment, FinalizedBlock, LatestBlockhash, Read, ReadError,
    ReadFailure, ReadOptions, SendError, SendOptions, SignatureStatuses, Transport,
};

use super::chain::*;

/// What a test learns about a transaction it did not write.
#[derive(Debug, Clone)]
pub struct TxInfo {
    pub signatures: usize,
    pub limit: Option<u32>,
    /// Micro-lamports per compute unit.
    pub price: Option<u64>,
    /// Program id and data of each instruction other than the compute budget's.
    pub instructions: Vec<(Address, Vec<u8>, Vec<Address>)>,
    pub size: usize,
    pub fee_payer: Address,
}

impl TxInfo {
    pub fn of(tx: &Transaction) -> Self {
        let keys = &tx.message.account_keys;
        let budget = compute_budget_program();
        let (mut limit, mut price) = (None, None);
        let mut instructions = Vec::new();
        for ix in &tx.message.instructions {
            let program = keys[usize::from(ix.program_id_index)];
            if program == budget {
                match ix.data.first() {
                    Some(2) if ix.data.len() == 5 => {
                        limit = Some(u32::from_le_bytes(ix.data[1..5].try_into().unwrap()));
                    }
                    Some(3) if ix.data.len() == 9 => {
                        price = Some(u64::from_le_bytes(ix.data[1..9].try_into().unwrap()));
                    }
                    _ => {}
                }
            } else {
                let accounts = ix
                    .accounts
                    .iter()
                    .map(|i| keys[usize::from(*i)])
                    .collect::<Vec<_>>();
                instructions.push((program, ix.data.clone(), accounts));
            }
        }
        Self {
            signatures: usize::from(tx.message.header.num_required_signatures),
            limit,
            price,
            instructions,
            size: wire_size(tx),
            fee_payer: keys[0],
        }
    }

    /// The fee the runtime charges: the base fee of each signature, and the priority fee, which is
    /// the price times the limit, in micro-lamports, rounded up.
    pub fn expected_fee(&self) -> u64 {
        let base = FEE_PER_SIGNATURE * self.signatures as u64;
        let priority = match (self.price, self.limit) {
            (Some(p), Some(l)) => (u128::from(p) * u128::from(l)).div_ceil(1_000_000) as u64,
            _ => 0,
        };
        base + priority
    }
}

fn short_vec_len(n: usize) -> usize {
    match n {
        0..=0x7f => 1,
        0x80..=0x3fff => 2,
        _ => 3,
    }
}

/// The size of the transaction on the wire (legacy format), counted from its parts.
pub fn wire_size(tx: &Transaction) -> usize {
    let m = &tx.message;
    let mut size = short_vec_len(tx.signatures.len()) + 64 * tx.signatures.len();
    size += 3 + short_vec_len(m.account_keys.len()) + 32 * m.account_keys.len() + 32;
    size += short_vec_len(m.instructions.len());
    for ix in &m.instructions {
        size += 1
            + short_vec_len(ix.accounts.len())
            + ix.accounts.len()
            + short_vec_len(ix.data.len())
            + ix.data.len();
    }
    size
}

#[derive(Debug, Clone)]
pub struct SentTx {
    pub tx: Transaction,
    pub info: TxInfo,
    pub options: SendOptions,
    /// Compute units the runtime reports for it, from a simulation just before the send; `None`
    /// when the simulation could not run.
    pub consumed: Option<u64>,
    /// The chain's unix time when it was sent.
    pub unix: i64,
}

type Hook = Box<dyn FnMut(&Transaction, usize) + Send>;

/// The most accounts that a node answers for in one request.
pub const MAX_ACCOUNTS_PER_REQUEST: usize = 100;

/// Passes every call to `inner` and records the transactions sent. A hook can change the chain
/// just before a send, to make a transaction fail that looked fine when it was built.
pub struct Recording {
    inner: Arc<dyn Transport>,
    svm: Arc<Mutex<LiteSVM>>,
    sent: Mutex<Vec<SentTx>>,
    before_send: Mutex<Option<(usize, Hook)>>,
    reads: Mutex<usize>,
    requests: Mutex<Vec<(Vec<Address>, ReadOptions)>>,
}

impl Recording {
    pub fn new(inner: Arc<dyn Transport>, svm: Arc<Mutex<LiteSVM>>) -> Self {
        Self {
            inner,
            svm,
            sent: Mutex::new(Vec::new()),
            before_send: Mutex::new(None),
            reads: Mutex::new(0),
            requests: Mutex::new(Vec::new()),
        }
    }

    pub fn sent(&self) -> Vec<SentTx> {
        lock(&self.sent).clone()
    }

    /// How many transactions were sent so far, resends included.
    pub fn count(&self) -> usize {
        lock(&self.sent).len()
    }

    pub fn last(&self) -> SentTx {
        lock(&self.sent)
            .last()
            .cloned()
            .expect("a transaction was sent")
    }

    /// The account requests that reached the node, in order, with their options.
    pub fn account_requests(&self) -> Vec<(Vec<Address>, ReadOptions)> {
        lock(&self.requests).clone()
    }

    pub fn reads(&self) -> usize {
        *lock(&self.reads)
    }

    /// The hook gets the index of the send counted from the call to this function: the first
    /// transaction sent afterwards is 0.
    pub fn set_before_send(&self, hook: impl FnMut(&Transaction, usize) + Send + 'static) {
        *lock(&self.before_send) = Some((self.count(), Box::new(hook)));
    }

    pub fn clear_before_send(&self) {
        *lock(&self.before_send) = None;
    }
}

impl Transport for Recording {
    fn get_accounts(
        &self,
        addresses: &[Address],
        options: ReadOptions,
    ) -> Result<Read<Vec<Option<AccountSnapshot>>>, ReadError> {
        *lock(&self.reads) += 1;
        lock(&self.requests).push((addresses.to_vec(), options));
        // A node refuses a request for more accounts than this, and a repeat changes nothing
        // (devnet: `-32602 Too many inputs provided; max 100`).
        if addresses.len() > MAX_ACCOUNTS_PER_REQUEST {
            return Err(ReadError::new(
                ReadFailure::Refused,
                format!(
                    "-32602 Too many inputs provided; max {MAX_ACCOUNTS_PER_REQUEST}, got {}",
                    addresses.len()
                ),
            ));
        }
        self.inner.get_accounts(addresses, options)
    }

    fn get_program_accounts(
        &self,
        program: &Address,
        filters: &[AccountFilter],
        options: ReadOptions,
    ) -> Result<Read<Vec<AccountSnapshot>>, ReadError> {
        *lock(&self.reads) += 1;
        self.inner.get_program_accounts(program, filters, options)
    }

    fn get_latest_blockhash(&self, commitment: Commitment) -> Result<LatestBlockhash, ReadError> {
        // A chain moves on between two actions; LiteSVM does not, and two equal transactions
        // would be taken for one that was already processed.
        lock(&self.svm).expire_blockhash();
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
        let index = self.count();
        if let Some((base, hook)) = lock(&self.before_send).as_mut() {
            hook(transaction, index - *base);
        }
        let consumed = {
            let svm = lock(&self.svm);
            match svm.simulate_transaction(transaction.clone()) {
                Ok(info) => Some(info.meta.compute_units_consumed),
                Err(f) => Some(f.meta.compute_units_consumed),
            }
        };
        let unix = lock(&self.svm)
            .get_sysvar::<solana_clock::Clock>()
            .unix_timestamp;
        lock(&self.sent).push(SentTx {
            tx: transaction.clone(),
            info: TxInfo::of(transaction),
            options,
            consumed,
            unix,
        });
        self.inner.send_transaction(transaction, options)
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
