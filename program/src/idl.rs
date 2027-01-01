//! Description of the program for the IDL (spec 7.1).
//!
//! Nothing here runs. `shank idl` reads this file as text, and the Codama
//! client is generated from its output (`pnpm generate`). The module is
//! compiled only with the `idl` feature, which checks the Shank attributes of
//! the instructions and accounts; the deployed binary does not contain it. The
//! error enum is never compiled (see below), so nothing checks it.
//!
//! The types mirror, and must follow, these files:
//!
//! - instructions: the discriminators of `instruction.rs`, the account order
//!   and flags at the top of each handler, the arguments of spec 5.3
//!   and 15.10;
//! - accounts: the layouts of `state.rs`, spec 5.1 and 15.10. Multi-byte integers are
//!   stored little-endian, which is how the generated codecs write them;
//! - errors: `error.rs` and spec 5.7.
//!
//! `Vec<u8>` is a byte argument with a `u32` length prefix (spec 5.3).

// `dead_code`: nothing constructs these types. `duplicated_attributes`: Shank
// takes one `#[account]` attribute per account, with the same arguments
// (`writable`, `signer`) on several of them.
#![allow(dead_code, clippy::duplicated_attributes)]

use pinocchio::Address;
use shank::{ShankAccount, ShankInstruction};

/// The instructions, in discriminator order: the position of a variant is its
/// one-byte discriminator (spec 5.3).
#[derive(ShankInstruction)]
pub enum SudokuBountyInstruction {
    /// Posts a bounty paid in SOL and moves the prize pool into the bounty
    /// account.
    #[account(
        0,
        writable,
        signer,
        name = "creator",
        desc = "Funds the bounty and gets unwon prizes back"
    )]
    #[account(
        1,
        writable,
        name = "bounty",
        desc = "Bounty PDA for (creator, id); must not exist"
    )]
    #[account(2, name = "system_program", desc = "System Program")]
    CreateBountySol {
        id: u64,
        box_side: u8,
        max_winners: u8,
        mode: u8,
        scheme: u16,
        prize_per_winner: u64,
        commit_deadline: i64,
        reveal_deadline: i64,
        cells: Vec<u8>,
    },

    /// Posts a bounty paid in an SPL Token or Token-2022 token and moves the
    /// prize pool into a vault owned by the bounty.
    #[account(
        0,
        writable,
        signer,
        name = "creator",
        desc = "Funds the bounty and gets unwon prizes back"
    )]
    #[account(
        1,
        writable,
        name = "bounty",
        desc = "Bounty PDA for (creator, id); must not exist"
    )]
    #[account(2, name = "mint", desc = "Token mint of the prize")]
    #[account(
        3,
        writable,
        name = "creator_token_account",
        desc = "Source of the prize pool"
    )]
    #[account(
        4,
        writable,
        name = "vault",
        desc = "Associated token account of the bounty for the mint"
    )]
    #[account(5, name = "token_program", desc = "SPL Token or Token-2022")]
    #[account(
        6,
        name = "associated_token_program",
        desc = "Associated Token Account program"
    )]
    #[account(7, name = "system_program", desc = "System Program")]
    CreateBountyToken {
        id: u64,
        box_side: u8,
        max_winners: u8,
        mode: u8,
        scheme: u16,
        prize_per_winner: u64,
        commit_deadline: i64,
        reveal_deadline: i64,
        cells: Vec<u8>,
    },

    /// Commits to a solution by its hash. Committing again replaces the
    /// earlier commitment and takes a later sequence number.
    #[account(
        0,
        writable,
        signer,
        name = "solver",
        desc = "Commits, and pays the submission rent"
    )]
    #[account(1, writable, name = "bounty", desc = "Bounty being solved")]
    #[account(
        2,
        writable,
        name = "submission",
        desc = "Submission PDA for (bounty, solver)"
    )]
    #[account(3, name = "system_program", desc = "System Program")]
    Commit { commitment: [u8; 32] },

    /// Reveals the solution. A valid one marks the submission verified and
    /// enters its sequence number in the winners list.
    #[account(0, signer, name = "solver", desc = "Owner of the submission")]
    #[account(1, writable, name = "bounty", desc = "Bounty being solved")]
    #[account(
        2,
        writable,
        name = "submission",
        desc = "Submission PDA for (bounty, solver)"
    )]
    Reveal { solution: Vec<u8> },

    /// Pays a winner in SOL and closes the submission. Anyone may send it:
    /// the prize can only go to the submission's solver.
    #[account(
        0,
        writable,
        optional_signer,
        name = "solver",
        desc = "Payee; the submission is derived from it"
    )]
    #[account(1, writable, name = "bounty", desc = "Bounty that holds the prize")]
    #[account(
        2,
        writable,
        name = "submission",
        desc = "Verified submission in the winners list; closed"
    )]
    ClaimSol,

    /// Pays a winner in tokens and closes the submission. Anyone may send it:
    /// the prize can only go to the submission's solver.
    #[account(
        0,
        writable,
        optional_signer,
        name = "solver",
        desc = "Payee; the submission is derived from it"
    )]
    #[account(1, writable, name = "bounty", desc = "Bounty that owns the vault")]
    #[account(
        2,
        writable,
        name = "submission",
        desc = "Verified submission in the winners list; closed"
    )]
    #[account(3, name = "mint", desc = "Token mint of the prize")]
    #[account(
        4,
        writable,
        name = "vault",
        desc = "Token account that holds the pool"
    )]
    #[account(
        5,
        writable,
        name = "solver_token_account",
        desc = "Destination owned by the solver"
    )]
    #[account(6, name = "token_program", desc = "SPL Token or Token-2022")]
    ClaimToken,

    /// Refunds the unwon prizes of a SOL bounty and, once every winner has
    /// been paid, closes it.
    #[account(0, writable, signer, name = "creator", desc = "The bounty's creator")]
    #[account(1, writable, name = "bounty", desc = "Bounty to settle")]
    CloseBountySol,

    /// Refunds the unwon prizes of a token bounty and, once every winner has
    /// been paid, closes it and its vault.
    #[account(0, writable, signer, name = "creator", desc = "The bounty's creator")]
    #[account(1, writable, name = "bounty", desc = "Bounty to settle")]
    #[account(2, name = "mint", desc = "Token mint of the prize")]
    #[account(
        3,
        writable,
        name = "vault",
        desc = "Token account that holds the pool"
    )]
    #[account(
        4,
        writable,
        name = "creator_token_account",
        desc = "Destination owned by the creator"
    )]
    #[account(5, name = "token_program", desc = "SPL Token or Token-2022")]
    CloseBountyToken,

    /// Recovers the rent of a submission that will never be paid.
    #[account(
        0,
        writable,
        signer,
        name = "solver",
        desc = "Owner of the submission; gets the rent back"
    )]
    #[account(
        1,
        writable,
        name = "submission",
        desc = "Submission PDA for (bounty, solver); closed"
    )]
    #[account(
        2,
        name = "bounty",
        desc = "The bounty stored in the submission; may no longer exist"
    )]
    CloseSubmission,

    /// Sends a zero-knowledge proof of a solution to a proof-mode bounty paid
    /// in SOL. A valid proof takes the next winner slot and is paid at once.
    #[account(
        0,
        writable,
        signer,
        name = "solver",
        desc = "The wallet the proof was made for; gets the prize and pays the record's rent"
    )]
    #[account(1, writable, name = "bounty", desc = "Bounty being solved")]
    #[account(
        2,
        writable,
        name = "winner_record",
        desc = "Winner record PDA for (bounty, solver)"
    )]
    #[account(3, name = "system_program", desc = "System Program")]
    SubmitProofSol { proof: Vec<u8> },

    /// Sends a zero-knowledge proof of a solution to a proof-mode bounty paid
    /// in tokens. A valid proof takes the next winner slot and is paid at once.
    #[account(
        0,
        writable,
        signer,
        name = "solver",
        desc = "The wallet the proof was made for; pays the record's rent"
    )]
    #[account(1, writable, name = "bounty", desc = "Bounty being solved")]
    #[account(
        2,
        writable,
        name = "winner_record",
        desc = "Winner record PDA for (bounty, solver)"
    )]
    #[account(3, name = "mint", desc = "Token mint of the prize")]
    #[account(
        4,
        writable,
        name = "vault",
        desc = "Token account that holds the pool"
    )]
    #[account(
        5,
        writable,
        name = "solver_token_account",
        desc = "Destination owned by the solver"
    )]
    #[account(6, name = "token_program", desc = "SPL Token or Token-2022")]
    #[account(7, name = "system_program", desc = "System Program")]
    SubmitProofToken { proof: Vec<u8> },

    /// Recovers the rent of a winner record once its bounty is closed.
    #[account(
        0,
        writable,
        signer,
        name = "solver",
        desc = "Owner of the record; gets the rent back"
    )]
    #[account(
        1,
        writable,
        name = "winner_record",
        desc = "Winner record PDA for (bounty, solver); closed"
    )]
    #[account(
        2,
        name = "bounty",
        desc = "The bounty stored in the record; must be closed or re-created"
    )]
    CloseWinnerRecord,

    /// Opens the signer's proof upload for a bounty, or brings it nearer to the
    /// length of the proof: one instruction adds at most 10,240 bytes, and cuts at
    /// once. Repeat it until the account holds `68 + length` bytes.
    #[account(
        0,
        writable,
        signer,
        name = "solver",
        desc = "Owner of the upload; pays its rent"
    )]
    #[account(1, name = "bounty", desc = "The bounty the proof is for")]
    #[account(
        2,
        writable,
        name = "proof_upload",
        desc = "Proof upload PDA for (bounty, solver)"
    )]
    #[account(3, name = "system_program", desc = "System Program")]
    ResizeProofUpload { length: u32 },

    /// Writes a part of a proof into the signer's upload.
    #[account(0, signer, name = "solver", desc = "Owner of the upload")]
    #[account(
        1,
        writable,
        name = "proof_upload",
        desc = "Proof upload PDA for (bounty, solver)"
    )]
    WriteProofUpload { offset: u32, chunk: Vec<u8> },

    /// Closes the signer's proof upload and returns its rent, at any time.
    #[account(
        0,
        writable,
        signer,
        name = "solver",
        desc = "Owner of the upload; gets the rent back"
    )]
    #[account(
        1,
        writable,
        name = "proof_upload",
        desc = "Proof upload PDA for (bounty, solver); closed"
    )]
    CloseProofUpload,

    /// `submit_proof_sol` with the proof in the signer's upload.
    #[account(
        0,
        writable,
        signer,
        name = "solver",
        desc = "The wallet the proof was made for; gets the prize and pays the record's rent"
    )]
    #[account(1, writable, name = "bounty", desc = "Bounty being solved")]
    #[account(
        2,
        writable,
        name = "winner_record",
        desc = "Winner record PDA for (bounty, solver)"
    )]
    #[account(
        3,
        name = "proof_upload",
        desc = "Proof upload PDA for (bounty, solver); holds the whole proof"
    )]
    #[account(4, name = "system_program", desc = "System Program")]
    SubmitUploadedProofSol,

    /// `submit_proof_token` with the proof in the signer's upload.
    #[account(
        0,
        writable,
        signer,
        name = "solver",
        desc = "The wallet the proof was made for; pays the record's rent"
    )]
    #[account(1, writable, name = "bounty", desc = "Bounty being solved")]
    #[account(
        2,
        writable,
        name = "winner_record",
        desc = "Winner record PDA for (bounty, solver)"
    )]
    #[account(
        3,
        name = "proof_upload",
        desc = "Proof upload PDA for (bounty, solver); holds the whole proof"
    )]
    #[account(4, name = "mint", desc = "Token mint of the prize")]
    #[account(
        5,
        writable,
        name = "vault",
        desc = "Token account that holds the pool"
    )]
    #[account(
        6,
        writable,
        name = "solver_token_account",
        desc = "Destination owned by the solver"
    )]
    #[account(7, name = "token_program", desc = "SPL Token or Token-2022")]
    #[account(8, name = "system_program", desc = "System Program")]
    SubmitUploadedProofToken,
}

/// Account layout of spec 5.1: 536 bytes. `asset` is 0 SOL, 1 SPL Token,
/// 2 Token-2022. `mode` is 0 for commit-reveal and 1 for proof mode, whose expiry
/// is `reveal_deadline`. `scheme` is the proof scheme's id. `refunded` is 1 once the unwon
/// prizes are back with the creator.
#[derive(ShankAccount)]
pub struct Bounty {
    pub discriminator: u8,
    pub version: u8,
    pub bump: u8,
    pub asset: u8,
    pub box_side: u8,
    pub max_winners: u8,
    pub winners_len: u8,
    pub claimed: u8,
    pub refunded: u8,
    pub mode: u8,
    pub scheme: u16,
    #[idl_type("Pubkey")]
    pub creator: Address,
    #[idl_type("Pubkey")]
    pub mint: Address,
    #[idl_type("Pubkey")]
    pub vault: Address,
    pub id: u64,
    pub prize_per_winner: u64,
    pub created_slot: u64,
    pub commit_deadline: i64,
    pub reveal_deadline: i64,
    pub commit_count: u32,
    pub winners: [u32; 32],
    pub cells: [u8; 256],
}

/// Account layout of spec 5.1: 112 bytes. `state` is 1 Committed, 2 Verified.
#[derive(ShankAccount)]
pub struct Submission {
    pub discriminator: u8,
    pub version: u8,
    pub bump: u8,
    pub state: u8,
    #[idl_type("Pubkey")]
    pub bounty: Address,
    #[idl_type("Pubkey")]
    pub solver: Address,
    pub commitment: [u8; 32],
    pub seq: u32,
    pub bounty_created_slot: u64,
}

/// Account layout of spec 15.10: 75 bytes. One per winner of a proof-mode
/// bounty.
#[derive(ShankAccount)]
pub struct WinnerRecord {
    pub discriminator: u8,
    pub version: u8,
    pub bump: u8,
    #[idl_type("Pubkey")]
    pub bounty: Address,
    #[idl_type("Pubkey")]
    pub solver: Address,
    pub bounty_created_slot: u64,
}

/// The header of a proof upload, spec 15.10: 68 bytes. The proof is the rest of the
/// account.
#[derive(ShankAccount)]
pub struct ProofUpload {
    pub discriminator: u8,
    pub version: u8,
    pub bump: u8,
    pub reserved: u8,
    #[idl_type("Pubkey")]
    pub bounty: Address,
    #[idl_type("Pubkey")]
    pub solver: Address,
}

// Shank finds errors by the `Error` derive and the `#[error]` attribute of
// `thiserror`. The enum is excluded from compilation, which keeps `thiserror`
// out of the build, while Shank still reads it as text. The codes and
// messages follow `error.rs`.
#[cfg(any())]
#[derive(Error)]
pub enum SudokuBountyError {
    #[error("An existing account has a layout version this program does not handle")]
    UnsupportedVersion = 6000,
    #[error("The admission mode is not handled here, or commit-reveal was given a proof scheme")]
    UnsupportedMode = 6001,
    #[error("box_side is not 2, 3 or 4, or cells is not box_side^4 bytes")]
    InvalidBoard = 6002,
    #[error("A given is above the board side, or a filled value repeats")]
    InvalidGivens = 6003,
    #[error("max_winners is not from 1 to 32")]
    InvalidWinnerCount = 6004,
    #[error("prize_per_winner is zero")]
    InvalidPrize = 6005,
    #[error("The deadlines break the schedule bounds")]
    InvalidSchedule = 6006,
    #[error("prize_per_winner times max_winners does not fit in a u64")]
    AmountOverflow = 6007,
    #[error("The instruction's asset does not match the bounty's asset")]
    WrongAsset = 6008,
    #[error("The token program is neither SPL Token nor Token-2022")]
    UnsupportedTokenProgram = 6009,
    #[error("A Token-2022 mint carries an extension that is not allowed")]
    UnsupportedMintExtension = 6010,
    #[error("The vault is not the bounty's vault")]
    VaultMismatch = 6011,
    #[error("The deposit did not grow the vault balance by exactly the total")]
    DepositMismatch = 6012,
    #[error("The destination token account does not belong to the payee")]
    DestinationNotOwned = 6013,
    #[error("The commit phase is over")]
    CommitClosed = 6014,
    #[error("The reveal phase has not started")]
    RevealNotOpen = 6015,
    #[error("The reveal phase is over")]
    RevealClosed = 6016,
    #[error("This winner cannot be paid before the reveal deadline")]
    ClaimNotOpen = 6017,
    #[error("The account cannot be closed yet, or ever by this path")]
    CloseNotAllowed = 6018,
    #[error("The revealed solution does not hash to the stored commitment")]
    CommitmentMismatch = 6019,
    #[error("The revealed solution is not valid for the board")]
    InvalidSolution = 6020,
    #[error("The submission has already been revealed")]
    AlreadyVerified = 6021,
    #[error("The submission belongs to an earlier bounty at the same address")]
    StaleSubmission = 6022,
    #[error("The submission does not hold, or can no longer win, a winner slot")]
    NotAWinner = 6023,
    #[error("An account that is written was not passed as writable")]
    AccountNotWritable = 6024,
    #[error("An account of this program does not have its exact layout size")]
    InvalidAccountSize = 6025,
    #[error("The revealed solution does not have one byte per cell")]
    InvalidSolutionLength = 6026,
    #[error("The submission has not been revealed, so it cannot be paid")]
    NotVerified = 6027,
    #[error("The bounty account is not the one the submission or winner record belongs to")]
    BountyMismatch = 6028,
    #[error("Two token accounts that must differ are the same")]
    DuplicateAccounts = 6029,
    #[error("The mint is not the bounty's mint")]
    MintMismatch = 6030,
    #[error("The vault does not look like a fresh associated token account")]
    InvalidVault = 6031,
    #[error("This build cannot verify the bounty's proof scheme for its board size")]
    UnsupportedScheme = 6032,
    #[error("The bounty has expired")]
    BountyExpired = 6033,
    #[error("Every winner slot is taken")]
    BountyFull = 6034,
    #[error("The wallet has already won this bounty")]
    AlreadyWon = 6035,
    #[error("The proof does not have the length its scheme fixes")]
    InvalidProofLength = 6036,
    #[error("A point of the proof is not a valid point of its group")]
    InvalidProofPoint = 6037,
    #[error("The proof does not hold for this wallet and these givens")]
    InvalidProof = 6038,
    #[error("A verifying key in this build does not fit its scheme and board size")]
    InvalidVerifyingKey = 6039,
    #[error("The chunk would go past the end of the proof upload")]
    UploadOutOfBounds = 6040,
}
