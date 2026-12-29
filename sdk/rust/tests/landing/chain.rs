//! Account bytes and transactions as the program's spec (5.1, 5.3, 5.5) writes them, built here
//! from the layout tables, so that no test depends on the SDK's own encoders.

#![allow(dead_code)]

use solana_address::Address;
use solana_hash::Hash;
use solana_signature::Signature;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;
use sudoku_bounty_client::accounts::{Bounty, Submission};
use sudoku_bounty_sdk::{Commitment, TransactionFailure, PROGRAM_ID};

pub const PROGRAM: Address = PROGRAM_ID;
pub const SYSTEM_PROGRAM: Address = Address::from_str_const("11111111111111111111111111111111");
pub const SYSVAR_CLOCK: Address =
    Address::from_str_const("SysvarC1ock11111111111111111111111111111111");
pub const SYSVAR_OWNER: Address =
    Address::from_str_const("Sysvar1111111111111111111111111111111111111");
pub const COMPUTE_BUDGET: Address =
    Address::from_str_const("ComputeBudget111111111111111111111111111111");
pub const TOKEN_PROGRAM: Address =
    Address::from_str_const("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const ATA_PROGRAM: Address =
    Address::from_str_const("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

pub const BOUNTY_LEN: usize = 536;
pub const SUBMISSION_LEN: usize = 112;
pub const GAP: i64 = 60;
pub const BASE_FEE: u64 = 5_000;

/// Program error codes of spec 5.7.
pub mod code {
    pub const COMMIT_CLOSED: u32 = 6014;
    pub const REVEAL_NOT_OPEN: u32 = 6015;
    pub const REVEAL_CLOSED: u32 = 6016;
    pub const CLAIM_NOT_OPEN: u32 = 6017;
    pub const CLOSE_NOT_ALLOWED: u32 = 6018;
    pub const COMMITMENT_MISMATCH: u32 = 6019;
    pub const ALREADY_VERIFIED: u32 = 6021;
    pub const NOT_A_WINNER: u32 = 6023;
    pub const NOT_VERIFIED: u32 = 6027;
    pub const DESTINATION_NOT_OWNED: u32 = 6013;
}

/// Two different 4x4 solutions that agree on the first cell, the only given.
pub const SOLUTION_A: [u8; 16] = [1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1];
pub const SOLUTION_B: [u8; 16] = [1, 2, 3, 4, 3, 4, 1, 2, 4, 3, 2, 1, 2, 1, 4, 3];
pub const GIVENS: [u8; 16] = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
/// A valid 9x9 solution, for a board with no givens.
pub const SOLUTION_9: [u8; 81] = [
    5, 3, 4, 6, 7, 8, 9, 1, 2, 6, 7, 2, 1, 9, 5, 3, 4, 8, 1, 9, 8, 3, 4, 2, 5, 6, 7, 8, 5, 9, 7, 6,
    1, 4, 2, 3, 4, 2, 6, 8, 5, 3, 7, 9, 1, 7, 1, 3, 9, 2, 4, 8, 5, 6, 9, 6, 1, 5, 3, 7, 2, 8, 4, 2,
    8, 7, 4, 1, 9, 6, 3, 5, 3, 4, 5, 2, 8, 6, 1, 7, 9,
];

/// `SHA-256("sudoku-bounty/commit/v1" || bounty || solver || solution)` (spec 5.5), computed here.
pub fn commitment_of(bounty: &Address, solver: &Address, solution: &[u8]) -> [u8; 32] {
    solana_sha256_hasher::hashv(&[
        b"sudoku-bounty/commit/v1",
        bounty.as_ref(),
        solver.as_ref(),
        solution,
    ])
    .to_bytes()
}

pub fn custom(code: u32, position: usize) -> TransactionFailure {
    TransactionFailure::new(TransactionError::InstructionError(
        position as u8,
        solana_instruction::error::InstructionError::Custom(code),
    ))
}

pub fn instruction_error(
    error: solana_instruction::error::InstructionError,
    position: usize,
) -> TransactionFailure {
    TransactionFailure::new(TransactionError::InstructionError(position as u8, error))
}

pub fn transaction_error(error: TransactionError) -> TransactionFailure {
    TransactionFailure::new(error)
}

pub fn out_of_compute(position: usize) -> TransactionFailure {
    instruction_error(
        solana_instruction::error::InstructionError::ComputationalBudgetExceeded,
        position,
    )
}

pub fn failed_to_complete(position: usize) -> TransactionFailure {
    instruction_error(
        solana_instruction::error::InstructionError::ProgramFailedToComplete,
        position,
    )
}

// ------------------------------------------------------------------ account bytes

#[derive(Clone, Debug)]
pub struct BountySpec {
    pub creator: Address,
    pub id: u64,
    pub asset: u8,
    pub box_side: u8,
    pub max_winners: u8,
    pub winners: Vec<u32>,
    pub claimed: u8,
    pub refunded: bool,
    pub created_slot: u64,
    pub commit_deadline: i64,
    pub reveal_deadline: i64,
    pub commit_count: u32,
    pub prize: u64,
    pub mint: Address,
    pub vault: Address,
    pub cells: Vec<u8>,
    pub lamports: u64,
}

impl BountySpec {
    pub fn new(creator: Address, commit_deadline: i64, reveal_deadline: i64) -> Self {
        Self {
            creator,
            id: 1,
            asset: 0,
            box_side: 2,
            max_winners: 2,
            winners: Vec::new(),
            claimed: 0,
            refunded: false,
            created_slot: 777,
            commit_deadline,
            reveal_deadline,
            commit_count: 0,
            prize: 1_000_000,
            mint: SYSTEM_PROGRAM,
            vault: SYSTEM_PROGRAM,
            cells: GIVENS.to_vec(),
            lamports: 5_000_000,
        }
    }

    pub fn address(&self) -> Address {
        Bounty::find_pda(&self.creator, self.id).0
    }

    pub fn bytes(&self) -> Vec<u8> {
        let (_, bump) = Bounty::find_pda(&self.creator, self.id);
        let mut data = vec![0u8; BOUNTY_LEN];
        data[0] = 1;
        data[1] = 1;
        data[2] = bump;
        data[3] = self.asset;
        data[4] = self.box_side;
        data[5] = self.max_winners;
        data[6] = u8::try_from(self.winners.len()).expect("at most 32 winners");
        data[7] = self.claimed;
        data[8] = u8::from(self.refunded);
        data[9] = 0;
        data[12..44].copy_from_slice(self.creator.as_ref());
        data[44..76].copy_from_slice(self.mint.as_ref());
        data[76..108].copy_from_slice(self.vault.as_ref());
        data[108..116].copy_from_slice(&self.id.to_le_bytes());
        data[116..124].copy_from_slice(&self.prize.to_le_bytes());
        data[124..132].copy_from_slice(&self.created_slot.to_le_bytes());
        data[132..140].copy_from_slice(&self.commit_deadline.to_le_bytes());
        data[140..148].copy_from_slice(&self.reveal_deadline.to_le_bytes());
        data[148..152].copy_from_slice(&self.commit_count.to_le_bytes());
        for (i, w) in self.winners.iter().enumerate() {
            data[152 + 4 * i..156 + 4 * i].copy_from_slice(&w.to_le_bytes());
        }
        data[280..280 + self.cells.len()].copy_from_slice(&self.cells);
        data
    }
}

pub fn submission_address(bounty: &Address, solver: &Address) -> Address {
    Submission::find_pda(bounty, solver).0
}

#[derive(Clone, Debug)]
pub struct SubmissionSpec {
    pub bounty: Address,
    pub solver: Address,
    pub commitment: [u8; 32],
    pub verified: bool,
    pub seq: u32,
    pub bounty_created_slot: u64,
    pub lamports: u64,
}

impl SubmissionSpec {
    pub fn new(bounty: Address, solver: Address, commitment: [u8; 32], seq: u32) -> Self {
        Self {
            bounty,
            solver,
            commitment,
            verified: false,
            seq,
            bounty_created_slot: 777,
            lamports: 1_500_000,
        }
    }

    pub fn address(&self) -> Address {
        submission_address(&self.bounty, &self.solver)
    }

    pub fn bytes(&self) -> Vec<u8> {
        let (_, bump) = Submission::find_pda(&self.bounty, &self.solver);
        let mut data = vec![0u8; SUBMISSION_LEN];
        data[0] = 2;
        data[1] = 1;
        data[2] = bump;
        data[3] = if self.verified { 2 } else { 1 };
        data[4..36].copy_from_slice(self.bounty.as_ref());
        data[36..68].copy_from_slice(self.solver.as_ref());
        data[68..100].copy_from_slice(&self.commitment);
        data[100..104].copy_from_slice(&self.seq.to_le_bytes());
        data[104..112].copy_from_slice(&self.bounty_created_slot.to_le_bytes());
        data
    }
}

/// Fields of a Bounty account read back from bytes.
pub struct BountyView<'a>(pub &'a [u8]);

impl BountyView<'_> {
    pub fn claimed(&self) -> u8 {
        self.0[7]
    }
    pub fn winners_len(&self) -> usize {
        usize::from(self.0[6])
    }
    pub fn winners(&self) -> Vec<u32> {
        (0..self.winners_len())
            .map(|i| {
                u32::from_le_bytes(
                    self.0[152 + 4 * i..156 + 4 * i]
                        .try_into()
                        .unwrap_or([0; 4]),
                )
            })
            .collect()
    }
    pub fn commit_count(&self) -> u32 {
        u32::from_le_bytes(self.0[148..152].try_into().unwrap_or([0; 4]))
    }
    pub fn commit_deadline(&self) -> i64 {
        i64::from_le_bytes(self.0[132..140].try_into().unwrap_or([0; 8]))
    }
    pub fn reveal_deadline(&self) -> i64 {
        i64::from_le_bytes(self.0[140..148].try_into().unwrap_or([0; 8]))
    }
    pub fn created_slot(&self) -> u64 {
        u64::from_le_bytes(self.0[124..132].try_into().unwrap_or([0; 8]))
    }
    pub fn max_winners(&self) -> u8 {
        self.0[5]
    }
    pub fn prize(&self) -> u64 {
        u64::from_le_bytes(self.0[116..124].try_into().unwrap_or([0; 8]))
    }
}

/// The Clock sysvar's bytes: slot, epoch start, epoch, leader schedule epoch, unix timestamp.
pub fn clock_bytes(slot: u64, unix: i64) -> Vec<u8> {
    let mut data = vec![0u8; 40];
    data[0..8].copy_from_slice(&slot.to_le_bytes());
    data[32..40].copy_from_slice(&unix.to_le_bytes());
    data
}

/// A mint of SPL Token with no extensions, 6 decimals.
pub fn mint_bytes() -> Vec<u8> {
    let mut data = vec![0u8; 82];
    data[44] = 6;
    data[45] = 1;
    data
}

/// A token account of SPL Token holding `amount` of `mint`, owned by `owner`.
pub fn token_account_bytes(mint: &Address, owner: &Address, amount: u64) -> Vec<u8> {
    let mut data = vec![0u8; 165];
    data[0..32].copy_from_slice(mint.as_ref());
    data[32..64].copy_from_slice(owner.as_ref());
    data[64..72].copy_from_slice(&amount.to_le_bytes());
    data[108] = 1;
    data
}

pub fn associated_token_address(owner: &Address, mint: &Address) -> Address {
    Address::find_program_address(
        &[owner.as_ref(), TOKEN_PROGRAM.as_ref(), mint.as_ref()],
        &ATA_PROGRAM,
    )
    .0
}

// -------------------------------------------------------------------- transactions

/// One instruction of a sent transaction, resolved.
#[derive(Clone, Debug)]
pub struct Ix {
    pub position: usize,
    pub program: Address,
    pub accounts: Vec<Address>,
    pub data: Vec<u8>,
}

impl Ix {
    pub fn is_program(&self) -> bool {
        self.program == PROGRAM
    }
    pub fn discriminator(&self) -> Option<u8> {
        self.data.first().copied()
    }
}

/// What the world reads out of a transaction.
#[derive(Clone, Debug)]
pub struct Parsed {
    pub signature: Signature,
    pub fee_payer: Address,
    pub blockhash: Hash,
    pub ixs: Vec<Ix>,
    pub limit: Option<u32>,
    pub price: u64,
    pub signers: Vec<Address>,
}

pub fn parse(tx: &Transaction) -> Parsed {
    let keys = &tx.message.account_keys;
    let mut ixs = Vec::new();
    let mut limit = None;
    let mut price = 0;
    for (position, c) in tx.message.instructions.iter().enumerate() {
        let program = keys[usize::from(c.program_id_index)];
        if program == COMPUTE_BUDGET {
            match c.data.first() {
                Some(2) if c.data.len() == 5 => {
                    limit = Some(u32::from_le_bytes(
                        c.data[1..5].try_into().unwrap_or([0; 4]),
                    ));
                }
                Some(3) if c.data.len() == 9 => {
                    price = u64::from_le_bytes(c.data[1..9].try_into().unwrap_or([0; 8]));
                }
                _ => {}
            }
        }
        ixs.push(Ix {
            position,
            program,
            accounts: c.accounts.iter().map(|i| keys[usize::from(*i)]).collect(),
            data: c.data.clone(),
        });
    }
    let required = usize::from(tx.message.header.num_required_signatures);
    Parsed {
        signature: tx.signatures.first().copied().unwrap_or_default(),
        fee_payer: keys[0],
        blockhash: tx.message.recent_blockhash,
        ixs,
        limit,
        price,
        signers: keys[..required].to_vec(),
    }
}

impl Parsed {
    pub fn program_ixs(&self) -> Vec<&Ix> {
        self.ixs.iter().filter(|i| i.is_program()).collect()
    }

    /// The position in the transaction of the first program instruction with this discriminator.
    pub fn position_of(&self, discriminator: u8) -> Option<usize> {
        self.ixs
            .iter()
            .find(|i| i.is_program() && i.discriminator() == Some(discriminator))
            .map(|i| i.position)
    }

    pub fn has(&self, discriminator: u8) -> bool {
        self.position_of(discriminator).is_some()
    }

    /// The discriminators of the program's instructions, in order.
    pub fn discriminators(&self) -> Vec<u8> {
        self.program_ixs()
            .iter()
            .filter_map(|i| i.discriminator())
            .collect()
    }

    /// The priority fee in lamports: price times limit, in micro-lamports, rounded up.
    pub fn priority_fee(&self) -> u64 {
        let micro = u128::from(self.price) * u128::from(self.limit.unwrap_or(200_000));
        u64::try_from(micro.div_ceil(1_000_000)).unwrap_or(u64::MAX)
    }
}

/// The arguments of a `create_bounty_sol`, decoded.
#[derive(Clone, Debug)]
pub struct CreateArgs {
    pub id: u64,
    pub box_side: u8,
    pub max_winners: u8,
    pub mode: u8,
    pub schemes: u16,
    pub prize: u64,
    pub commit_deadline: i64,
    pub reveal_deadline: i64,
    pub cells: Vec<u8>,
}

pub fn decode_create(data: &[u8]) -> Option<CreateArgs> {
    if data.len() < 42 {
        return None;
    }
    let len = u32::from_le_bytes(data[38..42].try_into().ok()?) as usize;
    Some(CreateArgs {
        id: u64::from_le_bytes(data[1..9].try_into().ok()?),
        box_side: data[9],
        max_winners: data[10],
        mode: data[11],
        schemes: u16::from_le_bytes(data[12..14].try_into().ok()?),
        prize: u64::from_le_bytes(data[14..22].try_into().ok()?),
        commit_deadline: i64::from_le_bytes(data[22..30].try_into().ok()?),
        reveal_deadline: i64::from_le_bytes(data[30..38].try_into().ok()?),
        cells: data.get(42..42 + len)?.to_vec(),
    })
}

pub fn commitment_index(c: Commitment) -> usize {
    match c {
        Commitment::Processed => 0,
        Commitment::Confirmed => 1,
        Commitment::Finalized => 2,
    }
}

/// A signature that no transaction has, different on every call.
pub fn unique_signature() -> Signature {
    static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let mut bytes = [0xeeu8; 64];
    bytes[..8].copy_from_slice(&n.to_le_bytes());
    Signature::from(bytes)
}
