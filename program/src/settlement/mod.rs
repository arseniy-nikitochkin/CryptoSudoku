//! Settlement: holds the pool, pays one prize, refunds unwon prizes and closes
//! accounts (spec 4). The routines in this module are the only code that moves
//! lamports or tokens. `create_bounty_*` and `close_bounty_*` are built on them;
//! admission code decides who is paid and calls them.
//!
//! The routines trust their caller to have checked the accounts: owner, type,
//! version, address, signer and writable flags, and the program ids. A Bounty
//! comes in as a [`BountyAccount`] and a wallet that pays as a
//! [`SignerAccount`], so the compiler holds the caller to the account checks
//! and the signer check. The routines still guard what they move: each routine
//! that touches the pool reads the Bounty and refuses one of another asset
//! (`WrongAsset`), so a SOL routine never runs on a token bounty and a token
//! routine never runs on a SOL bounty. The token routines also refuse a mint or
//! vault that is not the Bounty's own. The Bounty state is therefore written
//! before the deposit. The refund and the vault close check the creator's token
//! account themselves, and only when they transfer to it.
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
    accounts::SignerAccount,
    error::SudokuBountyError,
    state::{
        Asset, Bounty, BountyAccount, ProofUploadAccount, SubmissionAccount, WinnerRecordAccount,
        BOUNTY_DISCRIMINATOR, BOUNTY_SEED,
    },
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
    payer: &SignerAccount<'_>,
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
            from: payer.view(),
            to: account,
            lamports: rent,
            space,
            owner: program_id,
        }
        .invoke_signed(signers);
    }

    top_up(payer, account, rent)?;
    Allocate { account, space }.invoke_signed(signers)?;
    Assign {
        account,
        owner: program_id,
    }
    .invoke_signed(signers)
}

/// Brings an account of this program to the rent deposit for `space` bytes,
/// before it grows to them. `payer` funds what is missing.
pub fn top_up_rent(
    payer: &SignerAccount<'_>,
    account: &AccountView,
    space: usize,
) -> ProgramResult {
    top_up(payer, account, Rent::get()?.try_minimum_balance(space)?)
}

/// Transfers what `account` lacks to hold `target` lamports. Nothing if it holds
/// them.
fn top_up(payer: &SignerAccount<'_>, account: &AccountView, target: u64) -> ProgramResult {
    let shortfall = target.saturating_sub(account.lamports());
    if shortfall == 0 {
        return Ok(());
    }
    Transfer {
        from: payer.view(),
        to: account,
        lamports: shortfall,
    }
    .invoke()
}

/// Deposits a SOL pool: `amount` lamports from the creator into the Bounty
/// account, on top of its rent deposit. The Bounty state is already written
/// and its asset must be SOL.
pub fn deposit_sol(
    creator: &SignerAccount<'_>,
    bounty: &BountyAccount<'_>,
    amount: u64,
) -> ProgramResult {
    check_asset(&*bounty.read()?, Asset::Sol)?;
    Transfer {
        from: creator.view(),
        to: bounty.view(),
        lamports: amount,
    }
    .invoke()
}

/// Pays one prize of a SOL bounty to `solver` by debiting the Bounty account,
/// and counts it in `claimed`. The caller has checked that the solver holds a
/// winner slot that has not been paid.
pub fn pay_one_prize_sol(
    bounty: &mut BountyAccount<'_>,
    solver: &mut AccountView,
) -> ProgramResult {
    let prize = record_prize_paid(bounty, Asset::Sol)?;
    move_lamports(bounty, solver, prize)
}

/// Pays the prizes nobody won, `(max_winners - winners_len) * prize_per_winner`,
/// from a SOL bounty to the creator, once. Does nothing if `refunded` is set.
/// The caller has checked that the winners list is final.
pub fn refund_unwon_sol(
    bounty: &mut BountyAccount<'_>,
    creator: &mut AccountView,
) -> ProgramResult {
    let amount = record_refund(bounty, Asset::Sol)?;
    if amount == 0 {
        return Ok(());
    }
    move_lamports(bounty, creator, amount)
}

/// Whether every prize that was won has been paid: `claimed == winners_len`.
pub fn all_winners_paid(bounty: &BountyAccount<'_>) -> Result<bool, ProgramError> {
    let bounty = bounty.read()?;
    Ok(bounty.claimed() == bounty.winners_len())
}

/// Closes a Bounty account as [`close_program_account`] does. The compiler
/// keeps the handle from being used after the close, because the routine
/// consumes it. A copy of its view taken before the close can still be
/// passed to another program, and its address, owner, lamports, flags, data
/// length and borrow state read. Its data cannot be read, because the lint
/// refuses the data borrows (`state` module).
pub fn close_bounty_account(
    bounty: BountyAccount<'_>,
    recipient: &mut AccountView,
    program_id: &Address,
) -> ProgramResult {
    close_program_account(bounty, recipient, program_id)
}

/// Closes a Submission account as [`close_program_account`] does. The compiler
/// keeps the handle from being used after the close, because the routine
/// consumes it. A copy of its view taken before the close can still be
/// passed to another program, and its address, owner, lamports, flags, data
/// length and borrow state read. Its data cannot be read, because the lint
/// refuses the data borrows (`state` module).
pub fn close_submission_account(
    submission: SubmissionAccount<'_>,
    recipient: &mut AccountView,
    program_id: &Address,
) -> ProgramResult {
    close_program_account(submission, recipient, program_id)
}

/// Closes a WinnerRecord account as [`close_submission_account`] closes a
/// Submission.
pub fn close_winner_record_account(
    record: WinnerRecordAccount<'_>,
    recipient: &mut AccountView,
    program_id: &Address,
) -> ProgramResult {
    close_program_account(record, recipient, program_id)
}

/// Closes a ProofUpload account as [`close_submission_account`] closes a
/// Submission.
pub fn close_proof_upload_account(
    upload: ProofUploadAccount<'_>,
    recipient: &mut AccountView,
    program_id: &Address,
) -> ProgramResult {
    close_program_account(upload, recipient, program_id)
}

/// A handle of one of the program's accounts, whose lamports the routines in this module
/// move, and which they close.
trait ProgramAccount: Sized {
    fn view(&self) -> &AccountView;
    fn set_lamports(&mut self, lamports: u64);
    fn close(self) -> ProgramResult;
}

impl ProgramAccount for BountyAccount<'_> {
    fn view(&self) -> &AccountView {
        BountyAccount::view(self)
    }
    fn set_lamports(&mut self, lamports: u64) {
        BountyAccount::set_lamports(self, lamports);
    }
    fn close(self) -> ProgramResult {
        BountyAccount::close(self)
    }
}

impl ProgramAccount for SubmissionAccount<'_> {
    fn view(&self) -> &AccountView {
        SubmissionAccount::view(self)
    }
    fn set_lamports(&mut self, lamports: u64) {
        SubmissionAccount::set_lamports(self, lamports);
    }
    fn close(self) -> ProgramResult {
        SubmissionAccount::close(self)
    }
}

impl ProgramAccount for WinnerRecordAccount<'_> {
    fn view(&self) -> &AccountView {
        WinnerRecordAccount::view(self)
    }
    fn set_lamports(&mut self, lamports: u64) {
        WinnerRecordAccount::set_lamports(self, lamports);
    }
    fn close(self) -> ProgramResult {
        WinnerRecordAccount::close(self)
    }
}

impl ProgramAccount for ProofUploadAccount<'_> {
    fn view(&self) -> &AccountView {
        ProofUploadAccount::view(self)
    }
    fn set_lamports(&mut self, lamports: u64) {
        ProofUploadAccount::set_lamports(self, lamports);
    }
    fn close(self) -> ProgramResult {
        ProofUploadAccount::close(self)
    }
}

/// Closes an account owned by this program, whatever its type: moves
/// all its lamports to `recipient`, then releases it to the System Program with
/// no data. Refuses any other account (`InvalidAccountOwner`), so it can never
/// be applied to the vault, which the token program owns.
fn close_program_account(
    mut account: impl ProgramAccount,
    recipient: &mut AccountView,
    program_id: &Address,
) -> ProgramResult {
    if !account.view().owned_by(program_id) {
        return Err(ProgramError::InvalidAccountOwner);
    }
    let lamports = account.view().lamports();
    move_lamports(&mut account, recipient, lamports)?;
    account.close()
}

/// Creates the vault of a token bounty, the Bounty PDA's associated token
/// account for the mint, with the idempotent create instruction, so an account
/// created there beforehand does not block creation (spec 6, row 16). `payer`
/// funds its rent deposit.
pub fn create_vault(
    payer: &SignerAccount<'_>,
    vault: &AccountView,
    bounty: &BountyAccount<'_>,
    token: &TokenMint<'_>,
    system_program: &AccountView,
) -> ProgramResult {
    check_token_bounty(bounty, token, vault)?;
    CreateIdempotent {
        funding_account: payer.view(),
        account: vault,
        wallet: bounty.view(),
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
    bounty: &BountyAccount<'_>,
    token: &TokenMint<'_>,
    source: &AccountView,
    vault: &AccountView,
    authority: &SignerAccount<'_>,
    amount: u64,
) -> ProgramResult {
    check_token_bounty(bounty, token, vault)?;
    let decimals = token.decimals()?;
    let before = token.balance(vault)?;
    TransferChecked::new(
        source,
        token.mint(),
        vault,
        authority.view(),
        amount,
        decimals,
    )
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
    bounty: &mut BountyAccount<'_>,
    token: &TokenMint<'_>,
    vault: &AccountView,
    destination: &AccountView,
) -> ProgramResult {
    let prize = record_prize_paid(bounty, token.asset())?;
    transfer_from_vault(bounty, token, vault, destination, prize)
}

/// Pays the prizes nobody won from the vault of a token bounty to
/// `destination`, once, as [`refund_unwon_sol`] does. A transfer of zero is
/// skipped. Only a transfer checks `destination`, whose authority must be the
/// creator, and reads the mint (spec 5.3 `close_bounty_token`).
pub fn refund_unwon_token(
    bounty: &mut BountyAccount<'_>,
    token: &TokenMint<'_>,
    vault: &AccountView,
    destination: &AccountView,
) -> ProgramResult {
    let amount = record_refund(bounty, token.asset())?;
    if amount == 0 {
        return Ok(());
    }
    check_refund_destination(bounty, token, vault, destination)?;
    transfer_from_vault(bounty, token, vault, destination, amount)
}

/// Empties and closes the vault of a token bounty. The balance is read now,
/// after any refund, and sent to `destination` unless it is zero. Only that
/// transfer checks `destination`, whose authority must be the creator, and
/// reads the mint; closing the vault needs neither, so it works after the
/// creator's token account and the mint have been closed. The vault's lamports
/// go to `recipient`, who paid its rent deposit.
pub fn close_vault(
    bounty: &BountyAccount<'_>,
    token: &TokenMint<'_>,
    vault: &AccountView,
    destination: &AccountView,
    recipient: &AccountView,
) -> ProgramResult {
    check_token_bounty(bounty, token, vault)?;
    let balance = token.balance(vault)?;
    if balance > 0 {
        check_refund_destination(bounty, token, vault, destination)?;
        transfer_from_vault(bounty, token, vault, destination, balance)?;
    }
    let seeds = BountySeeds::read(bounty)?;
    let seeds = seeds.seeds();
    CloseAccount::new(vault, recipient, bounty.view())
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
    bounty: &BountyAccount<'_>,
    token: &TokenMint<'_>,
    vault: &AccountView,
) -> ProgramResult {
    let bounty = bounty.read()?;
    check_asset(&bounty, token.asset())?;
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
fn record_prize_paid(bounty: &mut BountyAccount<'_>, asset: Asset) -> Result<u64, ProgramError> {
    let mut bounty = bounty.write()?;
    check_asset(&bounty, asset)?;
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
fn record_refund(bounty: &mut BountyAccount<'_>, asset: Asset) -> Result<u64, ProgramError> {
    let mut bounty = bounty.write()?;
    check_asset(&bounty, asset)?;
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

/// Moves lamports from one of the program's accounts to another account. The
/// debit is applied before the credit is read, so the total is unchanged even
/// if both are the same account.
fn move_lamports(
    from: &mut impl ProgramAccount,
    to: &mut AccountView,
    amount: u64,
) -> ProgramResult {
    let from_balance = from
        .view()
        .lamports()
        .checked_sub(amount)
        .ok_or(ProgramError::InsufficientFunds)?;
    from.set_lamports(from_balance);
    let to_balance = to
        .lamports()
        .checked_add(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    #[allow(
        clippy::disallowed_methods,
        reason = "credits the recipient, a wallet passed as a plain account; the debit goes through the handle"
    )]
    to.set_lamports(to_balance);
    Ok(())
}

/// Checks a token account that is about to receive tokens returned to the
/// creator (spec 5.6, "Destination accounts"): not the vault
/// (`DuplicateAccounts`), a token account of the token program
/// (`InvalidAccountOwner`, `InvalidAccountData`, `UninitializedAccount`), and
/// its authority is the Bounty's creator (`DestinationNotOwned`).
fn check_refund_destination(
    bounty: &BountyAccount<'_>,
    token: &TokenMint<'_>,
    vault: &AccountView,
    destination: &AccountView,
) -> ProgramResult {
    let creator = *bounty.read()?.creator();
    token.check_destination(destination, vault, &creator)
}

/// Moves `amount` tokens out of the vault, signed by the Bounty PDA, which is
/// the vault's authority.
fn transfer_from_vault(
    bounty: &BountyAccount<'_>,
    token: &TokenMint<'_>,
    vault: &AccountView,
    destination: &AccountView,
    amount: u64,
) -> ProgramResult {
    check_token_bounty(bounty, token, vault)?;
    // The mint is read here, when a transfer is made, and not before (spec 5.3
    // `close_bounty_token`).
    let decimals = token.decimals()?;
    let seeds = BountySeeds::read(bounty)?;
    let seeds = seeds.seeds();
    TransferChecked::new(
        vault,
        token.mint(),
        destination,
        bounty.view(),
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
    fn read(bounty: &BountyAccount<'_>) -> Result<Self, ProgramError> {
        let bounty = bounty.read()?;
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
