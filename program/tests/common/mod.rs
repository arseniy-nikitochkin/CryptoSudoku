//! Shared helpers for the SOL path tests.
//!
//! Everything here is written from `docs/spec.md` (5.1 layouts, 5.3 argument
//! encoding, 5.5 commitment). Account layouts are built by byte offset, PDAs are
//! derived with the runtime's own routine, and the commitment is computed with
//! SHA-256 directly, so none of it relies on the program's own code. The program
//! crate is used only for its program id.

#![allow(dead_code)]

pub mod plonk;
pub mod proof;
pub mod token;
pub mod upload;

use litesvm::{types::TransactionResult, LiteSVM};
use mollusk_svm::{result::InstructionResult, Mollusk};
use solana_account::Account;
use solana_address::Address;
pub use solana_instruction::error::InstructionError;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;

// ---------------------------------------------------------------------------
// Constants of spec 5.2 and the error codes of program/src/error.rs
// ---------------------------------------------------------------------------

pub const MIN_COMMIT_WINDOW: i64 = 60;
pub const REVEAL_GAP: i64 = 60;
pub const MIN_REVEAL_WINDOW: i64 = 3_600;
pub const MAX_SCHEDULE: i64 = 365 * 24 * 3_600;

/// The clock's `unix_timestamp` at the start of every test.
pub const NOW: i64 = 1_700_000_000;
/// The clock's slot at the start of every test.
pub const SLOT: u64 = 1_000;
/// Default `commit_deadline`.
pub const CD: i64 = NOW + 1_000;
/// Default `reveal_deadline`.
pub const RD: i64 = NOW + 100_000;
/// First second at which `reveal` is accepted for the default schedule.
pub const REVEAL_OPENS: i64 = CD + REVEAL_GAP;
/// `created_slot` of fixture bounties (earlier than `SLOT`).
pub const CREATED_SLOT: u64 = 500;
/// Default `prize_per_winner`.
pub const PRIZE: u64 = 10_000_000;

pub const BOUNTY_LEN: usize = 536;
pub const SUBMISSION_LEN: usize = 112;

/// Error codes, `ProgramError::Custom(code)` (program/src/error.rs).
pub mod code {
    pub const UNSUPPORTED_VERSION: u32 = 6000;
    pub const UNSUPPORTED_MODE: u32 = 6001;
    pub const INVALID_BOARD: u32 = 6002;
    pub const INVALID_GIVENS: u32 = 6003;
    pub const INVALID_WINNER_COUNT: u32 = 6004;
    pub const INVALID_PRIZE: u32 = 6005;
    pub const INVALID_SCHEDULE: u32 = 6006;
    pub const AMOUNT_OVERFLOW: u32 = 6007;
    pub const WRONG_ASSET: u32 = 6008;
    pub const COMMIT_CLOSED: u32 = 6014;
    pub const REVEAL_NOT_OPEN: u32 = 6015;
    pub const REVEAL_CLOSED: u32 = 6016;
    pub const CLAIM_NOT_OPEN: u32 = 6017;
    pub const CLOSE_NOT_ALLOWED: u32 = 6018;
    pub const COMMITMENT_MISMATCH: u32 = 6019;
    pub const INVALID_SOLUTION: u32 = 6020;
    pub const ALREADY_VERIFIED: u32 = 6021;
    pub const STALE_SUBMISSION: u32 = 6022;
    pub const NOT_A_WINNER: u32 = 6023;
    pub const ACCOUNT_NOT_WRITABLE: u32 = 6024;
    pub const INVALID_ACCOUNT_SIZE: u32 = 6025;
    pub const INVALID_SOLUTION_LENGTH: u32 = 6026;
    pub const NOT_VERIFIED: u32 = 6027;
    pub const BOUNTY_MISMATCH: u32 = 6028;
    pub const UNSUPPORTED_SCHEME: u32 = 6032;
    pub const BOUNTY_EXPIRED: u32 = 6033;
    pub const BOUNTY_FULL: u32 = 6034;
    pub const ALREADY_WON: u32 = 6035;
    pub const INVALID_PROOF_LENGTH: u32 = 6036;
    pub const INVALID_PROOF_POINT: u32 = 6037;
    pub const INVALID_PROOF: u32 = 6038;
    pub const INVALID_VERIFYING_KEY: u32 = 6039;
    pub const UPLOAD_OUT_OF_BOUNDS: u32 = 6040;
}

/// `ProgramError::NotEnoughAccountKeys` as the runtime reports it. The variant
/// is deprecated in favour of `MissingAccount`, but it is the one the program's
/// `ProgramError` converts to.
#[allow(deprecated)]
pub fn not_enough_account_keys() -> InstructionError {
    InstructionError::NotEnoughAccountKeys
}

pub fn custom(code: u32) -> InstructionError {
    InstructionError::Custom(code)
}

// ---------------------------------------------------------------------------
// Addresses, rent, program
// ---------------------------------------------------------------------------

pub fn program_id() -> Address {
    Address::try_from(sudoku_bounty::ID.as_ref()).expect("program id is 32 bytes")
}

pub fn system_program() -> Address {
    Address::default()
}

/// Rent-exempt minimum: `(128 + len) * 3480 * 2` lamports for the default rent.
pub fn rent(len: usize) -> u64 {
    (128 + len as u64) * 3_480 * 2
}

pub fn bounty_pda(creator: &Address, id: u64) -> (Address, u8) {
    Address::find_program_address(
        &[b"bounty", creator.as_ref(), &id.to_le_bytes()],
        &program_id(),
    )
}

pub fn submission_pda(bounty: &Address, solver: &Address) -> (Address, u8) {
    Address::find_program_address(
        &[b"submission", bounty.as_ref(), solver.as_ref()],
        &program_id(),
    )
}

pub fn unique() -> Address {
    Address::new_unique()
}

/// The commitment of spec 5.5, computed directly with SHA-256.
pub fn commitment(bounty: &Address, solver: &Address, solution: &[u8]) -> [u8; 32] {
    solana_sha256_hasher::hashv(&[
        b"sudoku-bounty/commit/v1",
        bounty.as_ref(),
        solver.as_ref(),
        solution,
    ])
    .to_bytes()
}

/// The build command of each binary the tests load (spec 10). A missing file
/// fails the test with it; no test skips.
pub const BUILD_DEFAULT: &str =
    "cargo build-sbf --manifest-path program/Cargo.toml --tools-version v1.57";
pub const BUILD_DEVNET: &str = "cargo build-sbf --manifest-path program/Cargo.toml \
     --tools-version v1.57 --features devnet-test-keys --sbf-out-dir target/deploy-devnet";
pub const BUILD_HARNESS: &str = "cargo build-sbf \
     --manifest-path program/tests/verifier-harness/Cargo.toml --tools-version v1.57 \
     --sbf-out-dir target/deploy-harness";

/// Reads a built program, or fails the test with the command that builds it.
pub fn read_built(path: &str, build: &str) -> Vec<u8> {
    std::fs::read(path)
        .unwrap_or_else(|e| panic!("cannot read {path}: {e}. Build the program first: {build}"))
}

/// The build of `cargo build-sbf`: no proof scheme (spec 15.6).
pub fn elf() -> Vec<u8> {
    let dir = std::env::var("SBF_OUT_DIR")
        .unwrap_or_else(|_| concat!(env!("CARGO_MANIFEST_DIR"), "/../target/deploy").to_string());
    read_built(&format!("{dir}/sudoku_bounty.so"), BUILD_DEFAULT)
}

/// The build with `devnet-test-keys`, the only one that verifies a proof.
pub fn elf_devnet() -> Vec<u8> {
    read_built(
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../target/deploy-devnet/sudoku_bounty.so"
        ),
        BUILD_DEVNET,
    )
}

// ---------------------------------------------------------------------------
// Boards
// ---------------------------------------------------------------------------

pub fn board_side(box_side: u8) -> usize {
    usize::from(box_side) * usize::from(box_side)
}

/// A valid solved board: cell (r, c) holds `(b * (r % b) + r / b + c) % n + 1`.
pub fn solution(box_side: u8) -> Vec<u8> {
    let b = usize::from(box_side);
    let n = b * b;
    let mut cells = Vec::with_capacity(n * n);
    for r in 0..n {
        for c in 0..n {
            cells.push(((b * (r % b) + r / b + c) % n + 1) as u8);
        }
    }
    cells
}

/// Givens taken from `solution`: every third cell is left empty.
pub fn givens(box_side: u8) -> Vec<u8> {
    let mut cells = solution(box_side);
    for (i, cell) in cells.iter_mut().enumerate() {
        if i % 3 == 0 {
            *cell = 0;
        }
    }
    cells
}

/// A valid solved board that disagrees with `givens` wherever a given is 1 or 2
/// (values 1 and 2 swapped).
pub fn other_solution(box_side: u8) -> Vec<u8> {
    solution(box_side)
        .into_iter()
        .map(|v| match v {
            1 => 2,
            2 => 1,
            v => v,
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Account layouts (spec 5.1), by byte offset
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct BountyState {
    pub discriminator: u8,
    pub version: u8,
    pub bump: u8,
    pub asset: u8,
    pub box_side: u8,
    pub max_winners: u8,
    pub claimed: u8,
    pub refunded: u8,
    pub mode: u8,
    pub scheme: u16,
    /// `winners_len` when it is not `winners.len()`: in proof mode `winners`
    /// stays zero while the count rises.
    pub winners_len: Option<u8>,
    pub creator: Address,
    pub mint: Address,
    pub vault: Address,
    pub id: u64,
    pub prize: u64,
    pub created_slot: u64,
    pub commit_deadline: i64,
    pub reveal_deadline: i64,
    pub commit_count: u32,
    pub winners: Vec<u32>,
    pub cells: Vec<u8>,
}

impl BountyState {
    /// A fresh 4x4 bounty with one winner, canonical bump, default schedule.
    pub fn new(creator: &Address, id: u64) -> Self {
        let (_, bump) = bounty_pda(creator, id);
        BountyState {
            discriminator: 1,
            version: 1,
            bump,
            asset: 0,
            box_side: 2,
            max_winners: 1,
            claimed: 0,
            refunded: 0,
            mode: 0,
            scheme: 0,
            winners_len: None,
            creator: *creator,
            mint: Address::default(),
            vault: Address::default(),
            id,
            prize: PRIZE,
            created_slot: CREATED_SLOT,
            commit_deadline: CD,
            reveal_deadline: RD,
            commit_count: 0,
            winners: vec![],
            cells: givens(2),
        }
    }

    pub fn with_box(mut self, box_side: u8) -> Self {
        self.box_side = box_side;
        self.cells = givens(box_side);
        self
    }

    pub fn address(&self) -> Address {
        bounty_pda(&self.creator, self.id).0
    }

    pub fn bytes(&self) -> Vec<u8> {
        assert!(self.winners.len() <= 32);
        let mut d = vec![0u8; BOUNTY_LEN];
        d[0] = self.discriminator;
        d[1] = self.version;
        d[2] = self.bump;
        d[3] = self.asset;
        d[4] = self.box_side;
        d[5] = self.max_winners;
        d[6] = self.winners_len.unwrap_or(self.winners.len() as u8);
        d[7] = self.claimed;
        d[8] = self.refunded;
        d[9] = self.mode;
        d[10..12].copy_from_slice(&self.scheme.to_le_bytes());
        d[12..44].copy_from_slice(self.creator.as_ref());
        d[44..76].copy_from_slice(self.mint.as_ref());
        d[76..108].copy_from_slice(self.vault.as_ref());
        d[108..116].copy_from_slice(&self.id.to_le_bytes());
        d[116..124].copy_from_slice(&self.prize.to_le_bytes());
        d[124..132].copy_from_slice(&self.created_slot.to_le_bytes());
        d[132..140].copy_from_slice(&self.commit_deadline.to_le_bytes());
        d[140..148].copy_from_slice(&self.reveal_deadline.to_le_bytes());
        d[148..152].copy_from_slice(&self.commit_count.to_le_bytes());
        for (i, w) in self.winners.iter().enumerate() {
            d[152 + 4 * i..156 + 4 * i].copy_from_slice(&w.to_le_bytes());
        }
        d[280..280 + self.cells.len()].copy_from_slice(&self.cells);
        d
    }

    /// An account owned by the program holding a fresh pool: rent plus
    /// `prize * max_winners`.
    pub fn account(&self) -> Account {
        self.account_with(rent(BOUNTY_LEN) + self.prize * u64::from(self.max_winners))
    }

    pub fn account_with(&self, lamports: u64) -> Account {
        Account {
            lamports,
            data: self.bytes(),
            owner: program_id(),
            executable: false,
            rent_epoch: 0,
        }
    }

    pub fn keyed(&self) -> (Address, Account) {
        (self.address(), self.account())
    }

    /// Parses the fields back out of account data, for assertions.
    pub fn parse(data: &[u8]) -> Self {
        assert_eq!(data.len(), BOUNTY_LEN, "bounty data length");
        let addr = |r: std::ops::Range<usize>| Address::try_from(&data[r]).unwrap();
        let u64_at = |o: usize| u64::from_le_bytes(data[o..o + 8].try_into().unwrap());
        let winners_len = usize::from(data[6]);
        BountyState {
            discriminator: data[0],
            version: data[1],
            bump: data[2],
            asset: data[3],
            box_side: data[4],
            max_winners: data[5],
            claimed: data[7],
            refunded: data[8],
            mode: data[9],
            scheme: u16::from_le_bytes([data[10], data[11]]),
            winners_len: None,
            creator: addr(12..44),
            mint: addr(44..76),
            vault: addr(76..108),
            id: u64_at(108),
            prize: u64_at(116),
            created_slot: u64_at(124),
            commit_deadline: u64_at(132) as i64,
            reveal_deadline: u64_at(140) as i64,
            commit_count: u32::from_le_bytes(data[148..152].try_into().unwrap()),
            winners: (0..winners_len)
                .map(|i| u32::from_le_bytes(data[152 + 4 * i..156 + 4 * i].try_into().unwrap()))
                .collect(),
            cells: data[280..536].to_vec(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct SubState {
    pub discriminator: u8,
    pub version: u8,
    pub bump: u8,
    pub state: u8,
    pub bounty: Address,
    pub solver: Address,
    pub commitment: [u8; 32],
    pub seq: u32,
    pub bounty_created_slot: u64,
}

pub const COMMITTED: u8 = 1;
pub const VERIFIED: u8 = 2;

impl SubState {
    /// A Committed submission of `solver` to `bounty`, committed to
    /// `solution` with sequence number `seq`.
    pub fn new(bounty: &BountyState, solver: &Address, seq: u32, solution: &[u8]) -> Self {
        let baddr = bounty.address();
        let (_, bump) = submission_pda(&baddr, solver);
        SubState {
            discriminator: 2,
            version: 1,
            bump,
            state: COMMITTED,
            bounty: baddr,
            solver: *solver,
            commitment: commitment(&baddr, solver, solution),
            seq,
            bounty_created_slot: bounty.created_slot,
        }
    }

    pub fn verified(mut self) -> Self {
        self.state = VERIFIED;
        self
    }

    pub fn address(&self) -> Address {
        submission_pda(&self.bounty, &self.solver).0
    }

    pub fn bytes(&self) -> Vec<u8> {
        let mut d = vec![0u8; SUBMISSION_LEN];
        d[0] = self.discriminator;
        d[1] = self.version;
        d[2] = self.bump;
        d[3] = self.state;
        d[4..36].copy_from_slice(self.bounty.as_ref());
        d[36..68].copy_from_slice(self.solver.as_ref());
        d[68..100].copy_from_slice(&self.commitment);
        d[100..104].copy_from_slice(&self.seq.to_le_bytes());
        d[104..112].copy_from_slice(&self.bounty_created_slot.to_le_bytes());
        d
    }

    pub fn account(&self) -> Account {
        Account {
            lamports: rent(SUBMISSION_LEN),
            data: self.bytes(),
            owner: program_id(),
            executable: false,
            rent_epoch: 0,
        }
    }

    pub fn keyed(&self) -> (Address, Account) {
        (self.address(), self.account())
    }

    pub fn parse(data: &[u8]) -> Self {
        assert_eq!(data.len(), SUBMISSION_LEN, "submission data length");
        SubState {
            discriminator: data[0],
            version: data[1],
            bump: data[2],
            state: data[3],
            bounty: Address::try_from(&data[4..36]).unwrap(),
            solver: Address::try_from(&data[36..68]).unwrap(),
            commitment: data[68..100].try_into().unwrap(),
            seq: u32::from_le_bytes(data[100..104].try_into().unwrap()),
            bounty_created_slot: u64::from_le_bytes(data[104..112].try_into().unwrap()),
        }
    }
}

// ---------------------------------------------------------------------------
// Instruction encoding (spec 5.3, program/src/instruction.rs for the numbers)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct CreateArgs {
    pub id: u64,
    pub box_side: u8,
    pub max_winners: u8,
    pub mode: u8,
    pub scheme: u16,
    pub prize: u64,
    pub commit_deadline: i64,
    pub reveal_deadline: i64,
    pub cells: Vec<u8>,
}

impl CreateArgs {
    pub fn new(id: u64) -> Self {
        CreateArgs {
            id,
            box_side: 2,
            max_winners: 1,
            mode: 0,
            scheme: 0,
            prize: PRIZE,
            commit_deadline: CD,
            reveal_deadline: RD,
            cells: givens(2),
        }
    }

    pub fn data(&self) -> Vec<u8> {
        let mut d = vec![0u8];
        d.extend_from_slice(&self.id.to_le_bytes());
        d.push(self.box_side);
        d.push(self.max_winners);
        d.push(self.mode);
        d.extend_from_slice(&self.scheme.to_le_bytes());
        d.extend_from_slice(&self.prize.to_le_bytes());
        d.extend_from_slice(&self.commit_deadline.to_le_bytes());
        d.extend_from_slice(&self.reveal_deadline.to_le_bytes());
        d.extend_from_slice(&(self.cells.len() as u32).to_le_bytes());
        d.extend_from_slice(&self.cells);
        d
    }

    /// The Bounty the program must write for these arguments.
    pub fn expected(&self, creator: &Address, slot: u64) -> BountyState {
        let mut b = BountyState::new(creator, self.id);
        b.box_side = self.box_side;
        b.max_winners = self.max_winners;
        b.mode = self.mode;
        b.scheme = self.scheme;
        b.prize = self.prize;
        b.created_slot = slot;
        b.commit_deadline = self.commit_deadline;
        b.reveal_deadline = self.reveal_deadline;
        b.cells = self.cells.clone();
        b
    }
}

fn meta(addr: &Address, signer: bool, writable: bool) -> AccountMeta {
    AccountMeta {
        pubkey: *addr,
        is_signer: signer,
        is_writable: writable,
    }
}

pub fn create_ix(creator: &Address, bounty: &Address, args: &CreateArgs) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: vec![
            meta(creator, true, true),
            meta(bounty, false, true),
            meta(&system_program(), false, false),
        ],
        data: args.data(),
    }
}

pub fn commit_ix(
    solver: &Address,
    bounty: &Address,
    submission: &Address,
    commitment: &[u8; 32],
) -> Instruction {
    let mut data = vec![2u8];
    data.extend_from_slice(commitment);
    Instruction {
        program_id: program_id(),
        accounts: vec![
            meta(solver, true, true),
            meta(bounty, false, true),
            meta(submission, false, true),
            meta(&system_program(), false, false),
        ],
        data,
    }
}

pub fn reveal_ix(
    solver: &Address,
    bounty: &Address,
    submission: &Address,
    solution: &[u8],
) -> Instruction {
    let mut data = vec![3u8];
    data.extend_from_slice(&(solution.len() as u32).to_le_bytes());
    data.extend_from_slice(solution);
    Instruction {
        program_id: program_id(),
        accounts: vec![
            meta(solver, true, false),
            meta(bounty, false, true),
            meta(submission, false, true),
        ],
        data,
    }
}

pub fn claim_ix(solver: &Address, bounty: &Address, submission: &Address) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: vec![
            meta(solver, false, true),
            meta(bounty, false, true),
            meta(submission, false, true),
        ],
        data: vec![4u8],
    }
}

pub fn close_bounty_ix(creator: &Address, bounty: &Address) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: vec![meta(creator, true, true), meta(bounty, false, true)],
        data: vec![6u8],
    }
}

pub fn close_submission_ix(
    solver: &Address,
    submission: &Address,
    bounty: &Address,
) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: vec![
            meta(solver, true, true),
            meta(submission, false, true),
            meta(bounty, false, false),
        ],
        data: vec![8u8],
    }
}

// ---------------------------------------------------------------------------
// Mollusk
// ---------------------------------------------------------------------------

pub fn mollusk() -> Mollusk {
    mollusk_from(&elf())
}

/// Mollusk with the build that has the devnet test keys.
pub fn mollusk_devnet() -> Mollusk {
    mollusk_from(&elf_devnet())
}

pub fn mollusk_devnet_at(unix_timestamp: i64) -> Mollusk {
    let mut m = mollusk_devnet();
    m.sysvars.clock.unix_timestamp = unix_timestamp;
    m
}

fn mollusk_from(elf: &[u8]) -> Mollusk {
    let mut m = Mollusk::default();
    m.add_program_with_loader_and_elf(
        &program_id(),
        &mollusk_svm::program::loader_keys::LOADER_V3,
        elf,
    );
    m.sysvars.clock.unix_timestamp = NOW;
    m.sysvars.clock.slot = SLOT;
    m
}

pub fn mollusk_at(unix_timestamp: i64) -> Mollusk {
    let mut m = mollusk();
    m.sysvars.clock.unix_timestamp = unix_timestamp;
    m
}

/// A system-owned account with `lamports` and no data.
pub fn wallet(lamports: u64) -> Account {
    Account {
        lamports,
        data: vec![],
        owner: system_program(),
        executable: false,
        rent_epoch: 0,
    }
}

pub fn system_account() -> (Address, Account) {
    mollusk_svm::program::keyed_account_for_system_program()
}

/// One instruction with the accounts it needs, ready to run and to tamper with.
pub struct Case {
    pub ix: Instruction,
    pub accounts: Vec<(Address, Account)>,
}

impl Case {
    pub fn new(ix: Instruction, mut accounts: Vec<(Address, Account)>) -> Self {
        if !accounts.iter().any(|(a, _)| *a == system_program()) {
            accounts.push(system_account());
        }
        Case { ix, accounts }
    }

    pub fn account_mut(&mut self, addr: &Address) -> &mut Account {
        &mut self
            .accounts
            .iter_mut()
            .find(|(a, _)| a == addr)
            .unwrap_or_else(|| panic!("no account {addr}"))
            .1
    }

    pub fn account(&self, addr: &Address) -> &Account {
        &self
            .accounts
            .iter()
            .find(|(a, _)| a == addr)
            .unwrap_or_else(|| panic!("no account {addr}"))
            .1
    }

    /// Position `idx` of the instruction is passed with this signer flag.
    pub fn signer(mut self, idx: usize, signer: bool) -> Self {
        self.ix.accounts[idx].is_signer = signer;
        self
    }

    pub fn writable(mut self, idx: usize, writable: bool) -> Self {
        self.ix.accounts[idx].is_writable = writable;
        self
    }

    /// Passes `account` at position `idx` of the instruction, at address `addr`.
    pub fn put(mut self, idx: usize, addr: Address, account: Account) -> Self {
        self.ix.accounts[idx].pubkey = addr;
        self.accounts.retain(|(a, _)| *a != addr);
        self.accounts.push((addr, account));
        self
    }

    /// Replaces the account at position `idx` with a copy of `account`,
    /// keeping its address.
    pub fn replace(mut self, idx: usize, account: Account) -> Self {
        let addr = self.ix.accounts[idx].pubkey;
        *self.account_mut(&addr) = account;
        self
    }

    pub fn data(mut self, data: Vec<u8>) -> Self {
        self.ix.data = data;
        self
    }

    pub fn run(&self, m: &Mollusk) -> InstructionResult {
        m.process_instruction(&self.ix, &self.accounts)
    }
}

pub fn assert_ok(res: &InstructionResult) {
    assert_eq!(res.raw_result, Ok(()), "expected success");
}

pub fn assert_err(res: &InstructionResult, expected: InstructionError) {
    assert_eq!(res.raw_result, Err(expected), "wrong result");
}

pub fn assert_custom(res: &InstructionResult, code: u32) {
    assert_err(res, custom(code));
}

pub fn lamports_of(res: &InstructionResult, addr: &Address) -> u64 {
    res.get_account(addr)
        .unwrap_or_else(|| panic!("no resulting account {addr}"))
        .lamports
}

pub fn data_of<'a>(res: &'a InstructionResult, addr: &Address) -> &'a [u8] {
    &res.get_account(addr)
        .unwrap_or_else(|| panic!("no resulting account {addr}"))
        .data
}

/// The account was closed: no lamports, no data, owned by the System Program.
pub fn assert_closed(res: &InstructionResult, addr: &Address) {
    let a = res
        .get_account(addr)
        .unwrap_or_else(|| panic!("no resulting account {addr}"));
    assert_eq!(a.lamports, 0, "closed account keeps lamports");
    assert!(a.data.is_empty(), "closed account keeps data");
    assert_eq!(a.owner, system_program(), "closed account keeps owner");
}

// ---------------------------------------------------------------------------
// Case builders: a valid instruction for each SOL instruction
// ---------------------------------------------------------------------------

pub fn create_case(creator: &Address, args: &CreateArgs) -> Case {
    let (bounty, _) = bounty_pda(creator, args.id);
    Case::new(
        create_ix(creator, &bounty, args),
        vec![(*creator, wallet(100_000_000_000)), (bounty, wallet(0))],
    )
}

pub fn commit_case(
    bounty: &BountyState,
    solver: &Address,
    commitment: &[u8; 32],
    existing: Option<&SubState>,
) -> Case {
    let (sub_addr, _) = submission_pda(&bounty.address(), solver);
    let sub_acct = match existing {
        Some(s) => s.account(),
        None => wallet(0),
    };
    Case::new(
        commit_ix(solver, &bounty.address(), &sub_addr, commitment),
        vec![
            (*solver, wallet(100_000_000_000)),
            bounty.keyed(),
            (sub_addr, sub_acct),
        ],
    )
}

pub fn reveal_case(
    bounty: &BountyState,
    sub: &SubState,
    solver: &Address,
    solution: &[u8],
) -> Case {
    let (sub_addr, _) = submission_pda(&bounty.address(), solver);
    Case::new(
        reveal_ix(solver, &bounty.address(), &sub_addr, solution),
        vec![
            (*solver, wallet(1_000_000)),
            bounty.keyed(),
            (sub_addr, sub.account()),
        ],
    )
}

pub fn claim_case(bounty: &BountyState, sub: &SubState, solver: &Address) -> Case {
    let (sub_addr, _) = submission_pda(&bounty.address(), solver);
    Case::new(
        claim_ix(solver, &bounty.address(), &sub_addr),
        vec![
            (*solver, wallet(1_000_000)),
            bounty.keyed(),
            (sub_addr, sub.account()),
        ],
    )
}

pub fn close_bounty_case(bounty: &BountyState, creator: &Address) -> Case {
    Case::new(
        close_bounty_ix(creator, &bounty.address()),
        vec![(*creator, wallet(1_000_000)), bounty.keyed()],
    )
}

pub fn close_submission_case(
    sub: &SubState,
    solver: &Address,
    bounty: &Address,
    bounty_account: Account,
) -> Case {
    let (sub_addr, _) = submission_pda(&sub.bounty, solver);
    Case::new(
        close_submission_ix(solver, &sub_addr, bounty),
        vec![
            (*solver, wallet(1_000_000)),
            (sub_addr, sub.account()),
            (*bounty, bounty_account),
        ],
    )
}

// ---------------------------------------------------------------------------
// LiteSVM
// ---------------------------------------------------------------------------

pub struct Env {
    pub svm: LiteSVM,
    /// Pays every fee, so other balances change only by the program's moves.
    pub payer: Keypair,
}

impl Env {
    pub fn new() -> Self {
        Self::with_elf(&elf())
    }

    /// The runtime with the build that has the devnet test keys.
    pub fn new_devnet() -> Self {
        Self::with_elf(&elf_devnet())
    }

    pub fn with_elf(elf: &[u8]) -> Self {
        let mut svm = LiteSVM::new();
        svm.add_program(program_id(), elf).expect("load program");
        let payer = Keypair::new();
        svm.airdrop(&payer.pubkey(), 1_000_000_000_000).unwrap();
        let mut env = Env { svm, payer };
        env.set_slot(SLOT);
        env.set_time(NOW);
        env
    }

    pub fn set_time(&mut self, unix_timestamp: i64) {
        let mut clock = self.svm.get_sysvar::<solana_clock::Clock>();
        clock.unix_timestamp = unix_timestamp;
        self.svm.set_sysvar(&clock);
    }

    pub fn set_slot(&mut self, slot: u64) {
        let mut clock = self.svm.get_sysvar::<solana_clock::Clock>();
        clock.slot = slot;
        self.svm.set_sysvar(&clock);
    }

    /// Rent-exempt minimum of the runtime under test. LiteSVM's rent differs
    /// from Mollusk's default, so balances are never hard-coded.
    pub fn rent(&self, len: usize) -> u64 {
        self.svm.minimum_balance_for_rent_exemption(len)
    }

    pub fn time(&self) -> i64 {
        self.svm.get_sysvar::<solana_clock::Clock>().unix_timestamp
    }

    pub fn slot(&self) -> u64 {
        self.svm.get_sysvar::<solana_clock::Clock>().slot
    }

    /// A new keypair holding `lamports`.
    pub fn wallet(&mut self, lamports: u64) -> Keypair {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), lamports).unwrap();
        kp
    }

    pub fn balance(&self, addr: &Address) -> u64 {
        self.svm.get_balance(addr).unwrap_or(0)
    }

    pub fn account(&self, addr: &Address) -> Option<Account> {
        self.svm.get_account(addr)
    }

    /// Rewrites an account in place, as a test fixture.
    pub fn patch(&mut self, addr: &Address, f: impl FnOnce(&mut Account)) {
        let mut account = self.account(addr).expect("account to patch exists");
        f(&mut account);
        self.svm.set_account(*addr, account).unwrap();
    }

    /// Writes an arbitrary account, as a test fixture.
    pub fn put(&mut self, addr: &Address, account: Account) {
        self.svm.set_account(*addr, account).unwrap();
    }

    /// Sends one transaction paid by `payer` and signed by `signers` too.
    #[allow(clippy::result_large_err)]
    pub fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> TransactionResult {
        let mut all: Vec<&Keypair> = vec![&self.payer];
        all.extend(signers.iter().copied());
        let tx = Transaction::new_signed_with_payer(
            ixs,
            Some(&self.payer.pubkey()),
            &all,
            self.svm.latest_blockhash(),
        );
        let result = self.svm.send_transaction(tx);
        self.svm.expire_blockhash();
        result
    }

    /// Sends the transaction and panics, with logs, if it fails.
    pub fn send_ok(&mut self, ixs: &[Instruction], signers: &[&Keypair]) {
        if let Err(f) = self.send(ixs, signers) {
            panic!("transaction failed: {:?}\n{}", f.err, f.meta.pretty_logs());
        }
    }

    /// Sends the transaction and asserts that instruction `index` failed with
    /// `expected`.
    pub fn send_err(
        &mut self,
        ixs: &[Instruction],
        signers: &[&Keypair],
        index: u8,
        expected: InstructionError,
    ) {
        match self.send(ixs, signers) {
            Ok(meta) => panic!(
                "transaction succeeded, expected {expected:?}\n{}",
                meta.pretty_logs()
            ),
            Err(f) => assert_eq!(
                f.err,
                TransactionError::InstructionError(index, expected),
                "{}",
                f.meta.pretty_logs()
            ),
        }
    }

    // --- task-level helpers ------------------------------------------------

    pub fn create(&mut self, creator: &Keypair, args: &CreateArgs) -> Address {
        let bounty = bounty_pda(&creator.pubkey(), args.id).0;
        self.send_ok(&[create_ix(&creator.pubkey(), &bounty, args)], &[creator]);
        bounty
    }

    pub fn commit(&mut self, solver: &Keypair, bounty: &Address, commitment: &[u8; 32]) -> Address {
        let sub = submission_pda(bounty, &solver.pubkey()).0;
        self.send_ok(
            &[commit_ix(&solver.pubkey(), bounty, &sub, commitment)],
            &[solver],
        );
        sub
    }

    pub fn commit_solution(
        &mut self,
        solver: &Keypair,
        bounty: &Address,
        solution: &[u8],
    ) -> Address {
        let c = commitment(bounty, &solver.pubkey(), solution);
        self.commit(solver, bounty, &c)
    }

    pub fn reveal_ix(&self, solver: &Keypair, bounty: &Address, solution: &[u8]) -> Instruction {
        let sub = submission_pda(bounty, &solver.pubkey()).0;
        reveal_ix(&solver.pubkey(), bounty, &sub, solution)
    }

    pub fn claim_ix(&self, solver: &Address, bounty: &Address) -> Instruction {
        let sub = submission_pda(bounty, solver).0;
        claim_ix(solver, bounty, &sub)
    }

    pub fn bounty_state(&self, addr: &Address) -> BountyState {
        BountyState::parse(&self.account(addr).expect("bounty exists").data)
    }

    pub fn sub_state(&self, addr: &Address) -> SubState {
        SubState::parse(&self.account(addr).expect("submission exists").data)
    }

    /// The account does not exist, as after a close.
    pub fn assert_gone(&self, addr: &Address) {
        let a = self.account(addr);
        assert!(
            a.as_ref()
                .is_none_or(|a| a.lamports == 0 && a.data.is_empty()),
            "account {addr} should be closed, found {a:?}"
        );
    }
}

impl Default for Env {
    fn default() -> Self {
        Env::new()
    }
}

// ---------------------------------------------------------------------------
// A creator, a bounty and funded solvers in LiteSVM
// ---------------------------------------------------------------------------

pub const SOL: u64 = 1_000_000_000;

pub fn pk(kp: &Keypair) -> Address {
    kp.pubkey()
}

/// Creator, bounty and a few funded solvers.
pub struct World {
    /// Rent deposits of a Bounty and of a Submission, from the runtime's Rent.
    pub r: u64,
    pub rs: u64,
    pub env: Env,
    pub creator: Keypair,
    pub bounty: Address,
    pub solvers: Vec<Keypair>,
}

impl World {
    pub fn new(max_winners: u8, solvers: usize) -> Self {
        Self::with_board(max_winners, solvers, 2)
    }

    pub fn with_board(max_winners: u8, solvers: usize, box_side: u8) -> Self {
        let mut env = Env::new();
        let creator = env.wallet(10 * SOL);
        let args = CreateArgs {
            max_winners,
            box_side,
            cells: givens(box_side),
            ..CreateArgs::new(1)
        };
        let bounty = env.create(&creator, &args);
        let solvers = (0..solvers).map(|_| env.wallet(SOL)).collect();
        World {
            r: env.rent(BOUNTY_LEN),
            rs: env.rent(SUBMISSION_LEN),
            env,
            creator,
            bounty,
            solvers,
        }
    }

    pub fn sol(&self) -> Vec<u8> {
        solution(self.env.bounty_state(&self.bounty).box_side)
    }

    pub fn commit(&mut self, i: usize) {
        let sol = self.sol();
        let kp = Keypair::try_from(&self.solvers[i].to_bytes()[..]).unwrap();
        self.env.commit_solution(&kp, &self.bounty, &sol);
    }

    pub fn reveal_ix(&self, i: usize) -> solana_instruction::Instruction {
        self.env
            .reveal_ix(&self.solvers[i], &self.bounty, &self.sol())
    }

    pub fn claim_ix(&self, i: usize) -> solana_instruction::Instruction {
        self.env.claim_ix(&pk(&self.solvers[i]), &self.bounty)
    }

    pub fn sub(&self, i: usize) -> Address {
        submission_pda(&self.bounty, &pk(&self.solvers[i])).0
    }

    pub fn close_ix(&self) -> solana_instruction::Instruction {
        close_bounty_ix(&pk(&self.creator), &self.bounty)
    }

    pub fn close_sub_ix(&self, i: usize) -> solana_instruction::Instruction {
        close_submission_ix(&pk(&self.solvers[i]), &self.sub(i), &self.bounty)
    }

    pub fn bal(&self, kp: &Keypair) -> u64 {
        self.env.balance(&pk(kp))
    }

    pub fn bounty_lamports(&self) -> u64 {
        self.env.balance(&self.bounty)
    }
}
