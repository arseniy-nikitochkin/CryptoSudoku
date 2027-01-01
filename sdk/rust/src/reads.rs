//! Reads that need no wallet: the status of a bounty, listings, a mint's description, and the
//! pruning of stored solutions (spec 7.2, 7.3, 7.5, 8).

use solana_address::Address;
use sudoku_bounty_client::SUDOKU_BOUNTY_ID;

use crate::abort::AbortSignal;
use crate::accounts::{
    decode_bounty, decode_proof_upload, decode_submission, decode_winner_record, derive_submission,
    derive_winner_record, is_absent, mode_byte, won_this_instance, BOUNTY_CREATOR_OFFSET,
    BOUNTY_MODE_OFFSET, BOUNTY_SIZE, BOUNTY_TAG, PROOF_UPLOAD_SOLVER_OFFSET, PROOF_UPLOAD_TAG,
    SUBMISSION_BOUNTY_OFFSET, SUBMISSION_SIZE, SUBMISSION_SOLVER_OFFSET, SUBMISSION_TAG,
    WINNER_RECORD_BOUNTY_OFFSET, WINNER_RECORD_SIZE, WINNER_RECORD_SOLVER_OFFSET,
    WINNER_RECORD_TAG,
};
use crate::admission::{
    admission_for, belongs_to, is_winner, refundable, unpaid_winners, Holdings,
};
use crate::assets::read_mint;
use crate::client::Shared;
use crate::commitment::compute_commitment;
use crate::error::{AccountReason, InvalidAccount};
use crate::error::{Error, Result};
use crate::programs::CLOCK;
use crate::retry::{clock_of, Call};
use crate::schedule::REVEAL_GAP;
use crate::stores::{SolutionFilter, StoreKind, StoredSolution};
use crate::transport::{AccountFilter, Commitment};
use crate::types::{
    AdmissionMode, AssetDescription, AssetKind, BountyAccount, BountyFilter, BountyStatus,
    Deadlines, ProofUploadAccount, SolverStatus, StatusOptions, SubmissionAccount,
    SubmissionListing, SubmissionState, WinnerRecordAccount, WinnerRecordFilter,
    WinnerRecordListing,
};

/// The deadlines of a bounty: in proof mode the expiry alone, in `reveal_deadline`.
fn deadlines_of(account: &BountyAccount) -> Deadlines {
    match account.mode {
        AdmissionMode::CommitReveal => Deadlines {
            commit_deadline: account.commit_deadline,
            reveal_opens: account.commit_deadline.saturating_add(REVEAL_GAP),
            reveal_deadline: account.reveal_deadline,
        },
        AdmissionMode::Proof => Deadlines {
            commit_deadline: 0,
            reveal_opens: 0,
            reveal_deadline: account.reveal_deadline,
        },
    }
}

/// The status of a bounty from what was read. Pure.
fn compute_status(account: BountyAccount, now: i64, context_slot: u64) -> BountyStatus {
    let admission = admission_for(account.mode);
    BountyStatus {
        phase: admission.phase(&account, now),
        now,
        context_slot,
        deadlines: deadlines_of(&account),
        unpaid_winners: unpaid_winners(&account),
        winners_final: admission.winners_final(&account, now),
        refundable: refundable(&account),
        creator_action: admission.creator_action(&account, now),
        mint: None,
        solver: None,
        account,
    }
}

/// The stored solution that matches a Submission: same bounty, solver, commitment and
/// `bounty_created_slot` (spec 8 "Stored solutions"), and the kind of the store that holds it.
/// The solution has `cells` cells and gives the commitment; an entry where it does not is skipped,
/// as if it were absent, and the other stores are still looked at (spec 7.2 "Solution storage").
pub(crate) fn find_stored_solution(
    shared: &Shared,
    submission: &SubmissionAccount,
    cells: usize,
) -> Result<Option<(StoredSolution, StoreKind)>> {
    let filter = SolutionFilter {
        bounty: Some(submission.bounty),
        solver: Some(submission.solver),
    };
    let matching = |entry: &StoredSolution| {
        entry.id.created_slot == submission.bounty_created_slot
            && entry.id.commitment == submission.commitment
            && entry.solution.len() == cells
            && compute_commitment(&submission.bounty, &submission.solver, &entry.solution)
                == submission.commitment
    };
    // A store that cannot be listed does not hide a match in another one: a solution kept in
    // memory because the directory is broken must stay revealable. The error is returned only
    // when no store has a match.
    let mut failed = None;
    for store in shared.stores() {
        match store.list(&filter) {
            Ok(entries) => {
                if let Some(entry) = entries.into_iter().find(matching) {
                    return Ok(Some((entry, store.kind())));
                }
            }
            Err(error) => failed = failed.or(Some(error)),
        }
    }
    failed.map_or(Ok(None), |error| Err(error.into()))
}

/// The status of a bounty: phase, deadlines, winners, and the solver's own Submission, winner
/// record and next action. The clock, the Bounty, the Submission and the winner record come from
/// one request, so that they describe one moment; the mint of a token bounty is a second one.
pub(crate) fn status(
    shared: &Shared,
    bounty: &Address,
    options: &StatusOptions,
) -> Result<BountyStatus> {
    let call = shared.call(&options.abort);
    let solver = options.solver.or_else(|| shared.wallet_address());
    let submission_address = solver.map(|solver| derive_submission(bounty, &solver).0);
    let record_address = solver.map(|solver| derive_winner_record(bounty, &solver).0);
    let mut addresses = vec![CLOCK, *bounty];
    addresses.extend(submission_address);
    addresses.extend(record_address);
    let read = call.accounts(&addresses, options.commitment, options.min_context_slot)?;
    let snapshot = |i: usize| read.value.get(i).and_then(Option::as_ref);
    let account = decode_bounty(bounty, snapshot(1))?;
    let clock = clock_of(snapshot(0))?;
    let submission = match submission_address {
        Some(address) => match decode_submission(&address, snapshot(2)) {
            Ok(submission) => Some(submission),
            Err(refused) if is_absent(&refused) => None,
            Err(refused) => return Err(refused.into()),
        },
        None => None,
    };
    // The winner record belongs to the solver's side of a proof-mode bounty only (spec 7.5).
    let record = match record_address.filter(|_| account.mode == AdmissionMode::Proof) {
        Some(address) => match decode_winner_record(&address, snapshot(3)) {
            Ok(record) => Some(record),
            Err(refused) if is_absent(&refused) => None,
            Err(refused) => return Err(refused.into()),
        },
        None => None,
    };
    let mint = match (account.asset != AssetKind::Sol)
        .then_some(account.mint)
        .flatten()
    {
        // A closed or unreadable mint leaves the field empty; `describe_asset` says why.
        Some(mint) => match read_mint(&call, &mint, options.commitment) {
            Err(Error::Aborted) => return Err(Error::Aborted),
            read => read.ok().map(|read| read.description),
        },
        None => None,
    };
    let mut status = compute_status(account, clock.now, read.context_slot);
    status.mint = mint;
    let Some(solver) = solver else {
        return Ok(status);
    };
    let admission = admission_for(status.account.mode);
    let own = submission
        .as_ref()
        .is_some_and(|s| belongs_to(&status.account, s));
    let solution_stored = match &submission {
        Some(s) if own && s.state == SubmissionState::Committed => {
            find_stored_solution(shared, s, status.account.board.cells().len())
                .ok()
                .flatten()
                .map(|(_, kind)| kind)
        }
        _ => None,
    };
    let held = Holdings {
        submission: submission.as_ref(),
        record: record.as_ref(),
    };
    status.solver = Some(SolverStatus {
        solver,
        outcome: admission.solver_outcome(&status.account, held, clock.now),
        next_action: admission.solver_action(&status.account, held, clock.now),
        belongs_to_this_bounty: own,
        solution_stored,
        submission,
        winner_record: record,
    });
    Ok(status)
}

fn data_filters(size: usize, tag: u8) -> Vec<AccountFilter> {
    vec![
        AccountFilter::DataSize(size),
        AccountFilter::Bytes {
            offset: 0,
            bytes: vec![tag],
        },
    ]
}

fn address_filter(offset: usize, address: &Address) -> AccountFilter {
    AccountFilter::Bytes {
        offset,
        bytes: address.to_bytes().to_vec(),
    }
}

/// Lists the bounties this SDK can handle, in both modes or the one the filter names, with their
/// status. Accounts that are malformed, of another version or of an unknown mode are left out
/// (spec 7.2 "Mode-aware", 7.5 "Listings", 5.3 "Existence").
pub(crate) fn list_bounties(
    shared: &Shared,
    filter: &BountyFilter,
    abort: &AbortSignal,
) -> Result<Vec<BountyStatus>> {
    let call = shared.call(abort);
    let commitment = Commitment::Confirmed;
    let snapshots = if let Some(solver) = &filter.solver {
        // The bounties on which the solver has a Submission or a winner record (spec 7.5
        // "Listings"); a mode filter skips the kind of account the other mode has.
        let mut bounties: Vec<Address> = Vec::new();
        let mut add = |bounty: Address| {
            if !bounties.contains(&bounty) {
                bounties.push(bounty);
            }
        };
        if filter.mode != Some(AdmissionMode::Proof) {
            let mut filters = data_filters(SUBMISSION_SIZE, SUBMISSION_TAG);
            filters.push(address_filter(SUBMISSION_SOLVER_OFFSET, solver));
            for snapshot in &call.program_accounts(&SUDOKU_BOUNTY_ID, &filters, commitment)? {
                if let Ok(submission) = decode_submission(&snapshot.address, Some(snapshot)) {
                    add(submission.bounty);
                }
            }
        }
        if filter.mode != Some(AdmissionMode::CommitReveal) {
            let mut filters = data_filters(WINNER_RECORD_SIZE, WINNER_RECORD_TAG);
            filters.push(address_filter(WINNER_RECORD_SOLVER_OFFSET, solver));
            for snapshot in &call.program_accounts(&SUDOKU_BOUNTY_ID, &filters, commitment)? {
                if let Ok(record) = decode_winner_record(&snapshot.address, Some(snapshot)) {
                    add(record.bounty);
                }
            }
        }
        let read = call.accounts(&bounties, commitment, None)?;
        bounties.into_iter().zip(read.value).collect::<Vec<_>>()
    } else {
        let mut filters = data_filters(BOUNTY_SIZE, BOUNTY_TAG);
        if let Some(mode) = filter.mode {
            filters.push(AccountFilter::Bytes {
                offset: BOUNTY_MODE_OFFSET,
                bytes: vec![mode_byte(mode)],
            });
        }
        if let Some(creator) = &filter.creator {
            filters.push(address_filter(BOUNTY_CREATOR_OFFSET, creator));
        }
        call.program_accounts(&SUDOKU_BOUNTY_ID, &filters, commitment)?
            .into_iter()
            .map(|account| (account.address, Some(account)))
            .collect()
    };
    if snapshots.is_empty() {
        return Ok(Vec::new());
    }
    let clock_read = call.accounts(&[CLOCK], commitment, None)?;
    let clock = clock_of(clock_read.value.first().and_then(Option::as_ref))?;
    let mut out = Vec::new();
    for (address, snapshot) in &snapshots {
        let Ok(bounty) = decode_bounty(address, snapshot.as_ref()) else {
            continue;
        };
        let keep = filter.mode.is_none_or(|m| m == bounty.mode)
            && filter.creator.is_none_or(|c| c == bounty.creator)
            && filter.box_side.is_none_or(|b| b == bounty.board.box_side())
            && filter.asset.is_none_or(|a| a == bounty.asset)
            && filter.mint.is_none_or(|m| bounty.mint == Some(m));
        if !keep {
            continue;
        }
        let status = compute_status(bounty, clock.now, clock_read.context_slot);
        if filter.phases.is_empty() || filter.phases.contains(&status.phase) {
            out.push(status);
        }
    }
    Ok(out)
}

/// Lists the Submissions of a bounty instance by sequence number. A winner that appears here has
/// not been paid, since a claim closes the Submission (spec 5.3). Malformed accounts and those of
/// an earlier instance are left out.
pub(crate) fn list_submissions(
    shared: &Shared,
    bounty: &Address,
    abort: &AbortSignal,
) -> Result<Vec<SubmissionListing>> {
    let call = shared.call(abort);
    let commitment = Commitment::Confirmed;
    let read = call.accounts(&[CLOCK, *bounty], commitment, None)?;
    let account = decode_bounty(bounty, read.value.get(1).and_then(Option::as_ref))?;
    let clock = clock_of(read.value.first().and_then(Option::as_ref))?;
    let mut filters = data_filters(SUBMISSION_SIZE, SUBMISSION_TAG);
    filters.push(address_filter(SUBMISSION_BOUNTY_OFFSET, bounty));
    let snapshots = call.program_accounts(&SUDOKU_BOUNTY_ID, &filters, commitment)?;
    let mut out: Vec<SubmissionListing> = snapshots
        .iter()
        .filter_map(|snapshot| decode_submission(&snapshot.address, Some(snapshot)).ok())
        .filter(|submission| belongs_to(&account, submission))
        .map(|submission| {
            let winner = submission.state == SubmissionState::Verified
                && is_winner(&account, submission.seq);
            SubmissionListing {
                claimable: winner
                    && (submission.seq < u32::from(account.max_winners)
                        || clock.now >= account.reveal_deadline),
                is_winner: winner,
                submission,
            }
        })
        .collect();
    out.sort_by_key(|listing| listing.submission.seq);
    Ok(out)
}

/// Finds winner records (spec 7.5 "Winner records"). By bounty: the winners of that proof-mode
/// bounty's instance, none of them recoverable; a commit-reveal bounty is refused with
/// `UnsupportedMode(0)`. By solver: the records whose rent can be recovered, those whose bounty
/// instance no longer exists. Malformed accounts are left out, and so is a record whose address
/// holds a Bounty this SDK cannot read.
pub(crate) fn list_winner_records(
    shared: &Shared,
    filter: &WinnerRecordFilter,
    abort: &AbortSignal,
) -> Result<Vec<WinnerRecordListing>> {
    let call = shared.call(abort);
    let commitment = Commitment::Confirmed;
    let mut filters = data_filters(WINNER_RECORD_SIZE, WINNER_RECORD_TAG);
    match filter {
        WinnerRecordFilter::Bounty(address) => {
            let read = call.accounts(&[*address], commitment, None)?;
            let account = decode_bounty(address, read.value.first().and_then(Option::as_ref))?;
            if account.mode != AdmissionMode::Proof {
                return Err(InvalidAccount {
                    address: *address,
                    reason: AccountReason::UnsupportedMode(mode_byte(account.mode)),
                }
                .into());
            }
            filters.push(address_filter(WINNER_RECORD_BOUNTY_OFFSET, address));
            let snapshots = call.program_accounts(&SUDOKU_BOUNTY_ID, &filters, commitment)?;
            Ok(snapshots
                .iter()
                .filter_map(|snapshot| decode_winner_record(&snapshot.address, Some(snapshot)).ok())
                .filter(|record| won_this_instance(&account, record))
                .map(|record| WinnerRecordListing {
                    record,
                    recoverable: false,
                })
                .collect())
        }
        WinnerRecordFilter::Solver(solver) => {
            filters.push(address_filter(WINNER_RECORD_SOLVER_OFFSET, solver));
            let snapshots = call.program_accounts(&SUDOKU_BOUNTY_ID, &filters, commitment)?;
            let records: Vec<WinnerRecordAccount> = snapshots
                .iter()
                .filter_map(|snapshot| decode_winner_record(&snapshot.address, Some(snapshot)).ok())
                .collect();
            if records.is_empty() {
                return Ok(Vec::new());
            }
            let mut bounties: Vec<Address> = Vec::new();
            for record in &records {
                if !bounties.contains(&record.bounty) {
                    bounties.push(record.bounty);
                }
            }
            let read = call.accounts(&bounties, commitment, None)?;
            let mut out = Vec::new();
            for record in records {
                let snapshot = bounties
                    .iter()
                    .position(|b| *b == record.bounty)
                    .and_then(|i| read.value.get(i))
                    .and_then(Option::as_ref);
                let recoverable = match decode_bounty(&record.bounty, snapshot) {
                    Ok(bounty) => bounty.created_slot != record.bounty_created_slot,
                    Err(refused) => is_absent(&refused),
                };
                if recoverable {
                    out.push(WinnerRecordListing {
                        record,
                        recoverable,
                    });
                }
            }
            Ok(out)
        }
    }
}

/// The proof uploads of a solver (spec 7.5 "Winner records"). They have no one size, so only the
/// type and the solver are asked for. Malformed accounts are left out.
pub(crate) fn list_proof_uploads(
    shared: &Shared,
    solver: &Address,
    abort: &AbortSignal,
) -> Result<Vec<ProofUploadAccount>> {
    let call = shared.call(abort);
    let filters = [
        AccountFilter::Bytes {
            offset: 0,
            bytes: vec![PROOF_UPLOAD_TAG],
        },
        address_filter(PROOF_UPLOAD_SOLVER_OFFSET, solver),
    ];
    let snapshots = call.program_accounts(&SUDOKU_BOUNTY_ID, &filters, Commitment::Confirmed)?;
    Ok(snapshots
        .iter()
        .filter_map(|snapshot| decode_proof_upload(&snapshot.address, Some(snapshot)).ok())
        .map(|(upload, _)| upload)
        .collect())
}

/// Reads a mint and describes it (spec 5.6, 8).
pub(crate) fn describe_asset(
    shared: &Shared,
    mint: &Address,
    abort: &AbortSignal,
) -> Result<AssetDescription> {
    let call = shared.call(abort);
    Ok(read_mint(&call, mint, Commitment::Confirmed)?.description)
}

/// Deletes the stored solutions that spec 8 ("Stored solutions") allows deleting, judged on the
/// clock, the Bounty and the solver's Submission read together at finalized commitment, at or
/// after the slot the bounty was created in. Without such an answer the entry is kept. An entry
/// with a commit pending is kept, and so is one whose Bounty is malformed or of another version.
/// A read that still fails after its repeats ends the call; that entry and the ones after it stay.
pub(crate) fn prune_solutions(
    shared: &Shared,
    filter: &SolutionFilter,
    abort: &AbortSignal,
) -> Result<Vec<StoredSolution>> {
    let call = shared.call(abort);
    let store = shared.store();
    let mut deleted = Vec::new();
    for entry in store.list(filter)? {
        if entry.pending.is_empty() && may_delete(&call, &entry)? {
            store.delete(&entry.id)?;
            deleted.push(entry);
        }
    }
    Ok(deleted)
}

fn may_delete(call: &Call, entry: &StoredSolution) -> Result<bool> {
    let (submission_address, _) = derive_submission(&entry.id.bounty, &entry.id.solver);
    let read = call.accounts(
        &[CLOCK, entry.id.bounty, submission_address],
        Commitment::Finalized,
        Some(entry.id.created_slot),
    )?;
    let snapshot = |i: usize| read.value.get(i).and_then(Option::as_ref);
    let now = clock_of(snapshot(0))?.now;
    let bounty = match decode_bounty(&entry.id.bounty, snapshot(1)) {
        Ok(bounty) => bounty,
        Err(refused) => return Ok(is_absent(&refused)),
    };
    if bounty.created_slot != entry.id.created_slot
        || bounty.refunded
        || now >= bounty.reveal_deadline
    {
        return Ok(true);
    }
    if now < bounty.commit_deadline {
        return Ok(false);
    }
    match decode_submission(&submission_address, snapshot(2)) {
        Ok(held) => Ok(!(held.state == SubmissionState::Committed
            && held.bounty_created_slot == entry.id.created_slot
            && held.commitment == entry.id.commitment)),
        Err(refused) => Ok(is_absent(&refused)),
    }
}
