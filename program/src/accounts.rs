//! Account checks shared by the instructions (spec 5.3, "Rules for every
//! instruction").
//!
//! A Bounty, Submission, WinnerRecord or ProofUpload exists when its account is owned by this program and
//! starts with the expected discriminator. An existing account whose `version`
//! is not 1 is an error, never treated as absent. The checks of these
//! accounts run in the constructors of [`BountyAccount`],
//! [`SubmissionAccount`], [`WinnerRecordAccount`] and [`ProofUploadAccount`]; the `state` module says what the compiler and clippy
//! enforce about access to their data, and what is left to review. Errors:
//!
//! - signer missing: `MissingRequiredSignature`;
//! - writable flag missing: `AccountNotWritable`;
//! - wrong System Program id: `IncorrectProgramId`;
//! - account that must exist is not owned by this program: `InvalidAccountOwner`;
//! - wrong discriminator: `InvalidAccountData`;
//! - wrong version: `UnsupportedVersion`;
//! - wrong data length: `InvalidAccountSize`;
//! - address is not the expected PDA: `InvalidSeeds`.
//!
//! [`BountyAccount`]: crate::state::BountyAccount
//! [`SubmissionAccount`]: crate::state::SubmissionAccount
//! [`WinnerRecordAccount`]: crate::state::WinnerRecordAccount
//! [`ProofUploadAccount`]: crate::state::ProofUploadAccount

use pinocchio::{error::ProgramError, AccountView, Address, ProgramResult};

use crate::{
    error::SudokuBountyError,
    state::{BOUNTY_SEED, PROOF_UPLOAD_SEED, SUBMISSION_SEED, WINNER_RECORD_SEED},
};

/// An account that signed the transaction. Only [`require_signer`] makes one,
/// so a function that takes it gets a checked signer.
#[derive(Clone, Copy)]
pub struct SignerAccount<'a> {
    account: &'a AccountView,
}

impl<'a> SignerAccount<'a> {
    /// The account, for its address, its flags and calls to other programs.
    pub fn view(&self) -> &'a AccountView {
        self.account
    }

    pub fn address(&self) -> &'a Address {
        self.account.address()
    }
}

pub fn require_signer(account: &AccountView) -> Result<SignerAccount<'_>, ProgramError> {
    if account.is_signer() {
        Ok(SignerAccount { account })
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

/// The WinnerRecord address for `(bounty, solver)` and its canonical bump.
pub fn find_winner_record_address(
    bounty: &Address,
    solver: &Address,
    program_id: &Address,
) -> Result<(Address, u8), ProgramError> {
    Address::derive_program_address(
        &[WINNER_RECORD_SEED, bounty.as_ref(), solver.as_ref()],
        program_id,
    )
    .ok_or(ProgramError::InvalidSeeds)
}

/// The ProofUpload address for `(bounty, solver)` and its canonical bump.
pub fn find_proof_upload_address(
    bounty: &Address,
    solver: &Address,
    program_id: &Address,
) -> Result<(Address, u8), ProgramError> {
    Address::derive_program_address(
        &[PROOF_UPLOAD_SEED, bounty.as_ref(), solver.as_ref()],
        program_id,
    )
    .ok_or(ProgramError::InvalidSeeds)
}
