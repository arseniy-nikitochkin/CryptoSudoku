//! `reveal` (spec 5.3). Moves no funds, so it is the same for every asset.

use pinocchio::{
    error::ProgramError,
    sysvars::{clock::Clock, Sysvar},
    AccountView, Address, ProgramResult,
};
use sudoku_core::check_solution;

use super::{can_still_win, commitment, insert_winner};
use crate::{
    accounts::{require_signer, require_writable},
    admission::{require_mode, Mode},
    constants::REVEAL_GAP,
    error::{board_error, SudokuBountyError},
    instruction::ArgReader,
    state::{BountyAccount, SubmissionAccount, SubmissionState},
};

/// Accounts: solver (signer), bounty (writable), submission (writable).
/// Argument: `solution`, one byte per cell.
///
/// Checks run cheapest first, as spec 5.3 orders them. On success the
/// submission is `Verified` and its sequence number enters the winners list.
#[inline(never)]
pub fn reveal(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [solver, bounty_account, submission_account, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut reader = ArgReader::new(data);
    let solution = reader.bytes()?;
    reader.finish()?;

    let solver = require_signer(solver)?;
    require_writable(bounty_account)?;
    require_writable(submission_account)?;

    let now = Clock::get()?.unix_timestamp;
    let mut bounty_account = BountyAccount::load(bounty_account, program_id)?;
    let (mut submission_account, seq) = {
        let bounty = bounty_account.read()?;
        require_mode(&bounty, Mode::CommitReveal)?;

        let reveal_opens = bounty
            .commit_deadline()
            .checked_add(REVEAL_GAP)
            .ok_or(ProgramError::ArithmeticOverflow)?;
        if now < reveal_opens {
            return Err(SudokuBountyError::RevealNotOpen.into());
        }
        // A refunded bounty cannot pay a new winner. The refund runs only from
        // `reveal_deadline`, so this matters only if the clock went back.
        if now >= bounty.reveal_deadline() || bounty.refunded() {
            return Err(SudokuBountyError::RevealClosed.into());
        }

        let submission_account = SubmissionAccount::load(
            submission_account,
            bounty_account.view().address(),
            solver.address(),
            program_id,
        )?;
        let submission = submission_account.read()?;
        if submission.state() != SubmissionState::Committed as u8 {
            return Err(SudokuBountyError::AlreadyVerified.into());
        }
        if submission.bounty_created_slot() != bounty.created_slot() {
            return Err(SudokuBountyError::StaleSubmission.into());
        }

        let seq = submission.seq();
        if !can_still_win(&bounty, seq) {
            return Err(SudokuBountyError::NotAWinner.into());
        }

        let givens = bounty.givens().ok_or(SudokuBountyError::InvalidBoard)?;
        if solution.len() != givens.len() {
            return Err(SudokuBountyError::InvalidSolutionLength.into());
        }
        if &commitment(bounty_account.view().address(), solver.address(), solution)
            != submission.commitment()
        {
            return Err(SudokuBountyError::CommitmentMismatch.into());
        }
        check_solution(bounty.box_side(), givens, solution).map_err(board_error)?;
        // The guard borrows the handle, which leaves the block.
        drop(submission);
        (submission_account, seq)
    };

    submission_account
        .write()?
        .set_state(SubmissionState::Verified);
    let mut bounty = bounty_account.write()?;
    insert_winner(&mut bounty, seq)
}
