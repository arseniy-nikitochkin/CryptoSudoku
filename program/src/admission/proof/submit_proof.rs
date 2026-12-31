//! `submit_proof_sol` and `submit_proof_token` (spec 15.10). The checks that do
//! not depend on the asset are shared. The proof is verified last, because it
//! costs far more than everything else.

use pinocchio::{
    error::ProgramError,
    sysvars::{clock::Clock, Sysvar},
    AccountView, Address, ProgramResult,
};

use super::{schemes::Verifier, PublicInputs};
use crate::{
    accounts::{require_signer, require_system_program, require_writable, SignerAccount},
    admission::{require_mode, Mode},
    error::SudokuBountyError,
    instruction::ArgReader,
    settlement,
    state::{Asset, BountyAccount, NewWinnerRecord, WinnerRecordAccount},
    token::{TokenMint, TokenProgram},
};

/// A submission that passed every check but the proof's.
struct CheckedSubmit<'b, 'r> {
    bounty: BountyAccount<'b>,
    record: NewWinnerRecord<'r>,
    verifier: Verifier,
    inputs: PublicInputs,
}

impl<'b, 'r> CheckedSubmit<'b, 'r> {
    /// The checks of spec 15.10 for both variants, in the spec's order. The
    /// public inputs come from the signer and the Bounty (spec 15.3).
    fn check(
        program_id: &Address,
        solver: SignerAccount<'r>,
        bounty_account: &'b mut AccountView,
        record_account: &'r mut AccountView,
        asset: Asset,
        now: i64,
    ) -> Result<Self, ProgramError> {
        let bounty_account = BountyAccount::load(bounty_account, program_id)?;
        let bounty = bounty_account.read()?;
        if bounty.asset() != asset as u8 {
            return Err(SudokuBountyError::WrongAsset.into());
        }
        require_mode(&bounty, Mode::Proof)?;
        // A refunded bounty cannot pay a new winner. The refund runs only from
        // the expiry, so this matters only if the clock went back.
        if now >= bounty.reveal_deadline() || bounty.refunded() {
            return Err(SudokuBountyError::BountyExpired.into());
        }
        if bounty.winners_len() >= bounty.max_winners() {
            return Err(SudokuBountyError::BountyFull.into());
        }
        let verifier = Verifier::find(bounty.scheme(), bounty.box_side())?;
        let record = NewWinnerRecord::check(
            solver,
            bounty_account.view().address(),
            bounty.created_slot(),
            record_account,
            program_id,
        )?;
        let givens = bounty.givens().ok_or(SudokuBountyError::InvalidBoard)?;
        let inputs = PublicInputs::new(solver.address(), givens)?;
        // The guard borrows the handle, which is returned.
        drop(bounty);
        Ok(Self {
            bounty: bounty_account,
            record,
            verifier,
            inputs,
        })
    }

    /// Verifies the proof, then writes the winner record and takes the next
    /// winner slot. Returns the Bounty, which now owes the solver one prize.
    fn admit(self, proof: &[u8], program_id: &Address) -> Result<BountyAccount<'b>, ProgramError> {
        let Self {
            mut bounty,
            record,
            verifier,
            inputs,
        } = self;
        verifier.verify(&inputs, proof)?;
        WinnerRecordAccount::create_or_overwrite(record, bounty.view().address(), program_id)?;
        {
            let mut bounty = bounty.write()?;
            let winners_len = bounty
                .winners_len()
                .checked_add(1)
                .ok_or(ProgramError::ArithmeticOverflow)?;
            bounty.set_winners_len(winners_len);
        }
        Ok(bounty)
    }
}

/// Accounts: solver (signer, writable), bounty (writable), winner record
/// (writable), System Program. Argument: `proof`.
#[inline(never)]
pub fn submit_proof_sol(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let [solver, bounty_account, record_account, system_program, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut reader = ArgReader::new(data);
    let proof = reader.bytes()?;
    reader.finish()?;

    let signer = require_signer(solver)?;
    require_writable(solver)?;
    require_writable(bounty_account)?;
    require_writable(record_account)?;
    require_system_program(system_program)?;

    let now = Clock::get()?.unix_timestamp;
    let mut bounty = CheckedSubmit::check(
        program_id,
        signer,
        bounty_account,
        record_account,
        Asset::Sol,
        now,
    )?
    .admit(proof, program_id)?;
    settlement::pay_one_prize_sol(&mut bounty, solver)
}

/// Accounts: solver (signer, writable), bounty (writable), winner record
/// (writable), mint, vault (writable), solver token account (writable), token
/// program, System Program. Argument: `proof`.
///
/// Checks as `submit_proof_sol`, with the token program matching the bounty's
/// asset, then the mint, the vault and the destination, whose authority must be
/// the solver. The solver signs, so the destination need not be their
/// associated token account.
#[inline(never)]
pub fn submit_proof_token(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let [solver, bounty_account, record_account, mint, vault, destination, token_program, system_program, ..] =
        accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut reader = ArgReader::new(data);
    let proof = reader.bytes()?;
    reader.finish()?;

    let signer = require_signer(solver)?;
    require_writable(solver)?;
    require_writable(bounty_account)?;
    require_writable(record_account)?;
    require_writable(vault)?;
    require_writable(destination)?;
    require_system_program(system_program)?;
    let token_program = TokenProgram::check(token_program)?;
    let asset = token_program.asset();

    let now = Clock::get()?.unix_timestamp;
    let submit = CheckedSubmit::check(
        program_id,
        signer,
        bounty_account,
        record_account,
        asset,
        now,
    )?;
    let token = TokenMint::for_bounty(token_program, mint, vault, &*submit.bounty.read()?)?;
    token.check_destination(destination, vault, solver.address())?;

    let mut bounty = submit.admit(proof, program_id)?;
    settlement::pay_one_prize_token(&mut bounty, &token, vault, destination)
}
