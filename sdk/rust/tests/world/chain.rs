//! The chain under test: LiteSVM with the program, the clock, parties and the client builder.

use std::collections::HashMap;
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use litesvm::types::TransactionResult;
use litesvm::LiteSVM;
use solana_account::Account;
use solana_address::Address;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;
use sudoku_bounty_sdk::litesvm::{LiteSvmScheduler, LiteSvmTransport};
use sudoku_bounty_sdk::{
    AbortSignal, Aborted, ClientBuilder, Scheduler, SolutionStore, SudokuBountyClient, Transport,
};

use super::recording::Recording;

// ---------------------------------------------------------------------------------------------
// Constants of spec 5.2 and the clock every test starts from
// ---------------------------------------------------------------------------------------------

pub const GAP: i64 = 60;
pub const MIN_COMMIT_WINDOW: i64 = 60;
pub const MIN_REVEAL_WINDOW: i64 = 3_600;
pub const MAX_SCHEDULE: i64 = 365 * 86_400;
pub const BOUNTY_LEN: usize = 536;
pub const SUBMISSION_LEN: usize = 112;
/// The base fee of one signature.
pub const FEE_PER_SIGNATURE: u64 = 5_000;

/// The clock's `unix_timestamp` at the start of every test.
pub const NOW: i64 = 1_700_000_000;
/// The clock's slot at the start of every test.
pub const SLOT: u64 = 1_000;

/// How long commits stay open and reveals stay open, in the default schedule of a test.
pub const COMMIT_FOR: u64 = 1_000;
pub const REVEAL_FOR: u64 = 7_200;

pub const SOL: u64 = 1_000_000_000;
/// The prize of one winner of a SOL bounty.
pub const SOL_PRIZE: u64 = 5_000_000;
/// The prize of one winner of a token bounty, in base units.
pub const TOKEN_PRIZE: u64 = 1_000;
pub const DECIMALS: u8 = 6;
/// What the creator holds of a token at the start.
pub const CREATOR_TOKENS: u64 = 1_000_000_000;

pub const TOKEN_PROGRAM: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
pub const TOKEN_2022_PROGRAM: &str = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
pub const ATA_PROGRAM: &str = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
pub const COMPUTE_BUDGET_PROGRAM: &str = "ComputeBudget111111111111111111111111111111";
pub const CLOCK_SYSVAR: &str = "SysvarC1ock11111111111111111111111111111111";

pub fn addr(s: &str) -> Address {
    Address::from_str(s).expect("a valid base58 address")
}
pub fn program_id() -> Address {
    sudoku_bounty_sdk::PROGRAM_ID
}
pub fn system_program() -> Address {
    Address::default()
}
pub fn token_program() -> Address {
    addr(TOKEN_PROGRAM)
}
pub fn token_2022_program() -> Address {
    addr(TOKEN_2022_PROGRAM)
}
pub fn ata_program() -> Address {
    addr(ATA_PROGRAM)
}
pub fn compute_budget_program() -> Address {
    addr(COMPUTE_BUDGET_PROGRAM)
}

/// Seeds `["bounty", creator, id as u64 little-endian]` (spec 5.1).
pub fn bounty_pda(creator: &Address, id: u64) -> (Address, u8) {
    Address::find_program_address(
        &[b"bounty", creator.as_ref(), &id.to_le_bytes()],
        &program_id(),
    )
}

/// Seeds `["submission", bounty, solver]` (spec 5.1).
pub fn submission_pda(bounty: &Address, solver: &Address) -> (Address, u8) {
    Address::find_program_address(
        &[b"submission", bounty.as_ref(), solver.as_ref()],
        &program_id(),
    )
}

/// Seeds `["winner", bounty, solver]` (spec 15.10).
pub fn winner_pda(bounty: &Address, solver: &Address) -> (Address, u8) {
    Address::find_program_address(
        &[b"winner", bounty.as_ref(), solver.as_ref()],
        &program_id(),
    )
}

/// The associated token account of `owner` for `mint` under `token_program`.
pub fn ata(owner: &Address, token_program: &Address, mint: &Address) -> Address {
    ata_with_bump(owner, token_program, mint).0
}

pub fn ata_with_bump(owner: &Address, token_program: &Address, mint: &Address) -> (Address, u8) {
    Address::find_program_address(
        &[owner.as_ref(), token_program.as_ref(), mint.as_ref()],
        &ata_program(),
    )
}

/// The commitment of spec 5.5.
pub fn commitment(bounty: &Address, solver: &Address, solution: &[u8]) -> [u8; 32] {
    solana_sha256_hasher::hashv(&[
        b"sudoku-bounty/commit/v1",
        bounty.as_ref(),
        solver.as_ref(),
        solution,
    ])
    .to_bytes()
}

// ---------------------------------------------------------------------------------------------
// Parties
// ---------------------------------------------------------------------------------------------

/// A keypair with a name that shows up in failure messages.
pub struct Party {
    pub name: String,
    pub keypair: Keypair,
    pub address: Address,
}

impl Party {
    pub fn signer(&self) -> Arc<dyn Signer + Send + Sync> {
        Arc::new(self.keypair.insecure_clone())
    }
}

// ---------------------------------------------------------------------------------------------
// The scheduler
// ---------------------------------------------------------------------------------------------

/// Waits on LiteSVM's own scheduler and, when switched on, lets the chain's unix time pass by the
/// time slept. Switched off, as it starts, the clock stays where a test put it. A call that sleeps
/// without end is ended with `Aborted` after a bound, so a missing wake-up fails a test rather than
/// hangs it.
pub struct ClockScheduler {
    svm: Arc<Mutex<LiteSVM>>,
    inner: LiteSvmScheduler,
    moves_time: Mutex<bool>,
    sleeps: AtomicU64,
    spawned: Mutex<Vec<Arc<Spawned>>>,
}

/// One request the SDK put on a thread of its own.
struct Spawned {
    at: Instant,
    done: AtomicBool,
}

/// Marks a request as done when its thread ends, also when the request panics.
struct Finish(Arc<Spawned>);

impl Drop for Finish {
    fn drop(&mut self) {
        self.0.done.store(true, Ordering::SeqCst);
    }
}

/// How long, in real time, a sleep waits for one request that has not answered. A request that
/// is held on purpose does not make a test slower than this, once.
const REQUEST_GRACE: Duration = Duration::from_millis(250);

const MAX_SLEEPS: u64 = 50_000;

impl ClockScheduler {
    pub fn new(svm: Arc<Mutex<LiteSVM>>) -> Self {
        Self {
            inner: LiteSvmScheduler::new(svm.clone()),
            svm,
            moves_time: Mutex::new(false),
            sleeps: AtomicU64::new(0),
            spawned: Mutex::new(Vec::new()),
        }
    }

    /// The pause of a real scheduler is long enough for the requests already sent to reach the
    /// transport; here it takes no time, so a sleep waits for them instead (real time, at most
    /// `REQUEST_GRACE` for each request, counted from the moment it was spawned). Without it, a
    /// thread that starts late would be seen after the look that follows the sleep.
    fn let_requests_reach_the_transport(&self) {
        loop {
            let waiting = {
                let mut spawned = lock(&self.spawned);
                spawned.retain(|s| !s.done.load(Ordering::SeqCst));
                spawned.iter().any(|s| s.at.elapsed() < REQUEST_GRACE)
            };
            if !waiting {
                return;
            }
            std::thread::sleep(Duration::from_micros(100));
        }
    }

    pub fn set_moves_time(&self, on: bool) {
        *lock(&self.moves_time) = on;
    }

    pub fn sleeps(&self) -> u64 {
        self.sleeps.load(Ordering::SeqCst)
    }
}

impl Scheduler for ClockScheduler {
    fn sleep(&self, duration: Duration, abort: &AbortSignal) -> Result<(), Aborted> {
        if self.sleeps.fetch_add(1, Ordering::SeqCst) >= MAX_SLEEPS {
            return Err(Aborted);
        }
        self.let_requests_reach_the_transport();
        self.inner.sleep(duration, abort)?;
        if *lock(&self.moves_time) {
            let mut svm = lock(&self.svm);
            let mut clock = svm.get_sysvar::<solana_clock::Clock>();
            clock.unix_timestamp += i64::try_from(duration.as_secs()).unwrap_or(i64::MAX);
            svm.set_sysvar(&clock);
        }
        Ok(())
    }

    fn spawn(&self, task: Box<dyn FnOnce() + Send>) {
        let spawned = Arc::new(Spawned {
            at: Instant::now(),
            done: AtomicBool::new(false),
        });
        lock(&self.spawned).push(spawned.clone());
        let finish = Finish(spawned.clone());
        let started = std::thread::Builder::new()
            .name("sudoku-bounty".into())
            .spawn(move || {
                let _finish = finish;
                task();
            });
        if started.is_err() {
            spawned.done.store(true, Ordering::SeqCst);
        }
    }
}

pub fn lock<T: ?Sized>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

// ---------------------------------------------------------------------------------------------
// The world
// ---------------------------------------------------------------------------------------------

fn elf() -> Vec<u8> {
    let dir = std::env::var("SBF_OUT_DIR").unwrap_or_else(|_| {
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy").to_string()
    });
    let path = format!("{dir}/sudoku_bounty.so");
    std::fs::read(&path).unwrap_or_else(|e| {
        panic!(
            "cannot read {path}: {e}. Build the program first: \
             cargo build-sbf --manifest-path program/Cargo.toml --tools-version v1.57"
        )
    })
}

/// The build with `devnet-test-keys`, the only one that has a key for a proof scheme (spec 15.2).
fn devnet_elf() -> Vec<u8> {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../target/deploy-devnet/sudoku_bounty.so"
    );
    std::fs::read(path).unwrap_or_else(|e| {
        panic!(
            "cannot read {path}: {e}. Build it first: cargo build-sbf --manifest-path \
             program/Cargo.toml --tools-version v1.57 --features devnet-test-keys \
             --sbf-out-dir target/deploy-devnet"
        )
    })
}

/// LiteSVM with the program and the real token programs, the transport and scheduler over it, and
/// the names of the addresses a test cares about.
pub struct World {
    pub svm: Arc<Mutex<LiteSVM>>,
    // Built on first use, so the fixtures can be checked without the SDK's transport.
    recording: OnceLock<Arc<Recording>>,
    scheduler: OnceLock<Arc<ClockScheduler>>,
    names: Mutex<HashMap<Address, String>>,
}

impl Default for World {
    fn default() -> Self {
        Self::new()
    }
}

impl World {
    pub fn new() -> Self {
        Self::with_elf(&elf(), true)
    }

    /// The world over the devnet build, which has the keys of the proof schemes.
    pub fn devnet() -> Self {
        // A held transaction that lands late carries a blockhash that is no longer the newest.
        Self::with_elf(&devnet_elf(), false)
    }

    fn with_elf(elf: &[u8], blockhash_check: bool) -> Self {
        let mut svm = LiteSVM::new().with_blockhash_check(blockhash_check);
        svm.add_program(program_id(), elf)
            .expect("load the program");
        let mut clock = svm.get_sysvar::<solana_clock::Clock>();
        clock.slot = SLOT;
        clock.unix_timestamp = NOW;
        svm.set_sysvar(&clock);
        Self {
            svm: Arc::new(Mutex::new(svm)),
            recording: OnceLock::new(),
            scheduler: OnceLock::new(),
            names: Mutex::new(HashMap::new()),
        }
    }

    /// The transport the clients use, which records what they send.
    pub fn recording(&self) -> &Arc<Recording> {
        self.recording.get_or_init(|| {
            let transport: Arc<dyn Transport> = Arc::new(LiteSvmTransport::new(self.svm.clone()));
            Arc::new(Recording::new(transport, self.svm.clone()))
        })
    }

    pub fn scheduler(&self) -> &Arc<ClockScheduler> {
        self.scheduler
            .get_or_init(|| Arc::new(ClockScheduler::new(self.svm.clone())))
    }

    // ---- clock ----

    pub fn unix(&self) -> i64 {
        lock(&self.svm)
            .get_sysvar::<solana_clock::Clock>()
            .unix_timestamp
    }

    pub fn slot(&self) -> u64 {
        lock(&self.svm).get_sysvar::<solana_clock::Clock>().slot
    }

    pub fn set_clock(&self, slot: u64, unix: i64) {
        let mut svm = lock(&self.svm);
        let mut clock = svm.get_sysvar::<solana_clock::Clock>();
        clock.slot = slot;
        clock.unix_timestamp = unix;
        svm.set_sysvar(&clock);
    }

    /// Moves the clock to `unix` and the slot on by 25, so that two bounties made at different
    /// times differ in `created_slot`.
    pub fn warp_to(&self, unix: i64) {
        assert!(unix >= self.unix(), "the clock never goes back");
        self.set_clock(self.slot() + 25, unix);
    }

    pub fn advance(&self, seconds: i64) {
        self.warp_to(self.unix() + seconds);
    }

    // ---- accounts ----

    pub fn rent(&self, len: usize) -> u64 {
        lock(&self.svm).minimum_balance_for_rent_exemption(len)
    }

    pub fn balance(&self, address: &Address) -> u64 {
        lock(&self.svm).get_balance(address).unwrap_or(0)
    }

    pub fn account(&self, address: &Address) -> Option<Account> {
        lock(&self.svm)
            .get_account(address)
            .filter(|a| a.lamports > 0 || !a.data.is_empty())
    }

    /// Whether an account with data is at `address`; a closed one has none.
    pub fn exists(&self, address: &Address) -> bool {
        self.account(address).is_some_and(|a| !a.data.is_empty())
    }

    pub fn data(&self, address: &Address) -> Vec<u8> {
        self.account(address)
            .unwrap_or_else(|| panic!("{} does not exist", self.name(address)))
            .data
    }

    pub fn put(&self, address: &Address, account: Account) {
        lock(&self.svm)
            .set_account(*address, account)
            .expect("set_account");
    }

    pub fn put_lamports(&self, address: &Address, lamports: u64) {
        self.put(
            address,
            Account {
                lamports,
                data: vec![],
                owner: system_program(),
                executable: false,
                rent_epoch: 0,
            },
        );
    }

    // ---- names ----

    pub fn label(&self, address: &Address, name: &str) {
        lock(&self.names).insert(*address, name.to_string());
    }

    pub fn name(&self, address: &Address) -> String {
        lock(&self.names)
            .get(address)
            .cloned()
            .unwrap_or_else(|| address.to_string())
    }

    pub fn party(&self, name: &str, lamports: u64) -> Party {
        self.party_from(Keypair::new(), name, lamports)
    }

    pub fn party_from(&self, keypair: Keypair, name: &str, lamports: u64) -> Party {
        let address = keypair.pubkey();
        if lamports > 0 {
            lock(&self.svm)
                .airdrop(&address, lamports)
                .expect("airdrop");
        }
        self.label(&address, name);
        Party {
            name: name.to_string(),
            keypair,
            address,
        }
    }

    // ---- direct transactions, for set-up that the SDK is not under test for ----

    pub fn send_raw(
        &self,
        payer: &Party,
        ixs: &[Instruction],
        extra_signers: &[&Party],
    ) -> TransactionResult {
        let mut signers: Vec<&Keypair> = vec![&payer.keypair];
        signers.extend(extra_signers.iter().map(|p| &p.keypair));
        let mut svm = lock(&self.svm);
        let tx = Transaction::new_signed_with_payer(
            ixs,
            Some(&payer.address),
            &signers,
            svm.latest_blockhash(),
        );
        let result = svm.send_transaction(tx);
        svm.expire_blockhash();
        result
    }

    pub fn send_raw_ok(&self, payer: &Party, ixs: &[Instruction], extra_signers: &[&Party]) {
        if let Err(f) = self.send_raw(payer, ixs, extra_signers) {
            panic!("transaction failed: {:?}\n{}", f.err, f.meta.pretty_logs());
        }
    }

    // ---- clients ----

    /// A builder over this world's transport and scheduler, with a short poll interval.
    pub fn builder(&self) -> ClientBuilder {
        let transport: Arc<dyn Transport> = self.recording().clone();
        let scheduler: Arc<dyn Scheduler> = self.scheduler().clone();
        SudokuBountyClient::builder()
            .transport(transport)
            .scheduler(scheduler)
            .poll_interval(Duration::from_millis(1))
    }

    /// A client with `wallet` as its wallet and its own memory store.
    pub fn client(&self, wallet: &Party) -> SudokuBountyClient {
        self.builder()
            .wallet(wallet.signer())
            .build()
            .expect("a client over the test transport")
    }

    pub fn client_with(
        &self,
        wallet: Option<&Party>,
        fee_payer: Option<&Party>,
        store: Option<Arc<dyn SolutionStore>>,
    ) -> SudokuBountyClient {
        let mut b = self.builder();
        if let Some(w) = wallet {
            b = b.wallet(w.signer());
        }
        if let Some(p) = fee_payer {
            b = b.fee_payer(p.signer());
        }
        if let Some(s) = store {
            b = b.store(s);
        }
        b.build().expect("a client over the test transport")
    }
}
