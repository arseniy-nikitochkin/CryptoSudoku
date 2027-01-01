//! Account layouts (spec 5.1, 15.10).
//!
//! The layouts are `#[repr(C)]` structs whose fields are bytes, byte arrays and
//! addresses, so they have alignment 1, no padding, and every byte pattern is a
//! valid value. Multi-byte integers are stored little-endian as byte arrays.
//! Account data is read in place: its length is checked, then it is cast.
//!
//! What enforces access to a Bounty, a Submission, a WinnerRecord or a ProofUpload account:
//!
//! - The compiler. The typed views (`&Bounty`, `&mut Bounty`, and the same for
//!   the others) of an account come only from [`BountyAccount`],
//!   [`SubmissionAccount`], [`WinnerRecordAccount`] and [`ProofUploadAccount`], whose fields are private and whose constructors run
//!   the account checks. `cast` and `cast_mut` are private to this module and
//!   its handles. The `from_bytes` of each layout views plain
//!   bytes, exists only for the host layout test, and is not compiled for the
//!   SBF target. A Bounty is created only through a `NewBountyAddress`
//!   and a WinnerRecord only through a `NewWinnerRecord`.
//!   `Bounty::initialize`, `Submission::record_commit`,
//!   `WinnerRecord::initialize` and `ProofUpload::initialize` are private to this module and its handles;
//!   their callers are `BountyAccount::create`,
//!   `SubmissionAccount::create_or_overwrite`,
//!   `WinnerRecordAccount::create_or_overwrite` and
//!   `ProofUploadAccount::create_or_resize`.
//! - Clippy (`program/clippy.toml`, run with `-D warnings`). The raw data
//!   borrows of `AccountView` (`try_borrow`, `try_borrow_mut`, and the
//!   unchecked and raw-pointer accessors) are refused except in the handles'
//!   module and in `token::borrow_owned`. Its methods that change an account
//!   (`set_lamports`, `assign`, `close`, `close_unchecked`, `resize`) are refused except
//!   in the handles' module and in the statement of `settlement::move_lamports`
//!   that credits a wallet. `AccountView::new_unchecked`, which builds a view
//!   from a raw pointer, is refused everywhere.
//! - Review. `AccountView` is `Copy`, so a copy of the view a handle exposes can
//!   outlive the handle. From that copy, code can read the account's address,
//!   owner, lamports, flags (signer, writable, executable), data length and
//!   borrow state, and can pass it to another program. Code cannot read its
//!   data, because the lint refuses the data borrows. The handles'
//!   `set_lamports` and `close` and the calls to other programs are visible to
//!   the whole crate; that only the settlement routines use them to move funds
//!   is a rule of the code, not of the compiler. The handles do not record
//!   whether the account is writable. An `#[allow]` added elsewhere would
//!   silence the lint, and code added inside the allowed scopes is not linted.
//!   Unsafe code can reach account data or change an account without calling a
//!   listed method, for example by casting an `AccountView` to a pointer.
//!   Dependency helpers, such as pinocchio-token's `from_account_view*` and the
//!   sysvar readers, read account data outside the lint, each after its own
//!   owner or address check; the program calls none of them today.

mod account;

use core::mem::{align_of, size_of};

use pinocchio::{error::ProgramError, Address, ProgramResult};
use sudoku_core::board_side;

use crate::{constants::MAX_WINNERS, error::SudokuBountyError};

pub use account::{BountyAccount, ProofUploadAccount, SubmissionAccount, WinnerRecordAccount};
pub(crate) use account::{NewBountyAddress, NewWinnerRecord};

/// `discriminator` of a Bounty.
pub const BOUNTY_DISCRIMINATOR: u8 = 1;
/// `discriminator` of a Submission.
pub const SUBMISSION_DISCRIMINATOR: u8 = 2;
/// `discriminator` of a WinnerRecord.
pub const WINNER_RECORD_DISCRIMINATOR: u8 = 3;
/// `discriminator` of a ProofUpload.
pub const PROOF_UPLOAD_DISCRIMINATOR: u8 = 4;
/// `version` of every layout.
pub const LAYOUT_VERSION: u8 = 1;
/// First seed of a Bounty address: `["bounty", creator, id]`.
pub const BOUNTY_SEED: &[u8] = b"bounty";
/// First seed of a Submission address: `["submission", bounty, solver]`.
pub const SUBMISSION_SEED: &[u8] = b"submission";
/// First seed of a WinnerRecord address: `["winner", bounty, solver]`.
pub const WINNER_RECORD_SEED: &[u8] = b"winner";
/// First seed of a ProofUpload address: `["proof", bounty, solver]`.
pub const PROOF_UPLOAD_SEED: &[u8] = b"proof";
/// Bytes reserved for the givens: a 16x16 board.
pub const MAX_CELLS: usize = 256;

/// Values of `Bounty::asset`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Asset {
    Sol = 0,
    SplToken = 1,
    Token2022 = 2,
}

/// Values of `Submission::state`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum SubmissionState {
    Committed = 1,
    Verified = 2,
}

/// A layout that account data can be cast to in place.
///
/// # Safety
///
/// The implementing type must be `#[repr(C)]` with only `u8`, arrays of `u8`,
/// arrays of such arrays, and [`Address`] fields. `Address` is a
/// `#[repr(transparent)]` wrapper of `[u8; 32]`. Such a type has alignment 1 and
/// no padding, and every byte pattern of its size is a valid value.
unsafe trait InPlace: Sized {}

/// Views `data` as a `T`. Fails with `InvalidAccountSize` unless `data` has
/// exactly `size_of::<T>()` bytes.
fn cast<T: InPlace>(data: &[u8]) -> Result<&T, ProgramError> {
    if data.len() != size_of::<T>() {
        return Err(SudokuBountyError::InvalidAccountSize.into());
    }
    // SAFETY: `data` has exactly `size_of::<T>()` bytes, checked above. `T: InPlace`
    // has alignment 1, so the pointer is aligned for `T`, and every byte pattern
    // is a valid `T`, so reading the bytes as a `T` is defined. The returned
    // reference has the lifetime of `data`: it is a shared borrow of the same
    // bytes and cannot outlive them.
    Ok(unsafe { &*data.as_ptr().cast::<T>() })
}

/// Views `data` as a mutable `T`. Fails with `InvalidAccountSize` unless `data`
/// has exactly `size_of::<T>()` bytes.
fn cast_mut<T: InPlace>(data: &mut [u8]) -> Result<&mut T, ProgramError> {
    if data.len() != size_of::<T>() {
        return Err(SudokuBountyError::InvalidAccountSize.into());
    }
    // SAFETY: as in `cast`, the length check, alignment 1 and the validity of
    // every byte pattern make the cast defined, and any `T` written through the
    // reference leaves valid bytes behind. The returned reference reborrows
    // `data` mutably for its whole lifetime, so it is the only access to these
    // bytes while it lives.
    Ok(unsafe { &mut *data.as_mut_ptr().cast::<T>() })
}

/// A bounty: the board, the pool's terms, the schedule and the winners list.
#[repr(C)]
pub struct Bounty {
    discriminator: u8,
    version: u8,
    bump: u8,
    asset: u8,
    box_side: u8,
    max_winners: u8,
    winners_len: u8,
    claimed: u8,
    refunded: u8,
    mode: u8,
    scheme: [u8; 2],
    creator: Address,
    mint: Address,
    vault: Address,
    id: [u8; 8],
    prize_per_winner: [u8; 8],
    created_slot: [u8; 8],
    commit_deadline: [u8; 8],
    reveal_deadline: [u8; 8],
    commit_count: [u8; 4],
    winners: [[u8; 4]; MAX_WINNERS],
    cells: [u8; MAX_CELLS],
}

// SAFETY: `Bounty` is `#[repr(C)]` and its fields are `u8`, `[u8; N]`,
// `[[u8; 4]; N]` and `Address` only. The assertions below confirm alignment 1 and
// the 536 bytes of spec 5.1, the sum of the field sizes, so there is no padding.
unsafe impl InPlace for Bounty {}

const _: () = assert!(size_of::<Bounty>() == Bounty::LEN);
const _: () = assert!(align_of::<Bounty>() == 1);

/// Fields of a new Bounty, written by `Bounty::initialize`. The bump, the
/// creator and the id are not here: they come from the [`NewBountyAddress`]
/// the Bounty is created at.
pub(crate) struct NewBounty<'a> {
    pub asset: Asset,
    pub box_side: u8,
    pub max_winners: u8,
    pub mode: u8,
    pub scheme: u16,
    pub mint: Address,
    pub vault: Address,
    pub prize_per_winner: u64,
    pub created_slot: u64,
    pub commit_deadline: i64,
    pub reveal_deadline: i64,
    pub cells: &'a [u8],
}

impl Bounty {
    /// Size of a Bounty account (spec 5.1).
    pub const LEN: usize = 536;

    /// Views bytes as a Bounty. Fails with `InvalidAccountSize` unless they are
    /// exactly [`Bounty::LEN`] bytes. The account type and version are not
    /// checked here. It exists only so that host tests can check the layout
    /// (`program/tests/idl_sync.rs`), and is not compiled for the SBF target:
    /// program code must go through [`BountyAccount`].
    #[cfg(not(target_os = "solana"))]
    pub fn from_bytes(data: &[u8]) -> Result<&Self, ProgramError> {
        cast(data)
    }

    pub fn discriminator(&self) -> u8 {
        self.discriminator
    }

    pub fn version(&self) -> u8 {
        self.version
    }

    pub fn bump(&self) -> u8 {
        self.bump
    }

    pub fn asset(&self) -> u8 {
        self.asset
    }

    pub fn box_side(&self) -> u8 {
        self.box_side
    }

    pub fn max_winners(&self) -> u8 {
        self.max_winners
    }

    pub fn winners_len(&self) -> u8 {
        self.winners_len
    }

    pub fn claimed(&self) -> u8 {
        self.claimed
    }

    /// Whether the unwon prizes have gone back to the creator. Any non-zero
    /// byte counts as set.
    pub fn refunded(&self) -> bool {
        self.refunded != 0
    }

    pub fn mode(&self) -> u8 {
        self.mode
    }

    pub fn scheme(&self) -> u16 {
        u16::from_le_bytes(self.scheme)
    }

    pub fn creator(&self) -> &Address {
        &self.creator
    }

    pub fn mint(&self) -> &Address {
        &self.mint
    }

    pub fn vault(&self) -> &Address {
        &self.vault
    }

    pub fn id(&self) -> u64 {
        u64::from_le_bytes(self.id)
    }

    pub fn prize_per_winner(&self) -> u64 {
        u64::from_le_bytes(self.prize_per_winner)
    }

    pub fn created_slot(&self) -> u64 {
        u64::from_le_bytes(self.created_slot)
    }

    pub fn commit_deadline(&self) -> i64 {
        i64::from_le_bytes(self.commit_deadline)
    }

    pub fn reveal_deadline(&self) -> i64 {
        i64::from_le_bytes(self.reveal_deadline)
    }

    pub fn commit_count(&self) -> u32 {
        u32::from_le_bytes(self.commit_count)
    }

    /// The sequence numbers in the winners list, ascending: the first
    /// `winners_len` entries, at most [`MAX_WINNERS`].
    pub fn winners(&self) -> impl Iterator<Item = u32> + '_ {
        self.winners
            .iter()
            .take(usize::from(self.winners_len))
            .map(|entry| u32::from_le_bytes(*entry))
    }

    /// All 256 cell bytes: the givens row by row, then a zero tail.
    pub fn cells(&self) -> &[u8; MAX_CELLS] {
        &self.cells
    }

    /// The givens: the first `n * n` cells, or `None` if `box_side` is not a
    /// supported size.
    pub fn givens(&self) -> Option<&[u8]> {
        let side = board_side(self.box_side)?;
        self.cells.get(..side.checked_mul(side)?)
    }

    /// Writes every field of a new bounty at the address for `(creator, id)`
    /// with `bump`. Counters, flags and the winners list start at zero.
    fn initialize(
        &mut self,
        bump: u8,
        creator: &Address,
        id: u64,
        new: &NewBounty<'_>,
    ) -> ProgramResult {
        let mut cells = [0; MAX_CELLS];
        cells
            .get_mut(..new.cells.len())
            .ok_or(SudokuBountyError::InvalidBoard)?
            .copy_from_slice(new.cells);

        self.discriminator = BOUNTY_DISCRIMINATOR;
        self.version = LAYOUT_VERSION;
        self.bump = bump;
        self.asset = new.asset as u8;
        self.box_side = new.box_side;
        self.max_winners = new.max_winners;
        self.winners_len = 0;
        self.claimed = 0;
        self.refunded = 0;
        self.mode = new.mode;
        self.scheme = new.scheme.to_le_bytes();
        self.creator = *creator;
        self.mint = new.mint;
        self.vault = new.vault;
        self.id = id.to_le_bytes();
        self.prize_per_winner = new.prize_per_winner.to_le_bytes();
        self.created_slot = new.created_slot.to_le_bytes();
        self.commit_deadline = new.commit_deadline.to_le_bytes();
        self.reveal_deadline = new.reveal_deadline.to_le_bytes();
        self.commit_count = [0; 4];
        self.winners = [[0; 4]; MAX_WINNERS];
        self.cells = cells;
        Ok(())
    }

    pub(crate) fn set_commit_count(&mut self, commit_count: u32) {
        self.commit_count = commit_count.to_le_bytes();
    }

    /// Proof mode counts its winners without listing them: each has a
    /// WinnerRecord (spec 15.10).
    pub(crate) fn set_winners_len(&mut self, winners_len: u8) {
        self.winners_len = winners_len;
    }

    pub(crate) fn set_claimed(&mut self, claimed: u8) {
        self.claimed = claimed;
    }

    pub(crate) fn set_refunded(&mut self) {
        self.refunded = 1;
    }

    /// Replaces the winners list with `winners`, which must be sorted, and
    /// zeroes the unused entries. Fails with `InvalidAccountData` if `winners`
    /// has more than [`MAX_WINNERS`] entries.
    pub(crate) fn set_winners(&mut self, winners: &[u32]) -> ProgramResult {
        if winners.len() > MAX_WINNERS {
            return Err(ProgramError::InvalidAccountData);
        }
        let len = u8::try_from(winners.len()).map_err(|_| ProgramError::InvalidAccountData)?;
        let mut entries = winners.iter();
        for slot in self.winners.iter_mut() {
            *slot = entries.next().copied().unwrap_or(0).to_le_bytes();
        }
        self.winners_len = len;
        Ok(())
    }
}

/// One solver's commitment to one bounty.
#[repr(C)]
pub struct Submission {
    discriminator: u8,
    version: u8,
    bump: u8,
    state: u8,
    bounty: Address,
    solver: Address,
    commitment: [u8; 32],
    seq: [u8; 4],
    bounty_created_slot: [u8; 8],
}

// SAFETY: `Submission` is `#[repr(C)]` and its fields are `u8`, `[u8; N]` and
// `Address` only. The assertions below confirm alignment 1 and the 112 bytes of
// spec 5.1, the sum of the field sizes, so there is no padding.
unsafe impl InPlace for Submission {}

const _: () = assert!(size_of::<Submission>() == Submission::LEN);
const _: () = assert!(align_of::<Submission>() == 1);

impl Submission {
    /// Size of a Submission account (spec 5.1).
    pub const LEN: usize = 112;

    /// Views bytes as a Submission. Fails with `InvalidAccountSize` unless they
    /// are exactly [`Submission::LEN`] bytes. The account type and version are
    /// not checked here. It exists only so that host tests can check the layout
    /// (`program/tests/idl_sync.rs`), and is not compiled for the SBF target:
    /// program code must go through [`SubmissionAccount`].
    #[cfg(not(target_os = "solana"))]
    pub fn from_bytes(data: &[u8]) -> Result<&Self, ProgramError> {
        cast(data)
    }

    pub fn discriminator(&self) -> u8 {
        self.discriminator
    }

    pub fn version(&self) -> u8 {
        self.version
    }

    pub fn bump(&self) -> u8 {
        self.bump
    }

    pub fn state(&self) -> u8 {
        self.state
    }

    pub fn bounty(&self) -> &Address {
        &self.bounty
    }

    pub fn solver(&self) -> &Address {
        &self.solver
    }

    pub fn commitment(&self) -> &[u8; 32] {
        &self.commitment
    }

    pub fn seq(&self) -> u32 {
        u32::from_le_bytes(self.seq)
    }

    pub fn bounty_created_slot(&self) -> u64 {
        u64::from_le_bytes(self.bounty_created_slot)
    }

    /// Writes every field for a new or replaced commitment, with
    /// `state = Committed` (spec 5.3 `commit`).
    fn record_commit(
        &mut self,
        bump: u8,
        bounty: &Address,
        solver: &Address,
        commitment: &[u8; 32],
        seq: u32,
        bounty_created_slot: u64,
    ) {
        self.discriminator = SUBMISSION_DISCRIMINATOR;
        self.version = LAYOUT_VERSION;
        self.bump = bump;
        self.state = SubmissionState::Committed as u8;
        self.bounty = *bounty;
        self.solver = *solver;
        self.commitment = *commitment;
        self.seq = seq.to_le_bytes();
        self.bounty_created_slot = bounty_created_slot.to_le_bytes();
    }

    pub(crate) fn set_state(&mut self, state: SubmissionState) {
        self.state = state as u8;
    }
}

/// One wallet's win of one proof-mode bounty.
#[repr(C)]
pub struct WinnerRecord {
    discriminator: u8,
    version: u8,
    bump: u8,
    bounty: Address,
    solver: Address,
    bounty_created_slot: [u8; 8],
}

// SAFETY: `WinnerRecord` is `#[repr(C)]` and its fields are `u8`, `[u8; N]` and
// `Address` only. The assertions below confirm alignment 1 and the 75 bytes of
// spec 15.10, the sum of the field sizes, so there is no padding.
unsafe impl InPlace for WinnerRecord {}

const _: () = assert!(size_of::<WinnerRecord>() == WinnerRecord::LEN);
const _: () = assert!(align_of::<WinnerRecord>() == 1);

impl WinnerRecord {
    /// Size of a WinnerRecord account (spec 15.10).
    pub const LEN: usize = 75;

    /// Views bytes as a WinnerRecord. Fails with `InvalidAccountSize` unless they
    /// are exactly [`WinnerRecord::LEN`] bytes. The account type and version are
    /// not checked here. It exists only so that host tests can check the layout,
    /// and is not compiled for the SBF target: program code must go through
    /// [`WinnerRecordAccount`].
    #[cfg(not(target_os = "solana"))]
    pub fn from_bytes(data: &[u8]) -> Result<&Self, ProgramError> {
        cast(data)
    }

    pub fn discriminator(&self) -> u8 {
        self.discriminator
    }

    pub fn version(&self) -> u8 {
        self.version
    }

    pub fn bump(&self) -> u8 {
        self.bump
    }

    pub fn bounty(&self) -> &Address {
        &self.bounty
    }

    pub fn solver(&self) -> &Address {
        &self.solver
    }

    pub fn bounty_created_slot(&self) -> u64 {
        u64::from_le_bytes(self.bounty_created_slot)
    }

    /// Writes every field of a new or replaced record.
    fn initialize(
        &mut self,
        bump: u8,
        bounty: &Address,
        solver: &Address,
        bounty_created_slot: u64,
    ) {
        self.discriminator = WINNER_RECORD_DISCRIMINATOR;
        self.version = LAYOUT_VERSION;
        self.bump = bump;
        self.bounty = *bounty;
        self.solver = *solver;
        self.bounty_created_slot = bounty_created_slot.to_le_bytes();
    }
}

/// The header of an account in which a solver collects a proof. The proof is
/// every byte after it.
#[repr(C)]
pub struct ProofUpload {
    discriminator: u8,
    version: u8,
    bump: u8,
    /// Zero. Keeps the proof at a multiple of four bytes.
    reserved: u8,
    bounty: Address,
    solver: Address,
}

// SAFETY: `ProofUpload` is `#[repr(C)]` and its fields are `u8` and `Address`
// only. The assertions below confirm alignment 1 and the 68 bytes of spec 15.10,
// the sum of the field sizes, so there is no padding.
unsafe impl InPlace for ProofUpload {}

const _: () = assert!(size_of::<ProofUpload>() == ProofUpload::LEN);
const _: () = assert!(align_of::<ProofUpload>() == 1);

impl ProofUpload {
    /// Size of the header (spec 15.10). The account is as long as the header and
    /// the proof.
    pub const LEN: usize = 68;

    /// Views the first bytes of an account as the header. Fails with
    /// `InvalidAccountSize` unless they are exactly [`ProofUpload::LEN`] bytes. The
    /// account type and version are not checked here. It exists only so that host
    /// tests can check the layout, and is not compiled for the SBF target: program
    /// code must go through [`ProofUploadAccount`].
    #[cfg(not(target_os = "solana"))]
    pub fn from_bytes(data: &[u8]) -> Result<&Self, ProgramError> {
        cast(data)
    }

    pub fn discriminator(&self) -> u8 {
        self.discriminator
    }

    pub fn version(&self) -> u8 {
        self.version
    }

    pub fn bump(&self) -> u8 {
        self.bump
    }

    pub fn reserved(&self) -> u8 {
        self.reserved
    }

    pub fn bounty(&self) -> &Address {
        &self.bounty
    }

    pub fn solver(&self) -> &Address {
        &self.solver
    }

    /// Writes every field of a new upload's header.
    fn initialize(&mut self, bump: u8, bounty: &Address, solver: &Address) {
        self.discriminator = PROOF_UPLOAD_DISCRIMINATOR;
        self.version = LAYOUT_VERSION;
        self.bump = bump;
        self.reserved = 0;
        self.bounty = *bounty;
        self.solver = *solver;
    }
}
