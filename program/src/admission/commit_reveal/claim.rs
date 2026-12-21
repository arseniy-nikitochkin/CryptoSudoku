//! `claim_sol` and `claim_token` (spec 5.3). The checks that do not depend on
//! the asset are shared. Anyone may send a claim; the prize only goes to the
//! submission's solver.

use pinocchio::{
    error::ProgramError,
    sysvars::{clock::Clock, Sysvar},
    AccountView, Address, ProgramResult,
};

use super::is_winner;
use crate::{
    accounts::{check_submission_address, load_bounty, load_submission, require_writable},
    admission::{require_mode, Mode},
    error::SudokuBountyError,
    instruction::ArgReader,
    settlement,
    state::{Asset, SubmissionState},
    token::{token_program_asset, TokenMint},
};

/// The checks of spec 5.3 for both variants, in the spec's order. The solver
/// seed of the submission address is the payee account, never a stored field.
pub(crate) fn check_claim(
    program_id: &Address,
    solver: &AccountView,
    bounty_account: &AccountView,
    submission_account: &AccountView,
    asset: Asset,
    now: i64,
) -> ProgramResult {
    let bounty = load_bounty(bounty_account, program_id)?;
    if bounty.asset() != asset as u8 {
        return Err(SudokuBountyError::WrongAsset.into());
    }
    require_mode(&bounty, Mode::CommitReveal)?;

    let submission = load_submission(submission_account, program_id)?;
    check_submission_address(
        submission_account,
        bounty_account.address(),
        solver.address(),
        submission.bump(),
        program_id,
    )?;
    if submission.state() != SubmissionState::Verified as u8 {
        return Err(SudokuBountyError::NotVerified.into());
    }
    if submission.bounty_created_slot() != bounty.created_slot() {
        return Err(SudokuBountyError::StaleSubmission.into());
    }

    let seq = submission.seq();
    if !is_winner(&bounty, seq) {
        return Err(SudokuBountyError::NotAWinner.into());
    }
    // A sequence number below N can never be pushed out of the list (5.4), so
    // it is paid at once. Any other winner waits for the list to be final.
    if now < bounty.reveal_deadline() && seq >= u32::from(bounty.max_winners()) {
        return Err(SudokuBountyError::ClaimNotOpen.into());
    }
    Ok(())
}

/// Accounts: solver (writable), bounty (writable), submission (writable).
///
/// Pays the prize to the solver and closes the submission, returning its rent
/// to the solver. The close is what prevents a second claim.
#[inline(never)]
pub fn claim_sol(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [solver, bounty_account, submission_account, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    ArgReader::new(data).finish()?;

    require_writable(solver)?;
    require_writable(bounty_account)?;
    require_writable(submission_account)?;

    let now = Clock::get()?.unix_timestamp;
    check_claim(
        program_id,
        solver,
        bounty_account,
        submission_account,
        Asset::Sol,
        now,
    )?;

    settlement::pay_one_prize_sol(bounty_account, solver)?;
    settlement::close_program_account(submission_account, solver, program_id)
}

/// Accounts: solver (writable), bounty (writable), submission (writable),
/// mint, vault (writable), solver token account (writable), token program.
///
/// Checks as `claim_sol`, with the token program matching the bounty's asset,
/// then the mint and the vault, then the destination: its authority is the
/// solver, and if the solver did not sign, it is the solver's associated token
/// account for the mint. Pays the prize from the vault and closes the
/// submission, returning its rent to the solver.
#[inline(never)]
pub fn claim_token(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let [solver, bounty_account, submission_account, mint, vault, destination, token_program, ..] =
        accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    ArgReader::new(data).finish()?;

    require_writable(solver)?;
    require_writable(bounty_account)?;
    require_writable(submission_account)?;
    require_writable(vault)?;
    require_writable(destination)?;
    let asset = token_program_asset(token_program)?;

    let now = Clock::get()?.unix_timestamp;
    check_claim(
        program_id,
        solver,
        bounty_account,
        submission_account,
        asset,
        now,
    )?;

    let token = {
        let bounty = load_bounty(bounty_account, program_id)?;
        TokenMint::for_bounty(token_program, mint, vault, &bounty)?
    };
    token.check_destination(destination, vault, solver.address())?;
    // A third party sending the claim may only pay the account the solver
    // watches: the solver's associated token account (spec 6, row 26).
    if !solver.is_signer() {
        token.check_associated_destination(destination, solver.address())?;
    }

    settlement::pay_one_prize_token(bounty_account, &token, vault, destination)?;
    settlement::close_program_account(submission_account, solver, program_id)
}
