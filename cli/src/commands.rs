//! The subcommands, except `e2e` (spec 7.4, 7.5). Each reads its arguments, makes sure the
//! endpoint is not mainnet-beta before it signs, calls the SDK and prints the result.

use std::collections::HashSet;
use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use clap::error::ErrorKind;
use clap::Parser;
use solana_address::Address;
use solana_keypair::Keypair;
use solana_signer::Signer;
use sudoku_bounty_sdk::{
    proof_scheme, split_prize, AbortSignal, Aborted, ActionOptions, AdmissionMode, ArkworksGroth16,
    AssetDescription, AssetKind, Board, BountyFilter, BountyPhase, BountyStatus,
    Claim as ClaimInput, ClaimSkipped, Commit as CommitInput, CommitResult, Commitment,
    CreateBounty, CreatorAction, Error, FileSolutionStore, Landed, Plonky3Stark, Prize, Progress,
    ProgressCallback, ProofOutcome, ProofResult, RentAccount, Replace, Request,
    Reveal as RevealInput, RevealOutcome, Schedule, Scheduler, SolutionFilter, SolutionProver,
    Solve as SolveInput, SolveResult, SolverAction, SolverOutcome, StatusOptions, StoreKind,
    SudokuBountyClient, TransactionLabel, Waited,
};

use crate::args::{self, Cli, Command, ModeArg, PhaseArg, Signing, Store};
use crate::cluster::{self, Endpoint, MAINNET_GENESIS};
use crate::fail::{failed, from_sdk, usage, Fail};
use crate::keys::read_key;
use crate::output::Out;
use crate::values::{
    hex, parse_address, parse_amount, parse_commitment, parse_duration, sol, utc, Units,
    SOL_DECIMALS,
};
use crate::{e2e, Host};

/// The largest solution file read.
const SOLUTION_LIMIT: u64 = 1 << 20;

/// What every subcommand has at hand.
pub struct Run<'a> {
    /// The network, the clock and the environment.
    pub host: &'a dyn Host,
    /// The output streams.
    pub out: &'a Out,
    /// `--url` as given.
    pub url: Option<String>,
}

/// Runs one command line, and returns the exit code.
pub fn execute(args: &[OsString], host: &dyn Host, input: &mut dyn Read, out: &Out) -> u8 {
    let cli = match Cli::try_parse_from(args) {
        Ok(cli) => cli,
        Err(error) => return clap_exit(&error, args, out),
    };
    // Every failure text is reduced to the endpoint's host, whatever produced it.
    let known = cluster::resolve(cli.url.as_deref(), host.rpc_url()).ok();
    let run = Run {
        host,
        out,
        url: cli.url,
    };
    let result = match cli.command {
        Command::Create(a) => create(&run, a),
        Command::Commit(a) => commit(&run, input, a),
        Command::Solve(a) => solve(&run, input, a),
        Command::Reveal(a) => reveal(&run, input, a),
        Command::Claim(a) => claim(&run, a),
        Command::Close(a) => close(&run, a),
        Command::RecoverRent(a) => recover_rent(&run, a),
        Command::Status(a) => status(&run, a),
        Command::List(a) => list(&run, a),
        Command::Prune(a) => prune(&run, a),
        Command::E2e(a) => e2e::run(&run, a),
    };
    match result {
        Ok(()) => 0,
        Err(fail) => {
            let fail = match &known {
                Some(endpoint) => {
                    let text = endpoint.scrub(fail.message());
                    match fail {
                        Fail::Usage(_) => Fail::Usage(text),
                        Fail::Failed(_) => Fail::Failed(text),
                        Fail::Unknown(_) => Fail::Unknown(text),
                    }
                }
                None => fail,
            };
            report(out, &fail);
            fail.code()
        }
    }
}

/// Prints a failure on the standard error.
pub fn report(out: &Out, fail: &Fail) {
    let mut lines = fail.message().lines();
    if let Some(first) = lines.next() {
        out.say(format!("error: {first}"));
    }
    for line in lines {
        out.say(line);
    }
}

/// Words of the command line that are not values: they stay in the text of an error.
const KEPT_WORDS: &[&str] = &[
    "create",
    "commit",
    "solve",
    "reveal",
    "claim",
    "close",
    "recover-rent",
    "status",
    "list",
    "prune",
    "e2e",
    "devnet",
    "localhost",
    "spl-token",
    "token-2022",
    "settlement",
    "open",
    "proof",
    "commit-reveal",
    "sudoku-bounty",
];

/// Help and the version are results; any other error of the arguments is a usage error. The text
/// of an error can repeat an argument, so an address in one is replaced by its host.
fn clap_exit(error: &clap::Error, args: &[OsString], out: &Out) -> u8 {
    match error.kind() {
        ErrorKind::DisplayHelp | ErrorKind::DisplayVersion => {
            out.text(&error.to_string());
            0
        }
        _ => {
            let mut text = error.to_string();
            // The text of an error repeats the arguments it refuses, and a stray one can be a
            // solution: any value of four characters or more is left out, and an address is
            // reduced to its host.
            let mut values: Vec<String> = Vec::new();
            for arg in args.iter().skip(1) {
                let arg = arg.to_string_lossy().into_owned();
                if let Some((_, value)) = arg.split_once('=').filter(|_| arg.starts_with("--")) {
                    values.push(value.to_owned());
                }
                if !arg.starts_with('-') {
                    values.push(arg);
                }
            }
            values.retain(|v| v.chars().count() >= 4 && !KEPT_WORDS.contains(&v.as_str()));
            values.sort_by_key(|v| std::cmp::Reverse(v.len()));
            for value in values {
                let shown = if value.contains("://") {
                    cluster::host_of(&value).unwrap_or_else(|| "<address>".into())
                } else {
                    "<value>".into()
                };
                text = text.replace(&value, &shown);
            }
            out.say_lines(text.trim_end());
            2
        }
    }
}

// ------------------------------------------------------------------ shared steps

/// The endpoint of this run.
pub fn endpoint(run: &Run<'_>) -> Result<Endpoint, Fail> {
    cluster::resolve(run.url.as_deref(), run.host.rpc_url())
        .map_err(|text| usage(format!("--url: {text}")))
}

/// Reads the endpoint's genesis hash. A hash that cannot be read is a failure.
pub fn genesis(run: &Run<'_>, endpoint: &Endpoint) -> Result<String, Fail> {
    let hash = run.host.genesis_hash(&endpoint.url).map_err(|text| {
        failed(format!(
            "cannot read the genesis hash of {}, so nothing is signed or deleted: {}",
            endpoint.shown,
            endpoint.scrub_line(&text)
        ))
    })?;
    let hash = hash.trim().to_owned();
    // A genesis hash is 32 bytes in base58. Anything else is not an answer to trust.
    if Address::from_str(&hash).is_err() {
        return Err(failed(format!(
            "the answer of {} is not a genesis hash, so nothing is signed or deleted",
            endpoint.shown
        )));
    }
    Ok(hash)
}

/// Reads the endpoint's genesis hash, and refuses mainnet-beta's, for a command that signs or
/// deletes. A hash that cannot be read is a failure too.
pub fn guard(run: &Run<'_>, endpoint: &Endpoint) -> Result<String, Fail> {
    let hash = genesis(run, endpoint)?;
    if hash == MAINNET_GENESIS {
        return Err(failed(format!(
            "{} is mainnet-beta, and the program is not ready for it: nothing is signed or deleted",
            endpoint.shown
        )));
    }
    Ok(hash)
}

/// Reads a key file.
pub fn key(path: &Path) -> Result<Keypair, Fail> {
    read_key(path).map_err(usage)
}

/// The directory of the stored solutions: `<genesis hash>/solutions` under the directory given
/// with `--store`, or under `~/.sudoku-bounty`, so that a `prune` on one cluster never deletes
/// what another still needs.
fn store_dir(run: &Run<'_>, store: &Store, genesis: &str) -> Result<PathBuf, Fail> {
    let base = match &store.store {
        Some(dir) => dir.clone(),
        None => run
            .host
            .home_dir()
            .map(|home| home.join(".sudoku-bounty"))
            .ok_or_else(|| usage("there is no home directory: give the directory with --store"))?,
    };
    store_path(&base, genesis)
}

/// `<base>/<genesis hash>/solutions`: one directory of solutions for each cluster.
pub fn store_path(base: &Path, genesis: &str) -> Result<PathBuf, Fail> {
    if genesis.is_empty() || !genesis.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(failed(
            "the endpoint's genesis hash is not usable as a directory name",
        ));
    }
    Ok(base.join(genesis).join("solutions"))
}

/// How long `commit` waits for the mint's authorities (spec 7.4, "Creating"), and a `solve` for what
/// is left of its upload.
const PROBE_TIME: Duration = Duration::from_secs(10);

/// A scheduler that lets the waiting of one client add up to a total and no more: what it waits
/// for a request and what it sleeps is taken from the time left, and with none left a wait only
/// sees an answer that is there already, and a sleep returns at once. A read of the SDK that
/// finds no time left ends on its own: a request that timed out adds more than the read budget,
/// so the read is not repeated.
struct Bounded {
    inner: Arc<dyn Scheduler>,
    left: Mutex<Duration>,
}

impl Bounded {
    fn new(inner: Arc<dyn Scheduler>, total: Duration) -> Self {
        Self {
            inner,
            left: Mutex::new(total),
        }
    }

    fn left(&self) -> Duration {
        *self.left.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn spend(&self, time: Duration) {
        let mut left = self.left.lock().unwrap_or_else(PoisonError::into_inner);
        *left = left.saturating_sub(time);
    }
}

impl Scheduler for Bounded {
    fn sleep(&self, duration: Duration, abort: &AbortSignal) -> Result<(), Aborted> {
        let time = duration.min(self.left());
        self.spend(time);
        self.inner.sleep(time, abort)
    }

    fn wait(&self, request: &Request, limit: Duration, abort: &AbortSignal) -> Waited {
        let time = limit.min(self.left());
        let start = Instant::now();
        let waited = self.inner.wait(request, time, abort);
        // A request that timed out used all the time it was given; one that answered used what it
        // took, so that slow answers count too.
        self.spend(match waited {
            Waited::TimedOut => time,
            _ => start.elapsed(),
        });
        waited
    }

    fn spawn(&self, task: Box<dyn FnOnce() + Send>) {
        self.inner.spawn(task);
    }
}

/// Said when the authorities of the mint could not be read.
const AUTHORITIES_UNKNOWN: &str =
    "warning: the mint's freeze and close authorities could not be read, so they are not known";

/// Names the freeze and close authority of a mint when it has them, on standard error.
fn say_authorities(out: &Out, mint: &AssetDescription) {
    if let Some(authority) = mint.freeze_authority {
        out.say(format!(
            "warning: the mint has a freeze authority, {authority}, which can freeze the vault \
             or a winner's token account"
        ));
    }
    if let Some(authority) = mint.close_authority {
        out.say(format!(
            "warning: the mint has a close authority, {authority}"
        ));
    }
}

/// The provers this CLI carries: those of schemes 1 and 5 (spec 15.2, "Rust SDK").
pub fn provers() -> Vec<Arc<dyn SolutionProver>> {
    vec![
        Arc::new(ArkworksGroth16::new()),
        Arc::new(Plonky3Stark::new()),
    ]
}

/// Whether this CLI proves the scheme for boards of this box side.
pub fn can_prove(scheme: u16, box_side: u8) -> bool {
    provers()
        .iter()
        .any(|prover| prover.scheme() == scheme && prover.supports(box_side))
}

/// A client on the endpoint, over the host's network and clock.
pub fn client(
    run: &Run<'_>,
    endpoint: &Endpoint,
    wallet: Option<Keypair>,
    store: Option<PathBuf>,
) -> Result<SudokuBountyClient, Fail> {
    let mut builder = SudokuBountyClient::builder()
        .transport(run.host.transport(&endpoint.url))
        .scheduler(run.host.scheduler());
    for prover in provers() {
        builder = builder.prover(prover);
    }
    if let Some(wallet) = wallet {
        builder = builder.wallet(Arc::new(wallet));
    }
    if let Some(dir) = store {
        builder = builder.store(Arc::new(FileSolutionStore::new(dir)));
    }
    builder.build().map_err(|error| from_sdk(&error, endpoint))
}

/// The progress of a transaction, on the standard error, each report in one piece. The parts of a
/// proof that is uploaded are about 50 transactions: of each, its signature and a failure are
/// shown, and how many parts are written.
pub fn progress(out: &Out, endpoint: &Endpoint, prefix: &str) -> ProgressCallback {
    let (out, endpoint, prefix) = (out.clone(), endpoint.clone(), prefix.to_owned());
    let parts: Mutex<HashSet<u64>> = Mutex::new(HashSet::new());
    Arc::new(move |report: &Progress| {
        match report {
            Progress::Signed {
                transaction, label, ..
            } => {
                out.note_signed();
                if *label == TransactionLabel::WriteProofUpload {
                    parts
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .insert(*transaction);
                }
            }
            Progress::Sent { transaction, .. }
            | Progress::Resent { transaction, .. }
            | Progress::Reached { transaction, .. }
                if parts
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .contains(transaction) =>
            {
                return
            }
            _ => {}
        }
        let text = match report {
            Progress::Signed {
                signature,
                signing,
                fee_lamports,
                capped,
                ..
            } => format!(
                "signed {signature} (signing {signing}, fee {}{})",
                sol(*fee_lamports),
                if *capped {
                    ", priority fee at the cap"
                } else {
                    ""
                }
            ),
            Progress::Sent { signature, .. } => format!("sent {signature}"),
            Progress::Resent {
                signature, resend, ..
            } => format!("resent {signature} ({resend})"),
            Progress::Reached {
                signature,
                commitment,
                slot,
                ..
            } => format!(
                "{signature} {} in slot {slot}",
                commitment_name(*commitment)
            ),
            Progress::Expired { signature, .. } => {
                format!("{signature} expired; it can no longer land")
            }
            Progress::Failed { message, .. } => format!("failed: {message}"),
            Progress::ProvingStarted { scheme, box_side } => {
                format!("proving with scheme {scheme} for a board of box side {box_side}")
            }
            Progress::Proved {
                duration,
                proof_len,
                ..
            } => format!(
                "proved in {}; the proof is {proof_len} bytes",
                seconds(*duration)
            ),
            Progress::Uploaded { written, parts } => {
                format!("the upload holds {written} of the proof's {parts} parts")
            }
            _ => return,
        };
        out.say(format!("{prefix}{}", endpoint.scrub(&text)));
    })
}

/// A duration in seconds, to the millisecond.
pub fn seconds(duration: Duration) -> String {
    format!("{:.3}s", duration.as_secs_f64())
}

fn commitment_name(level: Commitment) -> &'static str {
    match level {
        Commitment::Processed => "processed",
        Commitment::Confirmed => "confirmed",
        Commitment::Finalized => "finalized",
    }
}

/// The options of an action.
pub fn options(out: &Out, endpoint: &Endpoint, signing: &Signing, prefix: &str) -> ActionOptions {
    ActionOptions {
        on_progress: Some(progress(out, endpoint, prefix)),
        max_priority_fee_lamports: signing.max_priority_fee,
        ..ActionOptions::default()
    }
}

/// What the bounty's amounts are counted in. `claim` and `close` read it before the action, since
/// the bounty may be gone after it; `reveal` reads it after, once its signature is written. A
/// bounty that cannot be read has its amounts shown in base units.
fn units_of(client: &SudokuBountyClient, bounty: &Address) -> Units {
    match client.status_with(bounty, &StatusOptions::default()) {
        Ok(status) => match (&status.account.asset, &status.mint) {
            (AssetKind::Sol, _) => Units::Sol,
            (_, Some(mint)) => Units::Token(mint.decimals),
            _ => Units::Unknown,
        },
        Err(_) => Units::Unknown,
    }
}

/// The lines of a landed transaction.
fn signature_line(out: &Out, landed: &Landed) {
    out.field("signature", landed.signature.to_string());
}

fn parse_bounty(text: &str) -> Result<Address, Fail> {
    parse_address(text, "the bounty").map_err(usage)
}

/// The solution in a file or on standard input, in the forms the board parser reads. Neither the
/// text nor a character of it is ever shown, also not in an error.
fn read_solution(spec: &str, input: &mut dyn Read) -> Result<Vec<u8>, Fail> {
    let mut bytes = Vec::new();
    if spec == "-" {
        input
            .take(SOLUTION_LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| usage("cannot read the solution from standard input"))?;
    } else {
        // The name is not repeated: a solution given by mistake in place of a file name would be.
        let unreadable = |kind: std::io::ErrorKind| {
            usage(format!(
                "cannot read the file named by --solution ({kind}); it takes a file, or - for \
                 standard input, never the solution itself"
            ))
        };
        let file = std::fs::File::open(spec).map_err(|error| unreadable(error.kind()))?;
        file.take(SOLUTION_LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| unreadable(error.kind()))?;
    }
    if u64::try_from(bytes.len()).map_or(true, |n| n > SOLUTION_LIMIT) {
        return Err(usage("the solution is too long to be a board"));
    }
    let text = String::from_utf8(bytes)
        .map_err(|_| usage("the solution is not text a board can be read from"))?;
    // The parser's own message names the offending character: the solution is not shown.
    let board = Board::parse(&text).map_err(|_| {
        usage(
            "the solution is not a board: it needs 16, 81 or 256 cells, one character per cell \
             (1 to 9, A to G), or numbers separated by spaces or commas",
        )
    })?;
    Ok(board.cells().to_vec())
}

fn kind_name(kind: StoreKind) -> &'static str {
    match kind {
        StoreKind::Memory => "memory (lost when this command ends)",
        StoreKind::File => "file",
        StoreKind::Custom => "custom",
    }
}

fn phase_name(phase: BountyPhase) -> &'static str {
    match phase {
        BountyPhase::Commit => "commit",
        BountyPhase::Gap => "gap",
        BountyPhase::Reveal => "reveal",
        BountyPhase::Settlement => "settlement",
        BountyPhase::Closed => "closed",
        BountyPhase::Open => "open",
    }
}

/// A scheme id with its name from the table, and a warning about its keys.
fn scheme_text(id: u16) -> String {
    match proof_scheme(id) {
        Some(scheme) if scheme.one_party_setup => format!(
            "{id} ({}; keys from a one-party test setup, not safe for real funds)",
            scheme.name
        ),
        Some(scheme) => format!(
            "{id} ({}; unaudited verifier, devnet only, not safe for real funds)",
            scheme.name
        ),
        None => format!("{id} (not a scheme this CLI knows)"),
    }
}

fn yes(value: bool) -> &'static str {
    if value {
        "yes"
    } else {
        "no"
    }
}

// ---------------------------------------------------------------------- create

fn create(run: &Run<'_>, a: args::Create) -> Result<(), Fail> {
    let board = Board::parse(&a.board).map_err(|_| {
        usage("--board: not a board: it needs 16, 81 or 256 cells, `.` or `0` for an empty one")
    })?;
    let board_side = board.box_side();
    let schedule = match (&a.scheme, &a.expires_in, &a.commit_for, &a.reveal_for) {
        (Some(scheme), Some(expires_in), _, _) => {
            let expires_in = parse_duration(expires_in)
                .map_err(|text| usage(format!("--expires-in: {text}")))?;
            let schedule = Schedule::ProofRelative {
                scheme: *scheme,
                expires_in,
            };
            check_scheme(*scheme, board.box_side())?;
            schedule
        }
        (None, None, Some(commit_for), Some(reveal_for)) => Schedule::Relative {
            commit_for: parse_duration(commit_for)
                .map_err(|text| usage(format!("--commit-for: {text}")))?,
            reveal_for: parse_duration(reveal_for)
                .map_err(|text| usage(format!("--reveal-for: {text}")))?,
        },
        _ => {
            return Err(usage(
                "give --commit-for and --reveal-for, or --scheme and --expires-in",
            ))
        }
    };
    // The limits of a schedule are known without the chain: a schedule that breaks one is refused
    // before anything is read.
    check_any_schedule(&schedule)?;
    let mint = a
        .mint
        .as_deref()
        .map(|text| parse_address(text, "--mint"))
        .transpose()
        .map_err(usage)?;
    let sol_prize = match mint {
        None => {
            Some(parse_amount(&a.prize, SOL_DECIMALS).map_err(|t| usage(format!("--prize: {t}")))?)
        }
        Some(_) => None,
    };
    let wallet = key(&a.signing.keypair)?;
    let creator = wallet.pubkey();
    let endpoint = endpoint(run)?;
    guard(run, &endpoint)?;
    let client = client(run, &endpoint, Some(wallet), None)?;

    let mut described = None;
    let (prize, units) = match (mint, sol_prize) {
        (Some(mint), _) => {
            let found = client
                .describe_asset(&mint)
                .map_err(|error| create_fail(&error, &endpoint))?;
            let per_winner = parse_amount(&a.prize, found.decimals)
                .map_err(|t| usage(format!("--prize: {t}")))?;
            let decimals = found.decimals;
            described = Some(found);
            (Prize::Token { mint, per_winner }, Units::Token(decimals))
        }
        (None, Some(per_winner)) => (Prize::Sol { per_winner }, Units::Sol),
        (None, None) => return Err(failed("no prize")),
    };
    let per_winner = match prize {
        Prize::Sol { per_winner } | Prize::Token { per_winner, .. } => per_winner,
    };
    let out = run.out;
    // The id and the bounty's address are chosen and shown before anything is signed, so that a
    // create that is interrupted can be found, and repeated with the id without a second deposit.
    let id = match a.id {
        Some(id) => id,
        None => random_id().map_err(failed)?,
    };
    let address = bounty_address(&creator, id);
    out.say(format!("id: {id}"));
    // The SDK's own split, so that what is shown is what the create deposits. A value it refuses
    // is refused again by the create itself, before anything is signed.
    if let Some(total) = per_winner.checked_mul(u64::from(a.winners)) {
        if let Ok(split) = split_prize(total, a.winners) {
            out.say(format!("deposit: {}", units.show(split.deposited)));
        }
    }
    out.say(format!("bounty: {address}"));
    out.say(format!(
        "If this create is interrupted, run it again with --id {id}: it cannot make a second deposit."
    ));
    out.say("Whether the board can be solved, or has one solution, is not checked.");
    out.say("A bounty cannot be cancelled.");
    match schedule {
        Schedule::ProofRelative { scheme, expires_in } => {
            out.say(format!(
                "Prizes nobody wins can be returned to you after the expiry: {} after this create lands.",
                human_duration(expires_in.as_secs())
            ));
            out.say(format!("Proofs of scheme {}.", scheme_text(scheme)));
            if !can_prove(scheme, board_side) {
                out.say(format!(
                    "This CLI has no prover for scheme {scheme}: solvers prove it in a browser or \
                     with the TypeScript SDK."
                ));
            }
        }
        Schedule::Relative {
            commit_for,
            reveal_for,
        } => {
            let earliest = commit_for
                .as_secs()
                .saturating_add(REVEAL_GAP_SECONDS)
                .saturating_add(reveal_for.as_secs());
            out.say(format!(
                "Prizes nobody wins can be returned to you after the reveal deadline: {} after this create lands.",
                human_duration(earliest)
            ));
        }
        // The command makes relative schedules only.
        _ => {}
    }
    if let Some(mint) = &described {
        say_authorities(out, mint);
    }
    // What was said is written before the create is signed.
    out.sync();
    let result = client.create_bounty_with(
        CreateBounty {
            board,
            prize,
            winners: a.winners,
            schedule,
            id: Some(id),
        },
        &options(out, &endpoint, &a.signing, ""),
    );
    let created = match result {
        Ok(created) => created,
        // With an id that was given, a bounty that exists is the earlier create, which landed: a
        // failure all the same, because nothing was sent and its terms may differ.
        Err(Error::BountyExists(exists)) if a.id.is_some() => {
            out.field("bounty", exists.bounty.to_string());
            out.field("id", exists.id.to_string());
            let mut text = format!(
                "a bounty with id {} exists already, at {}; nothing was sent. If it is the \
                 earlier create that landed, it did; its terms may differ from the ones given now: \
                 check them with `status`",
                exists.id, exists.bounty
            );
            if let Some(later) = &exists.failed {
                text.push_str(&format!(
                    "\nthe create signed by this call did not take effect; signature: {}",
                    later.signature
                ));
            }
            return Err(failed(text));
        }
        Err(error) => return Err(create_fail(&error, &endpoint)),
    };
    out.field("bounty", created.bounty.to_string());
    out.field("id", created.id.to_string());
    signature_line(out, &created.transaction);
    match prize {
        Prize::Sol { .. } => out.field("asset", "SOL"),
        Prize::Token { mint, .. } => out.field("asset", format!("token, mint {mint}")),
    }
    out.field("prize_per_winner", units.show(per_winner));
    out.field("winners", a.winners.to_string());
    match schedule.scheme() {
        Some(scheme) => {
            out.field("mode", "proof");
            out.field("scheme", scheme_text(scheme));
            out.field("expiry", utc(created.deadlines.reveal_deadline));
        }
        None => {
            out.field("commit_deadline", utc(created.deadlines.commit_deadline));
            out.field("reveal_opens", utc(created.deadlines.reveal_opens));
            out.field("reveal_deadline", utc(created.deadlines.reveal_deadline));
        }
    }
    Ok(())
}

/// The failure for an error of a create: a board the SDK refuses before it reads the chain is a
/// wrong value, like the others.
fn create_fail(error: &Error, endpoint: &Endpoint) -> Fail {
    match error {
        Error::InvalidBoard { message, .. } => usage(format!("--board: {message}")),
        _ => from_sdk(error, endpoint),
    }
}

/// The limits of a schedule, which the SDK checks too, before anything is read: a wrong value.
pub fn check_schedule(commit_for: Duration, reveal_for: Duration) -> Result<(), Fail> {
    check_any_schedule(&Schedule::Relative {
        commit_for,
        reveal_for,
    })
}

/// The limits of a relative schedule of either mode, before anything is read.
pub fn check_any_schedule(schedule: &Schedule) -> Result<(), Fail> {
    schedule
        .resolve(0)
        .map(|_| ())
        .map_err(|error| usage(error.to_string()))
}

/// A scheme in the SDK's table for the board size, which the SDK checks too, before anything is
/// read: a wrong value.
pub fn check_scheme(id: u16, box_side: u8) -> Result<(), Fail> {
    match proof_scheme(id) {
        None => Err(usage(format!(
            "--scheme: scheme {id} is not a proof scheme this CLI knows"
        ))),
        Some(scheme) if !scheme.supports(box_side) => Err(usage(format!(
            "--scheme: scheme {id} ({}) has no key for a board of box side {box_side}",
            scheme.name
        ))),
        Some(_) => Ok(()),
    }
}

/// The address of the bounty of `creator` with `id`: the program derived address of the seeds
/// `"bounty"`, the creator and the id as 8 little endian bytes (spec 5.1).
pub fn bounty_address(creator: &Address, id: u64) -> Address {
    Address::find_program_address(
        &[b"bounty", creator.as_ref(), &id.to_le_bytes()],
        &sudoku_bounty_sdk::PROGRAM_ID,
    )
    .0
}

/// Reveals open this long after commits close (spec 5.2).
const REVEAL_GAP_SECONDS: u64 = 60;

/// A random `id` for a new bounty.
pub fn random_id() -> Result<u64, String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes)
        .map_err(|_| "cannot get random bytes for the bounty's id".to_owned())?;
    Ok(u64::from_le_bytes(bytes))
}

/// `90061` seconds as `1d 1h 1m 1s`.
pub fn human_duration(seconds: u64) -> String {
    let parts = [
        (seconds / 86_400, "d"),
        (seconds % 86_400 / 3_600, "h"),
        (seconds % 3_600 / 60, "m"),
        (seconds % 60, "s"),
    ];
    let text: Vec<String> = parts
        .iter()
        .filter(|(n, _)| *n > 0)
        .map(|(n, unit)| format!("{n}{unit}"))
        .collect();
    if text.is_empty() {
        "0s".into()
    } else {
        text.join(" ")
    }
}

// ---------------------------------------------------------------------- commit

fn commit(run: &Run<'_>, input: &mut dyn Read, a: args::Commit) -> Result<(), Fail> {
    submit(
        run,
        input,
        &Submit {
            bounty: &a.bounty,
            signing: &a.signing,
            store: &a.store,
            solution: &a.solution,
            replace: a.replace.as_deref(),
        },
        false,
    )
}

// ----------------------------------------------------------------------- solve

/// `solve` (spec 7.5): `commit` in commit-reveal, with the same checks, store and output; in proof
/// mode it proves, submits and is paid.
fn solve(run: &Run<'_>, input: &mut dyn Read, a: args::Solve) -> Result<(), Fail> {
    submit(
        run,
        input,
        &Submit {
            bounty: &a.bounty,
            signing: &a.signing,
            store: &a.store,
            solution: &a.solution,
            replace: a.replace.as_deref(),
        },
        true,
    )
}

/// The arguments `commit` and `solve` share.
struct Submit<'a> {
    bounty: &'a str,
    signing: &'a Signing,
    store: &'a Store,
    solution: &'a str,
    replace: Option<&'a str>,
}

fn submit(run: &Run<'_>, input: &mut dyn Read, a: &Submit<'_>, solving: bool) -> Result<(), Fail> {
    let bounty = parse_bounty(a.bounty)?;
    let replace = match a.replace {
        Some(text) => Replace::Commitment(
            parse_commitment(text).map_err(|t| usage(format!("--replace: {t}")))?,
        ),
        None => Replace::No,
    };
    let solution = read_solution(a.solution, input)?;
    let wallet = key(&a.signing.keypair)?;
    let solver = wallet.pubkey();
    let endpoint = endpoint(run)?;
    let genesis = guard(run, &endpoint)?;
    let store = store_dir(run, a.store, &genesis)?;
    let client = client(run, &endpoint, Some(wallet), Some(store))?;
    // A token bounty's mint can freeze or close what pays the prize: said before this signs. The
    // read takes at most ten seconds, taken from the time left to commit, also when the node does
    // not answer: the probe's scheduler lets all its waiting add up to no more than that. When the
    // read fails, that is said and the commit goes on.
    let read = probe(run, &endpoint)
        .and_then(|probe| probe.status_with(&bounty, &StatusOptions::default()).ok());
    match &read {
        Some(read) => {
            if read.account.asset != AssetKind::Sol {
                match &read.mint {
                    Some(mint) => say_authorities(run.out, mint),
                    None => run.out.say(AUTHORITIES_UNKNOWN),
                }
                run.out.sync();
            }
        }
        // Whether the bounty has a mint is not known: a SOL bounty has none, and the bounty may
        // not exist.
        None => {
            run.out.say(
                "warning: the bounty could not be read, so it is not known whether its token's \
                 mint has a freeze or close authority",
            );
            run.out.sync();
        }
    }
    let options = options(run.out, &endpoint, a.signing, "");
    if !solving {
        let result = client
            .commit_with(
                CommitInput {
                    bounty,
                    solution: &solution,
                    replace,
                    allow_memory_only: false,
                },
                &options,
            )
            .map_err(|error| from_sdk(&error, &endpoint))?;
        print_commit(run.out, &solver, &result);
        return Ok(());
    }
    // A commit-reveal bounty has no proof upload. One that could not be read may have one.
    let commits = read
        .as_ref()
        .is_some_and(|read| read.account.mode == AdmissionMode::CommitReveal);
    let result = client
        .solve_with(
            SolveInput {
                bounty,
                solution: &solution,
                replace,
                allow_memory_only: false,
            },
            &options,
        )
        .map_err(|error| {
            if !commits {
                say_upload_left(run, &endpoint, &bounty, &solver);
            }
            from_sdk(&error, &endpoint)
        })?;
    match result {
        SolveResult::Committed(result) => print_commit(run.out, &solver, &result),
        SolveResult::Proved(result) => {
            // Counted in what the probe read; read after the signature is written otherwise.
            let units = match &read {
                Some(read) => status_units(read),
                None => Units::Unknown,
            };
            let units = match units {
                Units::Unknown => units_of(&client, &bounty),
                known => known,
            };
            print_proof(run.out, &solver, &result, units);
            // A win from elsewhere: this call closed its upload if it could.
            if result.transaction.is_none() {
                say_upload_left(run, &endpoint, &bounty, &solver);
            }
        }
    }
    Ok(())
}

/// A client without a wallet whose reads take at most ten seconds in all.
fn probe(run: &Run<'_>, endpoint: &Endpoint) -> Option<SudokuBountyClient> {
    SudokuBountyClient::builder()
        .transport(run.host.transport(&endpoint.url))
        .scheduler(Arc::new(Bounded::new(run.host.scheduler(), PROBE_TIME)))
        .read_timeout(PROBE_TIME)
        .build()
        .ok()
}

/// After a `solve` that did not win by itself: the proof upload it left open, if there is one, whose
/// rent is the wallet's (spec 7.5). Nothing is said when it cannot be read.
fn say_upload_left(run: &Run<'_>, endpoint: &Endpoint, bounty: &Address, solver: &Address) {
    let Some(Ok(uploads)) = probe(run, endpoint).map(|probe| probe.list_proof_uploads(solver))
    else {
        return;
    };
    for upload in uploads.iter().filter(|upload| upload.bounty == *bounty) {
        run.out.say(format!(
            "the proof upload {} is still open and holds {} of this wallet. Once no signature \
             above can land any more, `solve` again uses it, and `recover-rent` closes it and \
             returns the rent. Before that, either can make a submission that is on its way fail",
            upload.address,
            sol(upload.lamports),
        ));
    }
}

/// The result of a commit.
fn print_commit(out: &Out, solver: &Address, result: &CommitResult) {
    out.field("commitment", hex(&result.commitment));
    out.field("solver", solver.to_string());
    if let Some(seq) = result.seq {
        out.field("sequence", seq.to_string());
    }
    out.field("stored", kind_name(result.storage));
    match &result.transaction {
        Some(landed) => signature_line(out, landed),
        None => out.field(
            "transaction",
            "none; this solution is already committed on this bounty, so nothing was sent",
        ),
    }
}

/// The result of a proof that was accepted and paid.
fn print_proof(out: &Out, solver: &Address, result: &ProofResult, units: Units) {
    out.field(
        "outcome",
        match result.outcome {
            ProofOutcome::Won => "won and paid",
            ProofOutcome::WonEarlier => {
                "won and paid, by a transaction this command did not land itself"
            }
        },
    );
    match &result.transaction {
        Some(landed) => signature_line(out, landed),
        None => out.field(
            "transaction",
            "not known; the winner record shows the win: a version this command signed earlier, \
             among the signatures reported above, or one sent with this wallet elsewhere",
        ),
    }
    out.field("solver", solver.to_string());
    out.field("prize", units.show(result.prize));
    out.field("scheme", scheme_text(result.scheme));
    out.field("proving_time", seconds(result.proving_time));
    out.field("proof_size", format!("{} bytes", result.proof_len));
    out.field("winner_record", result.winner_record.to_string());
}

// ---------------------------------------------------------------------- reveal

fn reveal(run: &Run<'_>, input: &mut dyn Read, a: args::Reveal) -> Result<(), Fail> {
    let bounty = parse_bounty(&a.bounty)?;
    let solution = match a.solution.as_deref() {
        Some(spec) => Some(read_solution(spec, input)?),
        None => None,
    };
    let wallet = key(&a.signing.keypair)?;
    let endpoint = endpoint(run)?;
    let genesis = guard(run, &endpoint)?;
    let store = store_dir(run, &a.store, &genesis)?;
    let client = client(run, &endpoint, Some(wallet), Some(store))?;
    if !a.no_wait {
        run.out
            .say("waiting for reveals to open, if they are not open yet");
    }
    let result = client
        .reveal_with(
            RevealInput {
                bounty,
                solution: solution.as_deref(),
                claim: !a.no_claim,
                wait_for_opening: !a.no_wait,
            },
            &options(run.out, &endpoint, &a.signing, ""),
        )
        .map_err(|error| from_sdk(&error, &endpoint))?;
    let out = run.out;
    out.field(
        "outcome",
        match result.outcome {
            RevealOutcome::Revealed => "revealed",
            RevealOutcome::AlreadyVerified => "already revealed, nothing was revealed again",
            RevealOutcome::SubmissionClosed => {
                "the submission no longer exists: it was paid or closed"
            }
        },
    );
    if let Some(landed) = &result.transaction {
        signature_line(out, landed);
    } else {
        out.field("transaction", "none; nothing was sent");
    }
    // Read after the action, and after the signature is written: the retries of a read that only
    // serves the display can take two minutes. A deadline can close the bounty only later.
    let units = units_of(&client, &bounty);
    if let Some(seq) = result.seq {
        out.field("sequence", seq.to_string());
    }
    out.field("claimed", yes(result.claimed));
    if let Some(prize) = result.prize {
        out.field("prize", units.show(prize));
    }
    if result.claim_due {
        out.field(
            "claim_due",
            "yes; run `claim` when the prize can be paid (see `status`)",
        );
    }
    if let Some(skipped) = &result.claim_skipped {
        if let Some(text) = skipped_text(skipped) {
            out.field("claim_skipped", text);
        }
    }
    Ok(())
}

fn skipped_text(skipped: &ClaimSkipped) -> Option<String> {
    Some(match skipped {
        ClaimSkipped::NotRequested => return None,
        ClaimSkipped::SeqNotBelowWinners => {
            "lower sequence numbers may still reveal; the claim opens at the reveal deadline".into()
        }
        ClaimSkipped::NotAWinner => "lower sequence numbers took every prize".into(),
        ClaimSkipped::VaultUnusable => "the bounty's vault cannot pay".into(),
        ClaimSkipped::DestinationFrozen => "the solver's token account is frozen".into(),
        ClaimSkipped::DestinationMemoRequired => {
            "the solver's token account requires a memo".into()
        }
        ClaimSkipped::DestinationWrongOwner => {
            "the solver's token account has another owner".into()
        }
        ClaimSkipped::DestinationUnusable => "the solver's token account cannot be paid".into(),
        ClaimSkipped::ClaimFailed(Some(error)) => format!("the claim failed: {error:?}"),
        ClaimSkipped::ClaimFailed(None) => "the claim failed".into(),
    })
}

// ----------------------------------------------------------------------- claim

fn claim(run: &Run<'_>, a: args::Claim) -> Result<(), Fail> {
    let bounty = parse_bounty(&a.bounty)?;
    let solver = a
        .solver
        .as_deref()
        .map(|text| parse_address(text, "--solver"))
        .transpose()
        .map_err(usage)?;
    let wallet = key(&a.signing.keypair)?;
    let endpoint = endpoint(run)?;
    let genesis = guard(run, &endpoint)?;
    let store = store_dir(run, &a.store, &genesis)?;
    let client = client(run, &endpoint, Some(wallet), Some(store))?;
    // Read before the action: once its last winner is paid, the bounty can be closed and is gone.
    // A failed read is not an error: the amounts are then shown in base units.
    let units = units_of(&client, &bounty);
    let result = client
        .claim_with(
            ClaimInput { bounty, solver },
            &options(run.out, &endpoint, &a.signing, ""),
        )
        .map_err(|error| from_sdk(&error, &endpoint))?;
    let out = run.out;
    signature_line(out, &result.transaction);
    out.field("solver", result.solver.to_string());
    out.field("prize", units.show(result.prize));
    out.field("rent_returned", sol(result.rent_returned));
    Ok(())
}

// ----------------------------------------------------------------------- close

fn close(run: &Run<'_>, a: args::Close) -> Result<(), Fail> {
    let bounty = parse_bounty(&a.bounty)?;
    let wallet = key(&a.signing.keypair)?;
    let endpoint = endpoint(run)?;
    let genesis = guard(run, &endpoint)?;
    let store = store_dir(run, &a.store, &genesis)?;
    let client = client(run, &endpoint, Some(wallet), Some(store))?;
    // Read before the action: a closed bounty can no longer be read. A failed read is not an
    // error: the refund is then shown in base units.
    let units = units_of(&client, &bounty);
    let result = client
        .close_bounty_with(&bounty, &options(run.out, &endpoint, &a.signing, ""))
        .map_err(|error| from_sdk(&error, &endpoint))?;
    let out = run.out;
    signature_line(out, &result.transaction);
    out.field("refunded", units.show(result.refunded));
    out.field("closed", yes(result.closed));
    out.field("unpaid_winners", result.unpaid_winners.to_string());
    if !result.closed && result.unpaid_winners > 0 {
        out.say("the accounts stay open until every winner is paid: run `claim` for each");
    }
    Ok(())
}

// ---------------------------------------------------------------- recover-rent

fn recover_rent(run: &Run<'_>, a: args::RecoverRent) -> Result<(), Fail> {
    let bounty = parse_bounty(&a.bounty)?;
    let wallet = key(&a.signing.keypair)?;
    let endpoint = endpoint(run)?;
    let genesis = guard(run, &endpoint)?;
    let store = store_dir(run, &a.store, &genesis)?;
    let client = client(run, &endpoint, Some(wallet), Some(store))?;
    let result = client
        .recover_rent_with(&bounty, &options(run.out, &endpoint, &a.signing, ""))
        .map_err(|error| from_sdk(&error, &endpoint))?;
    signature_line(run.out, &result.transaction);
    // A Submission's close prints what it printed before proof mode existed.
    match result.account {
        RentAccount::WinnerRecord => run.out.field("closed", "winner record"),
        RentAccount::ProofUpload => run.out.field("closed", "proof upload"),
        RentAccount::Submission => {}
    }
    run.out.field("rent_returned", sol(result.rent_returned));
    Ok(())
}

// ---------------------------------------------------------------------- status

fn creator_next(action: &CreatorAction, units: Units) -> String {
    match action {
        CreatorAction::Wait { until } => {
            format!("wait until {}, or until every prize is paid", utc(*until))
        }
        CreatorAction::Close {
            refund,
            closes_accounts,
        } => format!(
            "close the bounty: it refunds {} and {} the accounts",
            units.show(*refund),
            if *closes_accounts {
                "closes"
            } else {
                "leaves open"
            }
        ),
        CreatorAction::PayWinners { unpaid } => {
            format!("claim for {unpaid} unpaid winners, then close")
        }
    }
}

fn solver_next(action: &SolverAction, mode: AdmissionMode, outcome: SolverOutcome) -> String {
    if mode == AdmissionMode::Proof {
        match action {
            SolverAction::RecoverRent => {
                return "recover the rent of what is left from an earlier bounty at this address"
                    .into()
            }
            SolverAction::Nothing if outcome == SolverOutcome::WonPaid => {
                return "nothing: won and paid; the winner record's rent comes back with \
                        `recover-rent` once the bounty is closed"
                    .into()
            }
            SolverAction::Nothing => return "nothing: the bounty takes no more proofs".into(),
            _ => {}
        }
    }
    match action {
        SolverAction::Commit { closes_at } => {
            format!("commit a solution until {}", utc(*closes_at))
        }
        SolverAction::Reveal {
            closes_at,
            also_claims,
        } => format!(
            "reveal until {}{}",
            utc(*closes_at),
            if *also_claims {
                "; the reveal also pays the prize"
            } else {
                ""
            }
        ),
        SolverAction::Claim => "claim the prize".into(),
        SolverAction::RecoverRent => "recover the rent of the submission".into(),
        SolverAction::WaitForReveal { opens_at, .. } => {
            format!("wait until reveals open at {}", utc(*opens_at))
        }
        SolverAction::WaitForClaim { opens_at } => {
            format!("wait until claims open at {}", utc(*opens_at))
        }
        SolverAction::Nothing => "nothing: commits have closed".into(),
        SolverAction::Solve { closes_at } => format!("solve until {}", utc(*closes_at)),
    }
}

fn outcome_name(outcome: SolverOutcome, mode: AdmissionMode) -> &'static str {
    match outcome {
        SolverOutcome::None if mode == AdmissionMode::Proof => "not won",
        SolverOutcome::None => "no submission",
        SolverOutcome::Pending => "committed, can still win",
        SolverOutcome::WonUnpaid => "won, not paid yet",
        SolverOutcome::NotAWinner => "revealed, not a winner",
        SolverOutcome::Missed => "missed",
        SolverOutcome::WonPaid => "won and paid",
    }
}

fn status_units(status: &BountyStatus) -> Units {
    match (&status.account.asset, &status.mint) {
        (AssetKind::Sol, _) => Units::Sol,
        (_, Some(mint)) => Units::Token(mint.decimals),
        _ => Units::Unknown,
    }
}

fn status(run: &Run<'_>, a: args::Status) -> Result<(), Fail> {
    let bounty = parse_bounty(&a.bounty)?;
    let solver = a
        .solver
        .as_deref()
        .map(|text| parse_address(text, "--solver"))
        .transpose()
        .map_err(usage)?;
    let wallet = a.keypair.as_deref().map(key).transpose()?;
    let endpoint = endpoint(run)?;
    // The hash names the cluster's directory in the store.
    let genesis = genesis(run, &endpoint)?;
    let store = store_dir(run, &a.store, &genesis)?;
    let client = client(run, &endpoint, wallet, Some(store))?;
    let status = client
        .status_with(
            &bounty,
            &StatusOptions {
                solver,
                ..StatusOptions::default()
            },
        )
        .map_err(|error| from_sdk(&error, &endpoint))?;
    let units = status_units(&status);
    let out = run.out;
    let account = &status.account;
    let proof = account.mode == AdmissionMode::Proof;
    out.field("bounty", account.address.to_string());
    if let Some(scheme) = account.scheme.filter(|_| proof) {
        out.field("mode", "proof");
        out.field("scheme", scheme_text(scheme));
    }
    out.field("phase", phase_name(status.phase));
    match account.mint {
        Some(mint) => out.field("asset", format!("token, mint {mint}")),
        None => out.field("asset", "SOL"),
    }
    if account.mint.is_some() && status.mint.is_none() {
        out.say(AUTHORITIES_UNKNOWN);
    }
    if let Some(mint) = &status.mint {
        if let Some(authority) = mint.freeze_authority {
            out.field("freeze_authority", authority.to_string());
        }
        if let Some(authority) = mint.close_authority {
            out.field("close_authority", authority.to_string());
        }
    }
    out.field("creator", account.creator.to_string());
    out.field("board", account.board.to_string());
    out.field("prize_per_winner", units.show(account.prize_per_winner));
    out.field("winners", account.max_winners.to_string());
    out.field("paid_winners", account.claimed.to_string());
    out.field("unpaid_winners", status.unpaid_winners.to_string());
    if !proof {
        out.field("commits", account.commit_count.to_string());
    }
    out.field("refunded", yes(account.refunded));
    out.field("refundable", units.show(status.refundable));
    out.field("now", utc(status.now));
    if proof {
        out.field("expiry", utc(status.deadlines.reveal_deadline));
    } else {
        out.field("commit_deadline", utc(status.deadlines.commit_deadline));
        out.field("reveal_opens", utc(status.deadlines.reveal_opens));
        out.field("reveal_deadline", utc(status.deadlines.reveal_deadline));
    }
    out.field("creator_next", creator_next(&status.creator_action, units));
    if status.unpaid_winners > 0 {
        let listed = client
            .list_submissions(&bounty)
            .map_err(|error| from_sdk(&error, &endpoint))?;
        for entry in listed.iter().filter(|e| e.is_winner) {
            out.field(
                "unpaid_winner",
                format!(
                    "{} (sequence {}, {})",
                    entry.submission.solver,
                    entry.submission.seq,
                    if entry.claimable {
                        "can be claimed now"
                    } else {
                        "cannot be claimed yet"
                    }
                ),
            );
        }
    }
    if let Some(side) = &status.solver {
        out.field("solver", side.solver.to_string());
        out.field("solver_outcome", outcome_name(side.outcome, account.mode));
        out.field(
            "solver_next",
            solver_next(&side.next_action, account.mode, side.outcome),
        );
        if proof {
            if let Some(record) = &side.winner_record {
                let whose = if record.bounty_created_slot == account.created_slot {
                    "this bounty"
                } else {
                    "an earlier bounty at this address"
                };
                out.field("winner_record", format!("{} ({whose})", record.address));
            }
            if let Some(submission) = &side.submission {
                out.field(
                    "submission",
                    format!("{} (an earlier bounty at this address)", submission.address),
                );
            }
            return Ok(());
        }
        if let Some(submission) = &side.submission {
            out.field("commitment", hex(&submission.commitment));
            out.field("sequence", submission.seq.to_string());
        }
        out.field(
            "solution_stored",
            side.solution_stored.map_or("no", |kind| kind_name(kind)),
        );
    }
    Ok(())
}

// ------------------------------------------------------------------------ list

fn list(run: &Run<'_>, a: args::List) -> Result<(), Fail> {
    let creator = a
        .creator
        .as_deref()
        .map(|text| parse_address(text, "--creator"))
        .transpose()
        .map_err(usage)?;
    let solver = a
        .solver
        .as_deref()
        .map(|text| parse_address(text, "--solver"))
        .transpose()
        .map_err(usage)?;
    let endpoint = endpoint(run)?;
    let client = client(run, &endpoint, None, None)?;
    let phases = a
        .phase
        .map(|phase| {
            vec![match phase {
                PhaseArg::Commit => BountyPhase::Commit,
                PhaseArg::Gap => BountyPhase::Gap,
                PhaseArg::Reveal => BountyPhase::Reveal,
                PhaseArg::Settlement => BountyPhase::Settlement,
                PhaseArg::Open => BountyPhase::Open,
            }]
        })
        .unwrap_or_default();
    let mode = a.mode.map(|mode| match mode {
        ModeArg::CommitReveal => AdmissionMode::CommitReveal,
        ModeArg::Proof => AdmissionMode::Proof,
    });
    let mut bounties = client
        .list_bounties(&BountyFilter {
            mode,
            phases,
            creator,
            solver,
            ..BountyFilter::default()
        })
        .map_err(|error| from_sdk(&error, &endpoint))?;
    bounties.sort_by_key(|b| (b.account.reveal_deadline, b.account.address.to_bytes()));
    // A listing does not read the mints: their decimals are read once for each.
    let mut decimals: std::collections::HashMap<Address, Option<u8>> =
        std::collections::HashMap::new();
    for bounty in &bounties {
        if let Some(mint) = bounty.account.mint {
            decimals
                .entry(mint)
                .or_insert_with(|| client.describe_asset(&mint).ok().map(|d| d.decimals));
        }
    }
    for bounty in &bounties {
        let account = &bounty.account;
        let units = match account.mint {
            None => Units::Sol,
            Some(mint) => decimals
                .get(&mint)
                .copied()
                .flatten()
                .map_or(Units::Unknown, Units::Token),
        };
        let asset = match account.mint {
            None => "SOL".to_owned(),
            Some(mint) => format!("token {mint}"),
        };
        if let Some(scheme) = account
            .scheme
            .filter(|_| account.mode == AdmissionMode::Proof)
        {
            run.out.line(format!(
                "{}\tphase={}\tasset={}\tprize={}\twinners={}/{}\tmode=proof\tscheme={}\texpiry={}",
                account.address,
                phase_name(bounty.phase),
                asset,
                units.show(account.prize_per_winner),
                account.claimed,
                account.max_winners,
                scheme,
                utc(account.reveal_deadline),
            ));
            continue;
        }
        run.out.line(format!(
            "{}\tphase={}\tasset={}\tprize={}\twinners={}/{}\tcommits={}\tcommit_deadline={}\treveal_deadline={}",
            account.address,
            phase_name(bounty.phase),
            asset,
            units.show(account.prize_per_winner),
            account.claimed,
            account.max_winners,
            account.commit_count,
            utc(account.commit_deadline),
            utc(account.reveal_deadline),
        ));
    }
    // A solver's uploads, each with the address `recover-rent` takes: that of its bounty, which may
    // be closed and so not among the lines above.
    if let Some(solver) = solver {
        let uploads = client
            .list_proof_uploads(&solver)
            .map_err(|error| from_sdk(&error, &endpoint))?;
        for upload in uploads {
            run.out.line(format!(
                "{}\tproof_upload={}\tsize={} bytes\trent={}",
                upload.bounty,
                upload.address,
                upload.proof_len,
                sol(upload.lamports),
            ));
        }
    }
    Ok(())
}

// ----------------------------------------------------------------------- prune

fn prune(run: &Run<'_>, a: args::Prune) -> Result<(), Fail> {
    let endpoint = endpoint(run)?;
    let genesis = guard(run, &endpoint)?;
    let store = store_dir(run, &a.store, &genesis)?;
    let client = client(run, &endpoint, None, Some(store))?;
    let removed = client
        .prune_solutions(&SolutionFilter::default())
        .map_err(|error| from_sdk(&error, &endpoint))?;
    run.out.field("pruned", removed.len().to_string());
    for entry in &removed {
        run.out.field(
            "removed",
            format!("bounty {} solver {}", entry.id.bounty, entry.id.solver),
        );
    }
    Ok(())
}

#[cfg(test)]
#[path = "../tests/unit/commands.rs"]
mod tests;
