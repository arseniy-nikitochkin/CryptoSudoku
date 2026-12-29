//! `close_submission` (spec 5.3): a solver recovers the rent of a submission
//! that will never be paid. A submission in the winners list leaves only
//! through `claim`.

use pinocchio::{error::ProgramError, AccountView, Address, ProgramResult};

use super::is_winner;
use crate::{
    accounts::{require_signer, require_writable},
    admission::{require_mode, Mode},
    error::SudokuBountyError,
    instruction::ArgReader,
    settlement,
    state::{BountyAccount, Submission, SubmissionAccount, SubmissionState},
};

/// Accounts: solver (signer, writable), submission (writable), bounty.
#[inline(never)]
pub fn close_submission(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let [solver, submission_account, bounty_account, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    ArgReader::new(data).finish()?;

    let signer = require_signer(solver)?;
    require_writable(solver)?;
    require_writable(submission_account)?;

    let submission_account = SubmissionAccount::load_with_stored_bounty(
        submission_account,
        signer.address(),
        program_id,
    )?;
    {
        let submission = submission_account.read()?;
        if bounty_account.address() != submission.bounty() {
            return Err(SudokuBountyError::BountyMismatch.into());
        }
        if !can_never_be_paid(program_id, &submission, bounty_account)? {
            return Err(SudokuBountyError::CloseNotAllowed.into());
        }
    }

    settlement::close_submission_account(submission_account, solver, program_id)
}

/// The three cases of spec 5.3: the submission is `Committed`; no Bounty exists
/// at its address, or that Bounty is a later instance; or it is `Verified` for
/// this instance of a mode-0 bounty and its sequence number is not a winner.
fn can_never_be_paid(
    program_id: &Address,
    submission: &Submission,
    bounty_account: &mut AccountView,
) -> Result<bool, ProgramError> {
    if submission.state() == SubmissionState::Committed as u8 {
        return Ok(true);
    }
    let Some(bounty_account) = BountyAccount::load_if_exists(bounty_account, program_id)? else {
        return Ok(true);
    };
    let bounty = bounty_account.read()?;
    if bounty.created_slot() != submission.bounty_created_slot() {
        return Ok(true);
    }
    if submission.state() != SubmissionState::Verified as u8 {
        return Ok(false);
    }
    require_mode(&bounty, Mode::CommitReveal)?;
    Ok(!is_winner(&bounty, submission.seq()))
}
