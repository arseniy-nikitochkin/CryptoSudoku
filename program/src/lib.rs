//! Sudoku Bounty: a creator posts a sudoku with a prize pool, and the first N
//! verified solvers share it (`docs/spec.md`).
//!
//! The code is split as spec 4 describes. `settlement` holds and pays the pool
//! and is the only code that moves lamports or tokens. `admission` decides
//! which solvers win, by commit-reveal or by zero-knowledge proof. `token` reads mints and
//! token accounts and applies the mint rules.

#![deny(
    clippy::arithmetic_side_effects,
    clippy::expect_used,
    clippy::indexing_slicing,
    clippy::panic,
    clippy::undocumented_unsafe_blocks,
    clippy::unwrap_used
)]

pub mod accounts;
pub mod admission;
pub mod constants;
pub mod error;
#[cfg(feature = "idl")]
mod idl;
pub mod instruction;
pub mod settlement;
pub mod state;
pub mod token;

use pinocchio::{entrypoint, error::ProgramError, AccountView, Address, ProgramResult};

use crate::{
    admission::{
        commit_reveal::{claim, close_submission, commit, reveal},
        proof::{close_winner_record, submit_proof, upload},
    },
    instruction::Instruction,
    settlement::{close_bounty, create_bounty},
};

// The program id: the address of the program keypair, which is kept outside the
// repository. The program reads its own address from the runtime, so only
// clients and the IDL use this constant.
pinocchio::address::declare_id!("Eby5azNebEU1Cpx5vuDmHf54T81soAH5yQL3MMRod18a");

entrypoint!(process_instruction);

/// Reads the discriminator byte (spec 5.3) and runs its handler.
pub fn process_instruction(
    program_id: &Address,
    accounts: &mut [AccountView],
    instruction_data: &[u8],
) -> ProgramResult {
    let (discriminator, data) = instruction_data
        .split_first()
        .ok_or(ProgramError::InvalidInstructionData)?;
    match Instruction::try_from(*discriminator)? {
        Instruction::CreateBountySol => {
            create_bounty::create_bounty_sol(program_id, accounts, data)
        }
        Instruction::CreateBountyToken => {
            create_bounty::create_bounty_token(program_id, accounts, data)
        }
        Instruction::Commit => commit::commit(program_id, accounts, data),
        Instruction::Reveal => reveal::reveal(program_id, accounts, data),
        Instruction::ClaimSol => claim::claim_sol(program_id, accounts, data),
        Instruction::ClaimToken => claim::claim_token(program_id, accounts, data),
        Instruction::CloseBountySol => close_bounty::close_bounty_sol(program_id, accounts, data),
        Instruction::CloseBountyToken => {
            close_bounty::close_bounty_token(program_id, accounts, data)
        }
        Instruction::CloseSubmission => {
            close_submission::close_submission(program_id, accounts, data)
        }
        Instruction::SubmitProofSol => submit_proof::submit_proof_sol(program_id, accounts, data),
        Instruction::SubmitProofToken => {
            submit_proof::submit_proof_token(program_id, accounts, data)
        }
        Instruction::CloseWinnerRecord => {
            close_winner_record::close_winner_record(program_id, accounts, data)
        }
        Instruction::ResizeProofUpload => upload::resize_proof_upload(program_id, accounts, data),
        Instruction::WriteProofUpload => upload::write_proof_upload(program_id, accounts, data),
        Instruction::CloseProofUpload => upload::close_proof_upload(program_id, accounts, data),
        Instruction::SubmitUploadedProofSol => {
            submit_proof::submit_uploaded_proof_sol(program_id, accounts, data)
        }
        Instruction::SubmitUploadedProofToken => {
            submit_proof::submit_uploaded_proof_token(program_id, accounts, data)
        }
    }
}
