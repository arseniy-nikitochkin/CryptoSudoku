//! Settlement: holds the pool, pays one prize, refunds unwon prizes and closes
//! accounts (spec 4). The routines in this module are the only code that moves
//! lamports or tokens. `create_bounty_*` and `close_bounty_*` are built on them;
//! admission code decides who is paid and calls them.
//!
//! The routines trust their caller to have checked the accounts: owner, type,
//! version, address, signer and writable flags, and the program ids. They still
//! guard what they move: each routine that touches the pool reads the Bounty
//! and refuses one of another asset (`WrongAsset`), so a SOL routine never runs
//! on a token bounty and a token routine never runs on a SOL bounty. The token
//! routines also refuse a mint or vault that is not the Bounty's own. The
//! Bounty state is therefore written before the deposit. The refund and the
//! vault close check the creator's token account themselves, and only when
//! they transfer to it.
//!
//! The token variants sit beside the SOL ones and share the bookkeeping. Every
//! token transfer is `TransferChecked`; transfers out of the vault are signed
//! with the Bounty PDA's seeds. The token builders also check the token program
//! id before each call.

pub mod close_bounty;
pub mod create_bounty;

use pinocchio::{
    cpi::{Seed, Signer},
    error::ProgramError,
    sysvars::{rent::Rent, Sysvar},
    AccountView, Address, ProgramResult,
};
use pinocchio_associated_token_account::instructions::CreateIdempotent;
use pinocchio_system::instructions::{Allocate, Assign, CreateAccount, Transfer};
use pinocchio_token::instructions::{CloseAccount, TransferChecked};

use crate::{
    error::SudokuBountyError,
    state::{Asset, Bounty, BOUNTY_DISCRIMINATOR, BOUNTY_SEED},
    token::TokenMint,
};

/// Creates an account of `space` bytes owned by this program at a PDA, signed
/// with `signer`, the PDA's seeds. `payer` funds the rent deposit.
///
/// The address may already hold lamports, sent by anyone (spec 6, row 16). Then
/// the payer tops it up to the rent deposit, and the account is allocated and
/// assigned instead of created. The caller has checked that nothing was created
/// at the address before.
pub fn create_program_account(
    payer: &AccountView,
    account: &AccountView,
    space: usize,
    program_id: &Address,
    signer: &Signer,
) -> ProgramResult {
    let rent = Rent::get()?.try_minimum_balance(space)?;
    let space = u64::try_from(space).map_err(|_| ProgramError::ArithmeticOverflow)?;
    let signers = core::slice::from_ref(signer);

    let balance = account.lamports();
    if balance == 0 {
        return CreateAccount {
            from: payer,
            to: account,
            lamports: rent,
            space,
            owner: program_id,
        }
        .invoke_signed(signers);
    }

    let shortfall = rent.saturating_sub(balance);
    if shortfall > 0 {
        Transfer {
            from: payer,
            to: account,
            lamports: shortfall,
        }
        .invoke()?;
    }
    Allocate { account, space }.invoke_signed(signers)?;
    Assign {
        account,
        owner: program_id,
    }
    .invoke_signed(signers)
}

/// Deposits a SOL pool: `amount` lamports from the creator into the Bounty
/// account, on top of its rent deposit. The Bounty state is already written
/// and its asset must be SOL.
pub fn deposit_sol(
    creator: &AccountView,
    bounty_account: &AccountView,
    amount: u64,
) -> ProgramResult {
    {
        let data = bounty_account.try_borrow()?;
        check_asset(Bounty::from_bytes(&data)?, Asset::Sol)?;
    }
    Transfer {
        from: creator,
        to: bounty_account,
        lamports: amount,
    }
    .invoke()
}

/// Pays one prize of a SOL bounty to `solver` by debiting the Bounty account,
/// and counts it in `claimed`. The caller has checked that the solver holds a
/// winner slot that has not been paid.
pub fn pay_one_prize_sol(
    bounty_account: &mut AccountView,
    solver: &mut AccountView,
) -> ProgramResult {
    let prize = record_prize_paid(bounty_account, Asset::Sol)?;
    move_lamports(bounty_account, solver, prize)
}

/// Pays the prizes nobody won, `(max_winners - winners_len) * prize_per_winner`,
/// from a SOL bounty to the creator, once. Does nothing if `refunded` is set.
/// The caller has checked that the winners list is final.
pub fn refund_unwon_sol(
    bounty_account: &mut AccountView,
    creator: &mut AccountView,
) -> ProgramResult {
    let amount = record_refund(bounty_account, Asset::Sol)?;
    if amount == 0 {
        return Ok(());
    }
    move_lamports(bounty_account, creator, amount)
}

/// Whether every prize that was won has been paid: `claimed == winners_len`.
pub fn all_winners_paid(bounty_account: &AccountView) -> Result<bool, ProgramError> {
    let data = bounty_account.try_borrow()?;
    let bounty = Bounty::from_bytes(&data)?;
    Ok(bounty.claimed() == bounty.winners_len())
}

/// Closes an account owned by this program, a Bounty or a Submission: moves
/// all its lamports to `recipient`, then releases it to the System Program with
/// no data. Refuses any other account (`InvalidAccountOwner`), so it can never
/// be applied to the vault, which the token program owns.
pub fn close_program_account(
    account: &mut AccountView,
    recipient: &mut AccountView,
    program_id: &Address,
) -> ProgramResult {
    if !account.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountOwner);
    }
    let lamports = account.lamports();
    move_lamports(account, recipient, lamports)?;
    account.close()
}

/// Creates the vault of a token bounty, the Bounty PDA's associated token
/// account for the mint, with the idempotent create instruction, so an account
/// created there beforehand does not block creation (spec 6, row 16). `payer`
/// funds its rent deposit.
pub fn create_vault(
    payer: &AccountView,
    vault: &AccountView,
    bounty_account: &AccountView,
    token: &TokenMint<'_>,
    system_program: &AccountView,
) -> ProgramResult {
    check_token_bounty(bounty_account, token, vault)?;
    CreateIdempotent {
        funding_account: payer,
        account: vault,
        wallet: bounty_account,
        mint: token.mint(),
        system_program,
        token_program: token.token_program(),
    }
    .invoke()
}

/// Deposits a token pool: `amount` from `source`, signed by its `authority`,
/// into the vault. The Bounty state is already written, with this asset, mint
/// and vault. The vault balance must grow by exactly `amount`
/// (`DepositMismatch`).
pub fn deposit_token(
    bounty_account: &AccountView,
    token: &TokenMint<'_>,
    source: &AccountView,
    vault: &AccountView,
    authority: &AccountView,
    amount: u64,
) -> ProgramResult {
    check_token_bounty(bounty_account, token, vault)?;
    let decimals = token.decimals()?;
    let before = token.balance(vault)?;
    TransferChecked::new(source, token.mint(), vault, authority, amount, decimals)
        .invoke_with_program(token.token_program().address())?;
    let after = token.balance(vault)?;
    if after.checked_sub(before) != Some(amount) {
        return Err(SudokuBountyError::DepositMismatch.into());
    }
    Ok(())
}

/// Pays one prize of a token bounty from the vault to `destination`, and
/// counts it in `claimed`. The caller has checked that the solver holds a
/// winner slot that has not been paid, and that the solver is the
/// destination's authority.
pub fn pay_one_prize_token(
    bounty_account: &mut AccountView,
    token: &TokenMint<'_>,
    vault: &AccountView,
    destination: &AccountView,
) -> ProgramResult {
    let prize = record_prize_paid(bounty_account, token.asset())?;
    transfer_from_vault(bounty_account, token, vault, destination, prize)
}

/// Pays the prizes nobody won from the vault of a token bounty to
/// `destination`, once, as [`refund_unwon_sol`] does. A transfer of zero is
/// skipped. Only a transfer checks `destination`, whose authority must be the
/// creator, and reads the mint (spec 5.3 `close_bounty_token`).
pub fn refund_unwon_token(
    bounty_account: &mut AccountView,
    token: &TokenMint<'_>,
    vault: &AccountView,
    destination: &AccountView,
) -> ProgramResult {
    let amount = record_refund(bounty_account, token.asset())?;
    if amount == 0 {
        return Ok(());
    }
    check_refund_destination(bounty_account, token, vault, destination)?;
    transfer_from_vault(bounty_account, token, vault, destination, amount)
}

/// Empties and closes the vault of a token bounty. The balance is read now,
/// after any refund, and sent to `destination` unless it is zero. Only that
/// transfer checks `destination`, whose authority must be the creator, and
/// reads the mint; closing the vault needs neither, so it works after the
/// creator's token account and the mint have been closed. The vault's lamports
/// go to `recipient`, who paid its rent deposit.
pub fn close_vault(
    bounty_account: &AccountView,
    token: &TokenMint<'_>,
    vault: &AccountView,
    destination: &AccountView,
    recipient: &AccountView,
) -> ProgramResult {
    check_token_bounty(bounty_account, token, vault)?;
    let balance = token.balance(vault)?;
    if balance > 0 {
        check_refund_destination(bounty_account, token, vault, destination)?;
        transfer_from_vault(bounty_account, token, vault, destination, balance)?;
    }
    let seeds = BountySeeds::read(bounty_account)?;
    let seeds = seeds.seeds();
    CloseAccount::new(vault, recipient, bounty_account)
        .invoke_signed_with_program(&[Signer::from(&seeds)], token.token_program().address())
}

/// The settlement routines' own guard: the account holds a Bounty
/// (`InvalidAccountData`) whose asset is `asset` (`WrongAsset`).
fn check_asset(bounty: &Bounty, asset: Asset) -> ProgramResult {
    if bounty.discriminator() != BOUNTY_DISCRIMINATOR {
        return Err(ProgramError::InvalidAccountData);
    }
    if bounty.asset() != asset as u8 {
        return Err(SudokuBountyError::WrongAsset.into());
    }
    Ok(())
}

/// The guard of the token routines: the Bounty's asset is the token's
/// (`WrongAsset`), and the mint (`MintMismatch`) and the vault
/// (`VaultMismatch`) are the Bounty's own.
fn check_token_bounty(
    bounty_account: &AccountView,
    token: &TokenMint<'_>,
    vault: &AccountView,
) -> ProgramResult {
    let data = bounty_account.try_borrow()?;
    let bounty = Bounty::from_bytes(&data)?;
    check_asset(bounty, token.asset())?;
    if bounty.mint() != token.mint().address() {
        return Err(SudokuBountyError::MintMismatch.into());
    }
    if bounty.vault() != vault.address() {
        return Err(SudokuBountyError::VaultMismatch.into());
    }
    Ok(())
}

/// Counts one more prize as paid and returns its amount, for a Bounty of
/// `asset`. A bounty never pays more prizes than it has winners (`NotAWinner`),
/// which also keeps the pool from paying any prize twice.
fn record_prize_paid(bounty_account: &mut AccountView, asset: Asset) -> Result<u64, ProgramError> {
    let mut data = bounty_account.try_borrow_mut()?;
    let bounty = Bounty::from_bytes_mut(&mut data)?;
    check_asset(bounty, asset)?;
    if bounty.claimed() >= bounty.winners_len() {
        return Err(SudokuBountyError::NotAWinner.into());
    }
    let claimed = bounty
        .claimed()
        .checked_add(1)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    bounty.set_claimed(claimed);
    Ok(bounty.prize_per_winner())
}

/// For a Bounty of `asset`: sets `refunded` and returns the amount of the unwon
/// prizes, or returns zero if `refunded` was already set.
fn record_refund(bounty_account: &mut AccountView, asset: Asset) -> Result<u64, ProgramError> {
    let mut data = bounty_account.try_borrow_mut()?;
    let bounty = Bounty::from_bytes_mut(&mut data)?;
    check_asset(bounty, asset)?;
    if bounty.refunded() {
        return Ok(0);
    }
    let unwon = bounty
        .max_winners()
        .checked_sub(bounty.winners_len())
        .ok_or(ProgramError::ArithmeticOverflow)?;
    let amount = u64::from(unwon)
        .checked_mul(bounty.prize_per_winner())
        .ok_or(ProgramError::ArithmeticOverflow)?;
    bounty.set_refunded();
    Ok(amount)
}

/// Moves lamports between two accounts. `from` must be owned by this program.
/// The debit is applied before the credit is read, so the total is unchanged
/// even if both are the same account.
fn move_lamports(from: &mut AccountView, to: &mut AccountView, amount: u64) -> ProgramResult {
    let from_balance = from
        .lamports()
        .checked_sub(amount)
        .ok_or(ProgramError::InsufficientFunds)?;
    from.set_lamports(from_balance);
    let to_balance = to
        .lamports()
        .checked_add(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    to.set_lamports(to_balance);
    Ok(())
}

/// Checks a token account that is about to receive tokens returned to the
/// creator (spec 5.6, "Destination accounts"): not the vault
/// (`DuplicateAccounts`), a token account of the token program
/// (`InvalidAccountOwner`, `InvalidAccountData`, `UninitializedAccount`), and
/// its authority is the Bounty's creator (`DestinationNotOwned`).
fn check_refund_destination(
    bounty_account: &AccountView,
    token: &TokenMint<'_>,
    vault: &AccountView,
    destination: &AccountView,
) -> ProgramResult {
    let creator = {
        let data = bounty_account.try_borrow()?;
        *Bounty::from_bytes(&data)?.creator()
    };
    token.check_destination(destination, vault, &creator)
}

/// Moves `amount` tokens out of the vault, signed by the Bounty PDA, which is
/// the vault's authority.
fn transfer_from_vault(
    bounty_account: &AccountView,
    token: &TokenMint<'_>,
    vault: &AccountView,
    destination: &AccountView,
    amount: u64,
) -> ProgramResult {
    check_token_bounty(bounty_account, token, vault)?;
    // The mint is read here, when a transfer is made, and not before (spec 5.3
    // `close_bounty_token`).
    let decimals = token.decimals()?;
    let seeds = BountySeeds::read(bounty_account)?;
    let seeds = seeds.seeds();
    TransferChecked::new(
        vault,
        token.mint(),
        destination,
        bounty_account,
        amount,
        decimals,
    )
    .invoke_signed_with_program(&[Signer::from(&seeds)], token.token_program().address())
}

/// The signer seeds of a Bounty PDA, `["bounty", creator, id, bump]`, read from
/// the Bounty account, whose address the caller has checked against them.
struct BountySeeds {
    creator: Address,
    id: [u8; 8],
    bump: [u8; 1],
}

impl BountySeeds {
    fn read(bounty_account: &AccountView) -> Result<Self, ProgramError> {
        let data = bounty_account.try_borrow()?;
        let bounty = Bounty::from_bytes(&data)?;
        Ok(Self {
            creator: *bounty.creator(),
            id: bounty.id().to_le_bytes(),
            bump: [bounty.bump()],
        })
    }

    fn seeds(&self) -> [Seed<'_>; 4] {
        [
            Seed::from(BOUNTY_SEED),
            Seed::from(self.creator.as_ref()),
            Seed::from(&self.id),
            Seed::from(&self.bump),
        ]
    }
}
