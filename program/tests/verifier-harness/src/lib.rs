//! A program made only for tests of the Groth16 verifier (spec 15.13,
//! "Verifier"). It compiles the very source file of the program's verifier,
//! `program/src/admission/proof/groth16.rs`, and error codes, `program/src/error.rs`,
//! and runs it through the real BLS12-381 syscalls with a key that the test
//! chooses. Keys do not fit in a transaction, so the key is read from an account.
//!
//! Accounts: the key (read only): the bytes of a verifying key without the
//! marker, in the layout of spec 15.11 (Groth16) or 15.16 (PLONK). With a second
//! account, the verifier is the PLONK one of spec 15.16, and that account's
//! data are the key's `log_size` and the number of public inputs the key is for,
//! each a `u32`, little-endian.
//!
//! Instruction data: the number of public inputs as a `u16`, that many
//! big-endian scalars of 32 bytes, then the proof, all the bytes that remain.
//!
//! The result is the verifier's own: success, or the custom error of the step
//! that refused (spec 15.11).

use pinocchio::{entrypoint, error::ProgramError, AccountView, Address, ProgramResult};

// The program's own error codes, from the same file.
#[path = "../../../src/error.rs"]
pub mod error;

// The module the verifier's source expects to sit in: `super::SCALAR_LEN` and
// `crate::admission::proof::SCALAR_LEN`.
pub mod admission;

entrypoint!(process_instruction);

pub fn process_instruction(
    _program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    use admission::proof::{groth16, plonk, SCALAR_LEN};

    let [key_account, extra @ ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let (count, rest) = data
        .split_first_chunk::<2>()
        .ok_or(ProgramError::InvalidInstructionData)?;
    let count = usize::from(u16::from_le_bytes(*count));
    let split = count
        .checked_mul(SCALAR_LEN)
        .ok_or(ProgramError::InvalidInstructionData)?;
    let (scalars, proof) = rest
        .split_at_checked(split)
        .ok_or(ProgramError::InvalidInstructionData)?;
    let (scalars, _) = scalars.as_chunks::<SCALAR_LEN>();

    // The harness is test code with no checked handle: the key is the first
    // account's data, read once, with no owner to check.
    #[allow(clippy::disallowed_methods)]
    let key_data = key_account.try_borrow()?;
    if let [size_account, ..] = extra {
        #[allow(clippy::disallowed_methods)]
        let size_data = size_account.try_borrow()?;
        let ([log_size, inputs], []) = size_data.as_chunks::<4>() else {
            return Err(ProgramError::InvalidAccountData);
        };
        let (log_size, inputs) = (u32::from_le_bytes(*log_size), u32::from_le_bytes(*inputs));
        let key = plonk::VerifyingKey::parse(&key_data, log_size, inputs as usize)?;
        return plonk::verify(&key, scalars, proof);
    }
    let key = groth16::VerifyingKey::parse(&key_data)?;
    groth16::verify(&key, scalars, proof)
}
