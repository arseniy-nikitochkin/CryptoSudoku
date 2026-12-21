//! Admission: decides which solvers hold the winner slots and when each is paid
//! (spec 4). A bounty records its method in `mode`, fixed at creation. Phase 1
//! has one method, commit-reveal, as mode 0.
//!
//! The settlement instructions ask the bounty's admission module whether a new
//! bounty's arguments are valid for its mode, and whether its winners are
//! final. The creation check is split in two so that the checks of spec 5.3 run
//! in the spec's order: `mode` and `schemes` first, the schedule after the
//! board and the prize.

pub mod commit_reveal;

use pinocchio::{error::ProgramError, ProgramResult};

use crate::{error::SudokuBountyError, state::Bounty};

/// Values of `Bounty::mode`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Mode {
    CommitReveal = 0,
}

impl TryFrom<u8> for Mode {
    type Error = ProgramError;

    fn try_from(mode: u8) -> Result<Self, ProgramError> {
        match mode {
            0 => Ok(Mode::CommitReveal),
            _ => Err(SudokuBountyError::UnsupportedMode.into()),
        }
    }
}

/// Creation check, first part: the mode is implemented and its admission
/// module accepts `schemes`. Fails with `UnsupportedMode`.
pub fn validate_create_mode(mode: u8, schemes: u16) -> Result<Mode, ProgramError> {
    let mode = Mode::try_from(mode)?;
    match mode {
        Mode::CommitReveal => commit_reveal::validate_schemes(schemes)?,
    }
    Ok(mode)
}

/// Creation check, second part: the schedule satisfies the mode's bounds.
pub fn validate_create_schedule(
    mode: Mode,
    commit_deadline: i64,
    reveal_deadline: i64,
    now: i64,
) -> ProgramResult {
    match mode {
        Mode::CommitReveal => {
            commit_reveal::validate_schedule(commit_deadline, reveal_deadline, now)
        }
    }
}

/// Whether the bounty's winners list can no longer change, which gates the
/// refund of unwon prizes and the close. Fails with `UnsupportedMode` for a
/// mode this program does not implement.
pub fn winners_final(bounty: &Bounty, now: i64) -> Result<bool, ProgramError> {
    match Mode::try_from(bounty.mode())? {
        Mode::CommitReveal => Ok(commit_reveal::winners_final(bounty, now)),
    }
}

/// The mode checks of spec 5.3: the bounty's `mode` must be `mode`, else
/// `UnsupportedMode`.
pub fn require_mode(bounty: &Bounty, mode: Mode) -> ProgramResult {
    if bounty.mode() == mode as u8 {
        Ok(())
    } else {
        Err(SudokuBountyError::UnsupportedMode.into())
    }
}
