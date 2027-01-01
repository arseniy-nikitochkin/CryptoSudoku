//! The Rust SDK of Sudoku Bounty: create a bounty, commit and reveal a solution, claim a prize,
//! or in proof mode prove and be paid in one call, in the terms of the task. Callers never name a
//! program derived address, a token account or a token program.
//!
//! ```no_run
//! use std::sync::Arc;
//! use sudoku_bounty_sdk::{
//!     hours, Board, CreateBounty, FileSolutionStore, Prize, Schedule, SudokuBountyClient,
//! };
//! # fn run(wallet: solana_keypair::Keypair, solution: &[u8]) -> sudoku_bounty_sdk::Result<()> {
//! // The file store keeps the solution between commit and reveal. Without it the solution is
//! // kept in memory only, and a restart before the reveal loses it, and the prize with it.
//! let client = SudokuBountyClient::builder()
//!     .rpc_url("https://api.devnet.solana.com")
//!     .wallet(Arc::new(wallet))
//!     .store(Arc::new(FileSolutionStore::new("./solutions")))
//!     .build()?;
//! let bounty = client
//!     .create_bounty(CreateBounty {
//!         board: Board::parse("1200340021430321")?,
//!         prize: Prize::Sol { per_winner: 100_000_000 },
//!         winners: 1,
//!         schedule: Schedule::Relative { commit_for: hours(1), reveal_for: hours(2) },
//!         id: None,
//!     })?
//!     .bounty;
//! client.commit(&bounty, solution)?;
//! client.reveal(&bounty)?; // waits for reveals to open, and claims when it can
//! client.close_bounty(&bounty)?;
//! # Ok(())
//! # }
//! ```

#![warn(missing_docs)]

mod abort;
mod accounts;
mod actions;
mod admission;
#[cfg(feature = "arkworks")]
mod arkworks;
mod assets;
mod batch;
mod board;
mod client;
mod commitment;
mod error;
mod fees;
mod instructions;
mod landing;
#[cfg(feature = "litesvm")]
pub mod litesvm;
mod mints;
#[cfg(feature = "plonky3")]
mod plonky3;
mod prize;
mod programs;
mod progress;
mod provers;
mod reads;
mod retry;
mod rpc;
mod schedule;
mod stores;
mod transport;
mod types;
mod uploads;

pub use abort::{AbortSignal, Aborted, Request, Waited};
#[cfg(feature = "arkworks")]
pub use arkworks::ArkworksGroth16;
pub use board::Board;
pub use client::{ClientBuilder, Instructions, SudokuBountyClient};
pub use commitment::compute_commitment;
pub use error::{
    AccountReason, BountyExists, Error, FailureStage, InvalidAccount, MintReason, OutcomeUnknown,
    ProverError, Result, SignedAttempt, StateReason, StoreError, StoreOperation, TokenAccountError,
    TokenAccountReason, TokenAccountRole, TransactionFailed, TransactionFailure, UnsupportedMint,
    WrongPhase,
};
pub use landing::Finalization;
#[cfg(feature = "plonky3")]
pub use plonky3::Plonky3Stark;
pub use prize::{split_prize, PrizeSplit};
pub use progress::{Action, Outcome, Progress, ProgressCallback, TransactionLabel};
pub use provers::{proof_scheme, ProofScheme, ProveInput, SolutionProver, PROOF_SCHEMES};
pub use rpc::RpcTransport;
pub use schedule::{days, hours, minutes, REVEAL_GAP};
pub use stores::{
    FileSolutionStore, MemorySolutionStore, SolutionFilter, SolutionId, SolutionStore, StoreKind,
    StoredSolution,
};
pub use transport::{
    AccountFilter, AccountSnapshot, Commitment, FinalizedBlock, LatestBlockhash, Read, ReadError,
    ReadFailure, ReadOptions, RealScheduler, Scheduler, SendError, SendOptions, SignatureStatus,
    SignatureStatuses, Transport,
};
pub use types::*;

/// The program's errors, by name (`docs/spec.md` 5.7).
pub use sudoku_bounty_client::errors::SudokuBountyError as ProgramError;
/// The program's address.
pub use sudoku_bounty_client::SUDOKU_BOUNTY_ID as PROGRAM_ID;
/// Which rule a board or a solution breaks.
pub use sudoku_core::BoardError;
