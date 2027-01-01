//! Helpers for the proof-upload tests (spec 15.10, 15.17): the upload's layout by
//! byte offset, the encoders of `resize_proof_upload`, `write_proof_upload`,
//! `close_proof_upload` and `submit_uploaded_proof_*`, real STARK proofs from
//! `sudoku-circuit-plonky3`, and fixtures for Mollusk and LiteSVM. Everything is
//! written from `docs/spec.md`; the program crate is used only for its id.
//!
//! STARK proofs are made once per wallet and kept, as `common::proof` does for
//! Groth16 proofs.

#![allow(dead_code)]

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;

use super::proof::*;
use super::token::*;
use super::*;

/// The scheme id of the STARK scheme (spec 15.17).
pub const STARK_SCHEME: u16 = 5;
/// Bytes before the proof (spec 15.10).
pub const HEADER: usize = 68;
/// The most an account grows in one instruction, and the most a program can
/// give a new one (spec 15.10).
pub const MAX_GROWTH: usize = 10_240;
/// The compute limit a STARK submission asks for (spec 15.17: about 520,000 used).
pub const STARK_LIMIT: u32 = 1_400_000;
/// A transaction's size limit (spec 5.8).
pub const TX_LIMIT: usize = 1_232;

pub fn upload_pda(bounty: &Address, solver: &Address) -> (Address, u8) {
    Address::find_program_address(&[b"proof", bounty.as_ref(), solver.as_ref()], &program_id())
}

// ---------------------------------------------------------------------------
// The account, by byte offset (spec 15.10)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UploadState {
    pub discriminator: u8,
    pub version: u8,
    pub bump: u8,
    pub reserved: u8,
    pub bounty: Address,
    pub solver: Address,
    pub proof: Vec<u8>,
}

impl UploadState {
    /// The upload of `solver` for `bounty` holding `proof`, canonical bump.
    pub fn new(bounty: &Address, solver: &Address, proof: Vec<u8>) -> Self {
        UploadState {
            discriminator: 4,
            version: 1,
            bump: upload_pda(bounty, solver).1,
            reserved: 0,
            bounty: *bounty,
            solver: *solver,
            proof,
        }
    }

    pub fn address(&self) -> Address {
        upload_pda(&self.bounty, &self.solver).0
    }

    pub fn bytes(&self) -> Vec<u8> {
        let mut d = vec![0u8; HEADER];
        d[0] = self.discriminator;
        d[1] = self.version;
        d[2] = self.bump;
        d[3] = self.reserved;
        d[4..36].copy_from_slice(self.bounty.as_ref());
        d[36..68].copy_from_slice(self.solver.as_ref());
        d.extend_from_slice(&self.proof);
        d
    }

    /// At the rent deposit of its size.
    pub fn account(&self) -> Account {
        self.account_with(rent(HEADER + self.proof.len()))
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

    pub fn parse(data: &[u8]) -> Self {
        assert!(data.len() >= HEADER, "upload data shorter than its header");
        UploadState {
            discriminator: data[0],
            version: data[1],
            bump: data[2],
            reserved: data[3],
            bounty: Address::try_from(&data[4..36]).unwrap(),
            solver: Address::try_from(&data[36..68]).unwrap(),
            proof: data[HEADER..].to_vec(),
        }
    }
}

/// A byte pattern with no two neighbours equal and no period shorter than 251,
/// so a byte that lands at another offset shows.
pub fn pattern(len: usize, seed: u8) -> Vec<u8> {
    (0..len)
        .map(|i| (i % 251) as u8 ^ seed.wrapping_mul(7).wrapping_add((i / 251) as u8))
        .collect()
}

// ---------------------------------------------------------------------------
// Instruction encoding (spec 15.10)
// ---------------------------------------------------------------------------

fn meta(addr: &Address, signer: bool, writable: bool) -> AccountMeta {
    AccountMeta {
        pubkey: *addr,
        is_signer: signer,
        is_writable: writable,
    }
}

pub fn resize_data(length: u32) -> Vec<u8> {
    let mut d = vec![12u8];
    d.extend_from_slice(&length.to_le_bytes());
    d
}

pub fn write_data(offset: u32, chunk: &[u8]) -> Vec<u8> {
    let mut d = vec![13u8];
    d.extend_from_slice(&offset.to_le_bytes());
    d.extend_from_slice(&(chunk.len() as u32).to_le_bytes());
    d.extend_from_slice(chunk);
    d
}

/// `resize_proof_upload`: solver (s, w), bounty, upload (w), System Program.
pub fn resize_ix(solver: &Address, bounty: &Address, upload: &Address, length: u32) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: vec![
            meta(solver, true, true),
            meta(bounty, false, false),
            meta(upload, false, true),
            meta(&system_program(), false, false),
        ],
        data: resize_data(length),
    }
}

/// `write_proof_upload`: solver (s), upload (w).
pub fn write_ix(solver: &Address, upload: &Address, offset: u32, chunk: &[u8]) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: vec![meta(solver, true, false), meta(upload, false, true)],
        data: write_data(offset, chunk),
    }
}

/// `close_proof_upload`: solver (s, w), upload (w).
pub fn close_upload_ix(solver: &Address, upload: &Address) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: vec![meta(solver, true, true), meta(upload, false, true)],
        data: vec![14u8],
    }
}

/// `submit_uploaded_proof_sol`: solver (s, w), bounty (w), winner record (w),
/// upload, System Program.
pub fn submit_uploaded_sol_ix(
    solver: &Address,
    bounty: &Address,
    record: &Address,
    upload: &Address,
) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: vec![
            meta(solver, true, true),
            meta(bounty, false, true),
            meta(record, false, true),
            meta(upload, false, false),
            meta(&system_program(), false, false),
        ],
        data: vec![15u8],
    }
}

/// `submit_uploaded_proof_token`: the accounts of `submit_proof_token` with the
/// upload, read-only, after the winner record.
#[allow(clippy::too_many_arguments)]
pub fn submit_uploaded_token_ix(
    solver: &Address,
    bounty: &Address,
    record: &Address,
    upload: &Address,
    mint: &Address,
    vault: &Address,
    destination: &Address,
    token_program: &Address,
) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: vec![
            meta(solver, true, true),
            meta(bounty, false, true),
            meta(record, false, true),
            meta(upload, false, false),
            meta(mint, false, false),
            meta(vault, false, true),
            meta(destination, false, true),
            meta(token_program, false, false),
            meta(&system_program(), false, false),
        ],
        data: vec![16u8],
    }
}

/// `SetComputeUnitLimit`.
pub fn compute_limit_ix(units: u32) -> Instruction {
    use std::str::FromStr;
    let mut data = vec![2u8];
    data.extend_from_slice(&units.to_le_bytes());
    Instruction {
        program_id: Address::from_str("ComputeBudget111111111111111111111111111111").unwrap(),
        accounts: vec![],
        data,
    }
}

/// `SetComputeUnitPrice`.
pub fn compute_price_ix(micro_lamports: u64) -> Instruction {
    use std::str::FromStr;
    let mut data = vec![3u8];
    data.extend_from_slice(&micro_lamports.to_le_bytes());
    Instruction {
        program_id: Address::from_str("ComputeBudget111111111111111111111111111111").unwrap(),
        accounts: vec![],
        data,
    }
}

// ---------------------------------------------------------------------------
// Sizes of transactions (spec 5.8, 15.17)
// ---------------------------------------------------------------------------

fn shortvec_len(n: usize) -> usize {
    if n < 0x80 {
        1
    } else if n < 0x4000 {
        2
    } else {
        3
    }
}

/// Wire size of a legacy transaction of `ixs` paid by `payer`.
pub fn tx_size(ixs: &[Instruction], payer: &Address) -> usize {
    let message = Message::new(ixs, Some(payer));
    let sigs = usize::from(message.header.num_required_signatures);
    shortvec_len(sigs) + 64 * sigs + message.serialize().len()
}

/// The longest chunk of one `write_proof_upload` that fits a transaction: by
/// search against the size of the transaction, not by formula. `separate_payer`
/// has another wallet pay the fees; `budget` adds the compute limit and price
/// instructions of the SDK (7.2).
pub fn max_chunk(separate_payer: bool, budget: bool) -> usize {
    let solver = unique();
    let upload = unique();
    let payer = if separate_payer { unique() } else { solver };
    let size_for = |len: usize| {
        let mut ixs = vec![];
        if budget {
            ixs.push(compute_limit_ix(200_000));
            ixs.push(compute_price_ix(1_000));
        }
        ixs.push(write_ix(&solver, &upload, 0, &vec![0u8; len]));
        tx_size(&ixs, &payer)
    };
    assert!(size_for(0) <= TX_LIMIT);
    let mut lo = 0usize;
    let mut hi = TX_LIMIT;
    while lo < hi {
        let mid = (lo + hi).div_ceil(2);
        if size_for(mid) <= TX_LIMIT {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    lo
}

// ---------------------------------------------------------------------------
// STARK proofs (spec 15.17)
// ---------------------------------------------------------------------------

fn arr16(v: &[u8]) -> [u8; 16] {
    v.try_into().expect("a 4x4 board has 16 cells")
}

/// A valid STARK proof of `solution(2)` for `givens(2)` and `wallet`, made once
/// and kept. Two calls return the same bytes.
pub fn stark_proof(wallet: &Address) -> Vec<u8> {
    type Cache = Mutex<HashMap<[u8; 32], Vec<u8>>>;
    static CACHE: OnceLock<Cache> = OnceLock::new();
    let key = wallet.to_bytes();
    if let Some(found) = CACHE
        .get_or_init(Default::default)
        .lock()
        .unwrap()
        .get(&key)
    {
        return found.clone();
    }
    let made = make_stark_proof(wallet);
    CACHE
        .get_or_init(Default::default)
        .lock()
        .unwrap()
        .insert(key, made.clone());
    made
}

/// A proof made now, with fresh randomness.
pub fn make_stark_proof(wallet: &Address) -> Vec<u8> {
    let entropy: [u8; 32] = Keypair::new().to_bytes()[..32].try_into().unwrap();
    sudoku_circuit_plonky3::prove(
        &wallet.to_bytes(),
        &arr16(&givens(2)),
        &arr16(&solution(2)),
        entropy,
    )
    .expect("the solution solves the puzzle")
}

/// How many `resize_proof_upload` instructions bring an upload to `proof_len`:
/// the first creates it with at most 10,240 bytes, each next adds at most as many.
pub fn resizes_needed(proof_len: usize) -> usize {
    (HEADER + proof_len).div_ceil(MAX_GROWTH).max(1)
}

// ---------------------------------------------------------------------------
// Mollusk
// ---------------------------------------------------------------------------

/// Mollusk with the devnet build, the real token programs, the clock at `t` and
/// the most compute a transaction may ask for.
pub fn mollusk_up(t: i64) -> mollusk_svm::Mollusk {
    let mut m = mollusk_tokens_devnet_at(t);
    m.compute_budget.compute_unit_limit = u64::from(STARK_LIMIT);
    m
}

/// The three instructions that touch an upload only, for Mollusk: a solver, a
/// bounty address (it may be anything, spec 15.10) and the upload at its PDA.
pub struct UploadFx {
    pub solver: Address,
    pub bounty: Address,
}

impl UploadFx {
    pub fn new() -> Self {
        UploadFx {
            solver: unique(),
            bounty: unique(),
        }
    }

    pub fn address(&self) -> Address {
        upload_pda(&self.bounty, &self.solver).0
    }

    /// An upload of this solver for this bounty holding `proof`.
    pub fn state(&self, proof: Vec<u8>) -> UploadState {
        UploadState::new(&self.bounty, &self.solver, proof)
    }

    /// `resize_proof_upload` with `upload` at the upload's address.
    pub fn resize_case(&self, length: u32, upload: Account) -> Case {
        let addr = self.address();
        Case::new(
            resize_ix(&self.solver, &self.bounty, &addr, length),
            vec![
                (self.solver, wallet(100_000_000_000)),
                (self.bounty, wallet(0)),
                (addr, upload),
            ],
        )
    }

    /// `resize_proof_upload` with nothing at the upload's address.
    pub fn create_case(&self, length: u32) -> Case {
        self.resize_case(length, wallet(0))
    }

    pub fn write_case(&self, offset: u32, chunk: &[u8], upload: Account) -> Case {
        let addr = self.address();
        Case::new(
            write_ix(&self.solver, &addr, offset, chunk),
            vec![(self.solver, wallet(1_000_000)), (addr, upload)],
        )
    }

    pub fn close_case(&self, upload: Account) -> Case {
        let addr = self.address();
        Case::new(
            close_upload_ix(&self.solver, &addr),
            vec![(self.solver, wallet(1_000_000)), (addr, upload)],
        )
    }
}

impl Default for UploadFx {
    fn default() -> Self {
        Self::new()
    }
}

impl ProofFx {
    pub fn upload_address(&self) -> Address {
        upload_pda(&self.bounty.address(), &self.solver).0
    }

    /// The upload of this solver for this bounty holding `proof`.
    pub fn upload(&self, proof: &[u8]) -> UploadState {
        UploadState::new(&self.bounty.address(), &self.solver, proof.to_vec())
    }

    /// `submit_uploaded_proof_sol` with `upload` at the upload's address and
    /// nothing at the record's.
    pub fn submit_uploaded_case(&self, upload: Account) -> Case {
        self.submit_uploaded_case_with(upload, wallet(0))
    }

    pub fn submit_uploaded_case_with(&self, upload: Account, record: Account) -> Case {
        let baddr = self.bounty.address();
        let raddr = self.record_address();
        let uaddr = self.upload_address();
        Case::new(
            submit_uploaded_sol_ix(&self.solver, &baddr, &raddr, &uaddr),
            vec![
                (self.solver, wallet(100_000_000)),
                self.bounty.keyed(),
                (raddr, record),
                (uaddr, upload),
            ],
        )
    }
}

impl ProofTokFx {
    pub fn upload_address(&self) -> Address {
        upload_pda(&self.tok.bounty.address(), &self.tok.solver).0
    }

    pub fn upload(&self, proof: &[u8]) -> UploadState {
        UploadState::new(&self.tok.bounty.address(), &self.tok.solver, proof.to_vec())
    }

    /// `submit_uploaded_proof_token`: the vault holds `vault_amount`, the
    /// destination is the solver's token account (holding 5), nothing at the
    /// record's address.
    pub fn submit_uploaded_case(&self, vault_amount: u64, upload: Account) -> Case {
        self.submit_uploaded_case_with(vault_amount, self.tok.solver_ata(5), wallet(0), upload)
    }

    pub fn submit_uploaded_case_with(
        &self,
        vault_amount: u64,
        dest: (Address, Account),
        record: Account,
        upload: Account,
    ) -> Case {
        let fx = &self.tok;
        let raddr = self.record_address();
        let uaddr = self.upload_address();
        let ix = submit_uploaded_token_ix(
            &fx.solver,
            &fx.bounty.address(),
            &raddr,
            &uaddr,
            &fx.mint,
            &fx.vault,
            &dest.0,
            &fx.token_program,
        );
        let accounts = vec![
            (fx.solver, wallet(100_000_000)),
            fx.bounty_acct(),
            (raddr, record),
            (uaddr, upload),
            fx.mint_acct(),
            fx.vault_acct(vault_amount),
            dest,
        ];
        fx.finish(Case::new(ix, accounts))
    }
}

// ---------------------------------------------------------------------------
// LiteSVM
// ---------------------------------------------------------------------------

/// A proof-mode SOL bounty of `scheme` on a 4x4 board in the runtime with the
/// devnet build, and funded solvers.
pub struct UploadWorld {
    /// Rent deposits of a Bounty and of a winner record.
    pub r: u64,
    pub rw: u64,
    pub env: Env,
    pub creator: Keypair,
    pub bounty: Address,
    pub solvers: Vec<Keypair>,
    pub scheme: u16,
    pub max_winners: u8,
}

impl UploadWorld {
    pub fn new(scheme: u16, max_winners: u8, solvers: usize) -> Self {
        let mut env = Env::new_devnet();
        let creator = env.wallet(10_000 * SOL);
        let args = CreateArgs {
            scheme,
            max_winners,
            ..CreateArgs::proof(1)
        };
        let bounty = env.create(&creator, &args);
        let solvers = (0..solvers).map(|_| env.wallet(10 * SOL)).collect();
        UploadWorld {
            r: env.rent(BOUNTY_LEN),
            rw: env.rent(WINNER_LEN),
            env,
            creator,
            bounty,
            solvers,
            scheme,
            max_winners,
        }
    }

    pub fn solver(&self, i: usize) -> Address {
        pk(&self.solvers[i])
    }

    pub fn upload(&self, i: usize) -> Address {
        upload_pda(&self.bounty, &self.solver(i)).0
    }

    pub fn record(&self, i: usize) -> Address {
        winner_pda(&self.bounty, &self.solver(i)).0
    }

    /// A valid STARK proof for solver `i`.
    pub fn stark(&self, i: usize) -> Vec<u8> {
        stark_proof(&self.solver(i))
    }

    pub fn resize_ix(&self, i: usize, length: u32) -> Instruction {
        resize_ix(&self.solver(i), &self.bounty, &self.upload(i), length)
    }

    pub fn write_ix(&self, i: usize, offset: u32, chunk: &[u8]) -> Instruction {
        write_ix(&self.solver(i), &self.upload(i), offset, chunk)
    }

    pub fn close_upload_ix(&self, i: usize) -> Instruction {
        close_upload_ix(&self.solver(i), &self.upload(i))
    }

    pub fn submit_ix(&self, i: usize) -> Instruction {
        submit_uploaded_sol_ix(
            &self.solver(i),
            &self.bounty,
            &self.record(i),
            &self.upload(i),
        )
    }

    pub fn close_bounty_ix(&self) -> Instruction {
        close_bounty_ix(&pk(&self.creator), &self.bounty)
    }

    pub fn close_record_ix(&self, i: usize) -> Instruction {
        close_record_ix(&self.solver(i), &self.record(i), &self.bounty)
    }

    pub fn bal(&self, kp: &Keypair) -> u64 {
        self.env.balance(&pk(kp))
    }

    pub fn upload_state(&self, i: usize) -> UploadState {
        UploadState::parse(
            &self
                .env
                .account(&self.upload(i))
                .expect("upload exists")
                .data,
        )
    }

    /// Opens solver `i`'s upload for `proof_len` bytes: as many
    /// `resize_proof_upload` instructions as it takes, in one transaction.
    pub fn open(&mut self, i: usize, proof_len: usize) {
        let ixs: Vec<Instruction> = (0..resizes_needed(proof_len))
            .map(|_| self.resize_ix(i, proof_len as u32))
            .collect();
        let kp = Keypair::try_from(&self.solvers[i].to_bytes()[..]).unwrap();
        self.env.send_ok(&ixs, &[&kp]);
    }

    /// Writes `proof` into solver `i`'s open upload in chunks of `chunk` bytes,
    /// one transaction each, in the order `order` gives over the chunk indices.
    pub fn write_all(&mut self, i: usize, proof: &[u8], chunk: usize, reverse: bool) {
        let kp = Keypair::try_from(&self.solvers[i].to_bytes()[..]).unwrap();
        let mut starts: Vec<usize> = (0..proof.len()).step_by(chunk).collect();
        if reverse {
            starts.reverse();
        }
        for start in starts {
            let end = (start + chunk).min(proof.len());
            let ix = self.write_ix(i, start as u32, &proof[start..end]);
            self.env.send_ok(&[ix], &[&kp]);
        }
    }

    /// Opens and fills solver `i`'s upload with `proof`.
    pub fn upload_proof(&mut self, i: usize, proof: &[u8]) {
        self.open(i, proof.len());
        self.write_all(i, proof, max_chunk(true, false), false);
    }

    /// Sends `ixs` signed by solver `i`, with the compute limit a STARK needs in
    /// front.
    #[allow(clippy::result_large_err)]
    pub fn send_big(&mut self, i: usize, ixs: &[Instruction]) -> litesvm::types::TransactionResult {
        let kp = Keypair::try_from(&self.solvers[i].to_bytes()[..]).unwrap();
        let mut all = vec![compute_limit_ix(STARK_LIMIT)];
        all.extend_from_slice(ixs);
        self.env.send(&all, &[&kp])
    }

    /// As `send_big`, and panics with the logs on failure.
    pub fn send_big_ok(&mut self, i: usize, ixs: &[Instruction]) {
        if let Err(f) = self.send_big(i, ixs) {
            panic!("transaction failed: {:?}\n{}", f.err, f.meta.pretty_logs());
        }
    }

    /// As `send_big`, asserting that instruction `index` of the transaction,
    /// counting the compute limit at 0, failed with `expected`.
    pub fn send_big_err(
        &mut self,
        i: usize,
        ixs: &[Instruction],
        index: u8,
        expected: InstructionError,
    ) {
        match self.send_big(i, ixs) {
            Ok(meta) => panic!(
                "transaction succeeded, expected {expected:?}\n{}",
                meta.pretty_logs()
            ),
            Err(f) => assert_eq!(
                f.err,
                solana_transaction_error::TransactionError::InstructionError(index, expected),
                "{}",
                f.meta.pretty_logs()
            ),
        }
    }

    pub fn keypair(&self, i: usize) -> Keypair {
        Keypair::try_from(&self.solvers[i].to_bytes()[..]).unwrap()
    }
}

/// A proof-mode token bounty of `scheme` on a 4x4 board in the runtime with the
/// devnet build.
pub struct UploadTokenWorld {
    pub w: TokenWorld,
    pub rw: u64,
    pub scheme: u16,
}

impl UploadTokenWorld {
    pub fn new(kind: MintKind, scheme: u16, max_winners: u8, solvers: usize) -> Self {
        let mut w = TokenWorld::prepare_in(
            Env::new_devnet(),
            kind.program(),
            kind.mint_account(&unique()),
            max_winners,
            solvers,
        );
        w.args = CreateArgs {
            mode: 1,
            scheme,
            commit_deadline: 0,
            ..w.args.clone()
        };
        w.create();
        UploadTokenWorld {
            rw: w.env.rent(WINNER_LEN),
            w,
            scheme,
        }
    }

    pub fn solver(&self, i: usize) -> Address {
        pk(&self.w.solvers[i])
    }

    pub fn upload(&self, i: usize) -> Address {
        upload_pda(&self.w.bounty, &self.solver(i)).0
    }

    pub fn record(&self, i: usize) -> Address {
        winner_pda(&self.w.bounty, &self.solver(i)).0
    }

    pub fn keypair(&self, i: usize) -> Keypair {
        Keypair::try_from(&self.w.solvers[i].to_bytes()[..]).unwrap()
    }

    pub fn resize_ix(&self, i: usize, length: u32) -> Instruction {
        resize_ix(&self.solver(i), &self.w.bounty, &self.upload(i), length)
    }

    pub fn write_ix(&self, i: usize, offset: u32, chunk: &[u8]) -> Instruction {
        write_ix(&self.solver(i), &self.upload(i), offset, chunk)
    }

    pub fn close_upload_ix(&self, i: usize) -> Instruction {
        close_upload_ix(&self.solver(i), &self.upload(i))
    }

    /// `submit_uploaded_proof_token` of solver `i` into `dest`.
    pub fn submit_ix(&self, i: usize, dest: &Address) -> Instruction {
        submit_uploaded_token_ix(
            &self.solver(i),
            &self.w.bounty,
            &self.record(i),
            &self.upload(i),
            &self.w.mint,
            &self.w.vault,
            dest,
            &self.w.program,
        )
    }

    /// Opens and fills solver `i`'s upload with `proof`.
    pub fn upload_proof(&mut self, i: usize, proof: &[u8]) {
        let kp = self.keypair(i);
        let ixs: Vec<Instruction> = (0..resizes_needed(proof.len()))
            .map(|_| self.resize_ix(i, proof.len() as u32))
            .collect();
        self.w.env.send_ok(&ixs, &[&kp]);
        let chunk = max_chunk(true, false);
        for start in (0..proof.len()).step_by(chunk) {
            let end = (start + chunk).min(proof.len());
            let ix = self.write_ix(i, start as u32, &proof[start..end]);
            self.w.env.send_ok(&[ix], &[&kp]);
        }
    }

    #[allow(clippy::result_large_err)]
    pub fn send_big(&mut self, i: usize, ixs: &[Instruction]) -> litesvm::types::TransactionResult {
        let kp = self.keypair(i);
        let mut all = vec![compute_limit_ix(STARK_LIMIT)];
        all.extend_from_slice(ixs);
        self.w.env.send(&all, &[&kp])
    }

    pub fn send_big_ok(&mut self, i: usize, ixs: &[Instruction]) {
        if let Err(f) = self.send_big(i, ixs) {
            panic!("transaction failed: {:?}\n{}", f.err, f.meta.pretty_logs());
        }
    }

    pub fn send_big_err(
        &mut self,
        i: usize,
        ixs: &[Instruction],
        index: u8,
        expected: InstructionError,
    ) {
        match self.send_big(i, ixs) {
            Ok(meta) => panic!(
                "transaction succeeded, expected {expected:?}\n{}",
                meta.pretty_logs()
            ),
            Err(f) => assert_eq!(
                f.err,
                solana_transaction_error::TransactionError::InstructionError(index, expected),
                "{}",
                f.meta.pretty_logs()
            ),
        }
    }
}
