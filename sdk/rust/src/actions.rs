//! The actions (spec 7.3): create, commit, reveal, claim, close, recover rent. Each reads the
//! chain, checks early, builds the instructions and lands one transaction through
//! [`land`](crate::landing::land), which owns the rules of spec 7.2.

use std::cell::{Cell, RefCell};
use std::sync::Arc;
use std::time::Duration;

use solana_address::Address;
use solana_signature::Signature;
use sudoku_bounty_client::errors::SudokuBountyError as ProgramError;
use sudoku_bounty_client::instructions::REVEAL_DISCRIMINATOR;
use sudoku_bounty_client::SUDOKU_BOUNTY_ID;

use crate::accounts::{
    decode_bounty, decode_submission, derive_bounty, derive_submission, is_absent,
};
use crate::admission::{belongs_to, can_still_win, is_winner};
use crate::client::Shared;
use crate::commitment::compute_commitment;
use crate::error::{
    BountyExists, Error, FailureStage, InvalidAccount, Result, SignedAttempt, StateReason,
    TokenAccountReason, TokenAccountRole, WrongPhase,
};
use crate::fees::{default_fee_cap, recover_rent_fee_cap};
use crate::instructions::{
    build_claim, build_claim_part, build_close, build_close_submission, build_commit, build_create,
    build_reveal, random_id, read_vault_balance, validate_create, ClaimPart,
};
use crate::landing::{land, report, Actor, Hooks, Prepared, Spec};
use crate::progress::{Action, Outcome, Progress, TransactionLabel};
use crate::reads::find_stored_solution;
use crate::retry::{Call, FIRST_PAUSE, MAX_PAUSE};
use crate::schedule::REVEAL_GAP;
use crate::stores::{SolutionId, SolutionStore, StoredSolution};
use crate::transport::Commitment;
use crate::types::*;

/// Signatures allowed to an action other than commit and reveal (spec 7.2).
const MAX_SIGNINGS: u32 = 3;
/// A signed create is no longer resent once the clock is less than this before its commit
/// deadline (spec 5.2).
const MIN_COMMIT_WINDOW: i64 = 60;
/// How long reading the sequence number back is repeated.
const SEQ_READ_TIME: Duration = Duration::from_secs(15);
/// A reveal waits at most this long between clock reads, and at least this long.
const MAX_WAIT: i64 = 30;
const MIN_WAIT: i64 = 1;

// ------------------------------------------------------------------- helpers

fn secs(seconds: i64) -> Duration {
    Duration::from_secs(u64::try_from(seconds).unwrap_or(0))
}

fn invalid_state(reason: StateReason, message: &str) -> Error {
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

fn spec<'a>(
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
        Ok(deadlines.commit_deadline.saturating_sub(now) >= MIN_COMMIT_WINDOW)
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
            "A bounty closes from the reveal deadline, or once every prize is paid.",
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

fn recover_checks(
    call: &Call,
    bounty_address: &Address,
    solver: &Address,
) -> Result<SubmissionAccount> {
    let (submission, _) =
        read_submission(call, bounty_address, solver, Commitment::Confirmed, None)?;
    let Some(submission) = submission else {
        return Err(invalid_state(
            StateReason::NoSubmission,
            "This solver has no submission on this bounty: either no commit was made, or the \
             Submission was paid or closed.",
        ));
    };
    let read = call.accounts(&[*bounty_address], Commitment::Confirmed, None)?;
    let bounty = match decode_bounty(bounty_address, read.value.first().and_then(Option::as_ref)) {
        Ok(bounty) => Some(bounty),
        Err(refused) if is_absent(&refused) => None,
        Err(refused) => return Err(refused.into()),
    };
    let clock = call.clock(Commitment::Confirmed)?;
    if !recoverable(bounty.as_ref(), &submission, clock.now) {
        return Err(invalid_state(
            StateReason::NotRecoverable,
            "This submission can still be revealed or paid, so its rent cannot be recovered yet.",
        ));
    }
    Ok(submission)
}

pub(crate) fn recover_rent(
    shared: &Shared,
    bounty_address: &Address,
    options: &ActionOptions,
) -> Result<RecoverRentResult> {
    let result = (|| {
        let actor = shared.actor()?;
        let call = shared.call(&options.abort);
        let submission = recover_checks(&call, bounty_address, &actor.address)?;
        let mut hooks = Hooks::new(|_| Ok(build_close_submission(&actor.address, &submission)));
        let spec = spec(
            shared,
            &actor,
            options,
            TransactionLabel::CloseSubmission,
            vec![*bounty_address],
            recover_rent_fee_cap(submission.lamports),
            Some(MAX_SIGNINGS),
        );
        let landed = land(&call, &spec, &mut hooks)?;
        Ok(RecoverRentResult {
            rent_returned: submission.lamports,
            transaction: landed,
        })
    })();
    finish(options, Action::RecoverRent, result, |r| {
        Some(&r.transaction)
    })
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
    let submission = recover_checks(&call, bounty_address, &actor.address)?;
    Ok(built(build_close_submission(&actor.address, &submission)))
}
