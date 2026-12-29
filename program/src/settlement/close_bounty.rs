//! `close_bounty_sol` and `close_bounty_token` (spec 5.3). The checks that do
//! not depend on the asset are shared.

use pinocchio::{
    error::ProgramError,
    sysvars::{clock::Clock, Sysvar},
    AccountView, Address, ProgramResult,
};

use crate::{
    accounts::{require_signer, require_writable, SignerAccount},
    admission,
    error::SudokuBountyError,
    instruction::ArgReader,
    settlement,
    state::{Asset, BountyAccount},
    token::{TokenMint, TokenProgram},
};

/// The checks of spec 5.3 for both variants: the Bounty account, the asset,
/// the creator, and that the winners list is final, asked of the bounty's
/// admission module. Returns the checked Bounty.
pub(crate) fn check_close<'a>(
    program_id: &Address,
    creator: &SignerAccount<'_>,
    bounty_account: &'a mut AccountView,
    asset: Asset,
    now: i64,
) -> Result<BountyAccount<'a>, ProgramError> {
    let bounty_account = BountyAccount::load(bounty_account, program_id)?;
    {
        let bounty = bounty_account.read()?;
        if bounty.asset() != asset as u8 {
            return Err(SudokuBountyError::WrongAsset.into());
        }
        if creator.address() != bounty.creator() {
            return Err(ProgramError::IncorrectAuthority);
        }
        if !admission::winners_final(&bounty, now)? {
            return Err(SudokuBountyError::CloseNotAllowed.into());
        }
    }
    Ok(bounty_account)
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

    let signer = require_signer(creator)?;
    require_writable(creator)?;
    require_writable(bounty_account)?;

    let now = Clock::get()?.unix_timestamp;
    let mut bounty_account = check_close(program_id, &signer, bounty_account, Asset::Sol, now)?;

    settlement::refund_unwon_sol(&mut bounty_account, creator)?;
    if settlement::all_winners_paid(&bounty_account)? {
        settlement::close_bounty_account(bounty_account, creator, program_id)?;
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

    let signer = require_signer(creator)?;
    require_writable(creator)?;
    require_writable(bounty_account)?;
    require_writable(vault)?;
    require_writable(destination)?;
    let token_program = TokenProgram::check(token_program)?;
    let asset = token_program.asset();

    let now = Clock::get()?.unix_timestamp;
    let mut bounty_account = check_close(program_id, &signer, bounty_account, asset, now)?;

    let token =
        TokenMint::for_closing_bounty(token_program, mint, vault, &*bounty_account.read()?)?;
    // A destination is never the vault (spec 5.3). Only the addresses are
    // compared here; the account itself is read only before a transfer.
    if destination.address() == vault.address() {
        return Err(SudokuBountyError::DuplicateAccounts.into());
    }

    settlement::refund_unwon_token(&mut bounty_account, &token, vault, destination)?;
    if settlement::all_winners_paid(&bounty_account)? {
        settlement::close_vault(&bounty_account, &token, vault, destination, creator)?;
        settlement::close_bounty_account(bounty_account, creator, program_id)?;
    }
    Ok(())
}
