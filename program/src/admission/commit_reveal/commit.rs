//! `commit` (spec 5.3).

use pinocchio::{
    cpi::{Seed, Signer},
    error::ProgramError,
    sysvars::{clock::Clock, Sysvar},
    AccountView, Address, ProgramResult,
};

use crate::{
    accounts::{
        find_submission_address, load_bounty, require_signer, require_system_program,
        require_writable, submission_exists,
    },
    admission::{require_mode, Mode},
    error::SudokuBountyError,
    instruction::ArgReader,
    settlement,
    state::{Bounty, Submission, SUBMISSION_SEED},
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

    require_signer(solver)?;
    require_writable(solver)?;
    require_writable(bounty_account)?;
    require_writable(submission_account)?;
    require_system_program(system_program)?;

    let now = Clock::get()?.unix_timestamp;
    let (seq, created_slot) = {
        let bounty = load_bounty(bounty_account, program_id)?;
        require_mode(&bounty, Mode::CommitReveal)?;
        if now >= bounty.commit_deadline() {
            return Err(SudokuBountyError::CommitClosed.into());
        }
        (bounty.commit_count(), bounty.created_slot())
    };
    let next_commit_count = seq.checked_add(1).ok_or(ProgramError::ArithmeticOverflow)?;

    let bounty_address = *bounty_account.address();
    let solver_address = *solver.address();
    let (expected, bump) = find_submission_address(&bounty_address, &solver_address, program_id)?;
    if submission_account.address() != &expected {
        return Err(ProgramError::InvalidSeeds);
    }

    if !submission_exists(submission_account, program_id)? {
        let bump_seed = [bump];
        let seeds = [
            Seed::from(SUBMISSION_SEED),
            Seed::from(bounty_address.as_ref()),
            Seed::from(solver_address.as_ref()),
            Seed::from(&bump_seed),
        ];
        settlement::create_program_account(
            solver,
            submission_account,
            Submission::LEN,
            program_id,
            &Signer::from(&seeds),
        )?;
    }

    {
        let mut data = submission_account.try_borrow_mut()?;
        Submission::from_bytes_mut(&mut data)?.record_commit(
            bump,
            &bounty_address,
            &solver_address,
            &commitment,
            seq,
            created_slot,
        );
    }
    let mut data = bounty_account.try_borrow_mut()?;
    Bounty::from_bytes_mut(&mut data)?.set_commit_count(next_commit_count);
    Ok(())
}
