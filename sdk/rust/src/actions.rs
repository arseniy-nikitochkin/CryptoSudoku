//! The actions (spec 7.3, 7.5): create, commit, reveal, claim, solve, close, recover rent. Each
//! reads the chain, checks early, builds the instructions and lands one transaction through
//! [`land`](crate::landing::land), which owns the rules of spec 7.2.

use std::cell::{Cell, RefCell};
use std::sync::Arc;
use std::time::{Duration, Instant};

use solana_address::Address;
use solana_signature::Signature;
use sudoku_bounty_client::errors::SudokuBountyError as ProgramError;
use sudoku_bounty_client::instructions::REVEAL_DISCRIMINATOR;
use sudoku_bounty_client::SUDOKU_BOUNTY_ID;

use crate::accounts::{
    decode_bounty, decode_submission, decode_winner_record, derive_bounty, derive_proof_upload,
    derive_submission, derive_winner_record, is_absent, mode_byte, won_this_instance,
};
use crate::admission::{belongs_to, can_still_win, is_winner};
use crate::client::Shared;
use crate::commitment::compute_commitment;
use crate::error::{
    AccountReason, BountyExists, Error, FailureStage, InvalidAccount, ProverError, Result,
    SignedAttempt, StateReason, TokenAccountReason, TokenAccountRole, WrongPhase,
};
use crate::fees::{default_fee_cap, recover_rent_fee_cap};
use crate::instructions::{
    build_claim, build_claim_part, build_close, build_close_submission, build_close_upload,
    build_close_winner_record, build_commit, build_create, build_reveal, build_submit_proof,
    check_payout, random_id, read_vault_balance, validate_create, ClaimPart, ProofSource,
};
use crate::landing::{land, report, Actor, Hooks, Prepared, Spec};
use crate::programs::CLOCK;
use crate::progress::{Action, Outcome, Progress, TransactionLabel};
use crate::provers::{proof_scheme, ProveInput, SolutionProver};
use crate::reads::find_stored_solution;
use crate::retry::{clock_of, Call, Pending, Ran, FIRST_PAUSE, MAX_PAUSE};
use crate::schedule::REVEAL_GAP;
use crate::stores::{SolutionId, SolutionStore, StoredSolution};
use crate::transport::Commitment;
use crate::types::*;
use crate::uploads::{close_after, read_upload, still_open, Upload, Written, MAX_UPLOADED_PROOF};

/// Signatures allowed to an action other than commit and reveal (spec 7.2).
pub(crate) const MAX_SIGNINGS: u32 = 3;
/// A signed create is no longer resent once the clock is less than this before its commit
/// deadline (spec 5.2).
const MIN_COMMIT_WINDOW: i64 = 60;
/// A signed proof-mode create is no longer resent once the clock is less than this before its
/// expiry (spec 7.5).
const MIN_PROOF_WINDOW: i64 = crate::schedule::MIN_PROOF_WINDOW;
/// How long one wait for a proof lasts before it is looked at again; proving takes what it takes.
const PROVE_WAIT: Duration = Duration::from_secs(3_600);
/// How long reading the sequence number back is repeated.
const SEQ_READ_TIME: Duration = Duration::from_secs(15);
/// A reveal waits at most this long between clock reads, and at least this long.
const MAX_WAIT: i64 = 30;
const MIN_WAIT: i64 = 1;

// ------------------------------------------------------------------- helpers

fn secs(seconds: i64) -> Duration {
    Duration::from_secs(u64::try_from(seconds).unwrap_or(0))
}

pub(crate) fn invalid_state(reason: StateReason, message: &str) -> Error {
    Error::InvalidState {
        reason,
        message: message.to_owned(),
    }
}

fn wrong_phase(
    program_error: ProgramError,
    message: &str,
    now: i64,
    opens_at: Option<i64>,
    closed_at: Option<i64>,
) -> Error {
    Error::WrongPhase(Box::new(WrongPhase {
        program_error,
        now,
        opens_at,
        closed_at,
        message: message.to_owned(),
    }))
}

/// The instance of the bounty that a proof was made for is gone.
pub(crate) fn bounty_instance_gone(bounty: &BountyAccount) -> Error {
    InvalidAccount {
        address: bounty.address,
        reason: AccountReason::NotFound,
    }
    .into()
}

/// The last slot was taken before this call's proof landed.
pub(crate) fn bounty_full() -> Error {
    invalid_state(
        StateReason::BountyFull,
        "The last winner slot went to another solver before this proof landed.",
    )
}

/// The bounty expired before this call's proof landed.
pub(crate) fn expired_before_landing(bounty: &BountyAccount, now: i64) -> Error {
    wrong_phase(
        ProgramError::BountyExpired,
        "The bounty expired before any version of the proof landed.",
        now,
        None,
        Some(bounty.reveal_deadline),
    )
}

fn read_bounty(
    call: &Call,
    bounty: &Address,
    commitment: Commitment,
    min_slot: Option<u64>,
) -> Result<BountyAccount> {
    let read = call.accounts(&[*bounty], commitment, min_slot)?;
    Ok(decode_bounty(
        bounty,
        read.value.first().and_then(Option::as_ref),
    )?)
}

/// Refuses a bounty of another mode than the action's, before anything is sent (spec 7.2
/// "Mode-aware"): with the error a bounty of an unknown mode gets.
fn require_mode(bounty: &BountyAccount, mode: AdmissionMode) -> Result<()> {
    if bounty.mode == mode {
        return Ok(());
    }
    Err(InvalidAccount {
        address: bounty.address,
        reason: AccountReason::UnsupportedMode(mode_byte(bounty.mode)),
    }
    .into())
}

/// A solver's winner record at a bounty's address, of any instance, or `None` when no account of
/// the program is there.
fn read_winner_record(
    call: &Call,
    bounty: &Address,
    solver: &Address,
    min_slot: Option<u64>,
) -> Result<Option<WinnerRecordAccount>> {
    let (address, _) = derive_winner_record(bounty, solver);
    let read = call.accounts(&[address], Commitment::Confirmed, min_slot)?;
    match decode_winner_record(&address, read.value.first().and_then(Option::as_ref)) {
        Ok(record) => Ok(Some(record)),
        Err(refused) if is_absent(&refused) => Ok(None),
        Err(refused) => Err(refused.into()),
    }
}

/// A Bounty, or `None` when no account of the program is there.
fn read_bounty_if_any(call: &Call, bounty: &Address) -> Result<Option<BountyAccount>> {
    let read = call.accounts(&[*bounty], Commitment::Confirmed, None)?;
    match decode_bounty(bounty, read.value.first().and_then(Option::as_ref)) {
        Ok(bounty) => Ok(Some(bounty)),
        Err(refused) if is_absent(&refused) => Ok(None),
        Err(refused) => Err(refused.into()),
    }
}

/// A solver's Submission, or `None` when no account of the program is there (lamports sent to the
/// address do not make one), and the slot the answer reflects.
fn read_submission(
    call: &Call,
    bounty: &Address,
    solver: &Address,
    commitment: Commitment,
    min_slot: Option<u64>,
) -> Result<(Option<SubmissionAccount>, u64)> {
    let (address, _) = derive_submission(bounty, solver);
    let read = call.accounts(&[address], commitment, min_slot)?;
    match decode_submission(&address, read.value.first().and_then(Option::as_ref)) {
        Ok(submission) => Ok((Some(submission), read.context_slot)),
        Err(refused) if is_absent(&refused) => Ok((None, read.context_slot)),
        Err(refused) => Err(refused.into()),
    }
}

/// Whether an account of the program is at `address`.
fn program_account_exists(call: &Call, address: &Address, min_slot: Option<u64>) -> Result<bool> {
    let read = call.accounts(&[*address], Commitment::Confirmed, min_slot)?;
    Ok(read
        .value
        .first()
        .and_then(Option::as_ref)
        .is_some_and(|a| a.owner == SUDOKU_BOUNTY_ID))
}

fn cap_for(options: &ActionOptions, bounty: &BountyAccount) -> u64 {
    options
        .max_priority_fee_lamports
        .unwrap_or_else(|| default_fee_cap(bounty.asset == AssetKind::Sol, bounty.prize_per_winner))
}

pub(crate) fn spec<'a>(
    shared: &Shared,
    actor: &'a Actor,
    options: &ActionOptions,
    label: TransactionLabel,
    fee_accounts: Vec<Address>,
    fee_cap: u64,
    max_signings: Option<u32>,
) -> Spec<'a> {
    Spec {
        label,
        transaction: shared.next_transaction(),
        actor,
        anchor: None,
        fee_accounts,
        fee_cap: options.max_priority_fee_lamports.unwrap_or(fee_cap),
        max_signings,
        progress: options.on_progress.clone(),
    }
}

/// Ends an action: reports its outcome, and waits for finalization when asked.
fn finish<T>(
    options: &ActionOptions,
    action: Action,
    result: Result<T>,
    landed: impl Fn(&T) -> Option<&Landed>,
) -> Result<T> {
    let progress = &options.on_progress;
    match &result {
        Ok(value) => match landed(value) {
            Some(landed) => {
                report(
                    progress,
                    Progress::Ended {
                        action,
                        outcome: Outcome::Landed,
                        signatures: landed.signatures.clone(),
                    },
                );
                if options.wait_for_finalization {
                    landed.finalization.wait();
                }
            }
            None => report(
                progress,
                Progress::Ended {
                    action,
                    outcome: Outcome::NotSent,
                    signatures: Vec::new(),
                },
            ),
        },
        Err(error) => {
            let (outcome, signatures) = match error {
                Error::OutcomeUnknown(unknown) => (
                    Outcome::Unknown,
                    unknown.attempts.iter().map(|a| a.signature).collect(),
                ),
                Error::TransactionFailed(failed) => (Outcome::Failed, vec![failed.signature]),
                _ => (Outcome::Failed, Vec::new()),
            };
            report(
                progress,
                Progress::Ended {
                    action,
                    outcome,
                    signatures,
                },
            );
        }
    }
    result
}

// -------------------------------------------------------------------- create

pub(crate) fn create_bounty(
    shared: &Shared,
    input: CreateBounty,
    options: &ActionOptions,
) -> Result<CreatedBounty> {
    let (mint, per_winner) = validate_create(&input)?;
    let call = shared.call(&options.abort);
    let actor = shared.actor()?;
    let id = match input.id {
        Some(id) => id,
        None => random_id()?,
    };
    let (derived, _) = derive_bounty(&actor.address, id);
    let result = create_landed(
        shared,
        &call,
        &actor,
        &input,
        options,
        id,
        derived,
        mint.is_none(),
        per_winner,
    );
    finish(options, Action::CreateBounty, result, |created| {
        Some(&created.transaction)
    })
}

#[allow(clippy::too_many_arguments)]
fn create_landed(
    shared: &Shared,
    call: &Call,
    actor: &Actor,
    input: &CreateBounty,
    options: &ActionOptions,
    id: u64,
    derived: Address,
    sol: bool,
    per_winner: u64,
) -> Result<CreatedBounty> {
    let last: RefCell<Option<(Address, Deadlines, Option<AssetDescription>)>> = RefCell::new(None);
    let mut hooks = Hooks::new(|_| {
        // A Bounty at this address already: an earlier call with this id may have landed. Nothing
        // is sent, and the error carries the address. Lamports sent to the address beforehand
        // leave a system account, which is no bounty.
        if program_account_exists(call, &derived, None)? {
            return Err(Error::BountyExists(Box::new(BountyExists {
                bounty: derived,
                id,
                failed: None,
            })));
        }
        let plan = build_create(call, input, &actor.address, id)?;
        *last.borrow_mut() = Some((plan.bounty, plan.deadlines, plan.mint));
        Ok(plan.prepared)
    });
    hooks.can_resend = Some(Box::new(|| {
        let Some((_, deadlines, _)) = last.borrow().clone() else {
            return Ok(true);
        };
        let now = call.clock(Commitment::Confirmed)?.now;
        Ok(match input.schedule.mode() {
            AdmissionMode::CommitReveal => {
                deadlines.commit_deadline.saturating_sub(now) >= MIN_COMMIT_WINDOW
            }
            AdmissionMode::Proof => {
                deadlines.reveal_deadline.saturating_sub(now) >= MIN_PROOF_WINDOW
            }
        })
    }));
    let spec = spec(
        shared,
        actor,
        options,
        TransactionLabel::CreateBounty,
        vec![derived],
        default_fee_cap(sol, per_winner),
        Some(MAX_SIGNINGS),
    );
    match land(call, &spec, &mut hooks) {
        Ok(landed) => {
            let (bounty, deadlines, mint) = last.borrow_mut().take().ok_or_else(|| {
                invalid_state(StateReason::NoSubmission, "landed without building")
            })?;
            Ok(CreatedBounty {
                bounty,
                id,
                deadlines,
                mint,
                transaction: landed,
            })
        }
        // The caller needs the address and the id to look for this bounty, and to call again with
        // the same id (spec 7.2 "How a call ends").
        Err(Error::OutcomeUnknown(mut unknown)) => {
            unknown.created = Some((derived, id));
            Err(Error::OutcomeUnknown(unknown))
        }
        // A failure of the create: another call with this id may have landed first. When a Bounty
        // is at the address now, the error says so.
        Err(Error::TransactionFailed(failed))
            if matches!(
                failed.stage,
                FailureStage::Simulation | FailureStage::Execution
            ) =>
        {
            // A landed failure binds the read to the slot it ran in. A read that fails, or an
            // abort, does not hide the failure: the original error is returned.
            let exists = program_account_exists(call, &derived, failed.slot).unwrap_or(false);
            if exists {
                Err(Error::BountyExists(Box::new(BountyExists {
                    bounty: derived,
                    id,
                    failed: Some(*failed),
                })))
            } else {
                Err(Error::TransactionFailed(failed))
            }
        }
        Err(error) => Err(error),
    }
}

// -------------------------------------------------------------------- commit

/// Releases the guard on a pending commit on every way out, a panic included.
struct PendingGuard<'a> {
    shared: &'a Shared,
    key: (Address, Address),
}

impl Drop for PendingGuard<'_> {
    fn drop(&mut self) {
        self.shared.release_pending(&self.key);
    }
}

pub(crate) fn commit(
    shared: &Shared,
    input: Commit<'_>,
    options: &ActionOptions,
) -> Result<CommitResult> {
    let actor = shared.actor()?;
    let key = (input.bounty, actor.address);
    if !shared.claim_pending(key) {
        return Err(Error::CommitPending {
            bounty: input.bounty,
            solver: actor.address,
        });
    }
    let _guard = PendingGuard { shared, key };
    let call = shared.call(&options.abort);
    let signed: RefCell<Vec<Signature>> = RefCell::default();
    let result = run_commit(shared, &call, &actor, &input, options, &signed);
    // A failed commit reports the signatures that were sent.
    let reported = match &result {
        Err(Error::OutcomeUnknown(_)) | Ok(_) => None,
        Err(_) => Some(signed.borrow().clone()),
    };
    if let (Err(error), Some(signatures)) = (&result, reported) {
        if !matches!(error, Error::TransactionFailed(_)) || !signatures.is_empty() {
            report(
                &options.on_progress,
                Progress::Ended {
                    action: Action::Commit,
                    outcome: Outcome::Failed,
                    signatures,
                },
            );
        }
        return result;
    }
    finish(options, Action::Commit, result, |r| r.transaction.as_ref())
}

fn later(a: Option<u64>, b: Option<u64>) -> Option<u64> {
    a.max(b)
}

fn run_commit(
    shared: &Shared,
    call: &Call,
    actor: &Actor,
    input: &Commit<'_>,
    options: &ActionOptions,
    signed: &RefCell<Vec<Signature>>,
) -> Result<CommitResult> {
    let solver = actor.address;
    let key = (input.bounty, solver);
    let filter = crate::stores::SolutionFilter {
        bounty: Some(input.bounty),
        solver: Some(solver),
    };

    // Entries held for this bounty and solver, in the store and in the client's memory.
    let mut held: Vec<(Arc<dyn SolutionStore>, StoredSolution)> = Vec::new();
    for (index, store) in shared.stores().into_iter().enumerate() {
        match store.list(&filter) {
            Ok(entries) => held.extend(entries.into_iter().map(|e| (Arc::clone(store), e))),
            Err(error) if index == 0 && !input.allow_memory_only => return Err(error.into()),
            Err(_) => {}
        }
    }

    // The latest slot in which a commit for this pair is known to have landed.
    let mut landed_slot = shared.landed_slot(&key);
    for (_, entry) in &held {
        landed_slot = later(landed_slot, entry.landed_slot);
    }

    // Commits sent earlier, also before a restart, must have landed or expired first.
    let earlier: Vec<SignedAttempt> = held.iter().flat_map(|(_, e)| e.pending.clone()).collect();
    if !earlier.is_empty() {
        let settled = crate::landing::settle(call, &earlier)?;
        landed_slot = later(landed_slot, settled);
        for (store, entry) in &held {
            if entry.pending.is_empty() {
                continue;
            }
            // Cleared in the store that holds the entry; only the slot of a landed commit stays.
            // A resolved attempt left in the entry is settled again, harmlessly, next time.
            let signatures: Vec<Signature> = entry.pending.iter().map(|p| p.signature).collect();
            let _ = store.clear_pending(&entry.id, &signatures, settled);
        }
    }
    if let Some(slot) = landed_slot {
        shared.note_landed(key, slot);
    }

    // Old answers (spec 7.2): decide on a Bounty and a Submission that reflect that slot. The
    // clock first, for the default read time only: nothing tells a deadline before the Bounty is
    // read, and a clock that cannot be read says the node is not usable.
    let clock = call.clock(Commitment::Confirmed)?;
    let bounty = read_bounty(call, &input.bounty, Commitment::Confirmed, landed_slot)?;
    require_mode(&bounty, AdmissionMode::CommitReveal)?;
    if clock.now >= bounty.commit_deadline {
        return Err(wrong_phase(
            ProgramError::CommitClosed,
            "Commits closed at the commit deadline.",
            clock.now,
            None,
            Some(bounty.commit_deadline),
        ));
    }
    // From here a failing read is repeated for the time left until the deadline, by the last clock
    // read plus the pauses since.
    let call = call.within(secs(bounty.commit_deadline.saturating_sub(clock.now)));
    let call = &call;
    bounty.board.check_solution(input.solution)?;
    let commitment = compute_commitment(&input.bounty, &solver, input.solution);
    let id = SolutionId {
        bounty: input.bounty,
        solver,
        created_slot: bounty.created_slot,
        commitment,
    };

    // The guard on committing again (spec 7.2): a Submission of this instance in state Committed.
    let (submission, submission_slot) = read_submission(
        call,
        &input.bounty,
        &solver,
        Commitment::Confirmed,
        landed_slot,
    )?;
    let entry = StoredSolution {
        id,
        solution: input.solution.to_vec(),
        pending: Vec::new(),
        landed_slot: None,
    };
    let store_used: RefCell<Arc<dyn SolutionStore>> = RefCell::new(Arc::clone(shared.store()));
    let put = || -> Result<()> {
        match shared.store().put(&entry) {
            Ok(_) => Ok(()),
            Err(error) if !input.allow_memory_only => Err(error.into()),
            Err(_) => {
                *store_used.borrow_mut() = Arc::clone(shared.memory());
                shared.memory().put(&entry)?;
                Ok(())
            }
        }
    };
    if let Some(held) = submission.filter(|s| s.bounty_created_slot == bounty.created_slot) {
        if held.state == SubmissionState::Verified {
            return Err(invalid_state(
                StateReason::AlreadyVerified,
                "This solver's submission on this bounty is already verified. Committing again \
                 would replace it and lose the win.",
            ));
        }
        if held.commitment == commitment {
            put()?;
            // This commit is on the chain: the slot of the read that found it is recorded as the
            // slot it landed by, so a later reveal knows a commit landed here.
            shared.note_landed(key, submission_slot);
            // The record stays missing on failure, which is the safe side.
            let _ = store_used
                .borrow()
                .clear_pending(&id, &[], Some(submission_slot));
            return Ok(CommitResult {
                commitment,
                seq: Some(held.seq),
                storage: store_used.borrow().kind(),
                transaction: None,
            });
        }
        // `replace` names the commitment the caller agreed to replace, or allows any (spec 7.2).
        let agreed = match input.replace {
            Replace::Any => true,
            Replace::Commitment(named) => named == held.commitment,
            Replace::No => false,
        };
        if !agreed {
            return Err(Error::ReplaceRequired {
                existing_commitment: held.commitment,
                seq: held.seq,
            });
        }
    }

    // Stored before it is signed, never over an entry of another identity.
    put()?;
    let built = build_commit(&bounty, &solver, commitment);
    let result = land_commit(
        shared,
        call,
        actor,
        options,
        &bounty,
        built,
        &entry,
        &store_used,
        signed,
        input.allow_memory_only,
    );
    match result {
        Ok(landed) => {
            // The outcome is known: remove the records, keep the slot (spec 7.2 "Pending commits").
            shared.note_landed(key, landed.slot);
            let _ = store_used
                .borrow()
                .clear_pending(&id, &landed.signatures, Some(landed.slot));
            let seq = read_seq(call, &input.bounty, &solver, landed.slot);
            Ok(CommitResult {
                commitment,
                seq,
                storage: store_used.borrow().kind(),
                transaction: Some(landed),
            })
        }
        Err(error) => {
            let ours = signed.borrow().clone();
            if !matches!(error, Error::OutcomeUnknown(_)) && !ours.is_empty() {
                // The outcome is known: remove this call's records from the entry, which stays
                // (spec 7.2 "Pending commits"). Nothing signed means no record, and a rewrite
                // could overwrite one another process adds (14.1). A failure here is ignored.
                let _ = store_used.borrow().clear_pending(&id, &ours, None);
            }
            Err(error)
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn land_commit(
    shared: &Shared,
    call: &Call,
    actor: &Actor,
    options: &ActionOptions,
    bounty: &BountyAccount,
    built: Prepared,
    entry: &StoredSolution,
    store_used: &RefCell<Arc<dyn SolutionStore>>,
    signed: &RefCell<Vec<Signature>>,
    allow_memory_only: bool,
) -> Result<Landed> {
    let mut hooks = Hooks::new(|_| Ok(built.clone()));
    hooks.can_sign_again = Some(Box::new(|| {
        Ok(call.clock(Commitment::Confirmed)?.now < bounty.commit_deadline)
    }));
    hooks.deadline_error = Some(Box::new(|| {
        wrong_phase(
            ProgramError::CommitClosed,
            "Commits closed before any version of the commit landed.",
            bounty.commit_deadline,
            None,
            Some(bounty.commit_deadline),
        )
    }));
    hooks.before_send = Some(Box::new(|attempt: &SignedAttempt| {
        let used = Arc::clone(&store_used.borrow());
        match used.add_pending(&entry.id, attempt) {
            Ok(()) => {}
            Err(error) => {
                if !allow_memory_only || Arc::ptr_eq(&used, shared.memory()) {
                    return Err(error.into());
                }
                *store_used.borrow_mut() = Arc::clone(shared.memory());
                shared.memory().put(entry)?;
                shared.memory().add_pending(&entry.id, attempt)?;
            }
        }
        // Listed only once recorded: a signature whose record failed was never sent.
        signed.borrow_mut().push(attempt.signature);
        Ok(())
    }));
    let spec = spec(
        shared,
        actor,
        options,
        TransactionLabel::Commit,
        vec![bounty.address],
        default_fee_cap(bounty.asset == AssetKind::Sol, bounty.prize_per_winner),
        None,
    );
    land(call, &spec, &mut hooks)
}

/// Reads the sequence number back. The commit has landed: failing to read it must not turn that
/// into a failure.
fn read_seq(call: &Call, bounty: &Address, solver: &Address, slot: u64) -> Option<u32> {
    let call = call.new_with_time(SEQ_READ_TIME);
    read_submission(&call, bounty, solver, Commitment::Confirmed, Some(slot))
        .ok()
        .and_then(|(submission, _)| submission)
        .map(|s| s.seq)
}

// -------------------------------------------------------------------- reveal

/// Why a reveal found that an earlier one landed.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Earlier {
    Verified,
    Closed,
}

/// A reveal that sent nothing.
fn not_sent(outcome: RevealOutcome, seq: Option<u32>) -> RevealResult {
    RevealResult {
        outcome,
        transaction: None,
        seq,
        claimed: false,
        claim_due: outcome != RevealOutcome::SubmissionClosed,
        prize: None,
        claim_skipped: None,
    }
}

/// The reason a claim part was left out, for a vault or destination that cannot be paid.
fn skip_reason(error: &Error) -> Option<ClaimSkipped> {
    let Error::TokenAccount(error) = error else {
        return None;
    };
    Some(if error.role == TokenAccountRole::Vault {
        ClaimSkipped::VaultUnusable
    } else {
        match error.reason {
            TokenAccountReason::Frozen => ClaimSkipped::DestinationFrozen,
            TokenAccountReason::MemoRequired => ClaimSkipped::DestinationMemoRequired,
            TokenAccountReason::WrongOwner => ClaimSkipped::DestinationWrongOwner,
            _ => ClaimSkipped::DestinationUnusable,
        }
    })
}

fn program_error_of(error: &Error) -> Option<ProgramError> {
    match error {
        Error::TransactionFailed(failed) => failed.program_error(),
        _ => None,
    }
}

/// Whether a stored solution records a commit of this solver that landed on this bounty instance.
fn records_landed_commit(
    shared: &Shared,
    bounty: &Address,
    solver: &Address,
    created_slot: u64,
) -> bool {
    let filter = crate::stores::SolutionFilter {
        bounty: Some(*bounty),
        solver: Some(*solver),
    };
    shared.stores().into_iter().any(|store| {
        // A store that cannot be read records nothing here.
        store.list(&filter).is_ok_and(|entries| {
            entries
                .iter()
                .any(|e| e.id.created_slot == created_slot && e.landed_slot.is_some())
        })
    })
}

pub(crate) fn reveal(
    shared: &Shared,
    input: Reveal<'_>,
    options: &ActionOptions,
) -> Result<RevealResult> {
    let actor = shared.actor()?;
    let call = shared.call(&options.abort);
    let result = run_reveal(shared, &call, &actor, &input, options);
    finish(options, Action::Reveal, result, |r| r.transaction.as_ref())
}

/// The Bounty at finalized commitment, for a reveal (spec 7.2 "Chain time, not local time"). One
/// that is absent at finalized and present at confirmed was created moments ago, so reveals cannot
/// be open: a reveal that waits reads again, with the usual growing pauses, for as long as failed
/// reads are repeated or until it is aborted, and fails with `RevealNotOpen` when the Bounty is
/// still not finalized then, as one that does not wait does at once. Nothing is decided from the
/// confirmed read but that.
fn read_bounty_finalized_for_reveal(
    call: &Call,
    bounty_address: &Address,
    wait_for_opening: bool,
) -> Result<BountyAccount> {
    let limit = call.env.read_timeout;
    let mut pause = FIRST_PAUSE;
    let mut waited = Duration::ZERO;
    loop {
        let read = call.accounts(&[*bounty_address], Commitment::Finalized, None)?;
        let absent =
            match decode_bounty(bounty_address, read.value.first().and_then(Option::as_ref)) {
                Ok(bounty) => return Ok(bounty),
                Err(refused) if is_absent(&refused) => refused,
                Err(refused) => return Err(refused.into()),
            };
        let confirmed = call.accounts(&[*bounty_address], Commitment::Confirmed, None)?;
        let Ok(created) = decode_bounty(
            bounty_address,
            confirmed.value.first().and_then(Option::as_ref),
        ) else {
            return Err(absent.into());
        };
        require_mode(&created, AdmissionMode::CommitReveal)?;
        if !wait_for_opening || waited >= limit {
            let clock = call.clock(Commitment::Finalized)?;
            return Err(wrong_phase(
                ProgramError::RevealNotOpen,
                "Reveals are not open yet: the bounty was created moments ago and is not finalized.",
                clock.now,
                Some(created.commit_deadline.saturating_add(REVEAL_GAP)),
                None,
            ));
        }
        let step = pause.min(limit - waited);
        call.sleep(step)?;
        waited += step;
        pause = pause.saturating_mul(2).min(MAX_PAUSE);
    }
}

/// The gate: nothing containing the solution is built, simulated or sent until the Clock sysvar,
/// read at finalized commitment, is at or past `commit_deadline + REVEAL_GAP` (spec 6, row 3).
/// Returns the Bounty as read after the wait, the call to go on with, and whether it waited.
fn reveal_gate(
    call: &Call,
    bounty_address: &Address,
    wait_for_opening: bool,
) -> Result<(BountyAccount, Call)> {
    // Until a clock is read no deadline is known, so the first reads end after the default read
    // time. After that, reads that fail are repeated until the reveal deadline by the last clock
    // read plus the time since, or until an abort: a reveal that is only waiting for its time goes
    // on.
    let mut bounty = read_bounty_finalized_for_reveal(call, bounty_address, wait_for_opening)?;
    require_mode(&bounty, AdmissionMode::CommitReveal)?;
    let mut waiting = call.clone();
    let mut waited = false;
    let gate_clock = loop {
        let clock = waiting.clock(Commitment::Finalized)?;
        waiting = call.within(secs(bounty.reveal_deadline.saturating_sub(clock.now)));
        let opens_at = bounty.commit_deadline.saturating_add(REVEAL_GAP);
        if clock.now >= bounty.reveal_deadline || bounty.refunded {
            return Err(wrong_phase(
                ProgramError::RevealClosed,
                "Reveals are closed.",
                clock.now,
                None,
                Some(bounty.reveal_deadline),
            ));
        }
        if clock.now >= opens_at {
            break clock.now;
        }
        if !wait_for_opening {
            return Err(wrong_phase(
                ProgramError::RevealNotOpen,
                "Reveals are not open yet by the chain's finalized clock.",
                clock.now,
                Some(opens_at),
                None,
            ));
        }
        // Nothing else can change before the opening time: sleep until the clock can have reached
        // it.
        waiting.sleep(secs(
            opens_at.saturating_sub(clock.now).clamp(MIN_WAIT, MAX_WAIT),
        ))?;
        waited = true;
    };
    let call = waiting.within(secs(bounty.reveal_deadline.saturating_sub(gate_clock)));
    // After a wait, the Bounty may have changed (the winners list moves): read it again.
    if waited {
        bounty = read_bounty(&call, bounty_address, Commitment::Finalized, None)?;
        require_mode(&bounty, AdmissionMode::CommitReveal)?;
    }
    Ok((bounty, call))
}

/// The solution to reveal: the one given, which must give the Submission's commitment, or the
/// stored one.
fn solution_for(
    shared: &Shared,
    input: &Reveal<'_>,
    solver: &Address,
    submission: &SubmissionAccount,
    cells: usize,
) -> Result<Vec<u8>> {
    match input.solution {
        Some(given) => {
            if compute_commitment(&input.bounty, solver, given) != submission.commitment {
                return Err(Error::SolutionMismatch);
            }
            Ok(given.to_vec())
        }
        None => find_stored_solution(shared, submission, cells)?
            .map(|(entry, _)| entry.solution)
            .ok_or(Error::SolutionNotFound {
                commitment: submission.commitment,
            }),
    }
}

fn run_reveal(
    shared: &Shared,
    call: &Call,
    actor: &Actor,
    input: &Reveal<'_>,
    options: &ActionOptions,
) -> Result<RevealResult> {
    let solver = actor.address;
    let (bounty, call) = reveal_gate(call, &input.bounty, input.wait_for_opening)?;
    let call = &call;
    let (submission, _) =
        read_submission(call, &input.bounty, &solver, Commitment::Finalized, None)?;
    let Some(submission) = submission else {
        // Gone: paid or closed. When the stored solution records a commit that landed on this
        // bounty instance, the Submission existed, so the answer is "gone"; without such a record
        // there is nothing to reveal (spec 7.2 "Revealing again").
        if records_landed_commit(shared, &input.bounty, &solver, bounty.created_slot) {
            return Ok(not_sent(RevealOutcome::SubmissionClosed, None));
        }
        return Err(invalid_state(
            StateReason::NoSubmission,
            "This solver has no submission on this bounty: either no commit was made, or the \
             Submission was paid or closed.",
        ));
    };
    if !belongs_to(&bounty, &submission) {
        return Err(invalid_state(
            StateReason::StaleSubmission,
            "The submission belongs to an earlier bounty at this address.",
        ));
    }
    // `Verified` on this instance: an earlier reveal landed. Nothing is revealed again, no stored
    // solution is needed, and the call goes on to a claim that is due.
    let finalized_verified = submission.state == SubmissionState::Verified;
    let mut solution = Vec::new();
    if !finalized_verified {
        solution = solution_for(
            shared,
            input,
            &solver,
            &submission,
            bounty.board.cells().len(),
        )?;
        bounty.board.check_solution(&solution)?;
        if !can_still_win(&bounty, submission.seq) {
            return Err(invalid_state(
                StateReason::CannotWin,
                "The winners list is full of lower sequence numbers, so this submission can no \
                 longer win.",
            ));
        }
    }

    let also_claims = input.claim && submission.seq < u32::from(bounty.max_winners);
    let claim_skipped: RefCell<Option<ClaimSkipped>> = RefCell::new(if !input.claim {
        Some(ClaimSkipped::NotRequested)
    } else if also_claims {
        None
    } else {
        Some(ClaimSkipped::SeqNotBelowWinners)
    });
    let earlier: Cell<Option<Earlier>> = Cell::new(None);

    let attempt = |with_claim: bool| -> Result<(Landed, bool)> {
        let claim_included = Cell::new(false);
        let mut hooks = Hooks::new(|_| {
            // Revealing again (spec 7.2): before each signature, read the Submission at confirmed
            // commitment. The call's marks keep every read at or after the finalized slots it has
            // seen, so no commit can land after that slot, and what shows here is the outcome of an
            // earlier reveal.
            let (now, _) =
                read_submission(call, &input.bounty, &solver, Commitment::Confirmed, None)?;
            match now {
                None => {
                    earlier.set(Some(Earlier::Closed));
                    return Err(Error::Aborted);
                }
                Some(s) if s.state == SubmissionState::Verified && belongs_to(&bounty, &s) => {
                    earlier.set(Some(Earlier::Verified));
                    return Err(Error::Aborted);
                }
                Some(_) => {}
            }
            let mut claim: Option<ClaimPart> = None;
            claim_included.set(false);
            if with_claim {
                match build_claim_part(call, &bounty, &submission, true, &actor.payer_address) {
                    Ok(part) => {
                        claim = Some(part);
                        claim_included.set(true);
                    }
                    Err(error) => match skip_reason(&error) {
                        Some(reason) => *claim_skipped.borrow_mut() = Some(reason),
                        None => return Err(error),
                    },
                }
            }
            build_reveal(&bounty, &submission, &solver, &solution, claim)
        });
        hooks.label = Some(Box::new(|| {
            if claim_included.get() {
                TransactionLabel::RevealAndClaim
            } else {
                TransactionLabel::Reveal
            }
        }));
        hooks.can_sign_again = Some(Box::new(|| {
            Ok(call.clock(Commitment::Confirmed)?.now < bounty.reveal_deadline)
        }));
        hooks.deadline_error = Some(Box::new(|| {
            wrong_phase(
                ProgramError::RevealClosed,
                "Reveals closed before any version of the reveal landed.",
                bounty.reveal_deadline,
                None,
                Some(bounty.reveal_deadline),
            )
        }));
        let mut spec = spec(
            shared,
            actor,
            options,
            TransactionLabel::Reveal,
            vec![bounty.address],
            cap_for(options, &bounty),
            None,
        );
        spec.anchor = Some((SUDOKU_BOUNTY_ID, REVEAL_DISCRIMINATOR));
        let landed = land(call, &spec, &mut hooks)?;
        Ok((landed, claim_included.get()))
    };

    // An earlier reveal landed: nothing is revealed again, and a claim that is due goes on.
    let after_earlier = |reason: Earlier| -> Result<RevealResult> {
        let (outcome, seq) = match reason {
            Earlier::Closed => {
                return Ok(not_sent(
                    RevealOutcome::SubmissionClosed,
                    Some(submission.seq),
                ))
            }
            Earlier::Verified => (RevealOutcome::AlreadyVerified, Some(submission.seq)),
        };
        if !input.claim {
            return Ok(RevealResult {
                claim_skipped: Some(ClaimSkipped::NotRequested),
                ..not_sent(outcome, seq)
            });
        }
        // The claim keeps the slots this call has seen and has its own time for failed reads.
        let paid = claim_landed(
            shared,
            &call.with_fresh_budget(),
            actor,
            &Claim {
                bounty: input.bounty,
                solver: None,
            },
            options,
        );
        match paid {
            Ok(paid) => Ok(RevealResult {
                outcome,
                prize: Some(paid.prize),
                transaction: Some(paid.transaction),
                seq,
                claimed: true,
                claim_due: false,
                claim_skipped: None,
            }),
            // A prize that cannot be claimed yet: the claim stays due.
            Err(Error::WrongPhase(phase)) if phase.program_error == ProgramError::ClaimNotOpen => {
                Ok(RevealResult {
                    claim_skipped: Some(ClaimSkipped::SeqNotBelowWinners),
                    ..not_sent(outcome, seq)
                })
            }
            // Paid by somebody else between the two reads: as for a Submission that is gone.
            Err(Error::InvalidState {
                reason: StateReason::NoSubmission,
                ..
            }) => Ok(not_sent(RevealOutcome::SubmissionClosed, seq)),
            // Not among the winners: nothing is due.
            Err(Error::InvalidState {
                reason: StateReason::NotAWinner,
                ..
            }) => Ok(RevealResult {
                claim_skipped: Some(ClaimSkipped::NotAWinner),
                claim_due: false,
                ..not_sent(outcome, seq)
            }),
            Err(
                error @ (Error::InvalidState { .. }
                | Error::WrongPhase(_)
                | Error::TokenAccount(_)
                | Error::TransactionFailed(_)),
            ) => Ok(RevealResult {
                claim_skipped: Some(
                    skip_reason(&error)
                        .unwrap_or_else(|| ClaimSkipped::ClaimFailed(program_error_of(&error))),
                ),
                ..not_sent(outcome, seq)
            }),
            Err(error) => Err(error),
        }
    };

    if finalized_verified {
        return after_earlier(Earlier::Verified);
    }

    let landed = attempt(also_claims).or_else(|error| {
        // The reveal sits at `anchor` of the signed message; a failure at a later position, a token
        // account creation included, is in the claim part, whether the simulation or the landed
        // transaction reported it. The reveal is then signed again alone, at once.
        let failed_on_claim = match &error {
            Error::TransactionFailed(failed) => {
                also_claims
                    && matches!(
                        failed.stage,
                        FailureStage::Simulation | FailureStage::Execution
                    )
                    && matches!(
                        (failed.anchor, failed.failure.as_ref().and_then(|f| f.instruction)),
                        (Some(anchor), Some(position)) if position > anchor
                    )
            }
            _ => false,
        };
        if !failed_on_claim || earlier.get().is_some() {
            return Err(error);
        }
        *claim_skipped.borrow_mut() = Some(ClaimSkipped::ClaimFailed(program_error_of(&error)));
        attempt(false)
    });
    let (landed, claimed) = match landed {
        Ok(landed) => landed,
        Err(error) => {
            if let Some(reason) = earlier.get() {
                return after_earlier(reason);
            }
            // `AlreadyVerified` from a simulation or a landing is answered like a Verified
            // Submission; when the other version of the reveal took effect, the error is not one.
            let already_verified = program_error_of(&error) == Some(ProgramError::AlreadyVerified);
            // After any failure at the reveal instruction itself, the Submission is read again:
            // another version of this reveal may have landed first (spec 7.2 "Revealing again").
            if let Error::TransactionFailed(failed) = &error {
                let at_reveal = matches!(
                    failed.stage,
                    FailureStage::Simulation | FailureStage::Execution
                ) && failed.anchor.is_some()
                    && failed.failure.as_ref().and_then(|f| f.instruction) == failed.anchor;
                if at_reveal || already_verified {
                    // A landed failure binds the read to the slot it ran in. Unreadable, or
                    // aborted: the failure stands.
                    if let Ok((again, _)) = read_submission(
                        call,
                        &input.bounty,
                        &solver,
                        Commitment::Confirmed,
                        failed.slot,
                    ) {
                        match again {
                            None => return after_earlier(Earlier::Closed),
                            Some(s)
                                if s.state == SubmissionState::Verified
                                    && belongs_to(&bounty, &s) =>
                            {
                                return after_earlier(Earlier::Verified)
                            }
                            Some(_) => {}
                        }
                    } else if already_verified {
                        // Unreadable: the program's own answer stands.
                        return after_earlier(Earlier::Verified);
                    }
                }
            }
            return Err(error);
        }
    };
    Ok(RevealResult {
        outcome: RevealOutcome::Revealed,
        transaction: Some(landed),
        seq: Some(submission.seq),
        claimed,
        claim_due: !claimed,
        prize: claimed.then_some(bounty.prize_per_winner),
        claim_skipped: if claimed {
            None
        } else {
            claim_skipped.into_inner()
        },
    })
}

// --------------------------------------------------------------------- claim

/// What a claim checks before it signs: the Bounty and the solver's Submission, which must be
/// verified, a winner, and due.
fn claim_checks(
    call: &Call,
    bounty_address: &Address,
    solver: &Address,
) -> Result<(BountyAccount, SubmissionAccount)> {
    let bounty = read_bounty(call, bounty_address, Commitment::Confirmed, None)?;
    require_mode(&bounty, AdmissionMode::CommitReveal)?;
    let clock = call.clock(Commitment::Confirmed)?;
    let (submission, _) =
        read_submission(call, bounty_address, solver, Commitment::Confirmed, None)?;
    let Some(submission) = submission else {
        return Err(invalid_state(
            StateReason::NoSubmission,
            "The solver has no submission here; it may already have been paid.",
        ));
    };
    if !belongs_to(&bounty, &submission) {
        return Err(invalid_state(
            StateReason::StaleSubmission,
            "The submission belongs to an earlier bounty.",
        ));
    }
    if submission.state != SubmissionState::Verified {
        return Err(invalid_state(
            StateReason::NotVerified,
            "The submission has not been revealed.",
        ));
    }
    if !is_winner(&bounty, submission.seq) {
        return Err(invalid_state(
            StateReason::NotAWinner,
            "The submission is not in the winners list.",
        ));
    }
    if clock.now < bounty.reveal_deadline && submission.seq >= u32::from(bounty.max_winners) {
        return Err(wrong_phase(
            ProgramError::ClaimNotOpen,
            "This prize can be claimed from the reveal deadline.",
            clock.now,
            Some(bounty.reveal_deadline),
            None,
        ));
    }
    Ok((bounty, submission))
}

/// A claim without its report of the outcome, for `claim` and for a reveal that finds its claim
/// due.
fn claim_landed(
    shared: &Shared,
    call: &Call,
    actor: &Actor,
    input: &Claim,
    options: &ActionOptions,
) -> Result<ClaimResult> {
    let solver = input.solver.unwrap_or(actor.address);
    let (bounty, submission) = claim_checks(call, &input.bounty, &solver)?;
    let signs = solver == actor.address;
    let mut hooks = Hooks::new(|_| {
        Ok(build_claim(build_claim_part(
            call,
            &bounty,
            &submission,
            signs,
            &actor.payer_address,
        )?))
    });
    let spec = spec(
        shared,
        actor,
        options,
        TransactionLabel::Claim,
        vec![bounty.address],
        cap_for(options, &bounty),
        Some(MAX_SIGNINGS),
    );
    let landed = land(call, &spec, &mut hooks)?;
    Ok(ClaimResult {
        solver,
        prize: bounty.prize_per_winner,
        rent_returned: submission.lamports,
        transaction: landed,
    })
}

pub(crate) fn claim(shared: &Shared, input: Claim, options: &ActionOptions) -> Result<ClaimResult> {
    let actor = shared.actor()?;
    let call = shared.call(&options.abort);
    let result = claim_landed(shared, &call, &actor, &input, options);
    finish(options, Action::Claim, result, |r| Some(&r.transaction))
}

// --------------------------------------------------------------------- close

/// What a close checks before it signs: the Bounty, which only its creator closes, and the time.
fn close_checks(call: &Call, bounty_address: &Address, creator: &Address) -> Result<BountyAccount> {
    let bounty = read_bounty(call, bounty_address, Commitment::Confirmed, None)?;
    if bounty.creator != *creator {
        return Err(invalid_state(
            StateReason::NotCreator,
            "Only the bounty's creator can close it.",
        ));
    }
    let clock = call.clock(Commitment::Confirmed)?;
    if clock.now < bounty.reveal_deadline && bounty.claimed != bounty.max_winners {
        return Err(wrong_phase(
            ProgramError::CloseNotAllowed,
            match bounty.mode {
                AdmissionMode::CommitReveal => {
                    "A bounty closes from the reveal deadline, or once every prize is paid."
                }
                AdmissionMode::Proof => {
                    "A proof-mode bounty closes from its expiry, or once every prize is paid."
                }
            },
            clock.now,
            Some(bounty.reveal_deadline),
            None,
        ));
    }
    Ok(bounty)
}

pub(crate) fn close_bounty(
    shared: &Shared,
    bounty_address: &Address,
    options: &ActionOptions,
) -> Result<CloseBountyResult> {
    let result = (|| {
        let actor = shared.actor()?;
        let call = shared.call(&options.abort);
        let bounty = close_checks(&call, bounty_address, &actor.address)?;
        let plan: RefCell<Option<(u64, bool)>> = RefCell::new(None);
        let mut hooks = Hooks::new(|_| {
            let balance = read_vault_balance(&call, &bounty)?;
            let built = build_close(
                &call,
                &bounty,
                &actor.address,
                &actor.payer_address,
                balance,
            )?;
            *plan.borrow_mut() = Some((built.refund, built.closes_accounts));
            Ok(built.prepared)
        });
        let spec = spec(
            shared,
            &actor,
            options,
            TransactionLabel::CloseBounty,
            vec![bounty.address],
            cap_for(options, &bounty),
            Some(MAX_SIGNINGS),
        );
        let landed = land(&call, &spec, &mut hooks)?;
        let (refunded, predicted) = plan.borrow().unwrap_or((0, false));
        // Keep the prediction when the bounty cannot be read again.
        let closed = call
            .accounts(&[bounty.address], Commitment::Confirmed, Some(landed.slot))
            .ok()
            .map_or(predicted, |read| {
                decode_bounty(&bounty.address, read.value.first().and_then(Option::as_ref))
                    .err()
                    .is_some_and(|refused: InvalidAccount| is_absent(&refused))
            });
        Ok(CloseBountyResult {
            refunded,
            closed,
            unpaid_winners: if closed {
                0
            } else {
                crate::admission::unpaid_winners(&bounty)
            },
            transaction: landed,
        })
    })();
    finish(options, Action::CloseBounty, result, |r| {
        Some(&r.transaction)
    })
}

// ------------------------------------------------------------- recover rent

/// Whether a submission will never be paid, so its rent can be recovered. The program allows more
/// (it would close a Committed submission at any time); the SDK refuses to close one that can
/// still be revealed or paid.
fn recoverable(bounty: Option<&BountyAccount>, submission: &SubmissionAccount, now: i64) -> bool {
    let Some(bounty) = bounty else {
        return true;
    };
    if !belongs_to(bounty, submission) {
        return true;
    }
    match submission.state {
        SubmissionState::Committed => {
            now >= bounty.reveal_deadline
                || bounty.refunded
                || (now >= bounty.commit_deadline.saturating_add(REVEAL_GAP)
                    && !can_still_win(bounty, submission.seq))
        }
        SubmissionState::Verified => !is_winner(bounty, submission.seq),
    }
}

/// Whether `close_winner_record` would close the record: no Bounty is at its address, or another
/// instance is (spec 15.10).
fn record_recoverable(bounty: Option<&BountyAccount>, record: &WinnerRecordAccount) -> bool {
    bounty.is_none_or(|bounty| bounty.created_slot != record.bounty_created_slot)
}

/// What `recover_rent` closes.
enum Closable {
    Upload(ProofUploadAccount),
    Submission(SubmissionAccount),
    Record(WinnerRecordAccount),
}

/// A proof upload first, at any time; then the Submission when it will never be paid, else the
/// winner record when its bounty instance is gone (spec 7.5 "Winner records"). With none, the
/// refusal of the Submission comes first.
fn recover_checks(call: &Call, bounty_address: &Address, solver: &Address) -> Result<Closable> {
    let (upload, _) = derive_proof_upload(bounty_address, solver);
    if let Some(upload) = read_upload(call, &upload, None)? {
        return Ok(Closable::Upload(upload));
    }
    let (submission, _) =
        read_submission(call, bounty_address, solver, Commitment::Confirmed, None)?;
    let mut bounty_read: Option<Option<BountyAccount>> = None;
    let mut refused = None;
    if let Some(submission) = submission {
        let bounty = read_bounty_if_any(call, bounty_address)?;
        let clock = call.clock(Commitment::Confirmed)?;
        if recoverable(bounty.as_ref(), &submission, clock.now) {
            return Ok(Closable::Submission(submission));
        }
        refused = Some(invalid_state(
            StateReason::NotRecoverable,
            "This submission can still be revealed or paid, so its rent cannot be recovered yet.",
        ));
        bounty_read = Some(bounty);
    }
    let Some(record) = read_winner_record(call, bounty_address, solver, None)? else {
        return Err(refused.unwrap_or_else(|| {
            invalid_state(
                StateReason::NoSubmission,
                "This solver has no submission on this bounty: either no commit was made, or the \
                 Submission was paid or closed.",
            )
        }));
    };
    let bounty = match bounty_read {
        Some(bounty) => bounty,
        None => read_bounty_if_any(call, bounty_address)?,
    };
    if record_recoverable(bounty.as_ref(), &record) {
        return Ok(Closable::Record(record));
    }
    Err(refused.unwrap_or_else(|| {
        invalid_state(
            StateReason::NotRecoverable,
            "This wallet's winner record belongs to the bounty as it is now, and keeps the wallet \
             from winning it again: its rent can be recovered once the bounty is closed.",
        )
    }))
}

impl Closable {
    fn build(&self, solver: &Address) -> Prepared {
        match self {
            Self::Upload(upload) => build_close_upload(solver, &upload.address),
            Self::Submission(submission) => build_close_submission(solver, submission),
            Self::Record(record) => build_close_winner_record(solver, record),
        }
    }

    fn rent(&self) -> u64 {
        match self {
            Self::Upload(upload) => upload.lamports,
            Self::Submission(submission) => submission.lamports,
            Self::Record(record) => record.lamports,
        }
    }
}

pub(crate) fn recover_rent(
    shared: &Shared,
    bounty_address: &Address,
    options: &ActionOptions,
) -> Result<RecoverRentResult> {
    let result = (|| {
        let actor = shared.actor()?;
        let call = shared.call(&options.abort);
        let closable = recover_checks(&call, bounty_address, &actor.address)?;
        // Held while the upload is closed, so that no `solve` of this client starts on it.
        let key = (*bounty_address, actor.address);
        let _guard = match closable {
            Closable::Upload(_) => Some(shared.claim_upload(key).ok_or(Error::UploadInUse {
                bounty: *bounty_address,
                solver: actor.address,
            })?),
            _ => None,
        };
        let (account, label) = match closable {
            Closable::Upload(_) => (RentAccount::ProofUpload, TransactionLabel::CloseProofUpload),
            Closable::Submission(_) => (RentAccount::Submission, TransactionLabel::CloseSubmission),
            Closable::Record(_) => (
                RentAccount::WinnerRecord,
                TransactionLabel::CloseWinnerRecord,
            ),
        };
        let mut hooks = Hooks::new(|_| Ok(closable.build(&actor.address)));
        let spec = spec(
            shared,
            &actor,
            options,
            label,
            vec![*bounty_address],
            recover_rent_fee_cap(closable.rent()),
            Some(MAX_SIGNINGS),
        );
        let landed = land(&call, &spec, &mut hooks)?;
        Ok(RecoverRentResult {
            account,
            rent_returned: closable.rent(),
            transaction: landed,
        })
    })();
    finish(options, Action::RecoverRent, result, |r| {
        Some(&r.transaction)
    })
}

// --------------------------------------------------------------------- solve

/// The bounty, the clock and the solver's winner record, read in one request (spec 7.5, step 1).
fn read_for_solve(
    call: &Call,
    bounty_address: &Address,
    solver: &Address,
) -> Result<(BountyAccount, i64, Option<WinnerRecordAccount>)> {
    let (record_address, _) = derive_winner_record(bounty_address, solver);
    let read = call.accounts(
        &[CLOCK, *bounty_address, record_address],
        Commitment::Confirmed,
        None,
    )?;
    let snapshot = |i: usize| read.value.get(i).and_then(Option::as_ref);
    let record = match decode_winner_record(&record_address, snapshot(2)) {
        Ok(record) => Some(record),
        Err(refused) if is_absent(&refused) => None,
        Err(refused) => return Err(refused.into()),
    };
    let bounty =
        match decode_bounty(bounty_address, snapshot(1)) {
            Ok(bounty) => bounty,
            // The winner record outlives the Bounty, and says that this wallet won there.
            Err(refused) if is_absent(&refused) && record.is_some() => return Err(invalid_state(
                StateReason::AlreadyWon,
                "The bounty is closed, and this wallet's winner record shows that it won a bounty \
                 at this address. The record's rent can be recovered.",
            )),
            Err(refused) => return Err(refused.into()),
        };
    let now = clock_of(snapshot(0))?.now;
    Ok((bounty, now, record))
}

/// The refusals of spec 7.5 before proving, in its order: a wallet that has won this instance, a
/// bounty that has expired or is full, a wrong solution, a scheme without a registered prover for
/// the board size, and for a token bounty a token account that cannot be paid.
fn solve_checks(
    shared: &Shared,
    call: &Call,
    actor: &Actor,
    bounty: &BountyAccount,
    now: i64,
    record: Option<&WinnerRecordAccount>,
    solution: &[u8],
) -> Result<Arc<dyn SolutionProver>> {
    // First, because a win may have taken the last slot, and outlasts the expiry.
    if record.is_some_and(|record| won_this_instance(bounty, record)) {
        return Err(invalid_state(
            StateReason::AlreadyWon,
            "This wallet has won this bounty already, and was paid.",
        ));
    }
    if now >= bounty.reveal_deadline || bounty.refunded {
        return Err(wrong_phase(
            ProgramError::BountyExpired,
            "The bounty has expired: it took proofs until its expiry.",
            now,
            None,
            Some(bounty.reveal_deadline),
        ));
    }
    if bounty.winner_count >= bounty.max_winners {
        return Err(invalid_state(
            StateReason::BountyFull,
            "Every winner slot of this bounty is taken.",
        ));
    }
    bounty.board.check_solution(solution)?;
    let (scheme, box_side) = (bounty.scheme.unwrap_or(0), bounty.board.box_side());
    let prover = shared
        .prover_for(scheme, box_side)
        .ok_or(Error::ProverRequired { scheme, box_side })?;
    check_payout(call, bounty, &actor.address, &actor.payer_address)?;
    Ok(prover)
}

fn prover_error(scheme: u16, box_side: u8, error: ProverError) -> Error {
    match error {
        ProverError::Aborted => Error::Aborted,
        source => Error::Prover {
            scheme,
            box_side,
            source,
        },
    }
}

/// Proves on a thread of its own, so that an abort ends the call at once (spec 7.5, step 2). The
/// thread keeps the only copy of the solution it was given and drops it when the prover returns.
fn prove_on_thread(
    call: &Call,
    prover: Arc<dyn SolutionProver>,
    bounty: &BountyAccount,
    solver: Address,
    solution: &[u8],
) -> Result<Vec<u8>> {
    let (scheme, box_side) = (bounty.scheme.unwrap_or(0), bounty.board.box_side());
    let givens = bounty.board.cells().to_vec();
    let solution = solution.to_vec();
    let abort = call.abort.clone();
    let pending = Pending::spawn(&*call.env.scheduler, "prove", move || {
        prover.prove(ProveInput {
            box_side,
            givens: &givens,
            solution: &solution,
            wallet: solver,
            abort: &abort,
        })
    });
    loop {
        match pending.wait(&*call.env.scheduler, PROVE_WAIT, &call.abort) {
            Ran::Answer(answer) => return answer.map_err(|e| prover_error(scheme, box_side, e)),
            Ran::Dropped => {
                return Err(prover_error(
                    scheme,
                    box_side,
                    ProverError::Failed("the prover's thread ended without a proof".to_owned()),
                ))
            }
            Ran::Aborted => return Err(Error::Aborted),
            Ran::TimedOut => {}
        }
    }
}

pub(crate) fn solve(
    shared: &Shared,
    input: Solve<'_>,
    options: &ActionOptions,
) -> Result<SolveResult> {
    let actor = shared.actor()?;
    let call = shared.call(&options.abort);
    let (bounty, now, record) = match read_for_solve(&call, &input.bounty, &actor.address) {
        Ok(read) => read,
        Err(error) => {
            return finish(options, Action::Solve, Err(error), |_: &ProofResult| None)
                .map(SolveResult::Proved)
        }
    };
    if bounty.mode == AdmissionMode::CommitReveal {
        let commit_input = Commit {
            bounty: input.bounty,
            solution: input.solution,
            replace: input.replace,
            allow_memory_only: input.allow_memory_only,
        };
        return commit(shared, commit_input, options).map(SolveResult::Committed);
    }
    let result = run_solve(
        shared,
        &call,
        &actor,
        &bounty,
        now,
        record.as_ref(),
        input.solution,
        options,
    );
    finish(options, Action::Solve, result, |r| r.transaction.as_ref()).map(SolveResult::Proved)
}

#[allow(clippy::too_many_arguments)]
fn run_solve(
    shared: &Shared,
    call: &Call,
    actor: &Actor,
    bounty: &BountyAccount,
    now: i64,
    record: Option<&WinnerRecordAccount>,
    solution: &[u8],
    options: &ActionOptions,
) -> Result<ProofResult> {
    let prover = solve_checks(shared, call, actor, bounty, now, record, solution)?;
    let (scheme, box_side) = (bounty.scheme.unwrap_or(0), bounty.board.box_side());
    let uploaded = is_uploaded(scheme);
    // One `solve` of this client at a time writes this wallet's upload on the bounty.
    let guard = if uploaded {
        let key = (bounty.address, actor.address);
        Some(shared.claim_upload(key).ok_or(Error::UploadInUse {
            bounty: bounty.address,
            solver: actor.address,
        })?)
    } else {
        None
    };
    let progress = &options.on_progress;
    report(progress, Progress::ProvingStarted { scheme, box_side });
    let started = Instant::now();
    let proof = prove_on_thread(call, prover, bounty, actor.address, solution)?;
    let proving_time = started.elapsed();
    if uploaded && proof.len() > MAX_UPLOADED_PROOF {
        let message = format!(
            "it returned {} bytes, more than a proof of this scheme can have",
            proof.len()
        );
        return Err(prover_error(scheme, box_side, ProverError::Failed(message)));
    }
    report(
        progress,
        Progress::Proved {
            scheme,
            box_side,
            duration: proving_time,
            proof_len: proof.len(),
        },
    );
    let fee_cap = cap_for(options, bounty);
    let mut upload = guard
        .as_ref()
        .map(|_| Upload::new(shared, call, actor, bounty, options, fee_cap, &proof));
    let result = submit_proof(
        shared,
        call,
        actor,
        bounty,
        options,
        &proof,
        upload.as_mut(),
    );
    if upload.is_some() && closes_upload(&result) {
        close_after(shared, call, actor, &bounty.address, options, fee_cap);
    }
    let (winner_record, _) = derive_winner_record(&bounty.address, &actor.address);
    let won = |outcome: ProofOutcome, transaction: Option<Landed>| ProofResult {
        outcome,
        prize: bounty.prize_per_winner,
        scheme,
        proving_time,
        proof_len: proof.len(),
        winner_record,
        transaction,
    };
    result.map(|landed| match landed {
        Some(landed) => won(ProofOutcome::Won, Some(landed)),
        None => won(ProofOutcome::WonEarlier, None),
    })
}

/// Whether the scheme's proof is uploaded before it is submitted (spec 7.5).
fn is_uploaded(scheme: u16) -> bool {
    proof_scheme(scheme).is_some_and(|scheme| scheme.uploaded)
}

/// Whether the upload is closed after a `solve` that ended so (spec 7.5). The transaction that wins
/// closes it itself. While a submission may still land, or the chain or the signer cannot be asked,
/// it stays. It also stays after another client of the wallet changed it: that one may still be
/// writing it.
fn closes_upload(result: &Result<Option<Landed>>) -> bool {
    match result {
        Ok(landed) => landed.is_none(),
        Err(
            Error::OutcomeUnknown(_)
            | Error::Aborted
            | Error::Network { .. }
            | Error::SigningFailed(_)
            | Error::InvalidState {
                reason: StateReason::UploadChanged,
                ..
            },
        ) => false,
        Err(_) => true,
    }
}

/// Writes the proof to its upload when it has one, and lands the submission (spec 7.5, steps 3 and
/// 4). `None` is a win of this wallet that this call did not land itself.
fn submit_proof(
    shared: &Shared,
    call: &Call,
    actor: &Actor,
    bounty: &BountyAccount,
    options: &ActionOptions,
    proof: &[u8],
    mut upload: Option<&mut Upload<'_>>,
) -> Result<Option<Landed>> {
    let mut refused: Option<Error> = None;
    loop {
        if let Some(upload) = upload.as_mut() {
            match upload.write()? {
                Written::AlreadyWon => return Ok(None),
                Written::Ready { changed } => {
                    // The verifier refused the bytes the upload holds, and they are the proof's.
                    if let Some(error) = refused.take().filter(|_| !changed) {
                        return Err(error);
                    }
                }
            }
        }
        let source = match upload {
            Some(_) => ProofSource::Upload,
            None => ProofSource::Data(proof),
        };
        match land_submission(shared, call, actor, bounty, options, source) {
            Err(Error::TransactionFailed(failed))
                if upload.is_some()
                    && (matches!(
                        failed.program_error(),
                        Some(ProgramError::InvalidProof | ProgramError::InvalidProofLength)
                    ) || failed
                        .failure
                        .as_ref()
                        .is_some_and(|failure| failure.is_wrong_owner())) =>
            {
                // A late write of an earlier call, or another client, may have changed or closed
                // the upload after the last look.
                if let Some(upload) = upload.as_mut() {
                    upload.look_from(failed.slot);
                }
                refused = Some(Error::TransactionFailed(failed));
            }
            result => return result,
        }
    }
}

/// Lands one submission of the proof, signed again until the expiry.
fn land_submission(
    shared: &Shared,
    call: &Call,
    actor: &Actor,
    bounty: &BountyAccount,
    options: &ActionOptions,
    source: ProofSource<'_>,
) -> Result<Option<Landed>> {
    let (winner_record, _) = derive_winner_record(&bounty.address, &actor.address);
    // Before each signature after the first: the Bounty and the winner record again (step 4).
    let earlier = Cell::new(false);
    let mut hooks = Hooks::new(|signing| {
        if signing > 0 {
            let read = call.accounts(
                &[bounty.address, winner_record],
                Commitment::Confirmed,
                None,
            )?;
            let snapshot = |i: usize| read.value.get(i).and_then(Option::as_ref);
            let Some(current) = still_open(bounty, snapshot(0), &winner_record, snapshot(1))?
            else {
                earlier.set(true);
                return Err(Error::Aborted);
            };
            return build_submit_proof(
                call,
                &current,
                &actor.address,
                &actor.payer_address,
                source,
            );
        }
        build_submit_proof(call, bounty, &actor.address, &actor.payer_address, source)
    });
    hooks.can_sign_again = Some(Box::new(|| {
        Ok(call.clock(Commitment::Confirmed)?.now < bounty.reveal_deadline)
    }));
    hooks.deadline_error = Some(Box::new(|| {
        expired_before_landing(bounty, bounty.reveal_deadline)
    }));
    let spec = spec(
        shared,
        actor,
        options,
        TransactionLabel::SubmitProof,
        vec![bounty.address],
        cap_for(options, bounty),
        None,
    );
    match land(call, &spec, &mut hooks) {
        Ok(landed) => Ok(Some(landed)),
        Err(_) if earlier.get() => Ok(None),
        Err(Error::TransactionFailed(failed))
            if matches!(
                failed.program_error(),
                Some(ProgramError::AlreadyWon | ProgramError::BountyFull)
            ) =>
        {
            // A win of this wallet that this call did not land: the record shows it (step 4). The
            // program looks for a full bounty first, so a win that took the last slot fails a later
            // version with `BountyFull`. A landed failure binds the read to its slot, and the read
            // has two minutes of its own. Another answer, an unreadable record or an abort: the
            // program's own answer stands.
            let reread = call.with_fresh_budget();
            match read_winner_record(&reread, &bounty.address, &actor.address, failed.slot) {
                Ok(Some(held)) if won_this_instance(bounty, &held) => Ok(None),
                _ => Err(Error::TransactionFailed(failed)),
            }
        }
        Err(error) => Err(error),
    }
}

// ----------------------------------------------------- instruction-level forms

fn built(prepared: Prepared) -> BuiltInstructions {
    BuiltInstructions {
        instructions: prepared.instructions,
        compute_units: prepared.compute_units,
    }
}

pub(crate) fn built_create(shared: &Shared, input: &CreateBounty) -> Result<BuiltCreate> {
    validate_create(input)?;
    let actor = shared.actor()?;
    let call = shared.call(&crate::abort::AbortSignal::new());
    let id = match input.id {
        Some(id) => id,
        None => random_id()?,
    };
    let (derived, _) = derive_bounty(&actor.address, id);
    if program_account_exists(&call, &derived, None)? {
        return Err(Error::BountyExists(Box::new(BountyExists {
            bounty: derived,
            id,
            failed: None,
        })));
    }
    let plan = build_create(&call, input, &actor.address, id)?;
    Ok(BuiltCreate {
        built: built(plan.prepared),
        bounty: plan.bounty,
        id,
        deadlines: plan.deadlines,
    })
}

pub(crate) fn built_commit(
    shared: &Shared,
    bounty_address: &Address,
    solution: &[u8],
) -> Result<BuiltInstructions> {
    let actor = shared.actor()?;
    let call = shared.call(&crate::abort::AbortSignal::new());
    let clock = call.clock(Commitment::Confirmed)?;
    let bounty = read_bounty(&call, bounty_address, Commitment::Confirmed, None)?;
    require_mode(&bounty, AdmissionMode::CommitReveal)?;
    if clock.now >= bounty.commit_deadline {
        return Err(wrong_phase(
            ProgramError::CommitClosed,
            "Commits closed at the commit deadline.",
            clock.now,
            None,
            Some(bounty.commit_deadline),
        ));
    }
    bounty.board.check_solution(solution)?;
    let commitment = compute_commitment(bounty_address, &actor.address, solution);
    Ok(built(build_commit(&bounty, &actor.address, commitment)))
}

pub(crate) fn built_reveal(shared: &Shared, input: &Reveal<'_>) -> Result<BuiltInstructions> {
    let actor = shared.actor()?;
    let call = shared.call(&crate::abort::AbortSignal::new());
    let (bounty, call) = reveal_gate(&call, &input.bounty, false)?;
    let (submission, _) = read_submission(
        &call,
        &input.bounty,
        &actor.address,
        Commitment::Finalized,
        None,
    )?;
    let Some(submission) = submission else {
        return Err(invalid_state(
            StateReason::NoSubmission,
            "This solver has no submission on this bounty: either no commit was made, or the \
             Submission was paid or closed.",
        ));
    };
    if !belongs_to(&bounty, &submission) {
        return Err(invalid_state(
            StateReason::StaleSubmission,
            "The submission belongs to an earlier bounty at this address.",
        ));
    }
    if submission.state == SubmissionState::Verified {
        return Err(invalid_state(
            StateReason::AlreadyVerified,
            "The submission is revealed already.",
        ));
    }
    let solution = solution_for(
        shared,
        input,
        &actor.address,
        &submission,
        bounty.board.cells().len(),
    )?;
    bounty.board.check_solution(&solution)?;
    if !can_still_win(&bounty, submission.seq) {
        return Err(invalid_state(
            StateReason::CannotWin,
            "The winners list is full of lower sequence numbers, so this submission can no longer \
             win.",
        ));
    }
    let claim = if input.claim && submission.seq < u32::from(bounty.max_winners) {
        match build_claim_part(&call, &bounty, &submission, true, &actor.payer_address) {
            Ok(part) => Some(part),
            Err(error) if skip_reason(&error).is_some() => None,
            Err(error) => return Err(error),
        }
    } else {
        None
    };
    Ok(built(build_reveal(
        &bounty,
        &submission,
        &actor.address,
        &solution,
        claim,
    )?))
}

pub(crate) fn built_claim(shared: &Shared, input: &Claim) -> Result<BuiltInstructions> {
    let actor = shared.actor()?;
    let call = shared.call(&crate::abort::AbortSignal::new());
    let solver = input.solver.unwrap_or(actor.address);
    let (bounty, submission) = claim_checks(&call, &input.bounty, &solver)?;
    let part = build_claim_part(
        &call,
        &bounty,
        &submission,
        solver == actor.address,
        &actor.payer_address,
    )?;
    Ok(built(build_claim(part)))
}

pub(crate) fn built_close(shared: &Shared, bounty_address: &Address) -> Result<BuiltInstructions> {
    let actor = shared.actor()?;
    let call = shared.call(&crate::abort::AbortSignal::new());
    let bounty = close_checks(&call, bounty_address, &actor.address)?;
    let balance = read_vault_balance(&call, &bounty)?;
    Ok(built(
        build_close(
            &call,
            &bounty,
            &actor.address,
            &actor.payer_address,
            balance,
        )?
        .prepared,
    ))
}

pub(crate) fn built_recover(
    shared: &Shared,
    bounty_address: &Address,
) -> Result<BuiltInstructions> {
    let actor = shared.actor()?;
    let call = shared.call(&crate::abort::AbortSignal::new());
    let closable = recover_checks(&call, bounty_address, &actor.address)?;
    // As `recover_rent`: not while a `solve` of this client writes the upload. One that starts after
    // this returns is not seen.
    let key = (*bounty_address, actor.address);
    let _guard = match closable {
        Closable::Upload(_) => Some(shared.claim_upload(key).ok_or(Error::UploadInUse {
            bounty: *bounty_address,
            solver: actor.address,
        })?),
        _ => None,
    };
    Ok(built(closable.build(&actor.address)))
}

pub(crate) fn built_solve(
    shared: &Shared,
    bounty_address: &Address,
    solution: &[u8],
) -> Result<BuiltInstructions> {
    let actor = shared.actor()?;
    let call = shared.call(&crate::abort::AbortSignal::new());
    let (bounty, now, record) = read_for_solve(&call, bounty_address, &actor.address)?;
    if bounty.mode == AdmissionMode::CommitReveal {
        return built_commit(shared, bounty_address, solution);
    }
    if is_uploaded(bounty.scheme.unwrap_or(0)) {
        return Err(invalid_state(
            StateReason::UploadRequired,
            "The proof of this bounty's scheme does not fit one transaction. Use the client's \
             `solve`, which uploads it first.",
        ));
    }
    let prover = solve_checks(
        shared,
        &call,
        &actor,
        &bounty,
        now,
        record.as_ref(),
        solution,
    )?;
    let (scheme, box_side) = (bounty.scheme.unwrap_or(0), bounty.board.box_side());
    let proof = prover
        .prove(ProveInput {
            box_side,
            givens: bounty.board.cells(),
            solution,
            wallet: actor.address,
            abort: &call.abort,
        })
        .map_err(|error| prover_error(scheme, box_side, error))?;
    Ok(built(build_submit_proof(
        &call,
        &bounty,
        &actor.address,
        &actor.payer_address,
        ProofSource::Data(&proof),
    )?))
}
