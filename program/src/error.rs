//! Program errors (spec 5.7).
//!
//! Each variant is returned as `ProgramError::Custom(code)`. The codes start at
//! 6000, so they cannot be confused with the custom codes of the System and
//! token programs, which surface through cross-program calls in the same form.
//! The codes are those of spec 5.7 and never change meaning once deployed;
//! clients map them to typed errors. Checks that a standard `ProgramError`
//! describes exactly use it instead.
//!
//! | Code | Error |
//! | --- | --- |
//! | 6000 | `UnsupportedVersion` |
//! | 6001 | `UnsupportedMode` |
//! | 6002 | `InvalidBoard` |
//! | 6003 | `InvalidGivens` |
//! | 6004 | `InvalidWinnerCount` |
//! | 6005 | `InvalidPrize` |
//! | 6006 | `InvalidSchedule` |
//! | 6007 | `AmountOverflow` |
//! | 6008 | `WrongAsset` |
//! | 6009 | `UnsupportedTokenProgram` |
//! | 6010 | `UnsupportedMintExtension` |
//! | 6011 | `VaultMismatch` |
//! | 6012 | `DepositMismatch` |
//! | 6013 | `DestinationNotOwned` |
//! | 6014 | `CommitClosed` |
//! | 6015 | `RevealNotOpen` |
//! | 6016 | `RevealClosed` |
//! | 6017 | `ClaimNotOpen` |
//! | 6018 | `CloseNotAllowed` |
//! | 6019 | `CommitmentMismatch` |
//! | 6020 | `InvalidSolution` |
//! | 6021 | `AlreadyVerified` |
//! | 6022 | `StaleSubmission` |
//! | 6023 | `NotAWinner` |
//! | 6024 | `AccountNotWritable` |
//! | 6025 | `InvalidAccountSize` |
//! | 6026 | `InvalidSolutionLength` |
//! | 6027 | `NotVerified` |
//! | 6028 | `BountyMismatch` |
//! | 6029 | `DuplicateAccounts` |
//! | 6030 | `MintMismatch` |
//! | 6031 | `InvalidVault` |
//! | 6032 | `UnsupportedScheme` |
//! | 6033 | `BountyExpired` |
//! | 6034 | `BountyFull` |
//! | 6035 | `AlreadyWon` |
//! | 6036 | `InvalidProofLength` |
//! | 6037 | `InvalidProofPoint` |
//! | 6038 | `InvalidProof` |
//! | 6039 | `InvalidVerifyingKey` |

use pinocchio::error::ProgramError;
use sudoku_core::BoardError;

/// Errors specific to this program.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum SudokuBountyError {
    /// An existing account of this program has a `version` other than 1.
    UnsupportedVersion = 6000,
    /// The admission mode is not handled here, or commit-reveal was given a
    /// proof scheme.
    UnsupportedMode = 6001,
    /// `box_side` is not 2, 3 or 4, or `cells` is not `box_side^4` bytes.
    InvalidBoard = 6002,
    /// A given is above the board side, or a filled value repeats.
    InvalidGivens = 6003,
    /// `max_winners` is not from 1 to 32.
    InvalidWinnerCount = 6004,
    /// `prize_per_winner` is zero.
    InvalidPrize = 6005,
    /// The deadlines break the bounds of spec 5.2.
    InvalidSchedule = 6006,
    /// `prize_per_winner * max_winners` does not fit in a `u64`.
    AmountOverflow = 6007,
    /// The instruction's asset does not match the bounty's `asset`.
    WrongAsset = 6008,
    /// The token program is neither SPL Token nor Token-2022.
    UnsupportedTokenProgram = 6009,
    /// A Token-2022 mint carries an extension outside the allowlist of spec
    /// 5.6, or an extension list that cannot be read to its end.
    UnsupportedMintExtension = 6010,
    /// The vault is not `bounty.vault`, or at creation not the Bounty's
    /// associated token account for the mint.
    VaultMismatch = 6011,
    /// The deposit did not grow the vault balance by exactly the total.
    DepositMismatch = 6012,
    /// The destination token account's authority is not the payee, or a claim
    /// the solver did not sign does not pay the solver's associated token
    /// account.
    DestinationNotOwned = 6013,
    /// The commit phase is over.
    CommitClosed = 6014,
    /// The reveal phase has not started.
    RevealNotOpen = 6015,
    /// The reveal phase is over.
    RevealClosed = 6016,
    /// This winner cannot be paid before `reveal_deadline`.
    ClaimNotOpen = 6017,
    /// The account cannot be closed yet, or ever by this path.
    CloseNotAllowed = 6018,
    /// The revealed solution does not hash to the stored commitment.
    CommitmentMismatch = 6019,
    /// The revealed solution is not valid for the board.
    InvalidSolution = 6020,
    /// The submission has already been revealed.
    AlreadyVerified = 6021,
    /// The submission belongs to an earlier bounty at the same address.
    StaleSubmission = 6022,
    /// The submission does not hold, or can no longer win, a winner slot.
    NotAWinner = 6023,
    /// An account that is written was not passed as writable.
    AccountNotWritable = 6024,
    /// An account of this program does not have its exact layout size.
    InvalidAccountSize = 6025,
    /// The revealed solution does not have one byte per cell.
    InvalidSolutionLength = 6026,
    /// The submission has not been revealed, so it cannot be paid.
    NotVerified = 6027,
    /// The bounty account is not the one the submission or winner record
    /// belongs to.
    BountyMismatch = 6028,
    /// Two token accounts that must differ are the same: a destination or a
    /// deposit source is the vault.
    DuplicateAccounts = 6029,
    /// The mint is not `bounty.mint`.
    MintMismatch = 6030,
    /// The vault does not look like a fresh associated token account: under
    /// Token-2022 it carries an account extension other than `ImmutableOwner`.
    InvalidVault = 6031,
    /// This build has no verifier for the bounty's proof scheme and board size.
    UnsupportedScheme = 6032,
    /// The proof-mode bounty has expired, or its unwon prizes went back.
    BountyExpired = 6033,
    /// Every winner slot is taken.
    BountyFull = 6034,
    /// The wallet has already won this bounty.
    AlreadyWon = 6035,
    /// The proof does not have the length its scheme fixes.
    InvalidProofLength = 6036,
    /// A point of the proof is not a valid point of its group, or is the point
    /// at infinity.
    InvalidProofPoint = 6037,
    /// The proof does not hold for this wallet and these givens.
    InvalidProof = 6038,
    /// A key compiled into this build does not fit its scheme and board size.
    InvalidVerifyingKey = 6039,
    /// A chunk would be written past the end of a proof upload.
    UploadOutOfBounds = 6040,
}

impl From<SudokuBountyError> for ProgramError {
    fn from(error: SudokuBountyError) -> Self {
        ProgramError::Custom(error as u32)
    }
}

impl From<BoardError> for SudokuBountyError {
    fn from(error: BoardError) -> Self {
        match error {
            BoardError::InvalidBoard => SudokuBountyError::InvalidBoard,
            BoardError::InvalidGivens => SudokuBountyError::InvalidGivens,
            BoardError::InvalidSolution => SudokuBountyError::InvalidSolution,
        }
    }
}

/// Converts a board check failure from `sudoku-core` into a program error.
pub fn board_error(error: BoardError) -> ProgramError {
    SudokuBountyError::from(error).into()
}
