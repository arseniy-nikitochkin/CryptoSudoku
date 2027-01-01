//! What the tests of the STARK scheme's proof upload share (spec 7.5 "Proofs that are uploaded",
//! 15.10, 15.17): a bounty of scheme 5, a real prover and fake ones, an upload read back from the
//! chain, and a transport that logs what the SDK asks and sends, and fails what a test tells it
//! to.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use solana_address::Address;
use solana_signature::Signature;
use solana_transaction::Transaction;
use sudoku_bounty_sdk::*;

use crate::scene::*;
use crate::support::*;
use crate::world::*;

/// The STARK scheme (spec 15.17).
pub const STARK: u16 = 5;
pub const RESIZE: u8 = 12;
pub const WRITE: u8 = 13;
pub const CLOSE_UPLOAD: u8 = 14;
pub const SUBMIT_UPLOADED_SOL: u8 = 15;
pub const SUBMIT_UPLOADED_TOKEN: u8 = 16;
pub const SUBMIT_SOL: u8 = 9;
pub const CLOSE_WINNER: u8 = 11;
/// The header of an upload (spec 15.10).
pub const HEADER: usize = 68;
/// The most a transaction can hold (spec 5.8).
pub const TX_LIMIT: usize = 1_232;
/// The bytes of proof one write carries without a separate fee payer, and with one (spec 15.17).
pub const CHUNK: usize = 967;
pub const CHUNK_PAYER: usize = 871;

/// Seeds `["proof", bounty, solver]` (spec 15.10).
pub fn upload_pda(bounty: &Address, solver: &Address) -> (Address, u8) {
    Address::find_program_address(&[b"proof", bounty.as_ref(), solver.as_ref()], &program_id())
}

/// A proof-mode bounty of the STARK scheme.
pub fn create_stark(s: &Scene, winners: u8, id: u64) -> Address {
    s.create_proof_with(STARK, winners, id).bounty
}

/// A solver with the real prover of scheme 5, counted.
pub fn stark_solver(s: &Scene, name: &str) -> (Solver, Arc<Probe>) {
    let real = Plonky3Stark::new();
    let probe = Probe::new(STARK, &[2], move |input| real.prove(input));
    let solver = s.prover_solver(name, &[dynamic(&probe)]);
    (solver, probe)
}

/// A prover of scheme 5 that answers with `proof`, whatever it is given.
pub fn fake_prover(proof: Vec<u8>) -> Arc<Probe> {
    Probe::new(STARK, &[2], move |_| Ok(proof.clone()))
}

/// `len` bytes that differ from place to place, so that a part put in the wrong place is seen.
pub fn pattern(len: usize, seed: u8) -> Vec<u8> {
    (0..len)
        .map(|i| (i.wrapping_mul(31).wrapping_add(usize::from(seed)) % 251) as u8)
        .collect()
}

/// A real proof of the STARK scheme for `wallet` on the default 4x4 puzzle.
pub fn real_stark_proof(wallet: Address) -> Vec<u8> {
    let abort = AbortSignal::new();
    Plonky3Stark::new()
        .prove(ProveInput {
            box_side: 2,
            givens: &givens(2),
            solution: &solution(2),
            wallet,
            abort: &abort,
        })
        .expect("a proof")
}

/// The upload of `solver` on `bounty`: the proof bytes after the header, when it exists.
pub fn upload_bytes(s: &Scene, bounty: &Address, solver: &Address) -> Option<Vec<u8>> {
    let account = s.w.account(&upload_pda(bounty, solver).0)?;
    (!account.data.is_empty()).then(|| account.data[HEADER..].to_vec())
}

pub fn upload_exists(s: &Scene, bounty: &Address, solver: &Address) -> bool {
    s.w.exists(&upload_pda(bounty, solver).0)
}

/// Writes an upload the way the program keeps it (spec 15.10), as left by an earlier call.
pub fn put_upload(s: &Scene, bounty: &Address, solver: &Address, proof: &[u8]) -> Address {
    let (address, bump) = upload_pda(bounty, solver);
    let mut data = vec![0u8; HEADER];
    data[0] = 4;
    data[1] = 1;
    data[2] = bump;
    data[4..36].copy_from_slice(bounty.as_ref());
    data[36..68].copy_from_slice(solver.as_ref());
    data.extend_from_slice(proof);
    s.w.put(
        &address,
        solana_account::Account {
            lamports: s.w.rent(data.len()),
            data,
            owner: program_id(),
            executable: false,
            rent_epoch: 0,
        },
    );
    address
}

/// The instructions of the program in a transaction, as their data and accounts.
pub fn program_ixs(tx: &Transaction) -> Vec<(Vec<u8>, Vec<Address>)> {
    TxInfo::of(tx)
        .instructions
        .into_iter()
        .filter(|(program, _, _)| *program == program_id())
        .map(|(_, data, accounts)| (data, accounts))
        .collect()
}

/// The discriminators of the program's instructions in a transaction.
pub fn discriminators(tx: &Transaction) -> Vec<u8> {
    program_ixs(tx).iter().map(|(d, _)| d[0]).collect()
}

/// The offset of a write's chunk, read from its data: discriminator, `u32` offset, `u32` length.
pub fn write_offset(tx: &Transaction) -> Option<usize> {
    program_ixs(tx)
        .into_iter()
        .find(|(d, _)| d[0] == WRITE)
        .map(|(d, _)| u32::from_le_bytes(d[1..5].try_into().unwrap()) as usize)
}

/// The distinct transactions a network was given, in the order of their first send.
pub fn distinct_of(net: &Faulty) -> Vec<Transaction> {
    net.distinct()
}

/// The number of parts of a proof of `len` bytes, each of `chunk`.
pub fn parts_of(len: usize, chunk: usize) -> usize {
    len.div_ceil(chunk)
}

// ------------------------------------------------------------------------------------------
// A transport that logs, and fails on command
// ------------------------------------------------------------------------------------------

/// What `Tap` saw, in order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ev {
    Send(Signature),
    Statuses(usize),
    Accounts(Vec<Address>),
}

type ReadHook = Box<dyn Fn(usize, &[Address]) -> Option<ReadError> + Send + Sync>;
type StatusHook = Box<dyn Fn(usize) -> Option<ReadError> + Send + Sync>;
type SendHook = Box<dyn Fn(usize, &Transaction) -> Option<SendError> + Send + Sync>;
type Swallow = Box<dyn Fn(&Transaction) -> bool + Send + Sync>;
type Before = Box<dyn Fn(usize, &Transaction) + Send + Sync>;

/// Passes everything on to `inner`, logs it, and lets a test fail or change what passes.
type FakeStatus = (Swallow, Commitment, Option<TransactionFailure>, bool);

pub struct Tap {
    inner: Arc<dyn Transport>,
    events: Mutex<Vec<Ev>>,
    reads: AtomicUsize,
    statuses: AtomicUsize,
    sends: AtomicUsize,
    on_read: Mutex<Option<ReadHook>>,
    on_status: Mutex<Option<StatusHook>>,
    on_send: Mutex<Option<SendHook>>,
    before_send: Mutex<Option<Before>>,
    swallow: Mutex<Option<Swallow>>,
    fake: Mutex<Option<FakeStatus>>,
    faked: Mutex<std::collections::HashMap<Signature, SignatureStatus>>,
    all: Mutex<Vec<Transaction>>,
    faked_until: AtomicUsize,
    account_reads: Mutex<Vec<(Vec<Address>, Option<u64>)>>,
    lagging: Mutex<Option<(Address, u64)>>,
}

impl Tap {
    pub fn new(inner: Arc<dyn Transport>) -> Arc<Self> {
        Arc::new(Self {
            inner,
            events: Mutex::new(Vec::new()),
            reads: AtomicUsize::new(0),
            statuses: AtomicUsize::new(0),
            sends: AtomicUsize::new(0),
            on_read: Mutex::new(None),
            on_status: Mutex::new(None),
            on_send: Mutex::new(None),
            before_send: Mutex::new(None),
            swallow: Mutex::new(None),
            fake: Mutex::new(None),
            faked: Mutex::new(Default::default()),
            all: Mutex::new(Vec::new()),
            faked_until: AtomicUsize::new(usize::MAX),
            account_reads: Mutex::new(Vec::new()),
            lagging: Mutex::new(None),
        })
    }

    /// A node that lags: an account read that does not demand `slot` or a later one gets
    /// `address` as it was before (absent), and is answered as of the slot before `slot`.
    pub fn lag(&self, address: Address, slot: u64) {
        *lock(&self.lagging) = Some((address, slot));
    }

    /// The addresses and the `min_context_slot` of each account read, in order.
    pub fn account_reads(&self) -> Vec<(Vec<Address>, Option<u64>)> {
        lock(&self.account_reads).clone()
    }

    /// Fails the `n`th account read (from 0) for which the hook answers with an error.
    pub fn fail_reads(
        &self,
        hook: impl Fn(usize, &[Address]) -> Option<ReadError> + Send + Sync + 'static,
    ) {
        *lock(&self.on_read) = Some(Box::new(hook));
    }

    pub fn fail_statuses(&self, hook: impl Fn(usize) -> Option<ReadError> + Send + Sync + 'static) {
        *lock(&self.on_status) = Some(Box::new(hook));
    }

    /// Refuses the `n`th send (from 0, resends included) with this error, before it reaches the
    /// chain.
    pub fn fail_sends(
        &self,
        hook: impl Fn(usize, &Transaction) -> Option<SendError> + Send + Sync + 'static,
    ) {
        *lock(&self.on_send) = Some(Box::new(hook));
    }

    /// Runs `hook(n, tx)` before the `n`th send is handled.
    pub fn before_send(&self, hook: impl Fn(usize, &Transaction) + Send + Sync + 'static) {
        *lock(&self.before_send) = Some(Box::new(hook));
    }

    /// Takes the transactions for which the hook says `true` and never passes them on, resends
    /// included: the node said yes and the chain never saw them.
    pub fn swallow(&self, hook: impl Fn(&Transaction) -> bool + Send + Sync + 'static) {
        *lock(&self.swallow) = Some(Box::new(hook));
    }

    /// The first transaction for which the hook says `true` is not passed on: its status is
    /// reported as landed in the chain's slot with this failure, as a node would for one that ran.
    pub fn land_with_error(
        &self,
        hook: impl Fn(&Transaction) -> bool + Send + Sync + 'static,
        failure: TransactionFailure,
    ) {
        *lock(&self.fake) = Some((Box::new(hook), Commitment::Finalized, Some(failure), true));
    }

    /// The first transaction for which the hook says `true` is not passed on, and its status is
    /// `processed` and never more: a node that saw it and never confirmed it.
    /// It is shown so for the first `looks` looks at statuses, and is unknown after.
    pub fn show_processed(
        &self,
        looks: usize,
        hook: impl Fn(&Transaction) -> bool + Send + Sync + 'static,
    ) {
        self.faked_until.store(looks, Ordering::SeqCst);
        *lock(&self.fake) = Some((Box::new(hook), Commitment::Processed, None, false));
    }

    /// Every transaction sent, resends included.
    pub fn transactions(&self) -> Vec<Transaction> {
        lock(&self.all).clone()
    }

    pub fn events(&self) -> Vec<Ev> {
        lock(&self.events).clone()
    }

    pub fn status_looks(&self) -> usize {
        self.statuses.load(Ordering::SeqCst)
    }

    /// The largest number of sends between two status looks, and before the first one.
    pub fn most_sends_between_looks(&self) -> usize {
        let (mut most, mut now) = (0, 0);
        for event in self.events() {
            match event {
                Ev::Send(_) => now += 1,
                Ev::Statuses(_) => {
                    most = most.max(now);
                    now = 0;
                }
                Ev::Accounts(_) => {}
            }
        }
        most.max(now)
    }

    /// How many times each signature was sent.
    pub fn sends_by_signature(&self) -> BTreeMap<String, usize> {
        let mut out = BTreeMap::new();
        for event in self.events() {
            if let Ev::Send(signature) = event {
                *out.entry(signature.to_string()).or_insert(0) += 1;
            }
        }
        out
    }
}

impl Transport for Tap {
    fn get_accounts(
        &self,
        addresses: &[Address],
        options: ReadOptions,
    ) -> Result<Read<Vec<Option<AccountSnapshot>>>, ReadError> {
        let n = self.reads.fetch_add(1, Ordering::SeqCst);
        if let Some(hook) = lock(&self.on_read).as_ref() {
            if let Some(error) = hook(n, addresses) {
                return Err(error);
            }
        }
        lock(&self.events).push(Ev::Accounts(addresses.to_vec()));
        lock(&self.account_reads).push((addresses.to_vec(), options.min_context_slot));
        let mut read = self.inner.get_accounts(addresses, options)?;
        if let Some((address, slot)) = *lock(&self.lagging) {
            if options.min_context_slot.is_none_or(|min| min < slot) {
                for (i, wanted) in addresses.iter().enumerate() {
                    if *wanted == address {
                        read.value[i] = None;
                    }
                }
                read.context_slot = read.context_slot.min(slot.saturating_sub(1));
            }
        }
        Ok(read)
    }

    fn get_program_accounts(
        &self,
        program: &Address,
        filters: &[AccountFilter],
        options: ReadOptions,
    ) -> Result<Read<Vec<AccountSnapshot>>, ReadError> {
        self.inner.get_program_accounts(program, filters, options)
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
        let n = self.sends.fetch_add(1, Ordering::SeqCst);
        lock(&self.events).push(Ev::Send(transaction.signatures[0]));
        if let Some(hook) = lock(&self.before_send).as_ref() {
            hook(n, transaction);
        }
        if let Some(hook) = lock(&self.on_send).as_ref() {
            if let Some(error) = hook(n, transaction) {
                return Err(error);
            }
        }
        lock(&self.all).push(transaction.clone());
        let fake = {
            let mut fake = lock(&self.fake);
            match fake.as_ref() {
                Some((hook, commitment, failure, _)) if hook(transaction) => {
                    let taken = (*commitment, failure.clone());
                    *fake = None;
                    Some(taken)
                }
                _ => None,
            }
        };
        if let Some((commitment, failure)) = fake {
            let slot = self
                .inner
                .get_finalized_block()
                .map(|b| b.slot)
                .unwrap_or(0);
            lock(&self.faked).insert(
                transaction.signatures[0],
                SignatureStatus {
                    slot,
                    commitment,
                    error: failure,
                },
            );
            return Ok(());
        }
        if lock(&self.swallow)
            .as_ref()
            .is_some_and(|hook| hook(transaction))
        {
            return Ok(());
        }
        self.inner.send_transaction(transaction, options)
    }

    fn get_signature_statuses(
        &self,
        signatures: &[Signature],
    ) -> Result<SignatureStatuses, ReadError> {
        // The sends of the round before are on threads of their own: let them log first, so
        // that a look is counted after the sends that came before it.
        std::thread::sleep(Duration::from_millis(3));
        let n = self.statuses.fetch_add(1, Ordering::SeqCst);
        if let Some(hook) = lock(&self.on_status).as_ref() {
            if let Some(error) = hook(n) {
                return Err(error);
            }
        }
        lock(&self.events).push(Ev::Statuses(signatures.len()));
        let mut answer = self.inner.get_signature_statuses(signatures)?;
        let faked = lock(&self.faked);
        let shown = n < self.faked_until.load(Ordering::SeqCst);
        for (i, signature) in signatures.iter().enumerate() {
            if !shown {
                break;
            }
            if let (Some(status), Some(slot)) = (faked.get(signature), answer.statuses.get_mut(i)) {
                *slot = Some(status.clone());
            }
        }
        Ok(answer)
    }

    fn get_recent_prioritization_fees(&self, accounts: &[Address]) -> Result<Vec<u64>, ReadError> {
        self.inner.get_recent_prioritization_fees(accounts)
    }
}

/// A network for one solver: the chain, then the plan of what is dropped, then the tap.
pub struct Net {
    pub client: SudokuBountyClient,
    pub faulty: Arc<Faulty>,
    pub tap: Arc<Tap>,
}

impl World {
    /// A client for `wallet` with these provers, over `Tap` over `Faulty` over the chain.
    pub fn tapped_client(
        &self,
        wallet: &Party,
        fee_payer: Option<&Party>,
        script: Vec<Plan>,
        provers: &[Arc<dyn SolutionProver>],
    ) -> Net {
        let inner: Arc<dyn Transport> = self.recording().clone();
        let faulty = Faulty::new(inner, script);
        let tap = Tap::new(faulty.clone());
        let mut builder = self
            .builder()
            .transport(tap.clone())
            .wallet(wallet.signer());
        if let Some(payer) = fee_payer {
            builder = builder.fee_payer(payer.signer());
        }
        for prover in provers {
            builder = builder.prover(prover.clone());
        }
        Net {
            client: builder.build().expect("a client"),
            faulty,
            tap,
        }
    }
}

/// A solver whose proof the chain refuses (too short to pass the length check), in `parts` parts
/// of the chunk of a wallet that pays its own fees.
pub fn short_proof(parts: usize) -> Vec<u8> {
    assert!(parts >= 1);
    pattern((parts - 1) * CHUNK + 100, 3)
}

/// Runs `solve` of `solution(2)`.
pub fn solve_it(client: &SudokuBountyClient, bounty: &Address) -> Result<SolveResult> {
    client.solve(bounty, &solution(2))
}

pub fn proved(result: Result<SolveResult>) -> ProofResult {
    match result {
        Ok(SolveResult::Proved(p)) => p,
        other => panic!("expected a proved solve, got {other:?}"),
    }
}
