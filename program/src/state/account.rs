//! Handles to a Bounty, a Submission, a WinnerRecord or a ProofUpload account whose checks have
//! run (spec 5.3,
//! "Rules for every instruction"): owner, type, version, size and address.
//!
//! A handle can only be made by its constructors, so code that holds one holds
//! a checked account. A handle stores the account, not a borrow of its data:
//! `read` and `write` borrow the data for as long as the caller keeps the guard,
//! so no borrow has to be held across a call to another program. What this
//! does and does not enforce is listed in the `state` module.

// The handles are where the data of the program's accounts is borrowed, and
// where their lamports are set and they are resized and closed; the rest of the program
// goes through them (`program/clippy.toml`).
#![allow(
    clippy::disallowed_methods,
    reason = "the handles are the one place that borrows the data of the program's accounts, sets their lamports, resizes and closes them"
)]

use pinocchio::{
    account::{Ref, RefMut, MAX_PERMITTED_DATA_INCREASE},
    cpi::{Seed, Signer},
    error::ProgramError,
    AccountView, Address, ProgramResult, Resize,
};

use super::{
    cast, cast_mut, Bounty, NewBounty, ProofUpload, Submission, WinnerRecord, BOUNTY_DISCRIMINATOR,
    BOUNTY_SEED, LAYOUT_VERSION, PROOF_UPLOAD_DISCRIMINATOR, PROOF_UPLOAD_SEED,
    SUBMISSION_DISCRIMINATOR, SUBMISSION_SEED, WINNER_RECORD_DISCRIMINATOR, WINNER_RECORD_SEED,
};
use crate::{
    accounts::{
        find_bounty_address, find_proof_upload_address, find_submission_address,
        find_winner_record_address, is_unused, SignerAccount,
    },
    error::SudokuBountyError,
    settlement,
};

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

/// Type, version and size of a Bounty owned by this program, then its address.
fn check_bounty(account: &AccountView, program_id: &Address) -> ProgramResult {
    let data = account.try_borrow()?;
    check_type(&data, BOUNTY_DISCRIMINATOR)?;
    let bounty = Ref::try_map(data, cast::<Bounty>).map_err(|(_, error)| error)?;
    check_bounty_address(account, &bounty, program_id)
}

/// A Bounty account whose owner, type, version, size and address have been
/// checked, or that this instruction has just created.
pub struct BountyAccount<'a> {
    account: &'a mut AccountView,
}

impl<'a> BountyAccount<'a> {
    /// Loads a Bounty that must exist: owner, type, version, size and address.
    pub fn load(account: &'a mut AccountView, program_id: &Address) -> Result<Self, ProgramError> {
        if !account.owned_by(program_id) {
            return Err(ProgramError::InvalidAccountOwner);
        }
        check_bounty(account, program_id)?;
        Ok(Self { account })
    }

    /// Loads a Bounty that may be absent. `None` if the account is not owned by
    /// this program or does not start with the Bounty discriminator. An
    /// existing Bounty gets the version, size and address checks of
    /// [`BountyAccount::load`].
    pub fn load_if_exists(
        account: &'a mut AccountView,
        program_id: &Address,
    ) -> Result<Option<Self>, ProgramError> {
        if !account.owned_by(program_id) {
            return Ok(None);
        }
        if account.try_borrow()?.first() != Some(&BOUNTY_DISCRIMINATOR) {
            return Ok(None);
        }
        check_bounty(account, program_id)?;
        Ok(Some(Self { account }))
    }

    /// Creates the Bounty account at a checked new address, funded by its
    /// creator, and writes its state with the creator, the id and the canonical
    /// bump of that address (spec 5.3 `create_bounty_*`).
    pub(crate) fn create(
        address: NewBountyAddress<'a>,
        new: &NewBounty<'_>,
        program_id: &Address,
    ) -> Result<Self, ProgramError> {
        let NewBountyAddress {
            account,
            creator,
            id,
            bump,
        } = address;
        let id_seed = id.to_le_bytes();
        let bump_seed = [bump];
        let seeds = [
            Seed::from(BOUNTY_SEED),
            Seed::from(creator.address().as_ref()),
            Seed::from(&id_seed),
            Seed::from(&bump_seed),
        ];
        settlement::create_program_account(
            &creator,
            account,
            Bounty::LEN,
            program_id,
            &Signer::from(&seeds),
        )?;
        let mut bounty = Self { account };
        bounty
            .write()?
            .initialize(bump, creator.address(), id, new)?;
        Ok(bounty)
    }

    /// Borrows the data as a Bounty until the guard is dropped.
    pub fn read(&self) -> Result<Ref<'_, Bounty>, ProgramError> {
        let data = self.account.try_borrow()?;
        Ref::try_map(data, cast::<Bounty>).map_err(|(_, error)| error)
    }

    /// Borrows the data as a mutable Bounty until the guard is dropped.
    pub fn write(&mut self) -> Result<RefMut<'_, Bounty>, ProgramError> {
        let data = self.account.try_borrow_mut()?;
        RefMut::try_map(data, cast_mut::<Bounty>).map_err(|(_, error)| error)
    }

    /// The account, for its address and lamports and for calls to other
    /// programs.
    pub fn view(&self) -> &AccountView {
        self.account
    }

    /// Sets the account's lamports, for the settlement routines that move them.
    pub(crate) fn set_lamports(&mut self, lamports: u64) {
        self.account.set_lamports(lamports);
    }

    /// Releases the account to the System Program with no data and consumes
    /// the handle. For `settlement::close_bounty_account`, which moves the
    /// lamports out first; a close that leaves lamports behind unbalances the
    /// instruction, which the runtime refuses.
    pub(crate) fn close(self) -> ProgramResult {
        self.account.close()
    }
}

/// Proof that an account is the Bounty PDA for `(creator, id)` and that nothing
/// has been created there yet (spec 5.3 `create_bounty_*`). Only
/// [`NewBountyAddress::check`] makes one, and [`BountyAccount::create`] needs
/// it, so a Bounty is created only at the canonical address of its id and of
/// the signer who pays for it.
pub(crate) struct NewBountyAddress<'a> {
    account: &'a mut AccountView,
    creator: SignerAccount<'a>,
    id: u64,
    bump: u8,
}

impl<'a> NewBountyAddress<'a> {
    /// The account is the PDA for `(creator, id)` (`InvalidSeeds`) and nothing
    /// has been created there (`AccountAlreadyInitialized`). Lamports at the
    /// address are tolerated. Keeps the canonical bump.
    pub(crate) fn check(
        creator: SignerAccount<'a>,
        id: u64,
        account: &'a mut AccountView,
        program_id: &Address,
    ) -> Result<Self, ProgramError> {
        let (expected, bump) = find_bounty_address(creator.address(), id, program_id)?;
        if account.address() != &expected {
            return Err(ProgramError::InvalidSeeds);
        }
        if !is_unused(account) {
            return Err(ProgramError::AccountAlreadyInitialized);
        }
        Ok(Self {
            account,
            creator,
            id,
            bump,
        })
    }

    /// The checked address.
    pub(crate) fn address(&self) -> &Address {
        self.account.address()
    }
}

/// Checks a Submission's address against `(bounty, solver)` and the bump stored
/// in it.
fn check_submission_address(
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

/// Owner, type, version and size of a Submission.
fn check_submission<'b>(
    account: &'b AccountView,
    program_id: &Address,
) -> Result<Ref<'b, Submission>, ProgramError> {
    if !account.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountOwner);
    }
    let data = account.try_borrow()?;
    check_type(&data, SUBMISSION_DISCRIMINATOR)?;
    Ref::try_map(data, cast::<Submission>).map_err(|(_, error)| error)
}

/// A Submission account whose owner, type, version and size have been checked
/// and whose address is the PDA for a bounty address and a solver address, the
/// solver always given by the caller, or that `commit` has just created or
/// overwritten.
pub struct SubmissionAccount<'a> {
    account: &'a mut AccountView,
}

impl<'a> SubmissionAccount<'a> {
    /// Loads a Submission that must exist: owner, type, version and size, then
    /// its address against `(bounty, solver)` and the bump stored in it. The
    /// solver is never taken from the account's own fields.
    pub fn load(
        account: &'a mut AccountView,
        bounty: &Address,
        solver: &Address,
        program_id: &Address,
    ) -> Result<Self, ProgramError> {
        {
            let submission = check_submission(account, program_id)?;
            check_submission_address(account, bounty, solver, submission.bump(), program_id)?;
        }
        Ok(Self { account })
    }

    /// As [`SubmissionAccount::load`], with the bounty address stored in the
    /// submission (spec 5.3 `close_submission`). The solver is still given by
    /// the caller.
    pub fn load_with_stored_bounty(
        account: &'a mut AccountView,
        solver: &Address,
        program_id: &Address,
    ) -> Result<Self, ProgramError> {
        {
            let submission = check_submission(account, program_id)?;
            check_submission_address(
                account,
                submission.bounty(),
                solver,
                submission.bump(),
                program_id,
            )?;
        }
        Ok(Self { account })
    }

    /// `commit`'s entry point (spec 5.3): the account must be the Submission
    /// PDA for `(bounty, payer)` (`InvalidSeeds`). If nothing has been created
    /// there, the account is created, funded by `payer`. If a Submission exists
    /// there, it gets the checks of [`SubmissionAccount::load`] other than the
    /// address. Anything else is an error: an account of this program that is
    /// not a Submission, or an address in use (`AccountAlreadyInitialized`).
    /// Then the commitment is written, replacing any earlier one.
    pub fn create_or_overwrite(
        payer: &SignerAccount<'_>,
        account: &'a mut AccountView,
        bounty: &Address,
        commitment: &[u8; 32],
        seq: u32,
        bounty_created_slot: u64,
        program_id: &Address,
    ) -> Result<Self, ProgramError> {
        let solver = payer.address();
        let (expected, bump) = find_submission_address(bounty, solver, program_id)?;
        if account.address() != &expected {
            return Err(ProgramError::InvalidSeeds);
        }

        if account.owned_by(program_id) {
            check_submission(account, program_id)?;
        } else if is_unused(account) {
            let bump_seed = [bump];
            let seeds = [
                Seed::from(SUBMISSION_SEED),
                Seed::from(bounty.as_ref()),
                Seed::from(solver.as_ref()),
                Seed::from(&bump_seed),
            ];
            settlement::create_program_account(
                payer,
                account,
                Submission::LEN,
                program_id,
                &Signer::from(&seeds),
            )?;
        } else {
            return Err(ProgramError::AccountAlreadyInitialized);
        }

        let mut submission = Self { account };
        submission.write()?.record_commit(
            bump,
            bounty,
            solver,
            commitment,
            seq,
            bounty_created_slot,
        );
        Ok(submission)
    }

    /// Borrows the data as a Submission until the guard is dropped.
    pub fn read(&self) -> Result<Ref<'_, Submission>, ProgramError> {
        let data = self.account.try_borrow()?;
        Ref::try_map(data, cast::<Submission>).map_err(|(_, error)| error)
    }

    /// Borrows the data as a mutable Submission until the guard is dropped.
    pub fn write(&mut self) -> Result<RefMut<'_, Submission>, ProgramError> {
        let data = self.account.try_borrow_mut()?;
        RefMut::try_map(data, cast_mut::<Submission>).map_err(|(_, error)| error)
    }

    /// The account, for its address and lamports.
    pub fn view(&self) -> &AccountView {
        self.account
    }

    /// Sets the account's lamports, for the settlement routine that closes it.
    pub(crate) fn set_lamports(&mut self, lamports: u64) {
        self.account.set_lamports(lamports);
    }

    /// Releases the account to the System Program with no data and consumes
    /// the handle, as [`BountyAccount::close`] does, for
    /// `settlement::close_submission_account`.
    pub(crate) fn close(self) -> ProgramResult {
        self.account.close()
    }
}

/// Owner, type, version and size of a WinnerRecord.
fn check_winner_record<'b>(
    account: &'b AccountView,
    program_id: &Address,
) -> Result<Ref<'b, WinnerRecord>, ProgramError> {
    if !account.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountOwner);
    }
    let data = account.try_borrow()?;
    check_type(&data, WINNER_RECORD_DISCRIMINATOR)?;
    Ref::try_map(data, cast::<WinnerRecord>).map_err(|(_, error)| error)
}

/// Proof that an account is the WinnerRecord PDA for a bounty and the signer,
/// and that the signer has not won this instance of the bounty (spec 15.10
/// `submit_proof_*`). Only [`NewWinnerRecord::check`] makes one, and
/// [`WinnerRecordAccount::create_or_overwrite`] needs it, so a record is written
/// only for a wallet that signed and has no win yet.
pub(crate) struct NewWinnerRecord<'a> {
    account: &'a mut AccountView,
    solver: SignerAccount<'a>,
    bounty_created_slot: u64,
    bump: u8,
    exists: bool,
}

impl<'a> NewWinnerRecord<'a> {
    /// The account is the PDA for `(bounty, solver)` (`InvalidSeeds`). Nothing
    /// has been created there, or it holds a WinnerRecord of an earlier bounty
    /// at the same address; one of this instance is `AlreadyWon`. Anything else
    /// there is an error: an account of this program that is not a WinnerRecord,
    /// or an address in use (`AccountAlreadyInitialized`).
    pub(crate) fn check(
        solver: SignerAccount<'a>,
        bounty: &Address,
        bounty_created_slot: u64,
        account: &'a mut AccountView,
        program_id: &Address,
    ) -> Result<Self, ProgramError> {
        let (expected, bump) = find_winner_record_address(bounty, solver.address(), program_id)?;
        if account.address() != &expected {
            return Err(ProgramError::InvalidSeeds);
        }
        let exists = account.owned_by(program_id);
        if exists {
            let record = check_winner_record(account, program_id)?;
            if record.bounty_created_slot() == bounty_created_slot {
                return Err(SudokuBountyError::AlreadyWon.into());
            }
        } else if !is_unused(account) {
            return Err(ProgramError::AccountAlreadyInitialized);
        }
        Ok(Self {
            account,
            solver,
            bounty_created_slot,
            bump,
            exists,
        })
    }

    /// The signer who submits the proof.
    pub(crate) fn solver(&self) -> &SignerAccount<'a> {
        &self.solver
    }
}

/// A WinnerRecord account whose owner, type, version and size have been checked
/// and whose address is the PDA for a bounty address and a solver address, the
/// solver always given by the caller, or that `submit_proof_*` has just written.
pub struct WinnerRecordAccount<'a> {
    account: &'a mut AccountView,
}

impl<'a> WinnerRecordAccount<'a> {
    /// Loads a WinnerRecord that must exist: owner, type, version and size, then
    /// its address against the bounty address stored in it, the solver given by
    /// the caller and the bump stored in it.
    pub fn load_with_stored_bounty(
        account: &'a mut AccountView,
        solver: &Address,
        program_id: &Address,
    ) -> Result<Self, ProgramError> {
        {
            let record = check_winner_record(account, program_id)?;
            let expected = Address::derive_address(
                &[
                    WINNER_RECORD_SEED,
                    record.bounty().as_ref(),
                    solver.as_ref(),
                ],
                Some(record.bump()),
                program_id,
            );
            if account.address() != &expected {
                return Err(ProgramError::InvalidSeeds);
            }
        }
        Ok(Self { account })
    }

    /// Writes the record of a win of `bounty`, the address `new` was checked
    /// against. Creates the account, funded by the solver, unless a record of an
    /// earlier instance is there to overwrite.
    pub(crate) fn create_or_overwrite(
        new: NewWinnerRecord<'a>,
        bounty: &Address,
        program_id: &Address,
    ) -> Result<Self, ProgramError> {
        let NewWinnerRecord {
            account,
            solver,
            bounty_created_slot,
            bump,
            exists,
        } = new;
        if !exists {
            let bump_seed = [bump];
            let seeds = [
                Seed::from(WINNER_RECORD_SEED),
                Seed::from(bounty.as_ref()),
                Seed::from(solver.address().as_ref()),
                Seed::from(&bump_seed),
            ];
            settlement::create_program_account(
                &solver,
                account,
                WinnerRecord::LEN,
                program_id,
                &Signer::from(&seeds),
            )?;
        }
        let mut record = Self { account };
        record
            .write()?
            .initialize(bump, bounty, solver.address(), bounty_created_slot);
        Ok(record)
    }

    /// Borrows the data as a WinnerRecord until the guard is dropped.
    pub fn read(&self) -> Result<Ref<'_, WinnerRecord>, ProgramError> {
        let data = self.account.try_borrow()?;
        Ref::try_map(data, cast::<WinnerRecord>).map_err(|(_, error)| error)
    }

    /// Borrows the data as a mutable WinnerRecord until the guard is dropped.
    fn write(&mut self) -> Result<RefMut<'_, WinnerRecord>, ProgramError> {
        let data = self.account.try_borrow_mut()?;
        RefMut::try_map(data, cast_mut::<WinnerRecord>).map_err(|(_, error)| error)
    }

    /// The account, for its address and lamports.
    pub fn view(&self) -> &AccountView {
        self.account
    }

    /// Sets the account's lamports, for the settlement routine that closes it.
    pub(crate) fn set_lamports(&mut self, lamports: u64) {
        self.account.set_lamports(lamports);
    }

    /// Releases the account to the System Program with no data and consumes
    /// the handle, as [`BountyAccount::close`] does, for
    /// `settlement::close_winner_record_account`.
    pub(crate) fn close(self) -> ProgramResult {
        self.account.close()
    }
}

/// The header of data that is at least as long (`InvalidAccountSize`).
fn upload_header(data: &[u8]) -> Result<&ProofUpload, ProgramError> {
    let header = data
        .get(..ProofUpload::LEN)
        .ok_or(SudokuBountyError::InvalidAccountSize)?;
    cast(header)
}

/// Owner, type, version and least size of a ProofUpload.
fn check_proof_upload<'b>(
    account: &'b AccountView,
    program_id: &Address,
) -> Result<Ref<'b, ProofUpload>, ProgramError> {
    if !account.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountOwner);
    }
    let data = account.try_borrow()?;
    check_type(&data, PROOF_UPLOAD_DISCRIMINATOR)?;
    Ref::try_map(data, upload_header).map_err(|(_, error)| error)
}

/// A ProofUpload account whose owner, type, version and least size have been
/// checked and whose address is the PDA for a bounty address and a solver
/// address, the solver always given by the caller, or that `resize_proof_upload`
/// has just created.
pub struct ProofUploadAccount<'a> {
    account: &'a mut AccountView,
}

impl<'a> ProofUploadAccount<'a> {
    /// Loads a ProofUpload that must exist: owner, type, version and size, then
    /// its address against the bounty address given by the caller or, without
    /// one, the address stored in it, the solver given by the caller and the
    /// bump stored in it.
    fn load_for(
        account: &'a mut AccountView,
        bounty: Option<&Address>,
        solver: &Address,
        program_id: &Address,
    ) -> Result<Self, ProgramError> {
        {
            let upload = check_proof_upload(account, program_id)?;
            let bounty = bounty.unwrap_or(upload.bounty());
            let expected = Address::derive_address(
                &[PROOF_UPLOAD_SEED, bounty.as_ref(), solver.as_ref()],
                Some(upload.bump()),
                program_id,
            );
            if account.address() != &expected {
                return Err(ProgramError::InvalidSeeds);
            }
        }
        Ok(Self { account })
    }

    /// Loads the upload of `(bounty, solver)` (spec 15.10
    /// `submit_uploaded_proof_*`).
    pub fn load(
        account: &'a mut AccountView,
        bounty: &Address,
        solver: &Address,
        program_id: &Address,
    ) -> Result<Self, ProgramError> {
        Self::load_for(account, Some(bounty), solver, program_id)
    }

    /// As [`ProofUploadAccount::load`], with the bounty address stored in the
    /// upload (spec 15.10 `write_proof_upload`, `close_proof_upload`).
    pub fn load_with_stored_bounty(
        account: &'a mut AccountView,
        solver: &Address,
        program_id: &Address,
    ) -> Result<Self, ProgramError> {
        Self::load_for(account, None, solver, program_id)
    }

    /// `resize_proof_upload` (spec 15.10): the account must be the ProofUpload
    /// PDA for `(bounty, payer)` (`InvalidSeeds`). If nothing has been created
    /// there, it is created with the header, zeros after it, and as much of
    /// `proof_len` as the runtime lets one instruction add. If an upload exists,
    /// it is cut to that length, or grown towards it by at most as much. Anything
    /// else there is an error: an account of this program that is not a
    /// ProofUpload, or an address in use (`AccountAlreadyInitialized`).
    pub(crate) fn create_or_resize(
        payer: &SignerAccount<'_>,
        account: &'a mut AccountView,
        bounty: &Address,
        proof_len: usize,
        program_id: &Address,
    ) -> Result<Self, ProgramError> {
        let solver = payer.address();
        let (expected, bump) = find_proof_upload_address(bounty, solver, program_id)?;
        if account.address() != &expected {
            return Err(ProgramError::InvalidSeeds);
        }
        let wanted = ProofUpload::LEN
            .checked_add(proof_len)
            .ok_or(ProgramError::ArithmeticOverflow)?;

        if account.owned_by(program_id) {
            check_proof_upload(account, program_id)?;
            let space = account.data_len();
            let most = space
                .checked_add(MAX_PERMITTED_DATA_INCREASE)
                .ok_or(ProgramError::ArithmeticOverflow)?;
            let new_space = wanted.min(most);
            if new_space > space {
                settlement::top_up_rent(payer, account, new_space)?;
            }
            account.resize(new_space)?;
            return Ok(Self { account });
        }

        if !is_unused(account) {
            return Err(ProgramError::AccountAlreadyInitialized);
        }
        let bump_seed = [bump];
        let seeds = [
            Seed::from(PROOF_UPLOAD_SEED),
            Seed::from(bounty.as_ref()),
            Seed::from(solver.as_ref()),
            Seed::from(&bump_seed),
        ];
        settlement::create_program_account(
            payer,
            account,
            wanted.min(MAX_PERMITTED_DATA_INCREASE),
            program_id,
            &Signer::from(&seeds),
        )?;
        {
            let mut data = account.try_borrow_mut()?;
            let header = data
                .get_mut(..ProofUpload::LEN)
                .ok_or(SudokuBountyError::InvalidAccountSize)?;
            cast_mut::<ProofUpload>(header)?.initialize(bump, bounty, solver);
        }
        Ok(Self { account })
    }

    /// Copies `chunk` into the proof at `offset`. Fails with
    /// `UploadOutOfBounds` unless all of it fits.
    pub(crate) fn write_chunk(&mut self, offset: usize, chunk: &[u8]) -> ProgramResult {
        let mut data = self.account.try_borrow_mut()?;
        data.get_mut(ProofUpload::LEN..)
            .and_then(|proof| proof.get_mut(offset..offset.checked_add(chunk.len())?))
            .ok_or(SudokuBountyError::UploadOutOfBounds)?
            .copy_from_slice(chunk);
        Ok(())
    }

    /// Borrows the proof, every byte after the header, until the guard is
    /// dropped.
    pub fn proof(&self) -> Result<Ref<'_, [u8]>, ProgramError> {
        let data = self.account.try_borrow()?;
        Ref::try_map(data, |data| {
            data.get(ProofUpload::LEN..)
                .ok_or(SudokuBountyError::InvalidAccountSize.into())
        })
        .map_err(|(_, error)| error)
    }

    /// The account, for its address and lamports.
    pub fn view(&self) -> &AccountView {
        self.account
    }

    /// Sets the account's lamports, for the settlement routine that closes it.
    pub(crate) fn set_lamports(&mut self, lamports: u64) {
        self.account.set_lamports(lamports);
    }

    /// Releases the account to the System Program with no data and consumes
    /// the handle, as [`BountyAccount::close`] does, for
    /// `settlement::close_proof_upload_account`.
    pub(crate) fn close(self) -> ProgramResult {
        self.account.close()
    }
}
