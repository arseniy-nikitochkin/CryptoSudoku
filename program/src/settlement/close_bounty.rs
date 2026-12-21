//! `close_bounty_sol` and `close_bounty_token` (spec 5.3). The checks that do
//! not depend on the asset are shared.

use pinocchio::{
    error::ProgramError,
    sysvars::{clock::Clock, Sysvar},
    AccountView, Address, ProgramResult,
};

use crate::{
    accounts::{load_bounty, require_signer, require_writable},
    admission,
    error::SudokuBountyError,
    instruction::ArgReader,
    settlement,
    state::Asset,
    token::{token_program_asset, TokenMint},
};

/// The checks of spec 5.3 for both variants: the asset, the creator, and that
/// the winners list is final, asked of the bounty's admission module.
pub(crate) fn check_close(
    program_id: &Address,
    creator: &AccountView,
    bounty_account: &AccountView,
    asset: Asset,
    now: i64,
) -> ProgramResult {
    let bounty = load_bounty(bounty_account, program_id)?;
    if bounty.asset() != asset as u8 {
        return Err(SudokuBountyError::WrongAsset.into());
    }
    if creator.address() != bounty.creator() {
        return Err(ProgramError::IncorrectAuthority);
    }
    if !admission::winners_final(&bounty, now)? {
        return Err(SudokuBountyError::CloseNotAllowed.into());
    }
    Ok(())
}

/// Accounts: creator (signer, writable), bounty (writable).
///
/// Refunds the unwon prizes once, then closes the Bounty account if every
/// prize that was won has been paid. Otherwise the account stays open.
#[inline(never)]
pub fn close_bounty_sol(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let [creator, bounty_account, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    ArgReader::new(data).finish()?;

    require_signer(creator)?;
    require_writable(creator)?;
    require_writable(bounty_account)?;

    let now = Clock::get()?.unix_timestamp;
    check_close(program_id, creator, bounty_account, Asset::Sol, now)?;

    settlement::refund_unwon_sol(bounty_account, creator)?;
    if settlement::all_winners_paid(bounty_account)? {
        settlement::close_program_account(bounty_account, creator, program_id)?;
    }
    Ok(())
}

/// Accounts: creator (signer, writable), bounty (writable), mint, vault
/// (writable), creator token account (writable), token program.
///
/// Checks as `close_bounty_sol`, with the token program matching the bounty's
/// asset, then the mint's address and the vault, then that the creator token
/// account is not the vault, by address only. Refunds the unwon prizes once.
/// Then, if every prize that was won has been paid, sends what is left in the
/// vault to the creator token account, closes the vault and closes the Bounty
/// account. The creator token account's data is checked (a token account whose
/// authority is the creator) and the mint account is read, for its decimals,
/// only when a transfer is made. So when nothing is left to transfer, the close
/// also works after the mint and the creator token account have been closed.
#[inline(never)]
pub fn close_bounty_token(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let [creator, bounty_account, mint, vault, destination, token_program, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    ArgReader::new(data).finish()?;

    require_signer(creator)?;
    require_writable(creator)?;
    require_writable(bounty_account)?;
    require_writable(vault)?;
    require_writable(destination)?;
    let asset = token_program_asset(token_program)?;

    let now = Clock::get()?.unix_timestamp;
    check_close(program_id, creator, bounty_account, asset, now)?;

    let token = {
        let bounty = load_bounty(bounty_account, program_id)?;
        TokenMint::for_closing_bounty(token_program, mint, vault, &bounty)?
    };
    // A destination is never the vault (spec 5.3). Only the addresses are
    // compared here; the account itself is read only before a transfer.
    if destination.address() == vault.address() {
        return Err(SudokuBountyError::DuplicateAccounts.into());
    }

    settlement::refund_unwon_token(bounty_account, &token, vault, destination)?;
    if settlement::all_winners_paid(bounty_account)? {
        settlement::close_vault(bounty_account, &token, vault, destination, creator)?;
        settlement::close_program_account(bounty_account, creator, program_id)?;
    }
    Ok(())
}
