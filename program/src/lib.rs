//! Toolchain stub: this entrypoint only proves that the program builds with
//! the pinned toolchain. It is replaced in milestone M2.

pub mod admission;
pub mod settlement;

use pinocchio::{entrypoint, error::ProgramError, AccountView, Address, ProgramResult};

entrypoint!(process_instruction);

pub fn process_instruction(
    _program_id: &Address,
    _accounts: &mut [AccountView],
    _instruction_data: &[u8],
) -> ProgramResult {
    Err(ProgramError::InvalidInstructionData)
}
