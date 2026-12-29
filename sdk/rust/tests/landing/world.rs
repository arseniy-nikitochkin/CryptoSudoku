//! A fake chain, node and scheduler on a simulated clock.
//!
//! The SDK runs each request with `Scheduler::spawn` and waits with `Scheduler::wait`. Here
//! `spawn` starts a thread and returns once every request thread has finished or is blocked
//! inside the world (a hung request, a late answer). `sleep`, and `wait` on a request that is
//! blocked, move the simulated clock to the next moment something is due, run what is due, release
//! the requests whose time has come and wait until they have finished or blocked again. So a run
//! is deterministic, and no test waits in real time. A call that does not end is stopped by
//! `Env::call`, which gives up after a few real seconds and prints the world's log.

#![allow(dead_code)]

use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread::ThreadId;
use std::time::{Duration, Instant};

use solana_address::Address;
use solana_hash::Hash;
use solana_signature::Signature;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;
use sudoku_bounty_sdk::{
    AbortSignal, Aborted, AccountFilter, AccountSnapshot, Commitment, FinalizedBlock,
    LatestBlockhash, Read, ReadError, ReadFailure, ReadOptions, Request, Scheduler, SendError,
    SendOptions, SignatureStatus, SignatureStatuses, TransactionFailure, Transport, Waited,
};

use crate::chain::*;

pub const SLOT_MS: u64 = 400;
pub const BLOCKS_VALID: u64 = 150;
/// Real time a request thread may take to finish or block before the world gives up.
const REAL_WAIT: Duration = Duration::from_secs(10);

thread_local! {
    static ON_REQUEST_THREAD: Cell<bool> = const { Cell::new(false) };
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Method {
    GetAccounts,
    GetProgramAccounts,
    GetLatestBlockhash,
    GetFinalizedBlock,
    SendTransaction,
    GetSignatureStatuses,
    GetRecentFees,
}

pub const READS: &[Method] = &[
    Method::GetAccounts,
    Method::GetProgramAccounts,
    Method::GetLatestBlockhash,
    Method::GetFinalizedBlock,
    Method::GetSignatureStatuses,
    Method::GetRecentFees,
];
pub const ALL: &[Method] = &[
    Method::GetAccounts,
    Method::GetProgramAccounts,
    Method::GetLatestBlockhash,
    Method::GetFinalizedBlock,
    Method::SendTransaction,
    Method::GetSignatureStatuses,
    Method::GetRecentFees,
];

// ------------------------------------------------------------------------------ faults

/// What a fault does to a request.
#[derive(Clone)]
pub enum Fail {
    /// The request fails at once.
    Error(ReadError),
    /// The request thread panics.
    Panic,
    /// The request never answers.
    Hang,
    /// The request answers correctly, this many milliseconds late.
    Delay(u64),
    /// The request fails, this many milliseconds late.
    LateError(u64, ReadError),
}

pub type When = Arc<dyn Fn(&World) -> bool + Send + Sync>;

struct Fault {
    methods: Vec<Method>,
    remaining: AtomicI64,
    kind: Fail,
    when: Option<When>,
    hits: AtomicI64,
}

/// A fault that has been added, to ask how often it struck.
#[derive(Clone)]
pub struct FaultHandle(Arc<Fault>);

impl FaultHandle {
    pub fn hits(&self) -> i64 {
        self.0.hits.load(Ordering::SeqCst)
    }
}

pub fn unavailable() -> ReadError {
    ReadError::new(ReadFailure::Unavailable, "connection reset")
}

pub fn rate_limited(retry_after: Option<Duration>) -> ReadError {
    ReadError {
        failure: ReadFailure::RateLimited,
        message: "429 Too Many Requests".into(),
        retry_after,
    }
}

pub fn behind() -> ReadError {
    ReadError::new(ReadFailure::Behind, "node is behind")
}

pub fn refused() -> ReadError {
    ReadError::new(ReadFailure::Refused, "invalid request")
}

// --------------------------------------------------------------------------------- fates

#[derive(Clone)]
pub enum Fate {
    /// The node takes the transaction and it never lands.
    Drop,
    /// The node's simulation fails.
    SimFailed {
        failure: TransactionFailure,
        answer_after_ms: u64,
    },
    Land(Land),
    /// A status shows the transaction as processed for this many blocks, then forgets it. It never
    /// reaches the chain's accounts.
    ProcessedThenGone {
        show_blocks: u64,
    },
}

type Hook = Arc<dyn Fn(&World, &SentTx) + Send + Sync>;

#[derive(Clone)]
pub struct Land {
    /// Milliseconds from the send to the block that includes it.
    pub after_ms: u64,
    pub err: Option<TransactionFailure>,
    /// Blocks from inclusion until the status is confirmed.
    pub confirm_after: Option<u64>,
    pub finalize_after: Option<u64>,
    /// The node forwards at once and answers this long after.
    pub answer_after_ms: u64,
    /// The node includes the transaction and answers "already processed".
    pub already_processed: bool,
    /// Apply the program's effects on the accounts when it lands without an error.
    pub effects: bool,
    /// Runs when the transaction is included, before the effects.
    pub hook: Option<Hook>,
}

impl Default for Land {
    fn default() -> Self {
        Self {
            after_ms: 800,
            err: None,
            confirm_after: None,
            finalize_after: None,
            answer_after_ms: 0,
            already_processed: false,
            effects: true,
            hook: None,
        }
    }
}

impl Land {
    pub fn after(mut self, ms: u64) -> Self {
        self.after_ms = ms;
        self
    }
    pub fn err(mut self, failure: TransactionFailure) -> Self {
        self.err = Some(failure);
        self
    }
    pub fn confirm_after(mut self, blocks: u64) -> Self {
        self.confirm_after = Some(blocks);
        self
    }
    pub fn finalize_after(mut self, blocks: u64) -> Self {
        self.finalize_after = Some(blocks);
        self
    }
    pub fn answer_after(mut self, ms: u64) -> Self {
        self.answer_after_ms = ms;
        self
    }
    pub fn already_processed(mut self) -> Self {
        self.already_processed = true;
        self
    }
    pub fn no_effects(mut self) -> Self {
        self.effects = false;
        self
    }
    pub fn hook(mut self, f: impl Fn(&World, &SentTx) + Send + Sync + 'static) -> Self {
        self.hook = Some(Arc::new(f));
        self
    }
}

impl Fate {
    pub fn land() -> Fate {
        Fate::Land(Land::default())
    }
    pub fn sim_failed(failure: TransactionFailure) -> Fate {
        Fate::SimFailed {
            failure,
            answer_after_ms: 0,
        }
    }
}

pub type Policy = Box<dyn FnMut(&SentTx, &World) -> Fate + Send>;

/// The fate by the order of distinct signatures, then `rest`.
pub fn by_signing(fates: Vec<Fate>, rest: Fate) -> Policy {
    Box::new(move |tx, _| {
        fates
            .get(tx.signing_index)
            .cloned()
            .unwrap_or_else(|| rest.clone())
    })
}

// ------------------------------------------------------------------------------- records

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SendOutcome {
    Accepted,
    Rejected,
    SimulationFailed,
    NoAnswer,
}

#[derive(Clone, Debug)]
pub struct SentTx {
    pub index: usize,
    pub seq: u64,
    pub tx: Transaction,
    pub parsed: Parsed,
    pub signature: Signature,
    /// 1 for the first send of this signature.
    pub send_index: usize,
    /// 0 for the first distinct signature of the world, 1 for the next.
    pub signing_index: usize,
    pub at_ms: u64,
    /// The chain's clock at processed, confirmed and finalized when it was sent.
    pub clock: [i64; 3],
    pub last_valid: u64,
    pub simulate: bool,
    pub min_context_slot: Option<u64>,
    pub outcome: SendOutcome,
    pub thread: ThreadId,
}

impl SentTx {
    pub fn wire(&self) -> Vec<u8> {
        bincode_like(&self.tx)
    }
}

fn bincode_like(tx: &Transaction) -> Vec<u8> {
    let mut bytes = Vec::new();
    for s in &tx.signatures {
        bytes.extend_from_slice(s.as_ref());
    }
    bytes.extend_from_slice(&tx.message_data());
    bytes
}

#[derive(Clone, Debug)]
pub struct ReadRec {
    pub seq: u64,
    pub method: Method,
    pub addresses: Vec<Address>,
    pub commitment: Commitment,
    pub min_context_slot: Option<u64>,
    pub context_slot: u64,
    pub at_ms: u64,
    pub thread: ThreadId,
}

#[derive(Clone, Debug)]
pub struct CallRec {
    pub seq: u64,
    pub method: Method,
    pub at_ms: u64,
    pub thread: ThreadId,
}

#[derive(Clone, Debug)]
pub struct StatusQuery {
    pub signatures: Vec<Signature>,
    pub context_slot: u64,
    pub at_ms: u64,
    pub seq: u64,
}

#[derive(Clone, Debug)]
pub struct Landing {
    pub signature: Signature,
    pub height: u64,
    pub at_ms: u64,
    pub err: Option<TransactionFailure>,
    pub confirm_at_height: u64,
    pub finalize_at_height: u64,
    /// The node forgets it at this height, and it is not in the chain.
    pub gone_at_height: Option<u64>,
}

struct Version {
    from_height: u64,
    snapshot: Option<AccountSnapshot>,
}

struct Event {
    at: u64,
    seq: u64,
    run: Box<dyn FnOnce(&World) + Send>,
}

struct Blocked {
    id: u64,
    due: Option<u64>,
    released: bool,
}

/// Knobs that shape what the node answers.
#[derive(Clone)]
pub struct Knobs {
    pub start_height: u64,
    pub slot_offset: u64,
    pub confirmed_lag: u64,
    pub finalized_lag: u64,
    /// Account reads answer from this many blocks behind the head of their commitment.
    pub account_lag_blocks: u64,
    /// Per read: how many blocks behind, given the number of the read.
    pub account_lag_fn: Option<Arc<dyn Fn(usize) -> u64 + Send + Sync>>,
    /// Whether a read whose `min_context_slot` is not reached fails; otherwise it answers from the
    /// older slot.
    pub honor_min_context: bool,
    /// Status queries answer from this many blocks behind the processed head.
    pub status_lag_blocks: u64,
    pub status_pinned_height: Option<u64>,
    pub finalized_pinned_height: Option<u64>,
    /// Added to every request of this method, in milliseconds.
    pub latency_ms: HashMap<Method, u64>,
    /// How much longer than asked a sleep really lasts: numerator over denominator.
    pub sleep_skew: (u64, u64),
    /// Recent prioritization fees, in the order the node returns them.
    pub fees: Vec<u64>,
}

pub struct State {
    now_ms: u64,
    unix_base_ms: i64,
    pub knobs: Knobs,
    pins: [Option<i64>; 3],
    clock_lag: [i64; 3],
    events: Vec<Event>,
    event_seq: u64,
    seq: u64,
    accounts: HashMap<Address, Vec<Version>>,
    faults: Vec<Arc<Fault>>,
    policy: Option<Policy>,
    pub sent: Vec<SentTx>,
    pub reads: Vec<ReadRec>,
    pub calls: Vec<CallRec>,
    pub status_queries: Vec<StatusQuery>,
    pub fee_queries: Vec<Vec<Address>>,
    pub log: Vec<String>,
    pub violations: Vec<String>,
    allow_violations: bool,
    blockhashes: HashMap<Hash, u64>,
    sign_order: Vec<Signature>,
    send_counts: HashMap<Signature, usize>,
    scheduled: HashSet<Signature>,
    pub landings: HashMap<Signature, Landing>,
    // threads
    running: usize,
    blocked: Vec<Blocked>,
    next_block: u64,
    frozen: bool,
    parked: usize,
    shutdown: bool,
    sleeps: u64,
    read_count: usize,
}

struct Inner {
    st: Mutex<State>,
    cv: Condvar,
}

#[derive(Clone)]
pub struct World {
    inner: Arc<Inner>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn ms_of(d: Duration) -> u64 {
    u64::try_from(d.as_millis()).unwrap_or(u64::MAX)
}

struct Done(World);

impl Drop for Done {
    fn drop(&mut self) {
        let mut st = self.0.st();
        st.running = st.running.saturating_sub(1);
        self.0.inner.cv.notify_all();
    }
}

impl World {
    pub fn new() -> Self {
        let knobs = Knobs {
            start_height: 10_000,
            slot_offset: 500,
            confirmed_lag: 1,
            finalized_lag: 32,
            account_lag_blocks: 0,
            account_lag_fn: None,
            honor_min_context: true,
            status_lag_blocks: 0,
            status_pinned_height: None,
            finalized_pinned_height: None,
            latency_ms: HashMap::new(),
            sleep_skew: (1, 1),
            fees: Vec::new(),
        };
        let st = State {
            now_ms: 0,
            unix_base_ms: 1_800_000_000_000,
            knobs,
            pins: [None; 3],
            clock_lag: [0; 3],
            events: Vec::new(),
            event_seq: 0,
            seq: 0,
            accounts: HashMap::new(),
            faults: Vec::new(),
            policy: None,
            sent: Vec::new(),
            reads: Vec::new(),
            calls: Vec::new(),
            status_queries: Vec::new(),
            fee_queries: Vec::new(),
            log: Vec::new(),
            violations: Vec::new(),
            allow_violations: false,
            blockhashes: HashMap::new(),
            sign_order: Vec::new(),
            send_counts: HashMap::new(),
            scheduled: HashSet::new(),
            landings: HashMap::new(),
            running: 0,
            blocked: Vec::new(),
            next_block: 0,
            frozen: false,
            parked: 0,
            shutdown: false,
            sleeps: 0,
            read_count: 0,
        };
        Self {
            inner: Arc::new(Inner {
                st: Mutex::new(st),
                cv: Condvar::new(),
            }),
        }
    }

    fn st(&self) -> MutexGuard<'_, State> {
        lock(&self.inner.st)
    }

    pub fn transport(&self) -> Arc<dyn Transport> {
        Arc::new(self.clone())
    }

    pub fn scheduler(&self) -> Arc<dyn Scheduler> {
        Arc::new(self.clone())
    }

    /// Changes the knobs.
    pub fn knobs(&self, f: impl FnOnce(&mut Knobs)) {
        f(&mut self.st().knobs);
    }

    pub fn log_line(&self, line: impl Into<String>) {
        let mut st = self.st();
        let at = st.now_ms;
        st.log.push(format!("[{at:>8} ms] {}", line.into()));
    }

    pub fn log(&self) -> Vec<String> {
        self.st().log.clone()
    }

    pub fn log_text(&self) -> String {
        self.log().join("\n")
    }

    /// Ends every blocked request, so that no thread outlives the test.
    pub fn shutdown(&self) {
        let mut st = self.st();
        st.shutdown = true;
        st.frozen = false;
        let mut released = 0;
        for b in st.blocked.iter_mut().filter(|b| !b.released) {
            b.released = true;
            released += 1;
        }
        st.running += released;
        self.inner.cv.notify_all();
    }

    // ------------------------------------------------------------------------ the clock

    pub fn now_ms(&self) -> u64 {
        self.st().now_ms
    }

    pub fn processed_height(&self) -> u64 {
        let st = self.st();
        Self::processed_height_of(&st)
    }

    fn processed_height_of(st: &State) -> u64 {
        st.knobs.start_height + st.now_ms / SLOT_MS
    }

    fn lag_of(st: &State, c: Commitment) -> u64 {
        match c {
            Commitment::Processed => 0,
            Commitment::Confirmed => st.knobs.confirmed_lag,
            Commitment::Finalized => st.knobs.finalized_lag,
        }
    }

    fn height_of(st: &State, c: Commitment) -> u64 {
        Self::processed_height_of(st).saturating_sub(Self::lag_of(st, c))
    }

    pub fn height(&self, c: Commitment) -> u64 {
        Self::height_of(&self.st(), c)
    }

    /// The height of a commitment's head at a simulated time.
    pub fn height_at_ms(&self, ms: u64, c: Commitment) -> u64 {
        let st = self.st();
        (st.knobs.start_height + ms / SLOT_MS).saturating_sub(Self::lag_of(&st, c))
    }

    pub fn slot(&self, c: Commitment) -> u64 {
        let st = self.st();
        Self::height_of(&st, c) + st.knobs.slot_offset
    }

    fn unix_of(st: &State, c: Commitment) -> i64 {
        let i = commitment_index(c);
        if let Some(p) = st.pins[i] {
            return p;
        }
        (st.unix_base_ms + i64::try_from(st.now_ms).unwrap_or(i64::MAX)) / 1000 - st.clock_lag[i]
    }

    /// The chain's `Clock.unix_timestamp` at a commitment, in seconds.
    pub fn unix(&self, c: Commitment) -> i64 {
        Self::unix_of(&self.st(), c)
    }

    /// The chain's clock now, at confirmed commitment.
    pub fn now_unix(&self) -> i64 {
        self.unix(Commitment::Confirmed)
    }

    /// Pins the clock of a commitment to a value; `None` unpins. A pinned clock stands still.
    pub fn pin_clock(&self, c: Commitment, seconds: Option<i64>) {
        self.st().pins[commitment_index(c)] = seconds;
    }

    /// The clock of a commitment runs this many seconds behind the master clock.
    pub fn lag_clock(&self, c: Commitment, seconds: i64) {
        self.st().clock_lag[commitment_index(c)] = seconds;
    }

    /// Sets the master clock so that every unpinned clock reads `seconds` now.
    pub fn set_unix(&self, seconds: i64) {
        let mut st = self.st();
        st.unix_base_ms = seconds * 1000 - i64::try_from(st.now_ms).unwrap_or(0);
    }

    /// Runs `f` when `ms` more milliseconds of simulated time have passed.
    pub fn after_ms(&self, ms: u64, f: impl FnOnce(&World) + Send + 'static) {
        let mut st = self.st();
        let at = st.now_ms + ms;
        let seq = st.event_seq;
        st.event_seq += 1;
        st.events.push(Event {
            at,
            seq,
            run: Box::new(f),
        });
    }

    /// Runs `f` when the simulated time is `ms` after the start.
    pub fn at_ms(&self, ms: u64, f: impl FnOnce(&World) + Send + 'static) {
        let now = self.now_ms();
        self.after_ms(ms.saturating_sub(now), f);
    }

    /// Moves the clock, running what falls due on the way.
    pub fn advance_ms(&self, ms: u64) {
        let target = self.now_ms() + ms;
        while self.step(target) {}
    }

    // -------------------------------------------------------------------------- accounts

    /// Shows an account at every commitment from the start of time.
    pub fn set_account(&self, address: Address, owner: Address, lamports: u64, data: Vec<u8>) {
        let snapshot = AccountSnapshot {
            address,
            owner,
            lamports,
            data,
        };
        let mut st = self.st();
        let versions = st.accounts.entry(address).or_default();
        versions.clear();
        versions.push(Version {
            from_height: 0,
            snapshot: Some(snapshot),
        });
    }

    pub fn put_system_account(&self, address: Address, lamports: u64) {
        self.set_account(address, SYSTEM_PROGRAM, lamports, Vec::new());
    }

    pub fn put_bounty(&self, spec: &BountySpec) -> Address {
        let address = spec.address();
        self.set_account(address, PROGRAM, spec.lamports, spec.bytes());
        address
    }

    pub fn put_submission(&self, spec: &SubmissionSpec) -> Address {
        let address = spec.address();
        self.set_account(address, PROGRAM, spec.lamports, spec.bytes());
        address
    }

    /// Removes an account at every commitment.
    pub fn remove_account(&self, address: Address) {
        let mut st = self.st();
        let versions = st.accounts.entry(address).or_default();
        versions.clear();
        versions.push(Version {
            from_height: 0,
            snapshot: None,
        });
    }

    /// Writes an account that is seen from the processed block on: confirmed and finalized reads
    /// see it after their lag.
    pub fn write_account_now(&self, address: Address, snapshot: Option<AccountSnapshot>) {
        let mut st = self.st();
        let from_height = Self::processed_height_of(&st);
        st.accounts.entry(address).or_default().push(Version {
            from_height,
            snapshot,
        });
    }

    /// Writes an account that the listed commitments see from now on, and the stronger ones see
    /// as they have always seen it.
    pub fn write_account_for(
        &self,
        address: Address,
        snapshot: Option<AccountSnapshot>,
        commitments: &[Commitment],
    ) {
        let mut st = self.st();
        let lag = commitments
            .iter()
            .map(|c| Self::lag_of(&st, *c))
            .min()
            .unwrap_or(0);
        let from_height = Self::processed_height_of(&st).saturating_sub(lag);
        st.accounts.entry(address).or_default().push(Version {
            from_height,
            snapshot,
        });
    }

    fn view_at(st: &State, address: &Address, head: u64) -> Option<AccountSnapshot> {
        let mut found = None;
        for v in st.accounts.get(address).map(Vec::as_slice).unwrap_or(&[]) {
            if v.from_height <= head {
                found = v.snapshot.clone();
            }
        }
        found
    }

    /// The account as the processed block shows it.
    pub fn account(&self, address: &Address) -> Option<AccountSnapshot> {
        let st = self.st();
        let head = Self::processed_height_of(&st);
        Self::view_at(&st, address, head)
    }

    /// The account as a commitment shows it.
    pub fn account_at(&self, address: &Address, c: Commitment) -> Option<AccountSnapshot> {
        let st = self.st();
        let head = Self::height_of(&st, c);
        Self::view_at(&st, address, head)
    }

    // ---------------------------------------------------------------------------- faults

    pub fn fail(&self, methods: &[Method], times: i64, kind: Fail) -> FaultHandle {
        self.fail_when(methods, times, kind, None)
    }

    pub fn fail_always(&self, methods: &[Method], kind: Fail) -> FaultHandle {
        self.fail_when(methods, i64::MAX, kind, None)
    }

    pub fn fail_when(
        &self,
        methods: &[Method],
        times: i64,
        kind: Fail,
        when: Option<When>,
    ) -> FaultHandle {
        let fault = Arc::new(Fault {
            methods: methods.to_vec(),
            remaining: AtomicI64::new(times),
            kind,
            when,
            hits: AtomicI64::new(0),
        });
        self.st().faults.push(fault.clone());
        FaultHandle(fault)
    }

    /// Stops every fault.
    pub fn heal(&self) {
        self.st().faults.clear();
    }

    fn strike(&self, method: Method) -> Option<Fail> {
        let candidates: Vec<Arc<Fault>> = self.st().faults.clone();
        for f in candidates {
            if !f.methods.contains(&method) || f.remaining.load(Ordering::SeqCst) <= 0 {
                continue;
            }
            if let Some(when) = &f.when {
                if !when(self) {
                    continue;
                }
            }
            if f.remaining.fetch_sub(1, Ordering::SeqCst) <= 0 {
                continue;
            }
            f.hits.fetch_add(1, Ordering::SeqCst);
            return Some(f.kind.clone());
        }
        None
    }

    // -------------------------------------------------------------------------- policy

    pub fn policy(&self, policy: Policy) {
        self.st().policy = Some(policy);
    }

    /// Every send lands with the default fate again.
    pub fn land_everything(&self) {
        self.st().policy = None;
    }

    /// Every send is dropped by the node.
    pub fn drop_everything(&self) {
        self.policy(Box::new(|_, _| Fate::Drop));
    }

    // ------------------------------------------------------------------------- records

    pub fn sent(&self) -> Vec<SentTx> {
        self.st().sent.clone()
    }

    /// Distinct signatures, in the order they were first sent.
    pub fn signatures(&self) -> Vec<Signature> {
        self.st().sign_order.clone()
    }

    pub fn sends_of(&self, signature: &Signature) -> Vec<SentTx> {
        self.st()
            .sent
            .iter()
            .filter(|s| &s.signature == signature)
            .cloned()
            .collect()
    }

    pub fn reads(&self) -> Vec<ReadRec> {
        self.st().reads.clone()
    }

    pub fn calls(&self) -> Vec<CallRec> {
        self.st().calls.clone()
    }

    pub fn call_count(&self, method: Method) -> usize {
        self.st()
            .calls
            .iter()
            .filter(|c| c.method == method)
            .count()
    }

    pub fn call_times(&self, method: Method) -> Vec<u64> {
        self.st()
            .calls
            .iter()
            .filter(|c| c.method == method)
            .map(|c| c.at_ms)
            .collect()
    }

    pub fn status_queries(&self) -> Vec<StatusQuery> {
        self.st().status_queries.clone()
    }

    pub fn fee_queries(&self) -> Vec<Vec<Address>> {
        self.st().fee_queries.clone()
    }

    pub fn landing(&self, signature: &Signature) -> Option<Landing> {
        self.st().landings.get(signature).cloned()
    }

    pub fn landed_signatures(&self) -> Vec<Signature> {
        let st = self.st();
        st.sign_order
            .iter()
            .filter(|s| st.landings.contains_key(s))
            .copied()
            .collect()
    }

    pub fn sleeps(&self) -> u64 {
        self.st().sleeps
    }

    pub fn violations(&self) -> Vec<String> {
        self.st().violations.clone()
    }

    /// A test that signs two versions on purpose says so.
    pub fn allow_violations(&self) {
        self.st().allow_violations = true;
    }

    pub fn violations_allowed(&self) -> bool {
        self.st().allow_violations
    }

    /// Registers a landing for a signature that this world never saw sent, as one made by an
    /// earlier process. `effects` should have been applied to the accounts by the caller.
    pub fn add_landing(
        &self,
        signature: Signature,
        height: u64,
        err: Option<TransactionFailure>,
        confirm_after: u64,
        finalize_after: u64,
    ) {
        let mut st = self.st();
        let at_ms = st.now_ms;
        st.landings.insert(
            signature,
            Landing {
                signature,
                height,
                at_ms,
                err,
                confirm_at_height: height + confirm_after,
                finalize_at_height: height + finalize_after,
                gone_at_height: None,
            },
        );
    }

    // ---------------------------------------------------------------- threads and time

    pub fn freeze(&self) {
        self.st().frozen = true;
    }

    pub fn thaw(&self) {
        let mut st = self.st();
        st.frozen = false;
        self.inner.cv.notify_all();
    }

    /// Waits in real time until `n` callers are parked in a sleep or a wait of a frozen world.
    pub fn wait_parked(&self, n: usize) {
        let mut st = self.st();
        let deadline = Instant::now() + REAL_WAIT;
        while st.parked < n {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                let log = st.log.join("\n");
                panic!("no caller parked in a frozen world within 10 s\n{log}");
            }
            st = self
                .inner
                .cv
                .wait_timeout(st, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }

    fn park_if_frozen(&self) {
        let mut st = self.st();
        if !st.frozen {
            return;
        }
        st.parked += 1;
        self.inner.cv.notify_all();
        while st.frozen && !st.shutdown {
            st = self
                .inner
                .cv
                .wait(st)
                .unwrap_or_else(PoisonError::into_inner);
        }
        st.parked -= 1;
    }

    /// Blocks the request thread in the world until `due` (simulated ms), or until the world shuts
    /// down when `due` is `None`. Returns whether the world shut down.
    fn block(&self, due: Option<u64>) -> bool {
        assert!(
            ON_REQUEST_THREAD.with(Cell::get),
            "the transport was called from a thread the scheduler did not start"
        );
        let mut st = self.st();
        let id = st.next_block;
        st.next_block += 1;
        st.blocked.push(Blocked {
            id,
            due,
            released: false,
        });
        st.running = st.running.saturating_sub(1);
        self.inner.cv.notify_all();
        while !st.blocked.iter().any(|b| b.id == id && b.released) {
            st = self
                .inner
                .cv
                .wait(st)
                .unwrap_or_else(PoisonError::into_inner);
        }
        st.blocked.retain(|b| b.id != id);
        st.shutdown
    }

    /// Waits in real time until every request thread has finished or is blocked.
    fn quiesce(&self) {
        let mut st = self.st();
        let deadline = Instant::now() + REAL_WAIT;
        while st.running > 0 {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                let log = st.log.join("\n");
                let running = st.running;
                drop(st);
                panic!(
                    "{running} request thread(s) neither finished nor blocked in the world within \
                     10 s of real time\n{log}"
                );
            }
            st = self
                .inner
                .cv
                .wait_timeout(st, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }

    /// Moves to the next moment that is due at or before `target`, runs it and releases the
    /// requests that are due. Returns false, with the clock at `target`, when nothing is due.
    fn step(&self, target: u64) -> bool {
        let events = {
            let mut st = self.st();
            let next_event = st.events.iter().map(|e| e.at).min();
            let next_block = st
                .blocked
                .iter()
                .filter(|b| !b.released)
                .filter_map(|b| b.due)
                .min();
            let next = match (next_event, next_block) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (a, b) => a.or(b),
            };
            match next {
                Some(at) if at <= target => {
                    st.now_ms = st.now_ms.max(at);
                    let now = st.now_ms;
                    let mut due = Vec::new();
                    let mut rest = Vec::new();
                    for e in st.events.drain(..) {
                        if e.at <= now {
                            due.push(e);
                        } else {
                            rest.push(e);
                        }
                    }
                    st.events = rest;
                    due.sort_by_key(|e| (e.at, e.seq));
                    due
                }
                _ => {
                    st.now_ms = st.now_ms.max(target);
                    return false;
                }
            }
        };
        for e in events {
            (e.run)(self);
        }
        {
            let mut st = self.st();
            let now = st.now_ms;
            let mut released = 0;
            for b in st.blocked.iter_mut() {
                if !b.released && b.due.is_some_and(|d| d <= now) {
                    b.released = true;
                    released += 1;
                }
            }
            st.running += released;
            self.inner.cv.notify_all();
        }
        self.quiesce();
        true
    }

    // -------------------------------------------------------------------------- requests

    fn record_call(&self, method: Method) {
        let mut st = self.st();
        st.seq += 1;
        let (seq, at_ms) = (st.seq, st.now_ms);
        st.calls.push(CallRec {
            seq,
            method,
            at_ms,
            thread: std::thread::current().id(),
        });
        st.log.push(format!("[{at_ms:>8} ms] request {method:?}"));
    }

    /// The start of every request: records it and applies a fault. `Ok(delay)` is how long the
    /// answer is held back once it is computed.
    fn begin(&self, method: Method) -> Result<u64, ReadError> {
        self.record_call(method);
        let mut delay = self
            .st()
            .knobs
            .latency_ms
            .get(&method)
            .copied()
            .unwrap_or(0);
        match self.strike(method) {
            None => {}
            Some(Fail::Error(e)) => return Err(e),
            Some(Fail::Panic) => std::panic::resume_unwind(Box::new("the transport panicked")),
            Some(Fail::Hang) => {
                self.log_line(format!("{method:?} hangs"));
                self.block(None);
                return Err(ReadError::new(ReadFailure::Unavailable, "world shut down"));
            }
            Some(Fail::Delay(ms)) => delay += ms,
            Some(Fail::LateError(ms, e)) => {
                let due = self.now_ms() + ms;
                self.block(Some(due));
                return Err(e);
            }
        }
        Ok(delay)
    }

    fn hold(&self, delay: u64) {
        if delay > 0 {
            let due = self.now_ms() + delay;
            self.block(Some(due));
        }
    }

    fn account_lag(&self, st: &mut State) -> u64 {
        let n = st.read_count;
        st.read_count += 1;
        match &st.knobs.account_lag_fn {
            Some(f) => f(n),
            None => st.knobs.account_lag_blocks,
        }
    }

    fn clock_snapshot(st: &State, c: Commitment, head: u64) -> AccountSnapshot {
        let lag_blocks = Self::height_of(st, c).saturating_sub(head);
        let behind = i64::try_from(lag_blocks * SLOT_MS / 1000).unwrap_or(0);
        AccountSnapshot {
            address: SYSVAR_CLOCK,
            owner: SYSVAR_OWNER,
            lamports: 1_169_280,
            data: clock_bytes(head + st.knobs.slot_offset, Self::unix_of(st, c) - behind),
        }
    }

    fn answer_accounts(
        &self,
        addresses: &[Address],
        options: ReadOptions,
    ) -> Result<Read<Vec<Option<AccountSnapshot>>>, ReadError> {
        let mut st = self.st();
        let lag = self.account_lag(&mut st);
        let head = Self::height_of(&st, options.commitment).saturating_sub(lag);
        let context_slot = head + st.knobs.slot_offset;
        if let Some(min) = options.min_context_slot {
            if context_slot < min && st.knobs.honor_min_context {
                return Err(ReadError::new(
                    ReadFailure::Behind,
                    "minimum context slot has not been reached",
                ));
            }
        }
        let value = addresses
            .iter()
            .map(|a| {
                if *a == SYSVAR_CLOCK {
                    Some(Self::clock_snapshot(&st, options.commitment, head))
                } else {
                    Self::view_at(&st, a, head)
                }
            })
            .collect();
        st.seq += 1;
        let (seq, at_ms) = (st.seq, st.now_ms);
        st.reads.push(ReadRec {
            seq,
            method: Method::GetAccounts,
            addresses: addresses.to_vec(),
            commitment: options.commitment,
            min_context_slot: options.min_context_slot,
            context_slot,
            at_ms,
            thread: std::thread::current().id(),
        });
        Ok(Read {
            value,
            context_slot,
        })
    }

    // ------------------------------------------------------------------------- sending

    fn check_send(&self, rec: &SentTx) {
        let mut st = self.st();
        let mut problems = Vec::new();
        if let Err(e) = rec.tx.verify() {
            problems.push(format!(
                "signature {} was sent with signatures that do not verify: {e:?}",
                rec.signature
            ));
        }
        // A reveal is sent only after the finalized clock has passed the opening time (7.2).
        for ix in rec.parsed.program_ixs() {
            if ix.discriminator() == Some(3) {
                if let Some(bounty) = ix.accounts.get(1) {
                    let head = Self::processed_height_of(&st);
                    if let Some(snap) = Self::view_at(&st, bounty, head) {
                        let deadline = BountyView(&snap.data).commit_deadline();
                        let finalized = Self::unix_of(&st, Commitment::Finalized);
                        if finalized < deadline + GAP {
                            problems.push(format!(
                                "signature {} carries a reveal, and it was sent at {} ms when the \
                                 finalized clock ({finalized}) had not passed the opening time ({})",
                                rec.signature,
                                rec.at_ms,
                                deadline + GAP
                            ));
                        }
                    }
                }
            }
        }
        // A new version of an action is signed only when no earlier, sent version can still land
        // (7.2 "Resending").
        if rec.send_index == 1 {
            let key = |p: &Parsed| {
                let first = p
                    .program_ixs()
                    .first()
                    .map(|i| (i.program, i.discriminator(), i.accounts.clone()));
                (p.fee_payer, first)
            };
            let finalized_height = Self::height_of(&st, Commitment::Finalized);
            for earlier in &st.sign_order {
                if *earlier == rec.signature {
                    continue;
                }
                let Some(head) = st.sent.iter().find(|s| &s.signature == earlier) else {
                    continue;
                };
                if key(&head.parsed) != key(&rec.parsed) || st.landings.contains_key(earlier) {
                    continue;
                }
                if !st
                    .sent
                    .iter()
                    .any(|s| &s.signature == earlier && s.outcome == SendOutcome::Accepted)
                {
                    continue;
                }
                if finalized_height > head.last_valid {
                    continue;
                }
                // The reveal alone, after its claim failed, is the one exception.
                if rec.parsed.program_ixs().len() < head.parsed.program_ixs().len() {
                    continue;
                }
                problems.push(format!(
                    "signature {} was signed at {} ms while {} (last valid block height {}, \
                     finalized height {}) could still land",
                    rec.signature, rec.at_ms, earlier, head.last_valid, finalized_height
                ));
            }
        }
        st.violations.extend(problems);
    }

    fn send(&self, tx: &Transaction, options: SendOptions) -> Result<(), SendError> {
        let parsed = parse(tx);
        let signature = parsed.signature;
        let (record, simulate) = {
            let mut st = self.st();
            st.seq += 1;
            let seq = st.seq;
            let count = st.send_counts.entry(signature).or_insert(0);
            *count += 1;
            let send_index = *count;
            if !st.sign_order.contains(&signature) {
                st.sign_order.push(signature);
            }
            let signing_index = st
                .sign_order
                .iter()
                .position(|s| *s == signature)
                .unwrap_or(0);
            let last_valid = st
                .blockhashes
                .get(&parsed.blockhash)
                .map_or(0, |h| h + BLOCKS_VALID);
            let record = SentTx {
                index: st.sent.len(),
                seq,
                tx: tx.clone(),
                parsed,
                signature,
                send_index,
                signing_index,
                at_ms: st.now_ms,
                clock: [
                    Self::unix_of(&st, Commitment::Processed),
                    Self::unix_of(&st, Commitment::Confirmed),
                    Self::unix_of(&st, Commitment::Finalized),
                ],
                last_valid,
                simulate: options.simulate,
                min_context_slot: options.min_context_slot,
                outcome: SendOutcome::Accepted,
                thread: std::thread::current().id(),
            };
            let at = st.now_ms;
            st.log.push(format!(
                "[{at:>8} ms] send {signature} (send {send_index}, signing {signing_index}, \
                 simulate {})",
                options.simulate
            ));
            st.sent.push(record.clone());
            (record, options.simulate)
        };
        self.check_send(&record);
        let index = record.index;
        let set_outcome = |outcome: SendOutcome| {
            if let Some(s) = self.st().sent.get_mut(index) {
                s.outcome = outcome;
            }
        };

        self.record_call(Method::SendTransaction);
        let latency = self
            .st()
            .knobs
            .latency_ms
            .get(&Method::SendTransaction)
            .copied()
            .unwrap_or(0);
        let fault = self.strike(Method::SendTransaction);
        let known_height = self.st().blockhashes.get(&record.parsed.blockhash).copied();
        let expired = known_height.is_none_or(|h| self.processed_height() > h + BLOCKS_VALID);

        // The fate is decided before a fault, so that a node that took the transaction and then
        // failed to answer still forwards it.
        let mut fate = if expired {
            if simulate {
                Fate::sim_failed(transaction_error(TransactionError::BlockhashNotFound))
            } else {
                Fate::Drop
            }
        } else {
            let policy = self.st().policy.take();
            match policy {
                Some(mut p) => {
                    let fate = p(&record, self);
                    let mut st = self.st();
                    if st.policy.is_none() {
                        st.policy = Some(p);
                    }
                    fate
                }
                None => Fate::land(),
            }
        };
        if self.st().landings.contains_key(&signature) {
            set_outcome(SendOutcome::Rejected);
            return Err(SendError::SimulationFailed(transaction_error(
                TransactionError::AlreadyProcessed,
            )));
        }
        if let Fate::SimFailed { failure, .. } = &fate {
            if !simulate {
                // Without a simulation the node forwards the transaction: it lands with the
                // failure, unless the failure only says that the blockhash is unknown.
                fate = if failure.error == Some(TransactionError::BlockhashNotFound) {
                    Fate::Drop
                } else {
                    Fate::Land(Land::default().err(failure.clone()))
                };
            }
        }
        // The insert is the check that a signature is scheduled once; a guard would hide it.
        #[allow(clippy::collapsible_match)]
        let schedule = |this: &World, fate: &Fate, record: &SentTx| match fate {
            Fate::Land(land) => {
                if this.st().scheduled.insert(record.signature) {
                    let (rec, land) = (record.clone(), land.clone());
                    this.after_ms(land.after_ms, move |w| w.include(&rec, &land));
                }
            }
            Fate::ProcessedThenGone { show_blocks } => {
                if this.st().scheduled.insert(record.signature) {
                    let (rec, show) = (record.clone(), *show_blocks);
                    this.after_ms(800, move |w| w.include_gone(&rec, show));
                }
            }
            _ => {}
        };
        match fault {
            Some(Fail::Panic) => {
                schedule(self, &fate, &record);
                std::panic::resume_unwind(Box::new("the transport panicked"));
            }
            Some(Fail::Hang) => {
                schedule(self, &fate, &record);
                self.log_line("send hangs");
                self.block(None);
                return Err(SendError::Unknown("world shut down".into()));
            }
            Some(Fail::Error(e)) => {
                set_outcome(SendOutcome::NoAnswer);
                return Err(SendError::Unknown(e.message));
            }
            Some(Fail::LateError(ms, e)) => {
                let due = self.now_ms() + ms;
                self.block(Some(due));
                set_outcome(SendOutcome::NoAnswer);
                return Err(SendError::Unknown(e.message));
            }
            Some(Fail::Delay(ms)) => {
                schedule(self, &fate, &record);
                self.hold(ms + latency);
                return Ok(());
            }
            None => {}
        }
        self.hold(latency);
        match fate {
            Fate::Drop | Fate::ProcessedThenGone { .. } => {
                schedule(self, &fate, &record);
                Ok(())
            }
            Fate::SimFailed {
                failure,
                answer_after_ms,
            } => {
                set_outcome(SendOutcome::SimulationFailed);
                self.hold(answer_after_ms);
                Err(SendError::SimulationFailed(failure))
            }
            Fate::Land(land) => {
                schedule(self, &Fate::Land(land.clone()), &record);
                if land.already_processed {
                    self.include(&record, &land);
                    set_outcome(SendOutcome::Rejected);
                    return Err(SendError::SimulationFailed(transaction_error(
                        TransactionError::AlreadyProcessed,
                    )));
                }
                self.hold(land.answer_after_ms);
                Ok(())
            }
        }
    }

    fn include_gone(&self, rec: &SentTx, show_blocks: u64) {
        let mut st = self.st();
        let height = Self::processed_height_of(&st);
        if height > rec.last_valid {
            st.scheduled.remove(&rec.signature);
            return;
        }
        let at_ms = st.now_ms;
        st.landings.insert(
            rec.signature,
            Landing {
                signature: rec.signature,
                height,
                at_ms,
                err: None,
                confirm_at_height: u64::MAX,
                finalize_at_height: u64::MAX,
                gone_at_height: Some(height + show_blocks),
            },
        );
        st.log.push(format!(
            "[{at_ms:>8} ms] processed, then gone: {}",
            rec.signature
        ));
    }

    fn include(&self, rec: &SentTx, land: &Land) {
        {
            let st = self.st();
            if Self::processed_height_of(&st) > rec.last_valid {
                drop(st);
                // The blockhash expired before the block that would have taken it.
                self.st().scheduled.remove(&rec.signature);
                return;
            }
        }
        if let Some(hook) = &land.hook {
            hook(self, rec);
        }
        let mut err = land.err.clone();
        if err.is_none() && land.effects {
            err = self.apply_effects(rec).err();
        }
        let mut st = self.st();
        let height = Self::processed_height_of(&st);
        let confirm = land.confirm_after.unwrap_or(st.knobs.confirmed_lag);
        let finalize = land
            .finalize_after
            .unwrap_or(confirm + (st.knobs.finalized_lag - st.knobs.confirmed_lag));
        let at_ms = st.now_ms;
        st.landings.insert(
            rec.signature,
            Landing {
                signature: rec.signature,
                height,
                at_ms,
                err: err.clone(),
                confirm_at_height: height + confirm,
                finalize_at_height: height + finalize,
                gone_at_height: None,
            },
        );
        st.log.push(format!(
            "[{at_ms:>8} ms] lands {} at height {height}{}",
            rec.signature,
            err.map(|e| format!(" with error {e}")).unwrap_or_default()
        ));
    }

    // -------------------------------------------------------------------------- effects

    fn latest(
        &self,
        overlay: &HashMap<Address, Option<AccountSnapshot>>,
        a: &Address,
    ) -> Option<AccountSnapshot> {
        if let Some(v) = overlay.get(a) {
            return v.clone();
        }
        self.account(a)
    }

    /// The effects of a landed create, commit, reveal and claim (spec 5.3), on the accounts.
    fn apply_effects(&self, rec: &SentTx) -> Result<(), TransactionFailure> {
        let mut overlay: HashMap<Address, Option<AccountSnapshot>> = HashMap::new();
        let (now, slot) = {
            let st = self.st();
            (
                Self::unix_of(&st, Commitment::Processed),
                Self::processed_height_of(&st) + st.knobs.slot_offset,
            )
        };
        let snap = |address: Address, owner: Address, lamports: u64, data: Vec<u8>| {
            Some(AccountSnapshot {
                address,
                owner,
                lamports,
                data,
            })
        };
        for ix in rec.parsed.program_ixs() {
            let pos = ix.position;
            let fail = |code: u32| Err(custom(code, pos));
            match ix.discriminator() {
                Some(0) => {
                    let (Some(args), Some(creator), Some(bounty)) = (
                        decode_create(&ix.data),
                        ix.accounts.first(),
                        ix.accounts.get(1),
                    ) else {
                        continue;
                    };
                    if self
                        .latest(&overlay, bounty)
                        .is_some_and(|s| s.owner == PROGRAM)
                    {
                        return Err(instruction_error(
                            solana_instruction::error::InstructionError::AccountAlreadyInitialized,
                            pos,
                        ));
                    }
                    let mut spec =
                        BountySpec::new(*creator, args.commit_deadline, args.reveal_deadline);
                    spec.id = args.id;
                    spec.box_side = args.box_side;
                    spec.max_winners = args.max_winners;
                    spec.prize = args.prize;
                    spec.created_slot = slot;
                    spec.cells = args.cells;
                    let lamports = spec.lamports + args.prize * u64::from(args.max_winners);
                    overlay.insert(*bounty, snap(*bounty, PROGRAM, lamports, spec.bytes()));
                }
                Some(2) => {
                    let (Some(solver), Some(bounty_key), Some(sub_key)) =
                        (ix.accounts.first(), ix.accounts.get(1), ix.accounts.get(2))
                    else {
                        continue;
                    };
                    let Some(bounty) = self.latest(&overlay, bounty_key) else {
                        return Err(instruction_error(
                            solana_instruction::error::InstructionError::UninitializedAccount,
                            pos,
                        ));
                    };
                    let view = BountyView(&bounty.data);
                    if now >= view.commit_deadline() {
                        return fail(code::COMMIT_CLOSED);
                    }
                    let mut commitment = [0u8; 32];
                    commitment.copy_from_slice(&ix.data[1..33]);
                    let mut sub =
                        SubmissionSpec::new(*bounty_key, *solver, commitment, view.commit_count());
                    sub.bounty_created_slot = view.created_slot();
                    let lamports = self
                        .latest(&overlay, sub_key)
                        .map_or(sub.lamports, |s| s.lamports);
                    overlay.insert(*sub_key, snap(*sub_key, PROGRAM, lamports, sub.bytes()));
                    let mut data = bounty.data.clone();
                    data[148..152].copy_from_slice(&(view.commit_count() + 1).to_le_bytes());
                    overlay.insert(
                        *bounty_key,
                        snap(*bounty_key, PROGRAM, bounty.lamports, data),
                    );
                }
                Some(3) => {
                    let (Some(solver), Some(bounty_key), Some(sub_key)) =
                        (ix.accounts.first(), ix.accounts.get(1), ix.accounts.get(2))
                    else {
                        continue;
                    };
                    let (Some(bounty), Some(sub)) = (
                        self.latest(&overlay, bounty_key),
                        self.latest(&overlay, sub_key),
                    ) else {
                        return Err(instruction_error(
                            solana_instruction::error::InstructionError::UninitializedAccount,
                            pos,
                        ));
                    };
                    let view = BountyView(&bounty.data);
                    if now < view.commit_deadline() + GAP {
                        return fail(code::REVEAL_NOT_OPEN);
                    }
                    if now >= view.reveal_deadline() {
                        return fail(code::REVEAL_CLOSED);
                    }
                    if sub.data[3] != 1 {
                        return fail(code::ALREADY_VERIFIED);
                    }
                    let len =
                        u32::from_le_bytes(ix.data[1..5].try_into().unwrap_or([0; 4])) as usize;
                    let solution = &ix.data[5..5 + len];
                    if commitment_of(bounty_key, solver, solution) != sub.data[68..100] {
                        return fail(code::COMMITMENT_MISMATCH);
                    }
                    let seq = u32::from_le_bytes(sub.data[100..104].try_into().unwrap_or([0; 4]));
                    let mut winners = view.winners();
                    winners.push(seq);
                    winners.sort_unstable();
                    winners.truncate(usize::from(view.max_winners()));
                    let mut bdata = bounty.data.clone();
                    bdata[6] = winners.len() as u8;
                    for (i, w) in winners.iter().enumerate() {
                        bdata[152 + 4 * i..156 + 4 * i].copy_from_slice(&w.to_le_bytes());
                    }
                    overlay.insert(
                        *bounty_key,
                        snap(*bounty_key, PROGRAM, bounty.lamports, bdata),
                    );
                    let mut sdata = sub.data.clone();
                    sdata[3] = 2;
                    overlay.insert(*sub_key, snap(*sub_key, PROGRAM, sub.lamports, sdata));
                }
                Some(4) | Some(5) => {
                    let (Some(_solver), Some(bounty_key), Some(sub_key)) =
                        (ix.accounts.first(), ix.accounts.get(1), ix.accounts.get(2))
                    else {
                        continue;
                    };
                    let (Some(bounty), Some(sub)) = (
                        self.latest(&overlay, bounty_key),
                        self.latest(&overlay, sub_key),
                    ) else {
                        return Err(instruction_error(
                            solana_instruction::error::InstructionError::UninitializedAccount,
                            pos,
                        ));
                    };
                    let view = BountyView(&bounty.data);
                    if sub.data[3] != 2 {
                        return fail(code::NOT_VERIFIED);
                    }
                    let seq = u32::from_le_bytes(sub.data[100..104].try_into().unwrap_or([0; 4]));
                    if !view.winners().contains(&seq) {
                        return fail(code::NOT_A_WINNER);
                    }
                    if now < view.reveal_deadline() && seq >= u32::from(view.max_winners()) {
                        return fail(code::CLAIM_NOT_OPEN);
                    }
                    let mut bdata = bounty.data.clone();
                    bdata[7] = view.claimed() + 1;
                    let mut blamports = bounty.lamports;
                    if ix.discriminator() == Some(4) {
                        blamports = blamports.saturating_sub(view.prize());
                    }
                    overlay.insert(*bounty_key, snap(*bounty_key, PROGRAM, blamports, bdata));
                    overlay.insert(*sub_key, None);
                }
                _ => {}
            }
        }
        let mut st = self.st();
        let from_height = Self::processed_height_of(&st);
        for (address, snapshot) in overlay {
            st.accounts.entry(address).or_default().push(Version {
                from_height,
                snapshot,
            });
        }
        Ok(())
    }

    // -------------------------------------------------------------------------- statuses

    fn answer_statuses(&self, signatures: &[Signature]) -> SignatureStatuses {
        let mut st = self.st();
        let node = st.knobs.status_pinned_height.unwrap_or_else(|| {
            Self::processed_height_of(&st).saturating_sub(st.knobs.status_lag_blocks)
        });
        let context_slot = node + st.knobs.slot_offset;
        st.seq += 1;
        let (seq, at_ms) = (st.seq, st.now_ms);
        st.status_queries.push(StatusQuery {
            signatures: signatures.to_vec(),
            context_slot,
            at_ms,
            seq,
        });
        let offset = st.knobs.slot_offset;
        let statuses = signatures
            .iter()
            .map(|s| {
                let l = st.landings.get(s)?;
                if l.height > node || l.gone_at_height.is_some_and(|g| node >= g) {
                    return None;
                }
                let commitment = if node >= l.finalize_at_height {
                    Commitment::Finalized
                } else if node >= l.confirm_at_height {
                    Commitment::Confirmed
                } else {
                    Commitment::Processed
                };
                Some(SignatureStatus {
                    slot: l.height + offset,
                    commitment,
                    error: l.err.clone(),
                })
            })
            .collect();
        SignatureStatuses {
            context_slot,
            statuses,
        }
    }
}

impl Default for World {
    fn default() -> Self {
        Self::new()
    }
}

// -------------------------------------------------------------------------------- Transport

impl Transport for World {
    fn get_accounts(
        &self,
        addresses: &[Address],
        options: ReadOptions,
    ) -> Result<Read<Vec<Option<AccountSnapshot>>>, ReadError> {
        let delay = self.begin(Method::GetAccounts)?;
        if addresses.is_empty() {
            self.st()
                .violations
                .push("get_accounts was called with no address".into());
        }
        let answer = self.answer_accounts(addresses, options);
        self.hold(delay);
        answer
    }

    fn get_program_accounts(
        &self,
        program: &Address,
        filters: &[AccountFilter],
        options: ReadOptions,
    ) -> Result<Read<Vec<AccountSnapshot>>, ReadError> {
        let delay = self.begin(Method::GetProgramAccounts)?;
        let answer = {
            let mut st = self.st();
            let lag = self.account_lag(&mut st);
            let head = Self::height_of(&st, options.commitment).saturating_sub(lag);
            let context_slot = head + st.knobs.slot_offset;
            if options.min_context_slot.is_some_and(|m| context_slot < m)
                && st.knobs.honor_min_context
            {
                Err(ReadError::new(
                    ReadFailure::Behind,
                    "minimum context slot has not been reached",
                ))
            } else {
                let mut value = Vec::new();
                for address in st.accounts.keys() {
                    let Some(s) = Self::view_at(&st, address, head) else {
                        continue;
                    };
                    let ok = s.owner == *program
                        && filters.iter().all(|f| match f {
                            AccountFilter::DataSize(n) => s.data.len() == *n,
                            AccountFilter::Bytes { offset, bytes } => s
                                .data
                                .get(*offset..*offset + bytes.len())
                                .is_some_and(|d| d == bytes.as_slice()),
                        });
                    if ok {
                        value.push(s);
                    }
                }
                Ok(Read {
                    value,
                    context_slot,
                })
            }
        };
        self.hold(delay);
        answer
    }

    fn get_latest_blockhash(&self, commitment: Commitment) -> Result<LatestBlockhash, ReadError> {
        let delay = self.begin(Method::GetLatestBlockhash)?;
        let answer = {
            let mut st = self.st();
            let height = Self::height_of(&st, commitment);
            let mut bytes = [0xabu8; 32];
            bytes[..8].copy_from_slice(&height.to_le_bytes());
            let hash = Hash::from(bytes);
            st.blockhashes.insert(hash, height);
            LatestBlockhash {
                blockhash: hash,
                last_valid_block_height: height + BLOCKS_VALID,
            }
        };
        self.hold(delay);
        Ok(answer)
    }

    fn get_finalized_block(&self) -> Result<FinalizedBlock, ReadError> {
        let delay = self.begin(Method::GetFinalizedBlock)?;
        let answer = {
            let st = self.st();
            let height = st
                .knobs
                .finalized_pinned_height
                .unwrap_or_else(|| Self::height_of(&st, Commitment::Finalized));
            FinalizedBlock {
                block_height: height,
                slot: height + st.knobs.slot_offset,
            }
        };
        self.hold(delay);
        Ok(answer)
    }

    fn send_transaction(
        &self,
        transaction: &Transaction,
        options: SendOptions,
    ) -> Result<(), SendError> {
        self.send(transaction, options)
    }

    fn get_signature_statuses(
        &self,
        signatures: &[Signature],
    ) -> Result<SignatureStatuses, ReadError> {
        let delay = self.begin(Method::GetSignatureStatuses)?;
        let answer = self.answer_statuses(signatures);
        self.hold(delay);
        Ok(answer)
    }

    fn get_recent_prioritization_fees(&self, accounts: &[Address]) -> Result<Vec<u64>, ReadError> {
        let delay = self.begin(Method::GetRecentFees)?;
        let fees = {
            let mut st = self.st();
            st.fee_queries.push(accounts.to_vec());
            st.knobs.fees.clone()
        };
        self.hold(delay);
        Ok(fees)
    }
}

// -------------------------------------------------------------------------------- Scheduler

impl Scheduler for World {
    fn sleep(&self, duration: Duration, abort: &AbortSignal) -> Result<(), Aborted> {
        if abort.is_aborted() {
            return Err(Aborted);
        }
        self.park_if_frozen();
        let target = {
            let mut st = self.st();
            st.sleeps += 1;
            if st.sleeps > 400_000 {
                let log = st
                    .log
                    .iter()
                    .rev()
                    .take(40)
                    .rev()
                    .cloned()
                    .collect::<Vec<_>>()
                    .join("\n");
                drop(st);
                panic!("the SDK slept more than 400,000 times: the call does not end\n{log}");
            }
            let (num, den) = st.knobs.sleep_skew;
            st.now_ms + ms_of(duration) * num / den
        };
        while self.step(target) {
            if abort.is_aborted() {
                return Err(Aborted);
            }
        }
        if abort.is_aborted() {
            return Err(Aborted);
        }
        Ok(())
    }

    fn wait(&self, request: &Request, limit: Duration, abort: &AbortSignal) -> Waited {
        let deadline = self.now_ms() + ms_of(limit);
        loop {
            if request.is_answered() {
                return Waited::Answered;
            }
            if abort.is_aborted() {
                return Waited::Aborted;
            }
            self.park_if_frozen();
            if !self.step(deadline) {
                return if request.is_answered() {
                    Waited::Answered
                } else if abort.is_aborted() {
                    Waited::Aborted
                } else {
                    Waited::TimedOut
                };
            }
        }
    }

    fn spawn(&self, task: Box<dyn FnOnce() + Send>) {
        self.st().running += 1;
        let world = self.clone();
        let spawned = std::thread::Builder::new()
            .name("world-request".into())
            .spawn(move || {
                ON_REQUEST_THREAD.with(|c| c.set(true));
                let _done = Done(world);
                task();
            });
        if spawned.is_err() {
            let mut st = self.st();
            st.running = st.running.saturating_sub(1);
        }
        self.quiesce();
    }
}
