//! Helpers shared by the client tests.
//!
//! Everything here comes from `docs/spec.md`: the PDA seeds (5.1), the
//! commitment (5.5), the account layouts of the token programs and the program
//! ids the spec names. PDAs are derived with the runtime's own routine and the
//! commitment with SHA-256 directly, so none of it relies on the client or on the
//! program crate.

#![allow(dead_code)]

use std::str::FromStr;

use litesvm::{types::TransactionResult, LiteSVM};
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{error::InstructionError, AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;
use sudoku_bounty_client::errors::SudokuBountyError;

// ---------------------------------------------------------------------------
// Constants of spec 5.2 and the clock every test starts from
// ---------------------------------------------------------------------------

pub const REVEAL_GAP: i64 = 60;
pub const BOUNTY_LEN: usize = 536;
pub const SUBMISSION_LEN: usize = 112;

/// The clock's `unix_timestamp` at the start of every test.
pub const NOW: i64 = 1_700_000_000;
/// The clock's slot at the start of every test.
pub const SLOT: u64 = 1_000;
pub const COMMIT_DEADLINE: i64 = NOW + 1_000;
pub const REVEAL_DEADLINE: i64 = NOW + 100_000;
/// First second at which `reveal` is accepted for the default schedule.
pub const REVEAL_OPENS: i64 = COMMIT_DEADLINE + REVEAL_GAP;
pub const PRIZE: u64 = 5_000_000;
pub const SOL: u64 = 1_000_000_000;

pub const DECIMALS: u8 = 6;
/// Tokens held by the creator's source account at the start.
pub const CREATOR_TOKENS: u64 = 1_000_000_000;

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

/// The deployed program's address, as given in the brief.
pub const PROGRAM_ID: &str = "Eby5azNebEU1Cpx5vuDmHf54T81soAH5yQL3MMRod18a";
pub const TOKEN_PROGRAM: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
pub const TOKEN_2022_PROGRAM: &str = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
pub const ATA_PROGRAM: &str = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

pub fn addr(s: &str) -> Address {
    Address::from_str(s).expect("valid base58 address")
}

pub fn program_id() -> Address {
    addr(PROGRAM_ID)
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

/// An address that differs from every other `n`'s; each one is a distinct
/// arithmetic sequence of bytes, so no two values share the whole array.
pub fn distinct(n: u8) -> Address {
    let mut bytes = [0u8; 32];
    for (i, b) in bytes.iter_mut().enumerate() {
        *b = n.wrapping_mul(31).wrapping_add(i as u8).wrapping_add(1);
    }
    Address::new_from_array(bytes)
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

/// The associated token account of `wallet` for `mint` (the standard seeds).
pub fn ata(wallet: &Address, token_program: &Address, mint: &Address) -> Address {
    Address::find_program_address(
        &[wallet.as_ref(), token_program.as_ref(), mint.as_ref()],
        &ata_program(),
    )
    .0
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

pub fn meta(address: &Address, signer: bool, writable: bool) -> AccountMeta {
    AccountMeta {
        pubkey: *address,
        is_signer: signer,
        is_writable: writable,
    }
}

// ---------------------------------------------------------------------------
// Boards (spec 5.5)
// ---------------------------------------------------------------------------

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

/// `cells` followed by zeros up to 256 bytes, as a Bounty stores them.
pub fn padded(cells: &[u8]) -> [u8; 256] {
    let mut out = [0u8; 256];
    out[..cells.len()].copy_from_slice(cells);
    out
}

// ---------------------------------------------------------------------------
// Token accounts, byte by byte
// ---------------------------------------------------------------------------

/// A mint's bytes: 82 bytes for SPL Token or an extension-free mint, otherwise
/// the Token-2022 extended layout (padding to 165, type byte 1, TLV entries).
pub fn mint_bytes(authority: &Address, decimals: u8, tlv: &[u8]) -> Vec<u8> {
    let mut d = vec![0u8; 82];
    d[0..4].copy_from_slice(&1u32.to_le_bytes());
    d[4..36].copy_from_slice(authority.as_ref());
    d[36..44].copy_from_slice(&1_000_000_000u64.to_le_bytes());
    d[44] = decimals;
    d[45] = 1;
    if !tlv.is_empty() {
        d.resize(165, 0);
        d.push(1);
        d.extend_from_slice(tlv);
    }
    d
}

pub fn mint_account(owner: &Address, tlv: &[u8]) -> Account {
    Account {
        lamports: 100_000_000,
        data: mint_bytes(&distinct(250), DECIMALS, tlv),
        owner: *owner,
        executable: false,
        rent_epoch: 0,
    }
}

/// A token account's bytes (state Initialized).
pub fn token_account(program: &Address, mint: &Address, owner: &Address, amount: u64) -> Account {
    let mut d = vec![0u8; 165];
    d[0..32].copy_from_slice(mint.as_ref());
    d[32..64].copy_from_slice(owner.as_ref());
    d[64..72].copy_from_slice(&amount.to_le_bytes());
    d[108] = 1;
    Account {
        lamports: 100_000_000,
        data: d,
        owner: *program,
        executable: false,
        rent_epoch: 0,
    }
}

pub fn amount_of(account: &Account) -> u64 {
    u64::from_le_bytes(account.data[64..72].try_into().unwrap())
}

// ---------------------------------------------------------------------------
// LiteSVM with the built program
// ---------------------------------------------------------------------------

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

pub struct Env {
    pub svm: LiteSVM,
    /// Pays every fee, so other balances change only by the program's moves.
    pub payer: Keypair,
}

impl Env {
    pub fn new() -> Self {
        let mut svm = LiteSVM::new();
        svm.add_program(program_id(), &elf()).expect("load program");
        let payer = Keypair::new();
        svm.airdrop(&payer.pubkey(), 1_000_000_000_000).unwrap();
        let mut env = Env { svm, payer };
        env.set_clock(SLOT, NOW);
        env
    }

    pub fn set_clock(&mut self, slot: u64, unix_timestamp: i64) {
        let mut clock = self.svm.get_sysvar::<solana_clock::Clock>();
        clock.slot = slot;
        clock.unix_timestamp = unix_timestamp;
        self.svm.set_sysvar(&clock);
    }

    /// Rent-exempt minimum of the runtime under test; never hard-coded.
    pub fn rent(&self, len: usize) -> u64 {
        self.svm.minimum_balance_for_rent_exemption(len)
    }

    /// A new keypair holding `lamports`.
    pub fn wallet(&mut self, lamports: u64) -> Keypair {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), lamports).unwrap();
        kp
    }

    pub fn balance(&self, address: &Address) -> u64 {
        self.svm.get_balance(address).unwrap_or(0)
    }

    pub fn account(&self, address: &Address) -> Option<Account> {
        self.svm.get_account(address)
    }

    /// Whether an account with data is at `address`; a closed one has none.
    pub fn exists(&self, address: &Address) -> bool {
        self.account(address)
            .is_some_and(|a| a.lamports > 0 || !a.data.is_empty())
    }

    pub fn data(&self, address: &Address) -> Vec<u8> {
        self.account(address)
            .unwrap_or_else(|| panic!("{address} does not exist"))
            .data
    }

    pub fn put(&mut self, address: &Address, account: Account) {
        self.svm.set_account(*address, account).unwrap();
    }

    pub fn token_balance(&self, address: &Address) -> u64 {
        amount_of(&self.account(address).expect("token account exists"))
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

    /// Sends the transaction and asserts that instruction 0 failed with the
    /// program error `expected`, by the client's name for it: the code on the
    /// wire must be the enum's value and must map back to the same variant.
    pub fn send_err(
        &mut self,
        ixs: &[Instruction],
        signers: &[&Keypair],
        expected: SudokuBountyError,
    ) {
        use num_traits::FromPrimitive;
        match self.send(ixs, signers) {
            Ok(meta) => panic!(
                "transaction succeeded, expected {expected:?}\n{}",
                meta.pretty_logs()
            ),
            Err(f) => {
                let TransactionError::InstructionError(0, InstructionError::Custom(code)) = f.err
                else {
                    panic!(
                        "expected {expected:?}, got {:?}\n{}",
                        f.err,
                        f.meta.pretty_logs()
                    );
                };
                assert_eq!(
                    SudokuBountyError::from_u32(code).as_ref(),
                    Some(&expected),
                    "code {code}\n{}",
                    f.meta.pretty_logs()
                );
                assert_eq!(code, expected.clone() as u32);
            }
        }
    }
}

impl Default for Env {
    fn default() -> Self {
        Env::new()
    }
}
