//! Account checks shared by the instructions (spec 5.3, "Rules for every
//! instruction").
//!
//! A Bounty or Submission exists when its account is owned by this program and
//! starts with the expected discriminator. An existing account whose `version`
//! is not 1 is an error, never treated as absent. Errors:
//!
//! - signer missing: `MissingRequiredSignature`;
//! - writable flag missing: `AccountNotWritable`;
//! - wrong System Program id: `IncorrectProgramId`;
//! - account that must exist is not owned by this program: `InvalidAccountOwner`;
//! - wrong discriminator: `InvalidAccountData`;
//! - wrong version: `UnsupportedVersion`;
//! - wrong data length: `InvalidAccountSize`;
//! - address is not the expected PDA: `InvalidSeeds`.

use pinocchio::{account::Ref, error::ProgramError, AccountView, Address, ProgramResult};

use crate::{
    error::SudokuBountyError,
    state::{
        Bounty, Submission, BOUNTY_DISCRIMINATOR, BOUNTY_SEED, LAYOUT_VERSION,
        SUBMISSION_DISCRIMINATOR, SUBMISSION_SEED,
    },
};

pub fn require_signer(account: &AccountView) -> ProgramResult {
    if account.is_signer() {
        Ok(())
    } else {
        Err(ProgramError::MissingRequiredSignature)
    }
}

pub fn require_writable(account: &AccountView) -> ProgramResult {
    if account.is_writable() {
        Ok(())
    } else {
        Err(SudokuBountyError::AccountNotWritable.into())
    }
}

/// The account must be the System Program, checked before any call to it.
pub fn require_system_program(account: &AccountView) -> ProgramResult {
    if account.address() == &pinocchio_system::ID {
        Ok(())
    } else {
        Err(ProgramError::IncorrectProgramId)
    }
}

/// Whether nothing has been created at this address: owned by the System
/// Program with no data. It may hold lamports.
pub fn is_unused(account: &AccountView) -> bool {
    account.owned_by(&pinocchio_system::ID) && account.is_data_empty()
}

/// Checks the discriminator, then the version, of data owned by this program.
fn check_type(data: &[u8], discriminator: u8) -> ProgramResult {
    if data.first() != Some(&discriminator) {
        return Err(ProgramError::InvalidAccountData);
    }
    if data.get(1) != Some(&LAYOUT_VERSION) {
        return Err(SudokuBountyError::UnsupportedVersion.into());
    }
    Ok(())
}

/// The Bounty address for `(creator, id)` and its canonical bump.
pub fn find_bounty_address(
    creator: &Address,
    id: u64,
    program_id: &Address,
) -> Result<(Address, u8), ProgramError> {
    let id = id.to_le_bytes();
    Address::derive_program_address(&[BOUNTY_SEED, creator.as_ref(), &id], program_id)
        .ok_or(ProgramError::InvalidSeeds)
}

/// The Submission address for `(bounty, solver)` and its canonical bump.
pub fn find_submission_address(
    bounty: &Address,
    solver: &Address,
    program_id: &Address,
) -> Result<(Address, u8), ProgramError> {
    Address::derive_program_address(
        &[SUBMISSION_SEED, bounty.as_ref(), solver.as_ref()],
        program_id,
    )
    .ok_or(ProgramError::InvalidSeeds)
}

/// Checks a Bounty's address against its own `(creator, id)` and stored bump.
fn check_bounty_address(
    account: &AccountView,
    bounty: &Bounty,
    program_id: &Address,
) -> ProgramResult {
    let id = bounty.id().to_le_bytes();
    let expected = Address::derive_address(
        &[BOUNTY_SEED, bounty.creator().as_ref(), &id],
        Some(bounty.bump()),
        program_id,
    );
    if account.address() == &expected {
        Ok(())
    } else {
        Err(ProgramError::InvalidSeeds)
    }
}

/// Checks a Submission's address against `(bounty, solver)` and the bump stored
/// in it. The caller supplies `bounty` and `solver`; the solver is never taken
/// from the account's own fields.
pub fn check_submission_address(
    account: &AccountView,
    bounty: &Address,
    solver: &Address,
    bump: u8,
    program_id: &Address,
) -> ProgramResult {
    let expected = Address::derive_address(
        &[SUBMISSION_SEED, bounty.as_ref(), solver.as_ref()],
        Some(bump),
        program_id,
    );
    if account.address() == &expected {
        Ok(())
    } else {
        Err(ProgramError::InvalidSeeds)
    }
}

/// Type, version and size of a Bounty owned by this program, then its address.
fn read_bounty<'a>(
    account: &'a AccountView,
    program_id: &Address,
) -> Result<Ref<'a, Bounty>, ProgramError> {
    let data = account.try_borrow()?;
    check_type(&data, BOUNTY_DISCRIMINATOR)?;
    let bounty = Ref::try_map(data, Bounty::from_bytes).map_err(|(_, error)| error)?;
    check_bounty_address(account, &bounty, program_id)?;
    Ok(bounty)
}

/// Loads a Bounty that must exist: owner, type, version, size and address.
pub fn load_bounty<'a>(
    account: &'a AccountView,
    program_id: &Address,
) -> Result<Ref<'a, Bounty>, ProgramError> {
    if !account.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountOwner);
    }
    read_bounty(account, program_id)
}

/// Loads a Bounty that may be absent. `None` if the account is not owned by
/// this program or does not start with the Bounty discriminator. An existing
/// Bounty gets the version, size and address checks of [`load_bounty`].
pub fn load_bounty_if_exists<'a>(
    account: &'a AccountView,
    program_id: &Address,
) -> Result<Option<Ref<'a, Bounty>>, ProgramError> {
    if !account.owned_by(program_id) {
        return Ok(None);
    }
    if account.try_borrow()?.first() != Some(&BOUNTY_DISCRIMINATOR) {
        return Ok(None);
    }
    read_bounty(account, program_id).map(Some)
}

/// Loads a Submission that must exist: owner, type, version and size. The
/// caller checks its address, because the seeds depend on the instruction.
pub fn load_submission<'a>(
    account: &'a AccountView,
    program_id: &Address,
) -> Result<Ref<'a, Submission>, ProgramError> {
    if !account.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountOwner);
    }
    let data = account.try_borrow()?;
    check_type(&data, SUBMISSION_DISCRIMINATOR)?;
    Ref::try_map(data, Submission::from_bytes).map_err(|(_, error)| error)
}

/// For an address that may hold a Submission (spec 5.3 `commit`): `true` if a
/// valid Submission exists there, `false` if nothing has been created there.
/// Anything else is an error: an account of this program that is not a
/// Submission, a Submission of another version or size, or an address in use.
pub fn submission_exists(
    account: &AccountView,
    program_id: &Address,
) -> Result<bool, ProgramError> {
    if account.owned_by(program_id) {
        load_submission(account, program_id)?;
        return Ok(true);
    }
    if is_unused(account) {
        Ok(false)
    } else {
        Err(ProgramError::AccountAlreadyInitialized)
    }
}
