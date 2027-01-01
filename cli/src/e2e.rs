//! `e2e`: the whole scenario for one asset (spec 7.4).
//!
//! The creator, whose key file is given, creates a bounty with two winners. Two new solver
//! wallets commit at the same time, reveal at the same time and are paid. The creator closes the
//! bounty, and the SOL left in the solver wallets goes back to the creator.
//!
//! With `--scheme` the bounty is a proof-mode one: the two wallets solve at the same time and are
//! paid as their proofs land, the creator closes the bounty, and each wallet recovers the rent of
//! its winner record before its SOL goes back. For a scheme whose proof is uploaded, each wallet also
//! holds the rent of its upload, which comes back with the prize.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

use solana_address::Address;
use solana_keypair::Keypair;
use solana_signature::Signature;
use solana_signer::Signer;
use solana_system_interface::instruction as system;
use sudoku_bounty_sdk::{
    proof_scheme, ActionOptions, Board, ClaimSkipped, Commit, Commitment, CreateBounty,
    CreatedBounty, Error, FailureStage, FileSolutionStore, Prize, Progress, ProgressCallback,
    ReadOptions, RentAccount, Reveal, Schedule, Solve, SolveResult, SudokuBountyClient,
    TransactionLabel, Transport,
};

use crate::args::{self, AssetArg};
use crate::cluster::{self, Endpoint, DEVNET_GENESIS};
use crate::commands::{self, Run};
use crate::fail::{failed, from_sdk, usage, Fail};
use crate::keys::{create_private_dir, create_private_dirs, sync_dir, write_new_key};
use crate::lag::Lagging;
use crate::output::Out;
use crate::sender::{Landed, Outcome, SendFailure, Sender};
use crate::token;
use crate::values::{parse_duration, sol, utc};

/// The prize of each winner in a SOL run: 0.001 SOL.
const SOL_PRIZE: u64 = 1_000_000;
/// The decimals of the test mint.
const DECIMALS: u8 = 6;
/// The prize of each winner in a token run: 1 whole token.
const TOKEN_PRIZE: u64 = 1_000_000;
const WINNERS: u8 = 2;
/// The shortest reveal window: one hour.
const REVEAL_FOR: Duration = Duration::from_secs(3_600);
/// The shortest expiry of a proof-mode bounty the SDK allows: an hour and 30 seconds (spec 7.5).
const EXPIRES_IN: Duration = Duration::from_secs(3_630);
const WINNERS_U64: u64 = 2;
/// The cap on the priority fee of each transaction, in lamports (spec 7.4).
const FEE_CAP: u64 = 50_000;
/// The base fee of one signature.
const BASE_FEE: u64 = 5_000;
/// How many versions of one transaction the funds allow for: a transaction that is signed again
/// can land with an error and still cost its fee. The SDK signs most actions at most three times
/// in all; a commit and a reveal are signed again until their deadline, so for those this is an
/// allowance, not a bound.
const VERSIONS: u64 = 3;
/// The largest fee of one version of a transaction with one signature.
const FEE_OF_ONE_VERSION: u64 = BASE_FEE + FEE_CAP;
/// The accounts' sizes, in bytes of data, for their rent: a Bounty and a Submission (spec 5.1),
/// a mint, and a token account of each token program, which for Token-2022 holds the
/// ImmutableOwner extension (165, the account type, and a 4 byte extension header).
const BOUNTY_LEN: usize = 536;
const SUBMISSION_LEN: usize = 112;
/// A WinnerRecord (spec 15.10).
const WINNER_RECORD_LEN: usize = 75;
/// The largest proof upload: 48,660 bytes of proof and the header (spec 15.10, 15.17).
const PROOF_UPLOAD_LEN: usize = 48_728;
/// The most transactions of a solver whose proof is uploaded: the opening, 51 parts of 967 bytes,
/// the submission, the close of an upload that won nothing, and the close of the winner record.
const UPLOAD_TRANSACTIONS: u64 = 55;
const SPL_ACCOUNT_LEN: usize = 165;
const TOKEN_2022_ACCOUNT_LEN: usize = 170;
/// The transactions of the run that are not the SDK's: funding (one signature), the mint (two)
/// and the return (three), signed once each.
const OWN_FEES: u64 = 6 * BASE_FEE;

const BOARD: &str = "1200340021430321";
const SOLUTION: [u8; 16] = [1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1];
const SOLUTION_TEXT: &str = "1234341221434321\n";

/// The progress of the run, for what it names when it stops.
#[derive(Default)]
struct State {
    steps: Vec<(String, Signature)>,
    bounty: Option<Address>,
    committed: [bool; 2],
    revealed: [bool; 2],
    paid: [bool; 2],
    closed: bool,
    /// The deadlines of the bounty, once it exists or may exist. In proof mode `reveal_deadline`
    /// is the expiry.
    commit_deadline: Option<i64>,
    reveal_deadline: Option<i64>,
    /// The create was signed and its outcome is not known.
    create_unknown: bool,
    /// Proof mode: each solver's proof was accepted and paid.
    solved: [bool; 2],
    /// Proof mode: each solver's winner record was closed.
    recovered: [bool; 2],
}

struct Solver {
    name: &'static str,
    key: Keypair,
    key_path: PathBuf,
}

/// The rents the run needs, from the cluster's Rent sysvar.
struct Rents {
    /// An account without data: below this, and above zero, no account may fall.
    empty: u64,
    bounty: u64,
    submission: u64,
    winner_record: u64,
    proof_upload: u64,
    mint: u64,
    token_account: u64,
}

struct Ctx<'a> {
    run: &'a Run<'a>,
    out: &'a Out,
    endpoint: Endpoint,
    lag: Arc<Lagging>,
    transport: Arc<dyn Transport>,
    sender: Sender,
    creator: Keypair,
    creator_path: PathBuf,
    cap: u64,
    asset: AssetArg,
    /// The scheme of a proof-mode run; `None` for commit-reveal.
    scheme: Option<u16>,
    genesis: String,
    state: Mutex<State>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The failure with `step` in front of its message.
fn at(step: &str, fail: Fail) -> Fail {
    match fail {
        Fail::Usage(text) => Fail::Usage(format!("{step}: {text}")),
        Fail::Failed(text) => Fail::Failed(format!("{step}: {text}")),
        Fail::Unknown(text) => Fail::Unknown(format!("{step}: {text}")),
    }
}

/// A word that is safe in a shell as it is, or the word in single quotes.
fn quote(text: &str) -> String {
    let plain = !text.is_empty()
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-./:@%+=,".contains(c));
    if plain {
        text.to_owned()
    } else {
        format!("'{}'", text.replace('\'', "'\\''"))
    }
}

fn asset_name(asset: AssetArg) -> &'static str {
    match asset {
        AssetArg::Sol => "sol",
        AssetArg::SplToken => "spl-token",
        AssetArg::Token2022 => "token-2022",
    }
}

/// Runs the scenario.
pub fn run(run: &Run<'_>, a: args::E2e) -> Result<(), Fail> {
    let commit_for =
        parse_duration(&a.commit_for).map_err(|text| usage(format!("--commit-for: {text}")))?;
    // The whole schedule is checked before anything is read or sent.
    match a.scheme {
        None => commands::check_schedule(commit_for, REVEAL_FOR)?,
        Some(scheme) => {
            commands::check_scheme(scheme, board_box_side())?;
            // Only the schemes this binary proves natively (spec 15.2, "Rust SDK").
            if !commands::can_prove(scheme, board_box_side()) {
                return Err(usage(format!(
                    "--scheme: this CLI has no native prover for scheme {scheme}; a browser-only \
                     scheme is tested through the TypeScript SDK"
                )));
            }
            commands::check_any_schedule(&Schedule::ProofRelative {
                scheme,
                expires_in: EXPIRES_IN,
            })?;
        }
    }
    let creator = commands::key(&a.signing.keypair)?;
    let endpoint = commands::endpoint(run)?;
    let genesis = commands::guard(run, &endpoint)?;
    // Only devnet, or this computer (spec 7.4). Mainnet-beta was refused above.
    if genesis != DEVNET_GENESIS && !cluster::is_this_computer(&endpoint.url) {
        return Err(failed(format!(
            "e2e runs only on devnet or on this computer, and {} is neither: its genesis hash is \
             not devnet's, and it is not localhost or a loopback address",
            endpoint.shown
        )));
    }
    let lag = Arc::new(Lagging::new(run.host.transport(&endpoint.url)));
    let transport: Arc<dyn Transport> = lag.clone();
    let sender = Sender::new(
        Arc::clone(&transport),
        run.host.scheduler(),
        endpoint.clone(),
    );
    let ctx = Ctx {
        run,
        out: run.out,
        endpoint,
        lag,
        transport,
        sender,
        creator,
        creator_path: a.signing.keypair.clone(),
        cap: a
            .signing
            .max_priority_fee
            .map_or(FEE_CAP, |c| c.min(FEE_CAP)),
        asset: a.asset,
        scheme: a.scheme,
        genesis: genesis.clone(),
        state: Mutex::new(State::default()),
    };
    let mut layout = None;
    let result = ctx.scenario(&a, commit_for, &mut layout);
    // The message of a failure is printed by the caller, with what finishes the run after it.
    ctx.finish(result, &genesis, layout.as_ref())
}

/// The box side of the run's board.
fn board_box_side() -> u8 {
    Board::parse(BOARD).map_or(2, |board| board.box_side())
}

/// Where the run keeps its files.
struct Layout {
    dir: PathBuf,
    /// What `--store` is given in the commands that finish the run: `store` is under it.
    store_base: PathBuf,
    store: PathBuf,
    solution: PathBuf,
    solvers: Vec<Solver>,
}

/// The transactions of one solver's proof upload.
#[derive(Default)]
struct Uploading {
    signed: HashMap<Signature, &'static str>,
    landed: Vec<(&'static str, Signature)>,
}

impl Uploading {
    fn note(&mut self, report: &Progress) {
        match report {
            Progress::Signed {
                label, signature, ..
            } => {
                let what = match label {
                    TransactionLabel::OpenProofUpload => "open the proof upload",
                    TransactionLabel::WriteProofUpload => "write a part of the proof",
                    TransactionLabel::CloseProofUpload => "close the proof upload",
                    _ => return,
                };
                self.signed.insert(*signature, what);
            }
            Progress::Reached {
                signature,
                commitment: Commitment::Confirmed | Commitment::Finalized,
                ..
            } => {
                if let Some(what) = self.signed.remove(signature) {
                    self.landed.push((what, *signature));
                }
            }
            _ => {}
        }
    }
}

/// What a solver's thread found after its reveal.
struct Revealed {
    fees: u64,
    paid: bool,
}

impl Ctx<'_> {
    fn record(&self, label: &str, signature: Signature) {
        locked(&self.state)
            .steps
            .push((label.to_owned(), signature));
    }

    /// Sends one of the run's own transactions, and records its signature.
    fn send(
        &self,
        label: &str,
        payer: &Keypair,
        others: &[&Keypair],
        instructions: &[solana_instruction::Instruction],
    ) -> Result<Landed, Fail> {
        match self.sender.send(payer, others, instructions) {
            Ok(landed) => {
                self.out.note_signed();
                self.record(label, landed.signature);
                self.lag.landed(landed.slot);
                self.out.say(format!(
                    "[creator] {label}: {} landed in slot {}",
                    landed.signature, landed.slot
                ));
                Ok(landed)
            }
            Err(SendFailure {
                fail,
                signature,
                outcome,
            }) => {
                if let Some(signature) = signature {
                    // A signature exists only once the transaction was signed.
                    self.out.note_signed();
                    let what = match outcome {
                        Outcome::Unknown => "outcome unknown",
                        Outcome::LandedWithError => "landed with an error",
                        Outcome::NeverLanded => "did not land",
                    };
                    self.record(&format!("{label} ({what})"), signature);
                }
                Err(at(label, fail))
            }
        }
    }

    /// The failure for an error of the SDK in `step`. The signatures it names are recorded, so
    /// that the run prints them: those of an unknown outcome, and the one of a transaction that
    /// landed with an error.
    fn sdk(&self, step: &str, error: &Error) -> Fail {
        match error {
            Error::OutcomeUnknown(unknown) => {
                for attempt in &unknown.attempts {
                    self.record(&format!("{step} (outcome unknown)"), attempt.signature);
                }
            }
            Error::TransactionFailed(failure) if failure.stage == FailureStage::Execution => {
                self.record(&format!("{step} (landed with an error)"), failure.signature);
            }
            _ => {}
        }
        at(step, from_sdk(error, &self.endpoint))
    }

    fn lamports(&self, address: &Address) -> Result<u64, Fail> {
        let accounts = self
            .sender
            .accounts(std::slice::from_ref(address), None)
            .map_err(failed)?;
        Ok(accounts
            .into_iter()
            .next()
            .flatten()
            .map_or(0, |account| account.lamports))
    }

    fn client(&self, key: &Keypair, store: Option<&Path>) -> Result<SudokuBountyClient, Fail> {
        let mut builder = SudokuBountyClient::builder()
            .transport(Arc::clone(&self.transport))
            .scheduler(self.run.host.scheduler())
            .wallet(Arc::new(key.insecure_clone()));
        for prover in commands::provers() {
            builder = builder.prover(prover);
        }
        if let Some(dir) = store {
            builder = builder.store(Arc::new(FileSolutionStore::new(dir)));
        }
        builder
            .build()
            .map_err(|error| from_sdk(&error, &self.endpoint))
    }

    fn options(&self, prefix: &str) -> ActionOptions {
        self.options_counting(prefix, None)
    }

    /// The options of an action; with `fees`, the fee of every version the SDK signs is added to
    /// it (`Progress::Signed`).
    fn options_counting(&self, prefix: &str, fees: Option<Arc<AtomicU64>>) -> ActionOptions {
        let show = commands::progress(self.out, &self.endpoint, prefix);
        let on_progress: ProgressCallback = match fees {
            None => show,
            Some(total) => Arc::new(move |report: &Progress| {
                if let Progress::Signed { fee_lamports, .. } = report {
                    total.fetch_add(*fee_lamports, Ordering::SeqCst);
                }
                show(report);
            }),
        };
        ActionOptions {
            on_progress: Some(on_progress),
            max_priority_fee_lamports: Some(self.cap),
            ..ActionOptions::default()
        }
    }

    /// Whether the run's scheme uploads its proofs.
    fn uploads(&self) -> bool {
        self.scheme
            .and_then(proof_scheme)
            .is_some_and(|scheme| scheme.uploaded)
    }

    /// The options of a solver's action in proof mode: as `options_counting`, and the transactions
    /// of its proof upload, which the result of `solve` does not name, are recorded as they land.
    fn solver_options(
        &self,
        name: &str,
        fees: Option<Arc<AtomicU64>>,
        steps: &Arc<Mutex<Uploading>>,
    ) -> ActionOptions {
        let mut options = self.options_counting(&format!("[{name}] "), fees);
        let (show, steps) = (options.on_progress.take(), Arc::clone(steps));
        options.on_progress = Some(Arc::new(move |report: &Progress| {
            locked(&steps).note(report);
            if let Some(show) = &show {
                show(report);
            }
        }));
        options
    }

    fn token_program(&self) -> Option<Address> {
        match self.asset {
            AssetArg::Sol => None,
            AssetArg::SplToken => Some(token::SPL_TOKEN),
            AssetArg::Token2022 => Some(token::TOKEN_2022),
        }
    }

    /// The rents of the accounts of the run, from the Rent sysvar.
    fn rents(&self) -> Result<Rents, Fail> {
        let sysvar = self
            .sender
            .accounts(&[token::RENT_SYSVAR], None)
            .map_err(|text| at("reading the rent", failed(text)))?
            .into_iter()
            .next()
            .flatten()
            .map(|account| account.data)
            .ok_or_else(|| failed("the Rent sysvar cannot be read from this endpoint"))?;
        let rent = |len: usize| token::rent_minimum(&sysvar, len).map_err(failed);
        let account_len = match self.token_program() {
            Some(program) if program == token::TOKEN_2022 => TOKEN_2022_ACCOUNT_LEN,
            _ => SPL_ACCOUNT_LEN,
        };
        Ok(Rents {
            empty: rent(0)?,
            bounty: rent(BOUNTY_LEN)?,
            submission: rent(SUBMISSION_LEN)?,
            winner_record: rent(WINNER_RECORD_LEN)?,
            proof_upload: rent(PROOF_UPLOAD_LEN)?,
            mint: rent(token::MINT_LEN)?,
            token_account: rent(account_len)?,
        })
    }

    /// What each solver is sent: the rent of a Submission and, for a token, of a token account,
    /// and the fees of three transactions (a commit, a reveal and a claim), each of which may
    /// land in up to `VERSIONS` versions. In proof mode: the rent of a winner record, of a token
    /// account for a token, and the fees of two transactions, a proof and the close of the
    /// record; for a proof that is uploaded also the rent of the largest upload and the fees of
    /// writing it.
    fn solver_amount(&self, rents: &Rents) -> u64 {
        let (own, transactions) = match self.scheme {
            None => (rents.submission, 3),
            Some(_) if self.uploads() => (
                rents.winner_record.saturating_add(rents.proof_upload),
                UPLOAD_TRANSACTIONS,
            ),
            Some(_) => (rents.winner_record, 2),
        };
        let rent = if self.token_program().is_some() {
            own.saturating_add(rents.token_account)
        } else {
            own
        };
        // The wallet keeps the rent-exempt minimum of an empty account after its last fee.
        rent.saturating_add(transactions * VERSIONS * FEE_OF_ONE_VERSION)
            .saturating_add(rents.empty)
    }

    /// What the creator needs: what the steps take from it.
    fn creator_needs(&self, rents: &Rents, solver_amount: u64) -> u64 {
        let mut needed = 2u64.saturating_mul(solver_amount);
        needed = needed.saturating_add(rents.bounty);
        // The creator's own account is left with at least the minimum of an empty one.
        needed = needed.saturating_add(rents.empty);
        // Two transactions of the SDK, a create and a close, and those of the run's own.
        needed = needed.saturating_add(2 * VERSIONS * FEE_OF_ONE_VERSION);
        needed = needed.saturating_add(OWN_FEES);
        if self.token_program().is_some() {
            // The mint, the creator's token account and the vault. The pool is minted.
            needed = needed
                .saturating_add(rents.mint)
                .saturating_add(rents.token_account)
                .saturating_add(rents.token_account);
        } else {
            needed = needed.saturating_add(WINNERS_U64 * SOL_PRIZE);
        }
        needed
    }

    // ---------------------------------------------------------------- the steps

    fn scenario(
        &self,
        a: &args::E2e,
        commit_for: Duration,
        layout_out: &mut Option<Layout>,
    ) -> Result<(), Fail> {
        let out = self.out;
        let creator = self.creator.pubkey();
        out.field("asset", asset_name(self.asset));
        out.field("creator", creator.to_string());

        // 1. The creator must hold enough, before anything is sent.
        let rents = self.rents()?;
        let solver_amount = self.solver_amount(&rents);
        let needed = self.creator_needs(&rents, solver_amount);
        let held = self.lamports(&creator)?;
        out.field("creator_balance", sol(held));
        if held < needed {
            return Err(failed(format!(
                "the creator holds {}, and this run needs {}: {} are missing. Send them to \
                 {creator} and run it again. Nothing was sent.",
                sol(held),
                sol(needed),
                sol(needed - held)
            )));
        }

        // 2. The directory and the solver wallets, on disk before they are sent anything.
        let layout = self.prepare(a)?;
        out.field("directory", layout.dir.display().to_string());
        let layout = layout_out.insert(layout);
        for solver in &layout.solvers {
            let name = solver.name.replace('-', "_");
            out.field(&name, solver.key.pubkey().to_string());
            out.field(
                &format!("{name}_key_file"),
                solver.key_path.display().to_string(),
            );
        }
        // What was said is written before SOL is sent anywhere.
        out.sync();
        let transfers: Vec<_> = layout
            .solvers
            .iter()
            .map(|s| system::transfer(&creator, &s.key.pubkey(), solver_amount))
            .collect();
        self.send("fund the solver wallets", &self.creator, &[], &transfers)?;
        let solver_addresses: Vec<Address> =
            layout.solvers.iter().map(|s| s.key.pubkey()).collect();

        // 3. The test mint.
        let mint = match self.token_program() {
            None => None,
            Some(program) => Some(self.set_up_mint(&program, rents.mint)?),
        };
        if let Some(mint) = &mint {
            out.field("mint", mint.to_string());
        }

        // 4. The bounty. Its id and address are shown before anything is signed.
        let client = self.client(&self.creator, None)?;
        let schedule = match self.scheme {
            None => Schedule::Relative {
                commit_for,
                reveal_for: REVEAL_FOR,
            },
            Some(scheme) => Schedule::ProofRelative {
                scheme,
                expires_in: EXPIRES_IN,
            },
        };
        let created = self.create(&client, mint.as_ref(), schedule)?;
        let bounty = created.bounty;
        let reveal_deadline = created.deadlines.reveal_deadline;

        if self.scheme.is_some() {
            return self.proof_steps(&client, bounty, layout, mint.as_ref(), held);
        }

        // 5. Both solvers commit, at the same time.
        let results = self.both(|i| {
            let solver = layout
                .solvers
                .get(i)
                .ok_or_else(|| failed("no such solver"))?;
            let step = format!("commit ({})", solver.name);
            let client = self.client(&solver.key, Some(&layout.store))?;
            let done = client
                .commit_with(
                    Commit::new(bounty, &SOLUTION),
                    &self.options(&format!("[{}] ", solver.name)),
                )
                .map_err(|error| self.sdk(&step, &error))?;
            if let Some(landed) = &done.transaction {
                self.record(&step, landed.signature);
                self.lag.landed(landed.slot);
            }
            locked(&self.state).committed[i] = true;
            Ok(())
        });
        first_failure(results)?;

        // 6. Both reveal, once reveals have opened, and are paid.
        let mut before = Vec::new();
        for address in &solver_addresses {
            before.push(self.lamports(address)?);
        }
        let results = self.both(|i| {
            let solver = layout
                .solvers
                .get(i)
                .ok_or_else(|| failed("no such solver"))?;
            let client = self.client(&solver.key, Some(&layout.store))?;
            let step = format!("reveal and claim ({})", solver.name);
            // The fees of every version signed in this step, landed or not.
            let signed_fees = Arc::new(AtomicU64::new(0));
            let counting = || {
                self.options_counting(
                    &format!("[{}] ", solver.name),
                    Some(Arc::clone(&signed_fees)),
                )
            };
            let result = client
                .reveal_with(Reveal::new(bounty), &counting())
                .map_err(|error| self.sdk(&step, &error))?;
            if let Some(landed) = &result.transaction {
                self.record(&step, landed.signature);
                self.lag.landed(landed.slot);
            }
            locked(&self.state).revealed[i] = true;
            let mut paid = result.claimed;
            // A claim that the reveal left due is made on its own, unless it opens only at the
            // reveal deadline: someone else's commit took a place before this solver's.
            let waits = matches!(result.claim_skipped, Some(ClaimSkipped::SeqNotBelowWinners));
            if !paid && result.claim_due && !waits {
                let step = format!("claim ({})", solver.name);
                let claimed = client
                    .claim_with(
                        sudoku_bounty_sdk::Claim {
                            bounty,
                            solver: None,
                        },
                        &counting(),
                    )
                    .map_err(|error| self.sdk(&step, &error))?;
                self.record(&step, claimed.transaction.signature);
                self.lag.landed(claimed.transaction.slot);
                paid = true;
            }
            if paid {
                locked(&self.state).paid[i] = true;
            }
            Ok(Revealed {
                fees: signed_fees.load(Ordering::SeqCst),
                paid,
            })
        });
        let revealed = first_failure(results)?;
        if revealed.iter().any(|r| !r.paid) {
            return Err(failed(format!(
                "someone else's commit took a place before a solver's, so a prize is not paid yet. \
                 The claims and the close are open from {}",
                utc(reveal_deadline)
            )));
        }

        // 7. Close the bounty, and check what is left.
        self.close_and_check(&client, bounty)?;
        for (i, address) in solver_addresses.iter().enumerate() {
            // The claim paid the prize and returned the Submission's rent, which the solver had
            // paid with its commit.
            let fee = revealed.get(i).map_or(0, |r| r.fees);
            let was = before.get(i).copied().unwrap_or(0);
            self.check_paid(i, address, mint.as_ref(), was, fee, rents.submission)?;
        }
        out.field("accounts_closed", "yes");
        out.field("prizes_paid", format!("{WINNERS}, one to each solver"));

        // 8. The SOL left in the solver wallets goes back to the creator.
        self.return_sol(layout, held)
    }

    /// Step 4: creates the bounty, with its id and address shown before anything is signed.
    fn create(
        &self,
        client: &SudokuBountyClient,
        mint: Option<&Address>,
        schedule: Schedule,
    ) -> Result<CreatedBounty, Fail> {
        let out = self.out;
        let creator = self.creator.pubkey();
        let id = commands::random_id().map_err(failed)?;
        let bounty = commands::bounty_address(&creator, id);
        out.field("id", id.to_string());
        out.field("bounty", bounty.to_string());
        out.say(format!(
            "id: {id}, bounty: {bounty}. If the create is interrupted, `status` tells whether the \
             bounty exists; the commands printed on a failure name it."
        ));
        out.sync();
        let prize = match mint {
            None => Prize::Sol {
                per_winner: SOL_PRIZE,
            },
            Some(mint) => Prize::Token {
                mint: *mint,
                per_winner: TOKEN_PRIZE,
            },
        };
        let board = Board::parse(BOARD).map_err(|e| from_sdk(&e, &self.endpoint))?;
        let created = client
            .create_bounty_with(
                CreateBounty {
                    board,
                    prize,
                    winners: WINNERS,
                    schedule,
                    id: Some(id),
                },
                &self.options("[creator] "),
            )
            .map_err(|error| {
                if matches!(error, Error::OutcomeUnknown(_)) {
                    let mut state = locked(&self.state);
                    state.bounty = Some(bounty);
                    state.create_unknown = true;
                }
                self.sdk("create the bounty", &error)
            })?;
        self.record("create the bounty", created.transaction.signature);
        self.lag.landed(created.transaction.slot);
        {
            let mut state = locked(&self.state);
            state.bounty = Some(created.bounty);
            state.commit_deadline = Some(created.deadlines.commit_deadline);
            state.reveal_deadline = Some(created.deadlines.reveal_deadline);
        }
        Ok(created)
    }

    /// The proof-mode steps after the create (spec 7.4, `--scheme`): both wallets solve at the
    /// same time, the creator closes the bounty, each wallet recovers its winner record, then steps
    /// 7 to 9. Nothing waits for a deadline: a wallet that loses its slot ends the run.
    fn proof_steps(
        &self,
        client: &SudokuBountyClient,
        bounty: Address,
        layout: &Layout,
        mint: Option<&Address>,
        held: u64,
    ) -> Result<(), Fail> {
        let out = self.out;
        let solver_addresses: Vec<Address> =
            layout.solvers.iter().map(|s| s.key.pubkey()).collect();
        let mut before = Vec::new();
        for address in &solver_addresses {
            before.push(self.lamports(address)?);
        }
        // The fees of every version each solver signs, landed or not.
        let fees: Vec<Arc<AtomicU64>> = (0..2).map(|_| Arc::new(AtomicU64::new(0))).collect();
        let counting = |i: usize, name: &str| {
            self.options_counting(&format!("[{name}] "), fees.get(i).map(Arc::clone))
        };

        // Both solve at the same time: each proves, submits and is paid.
        let results = self.both(|i| {
            let solver = layout
                .solvers
                .get(i)
                .ok_or_else(|| failed("no such solver"))?;
            let step = format!("solve ({})", solver.name);
            let client = self.client(&solver.key, Some(&layout.store))?;
            let uploading = Arc::new(Mutex::new(Uploading::default()));
            let options = self.solver_options(solver.name, fees.get(i).map(Arc::clone), &uploading);
            let done = client.solve_with(Solve::new(bounty, &SOLUTION), &options);
            for (what, signature) in std::mem::take(&mut locked(&uploading).landed) {
                self.record(&format!("{what} ({})", solver.name), signature);
            }
            let done = done.map_err(|error| self.sdk(&step, &error))?;
            let SolveResult::Proved(proved) = done else {
                return Err(failed(format!(
                    "{step}: the bounty is not in proof mode, so the SDK committed"
                )));
            };
            if let Some(landed) = &proved.transaction {
                self.record(&step, landed.signature);
                self.lag.landed(landed.slot);
            }
            out.field(
                &format!("{}_proving_time", solver.name.replace('-', "_")),
                commands::seconds(proved.proving_time),
            );
            locked(&self.state).solved[i] = true;
            Ok(())
        });
        first_failure(results)?;

        // The close: both prizes are paid, so it closes at once.
        self.close_and_check(client, bounty)?;

        // Each wallet recovers the rent of its winner record.
        let results = self.both(|i| {
            let solver = layout
                .solvers
                .get(i)
                .ok_or_else(|| failed("no such solver"))?;
            let step = format!("recover the winner record's rent ({})", solver.name);
            let client = self.client(&solver.key, Some(&layout.store))?;
            let done = client
                .recover_rent_with(&bounty, &counting(i, solver.name))
                .map_err(|error| self.sdk(&step, &error))?;
            self.record(&step, done.transaction.signature);
            self.lag.landed(done.transaction.slot);
            if done.account != RentAccount::WinnerRecord {
                return Err(failed(format!(
                    "{step}: the SDK closed another account, not the winner record"
                )));
            }
            locked(&self.state).recovered[i] = true;
            Ok(())
        });
        first_failure(results)?;

        // 7. What is left: each solver was paid one prize, and the record's rent came back.
        for (i, address) in solver_addresses.iter().enumerate() {
            let fee = fees.get(i).map_or(0, |f| f.load(Ordering::SeqCst));
            let was = before.get(i).copied().unwrap_or(0);
            self.check_paid(i, address, mint, was, fee, 0)?;
        }
        let records: Vec<Address> = solver_addresses
            .iter()
            .map(|solver| {
                Address::find_program_address(
                    &[b"winner", bounty.as_ref(), solver.as_ref()],
                    &sudoku_bounty_sdk::PROGRAM_ID,
                )
                .0
            })
            .collect();
        let left = self.sender.accounts(&records, None).map_err(failed)?;
        if left.iter().any(Option::is_some) {
            return Err(failed("a winner record is still there after its close"));
        }
        out.field("accounts_closed", "yes");
        out.field("prizes_paid", format!("{WINNERS}, one to each solver"));
        out.field("winner_records_closed", "yes");

        // 8. The SOL left in the solver wallets goes back to the creator.
        self.return_sol(layout, held)
    }

    /// Step 7's close: the bounty has paid every prize; it is closed, and its accounts are gone.
    fn close_and_check(&self, client: &SudokuBountyClient, bounty: Address) -> Result<(), Fail> {
        let status = client
            .status(&bounty)
            .map_err(|error| self.sdk("status before the close", &error))?;
        let vault = status.account.vault;
        if status.account.claimed != WINNERS {
            return Err(failed(format!(
                "the bounty has paid {} prizes, not {WINNERS}",
                status.account.claimed
            )));
        }
        let closed = client
            .close_bounty_with(&bounty, &self.options("[creator] "))
            .map_err(|error| self.sdk("close the bounty", &error))?;
        self.record("close the bounty", closed.transaction.signature);
        self.lag.landed(closed.transaction.slot);
        if !closed.closed {
            return Err(failed(format!(
                "the bounty is not closed: {} winners are unpaid",
                closed.unpaid_winners
            )));
        }
        locked(&self.state).closed = true;
        let mut gone = vec![bounty];
        gone.extend(vault);
        let left = self.sender.accounts(&gone, None).map_err(failed)?;
        if left.iter().any(Option::is_some) {
            return Err(failed(
                "the bounty's accounts are still there after the close",
            ));
        }
        Ok(())
    }

    /// Step 7's check of one solver: for a token, its token account holds one prize; for SOL, its
    /// balance grew by one prize and `rent_back`, less `fee`.
    fn check_paid(
        &self,
        i: usize,
        address: &Address,
        mint: Option<&Address>,
        was: u64,
        fee: u64,
        rent_back: u64,
    ) -> Result<(), Fail> {
        match (mint, self.token_program()) {
            (Some(mint), Some(program)) => {
                let account = token::associated_token_account(address, mint, &program);
                let balance = self
                    .sender
                    .accounts(&[account], None)
                    .map_err(failed)?
                    .into_iter()
                    .next()
                    .flatten()
                    .and_then(|a| token::token_balance(&a.data));
                if balance != Some(TOKEN_PRIZE) {
                    return Err(failed(format!(
                        "solver {} does not hold exactly one prize of tokens",
                        i + 1
                    )));
                }
            }
            _ => {
                let after = self.lamports(address)?;
                // Fees are all that left. The fees are those of every version signed, not of the
                // one that landed: a transaction that landed with an error, or a version signed
                // again, paid its fee too, and each version pays at most once, so the sum is exact
                // when each was signed once and an upper bound otherwise. At least, since anyone
                // can send SOL to the wallet.
                let expected = was.saturating_add(SOL_PRIZE).saturating_add(rent_back);
                if after.saturating_add(fee) < expected {
                    return Err(failed(format!(
                        "solver {} was not paid one prize of {}",
                        i + 1,
                        sol(SOL_PRIZE)
                    )));
                }
            }
        }
        Ok(())
    }

    /// Step 8: the SOL left in the solver wallets goes back to the creator.
    fn return_sol(&self, layout: &Layout, held: u64) -> Result<(), Fail> {
        let creator = self.creator.pubkey();
        let mut keys: Vec<&Keypair> = Vec::new();
        let mut returns = Vec::new();
        for solver in &layout.solvers {
            let left = self.lamports(&solver.key.pubkey())?;
            if left > 0 {
                returns.push(system::transfer(&solver.key.pubkey(), &creator, left));
                keys.push(&solver.key);
            }
        }
        if !returns.is_empty() {
            self.send(
                "return the solvers' SOL to the creator",
                &self.creator,
                &keys,
                &returns,
            )?;
        }
        if let Ok(end) = self.lamports(&creator) {
            self.out
                .field("creator_spent", sol(held.saturating_sub(end)));
        }
        Ok(())
    }

    /// Makes the directory, the solver wallets and the solution file, and makes them durable.
    fn prepare(&self, a: &args::E2e) -> Result<Layout, Fail> {
        let parent = match &a.dir {
            Some(dir) => dir.clone(),
            None => self
                .run
                .host
                .home_dir()
                .map(|home| home.join(".sudoku-bounty").join("e2e"))
                .ok_or_else(|| usage("there is no home directory: give a directory with --dir"))?,
        };
        create_private_dirs(&parent).map_err(failed)?;
        let name = asset_name(self.asset);
        let mut dir = None;
        for n in 1..=9_999u32 {
            let candidate = parent.join(format!("{name}-{n}"));
            if create_private_dir(&candidate).map_err(failed)? {
                dir = Some(candidate);
                break;
            }
        }
        let dir = dir.ok_or_else(|| failed("every directory name of this run is taken"))?;
        // The same directory `--store <dir>` names in the commands that finish the run.
        let store = commands::store_path(&dir, &self.genesis)?;
        let solution = dir.join("solution.txt");
        let mut solvers = Vec::new();
        for name in ["solver-a", "solver-b"] {
            let key = Keypair::new();
            let key_path = dir.join(format!("{name}.json"));
            write_new_key(&key_path, &key).map_err(failed)?;
            solvers.push(Solver {
                name,
                key,
                key_path,
            });
        }
        write_private_text(&solution, SOLUTION_TEXT).map_err(failed)?;
        // The entries of the directory and of its parent are durable before SOL is sent.
        sync_dir(&dir).map_err(failed)?;
        sync_dir(&parent).map_err(failed)?;
        Ok(Layout {
            store_base: dir.clone(),
            dir,
            store,
            solution,
            solvers,
        })
    }

    /// Creates the mint, the creator's token account and the pool in it, in one transaction.
    fn set_up_mint(&self, program: &Address, rent: u64) -> Result<Address, Fail> {
        let creator = self.creator.pubkey();
        let mint_key = Keypair::new();
        let mint = mint_key.pubkey();
        let space = u64::try_from(token::MINT_LEN).map_err(|_| failed("the mint is too large"))?;
        let (account, create_account) =
            token::create_associated_token_account_idempotent(&creator, &creator, &mint, program);
        let pool = WINNERS_U64 * TOKEN_PRIZE;
        let instructions = [
            system::create_account(&creator, &mint, rent, space, program),
            token::initialize_mint2(program, &mint, DECIMALS, &creator),
            create_account,
            token::mint_to(program, &mint, &account, &creator, pool),
        ];
        self.send(
            "create the test mint and its tokens",
            &self.creator,
            &[&mint_key],
            &instructions,
        )?;
        Ok(mint)
    }

    /// Runs `work` for each solver, on two threads at the same time. Both finish before the
    /// results are returned. A thread that cannot be started, or that panics, is a failure of its
    /// solver alone; a panic leaves the outcome of its transaction unknown.
    fn both<T: Send>(
        &self,
        work: impl Fn(usize) -> Result<T, Fail> + Sync,
    ) -> Vec<Result<T, Fail>> {
        thread::scope(|scope| {
            let work = &work;
            let handles: Vec<_> = (0..2)
                .map(|i| {
                    thread::Builder::new()
                        .name(format!("e2e-solver-{i}"))
                        .spawn_scoped(scope, move || work(i))
                })
                .collect();
            handles
                .into_iter()
                .map(|handle| match handle {
                    Ok(handle) => handle.join().unwrap_or_else(|_| {
                        Err(Fail::Unknown(
                            "a solver's thread ended unexpectedly; the outcome of its transaction \
                             is unknown"
                                .into(),
                        ))
                    }),
                    Err(_) => Err(failed("cannot start a thread for a solver")),
                })
                .collect()
        })
    }

    // ------------------------------------------------------------- the ending

    /// Prints the signatures, and when the run stopped, what is needed to finish it by hand.
    fn finish(
        &self,
        result: Result<(), Fail>,
        genesis: &str,
        layout: Option<&Layout>,
    ) -> Result<(), Fail> {
        let out = self.out;
        let state = locked(&self.state);
        let explorer = genesis == DEVNET_GENESIS;
        for (label, signature) in &state.steps {
            out.field("step", label);
            out.field("signature", signature.to_string());
            if explorer {
                out.field(
                    "link",
                    format!("https://explorer.solana.com/tx/{signature}?cluster=devnet"),
                );
            }
        }
        match result {
            Ok(()) => {
                out.field("result", "passed");
                Ok(())
            }
            Err(fail) => {
                out.field("result", "failed");
                let hints = layout.map(|layout| self.hints(&state, layout));
                Err(match hints {
                    Some(hints) => {
                        let with = |text: String| format!("{text}\n{hints}");
                        match fail {
                            Fail::Usage(text) => Fail::Usage(with(text)),
                            Fail::Failed(text) => Fail::Failed(with(text)),
                            Fail::Unknown(text) => Fail::Unknown(with(text)),
                        }
                    }
                    None => fail,
                })
            }
        }
    }

    /// The chain's clock, read once: the hints are printed when reads may be failing.
    fn chain_now(&self) -> Option<i64> {
        let read = self
            .transport
            .get_accounts(
                &[token::CLOCK_SYSVAR],
                ReadOptions {
                    commitment: Commitment::Confirmed,
                    min_context_slot: None,
                },
            )
            .ok()?;
        let data = read.value.into_iter().next().flatten()?.data;
        // The Clock sysvar: slot, epoch start time, epoch and leader schedule epoch (8 bytes
        // each), then the unix time.
        Some(i64::from_le_bytes(data.get(32..40)?.try_into().ok()?))
    }

    /// What finishes the run by hand, as lines to run, with the comments on lines of their own.
    fn hints(&self, state: &State, layout: &Layout) -> String {
        let mut lines: Vec<String> = Vec::new();
        let url = self.endpoint.option();
        // The directory is printed as `directory` already. Its path is repeated only when it holds
        // nothing a shell acts on.
        let directory = layout.dir.display().to_string();
        let plain = !directory.is_empty()
            && directory
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-'));
        lines.push(if plain {
            format!("# The run stopped. Its directory is {directory}")
        } else {
            "# The run stopped. Its directory is the one printed as directory.".to_owned()
        });
        if let Some(bounty) = state.bounty {
            if state.create_unknown {
                lines.push(
                    "# The outcome of the create is unknown. First find out whether the bounty exists."
                        .to_owned(),
                );
                lines.push(format!("sudoku-bounty status {bounty}{url}"));
                lines.push(
                    "# If it does not exist, nothing was deposited and the commands below fail: only the SOL in the solver wallets is to be returned."
                        .to_owned(),
                );
            }
            lines.push(format!(
                "# To finish the run, run what is still to do. The bounty is {bounty}."
            ));
            if self.scheme.is_some() {
                self.proof_hints(state, layout, bounty, &mut lines);
            } else {
                self.commit_reveal_hints(state, layout, bounty, &mut lines);
            }
        } else {
            lines.push("# No bounty was created.".to_owned());
        }
        if self.uploads() {
            self.upload_hints(state, layout, &mut lines);
        }
        lines.push(
            "# The SOL left in the solver wallets goes back with the Solana CLI, which reads nothing from its configuration here:"
                .to_owned(),
        );
        let solana_url = self.endpoint.solana_option();
        for solver in &layout.solvers {
            let key = quote(&solver.key_path.display().to_string());
            lines.push(format!(
                "solana transfer{solana_url} --from {key} --fee-payer {key} --keypair {key} {} ALL",
                self.creator.pubkey()
            ));
        }
        // Only a command is a line that does not start with `#`: a shell that does not know
        // comments says only that it does not know the command `#`, so a comment holds no
        // character a shell acts on.
        lines
            .iter()
            .map(|line| {
                if line.starts_with('#') {
                    comment_safe(line)
                } else {
                    line.clone()
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// The commands left of a proof-mode run: the proofs not accepted yet, the close, and the
    /// recovery of the winner records.
    fn proof_hints(
        &self,
        state: &State,
        layout: &Layout,
        bounty: Address,
        lines: &mut Vec<String>,
    ) {
        let url = self.endpoint.option();
        let cap = format!(" --max-priority-fee {FEE_CAP}");
        let store = quote(&layout.store_base.display().to_string());
        let creator = quote(&self.creator_path.display().to_string());
        let solution = quote(&layout.solution.display().to_string());
        let now = self.chain_now();
        for (i, solver) in layout.solvers.iter().enumerate() {
            if state.solved[i] {
                continue;
            }
            let key = quote(&solver.key_path.display().to_string());
            if state.create_unknown {
                lines.push(format!(
                    "# {} has not solved. Read the expiry in status. A solve is printed only when the create is known.",
                    solver.name
                ));
                continue;
            }
            match (state.reveal_deadline, now) {
                (Some(expiry), Some(now)) if now >= expiry => lines.push(format!(
                    "# {} cannot solve any more: the bounty expired at {}.",
                    solver.name,
                    utc(expiry)
                )),
                (expiry, _) => {
                    match expiry {
                        Some(expiry) => lines.push(format!(
                            "# The bounty takes proofs until {}, while a slot is free.",
                            utc(expiry)
                        )),
                        None => lines.push(
                            "# The bounty takes proofs until its expiry, while a slot is free: see status."
                                .to_owned(),
                        ),
                    }
                    lines.push(format!(
                        "sudoku-bounty solve {bounty} --keypair {key} --solution {solution} --store {store}{cap}{url}"
                    ));
                }
            }
        }
        if !state.closed {
            match state.reveal_deadline {
                Some(expiry) => lines.push(format!(
                    "# The close is open once both prizes are paid, or from the expiry, {}.",
                    utc(expiry)
                )),
                None => lines.push(
                    "# The close is open once both prizes are paid, or from the expiry: status shows it as expiry."
                        .to_owned(),
                ),
            }
            lines.push(format!(
                "sudoku-bounty close {bounty} --keypair {creator} --store {store}{cap}{url}"
            ));
        }
        let winners: Vec<usize> = (0..2)
            .filter(|i| !state.recovered[*i] && (state.solved[*i] || !state.closed))
            .collect();
        if !winners.is_empty() {
            lines.push(
                "# Once the bounty is closed, each winner gets the rent of its winner record back:"
                    .to_owned(),
            );
            for i in winners {
                if let Some(solver) = layout.solvers.get(i) {
                    let key = quote(&solver.key_path.display().to_string());
                    lines.push(format!(
                        "sudoku-bounty recover-rent {bounty} --keypair {key} --store {store}{cap}{url}"
                    ));
                }
            }
        }
    }

    /// For a solver whose proof was not accepted: the close of an upload that its `solve` left.
    fn upload_hints(&self, state: &State, layout: &Layout, lines: &mut Vec<String>) {
        let Some(bounty) = state.bounty else {
            return;
        };
        let url = self.endpoint.option();
        let cap = format!(" --max-priority-fee {FEE_CAP}");
        let store = quote(&layout.store_base.display().to_string());
        for (i, solver) in layout.solvers.iter().enumerate() {
            if state.solved[i] {
                continue;
            }
            let key = quote(&solver.key_path.display().to_string());
            lines.push(format!(
                "# If {} does not solve, this returns the rent of a proof upload that it left, and fails when there is none. Run it only once no signature above can land any more: before that it can make a submission that is on its way fail.",
                solver.name
            ));
            lines.push(format!(
                "sudoku-bounty recover-rent {bounty} --keypair {key} --store {store}{cap}{url}"
            ));
        }
    }

    /// The commands left of a commit-reveal run: the commits, the reveals, the claims and the
    /// close.
    fn commit_reveal_hints(
        &self,
        state: &State,
        layout: &Layout,
        bounty: Address,
        lines: &mut Vec<String>,
    ) {
        let url = self.endpoint.option();
        let cap = format!(" --max-priority-fee {FEE_CAP}");
        let store = quote(&layout.store_base.display().to_string());
        let creator = quote(&self.creator_path.display().to_string());
        let solution = quote(&layout.solution.display().to_string());
        let now = self.chain_now();
        let mut may_reveal = [false; 2];
        for (i, solver) in layout.solvers.iter().enumerate() {
            may_reveal[i] = state.committed[i];
            if state.committed[i] {
                continue;
            }
            let key = quote(&solver.key_path.display().to_string());
            if state.create_unknown {
                // The window of the commits is not known, and may close before `status` is
                // read: no commit is printed that could be refused.
                lines.push(format!(
                    "# {} has not committed. Read the commit deadline in status. A commit is printed only when the create is known.",
                    solver.name
                ));
                continue;
            }
            match (state.commit_deadline, now) {
                (Some(deadline), Some(now)) if now >= deadline => lines.push(format!(
                    "# {} cannot commit any more: commits closed at {}.",
                    solver.name,
                    utc(deadline)
                )),
                (deadline, _) => {
                    if let Some(deadline) = deadline {
                        lines.push(format!("# Commits are open until {}.", utc(deadline)));
                    } else {
                        lines.push(
                            "# Commits are open only until the commit deadline: see status."
                                .to_owned(),
                        );
                    }
                    lines.push(format!(
                        "sudoku-bounty commit {bounty} --keypair {key} --solution {solution} --store {store}{cap}{url}"
                    ));
                    may_reveal[i] = true;
                }
            }
        }
        for (i, solver) in layout.solvers.iter().enumerate() {
            if state.revealed[i] || !may_reveal[i] {
                continue;
            }
            let key = quote(&solver.key_path.display().to_string());
            lines.push(format!(
                "sudoku-bounty reveal {bounty} --keypair {key} --store {store}{cap}{url}"
            ));
        }
        let unpaid: Vec<usize> = (0..2)
            .filter(|i| state.revealed[*i] && !state.paid[*i])
            .collect();
        if !unpaid.is_empty() {
            match state.reveal_deadline {
                Some(deadline) => lines.push(format!(
                    "# Claims of places past the winners are open from {}.",
                    utc(deadline)
                )),
                None => lines.push(
                    "# Claims of places past the winners, and the close, open at the reveal deadline: see status."
                        .to_owned(),
                ),
            }
            for i in unpaid {
                if let Some(solver) = layout.solvers.get(i) {
                    let key = quote(&solver.key_path.display().to_string());
                    lines.push(format!(
                        "sudoku-bounty claim {bounty} --keypair {key} --store {store}{cap}{url}"
                    ));
                }
            }
        }
        if !state.closed {
            match state.reveal_deadline {
                Some(deadline) => lines.push(format!("# The close opens at {}.", utc(deadline))),
                None => lines.push(
                    "# The close opens at the reveal deadline. status shows it as reveal_deadline."
                        .to_owned(),
                ),
            }
            lines.push(
                "# A reveal that leaves its claim due needs a claim once claims are open: status lists the unpaid winners."
                    .to_owned(),
            );
            lines.push(format!(
                "sudoku-bounty close {bounty} --keypair {creator} --store {store}{cap}{url}"
            ));
        }
    }
}

/// A comment line with nothing in it that a shell acts on: letters, digits, spaces and `. , : - _ /`
/// stay, quotes and backticks go, and anything else becomes a space.
fn comment_safe(line: &str) -> String {
    line.chars()
        .filter(|c| !matches!(c, '\'' | '"' | '`'))
        .map(|c| {
            if c.is_ascii_alphanumeric()
                || matches!(c, ' ' | '.' | ',' | ':' | '-' | '_' | '/')
                || c == '#'
            {
                c
            } else {
                ' '
            }
        })
        .collect()
}

/// The values of the two threads, or the first failure.
fn first_failure<T>(results: Vec<Result<T, Fail>>) -> Result<Vec<T>, Fail> {
    let mut values = Vec::new();
    let mut first = None;
    for result in results {
        match result {
            Ok(value) => values.push(value),
            Err(fail) => {
                // A failure whose outcome is unknown outranks one that is not (exit code 3).
                match (&first, &fail) {
                    (None, _) => first = Some(fail),
                    (Some(Fail::Unknown(_)), _) => {}
                    (Some(_), Fail::Unknown(_)) => first = Some(fail),
                    _ => {}
                }
            }
        }
    }
    match first {
        Some(fail) => Err(fail),
        None => Ok(values),
    }
}

/// Writes a new file nobody else can read, never over a file.
fn write_private_text(path: &Path, text: &str) -> Result<(), String> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(path)
        .map_err(|error| format!("cannot create {}: {}", path.display(), error.kind()))?;
    file.write_all(text.as_bytes())
        .and_then(|()| file.sync_all())
        .map_err(|error| format!("cannot write {}: {}", path.display(), error.kind()))
}
