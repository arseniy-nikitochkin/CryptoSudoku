//! The chain, the host and the fixtures the CLI tests share.
//!
//! Everything here is written from `docs/spec.md`: the account layouts of 5.1, the seeds, the
//! instruction numbers of 5.3, the commitment of 5.5 and the token programs' own byte layouts.

#![allow(dead_code, unused_imports)]

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use litesvm::LiteSVM;
use solana_account::Account;
use solana_address::Address;
use solana_keypair::Keypair;
use solana_signature::Signature;
use solana_signer::Signer;
use solana_transaction::Transaction;
use sudoku_bounty_cli::{run, Host, Streams};
use sudoku_bounty_sdk::litesvm::{LiteSvmScheduler, LiteSvmTransport};
use sudoku_bounty_sdk::{
    AbortSignal, Aborted, AccountFilter, AccountSnapshot, Commitment, FinalizedBlock,
    LatestBlockhash, Read, ReadError, ReadFailure, ReadOptions, Scheduler, SendError, SendOptions,
    SignatureStatus, SignatureStatuses, TransactionFailure, Transport, PROGRAM_ID,
};
use sudoku_bounty_sdk::{Request, Waited};

pub const NOW: i64 = 1_700_000_000;
pub const SLOT: u64 = 1_000;
pub const SOL: u64 = 1_000_000_000;
pub const BOUNTY_LEN: usize = 536;
pub const SUBMISSION_LEN: usize = 112;
pub const GAP: i64 = 60;
/// The prize of one winner in every default bounty: `0.005` SOL, or `5` tokens of 6 decimals.
pub const PRIZE: u64 = 5_000_000;
pub const DEVNET_HASH: &str = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
pub const MAINNET_HASH: &str = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

/// A genesis hash that is neither devnet's nor mainnet-beta's: a local validator's.
pub fn local_hash() -> String {
    Address::new_from_array([9; 32]).to_string()
}

pub fn addr(s: &str) -> Address {
    Address::from_str(s).expect("a base58 address")
}
pub fn token_program() -> Address {
    addr("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")
}
pub fn token_2022_program() -> Address {
    addr("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb")
}
pub fn ata_program() -> Address {
    addr("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL")
}
pub fn system_program() -> Address {
    Address::default()
}

pub fn lock<T: ?Sized>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn bounty_pda(creator: &Address, id: u64) -> Address {
    Address::find_program_address(
        &[b"bounty", creator.as_ref(), &id.to_le_bytes()],
        &PROGRAM_ID,
    )
    .0
}
pub fn submission_pda(bounty: &Address, solver: &Address) -> Address {
    Address::find_program_address(
        &[b"submission", bounty.as_ref(), solver.as_ref()],
        &PROGRAM_ID,
    )
    .0
}
pub fn ata(owner: &Address, program: &Address, mint: &Address) -> Address {
    Address::find_program_address(
        &[owner.as_ref(), program.as_ref(), mint.as_ref()],
        &ata_program(),
    )
    .0
}

// ---------------------------------------------------------------------------------------------
// Boards (spec 5.5)
// ---------------------------------------------------------------------------------------------

/// A solved board: cell (r, c) holds `(b * (r % b) + r / b + c) % n + 1`.
pub fn solution(box_side: u8) -> Vec<u8> {
    let b = usize::from(box_side);
    let n = b * b;
    let mut cells = Vec::new();
    for r in 0..n {
        for c in 0..n {
            cells.push(((b * (r % b) + r / b + c) % n + 1) as u8);
        }
    }
    cells
}

/// Another solved board: the digits relabelled `v -> n + 1 - v`.
pub fn other_solution(box_side: u8) -> Vec<u8> {
    let n = box_side * box_side;
    solution(box_side).into_iter().map(|v| n + 1 - v).collect()
}

pub fn digits(cells: &[u8]) -> String {
    cells.iter().map(|c| char::from(b'0' + c)).collect()
}

/// The 4x4 puzzle: the solution with every third cell empty.
pub fn board_text() -> String {
    solution(2)
        .iter()
        .enumerate()
        .map(|(i, v)| {
            if i % 3 == 0 {
                '.'
            } else {
                char::from(b'0' + v)
            }
        })
        .collect()
}

/// A 4x4 board without givens, which both `solution(2)` and `other_solution(2)` solve.
pub fn open_board_text() -> String {
    ".".repeat(16)
}

pub fn solution_text() -> String {
    digits(&solution(2))
}
pub fn other_solution_text() -> String {
    digits(&other_solution(2))
}

pub fn commitment_hex(bounty: &Address, solver: &Address, solution: &[u8]) -> String {
    hex(&sudoku_bounty_sdk::compute_commitment(
        bounty, solver, solution,
    ))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

// ---------------------------------------------------------------------------------------------
// Temporary directories and key files
// ---------------------------------------------------------------------------------------------

pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new(tag: &str) -> Self {
        static N: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "sudoku-bounty-cli-test-{}-{}-{tag}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        std::fs::create_dir_all(&path).expect("a temporary directory");
        Self(path)
    }
    pub fn path(&self) -> &Path {
        &self.0
    }
    pub fn join(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        // Directories a test made read-only must be writable to be removed.
        fn open_up(p: &Path) {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = std::fs::symlink_metadata(p) {
                if meta.is_dir() {
                    let _ = std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o700));
                    if let Ok(rd) = std::fs::read_dir(p) {
                        for e in rd.flatten() {
                            open_up(&e.path());
                        }
                    }
                }
            }
        }
        open_up(&self.0);
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub fn path_str(p: &Path) -> String {
    p.to_str().expect("a UTF-8 path").to_string()
}

/// A key file in the Solana CLI's format: a JSON array of the 64 bytes.
pub fn write_key(path: &Path, key: &Keypair) {
    use std::os::unix::fs::PermissionsExt;
    let bytes: Vec<u8> = key.to_bytes().to_vec();
    std::fs::write(path, serde_json::to_string(&bytes).unwrap()).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
}

/// The key a file holds, when it is a key file.
pub fn read_key(path: &Path) -> Option<Keypair> {
    let text = std::fs::read_to_string(path).ok()?;
    let bytes: Vec<u8> = serde_json::from_str(&text).ok()?;
    Keypair::try_from(bytes.as_slice()).ok()
}

pub fn walk(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                out.extend(walk(&p));
            }
            out.push(p);
        }
    }
    out.sort();
    out
}

pub fn mode_of(p: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p).unwrap().permissions().mode() & 0o777
}

/// Every key file under `dir`.
pub fn key_files_in(dir: &Path) -> Vec<(PathBuf, Keypair)> {
    walk(dir)
        .into_iter()
        .filter(|p| p.is_file())
        .filter_map(|p| read_key(&p).map(|k| (p, k)))
        .collect()
}

/// The files under `dir` that are stored solutions: JSON objects with a `solution` field.
pub fn solution_entries_in(dir: &Path) -> Vec<PathBuf> {
    walk(dir)
        .into_iter()
        .filter(|p| p.is_file())
        .filter(|p| {
            std::fs::read_to_string(p)
                .ok()
                .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
                .is_some_and(|v| v.get("solution").is_some())
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Transactions as the tests read them
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct Ix {
    pub program: Address,
    pub data: Vec<u8>,
    pub accounts: Vec<Address>,
}

pub fn ixs(tx: &Transaction) -> Vec<Ix> {
    let keys = &tx.message.account_keys;
    tx.message
        .instructions
        .iter()
        .map(|ix| Ix {
            program: keys[usize::from(ix.program_id_index)],
            data: ix.data.clone(),
            accounts: ix.accounts.iter().map(|i| keys[usize::from(*i)]).collect(),
        })
        .collect()
}

/// The instructions of the bounty program in `tx`.
pub fn bounty_ixs(tx: &Transaction) -> Vec<Ix> {
    ixs(tx)
        .into_iter()
        .filter(|i| i.program == PROGRAM_ID)
        .collect()
}

/// The discriminator (5.3) of the first instruction to the bounty program.
pub fn disc(tx: &Transaction) -> Option<u8> {
    bounty_ixs(tx).first().and_then(|i| i.data.first().copied())
}

pub const CREATE_SOL: u8 = 0;
pub const CREATE_TOKEN: u8 = 1;
pub const COMMIT: u8 = 2;
pub const REVEAL: u8 = 3;
pub const CLAIM_SOL: u8 = 4;
pub const CLAIM_TOKEN: u8 = 5;
pub const CLOSE_SOL: u8 = 6;
pub const CLOSE_TOKEN: u8 = 7;
pub const CLOSE_SUBMISSION: u8 = 8;
pub const SUBMIT_PROOF_SOL: u8 = 9;
pub const SUBMIT_PROOF_TOKEN: u8 = 10;
pub const CLOSE_WINNER_RECORD: u8 = 11;

pub fn payer(tx: &Transaction) -> Address {
    tx.message.account_keys[0]
}

pub fn signers(tx: &Transaction) -> Vec<Address> {
    let n = usize::from(tx.message.header.num_required_signatures);
    tx.message.account_keys[..n].to_vec()
}

/// A system transfer (instruction 2 of the System Program) in `tx`.
pub fn is_system_transfer(tx: &Transaction) -> bool {
    ixs(tx).iter().any(|i| {
        i.program == system_program() && i.data.len() >= 4 && i.data[..4] == 2u32.to_le_bytes()
    })
}

// ---------------------------------------------------------------------------------------------
// The transport: LiteSVM, with a record and faults on demand
// ---------------------------------------------------------------------------------------------

/// The arguments of a create instruction (5.3).
#[derive(Debug, Clone, Copy)]
pub struct CreateArgs {
    pub id: u64,
    pub max_winners: u8,
    pub mode: u8,
    pub scheme: u16,
    pub prize: u64,
    pub commit_deadline: i64,
    pub reveal_deadline: i64,
}

pub fn create_args(tx: &Transaction) -> Option<CreateArgs> {
    let ix = bounty_ixs(tx)
        .into_iter()
        .find(|i| matches!(i.data.first(), Some(0 | 1)))?;
    let d = &ix.data;
    Some(CreateArgs {
        id: u64::from_le_bytes(d[1..9].try_into().ok()?),
        max_winners: d[10],
        mode: d[11],
        scheme: u16::from_le_bytes(d[12..14].try_into().ok()?),
        prize: u64::from_le_bytes(d[14..22].try_into().ok()?),
        commit_deadline: i64::from_le_bytes(d[22..30].try_into().ok()?),
        reveal_deadline: i64::from_le_bytes(d[30..38].try_into().ok()?),
    })
}

/// What the chain does with a send.
#[derive(Debug, Clone)]
pub enum Action {
    /// Lands it.
    Pass,
    /// Refuses it in the simulation, so it can never land.
    Fail,
    /// Refuses it in the simulation with this failure (a program error at an instruction).
    FailWith(Box<TransactionFailure>),
    /// Gets no answer, and from then on no signature status can be read. `forward` says whether
    /// the transaction reaches the chain all the same.
    Hide { forward: bool },
    /// Lands it, but the node never shows it past `processed`.
    Stick,
    /// Lands it, but from then on the node answers status queries from an old slot, with no
    /// status.
    Stale,
    /// As `LandsWithError`, but as the chain does it: the payer pays the fee, with this failure.
    LandsAndFails(Box<TransactionFailure>),
    /// The node accepts it, and it runs, but it fails: the node reports the signature as
    /// confirmed with an instruction error (the payer's balance fell between the simulation and
    /// the landing). It changes nothing on the chain.
    LandsWithError,
    /// The chain stands still from now on: the finalized height does not move, the latest
    /// blockhash stays, no status is ever shown. The transaction is accepted and goes nowhere.
    Standstill,
    /// It lands, but the first send is answered with a failed simulation, `AlreadyProcessed`, as
    /// when a proxy or the transport repeats the request.
    AlreadyProcessed,
}

/// Failures with a `Retry-After`, and every request of the two kinds with the unix time at which
/// it was made.
pub struct Hints {
    pub after: Duration,
    pub blockhash_failures: u32,
    pub status_failures: u32,
    /// (what, unix time, failed)
    pub log: Vec<(&'static str, i64, bool)>,
}

/// The failures a real node reports, typed as the SDK's transport types them
/// (`TransactionFailure::new` of the runtime's own error, as `rpc.rs` `failure_of` and
/// `litesvm.rs` do): `BlockhashNotFound`, and an instruction error. Both come out of a throwaway
/// LiteSVM that checks blockhashes.
pub(crate) fn real_failures() -> &'static (TransactionFailure, TransactionFailure) {
    static FAILURES: std::sync::OnceLock<(TransactionFailure, TransactionFailure)> =
        std::sync::OnceLock::new();
    FAILURES.get_or_init(|| {
        let mut svm = LiteSVM::new();
        let payer = Keypair::new();
        svm.airdrop(&payer.pubkey(), 1_000_000).unwrap();
        let to = Address::new_unique();
        let tx = |amount: u64, blockhash| {
            let ix = solana_system_interface::instruction::transfer(&payer.pubkey(), &to, amount);
            Transaction::new_signed_with_payer(&[ix], Some(&payer.pubkey()), &[&payer], blockhash)
        };
        let unknown_hash = tx(1, Default::default());
        let not_found = svm
            .send_transaction(unknown_hash)
            .expect_err("an unknown blockhash fails")
            .err;
        let latest = svm.latest_blockhash();
        let too_much = tx(10_000_000, latest);
        let instruction = svm
            .send_transaction(too_much)
            .expect_err("more than the balance fails")
            .err;
        (
            TransactionFailure::new(not_found),
            TransactionFailure::new(instruction),
        )
    })
}

/// How a node refuses the first send of a transaction without saying anything about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// The RPC's -32016, which the SDK's transport reports as `Rejected`.
    MinContextSlot,
    /// A failed simulation: the node does not know the blockhash yet.
    BlockhashNotFound,
}

type Rule = Box<dyn FnMut(&Transaction) -> Action + Send>;
type Gate = Arc<dyn Fn(&Transaction) + Send + Sync>;

#[derive(Debug, Clone)]
pub struct LandedTx {
    pub tx: Transaction,
    pub signature: Signature,
    /// The change of lamports of every account the transaction names.
    pub deltas: HashMap<Address, i128>,
    pub failed: bool,
}

impl LandedTx {
    /// What the transaction burned: its fee.
    pub fn fee(&self) -> i128 {
        -self.deltas.values().sum::<i128>()
    }
    pub fn delta(&self, a: &Address) -> i128 {
        self.deltas.get(a).copied().unwrap_or(0)
    }
}

pub struct Chain {
    pub svm: Arc<Mutex<LiteSVM>>,
    inner: LiteSvmTransport,
    sent: Mutex<Vec<Transaction>>,
    landed: Mutex<Vec<LandedTx>>,
    rule: Mutex<Option<Rule>>,
    /// Called on every send before the rule, with no lock of the chain held: it may block.
    gate: Mutex<Option<Gate>>,
    forward_lock: Mutex<()>,
    pub reads_down: AtomicBool,
    /// Reads also fail while the chain's unix time is below this (0: no such limit).
    pub reads_down_until: std::sync::atomic::AtomicI64,
    /// The next this many account reads that ask for `hang_for` (any read when it is `None`)
    /// never answer, until `release_hung` is set or a minute of real time has passed.
    pub hang_next: std::sync::atomic::AtomicU32,
    pub hang_for: Mutex<Option<Address>>,
    pub release_hung: AtomicBool,
    /// Reads that are hanging now.
    pub hung_now: Arc<std::sync::atomic::AtomicU32>,
    /// Hanging reads whose wait has not timed out yet: a scheduler gives its wait the time out
    /// of one of them, once.
    pub unclaimed: Arc<std::sync::atomic::AtomicU32>,
    pub statuses_down: AtomicBool,
    first_send_fault: Mutex<Option<Refusal>>,
    processed_only: Mutex<Vec<Signature>>,
    stale_statuses: AtomicBool,
    /// Account reads return other accounts than the ones asked for.
    pub wrong_accounts: AtomicBool,
    /// Recent prioritization fees the node reports, in micro-lamports per compute unit (empty:
    /// the transport's own answer).
    pub recent_fees: Mutex<Vec<u64>>,
    /// Failures with `Retry-After`: see `Hints`.
    pub hints: Mutex<Option<Hints>>,
    fake_failed: Mutex<Vec<(Signature, TransactionFailure)>>,
    frozen_accounts: Mutex<HashMap<Address, Option<AccountSnapshot>>>,
    frozen: Mutex<Option<(FinalizedBlock, LatestBlockhash)>>,
    stale_slot: Mutex<u64>,
    /// Text that every failed read repeats, as an HTTP client repeats the URL it failed on.
    pub leak: Mutex<String>,
    /// A node that lags: see `enable_lag`.
    lag: Mutex<Option<Lag>>,
    created_at: Mutex<HashMap<Address, u64>>,
}

/// A node behind the chain. It answers from `node_slot`: an account created after that slot does
/// not exist for it, and a read that asks for a later slot is refused three times, after which
/// the node has caught up. Every landed transaction puts it one slot behind again.
struct Lag {
    node_slot: u64,
    refusals: u32,
}

/// What a transaction pays: 5,000 lamports a signature and the priority fee its compute budget
/// instructions ask for.
pub(crate) fn fee_of_tx(tx: &Transaction) -> u64 {
    let budget: Address = addr("ComputeBudget111111111111111111111111111111");
    let (mut limit, mut price, mut others) = (None, 0u64, 0u64);
    for i in ixs(tx) {
        if i.program == budget {
            match i.data.first() {
                Some(2) => {
                    limit = Some(u64::from(u32::from_le_bytes(
                        i.data[1..5].try_into().unwrap(),
                    )))
                }
                Some(3) => price = u64::from_le_bytes(i.data[1..9].try_into().unwrap()),
                _ => {}
            }
        } else {
            others += 1;
        }
    }
    let limit = limit.unwrap_or(200_000 * others);
    5_000 * u64::from(tx.message.header.num_required_signatures)
        + (u128::from(price) * u128::from(limit)).div_ceil(1_000_000) as u64
}

fn slot_now(svm: &LiteSVM) -> u64 {
    svm.get_sysvar::<solana_clock::Clock>().slot
}

impl Chain {
    /// Blocks a read that is to hang: a node that never answers.
    fn maybe_hang(&self, addresses: &[Address]) {
        let wanted = *lock(&self.hang_for);
        if wanted.is_some_and(|w| !addresses.contains(&w)) {
            return;
        }
        let mut left = self.hang_next.load(Ordering::SeqCst);
        loop {
            if left == 0 {
                return;
            }
            match self.hang_next.compare_exchange(
                left,
                left - 1,
                Ordering::SeqCst,
                Ordering::SeqCst,
            ) {
                Ok(_) => break,
                Err(now) => left = now,
            }
        }
        self.hung_now.fetch_add(1, Ordering::SeqCst);
        self.unclaimed.fetch_add(1, Ordering::SeqCst);
        let start = std::time::Instant::now();
        while !self.release_hung.load(Ordering::SeqCst)
            && start.elapsed() < std::time::Duration::from_secs(60)
        {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        self.hung_now.fetch_sub(1, Ordering::SeqCst);
    }

    /// Whether reads fail now: `reads_down` is set, or the clock has not reached `reads_down_until`.
    fn reads_are_down(&self) -> bool {
        if self.reads_down.load(Ordering::SeqCst) {
            return true;
        }
        let until = self.reads_down_until.load(Ordering::SeqCst);
        until != 0
            && lock(&self.svm)
                .get_sysvar::<solana_clock::Clock>()
                .unix_timestamp
                < until
    }

    fn down(&self, _what: &str) -> ReadError {
        ReadError::new(
            ReadFailure::Unavailable,
            format!("the node could not be reached{}", lock(&self.leak)),
        )
    }

    /// Logs a request of `what` and fails it, as a rate-limited node does, while the hints say so.
    fn hinted(&self, what: &'static str) -> Result<(), ReadError> {
        let unix = lock(&self.svm)
            .get_sysvar::<solana_clock::Clock>()
            .unix_timestamp;
        let mut hints = lock(&self.hints);
        let Some(h) = hints.as_mut() else {
            return Ok(());
        };
        let left = if what == "blockhash" {
            &mut h.blockhash_failures
        } else {
            &mut h.status_failures
        };
        let fail = *left > 0;
        *left = left.saturating_sub(1);
        h.log.push((what, unix, fail));
        if fail {
            // What `rpc.rs` makes of HTTP 429 with a `Retry-After` of whole seconds.
            return Err(ReadError {
                failure: ReadFailure::RateLimited,
                message: "the node answered with HTTP status 429".into(),
                retry_after: Some(h.after),
            });
        }
        Ok(())
    }

    /// From now on the node answers for `address` with what it holds now, after `edit`: a node
    /// that serves an old state of one account, at the current slot.
    pub fn freeze(&self, address: &Address, edit: impl FnOnce(&mut AccountSnapshot)) {
        let account = lock(&self.svm).get_account(address);
        let snapshot = account.map(|a| {
            let mut s = AccountSnapshot {
                address: *address,
                owner: a.owner,
                lamports: a.lamports,
                data: a.data,
            };
            edit(&mut s);
            s
        });
        lock(&self.frozen_accounts).insert(*address, snapshot);
    }

    pub fn new(svm: Arc<Mutex<LiteSVM>>) -> Self {
        Self {
            inner: LiteSvmTransport::new(svm.clone()),
            svm,
            sent: Mutex::default(),
            landed: Mutex::default(),
            rule: Mutex::default(),
            gate: Mutex::default(),
            forward_lock: Mutex::default(),
            reads_down: AtomicBool::new(false),
            reads_down_until: std::sync::atomic::AtomicI64::new(0),
            hang_next: std::sync::atomic::AtomicU32::new(0),
            hang_for: Mutex::new(None),
            release_hung: AtomicBool::new(false),
            hung_now: Arc::default(),
            unclaimed: Arc::default(),
            statuses_down: AtomicBool::new(false),
            first_send_fault: Mutex::default(),
            processed_only: Mutex::default(),
            stale_statuses: AtomicBool::new(false),
            wrong_accounts: AtomicBool::new(false),
            recent_fees: Mutex::default(),
            hints: Mutex::default(),
            fake_failed: Mutex::default(),
            frozen_accounts: Mutex::default(),
            frozen: Mutex::default(),
            stale_slot: Mutex::new(0),
            leak: Mutex::default(),
            lag: Mutex::default(),
            created_at: Mutex::default(),
        }
    }

    pub fn enable_lag(&self) {
        let slot = slot_now(&lock(&self.svm));
        *lock(&self.lag) = Some(Lag {
            node_slot: slot.saturating_sub(1),
            refusals: 0,
        });
    }

    pub fn set_rule(&self, rule: impl FnMut(&Transaction) -> Action + Send + 'static) {
        *lock(&self.rule) = Some(Box::new(rule));
    }

    /// Every transaction's first send is refused as `refusal` says; a later send is taken.
    pub fn refuse_first_sends(&self, refusal: Refusal) {
        *lock(&self.first_send_fault) = Some(refusal);
    }

    pub fn set_gate(&self, gate: impl Fn(&Transaction) + Send + Sync + 'static) {
        *lock(&self.gate) = Some(Arc::new(gate));
    }

    pub fn clear_rule(&self) {
        *lock(&self.rule) = None;
    }

    /// Every send, resends included.
    pub fn sends(&self) -> usize {
        lock(&self.sent).len()
    }

    pub fn sent_transactions(&self) -> Vec<Transaction> {
        lock(&self.sent).clone()
    }

    /// The signature of each distinct transaction sent, in order.
    pub fn attempted_signatures(&self) -> Vec<Signature> {
        let mut out: Vec<Signature> = Vec::new();
        for tx in lock(&self.sent).iter() {
            let s = tx.signatures[0];
            if !out.contains(&s) {
                out.push(s);
            }
        }
        out
    }

    pub fn landed(&self) -> Vec<LandedTx> {
        lock(&self.landed).clone()
    }

    fn forward(&self, tx: &Transaction, options: SendOptions) -> Result<(), SendError> {
        let _serial = lock(&self.forward_lock);
        let sig = tx.signatures[0];
        let first_time = !lock(&self.landed).iter().any(|l| l.signature == sig);
        let before = self.lamports(&tx.message.account_keys);
        let result = self.inner.send_transaction(tx, options);
        if result.is_ok() && first_time {
            let status = self
                .inner
                .get_signature_statuses(&[sig])
                .ok()
                .and_then(|s| s.statuses.into_iter().next().flatten());
            if let Some(status) = status {
                {
                    // The slot the transaction ran in, not the chain's slot by now: the other
                    // solver's thread moves the clock while this one is between two locks.
                    let slot = status.slot;
                    let existing: Vec<Address> = {
                        let svm = lock(&self.svm);
                        tx.message
                            .account_keys
                            .iter()
                            .filter(|k| svm.get_account(k).is_some_and(|a| a.lamports > 0))
                            .copied()
                            .collect()
                    };
                    let mut created = lock(&self.created_at);
                    for k in existing {
                        created.entry(k).or_insert(slot);
                    }
                    if let Some(lag) = lock(&self.lag).as_mut() {
                        // A node does not go back to a slot it has answered from.
                        let behind = slot.saturating_sub(1);
                        if behind >= lag.node_slot {
                            lag.node_slot = behind;
                            lag.refusals = 0;
                        }
                    }
                }
                let after = self.lamports(&tx.message.account_keys);
                let deltas = tx
                    .message
                    .account_keys
                    .iter()
                    .zip(before.iter().zip(after.iter()))
                    .map(|(k, (b, a))| (*k, i128::from(*a) - i128::from(*b)))
                    .collect();
                lock(&self.landed).push(LandedTx {
                    tx: tx.clone(),
                    signature: sig,
                    deltas,
                    failed: status.error.is_some(),
                });
            }
        }
        result
    }

    fn lamports(&self, keys: &[Address]) -> Vec<u64> {
        let svm = lock(&self.svm);
        keys.iter()
            .map(|k| svm.get_balance(k).unwrap_or(0))
            .collect()
    }
}

impl Transport for Chain {
    fn get_accounts(
        &self,
        addresses: &[Address],
        options: ReadOptions,
    ) -> Result<Read<Vec<Option<AccountSnapshot>>>, ReadError> {
        self.maybe_hang(addresses);
        let mut answer = (|| {
            if self.reads_are_down() {
                return Err(self.down("accounts"));
            }
            if self.wrong_accounts.load(Ordering::SeqCst) {
                // What a node that mixes its answers up gives `rpc.rs`, which files each answer under
                // the address asked for: the data of another account. With several addresses the
                // answers are shifted by one; with one, it is the System Program's account.
                let mut answer = self.inner.get_accounts(addresses, options)?;
                let n = answer.value.len();
                let original = answer.value.clone();
                for i in 0..n {
                    let other = if n > 1 {
                        original[(i + 1) % n].clone()
                    } else {
                        self.inner
                            .get_accounts(&[system_program()], options)?
                            .value
                            .into_iter()
                            .next()
                            .flatten()
                    };
                    answer.value[i] = other.map(|mut a| {
                        a.address = addresses[i];
                        a
                    });
                }
                return Ok(answer);
            }
            let now = slot_now(&lock(&self.svm));
            if let Some(lag) = lock(&self.lag).as_mut() {
                if lag.node_slot < now {
                    if options.min_context_slot.is_some_and(|m| m > lag.node_slot) {
                        lag.refusals += 1;
                        if lag.refusals >= 3 {
                            lag.node_slot = now;
                        }
                        return Err(ReadError::new(
                            ReadFailure::Behind,
                            "Minimum context slot has not been reached (code -32016)",
                        ));
                    }
                    // An answer from the past: what did not exist yet is not there.
                    let mut answer = self.inner.get_accounts(addresses, options)?;
                    let created = lock(&self.created_at);
                    for (a, slot) in addresses.iter().zip(answer.value.iter_mut()) {
                        if created.get(a).is_some_and(|c| *c > lag.node_slot) {
                            *slot = None;
                        }
                    }
                    answer.context_slot = lag.node_slot;
                    return Ok(answer);
                }
            }
            self.inner.get_accounts(addresses, options)
        })()?;
        let frozen = lock(&self.frozen_accounts);
        for (address, slot) in addresses.iter().zip(answer.value.iter_mut()) {
            if let Some(snapshot) = frozen.get(address) {
                slot.clone_from(snapshot);
            }
        }
        Ok(answer)
    }

    fn get_program_accounts(
        &self,
        program: &Address,
        filters: &[AccountFilter],
        options: ReadOptions,
    ) -> Result<Read<Vec<AccountSnapshot>>, ReadError> {
        if self.reads_are_down() {
            return Err(self.down("program accounts"));
        }
        self.inner.get_program_accounts(program, filters, options)
    }

    fn get_latest_blockhash(&self, commitment: Commitment) -> Result<LatestBlockhash, ReadError> {
        if self.reads_are_down() {
            return Err(self.down("blockhash"));
        }
        self.hinted("blockhash")?;
        if let Some((_, hash)) = *lock(&self.frozen) {
            return Ok(hash);
        }
        // A chain moves on between two actions; LiteSVM does not, and two equal transactions
        // would be taken for one that was already processed.
        lock(&self.svm).expire_blockhash();
        self.inner.get_latest_blockhash(commitment)
    }

    fn get_finalized_block(&self) -> Result<FinalizedBlock, ReadError> {
        if self.reads_are_down() {
            return Err(self.down("finalized block"));
        }
        if let Some((block, _)) = *lock(&self.frozen) {
            return Ok(block);
        }
        self.inner.get_finalized_block()
    }

    fn send_transaction(&self, tx: &Transaction, options: SendOptions) -> Result<(), SendError> {
        let gate = lock(&self.gate).clone();
        if let Some(gate) = gate {
            gate(tx);
        }
        let action = lock(&self.rule).as_mut().map_or(Action::Pass, |r| r(tx));
        let first = !lock(&self.sent)
            .iter()
            .any(|t| t.signatures[0] == tx.signatures[0]);
        lock(&self.sent).push(tx.clone());
        if first {
            match *lock(&self.first_send_fault) {
                Some(Refusal::MinContextSlot) => {
                    return Err(SendError::Rejected(
                        "Minimum context slot has not been reached (code -32016)".into(),
                    ));
                }
                Some(Refusal::BlockhashNotFound) => {
                    return Err(SendError::SimulationFailed(real_failures().0.clone()));
                }
                None => {}
            }
        }
        match action {
            Action::Stick => {
                let r = self.forward(tx, options);
                let mut stuck = lock(&self.processed_only);
                if !stuck.contains(&tx.signatures[0]) {
                    stuck.push(tx.signatures[0]);
                }
                drop(stuck);
                r
            }
            Action::Stale => {
                // The slot before the send: the other solver's thread may move the clock while
                // this one is in `forward`, and the node must stay behind the landing.
                let before = slot_now(&lock(&self.svm));
                let r = self.forward(tx, options);
                // The node stopped at one slot and stays there: set once, when the fault starts,
                // not again on each resend.
                if !self.stale_statuses.swap(true, Ordering::SeqCst) {
                    *lock(&self.stale_slot) = before.saturating_sub(1);
                }
                r
            }
            Action::Pass => self.forward(tx, options),
            Action::LandsWithError => {
                let mut failed = lock(&self.fake_failed);
                if !failed.iter().any(|(s, _)| *s == tx.signatures[0]) {
                    failed.push((tx.signatures[0], real_failures().1.clone()));
                }
                Ok(())
            }
            Action::LandsAndFails(failure) => {
                let sig = tx.signatures[0];
                let first = !lock(&self.landed).iter().any(|l| l.signature == sig);
                if first {
                    // A transaction that fails on the chain still pays its fee, base and priority.
                    let fee = fee_of_tx(tx);
                    let payer = tx.message.account_keys[0];
                    let slot = {
                        let mut svm = lock(&self.svm);
                        let mut account = svm.get_account(&payer).expect("the payer");
                        account.lamports = account.lamports.saturating_sub(fee);
                        svm.set_account(payer, account).unwrap();
                        slot_now(&svm)
                    };
                    lock(&self.created_at).entry(payer).or_insert(slot);
                    lock(&self.landed).push(LandedTx {
                        tx: tx.clone(),
                        signature: sig,
                        deltas: HashMap::from([(payer, -i128::from(fee))]),
                        failed: true,
                    });
                    lock(&self.fake_failed).push((sig, *failure));
                }
                Ok(())
            }
            Action::Standstill => {
                let mut frozen = lock(&self.frozen);
                if frozen.is_none() {
                    let block = self.inner.get_finalized_block().expect("a finalized block");
                    let hash = self
                        .inner
                        .get_latest_blockhash(Commitment::Finalized)
                        .expect("a blockhash");
                    *frozen = Some((block, hash));
                }
                Ok(())
            }
            Action::Fail => Err(SendError::SimulationFailed(real_failures().1.clone())),
            Action::AlreadyProcessed => {
                let landed = self.forward(tx, options);
                if first {
                    let mut failure = real_failures().1.clone();
                    failure.error = Some(
                        serde_json::from_value(serde_json::json!("AlreadyProcessed"))
                            .expect("a transaction error"),
                    );
                    failure.instruction = None;
                    failure.text = "This transaction has already been processed".into();
                    return Err(SendError::SimulationFailed(failure));
                }
                landed
            }
            Action::FailWith(failure) => Err(SendError::SimulationFailed(*failure)),
            Action::Hide { forward } => {
                if forward {
                    let _ = self.forward(tx, options);
                }
                self.statuses_down.store(true, Ordering::SeqCst);
                Err(SendError::Unknown("the request timed out".into()))
            }
        }
    }

    fn get_signature_statuses(
        &self,
        signatures: &[Signature],
    ) -> Result<SignatureStatuses, ReadError> {
        if self.reads_are_down() || self.statuses_down.load(Ordering::SeqCst) {
            return Err(self.down("signature statuses"));
        }
        self.hinted("statuses")?;
        if let Some((block, _)) = *lock(&self.frozen) {
            return Ok(SignatureStatuses {
                context_slot: block.slot,
                statuses: vec![None; signatures.len()],
            });
        }
        let fake = lock(&self.fake_failed).clone();
        if signatures.iter().any(|s| fake.iter().any(|(f, _)| f == s)) {
            let mut answer = self.inner.get_signature_statuses(signatures)?;
            let slot = slot_now(&lock(&self.svm));
            for (sig, status) in signatures.iter().zip(answer.statuses.iter_mut()) {
                if let Some((_, failure)) = fake.iter().find(|(f, _)| f == sig) {
                    *status = Some(SignatureStatus {
                        slot,
                        commitment: Commitment::Finalized,
                        error: Some(failure.clone()),
                    });
                }
            }
            return Ok(answer);
        }
        if self.stale_statuses.load(Ordering::SeqCst) {
            return Ok(SignatureStatuses {
                context_slot: *lock(&self.stale_slot),
                statuses: vec![None; signatures.len()],
            });
        }
        let mut answer = self.inner.get_signature_statuses(signatures)?;
        let stuck = lock(&self.processed_only).clone();
        for (sig, status) in signatures.iter().zip(answer.statuses.iter_mut()) {
            if let (true, Some(st)) = (stuck.contains(sig), status.as_mut()) {
                st.commitment = Commitment::Processed;
            }
        }
        Ok(answer)
    }

    fn get_recent_prioritization_fees(&self, accounts: &[Address]) -> Result<Vec<u64>, ReadError> {
        if self.reads_are_down() {
            return Err(self.down("fees"));
        }
        let fees = lock(&self.recent_fees).clone();
        if !fees.is_empty() {
            return Ok(fees);
        }
        self.inner.get_recent_prioritization_fees(accounts)
    }
}

/// Waits by moving the chain's clock: a sleep of `d` moves the unix time by `d` and the slot by
/// one. A call that sleeps without end is ended with `Aborted` after a bound, so that a missing
/// wake-up fails a test and does not hang it.
pub struct ClockScheduler {
    svm: Arc<Mutex<LiteSVM>>,
    inner: LiteSvmScheduler,
    sleeps: AtomicU64,
    /// The chain's count of reads that hang: a wait for a request while one does is a wait for
    /// a request that never answers.
    pub hung: Mutex<Option<Arc<std::sync::atomic::AtomicU32>>>,
    /// The simulated time that waits for hanging requests have used.
    pub lost_waiting: AtomicU64,
}

/// Takes one off a counter that is above zero; false when it is zero.
fn take_one(counter: &std::sync::atomic::AtomicU32) -> bool {
    let mut left = counter.load(Ordering::SeqCst);
    while left > 0 {
        match counter.compare_exchange(left, left - 1, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) => return true,
            Err(now) => left = now,
        }
    }
    false
}

const MAX_SLEEPS: u64 = 20_000;

impl ClockScheduler {
    pub fn new(svm: Arc<Mutex<LiteSVM>>) -> Self {
        Self {
            inner: LiteSvmScheduler::new(svm.clone()),
            svm,
            sleeps: AtomicU64::new(0),
            hung: Mutex::new(None),
            lost_waiting: AtomicU64::new(0),
        }
    }
    pub fn sleeps(&self) -> u64 {
        self.sleeps.load(Ordering::SeqCst)
    }
}

impl Scheduler for ClockScheduler {
    /// A request that answers is waited for as it is. One that hangs times out after `limit` on
    /// the simulated clock, which moves by `limit` as in `sleep`.
    fn wait(&self, request: &Request, limit: Duration, abort: &AbortSignal) -> Waited {
        let begun = std::time::Instant::now();
        loop {
            match request.wait(Duration::from_millis(20), abort) {
                Waited::TimedOut => {}
                done => return done,
            }
            let hanging = lock(&self.hung).as_ref().is_some_and(|n| take_one(n));
            if hanging {
                let mut svm = lock(&self.svm);
                let mut clock = svm.get_sysvar::<solana_clock::Clock>();
                clock.unix_timestamp += i64::try_from(limit.as_secs().max(1)).unwrap_or(i64::MAX);
                svm.set_sysvar(&clock);
                self.lost_waiting
                    .fetch_add(limit.as_secs().max(1), Ordering::SeqCst);
                return Waited::TimedOut;
            }
            if begun.elapsed() >= limit {
                return Waited::TimedOut;
            }
        }
    }

    fn sleep(&self, duration: Duration, abort: &AbortSignal) -> Result<(), Aborted> {
        if self.sleeps.fetch_add(1, Ordering::SeqCst) >= MAX_SLEEPS {
            return Err(Aborted);
        }
        // Sleepers at the same time wake at the same time: the clock goes to the latest wake-up
        // and does not add the sleeps of two threads together.
        let wake = {
            let svm = lock(&self.svm);
            svm.get_sysvar::<solana_clock::Clock>().unix_timestamp
                + i64::try_from(duration.as_secs().max(1)).unwrap_or(i64::MAX)
        };
        self.inner.sleep(duration, abort)?;
        let mut svm = lock(&self.svm);
        let mut clock = svm.get_sysvar::<solana_clock::Clock>();
        clock.unix_timestamp = clock.unix_timestamp.max(wake);
        svm.set_sysvar(&clock);
        Ok(())
    }
}

// ---------------------------------------------------------------------------------------------
// The host
// ---------------------------------------------------------------------------------------------

type GenesisFn = Box<dyn Fn(&str) -> Result<String, String> + Send>;

pub struct TestHost {
    pub chain: Arc<Chain>,
    pub sched: Arc<ClockScheduler>,
    genesis: Mutex<GenesisFn>,
    pub home: Mutex<Option<PathBuf>>,
    pub env_url: Mutex<Option<String>>,
    /// Every endpoint the CLI asked for a transport.
    pub endpoints: Mutex<Vec<String>>,
    /// Every endpoint the CLI asked the genesis hash of.
    pub genesis_asked: Mutex<Vec<String>>,
}

impl TestHost {
    pub fn set_genesis(&self, hash: Result<String, String>) {
        *lock(&self.genesis) = Box::new(move |_| hash.clone());
    }
    pub fn set_genesis_fn(&self, f: impl Fn(&str) -> Result<String, String> + Send + 'static) {
        *lock(&self.genesis) = Box::new(f);
    }
    pub fn endpoints(&self) -> Vec<String> {
        lock(&self.endpoints).clone()
    }
}

impl Host for TestHost {
    fn transport(&self, endpoint: &str) -> Arc<dyn Transport> {
        lock(&self.endpoints).push(endpoint.to_string());
        self.chain.clone()
    }
    fn scheduler(&self) -> Arc<dyn Scheduler> {
        self.sched.clone()
    }
    fn genesis_hash(&self, endpoint: &str) -> Result<String, String> {
        lock(&self.genesis_asked).push(endpoint.to_string());
        (lock(&self.genesis))(endpoint)
    }
    fn home_dir(&self) -> Option<PathBuf> {
        lock(&self.home).clone()
    }
    fn rpc_url(&self) -> Option<String> {
        lock(&self.env_url).clone()
    }
}

// ---------------------------------------------------------------------------------------------
// What a run printed
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct Out {
    pub code: u8,
    pub stdout: String,
    pub stderr: String,
}

impl Out {
    pub fn all(&self) -> String {
        format!("{}\n{}", self.stdout, self.stderr)
    }

    /// The values of the `name: value` lines of standard output.
    pub fn fields(&self, name: &str) -> Vec<String> {
        self.stdout
            .lines()
            .filter_map(|l| l.split_once(':'))
            .filter(|(n, _)| n.trim() == name)
            .map(|(_, v)| v.trim().to_string())
            .collect()
    }

    pub fn field(&self, name: &str) -> Option<String> {
        self.fields(name).into_iter().next()
    }

    #[track_caller]
    pub fn must_field(&self, name: &str) -> String {
        self.field(name)
            .unwrap_or_else(|| panic!("no `{name}:` line in the output\n{}", self.transcript()))
    }

    pub fn signatures(&self) -> Vec<String> {
        self.fields("signature")
    }

    pub fn transcript(&self) -> String {
        format!(
            "exit code {}\n--- stdout\n{}\n--- stderr\n{}",
            self.code, self.stdout, self.stderr
        )
    }

    #[track_caller]
    pub fn ok(&self) -> &Self {
        assert_eq!(self.code, 0, "expected success\n{}", self.transcript());
        self
    }

    #[track_caller]
    pub fn code(&self, want: u8) -> &Self {
        assert_eq!(
            self.code,
            want,
            "expected exit code {want}\n{}",
            self.transcript()
        );
        self
    }

    /// A failure after which nothing can still land.
    #[track_caller]
    pub fn failed(&self) -> &Self {
        self.code(1)
    }

    /// A refusal of an argument: wrong usage (2), or a failure before anything was sent (1).
    #[track_caller]
    pub fn refused(&self) -> &Self {
        assert!(
            self.code == 1 || self.code == 2,
            "expected exit code 1 or 2\n{}",
            self.transcript()
        );
        self
    }

    pub fn says(&self, needle: &str) -> bool {
        self.all().to_lowercase().contains(&needle.to_lowercase())
    }
}

/// The `sudoku-bounty` commands an output gives, as arguments after the program's name.
pub fn sudoku_commands(out: &Out) -> Vec<Vec<String>> {
    out.all()
        .lines()
        .filter_map(|l| {
            let l = l.trim().trim_start_matches(['$', '>']).trim();
            let rest = l.strip_prefix("sudoku-bounty ")?;
            Some(
                rest.split_whitespace()
                    .map(|w| w.trim_matches(['\'', '"', '`']).to_string())
                    .collect::<Vec<_>>(),
            )
        })
        .collect()
}

/// The Solana CLI commands an output gives, whole.
pub fn solana_commands(out: &Out) -> Vec<String> {
    out.all()
        .lines()
        .map(|l| l.trim().trim_start_matches(['$', '>']).trim())
        .filter(|l| l.starts_with("solana "))
        .map(str::to_string)
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Actors and assets
// ---------------------------------------------------------------------------------------------

pub struct Actor {
    pub key: Keypair,
    pub file: PathBuf,
    pub address: Address,
}

impl Actor {
    pub fn file(&self) -> String {
        path_str(&self.file)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Sol,
    Spl,
    T22,
}

impl Kind {
    pub fn program(self) -> Option<Address> {
        match self {
            Kind::Sol => None,
            Kind::Spl => Some(token_program()),
            Kind::T22 => Some(token_2022_program()),
        }
    }
    pub fn flag(self) -> &'static str {
        match self {
            Kind::Sol => "sol",
            Kind::Spl => "spl-token",
            Kind::T22 => "token-2022",
        }
    }
}

pub const KINDS: [Kind; 3] = [Kind::Sol, Kind::Spl, Kind::T22];

#[derive(Debug, Clone, Copy)]
pub struct Asset {
    pub kind: Kind,
    pub mint: Option<Address>,
    pub decimals: u8,
}

impl Asset {
    pub fn is_token(&self) -> bool {
        self.mint.is_some()
    }
    /// The arguments that name the default prize: 5,000,000 base units per winner.
    pub fn prize_args(&self) -> Vec<String> {
        let mut v = vec!["--prize".to_string(), self.prize_text()];
        if let Some(m) = self.mint {
            v.push("--mint".into());
            v.push(m.to_string());
        }
        v
    }
    pub fn prize_text(&self) -> String {
        // 0.005 SOL (9 decimals) and 5 tokens (6 decimals) are both 5,000,000 base units.
        if self.mint.is_some() {
            "5".into()
        } else {
            "0.005".into()
        }
    }
    pub fn vault(&self, bounty: &Address) -> Address {
        ata(bounty, &self.kind.program().unwrap(), &self.mint.unwrap())
    }
    pub fn ata(&self, owner: &Address) -> Address {
        ata(owner, &self.kind.program().unwrap(), &self.mint.unwrap())
    }
}

// ---------------------------------------------------------------------------------------------
// The fixture
// ---------------------------------------------------------------------------------------------

/// A writer whose text another thread can read while the command runs.
#[derive(Clone, Default)]
pub struct SharedBuf(pub Arc<Mutex<Vec<u8>>>);

impl std::io::Write for SharedBuf {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        lock(&self.0).extend_from_slice(b);
        Ok(b.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl SharedBuf {
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&lock(&self.0)).into_owned()
    }
}

/// A writer that pauses before every write.
pub struct Slow<W>(pub W, pub Duration, pub Option<&'static str>);

impl<W: std::io::Write> std::io::Write for Slow<W> {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        if self
            .2
            .is_none_or(|needle| String::from_utf8_lossy(b).contains(needle))
        {
            std::thread::sleep(self.1);
        }
        self.0.write(b)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.0.flush()
    }
}

pub struct Fx {
    /// What the running command has written to standard error so far.
    pub live_stderr: SharedBuf,
    /// And to standard output.
    pub live_stdout: SharedBuf,
    pub host: TestHost,
    pub svm: Arc<Mutex<LiteSVM>>,
    pub tmp: TempDir,
    pub creator: Actor,
}

pub struct Made {
    pub bounty: Address,
    pub id: u64,
    pub out: Out,
}

fn elf(devnet: bool) -> Vec<u8> {
    let dir = if devnet {
        // The build with `devnet-test-keys`, the only one that has a key for a proof scheme.
        concat!(env!("CARGO_MANIFEST_DIR"), "/../target/deploy-devnet").to_string()
    } else {
        std::env::var("SBF_OUT_DIR").unwrap_or_else(|_| {
            concat!(env!("CARGO_MANIFEST_DIR"), "/../target/deploy").to_string()
        })
    };
    let path = format!("{dir}/sudoku_bounty.so");
    std::fs::read(&path).unwrap_or_else(|e| {
        panic!("cannot read {path}: {e}. Build the program first (cargo build-sbf)")
    })
}

impl Fx {
    pub fn new() -> Self {
        Self::with_creator_balance(100 * SOL)
    }

    pub fn with_creator_balance(lamports: u64) -> Self {
        Self::build(lamports, false)
    }

    /// A fixture over the devnet build, which has the keys of the proof schemes.
    pub fn devnet() -> Self {
        Self::build(100 * SOL, true)
    }

    pub fn devnet_with_creator_balance(lamports: u64) -> Self {
        Self::build(lamports, true)
    }

    fn build(lamports: u64, devnet: bool) -> Self {
        let tmp = TempDir::new("fx");
        let mut svm = LiteSVM::new().with_blockhash_check(false);
        svm.add_program(PROGRAM_ID, &elf(devnet))
            .expect("load the program");
        let mut clock = svm.get_sysvar::<solana_clock::Clock>();
        clock.slot = SLOT;
        clock.unix_timestamp = NOW;
        svm.set_sysvar(&clock);
        let svm = Arc::new(Mutex::new(svm));
        let chain = Arc::new(Chain::new(svm.clone()));
        let sched = Arc::new(ClockScheduler::new(svm.clone()));
        *lock(&sched.hung) = Some(chain.unclaimed.clone());
        let home = tmp.join("home");
        std::fs::create_dir_all(&home).unwrap();
        let host = TestHost {
            chain,
            sched,
            genesis: Mutex::new(Box::new(|_| Ok(local_hash()))),
            home: Mutex::new(Some(home)),
            env_url: Mutex::new(None),
            endpoints: Mutex::default(),
            genesis_asked: Mutex::default(),
        };
        let mut fx = Self {
            live_stderr: SharedBuf::default(),
            live_stdout: SharedBuf::default(),
            host,
            svm,
            creator: Actor {
                key: Keypair::new(),
                file: PathBuf::new(),
                address: Address::default(),
            },
            tmp,
        };
        fx.creator = fx.actor("creator", lamports);
        fx
    }

    pub fn actor(&self, name: &str, lamports: u64) -> Actor {
        let key = Keypair::new();
        let file = self.tmp.join(&format!("{name}.json"));
        write_key(&file, &key);
        let address = key.pubkey();
        if lamports > 0 {
            lock(&self.svm)
                .airdrop(&address, lamports)
                .expect("airdrop");
        }
        Actor { key, file, address }
    }

    pub fn solver(&self, name: &str) -> Actor {
        self.actor(name, 10 * SOL)
    }

    pub fn chain(&self) -> &Chain {
        &self.host.chain
    }

    // ---- the chain ----

    pub fn unix(&self) -> i64 {
        lock(&self.svm)
            .get_sysvar::<solana_clock::Clock>()
            .unix_timestamp
    }

    pub fn set_unix(&self, unix: i64) {
        let mut svm = lock(&self.svm);
        let mut clock = svm.get_sysvar::<solana_clock::Clock>();
        assert!(unix >= clock.unix_timestamp, "the clock never goes back");
        clock.unix_timestamp = unix;
        clock.slot += 25;
        svm.set_sysvar(&clock);
    }

    pub fn advance(&self, seconds: i64) {
        self.set_unix(self.unix() + seconds);
    }

    pub fn balance(&self, a: &Address) -> u64 {
        lock(&self.svm).get_balance(a).unwrap_or(0)
    }

    pub fn account(&self, a: &Address) -> Option<Account> {
        lock(&self.svm)
            .get_account(a)
            .filter(|x| x.lamports > 0 || !x.data.is_empty())
    }

    pub fn exists(&self, a: &Address) -> bool {
        self.account(a).is_some_and(|x| !x.data.is_empty())
    }

    pub fn token_balance(&self, a: &Address) -> u64 {
        self.account(a)
            .filter(|x| x.data.len() >= 72)
            .map_or(0, |x| {
                u64::from_le_bytes(x.data[64..72].try_into().unwrap())
            })
    }

    pub fn put(&self, a: &Address, account: Account) {
        lock(&self.svm).set_account(*a, account).unwrap();
    }

    pub fn rent(&self, len: usize) -> u64 {
        lock(&self.svm).minimum_balance_for_rent_exemption(len)
    }

    /// The addresses of the Bounty accounts of the program.
    pub fn bounties(&self) -> Vec<Address> {
        let mut v: Vec<Address> = lock(&self.svm)
            .get_program_accounts(&PROGRAM_ID)
            .into_iter()
            .filter(|(_, a)| a.data.len() == BOUNTY_LEN && a.data[0] == 1)
            .map(|(k, _)| k)
            .collect();
        v.sort();
        v
    }

    pub fn submissions(&self) -> Vec<Address> {
        let mut v: Vec<Address> = lock(&self.svm)
            .get_program_accounts(&PROGRAM_ID)
            .into_iter()
            .filter(|(_, a)| a.data.len() == SUBMISSION_LEN && a.data[0] == 2)
            .map(|(k, _)| k)
            .collect();
        v.sort();
        v
    }

    pub fn bounty_data(&self, bounty: &Address) -> Vec<u8> {
        self.account(bounty).expect("the bounty exists").data
    }

    // ---- mints ----

    /// A mint of `kind` with `decimals`, and a token account of the creator that holds `amount`.
    pub fn asset(&self, kind: Kind, decimals: u8, amount: u64) -> Asset {
        let Some(program) = kind.program() else {
            return Asset {
                kind,
                mint: None,
                decimals: 9,
            };
        };
        let mint = Keypair::new().pubkey();
        let mut d = vec![0u8; 82];
        d[0..4].copy_from_slice(&1u32.to_le_bytes());
        d[4..36].copy_from_slice(Address::new_from_array([7; 32]).as_ref());
        d[36..44].copy_from_slice(&u64::MAX.to_le_bytes());
        d[44] = decimals;
        d[45] = 1;
        self.put(
            &mint,
            Account {
                lamports: self.rent(d.len()),
                data: d,
                owner: program,
                executable: false,
                rent_epoch: 0,
            },
        );
        let asset = Asset {
            kind,
            mint: Some(mint),
            decimals,
        };
        self.fund_ata(&asset, &self.creator.address, amount);
        asset
    }

    /// A mint with a freeze authority and, on Token-2022, a close authority.
    pub fn asset_with_authorities(
        &self,
        kind: Kind,
        freeze: Option<Address>,
        close: Option<Address>,
    ) -> Asset {
        let asset = self.asset(kind, 6, 1_000_000_000);
        let mint = asset.mint.unwrap();
        let mut account = self.account(&mint).unwrap();
        if let Some(f) = freeze {
            account.data[46..50].copy_from_slice(&1u32.to_le_bytes());
            account.data[50..82].copy_from_slice(f.as_ref());
        }
        if let Some(c) = close {
            account.data.resize(165, 0);
            account.data.push(1);
            account.data.extend_from_slice(&[3, 0, 32, 0]);
            account.data.extend_from_slice(c.as_ref());
            account.lamports = self.rent(account.data.len());
        }
        self.put(&mint, account);
        asset
    }

    pub fn default_asset(&self, kind: Kind) -> Asset {
        self.asset(kind, 6, 1_000_000_000)
    }

    /// The associated token account of `owner`, holding `amount`.
    pub fn fund_ata(&self, asset: &Asset, owner: &Address, amount: u64) -> Address {
        let program = asset.kind.program().unwrap();
        let mint = asset.mint.unwrap();
        let mut d = vec![0u8; 165];
        d[0..32].copy_from_slice(mint.as_ref());
        d[32..64].copy_from_slice(owner.as_ref());
        d[64..72].copy_from_slice(&amount.to_le_bytes());
        d[108] = 1;
        if program == token_2022_program() {
            d.push(2); // account type
            d.extend_from_slice(&[7, 0, 0, 0]); // ImmutableOwner, as the program creates it
        }
        let address = asset.ata(owner);
        self.put(
            &address,
            Account {
                lamports: self.rent(d.len()),
                data: d,
                owner: program,
                executable: false,
                rent_epoch: 0,
            },
        );
        address
    }

    // ---- running the CLI ----

    pub fn run(&self, args: &[&str]) -> Out {
        self.run_with(args, "")
    }

    pub fn run_with(&self, args: &[&str], stdin: &str) -> Out {
        let owned: Vec<OsString> = std::iter::once("sudoku-bounty")
            .chain(args.iter().copied())
            .map(OsString::from)
            .collect();
        let mut input = Cursor::new(stdin.as_bytes().to_vec());
        let mut stdout = self.live_stdout.clone();
        lock(&self.live_stdout.0).clear();
        lock(&self.live_stderr.0).clear();
        let mut stderr = self.live_stderr.clone();
        let code = run(
            owned,
            &self.host,
            Streams {
                input: &mut input,
                output: &mut stdout,
                errors: &mut stderr,
            },
        );
        Out {
            code,
            stdout: self.live_stdout.text(),
            stderr: self.live_stderr.text(),
        }
    }

    /// A run whose standard output and standard error take `pause` for every write, so that text
    /// that nobody waited for is not there yet when the next transaction is sent. What was
    /// written is in `live_stdout` and `live_stderr`.
    pub fn run_slow(&self, args: &[&str], pause: Duration) -> Out {
        self.run_slow_on(args, pause, None)
    }

    /// As `run_slow`, but only a write that holds `needle` (any write when `None`) is slow.
    pub fn run_slow_on(&self, args: &[&str], pause: Duration, needle: Option<&'static str>) -> Out {
        let owned: Vec<OsString> = std::iter::once("sudoku-bounty")
            .chain(args.iter().copied())
            .map(OsString::from)
            .collect();
        let mut input = Cursor::new(Vec::new());
        lock(&self.live_stdout.0).clear();
        lock(&self.live_stderr.0).clear();
        let mut stdout = Slow(self.live_stdout.clone(), pause, needle);
        let mut stderr = Slow(self.live_stderr.clone(), pause, needle);
        let code = run(
            owned,
            &self.host,
            Streams {
                input: &mut input,
                output: &mut stdout,
                errors: &mut stderr,
            },
        );
        Out {
            code,
            stdout: self.live_stdout.text(),
            stderr: self.live_stderr.text(),
        }
    }

    /// A run whose standard output is `stdout`.
    pub fn run_into(&self, args: &[&str], stdout: &mut (dyn std::io::Write + Send)) -> Out {
        let owned: Vec<OsString> = std::iter::once("sudoku-bounty")
            .chain(args.iter().copied())
            .map(OsString::from)
            .collect();
        let mut input = Cursor::new(Vec::new());
        lock(&self.live_stderr.0).clear();
        let mut stderr = self.live_stderr.clone();
        let code = run(
            owned,
            &self.host,
            Streams {
                input: &mut input,
                output: stdout,
                errors: &mut stderr,
            },
        );
        Out {
            code,
            stdout: String::new(),
            stderr: self.live_stderr.text(),
        }
    }

    /// Sets the rent rate of the Rent sysvar, in lamports per byte (with the 128 bytes of
    /// overhead an account carries).
    pub fn set_rent_per_byte(&self, lamports_per_byte: u64) {
        let rent: Address = addr("SysvarRent111111111111111111111111111111111");
        let mut svm = lock(&self.svm);
        let mut account = svm.get_account(&rent).expect("the Rent sysvar");
        account.data[..8].copy_from_slice(&lamports_per_byte.to_le_bytes());
        svm.set_account(rent, account).unwrap();
        assert_eq!(
            svm.minimum_balance_for_rent_exemption(100),
            228 * lamports_per_byte,
            "the runtime took the new rate"
        );
    }

    /// `sub` against the local endpoint, with `rest` after it.
    pub fn cmd(&self, sub: &str, rest: &[&str]) -> Out {
        self.run_with(&Self::local(sub, rest), "")
    }

    pub fn cmd_stdin(&self, sub: &str, rest: &[&str], stdin: &str) -> Out {
        self.run_with(&Self::local(sub, rest), stdin)
    }

    fn local<'a>(sub: &'a str, rest: &[&'a str]) -> Vec<&'a str> {
        let mut v = vec![sub, "--url", "localhost"];
        v.extend_from_slice(rest);
        v
    }

    pub fn store(&self) -> PathBuf {
        self.tmp.join("store")
    }

    /// A file in the test's directory.
    pub fn write(&self, name: &str, text: &str) -> PathBuf {
        let p = self.tmp.join(name);
        std::fs::write(&p, text).unwrap();
        p
    }

    // ---- proof mode ----

    /// `create` in proof mode: the default board, `winners` winners, `scheme` and an expiry of
    /// two hours, with the default prize of `asset`; `extra` is appended.
    pub fn create_proof_with(
        &self,
        asset: &Asset,
        winners: u32,
        scheme: u16,
        extra: &[&str],
    ) -> Out {
        let creator = self.creator.file();
        let (winners, scheme) = (winners.to_string(), scheme.to_string());
        let board = board_text();
        let mut args: Vec<String> = vec![
            "--keypair".into(),
            creator,
            "--board".into(),
            board,
            "--winners".into(),
            winners,
            "--scheme".into(),
            scheme,
            "--expires-in".into(),
            "2h".into(),
        ];
        args.extend(asset.prize_args());
        let mut refs: Vec<&str> = args.iter().map(String::as_str).collect();
        refs.extend_from_slice(extra);
        self.cmd("create", &refs)
    }

    #[track_caller]
    pub fn create_proof(&self, asset: &Asset, winners: u32, scheme: u16) -> Made {
        self.create_made(self.create_proof_with(asset, winners, scheme, &[]))
    }

    /// `solve` of the default solution, as `who`, with the store of the fixture.
    pub fn solve(&self, bounty: &Address, who: &Actor, solution: &Path, extra: &[&str]) -> Out {
        let (b, k, s, st) = (
            bounty.to_string(),
            who.file(),
            path_str(solution),
            path_str(&self.store()),
        );
        let mut args = vec![
            b.as_str(),
            "--keypair",
            &k,
            "--solution",
            &s,
            "--store",
            &st,
        ];
        args.extend_from_slice(extra);
        self.cmd("solve", &args)
    }

    /// The winner record of `solver` on `bounty`.
    pub fn record_of(&self, bounty: &Address, solver: &Address) -> Address {
        Address::find_program_address(&[b"winner", bounty.as_ref(), solver.as_ref()], &PROGRAM_ID).0
    }

    // ---- common actions ----

    /// `create` with the default board, schedule and prize. `extra` may override nothing: it is
    /// appended.
    pub fn create_with(&self, asset: &Asset, winners: u32, extra: &[&str]) -> Out {
        let creator = self.creator.file();
        let winners = winners.to_string();
        let board = board_text();
        let mut args: Vec<String> = vec![
            "--keypair".into(),
            creator,
            "--board".into(),
            board,
            "--winners".into(),
            winners,
            "--commit-for".into(),
            "30m".into(),
            "--reveal-for".into(),
            "2h".into(),
        ];
        args.extend(asset.prize_args());
        let mut refs: Vec<&str> = args.iter().map(String::as_str).collect();
        refs.extend_from_slice(extra);
        self.cmd("create", &refs)
    }

    /// `create` with the default options of `asset`, those named in `over` replaced (or added),
    /// each written as `--name=value`. A value `None` leaves the option out.
    pub fn create_over(&self, asset: &Asset, over: &[(&str, Option<&str>)]) -> Out {
        let mut opts: Vec<(String, Option<String>)> = vec![
            ("keypair".into(), Some(self.creator.file())),
            ("board".into(), Some(board_text())),
            ("winners".into(), Some("2".into())),
            ("commit-for".into(), Some("30m".into())),
            ("reveal-for".into(), Some("2h".into())),
            ("prize".into(), Some(asset.prize_text())),
        ];
        if let Some(m) = asset.mint {
            opts.push(("mint".into(), Some(m.to_string())));
        }
        for (name, value) in over {
            let value = value.map(str::to_string);
            match opts.iter_mut().find(|(n, _)| n == name) {
                Some(slot) => slot.1 = value,
                None => opts.push((name.to_string(), value)),
            }
        }
        let owned: Vec<String> = opts
            .into_iter()
            .filter_map(|(n, v)| v.map(|v| format!("--{n}={v}")))
            .collect();
        let refs: Vec<&str> = owned.iter().map(String::as_str).collect();
        self.cmd("create", &refs)
    }

    #[track_caller]
    pub fn create(&self, asset: &Asset, winners: u32) -> Made {
        self.create_made(self.create_with(asset, winners, &[]))
    }

    #[track_caller]
    pub fn create_made(&self, out: Out) -> Made {
        out.ok();
        let bounty: Address = out.must_field("bounty").parse().expect("a bounty address");
        let id: u64 = out.must_field("id").parse().expect("a numeric id");
        Made { bounty, id, out }
    }

    pub fn solution_file(&self, name: &str, text: &str) -> PathBuf {
        self.write(name, text)
    }

    /// `commit` of the default solution into the store, as `who`.
    pub fn commit(&self, bounty: &Address, who: &Actor, solution: &Path, extra: &[&str]) -> Out {
        let (b, k, s, st) = (
            bounty.to_string(),
            who.file(),
            path_str(solution),
            path_str(&self.store()),
        );
        let mut args = vec![
            b.as_str(),
            "--keypair",
            &k,
            "--solution",
            &s,
            "--store",
            &st,
        ];
        args.extend_from_slice(extra);
        self.cmd("commit", &args)
    }

    pub fn reveal(&self, bounty: &Address, who: &Actor, extra: &[&str]) -> Out {
        let (b, k, st) = (bounty.to_string(), who.file(), path_str(&self.store()));
        let mut args = vec![b.as_str(), "--keypair", &k, "--store", &st];
        args.extend_from_slice(extra);
        self.cmd("reveal", &args)
    }

    pub fn simple(&self, sub: &str, bounty: &Address, who: &Actor, extra: &[&str]) -> Out {
        let (b, k) = (bounty.to_string(), who.file());
        let mut args = vec![b.as_str(), "--keypair", &k];
        args.extend_from_slice(extra);
        self.cmd(sub, &args)
    }

    pub fn status(&self, bounty: &Address, extra: &[&str]) -> Out {
        let b = bounty.to_string();
        let mut args = vec![b.as_str()];
        args.extend_from_slice(extra);
        self.cmd("status", &args)
    }

    /// Signatures landed since `mark`, as printed.
    pub fn mark(&self) -> usize {
        self.chain().landed().len()
    }

    pub fn landed_since(&self, mark: usize) -> Vec<String> {
        self.chain().landed()[mark..]
            .iter()
            .map(|l| l.signature.to_string())
            .collect()
    }

    /// Asserts that `out` printed the signature of every transaction that landed since `mark`,
    /// and no other.
    #[track_caller]
    pub fn assert_printed_landed(&self, out: &Out, mark: usize) {
        let mut want = self.landed_since(mark);
        let mut got = out.signatures();
        want.sort();
        want.dedup();
        got.sort();
        got.dedup();
        assert_eq!(
            got,
            want,
            "the `signature:` lines are the landed transactions\n{}",
            out.transcript()
        );
    }

    /// The fee a landed transaction paid, by its signature as printed.
    #[track_caller]
    pub fn fee_of(&self, signature: &str) -> i128 {
        self.chain()
            .landed()
            .iter()
            .find(|l| l.signature.to_string() == signature)
            .unwrap_or_else(|| panic!("{signature} did not land"))
            .fee()
    }

    /// The solver's side of the full default flow: both commit, then reveal and claim.
    pub fn commit_both(&self, bounty: &Address, a: &Actor, b: &Actor) {
        let s = self.solution_file("solution.txt", &solution_text());
        self.commit(bounty, a, &s, &[]).ok();
        self.commit(bounty, b, &s, &[]).ok();
    }
}

/// Runs `$name(kind)` as one test for each of SOL, SPL Token and Token-2022.
#[macro_export]
macro_rules! per_kind {
    ($name:ident) => {
        mod $name {
            use super::*;
            #[test]
            fn sol() {
                super::$name(Kind::Sol)
            }
            #[test]
            fn spl_token() {
                super::$name(Kind::Spl)
            }
            #[test]
            fn token_2022() {
                super::$name(Kind::T22)
            }
        }
    };
}

/// The `prize_per_winner` field of a Bounty.
pub fn prize_of(data: &[u8]) -> u64 {
    u64::from_le_bytes(data[116..124].try_into().unwrap())
}
pub fn commit_deadline_of(data: &[u8]) -> i64 {
    i64::from_le_bytes(data[132..140].try_into().unwrap())
}
pub fn reveal_deadline_of(data: &[u8]) -> i64 {
    i64::from_le_bytes(data[140..148].try_into().unwrap())
}
pub fn max_winners_of(data: &[u8]) -> u8 {
    data[5]
}
pub fn commit_count_of(data: &[u8]) -> u32 {
    u32::from_le_bytes(data[148..152].try_into().unwrap())
}
pub fn winners_len_of(data: &[u8]) -> u8 {
    data[6]
}
pub fn claimed_of(data: &[u8]) -> u8 {
    data[7]
}
pub fn creator_of(data: &[u8]) -> Address {
    Address::new_from_array(data[12..44].try_into().unwrap())
}
/// The commitment and the sequence number of a Submission.
pub fn submission_commitment(data: &[u8]) -> [u8; 32] {
    data[68..100].try_into().unwrap()
}
pub fn submission_seq(data: &[u8]) -> u32 {
    u32::from_le_bytes(data[100..104].try_into().unwrap())
}
pub fn submission_state(data: &[u8]) -> u8 {
    data[3]
}
