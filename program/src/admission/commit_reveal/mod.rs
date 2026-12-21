//! Commit-reveal admission, mode 0 (spec 5.3, 5.4): `commit`, `reveal`,
//! `claim_*` and `close_submission`, the hooks of mode 0, and the winners list.
//!
//! The winners are the verified submissions with the lowest sequence numbers,
//! at most `max_winners` of them, kept sorted ascending in the Bounty.

pub mod claim;
pub mod close_submission;
pub mod commit;
pub mod reveal;

use pinocchio::{error::ProgramError, Address, ProgramResult};
use solana_sha256_hasher::hashv;
use sudoku_core::COMMIT_DOMAIN;

use crate::{
    constants::{MAX_SCHEDULE, MAX_WINNERS, MIN_COMMIT_WINDOW, MIN_REVEAL_WINDOW, REVEAL_GAP},
    error::SudokuBountyError,
    state::Bounty,
};

/// Commit-reveal accepts no proof schemes: `schemes` must be zero.
pub fn validate_schemes(schemes: u16) -> ProgramResult {
    if schemes == 0 {
        Ok(())
    } else {
        Err(SudokuBountyError::UnsupportedMode.into())
    }
}

/// The schedule bounds of spec 5.2, else `InvalidSchedule`:
/// `commit_deadline >= now + MIN_COMMIT_WINDOW`,
/// `reveal_deadline >= commit_deadline + REVEAL_GAP + MIN_REVEAL_WINDOW` and
/// `reveal_deadline <= now + MAX_SCHEDULE`. A `commit_deadline` so large that
/// the middle bound overflows fails the check.
pub fn validate_schedule(commit_deadline: i64, reveal_deadline: i64, now: i64) -> ProgramResult {
    let earliest_commit_deadline = now
        .checked_add(MIN_COMMIT_WINDOW)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    let latest_reveal_deadline = now
        .checked_add(MAX_SCHEDULE)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    let earliest_reveal_deadline = commit_deadline
        .checked_add(REVEAL_GAP)
        .and_then(|time| time.checked_add(MIN_REVEAL_WINDOW));

    let valid = commit_deadline >= earliest_commit_deadline
        && earliest_reveal_deadline.is_some_and(|earliest| reveal_deadline >= earliest)
        && reveal_deadline <= latest_reveal_deadline;
    if valid {
        Ok(())
    } else {
        Err(SudokuBountyError::InvalidSchedule.into())
    }
}

/// Mode 0's answer to "are the winners final?": reveals are over, or all N
/// prizes are paid (spec 5.3 `close_bounty_*`, 5.4).
pub fn winners_final(bounty: &Bounty, now: i64) -> bool {
    now >= bounty.reveal_deadline() || bounty.claimed() == bounty.max_winners()
}

/// The commitment of spec 5.5:
/// `SHA-256(COMMIT_DOMAIN || bounty address || solver address || solution)`.
pub fn commitment(bounty: &Address, solver: &Address, solution: &[u8]) -> [u8; 32] {
    hashv(&[COMMIT_DOMAIN, bounty.as_ref(), solver.as_ref(), solution]).to_bytes()
}

/// Whether `seq` is in the winners list.
pub fn is_winner(bounty: &Bounty, seq: u32) -> bool {
    bounty.winners().any(|winner| winner == seq)
}

/// Whether a submission with sequence number `seq` would enter the winners
/// list: the list is not full, or `seq` is below its highest entry.
pub fn can_still_win(bounty: &Bounty, seq: u32) -> bool {
    bounty.winners_len() < bounty.max_winners()
        || bounty.winners().last().is_some_and(|highest| seq < highest)
}

/// Inserts `seq` into the winners list, keeping it sorted. If the list then
/// holds more than `max_winners` entries, the highest is dropped.
pub(crate) fn insert_winner(bounty: &mut Bounty, seq: u32) -> ProgramResult {
    let max = usize::from(bounty.max_winners());
    let len = usize::from(bounty.winners_len());
    if max > MAX_WINNERS || len > max {
        return Err(ProgramError::InvalidAccountData);
    }

    // One spare entry holds the value pushed past the end when the list is full.
    let mut list = [0u32; MAX_WINNERS + 1];
    for (entry, winner) in list.iter_mut().zip(bounty.winners()) {
        *entry = winner;
    }
    let position = bounty
        .winners()
        .position(|winner| winner > seq)
        .unwrap_or(len);
    let shifted = list
        .get_mut(position..=len)
        .ok_or(ProgramError::InvalidAccountData)?;
    shifted.rotate_right(1);
    if let Some(entry) = shifted.first_mut() {
        *entry = seq;
    }

    let new_len = len
        .checked_add(1)
        .ok_or(ProgramError::ArithmeticOverflow)?
        .min(max);
    let kept = list
        .get(..new_len)
        .ok_or(ProgramError::InvalidAccountData)?;
    bounty.set_winners(kept)
}
