//! `close_winner_record` (spec 15.10): a winner recovers the record's rent once
//! the bounty is gone. While the bounty instance exists the record stays,
//! because it is what keeps the wallet from winning again.

use pinocchio::{error::ProgramError, AccountView, Address, ProgramResult};

use crate::{
    accounts::{require_signer, require_writable},
    error::SudokuBountyError,
    instruction::ArgReader,
    settlement,
    state::{BountyAccount, WinnerRecordAccount},
};

/// Accounts: solver (signer, writable), winner record (writable), bounty.
#[inline(never)]
pub fn close_winner_record(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let [solver, record_account, bounty_account, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    ArgReader::new(data).finish()?;

    let signer = require_signer(solver)?;
    require_writable(solver)?;
    require_writable(record_account)?;

    let record_account =
        WinnerRecordAccount::load_with_stored_bounty(record_account, signer.address(), program_id)?;
    {
        let record = record_account.read()?;
        if bounty_account.address() != record.bounty() {
            return Err(SudokuBountyError::BountyMismatch.into());
        }
        if let Some(bounty) = BountyAccount::load_if_exists(bounty_account, program_id)? {
            if bounty.read()?.created_slot() == record.bounty_created_slot() {
                return Err(SudokuBountyError::CloseNotAllowed.into());
            }
        }
    }
    settlement::close_winner_record_account(record_account, solver, program_id)
}
