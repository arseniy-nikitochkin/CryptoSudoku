//! `create_bounty_sol` and `create_bounty_token` (spec 5.3). The argument
//! decoding and the checks that do not depend on the asset are shared.

use pinocchio::{
    cpi::{Seed, Signer},
    error::ProgramError,
    sysvars::{clock::Clock, Sysvar},
    AccountView, Address, ProgramResult,
};
use sudoku_core::check_givens;

use crate::{
    accounts::{
        find_bounty_address, is_unused, require_signer, require_system_program, require_writable,
    },
    admission::{self, Mode},
    constants::MAX_WINNERS,
    error::{board_error, SudokuBountyError},
    instruction::ArgReader,
    settlement,
    state::{Asset, Bounty, NewBounty, BOUNTY_SEED},
    token::{find_associated_token_address, require_associated_token_program, TokenMint},
};

/// Arguments of `create_bounty_sol` and `create_bounty_token`, in order.
pub struct CreateArgs<'a> {
    pub id: u64,
    pub box_side: u8,
    pub max_winners: u8,
    pub mode: u8,
    pub schemes: u16,
    pub prize_per_winner: u64,
    pub commit_deadline: i64,
    pub reveal_deadline: i64,
    pub cells: &'a [u8],
}

impl<'a> CreateArgs<'a> {
    pub fn parse(data: &'a [u8]) -> Result<Self, ProgramError> {
        let mut reader = ArgReader::new(data);
        let args = CreateArgs {
            id: reader.u64()?,
            box_side: reader.u8()?,
            max_winners: reader.u8()?,
            mode: reader.u8()?,
            schemes: reader.u16()?,
            prize_per_winner: reader.u64()?,
            commit_deadline: reader.i64()?,
            reveal_deadline: reader.i64()?,
            cells: reader.bytes()?,
        };
        reader.finish()?;
        Ok(args)
    }
}

/// The argument checks of spec 5.3 for both variants, in the spec's order.
/// Returns the bounty's admission mode and the total to deposit.
pub(crate) fn check_create_args(
    args: &CreateArgs<'_>,
    now: i64,
) -> Result<(Mode, u64), ProgramError> {
    // `mode` and `schemes`: the admission module accepts them for its mode.
    let mode = admission::validate_create_mode(args.mode, args.schemes)?;
    // `box_side` and the length of `cells`, then the givens (5.5).
    check_givens(args.box_side, args.cells).map_err(board_error)?;
    if args.max_winners == 0 || usize::from(args.max_winners) > MAX_WINNERS {
        return Err(SudokuBountyError::InvalidWinnerCount.into());
    }
    if args.prize_per_winner == 0 {
        return Err(SudokuBountyError::InvalidPrize.into());
    }
    let total = args
        .prize_per_winner
        .checked_mul(u64::from(args.max_winners))
        .ok_or(SudokuBountyError::AmountOverflow)?;
    // The schedule: the admission module's bounds for its mode (5.2).
    admission::validate_create_schedule(mode, args.commit_deadline, args.reveal_deadline, now)?;
    Ok((mode, total))
}

/// The bounty address is the PDA for `(creator, id)` and no Bounty exists
/// there. Returns the canonical bump. Lamports at the address are tolerated.
pub(crate) fn check_new_bounty_address(
    creator: &Address,
    id: u64,
    bounty_account: &AccountView,
    program_id: &Address,
) -> Result<u8, ProgramError> {
    let (expected, bump) = find_bounty_address(creator, id, program_id)?;
    if bounty_account.address() != &expected {
        return Err(ProgramError::InvalidSeeds);
    }
    if !is_unused(bounty_account) {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    Ok(bump)
}

/// Accounts: creator (signer, writable), bounty (writable), System Program.
#[inline(never)]
pub fn create_bounty_sol(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let [creator, bounty_account, system_program, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let args = CreateArgs::parse(data)?;

    require_signer(creator)?;
    require_writable(creator)?;
    require_writable(bounty_account)?;
    require_system_program(system_program)?;

    let clock = Clock::get()?;
    let (mode, total) = check_create_args(&args, clock.unix_timestamp)?;
    let creator_address = *creator.address();
    let bump = check_new_bounty_address(&creator_address, args.id, bounty_account, program_id)?;

    let id = args.id.to_le_bytes();
    let bump_seed = [bump];
    let seeds = [
        Seed::from(BOUNTY_SEED),
        Seed::from(creator_address.as_ref()),
        Seed::from(&id),
        Seed::from(&bump_seed),
    ];
    settlement::create_program_account(
        creator,
        bounty_account,
        Bounty::LEN,
        program_id,
        &Signer::from(&seeds),
    )?;
    // The state is written before the deposit, so the settlement routine can
    // check the asset it moves. The instruction is atomic either way.
    {
        let mut data = bounty_account.try_borrow_mut()?;
        Bounty::from_bytes_mut(&mut data)?.initialize(&NewBounty {
            bump,
            asset: Asset::Sol,
            box_side: args.box_side,
            max_winners: args.max_winners,
            mode: mode as u8,
            schemes: args.schemes,
            creator: creator_address,
            mint: Address::default(),
            vault: Address::default(),
            id: args.id,
            prize_per_winner: args.prize_per_winner,
            created_slot: clock.slot,
            commit_deadline: args.commit_deadline,
            reveal_deadline: args.reveal_deadline,
            cells: args.cells,
        })?;
    }
    settlement::deposit_sol(creator, bounty_account, total)
}

/// Accounts: creator (signer, writable), bounty (writable), mint, creator token
/// account (writable), vault (writable), token program, Associated Token
/// Account program, System Program.
///
/// Checks as `create_bounty_sol`, then the token program, the mint (spec 5.6),
/// that the vault is the Bounty's associated token account for the mint, and
/// that the creator's token account is not the vault. Then creates the Bounty
/// account, writes the state, creates the vault, checks that it looks like a
/// fresh associated token account (`InvalidVault`) and deposits the total.
#[inline(never)]
pub fn create_bounty_token(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let [creator, bounty_account, mint, source, vault, token_program, associated_token_program, system_program, ..] =
        accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let args = CreateArgs::parse(data)?;

    require_signer(creator)?;
    require_writable(creator)?;
    require_writable(bounty_account)?;
    require_writable(source)?;
    require_writable(vault)?;
    require_associated_token_program(associated_token_program)?;
    require_system_program(system_program)?;

    let clock = Clock::get()?;
    let (mode, total) = check_create_args(&args, clock.unix_timestamp)?;
    let creator_address = *creator.address();
    let bump = check_new_bounty_address(&creator_address, args.id, bounty_account, program_id)?;

    // The token program, its ownership of the mint, and the mint rules (5.6).
    let token = TokenMint::for_new_bounty(token_program, mint)?;
    let expected_vault = find_associated_token_address(
        bounty_account.address(),
        token_program.address(),
        mint.address(),
    )?;
    if vault.address() != &expected_vault {
        return Err(SudokuBountyError::VaultMismatch.into());
    }
    if source.address() == vault.address() {
        return Err(SudokuBountyError::DuplicateAccounts.into());
    }

    let id = args.id.to_le_bytes();
    let bump_seed = [bump];
    let seeds = [
        Seed::from(BOUNTY_SEED),
        Seed::from(creator_address.as_ref()),
        Seed::from(&id),
        Seed::from(&bump_seed),
    ];
    settlement::create_program_account(
        creator,
        bounty_account,
        Bounty::LEN,
        program_id,
        &Signer::from(&seeds),
    )?;
    // The state is written before the vault and the deposit, so the settlement
    // routines can check the asset, mint and vault they act on.
    {
        let mut data = bounty_account.try_borrow_mut()?;
        Bounty::from_bytes_mut(&mut data)?.initialize(&NewBounty {
            bump,
            asset: token.asset(),
            box_side: args.box_side,
            max_winners: args.max_winners,
            mode: mode as u8,
            schemes: args.schemes,
            creator: creator_address,
            mint: *mint.address(),
            vault: *vault.address(),
            id: args.id,
            prize_per_winner: args.prize_per_winner,
            created_slot: clock.slot,
            commit_deadline: args.commit_deadline,
            reveal_deadline: args.reveal_deadline,
            cells: args.cells,
        })?;
    }
    settlement::create_vault(creator, vault, bounty_account, &token, system_program)?;
    // The vault may have been at its address already, created for an earlier
    // mint at the same address (spec 5.6).
    token.check_fresh_vault(vault)?;
    settlement::deposit_token(bounty_account, &token, source, vault, creator, total)
}
