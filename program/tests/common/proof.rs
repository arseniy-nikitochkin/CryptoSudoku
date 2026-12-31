//! Helpers for the proof-mode tests (spec 15.10 to 15.13): the proofs the tests
//! send, the winner record's layout, the instruction encoders and the fixtures
//! for Mollusk and LiteSVM, all of them for the build with the devnet test keys.
//!
//! Proofs are made by `sudoku-circuit-arkworks` from the keys in
//! `circuits/arkworks/keys/`. Each proving key is read once per test binary and
//! each proof is made once per board size and wallet.

#![allow(dead_code)]

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use sudoku_circuit_arkworks::{
    circuit::SudokuCircuit,
    groth16::{self, ProvingKey},
};

use super::token::*;
use super::*;

/// The first scheme: Groth16 over BLS12-381 with arkworks (spec 15.2).
pub const SCHEME: u16 = 1;
pub const PROOF_LEN: usize = 192;
pub const WINNER_LEN: usize = 75;
/// `MIN_PROOF_WINDOW` of spec 5.2.
pub const MIN_PROOF_WINDOW: i64 = 3_600;
/// The prefix of a key file made by a one-party setup (spec 15.6).
pub const MARKER: &[u8] = b"sudoku-bounty/insecure-test-setup/v1";

/// The proving keys, from the manifest of this package.
/// The wallet of the fixtures' solver. The proofs for it are made once per test
/// binary.
pub fn fixed_solver() -> Address {
    Address::from([0x42; 32])
}

pub fn keys_dir() -> String {
    concat!(env!("CARGO_MANIFEST_DIR"), "/../circuits/arkworks/keys").to_string()
}

pub fn vk_dir() -> String {
    concat!(env!("CARGO_MANIFEST_DIR"), "/src/admission/proof/keys").to_string()
}

pub fn key_name(box_side: u8) -> &'static str {
    match box_side {
        2 => "4x4",
        3 => "9x9",
        4 => "16x16",
        other => panic!("no key for box side {other}"),
    }
}

pub fn proving_key(box_side: u8) -> &'static ProvingKey {
    static KEYS: [OnceLock<ProvingKey>; 3] = [OnceLock::new(), OnceLock::new(), OnceLock::new()];
    KEYS[usize::from(box_side) - 2].get_or_init(|| {
        let path = format!("{}/{}.pk", keys_dir(), key_name(box_side));
        let bytes = std::fs::read(&path).unwrap_or_else(|e| panic!("cannot read {path}: {e}"));
        groth16::read_proving_key(&bytes).expect("the proving key reads")
    })
}

/// The bytes of a verifying key file of the program, marker included.
pub fn vk_file(box_side: u8) -> Vec<u8> {
    let path = format!("{}/{}.vk", vk_dir(), key_name(box_side));
    std::fs::read(&path).unwrap_or_else(|e| panic!("cannot read {path}: {e}"))
}

fn fresh_entropy() -> [u8; 32] {
    Keypair::new().to_bytes()[..32].try_into().unwrap()
}

/// A proof of the statement for `wallet`, made now: the proof of `solution` for
/// `givens`. Panics if the prover refuses the solution.
pub fn make_proof(
    box_side: u8,
    givens: &[u8],
    solution: &[u8],
    wallet: &Address,
) -> [u8; PROOF_LEN] {
    let circuit = SudokuCircuit::new(box_side, givens, solution, wallet.to_bytes())
        .expect("the statement is well-formed");
    let proof = groth16::prove(proving_key(box_side), circuit, fresh_entropy())
        .expect("the solution satisfies the circuit");
    groth16::proof_bytes(&proof)
}

/// The valid proof of `solution(box_side)` for `givens(box_side)` and `wallet`, made
/// once and kept. Two calls return the same bytes.
pub fn valid_proof(box_side: u8, wallet: &Address) -> [u8; PROOF_LEN] {
    type Cache = Mutex<HashMap<(u8, [u8; 32]), [u8; PROOF_LEN]>>;
    static CACHE: OnceLock<Cache> = OnceLock::new();
    let key = (box_side, wallet.to_bytes());
    if let Some(found) = CACHE
        .get_or_init(Default::default)
        .lock()
        .unwrap()
        .get(&key)
    {
        return *found;
    }
    let made = make_proof(box_side, &givens(box_side), &solution(box_side), wallet);
    CACHE
        .get_or_init(Default::default)
        .lock()
        .unwrap()
        .insert(key, made);
    made
}

/// A second valid proof for the same statement, made with other randomness: it
/// differs from `valid_proof` in every point.
pub fn another_proof(box_side: u8, wallet: &Address) -> [u8; PROOF_LEN] {
    make_proof(box_side, &givens(box_side), &solution(box_side), wallet)
}

/// `givens(box_side)` with the cell at `index` emptied: a puzzle that differs in
/// a single cell, which `solution(box_side)` still solves.
pub fn givens_without(box_side: u8, index: usize) -> Vec<u8> {
    let mut g = givens(box_side);
    assert_ne!(g[index], 0, "the cell is a given");
    g[index] = 0;
    g
}

// ---------------------------------------------------------------------------
// The winner record (spec 15.10), by byte offset
// ---------------------------------------------------------------------------

pub fn winner_pda(bounty: &Address, solver: &Address) -> (Address, u8) {
    Address::find_program_address(
        &[b"winner", bounty.as_ref(), solver.as_ref()],
        &program_id(),
    )
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WinnerState {
    pub discriminator: u8,
    pub version: u8,
    pub bump: u8,
    pub bounty: Address,
    pub solver: Address,
    pub bounty_created_slot: u64,
}

impl WinnerState {
    /// The record the program must write when `solver` wins `bounty`.
    pub fn new(bounty: &BountyState, solver: &Address) -> Self {
        let baddr = bounty.address();
        WinnerState {
            discriminator: 3,
            version: 1,
            bump: winner_pda(&baddr, solver).1,
            bounty: baddr,
            solver: *solver,
            bounty_created_slot: bounty.created_slot,
        }
    }

    pub fn address(&self) -> Address {
        winner_pda(&self.bounty, &self.solver).0
    }

    pub fn bytes(&self) -> Vec<u8> {
        let mut d = vec![0u8; WINNER_LEN];
        d[0] = self.discriminator;
        d[1] = self.version;
        d[2] = self.bump;
        d[3..35].copy_from_slice(self.bounty.as_ref());
        d[35..67].copy_from_slice(self.solver.as_ref());
        d[67..75].copy_from_slice(&self.bounty_created_slot.to_le_bytes());
        d
    }

    pub fn account(&self) -> Account {
        Account {
            lamports: rent(WINNER_LEN),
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
        assert_eq!(data.len(), WINNER_LEN, "winner record data length");
        WinnerState {
            discriminator: data[0],
            version: data[1],
            bump: data[2],
            bounty: Address::try_from(&data[3..35]).unwrap(),
            solver: Address::try_from(&data[35..67]).unwrap(),
            bounty_created_slot: u64::from_le_bytes(data[67..75].try_into().unwrap()),
        }
    }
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

/// A discriminator and a `bytes` argument: a `u32` length, then the bytes.
pub fn proof_data(discriminator: u8, proof: &[u8]) -> Vec<u8> {
    let mut d = vec![discriminator];
    d.extend_from_slice(&(proof.len() as u32).to_le_bytes());
    d.extend_from_slice(proof);
    d
}

pub fn submit_sol_ix(
    solver: &Address,
    bounty: &Address,
    record: &Address,
    proof: &[u8],
) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: vec![
            meta(solver, true, true),
            meta(bounty, false, true),
            meta(record, false, true),
            meta(&system_program(), false, false),
        ],
        data: proof_data(9, proof),
    }
}

#[allow(clippy::too_many_arguments)]
pub fn submit_token_ix(
    solver: &Address,
    bounty: &Address,
    record: &Address,
    mint: &Address,
    vault: &Address,
    destination: &Address,
    token_program: &Address,
    proof: &[u8],
) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: vec![
            meta(solver, true, true),
            meta(bounty, false, true),
            meta(record, false, true),
            meta(mint, false, false),
            meta(vault, false, true),
            meta(destination, false, true),
            meta(token_program, false, false),
            meta(&system_program(), false, false),
        ],
        data: proof_data(10, proof),
    }
}

pub fn close_record_ix(solver: &Address, record: &Address, bounty: &Address) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: vec![
            meta(solver, true, true),
            meta(record, false, true),
            meta(bounty, false, false),
        ],
        data: vec![11u8],
    }
}

// ---------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------

impl CreateArgs {
    /// Arguments that create a proof-mode bounty of the first scheme: no
    /// `commit_deadline`, an expiry of `RD`.
    pub fn proof(id: u64) -> Self {
        CreateArgs {
            mode: 1,
            scheme: SCHEME,
            commit_deadline: 0,
            ..CreateArgs::new(id)
        }
    }
}

impl BountyState {
    /// A fresh proof-mode bounty of a 4x4 board with room for `max_winners`:
    /// mode 1, the first scheme, no `commit_deadline`, the expiry `RD`, nothing
    /// won yet.
    pub fn proof(creator: &Address, id: u64, max_winners: u8) -> Self {
        let mut b = BountyState::new(creator, id);
        b.mode = 1;
        b.scheme = SCHEME;
        b.commit_deadline = 0;
        b.max_winners = max_winners;
        b
    }

    /// The bounty after `n` winners were paid.
    pub fn with_winners(mut self, n: u8) -> Self {
        self.winners_len = Some(n);
        self.claimed = n;
        self
    }
}

/// `winners_len`, `claimed` and `commit_count` of Bounty data, and whether the
/// winners list is all zero (it stays so in proof mode, spec 15.10).
pub fn counters(data: &[u8]) -> (u8, u8, u32, bool) {
    (
        data[6],
        data[7],
        u32::from_le_bytes(data[148..152].try_into().unwrap()),
        data[152..280].iter().all(|b| *b == 0),
    )
}

// ---------------------------------------------------------------------------
// Mollusk: SOL
// ---------------------------------------------------------------------------

/// Where proofs are made: the signer's address is part of the statement.
pub struct ProofFx {
    pub creator: Address,
    pub solver: Address,
    pub bounty: BountyState,
}

impl ProofFx {
    /// A 4x4 bounty of `max_winners` slots, nothing won yet.
    pub fn new(max_winners: u8) -> Self {
        let creator = unique();
        ProofFx {
            solver: fixed_solver(),
            bounty: BountyState::proof(&creator, 1, max_winners),
            creator,
        }
    }

    pub fn with_box(mut self, box_side: u8) -> Self {
        self.bounty = self.bounty.with_box(box_side);
        self
    }

    pub fn proof(&self) -> [u8; PROOF_LEN] {
        valid_proof(self.bounty.box_side, &self.solver)
    }

    pub fn record_address(&self) -> Address {
        winner_pda(&self.bounty.address(), &self.solver).0
    }

    pub fn winner(&self) -> WinnerState {
        WinnerState::new(&self.bounty, &self.solver)
    }

    /// `submit_proof_sol` with `proof`, nothing at the record's address.
    pub fn submit_case(&self, proof: &[u8]) -> Case {
        self.submit_case_with(proof, wallet(0))
    }

    /// `submit_proof_sol` with `record` at the record's address.
    pub fn submit_case_with(&self, proof: &[u8], record: Account) -> Case {
        let baddr = self.bounty.address();
        let raddr = self.record_address();
        Case::new(
            submit_sol_ix(&self.solver, &baddr, &raddr, proof),
            vec![
                (self.solver, wallet(100_000_000)),
                self.bounty.keyed(),
                (raddr, record),
            ],
        )
    }

    pub fn close_record_case(&self, record: &WinnerState, bounty: Account) -> Case {
        let baddr = record.bounty;
        let raddr = winner_pda(&baddr, &self.solver).0;
        Case::new(
            close_record_ix(&self.solver, &raddr, &baddr),
            vec![
                (self.solver, wallet(1_000_000)),
                (raddr, record.account()),
                (baddr, bounty),
            ],
        )
    }
}

/// The checks that run before the proof is verified use any bytes as a proof.
pub fn junk_proof() -> [u8; PROOF_LEN] {
    [7u8; PROOF_LEN]
}

// ---------------------------------------------------------------------------
// Mollusk: tokens
// ---------------------------------------------------------------------------

/// A proof-mode token bounty at rest, for Mollusk tests.
pub struct ProofTokFx {
    pub tok: TokFx,
}

impl ProofTokFx {
    pub fn new(kind: MintKind, max_winners: u8) -> Self {
        let mut tok = TokFx::new(kind);
        tok.solver = fixed_solver();
        let b = &mut tok.bounty;
        b.mode = 1;
        b.scheme = SCHEME;
        b.commit_deadline = 0;
        b.commit_count = 0;
        b.max_winners = max_winners;
        ProofTokFx { tok }
    }

    pub fn proof(&self) -> [u8; PROOF_LEN] {
        valid_proof(self.tok.bounty.box_side, &self.tok.solver)
    }

    pub fn record_address(&self) -> Address {
        winner_pda(&self.tok.bounty.address(), &self.tok.solver).0
    }

    pub fn winner(&self) -> WinnerState {
        WinnerState::new(&self.tok.bounty, &self.tok.solver)
    }

    /// `submit_proof_token`: the vault holds `vault_amount`, the destination is
    /// the solver's token account (holding 5), nothing at the record's address.
    pub fn submit_case(&self, proof: &[u8], vault_amount: u64) -> Case {
        self.submit_case_with(proof, vault_amount, self.tok.solver_ata(5), wallet(0))
    }

    pub fn submit_case_with(
        &self,
        proof: &[u8],
        vault_amount: u64,
        dest: (Address, Account),
        record: Account,
    ) -> Case {
        let fx = &self.tok;
        let raddr = self.record_address();
        let ix = submit_token_ix(
            &fx.solver,
            &fx.bounty.address(),
            &raddr,
            &fx.mint,
            &fx.vault,
            &dest.0,
            &fx.token_program,
            proof,
        );
        let accounts = vec![
            (fx.solver, wallet(100_000_000)),
            fx.bounty_acct(),
            (raddr, record),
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

/// A proof-mode SOL bounty in the runtime with the devnet build.
pub struct ProofWorld {
    /// Rent deposits of a Bounty and of a winner record.
    pub r: u64,
    pub rw: u64,
    pub env: Env,
    pub creator: Keypair,
    pub bounty: Address,
    pub solvers: Vec<Keypair>,
    pub box_side: u8,
    pub max_winners: u8,
}

impl ProofWorld {
    pub fn new(box_side: u8, max_winners: u8, solvers: usize) -> Self {
        let mut env = Env::new_devnet();
        let creator = env.wallet(10_000 * SOL);
        let args = CreateArgs {
            box_side,
            cells: givens(box_side),
            max_winners,
            ..CreateArgs::proof(1)
        };
        let bounty = env.create(&creator, &args);
        let solvers = (0..solvers).map(|_| env.wallet(SOL)).collect();
        ProofWorld {
            r: env.rent(BOUNTY_LEN),
            rw: env.rent(WINNER_LEN),
            env,
            creator,
            bounty,
            solvers,
            box_side,
            max_winners,
        }
    }

    pub fn solver(&self, i: usize) -> Address {
        pk(&self.solvers[i])
    }

    pub fn record(&self, i: usize) -> Address {
        winner_pda(&self.bounty, &self.solver(i)).0
    }

    pub fn proof(&self, i: usize) -> [u8; PROOF_LEN] {
        valid_proof(self.box_side, &self.solver(i))
    }

    pub fn submit_ix(&self, i: usize) -> Instruction {
        submit_sol_ix(
            &self.solver(i),
            &self.bounty,
            &self.record(i),
            &self.proof(i),
        )
    }

    pub fn submit_ix_with(&self, i: usize, proof: &[u8]) -> Instruction {
        submit_sol_ix(&self.solver(i), &self.bounty, &self.record(i), proof)
    }

    pub fn close_ix(&self) -> Instruction {
        close_bounty_ix(&pk(&self.creator), &self.bounty)
    }

    pub fn close_record_ix(&self, i: usize) -> Instruction {
        close_record_ix(&self.solver(i), &self.record(i), &self.bounty)
    }

    pub fn bal(&self, kp: &Keypair) -> u64 {
        self.env.balance(&pk(kp))
    }

    pub fn bounty_lamports(&self) -> u64 {
        self.env.balance(&self.bounty)
    }

    pub fn winner_state(&self, i: usize) -> WinnerState {
        WinnerState::parse(
            &self
                .env
                .account(&self.record(i))
                .expect("record exists")
                .data,
        )
    }
}

/// A proof-mode token bounty in the runtime with the devnet build.
pub struct ProofTokenWorld {
    pub w: TokenWorld,
    pub box_side: u8,
    /// Rent deposit of a winner record.
    pub rw: u64,
}

impl ProofTokenWorld {
    pub fn new(kind: MintKind, max_winners: u8, solvers: usize) -> Self {
        Self::with_board(kind, 2, max_winners, solvers)
    }

    pub fn with_board(kind: MintKind, box_side: u8, max_winners: u8, solvers: usize) -> Self {
        let mut w = TokenWorld::prepare_in(
            Env::new_devnet(),
            kind.program(),
            kind.mint_account(&unique()),
            max_winners,
            solvers,
        );
        w.args = CreateArgs {
            mode: 1,
            scheme: SCHEME,
            commit_deadline: 0,
            box_side,
            cells: givens(box_side),
            ..w.args.clone()
        };
        w.create();
        ProofTokenWorld {
            rw: w.env.rent(WINNER_LEN),
            w,
            box_side,
        }
    }

    pub fn solver(&self, i: usize) -> Address {
        pk(&self.w.solvers[i])
    }

    pub fn record(&self, i: usize) -> Address {
        winner_pda(&self.w.bounty, &self.solver(i)).0
    }

    pub fn proof(&self, i: usize) -> [u8; PROOF_LEN] {
        valid_proof(self.box_side, &self.solver(i))
    }

    /// `submit_proof_token` of solver `i` into `dest`.
    pub fn submit_ix(&self, i: usize, dest: &Address) -> Instruction {
        self.submit_ix_with(i, dest, &self.proof(i))
    }

    pub fn submit_ix_with(&self, i: usize, dest: &Address, proof: &[u8]) -> Instruction {
        submit_token_ix(
            &self.solver(i),
            &self.w.bounty,
            &self.record(i),
            &self.w.mint,
            &self.w.vault,
            dest,
            &self.w.program,
            proof,
        )
    }

    pub fn close_record_ix(&self, i: usize) -> Instruction {
        close_record_ix(&self.solver(i), &self.record(i), &self.w.bounty)
    }

    pub fn winner_state(&self, i: usize) -> WinnerState {
        WinnerState::parse(
            &self
                .w
                .env
                .account(&self.record(i))
                .expect("record exists")
                .data,
        )
    }
}
