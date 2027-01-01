//! Proof admission, mode 1 (spec 15.10): `submit_proof_*`,
//! `submit_uploaded_proof_*`, the proof upload and `close_winner_record`, the hooks of mode 1, and the public inputs.
//!
//! A solver sends a zero-knowledge proof that they know a solution and is paid
//! in the same transaction. The winners are the first `max_winners` wallets
//! whose proofs land; each has a WinnerRecord, which keeps it from winning
//! twice.

pub mod close_winner_record;
pub mod curve;
pub mod groth16;
pub mod plonk;
pub mod scalar;
pub mod schemes;
pub mod stark;
pub mod submit_proof;
pub mod upload;

use pinocchio::{error::ProgramError, Address, ProgramResult};

use crate::{
    constants::{MAX_SCHEDULE, MIN_PROOF_WINDOW},
    error::SudokuBountyError,
    state::{Bounty, MAX_CELLS},
};

/// The schedule bounds of spec 15.10, else `InvalidSchedule`: `commit_deadline`
/// is unused and zero, `reveal_deadline`, the expiry, is at least
/// `MIN_PROOF_WINDOW` and at most `MAX_SCHEDULE` after `now`.
pub fn validate_schedule(commit_deadline: i64, reveal_deadline: i64, now: i64) -> ProgramResult {
    let earliest_expiry = now
        .checked_add(MIN_PROOF_WINDOW)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    let latest_expiry = now
        .checked_add(MAX_SCHEDULE)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    if commit_deadline == 0 && (earliest_expiry..=latest_expiry).contains(&reveal_deadline) {
        Ok(())
    } else {
        Err(SudokuBountyError::InvalidSchedule.into())
    }
}

/// Mode 1's answer to "are the winners final?": the bounty has expired, or all
/// N prizes are paid (spec 5.3 `close_bounty_*`, 15.10).
pub fn winners_final(bounty: &Bounty, now: i64) -> bool {
    now >= bounty.reveal_deadline() || bounty.claimed() == bounty.max_winners()
}

/// Bytes packed into one public input (spec 15.3). Every number of 31 bytes is
/// below the scalar field's modulus.
const CHUNK: usize = 31;
/// Bytes of a scalar.
pub const SCALAR_LEN: usize = 32;
/// The inputs of a 16x16 board: two for the wallet and nine for the givens.
pub const MAX_INPUTS: usize = 32usize.div_ceil(CHUNK) + MAX_CELLS.div_ceil(CHUNK);

/// The public inputs of Statement v1 (spec 15.3), as big-endian scalars.
pub struct PublicInputs {
    scalars: [[u8; SCALAR_LEN]; MAX_INPUTS],
    len: usize,
}

impl PublicInputs {
    /// Packs the wallet's 32 bytes, then the givens, one byte per cell, each in
    /// chunks of 31 bytes read as little-endian numbers. Fails with
    /// `InvalidBoard` when the givens need more chunks than a 16x16 board's.
    pub fn new(wallet: &Address, givens: &[u8]) -> Result<Self, ProgramError> {
        let mut inputs = Self {
            scalars: [[0; SCALAR_LEN]; MAX_INPUTS],
            len: 0,
        };
        for chunk in wallet.as_ref().chunks(CHUNK).chain(givens.chunks(CHUNK)) {
            let scalar = inputs
                .scalars
                .get_mut(inputs.len)
                .ok_or(SudokuBountyError::InvalidBoard)?;
            // Little-endian in, big-endian out: the first byte goes last.
            for (to, from) in scalar.iter_mut().rev().zip(chunk) {
                *to = *from;
            }
            inputs.len = inputs
                .len
                .checked_add(1)
                .ok_or(ProgramError::ArithmeticOverflow)?;
        }
        Ok(inputs)
    }

    /// The wallet and the givens of a 4x4 board, unpacked again, for a scheme
    /// whose field needs another packing (spec 15.17). `None` for another board.
    pub fn for_4x4(&self) -> Option<([u8; 32], [u8; 16])> {
        let [first, second, givens] = self.as_slice() else {
            return None;
        };
        let mut wallet = [0; 32];
        let bytes = first.iter().rev().take(CHUNK).chain(second.iter().rev());
        for (to, from) in wallet.iter_mut().zip(bytes) {
            *to = *from;
        }
        let mut cells = [0; 16];
        for (to, from) in cells.iter_mut().zip(givens.iter().rev()) {
            *to = *from;
        }
        Some((wallet, cells))
    }

    pub fn as_slice(&self) -> &[[u8; SCALAR_LEN]] {
        self.scalars.get(..self.len).unwrap_or_default()
    }
}
