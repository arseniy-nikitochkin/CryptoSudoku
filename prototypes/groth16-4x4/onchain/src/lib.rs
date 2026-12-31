//! Prototype of the program's Groth16 verifier over the BLS12-381 syscalls
//! (SIMD-0388). Not the program: the givens come in as instruction data and the
//! verifying key as an unchecked account, so that one binary serves every test.
//!
//! Instruction data: the proof (192 bytes: A, B, C compressed), the givens (16).
//! Accounts: the wallet the proof was made for, which signs; an account whose
//! data is the verifying key (`groth16_4x4::groth16::verifying_key_bytes`).

use pinocchio::{entrypoint, error::ProgramError, AccountView, Address, ProgramResult};

pub mod verifier;

entrypoint!(process_instruction);

/// The proof's points are not three points of the right groups.
pub const INVALID_POINT: u32 = 1;
/// The pairing check failed.
pub const INVALID_PROOF: u32 = 2;
/// The key does not fit the number of public inputs.
pub const INVALID_KEY: u32 = 3;

const GIVENS: usize = 16;

pub fn process_instruction(
    _program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let [wallet, key, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !wallet.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let (proof, rest) = data
        .split_first_chunk::<{ verifier::PROOF_LEN }>()
        .ok_or(ProgramError::InvalidInstructionData)?;
    let givens: &[u8; GIVENS] = rest
        .try_into()
        .map_err(|_| ProgramError::InvalidInstructionData)?;
    let inputs = verifier::public_inputs(wallet.address().as_array(), givens);
    verifier::verify(&key.try_borrow()?, &inputs, proof)
}
