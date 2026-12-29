//! `commit` (spec 5.3).

use pinocchio::{
    error::ProgramError,
    sysvars::{clock::Clock, Sysvar},
    AccountView, Address, ProgramResult,
};

use crate::{
    accounts::{require_signer, require_system_program, require_writable},
    admission::{require_mode, Mode},
    error::SudokuBountyError,
    instruction::ArgReader,
    state::{BountyAccount, SubmissionAccount},
};

/// Accounts: solver (signer, writable), bounty (writable), submission
/// (writable), System Program. Argument: `commitment`, 32 bytes.
///
/// Records the commitment with the next sequence number. Committing again
/// replaces the earlier commitment and takes a new, later sequence number.
#[inline(never)]
pub fn commit(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [solver, bounty_account, submission_account, system_program, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut reader = ArgReader::new(data);
    let commitment: [u8; 32] = reader.array()?;
    reader.finish()?;

    let solver = require_signer(solver)?;
    require_writable(solver.view())?;
    require_writable(bounty_account)?;
    require_writable(submission_account)?;
    require_system_program(system_program)?;

    let now = Clock::get()?.unix_timestamp;
    let mut bounty_account = BountyAccount::load(bounty_account, program_id)?;
    let (seq, created_slot) = {
        let bounty = bounty_account.read()?;
        require_mode(&bounty, Mode::CommitReveal)?;
        if now >= bounty.commit_deadline() {
            return Err(SudokuBountyError::CommitClosed.into());
        }
        (bounty.commit_count(), bounty.created_slot())
    };
    let next_commit_count = seq.checked_add(1).ok_or(ProgramError::ArithmeticOverflow)?;

    // The address is the PDA for (bounty, signer); the Submission is created
    // if absent, then the commitment is written.
    SubmissionAccount::create_or_overwrite(
        &solver,
        submission_account,
        bounty_account.view().address(),
        &commitment,
        seq,
        created_slot,
        program_id,
    )?;
    bounty_account.write()?.set_commit_count(next_commit_count);
    Ok(())
}
