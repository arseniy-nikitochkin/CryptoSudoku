//! The proof upload (spec 15.10): an account in which a solver collects a proof
//! that is too large for one transaction. These instructions read no Bounty and
//! put no meaning on the bytes. Only the wallet in the upload's address can write
//! or close it.

use pinocchio::{error::ProgramError, AccountView, Address, ProgramResult};

use crate::{
    accounts::{require_signer, require_system_program, require_writable},
    instruction::ArgReader,
    settlement,
    state::ProofUploadAccount,
};

/// Accounts: solver (signer, writable), bounty, upload (writable), System
/// Program. Argument: `length` (`u32`), of the proof.
///
/// The bounty is used for its address only and may be anything.
#[inline(never)]
pub fn resize_proof_upload(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let [solver, bounty, upload, system_program, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut reader = ArgReader::new(data);
    let length = to_usize(reader.u32()?)?;
    reader.finish()?;

    let signer = require_signer(solver)?;
    require_writable(solver)?;
    require_writable(upload)?;
    require_system_program(system_program)?;

    ProofUploadAccount::create_or_resize(&signer, upload, bounty.address(), length, program_id)?;
    Ok(())
}

/// Accounts: solver (signer), upload (writable). Arguments: `offset` (`u32`),
/// `chunk` (bytes).
#[inline(never)]
pub fn write_proof_upload(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let [solver, upload, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut reader = ArgReader::new(data);
    let offset = to_usize(reader.u32()?)?;
    let chunk = reader.bytes()?;
    reader.finish()?;

    let signer = require_signer(solver)?;
    require_writable(upload)?;

    ProofUploadAccount::load_with_stored_bounty(upload, signer.address(), program_id)?
        .write_chunk(offset, chunk)
}

/// Accounts: solver (signer, writable), upload (writable). Allowed at any time.
#[inline(never)]
pub fn close_proof_upload(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let [solver, upload, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    ArgReader::new(data).finish()?;

    let signer = require_signer(solver)?;
    require_writable(solver)?;
    require_writable(upload)?;

    let upload = ProofUploadAccount::load_with_stored_bounty(upload, signer.address(), program_id)?;
    settlement::close_proof_upload_account(upload, solver, program_id)
}

fn to_usize(value: u32) -> Result<usize, ProgramError> {
    usize::try_from(value).map_err(|_| ProgramError::InvalidInstructionData)
}
