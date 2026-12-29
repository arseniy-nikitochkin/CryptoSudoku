//! A scenario on the fake world: a bounty, its two parties, a store and a client, and the helpers
//! that run a call under a watchdog and check the rules that hold in every test.

#![allow(dead_code)]

use std::panic::{catch_unwind, resume_unwind, AssertUnwindSafe};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::ThreadId;
use std::time::Duration;

use solana_address::Address;
use solana_keypair::Keypair;
use solana_signature::Signature;
use solana_signer::{Signer, SignerError};
use sudoku_bounty_sdk::*;

use crate::chain::*;
use crate::world::*;

/// Real time a call may take before the test gives up on it.
const CALL_LIMIT: Duration = Duration::from_secs(15);

// ------------------------------------------------------------------------------- signers

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SignMode {
    Ok,
    /// `try_sign_message` fails.
    Refuse,
    /// Signs other bytes than the message.
    WrongBytes,
    /// `try_pubkey` fails.
    NoAddress,
}

pub struct TestSigner {
    key: Keypair,
    name: &'static str,
    world: World,
    mode: Mutex<SignMode>,
}

impl TestSigner {
    pub fn new(name: &'static str, world: &World) -> Arc<Self> {
        Arc::new(Self {
            key: Keypair::new(),
            name,
            world: world.clone(),
            mode: Mutex::new(SignMode::Ok),
        })
    }

    pub fn address(&self) -> Address {
        Signer::pubkey(&self.key)
    }

    pub fn set_mode(&self, mode: SignMode) {
        *self.mode.lock().unwrap_or_else(PoisonError::into_inner) = mode;
    }

    fn mode(&self) -> SignMode {
        *self.mode.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Signer for TestSigner {
    fn try_pubkey(&self) -> Result<Address, SignerError> {
        match self.mode() {
            SignMode::NoAddress => Err(SignerError::NoDeviceFound),
            _ => Ok(self.address()),
        }
    }

    fn try_sign_message(&self, message: &[u8]) -> Result<Signature, SignerError> {
        match self.mode() {
            SignMode::Refuse => {
                self.world
                    .log_line(format!("{} refuses to sign", self.name));
                Err(SignerError::UserCancel("declined".into()))
            }
            SignMode::WrongBytes => {
                let mut other = message.to_vec();
                other.push(0);
                self.world
                    .log_line(format!("{} signs other bytes", self.name));
                Ok(Signer::sign_message(&self.key, &other))
            }
            _ => {
                let signature = Signer::sign_message(&self.key, message);
                self.world
                    .log_line(format!("{} signs {signature}", self.name));
                Ok(signature)
            }
        }
    }

    fn is_interactive(&self) -> bool {
        false
    }
}

// --------------------------------------------------------------------------------- store

#[derive(Default)]
pub struct StoreFaults {
    /// A call into the store panics, as a caller's own store may.
    pub panic_put: bool,
    pub panic_pending: bool,
    pub put: bool,
    pub pending: bool,
    pub read: bool,
}

/// A store that logs into the world's log and can refuse.
pub struct SpyStore {
    pub inner: Arc<dyn SolutionStore>,
    world: World,
    pub faults: Mutex<StoreFaults>,
    /// Every commit recorded before it was sent, in order.
    pub recorded: Mutex<Vec<SignedAttempt>>,
}

impl SpyStore {
    pub fn new(inner: Arc<dyn SolutionStore>, world: &World) -> Arc<Self> {
        Arc::new(Self {
            inner,
            world: world.clone(),
            faults: Mutex::new(StoreFaults::default()),
            recorded: Mutex::new(Vec::new()),
        })
    }

    fn refuse(
        &self,
        pick: impl Fn(&StoreFaults) -> bool,
        op: StoreOperation,
    ) -> Result<(), StoreError> {
        let faults = self.faults.lock().unwrap_or_else(PoisonError::into_inner);
        if pick(&faults) {
            Err(StoreError {
                operation: op,
                message: "the disk is full".into(),
            })
        } else {
            Ok(())
        }
    }
}

impl SolutionStore for SpyStore {
    fn kind(&self) -> StoreKind {
        self.inner.kind()
    }

    fn put(&self, entry: &StoredSolution) -> Result<bool, StoreError> {
        self.world.log_line("store put");
        if self
            .faults
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .panic_put
        {
            panic!("the store panics in put");
        }
        self.refuse(|f| f.put, StoreOperation::Write)?;
        self.inner.put(entry)
    }

    fn get(&self, id: &SolutionId) -> Result<Option<StoredSolution>, StoreError> {
        self.refuse(|f| f.read, StoreOperation::Read)?;
        self.inner.get(id)
    }

    fn list(&self, filter: &SolutionFilter) -> Result<Vec<StoredSolution>, StoreError> {
        self.refuse(|f| f.read, StoreOperation::Read)?;
        self.inner.list(filter)
    }

    fn add_pending(&self, id: &SolutionId, attempt: &SignedAttempt) -> Result<(), StoreError> {
        self.world
            .log_line(format!("store records pending {}", attempt.signature));
        if self
            .faults
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .panic_pending
        {
            panic!("the store panics in add_pending");
        }
        self.refuse(|f| f.pending, StoreOperation::Pending)?;
        self.recorded
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(*attempt);
        self.inner.add_pending(id, attempt)
    }

    fn clear_pending(
        &self,
        id: &SolutionId,
        signatures: &[Signature],
        landed_slot: Option<u64>,
    ) -> Result<(), StoreError> {
        self.world.log_line(format!(
            "store clears pending {signatures:?} landed_slot {landed_slot:?}"
        ));
        self.inner.clear_pending(id, signatures, landed_slot)
    }

    fn delete(&self, id: &SolutionId) -> Result<(), StoreError> {
        self.world.log_line("store delete");
        self.inner.delete(id)
    }
}

// ----------------------------------------------------------------------------- progress

#[derive(Clone, Default)]
pub struct Recorder {
    items: Arc<Mutex<Vec<(ThreadId, Progress)>>>,
}

impl Recorder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn callback(&self) -> ProgressCallback {
        let items = self.items.clone();
        Arc::new(move |p: &Progress| {
            items
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push((std::thread::current().id(), p.clone()));
        })
    }

    pub fn options(&self) -> ActionOptions {
        ActionOptions {
            on_progress: Some(self.callback()),
            ..ActionOptions::default()
        }
    }

    pub fn all(&self) -> Vec<Progress> {
        self.items
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .map(|(_, p)| p.clone())
            .collect()
    }

    pub fn threads(&self) -> Vec<ThreadId> {
        self.items
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .map(|(t, _)| *t)
            .collect()
    }

    /// One line per report, for a failure message.
    pub fn text(&self) -> String {
        self.all()
            .iter()
            .map(|p| format!("{p:?}"))
            .collect::<Vec<_>>()
            .join("\n")
    }
}

// ---------------------------------------------------------------------------------- env

/// A call that was started with `Env::start`.
pub struct Running<T> {
    rx: mpsc::Receiver<std::thread::Result<T>>,
}

impl<T> Running<T> {
    pub fn join(self, env: &Env) -> T {
        match self.rx.recv_timeout(CALL_LIMIT) {
            Ok(Ok(value)) => value,
            Ok(Err(panic)) => resume_unwind(panic),
            Err(_) => panic!(
                "the call did not end within {CALL_LIMIT:?} of real time.\nWorld log:\n{}",
                env.world.log_text()
            ),
        }
    }
}

#[derive(Clone)]
pub struct Opts {
    /// Seconds from the chain's clock to `commit_deadline`; negative once commits are closed.
    pub commit_in: i64,
    pub reveal_window: i64,
    pub max_winners: u8,
    pub winners: Vec<u32>,
    pub claimed: u8,
    pub commit_count: u32,
    pub prize: u64,
    pub box_side: u8,
    pub cells: Vec<u8>,
    /// A Submission of the solver on the bounty: its sequence number and whether it is verified.
    pub submission: Option<(u32, bool)>,
    /// Whether the solution of that Submission is in the store.
    pub stored: bool,
    pub submission_lamports: u64,
    pub no_bounty: bool,
}

impl Default for Opts {
    fn default() -> Self {
        Self {
            commit_in: 3_600,
            reveal_window: 3_600,
            max_winners: 2,
            winners: Vec::new(),
            claimed: 0,
            commit_count: 0,
            prize: 1_000_000,
            box_side: 2,
            cells: GIVENS.to_vec(),
            submission: None,
            stored: true,
            submission_lamports: 1_500_000,
            no_bounty: false,
        }
    }
}

pub struct Env {
    pub world: World,
    pub solver: Arc<TestSigner>,
    pub creator: Arc<TestSigner>,
    pub payer: Arc<TestSigner>,
    pub spec: BountySpec,
    pub bounty: Address,
    pub submission: Address,
    pub store: Arc<SpyStore>,
    pub commit_deadline: i64,
    pub reveal_deadline: i64,
    /// When reveals open, in unix seconds.
    pub opens_at: i64,
    pub commitment: [u8; 32],
    pub created_slot: u64,
}

impl Env {
    pub fn with(opts: Opts) -> Env {
        let world = World::new();
        let solver = TestSigner::new("solver", &world);
        let creator = TestSigner::new("creator", &world);
        let payer = TestSigner::new("payer", &world);
        for s in [&solver, &creator, &payer] {
            world.put_system_account(s.address(), 100_000_000_000);
        }
        let now = world.now_unix();
        let commit_deadline = now + opts.commit_in;
        let reveal_deadline = commit_deadline + GAP + opts.reveal_window;
        let mut spec = BountySpec::new(creator.address(), commit_deadline, reveal_deadline);
        spec.max_winners = opts.max_winners;
        spec.winners = opts.winners.clone();
        spec.claimed = opts.claimed;
        spec.commit_count = opts.commit_count;
        spec.prize = opts.prize;
        spec.box_side = opts.box_side;
        spec.cells = opts.cells.clone();
        let bounty = spec.address();
        if !opts.no_bounty {
            world.put_bounty(&spec);
        }
        let store = SpyStore::new(Arc::new(MemorySolutionStore::new()), &world);
        let solution: &[u8] = if opts.box_side == 3 {
            &SOLUTION_9
        } else {
            &SOLUTION_A
        };
        let commitment = commitment_of(&bounty, &solver.address(), solution);
        let submission = submission_address(&bounty, &solver.address());
        if let Some((seq, verified)) = opts.submission {
            let mut sub = SubmissionSpec::new(bounty, solver.address(), commitment, seq);
            sub.verified = verified;
            sub.bounty_created_slot = spec.created_slot;
            sub.lamports = opts.submission_lamports;
            world.put_submission(&sub);
            if opts.stored {
                let entry = StoredSolution {
                    id: SolutionId {
                        bounty,
                        solver: solver.address(),
                        created_slot: spec.created_slot,
                        commitment,
                    },
                    solution: solution.to_vec(),
                    pending: Vec::new(),
                    landed_slot: None,
                };
                assert!(
                    store.inner.put(&entry).is_ok(),
                    "the memory store takes an entry"
                );
            }
        }
        Env {
            world,
            solver,
            creator,
            payer,
            created_slot: spec.created_slot,
            spec,
            bounty,
            submission,
            store,
            commit_deadline,
            reveal_deadline,
            opens_at: commit_deadline + GAP,
            commitment,
        }
    }

    /// Commits are open for an hour, and the solver has no Submission.
    pub fn commit_phase() -> Env {
        Env::with(Opts::default())
    }

    /// Reveals are open, and the solver has a Committed Submission with sequence number 0 and its
    /// stored solution.
    pub fn reveal_phase() -> Env {
        Env::with(Opts {
            commit_in: -100,
            submission: Some((0, false)),
            ..Opts::default()
        })
    }

    /// Reveals open `opens_in` seconds from now.
    pub fn reveal_opens_in(opens_in: i64) -> Env {
        Env::with(Opts {
            commit_in: opens_in - GAP,
            submission: Some((0, false)),
            ..Opts::default()
        })
    }

    /// The solver won with sequence number 0, and is not paid: a claim can run.
    pub fn claim_phase() -> Env {
        Env::with(Opts {
            commit_in: -4_000,
            winners: vec![0],
            submission: Some((0, true)),
            stored: false,
            ..Opts::default()
        })
    }

    /// The solver has a Committed Submission, and the bounty is gone.
    pub fn recover_phase() -> Env {
        let env = Env::with(Opts {
            submission: Some((0, false)),
            stored: false,
            ..Opts::default()
        });
        env.world.remove_account(env.bounty);
        env
    }

    /// The creator can close: reveals have closed.
    pub fn close_phase() -> Env {
        Env::with(Opts {
            commit_in: -10_000,
            reveal_window: 100,
            ..Opts::default()
        })
    }

    pub fn builder(&self) -> ClientBuilder {
        SudokuBountyClient::builder()
            .transport(self.world.transport())
            .scheduler(self.world.scheduler())
            .wallet(self.solver.clone())
            .store(self.store.clone())
            .poll_interval(Duration::from_secs(1))
    }

    pub fn client(&self) -> SudokuBountyClient {
        self.builder().build().expect("the client builds")
    }

    /// A client of the creator.
    pub fn creator_client(&self) -> SudokuBountyClient {
        self.builder()
            .wallet(self.creator.clone())
            .build()
            .expect("the client builds")
    }

    /// A client with another store, as a new process would have.
    pub fn client_with_store(&self, store: Arc<dyn SolutionStore>) -> SudokuBountyClient {
        self.builder()
            .store(store)
            .build()
            .expect("the client builds")
    }

    pub fn solution_id(&self, solution: &[u8]) -> SolutionId {
        SolutionId {
            bounty: self.bounty,
            solver: self.solver.address(),
            created_slot: self.created_slot,
            commitment: commitment_of(&self.bounty, &self.solver.address(), solution),
        }
    }

    pub fn commitment_of(&self, solution: &[u8]) -> [u8; 32] {
        commitment_of(&self.bounty, &self.solver.address(), solution)
    }

    /// The stored entry of the solver for a solution, if any.
    pub fn entry(&self, solution: &[u8]) -> Option<StoredSolution> {
        self.store
            .inner
            .get(&self.solution_id(solution))
            .ok()
            .flatten()
    }

    /// Runs one call of the client on a thread of its own, under a watchdog, and checks the rules
    /// that hold for every call.
    pub fn run<T, F>(&self, client: &SudokuBountyClient, f: F) -> T
    where
        F: FnOnce(&SudokuBountyClient) -> T + Send + 'static,
        T: Send + 'static,
    {
        let c = client.clone();
        self.run_fn(move || f(&c))
    }

    /// Starts a call that runs while the test goes on, as another thread's would.
    pub fn start<T, F>(&self, client: &SudokuBountyClient, f: F) -> Running<T>
    where
        F: FnOnce(&SudokuBountyClient) -> T + Send + 'static,
        T: Send + 'static,
    {
        let (tx, rx) = mpsc::channel();
        let c = client.clone();
        std::thread::Builder::new()
            .name("test-call-background".into())
            .spawn(move || {
                let r = catch_unwind(AssertUnwindSafe(|| f(&c)));
                let _ = tx.send(r);
            })
            .expect("a thread for the call");
        Running { rx }
    }

    pub fn run_fn<T, F>(&self, f: F) -> T
    where
        F: FnOnce() -> T + Send + 'static,
        T: Send + 'static,
    {
        let reads_from = self.world.reads().len();
        let (tx, rx) = mpsc::channel();
        std::thread::Builder::new()
            .name("test-call".into())
            .spawn(move || {
                let r = catch_unwind(AssertUnwindSafe(f));
                let _ = tx.send(r);
            })
            .expect("a thread for the call");
        match rx.recv_timeout(CALL_LIMIT) {
            Ok(Ok(value)) => {
                self.check_call(reads_from);
                value
            }
            Ok(Err(panic)) => resume_unwind(panic),
            Err(_) => panic!(
                "the call did not end within {CALL_LIMIT:?} of real time.\nWorld log:\n{}",
                self.world.log_text()
            ),
        }
    }

    /// Old answers (7.2): within a call, every account read and every simulation asks for an
    /// answer at or after the highest slot already seen at that commitment or a stronger one.
    fn check_call(&self, reads_from: usize) {
        enum Event {
            Read(Box<ReadRec>),
            Send(Box<SentTx>),
        }
        let first_seq = self
            .world
            .reads()
            .get(reads_from)
            .map(|r| r.seq)
            .unwrap_or(u64::MAX);
        let mut events: Vec<(u64, Event)> = self
            .world
            .reads()
            .into_iter()
            .skip(reads_from)
            .map(|r| (r.seq, Event::Read(Box::new(r))))
            .collect();
        events.extend(
            self.world
                .sent()
                .into_iter()
                .filter(|s| s.seq >= first_seq && s.simulate)
                .map(|s| (s.seq, Event::Send(Box::new(s)))),
        );
        events.sort_by_key(|(seq, _)| *seq);
        let mut seen: Vec<(Commitment, u64)> = Vec::new();
        let mut problems = Vec::new();
        for (_, event) in events {
            match event {
                Event::Read(r) => {
                    let required = seen
                        .iter()
                        .filter(|(c, _)| *c >= r.commitment)
                        .map(|(_, s)| *s)
                        .max()
                        .unwrap_or(0);
                    if required > 0 && r.min_context_slot.is_none_or(|m| m < required) {
                        problems.push(format!(
                            "read of {:?} at {:?} at {} ms asked for min_context_slot {:?}, but a \
                             slot of {required} had been seen at that commitment or a stronger one",
                            r.addresses, r.commitment, r.at_ms, r.min_context_slot
                        ));
                    }
                    if r.context_slot >= r.min_context_slot.unwrap_or(0) {
                        seen.push((r.commitment, r.context_slot));
                    }
                }
                Event::Send(s) => {
                    let required = seen
                        .iter()
                        .filter(|(c, _)| *c >= Commitment::Confirmed)
                        .map(|(_, s)| *s)
                        .max()
                        .unwrap_or(0);
                    if required > 0 && s.min_context_slot.is_none_or(|m| m < required) {
                        problems.push(format!(
                            "the simulation of {} at {} ms asked for min_context_slot {:?}, but a \
                             slot of {required} had been seen at confirmed or finalized",
                            s.signature, s.at_ms, s.min_context_slot
                        ));
                    }
                }
            }
        }
        assert!(
            problems.is_empty(),
            "old answers (spec 7.2):\n{}\nWorld log:\n{}",
            problems.join("\n"),
            self.world.log_text()
        );
    }

    pub fn ok<T: std::fmt::Debug>(&self, result: Result<T>) -> T {
        match result {
            Ok(value) => value,
            Err(e) => panic!(
                "expected success, got {e:?}\nWorld log:\n{}",
                self.world.log_text()
            ),
        }
    }

    pub fn err<T: std::fmt::Debug>(&self, result: Result<T>) -> Error {
        match result {
            Err(e) => e,
            Ok(v) => panic!(
                "expected an error, got Ok({v:?})\nWorld log:\n{}",
                self.world.log_text()
            ),
        }
    }

    /// Fails the test with the world's log.
    pub fn fail(&self, what: impl std::fmt::Display) -> ! {
        panic!("{what}\nWorld log:\n{}", self.world.log_text())
    }

    // ------------------------------------------------------------------------- shortcuts

    pub fn commit(&self, client: &SudokuBountyClient, solution: &[u8]) -> Result<CommitResult> {
        let (bounty, solution) = (self.bounty, solution.to_vec());
        self.run(client, move |c| c.commit(&bounty, &solution))
    }

    pub fn commit_with(
        &self,
        client: &SudokuBountyClient,
        solution: &[u8],
        replace: Replace,
        options: ActionOptions,
    ) -> Result<CommitResult> {
        let (bounty, solution) = (self.bounty, solution.to_vec());
        self.run(client, move |c| {
            let mut input = Commit::new(bounty, &solution);
            input.replace = replace;
            c.commit_with(input, &options)
        })
    }

    pub fn reveal(&self, client: &SudokuBountyClient) -> Result<RevealResult> {
        let bounty = self.bounty;
        self.run(client, move |c| c.reveal(&bounty))
    }

    pub fn reveal_with(
        &self,
        client: &SudokuBountyClient,
        options: ActionOptions,
    ) -> Result<RevealResult> {
        let bounty = self.bounty;
        self.run(client, move |c| {
            c.reveal_with(Reveal::new(bounty), &options)
        })
    }

    pub fn claim(&self, client: &SudokuBountyClient) -> Result<ClaimResult> {
        let bounty = self.bounty;
        self.run(client, move |c| c.claim(&bounty))
    }

    pub fn claim_with(
        &self,
        client: &SudokuBountyClient,
        options: ActionOptions,
    ) -> Result<ClaimResult> {
        let bounty = self.bounty;
        self.run(client, move |c| {
            c.claim_with(
                Claim {
                    bounty,
                    solver: None,
                },
                &options,
            )
        })
    }

    pub fn close(&self, client: &SudokuBountyClient) -> Result<CloseBountyResult> {
        let bounty = self.bounty;
        self.run(client, move |c| c.close_bounty(&bounty))
    }

    pub fn recover(&self, client: &SudokuBountyClient) -> Result<RecoverRentResult> {
        let bounty = self.bounty;
        self.run(client, move |c| c.recover_rent(&bounty))
    }
}

impl Drop for Env {
    fn drop(&mut self) {
        self.world.shutdown();
        if std::thread::panicking() || self.world.violations_allowed() {
            return;
        }
        let violations = self.world.violations();
        assert!(
            violations.is_empty(),
            "the SDK broke a rule of spec 7.2 or 7.3:\n{}\nWorld log:\n{}",
            violations.join("\n"),
            self.world.log_text()
        );
    }
}

// ---------------------------------------------------------------------------- an action table

/// The actions that are signed at most three times, with the fixture each needs.
#[derive(Clone, Copy, Debug)]
pub enum Limited {
    Create,
    Claim,
    Close,
    RecoverRent,
}

pub const LIMITED: [Limited; 4] = [
    Limited::Create,
    Limited::Claim,
    Limited::Close,
    Limited::RecoverRent,
];

pub struct LimitedRun {
    pub env: Env,
    pub client: SudokuBountyClient,
    run: Arc<dyn Fn(ActionOptions) -> Result<Vec<Signature>> + Send + Sync>,
}

pub fn create_input(id: Option<u64>) -> CreateBounty {
    CreateBounty {
        board: Board::from_cells(&GIVENS).expect("the givens are a board"),
        prize: Prize::Sol {
            per_winner: 1_000_000,
        },
        winners: 2,
        schedule: Schedule::Relative {
            commit_for: hours(24),
            reveal_for: hours(1),
        },
        id,
    }
}

impl Limited {
    pub fn setup(self) -> LimitedRun {
        let env = match self {
            Limited::Create => Env::with(Opts {
                no_bounty: true,
                ..Opts::default()
            }),
            Limited::Claim => Env::claim_phase(),
            Limited::Close => Env::close_phase(),
            Limited::RecoverRent => Env::recover_phase(),
        };
        let client = match self {
            Limited::Create | Limited::Close => env.creator_client(),
            _ => env.client(),
        };
        let bounty = env.bounty;
        let id = env.spec.id;
        let c = client.clone();
        let run: Arc<dyn Fn(ActionOptions) -> Result<Vec<Signature>> + Send + Sync> = match self {
            Limited::Create => Arc::new(move |o| {
                c.create_bounty_with(create_input(Some(id)), &o)
                    .map(|r| r.transaction.signatures)
            }),
            Limited::Claim => Arc::new(move |o| {
                c.claim_with(
                    Claim {
                        bounty,
                        solver: None,
                    },
                    &o,
                )
                .map(|r| r.transaction.signatures)
            }),
            Limited::Close => Arc::new(move |o| {
                c.close_bounty_with(&bounty, &o)
                    .map(|r| r.transaction.signatures)
            }),
            Limited::RecoverRent => Arc::new(move |o| {
                c.recover_rent_with(&bounty, &o)
                    .map(|r| r.transaction.signatures)
            }),
        };
        LimitedRun { env, client, run }
    }
}

impl LimitedRun {
    /// The signatures of the landed transaction, or the error.
    pub fn go(&self, options: ActionOptions) -> Result<Vec<Signature>> {
        let run = self.run.clone();
        self.env.run_fn(move || run(options))
    }
}
