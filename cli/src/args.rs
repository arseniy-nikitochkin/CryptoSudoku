//! The command line (spec 7.4).

use std::path::PathBuf;

use clap::{Args, Parser, Subcommand, ValueEnum};

/// The command line of `sudoku-bounty`.
#[derive(Debug, Parser)]
#[command(
    name = "sudoku-bounty",
    version,
    about = "Create, solve and settle Sudoku Bounty bounties on Solana",
    long_about = "Create, solve and settle Sudoku Bounty bounties on Solana.\n\n\
        Results go to standard output as `name: value` lines; progress and errors go to \
        standard error. Exit codes: 0 success, 1 failure (nothing signed can still land), \
        2 wrong usage, 3 the outcome of a transaction is unknown."
)]
pub struct Cli {
    /// An RPC endpoint, `devnet` or `localhost`. Default: SUDOKU_BOUNTY_RPC_URL, else devnet.
    #[arg(long, global = true, value_name = "URL|devnet|localhost")]
    pub url: Option<String>,
    /// What to do.
    #[command(subcommand)]
    pub command: Command,
}

/// The subcommands.
#[derive(Debug, Subcommand)]
pub enum Command {
    /// Create a bounty and deposit its prizes
    Create(Create),
    /// Commit a solution to a bounty
    Commit(Commit),
    /// Solve a bounty: in proof mode prove, submit and be paid; in commit-reveal commit
    Solve(Solve),
    /// Reveal the committed solution, and claim the prize
    Reveal(Reveal),
    /// Claim a revealed solution's prize
    Claim(Claim),
    /// Refund the unwon prizes, and close the bounty once every winner is paid
    Close(Close),
    /// Close a proof upload that a solve left behind, a submission that will never be paid, or a
    /// winner record of a closed bounty, and get its rent back
    RecoverRent(RecoverRent),
    /// Show a bounty, and a solver's side of it
    Status(Status),
    /// List bounties
    List(List),
    /// Delete the stored solutions that are no longer needed
    Prune(Prune),
    /// Run the whole scenario on devnet, or on this computer, for one asset
    E2e(E2e),
}

/// The wallet of a command that signs, and the cap on its fees.
#[derive(Debug, Args)]
pub struct Signing {
    /// The key file of the actor, who also pays the fees
    #[arg(long, value_name = "FILE")]
    pub keypair: PathBuf,
    /// The most a transaction pays on top of the base fee, in lamports
    #[arg(long, value_name = "LAMPORTS")]
    pub max_priority_fee: Option<u64>,
}

/// Where solutions are kept.
#[derive(Debug, Args)]
pub struct Store {
    /// Where solutions are kept, in <genesis hash>/solutions under DIR, default ~/.sudoku-bounty
    #[arg(long, value_name = "DIR")]
    pub store: Option<PathBuf>,
}

/// `create`
#[derive(Debug, Args)]
pub struct Create {
    #[command(flatten)]
    pub signing: Signing,
    /// The givens: one character per cell, `.` or `0` for empty, 16, 81 or 256 cells
    #[arg(long, value_name = "TEXT")]
    pub board: String,
    /// The prize of each winner, in SOL or whole tokens, such as 0.5
    #[arg(long, value_name = "AMOUNT")]
    pub prize: String,
    /// How many winners, 1 to 32
    #[arg(long, value_name = "N")]
    pub winners: u8,
    /// How long commits stay open, at least 90s: 90s, 30m, 2h, 7d
    #[arg(
        long,
        value_name = "DURATION",
        required_unless_present = "scheme",
        conflicts_with = "scheme"
    )]
    pub commit_for: Option<String>,
    /// How long reveals stay open, at least 1h
    #[arg(
        long,
        value_name = "DURATION",
        required_unless_present = "scheme",
        conflicts_with = "scheme"
    )]
    pub reveal_for: Option<String>,
    /// Make a proof-mode bounty that accepts proofs of this scheme: 1 is Groth16 over BLS12-381
    /// (arkworks), 2 the same with gnark, 3 with Circom, 4 PLONK with gnark (4x4 and 9x9), 5 a
    /// STARK with Plonky3 (4x4); only a browser or the TypeScript SDK proves 2 to 4. All are for
    /// devnet only
    #[arg(long, value_name = "ID", requires = "expires_in")]
    pub scheme: Option<u16>,
    /// How long a proof-mode bounty takes proofs, at least 3630s (1h and 30s)
    #[arg(long, value_name = "DURATION", requires = "scheme")]
    pub expires_in: Option<String>,
    /// The mint of a token prize; without it the prize is SOL
    #[arg(long, value_name = "ADDRESS")]
    pub mint: Option<String>,
    /// The bounty's id; give it to repeat a create whose outcome is unknown
    #[arg(long, value_name = "N")]
    pub id: Option<u64>,
}

/// `commit`
#[derive(Debug, Args)]
pub struct Commit {
    /// The bounty's address
    pub bounty: String,
    #[command(flatten)]
    pub signing: Signing,
    #[command(flatten)]
    pub store: Store,
    /// A file with the solution, or `-` for standard input
    #[arg(long, value_name = "FILE|-")]
    pub solution: String,
    /// Replace the earlier commit that has this commitment, in hexadecimal
    #[arg(long, value_name = "COMMITMENT_HEX")]
    pub replace: Option<String>,
}

/// `solve`
#[derive(Debug, Args)]
pub struct Solve {
    /// The bounty's address
    pub bounty: String,
    #[command(flatten)]
    pub signing: Signing,
    #[command(flatten)]
    pub store: Store,
    /// A file with the solution, or `-` for standard input
    #[arg(long, value_name = "FILE|-")]
    pub solution: String,
    /// In commit-reveal, replace the earlier commit that has this commitment, in hexadecimal
    #[arg(long, value_name = "COMMITMENT_HEX")]
    pub replace: Option<String>,
}

/// `reveal`
#[derive(Debug, Args)]
pub struct Reveal {
    /// The bounty's address
    pub bounty: String,
    #[command(flatten)]
    pub signing: Signing,
    #[command(flatten)]
    pub store: Store,
    /// A file with the solution, or `-`, when none is stored
    #[arg(long, value_name = "FILE|-")]
    pub solution: Option<String>,
    /// Reveal without claiming the prize
    #[arg(long)]
    pub no_claim: bool,
    /// Do not wait for reveals to open: fail when they are not open
    #[arg(long)]
    pub no_wait: bool,
}

/// `claim`
#[derive(Debug, Args)]
pub struct Claim {
    /// The bounty's address
    pub bounty: String,
    #[command(flatten)]
    pub signing: Signing,
    #[command(flatten)]
    pub store: Store,
    /// Pay this winner instead of the key file's owner
    #[arg(long, value_name = "ADDRESS")]
    pub solver: Option<String>,
}

/// `close`
#[derive(Debug, Args)]
pub struct Close {
    /// The bounty's address
    pub bounty: String,
    #[command(flatten)]
    pub signing: Signing,
    #[command(flatten)]
    pub store: Store,
}

/// `recover-rent`
#[derive(Debug, Args)]
pub struct RecoverRent {
    /// The bounty's address
    pub bounty: String,
    #[command(flatten)]
    pub signing: Signing,
    #[command(flatten)]
    pub store: Store,
}

/// `status`
#[derive(Debug, Args)]
pub struct Status {
    /// The bounty's address
    pub bounty: String,
    /// Show this solver's side
    #[arg(long, value_name = "ADDRESS", conflicts_with = "keypair")]
    pub solver: Option<String>,
    /// Show the side of the owner of this key file
    #[arg(long, value_name = "FILE")]
    pub keypair: Option<PathBuf>,
    #[command(flatten)]
    pub store: Store,
}

/// A phase to list.
#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum PhaseArg {
    /// Commits are open
    Commit,
    /// Commits have closed, reveals are not open yet
    Gap,
    /// Reveals are open
    Reveal,
    /// Reveals have closed, or a proof-mode bounty has expired
    Settlement,
    /// A proof-mode bounty takes proofs
    Open,
}

/// An admission mode to list.
#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum ModeArg {
    /// Commit, then reveal
    CommitReveal,
    /// A proof, paid at once
    Proof,
}

/// `list`
#[derive(Debug, Args)]
pub struct List {
    /// Only bounties in this phase
    #[arg(long, value_enum)]
    pub phase: Option<PhaseArg>,
    /// Only bounties of this admission mode
    #[arg(long, value_enum)]
    pub mode: Option<ModeArg>,
    /// Only bounties of this creator
    #[arg(long, value_name = "ADDRESS")]
    pub creator: Option<String>,
    /// Only bounties on which this address has a submission or a winner record; its proof uploads
    /// are listed after them
    #[arg(long, value_name = "ADDRESS")]
    pub solver: Option<String>,
}

/// `prune`
#[derive(Debug, Args)]
pub struct Prune {
    #[command(flatten)]
    pub store: Store,
}

/// The asset of an `e2e` run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum AssetArg {
    /// SOL
    Sol,
    /// A token of SPL Token
    SplToken,
    /// A token of Token-2022
    #[value(name = "token-2022")]
    Token2022,
}

/// `e2e`
#[derive(Debug, Args)]
pub struct E2e {
    #[command(flatten)]
    pub signing: Signing,
    /// SOL, a token of SPL Token, or a token of Token-2022
    #[arg(long, value_enum)]
    pub asset: AssetArg,
    /// Where the run's new directory is made, default ~/.sudoku-bounty/e2e
    #[arg(long, value_name = "DIR")]
    pub dir: Option<PathBuf>,
    /// How long commits stay open, at least 90s
    #[arg(long, value_name = "DURATION", default_value = "90s")]
    pub commit_for: String,
    /// Run the scenario of proof mode with a bounty of this scheme, one that this CLI proves: 1,
    /// Groth16 over BLS12-381 (arkworks), or 5, a STARK (Plonky3)
    #[arg(long, value_name = "ID", conflicts_with = "commit_for")]
    pub scheme: Option<u16>,
}
