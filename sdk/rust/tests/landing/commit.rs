//! Spec 7.2 "Pending commits" and "Committing again", and what a commit does with the stored
//! solution (8, "Stored solutions").

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use sudoku_bounty_sdk::*;

use crate::chain::*;
use crate::env::*;
use crate::world::*;

fn log_index(env: &Env, needle: &str) -> usize {
    env.world
        .log()
        .iter()
        .position(|l| l.contains(needle))
        .unwrap_or_else(|| env.fail(format!("no line with {needle:?} in the log")))
}

/// What an earlier process left in the store: the solution and the commits it sent for it.
fn seed(store: &dyn SolutionStore, env: &Env, solution: &[u8], attempts: &[SignedAttempt]) {
    let entry = StoredSolution {
        id: env.solution_id(solution),
        solution: solution.to_vec(),
        pending: Vec::new(),
        landed_slot: None,
    };
    store.put(&entry).expect("the store takes the entry");
    for attempt in attempts {
        store
            .add_pending(&entry.id, attempt)
            .expect("the store records the commit");
    }
}

/// A commit of the solver that landed, as an earlier process would have left it: the Submission
/// is on chain, and the signature has a status.
fn land_old_commit(env: &Env, solution: &[u8]) -> SignedAttempt {
    let signature = unique_signature();
    let height = env.world.processed_height() - 10;
    let mut spec = env.spec.clone();
    spec.commit_count = 1;
    env.world.put_bounty(&spec);
    let sub = SubmissionSpec::new(
        env.bounty,
        env.solver.address(),
        env.commitment_of(solution),
        0,
    );
    env.world.put_submission(&sub);
    env.world.add_landing(signature, height, None, 1, 32);
    SignedAttempt {
        signature,
        last_valid_block_height: env.world.processed_height() + 100,
    }
}

fn pending_error(env: &Env, error: Error) -> (solana_address::Address, solana_address::Address) {
    match error {
        Error::CommitPending { bounty, solver } => (bounty, solver),
        other => env.fail(format!("expected CommitPending, got {other:?}")),
    }
}

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        static N: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "sudoku-sdk-landing-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        TempDir(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

// ------------------------------------------------------- storing before signing, recording

#[test]
fn the_solution_is_stored_then_signed_then_recorded_then_sent() {
    let env = Env::commit_phase();
    let client = env.client();
    env.ok(env.commit(&client, &SOLUTION_A));
    let (put, signed, recorded, sent) = (
        log_index(&env, "store put"),
        log_index(&env, "solver signs"),
        log_index(&env, "store records pending"),
        log_index(&env, "send "),
    );
    assert!(put < signed, "the solution was stored after it was signed");
    assert!(
        signed < recorded,
        "the commit was recorded before it was signed"
    );
    assert!(
        recorded < sent,
        "the commit was sent before it was recorded"
    );
    let first = env.world.sent()[0].clone();
    let attempts = env.store.recorded.lock().expect("lock").clone();
    assert_eq!(
        attempts,
        vec![SignedAttempt {
            signature: first.signature,
            last_valid_block_height: first.last_valid
        }]
    );
}

#[test]
fn every_signature_is_recorded_before_it_is_sent() {
    let env = Env::commit_phase();
    env.world.policy(by_signing(vec![Fate::Drop], Fate::land()));
    let client = env.client();
    env.ok(env.commit(&client, &SOLUTION_A));
    let signatures = env.world.signatures();
    assert_eq!(signatures.len(), 2);
    for signature in &signatures {
        let recorded = log_index(&env, &format!("store records pending {signature}"));
        let sent = log_index(&env, &format!("send {signature}"));
        assert!(
            recorded < sent,
            "{signature} was sent before it was recorded"
        );
    }
}

#[test]
fn a_landed_commit_clears_its_record_and_keeps_the_solution_and_the_slot() {
    let env = Env::commit_phase();
    let client = env.client();
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    let entry = env.entry(&SOLUTION_A).expect("the solution is kept");
    assert_eq!(entry.solution, SOLUTION_A);
    assert!(entry.pending.is_empty(), "{:?}", entry.pending);
    assert_eq!(entry.landed_slot, result.transaction.map(|t| t.slot));
}

#[test]
fn an_unknown_outcome_keeps_the_solution_and_every_record() {
    let env = Env::commit_phase();
    env.world.drop_everything();
    let abort = AbortSignal::new();
    let trigger = abort.clone();
    env.world.after_ms(100_000, move |_| trigger.abort());
    let client = env.client();
    let error = env.err(env.commit_with(
        &client,
        &SOLUTION_A,
        Replace::No,
        ActionOptions {
            abort,
            ..ActionOptions::default()
        },
    ));
    let unknown = match error {
        Error::OutcomeUnknown(u) => *u,
        other => env.fail(format!("expected OutcomeUnknown, got {other:?}")),
    };
    let entry = env.entry(&SOLUTION_A).expect("the solution is kept");
    assert_eq!(entry.solution, SOLUTION_A);
    assert_eq!(entry.pending, unknown.attempts);
    assert_eq!(entry.pending.len(), 2, "{:?}", entry.pending);
    assert_eq!(entry.landed_slot, None);
}

#[test]
fn a_store_that_refuses_stops_the_commit_before_anything_is_sent() {
    type Refuse = fn(&mut StoreFaults);
    let cases: [(&str, Refuse, StoreOperation); 3] = [
        ("write", |f| f.put = true, StoreOperation::Write),
        ("record", |f| f.pending = true, StoreOperation::Pending),
        ("read", |f| f.read = true, StoreOperation::Read),
    ];
    for (name, refuse, operation) in cases {
        let env = Env::commit_phase();
        refuse(&mut env.store.faults.lock().expect("lock"));
        let client = env.client();
        let error = env.err(env.commit(&client, &SOLUTION_A));
        match error {
            Error::SolutionStore(e) => assert_eq!(e.operation, operation, "{name}"),
            other => env.fail(format!("{name}: expected SolutionStore, got {other:?}")),
        }
        assert!(env.world.sent().is_empty(), "{name}: something was sent");
    }
}

#[test]
fn a_store_that_refuses_to_write_is_given_way_to_when_memory_only_is_allowed() {
    let env = Env::commit_phase();
    env.store.faults.lock().expect("lock").put = true;
    let client = env.client();
    let (bounty, solution) = (env.bounty, SOLUTION_A);
    let result = env.run(&client, move |c| {
        let mut input = Commit::new(bounty, &solution);
        input.allow_memory_only = true;
        c.commit_with(input, &ActionOptions::default())
    });
    let result = env.ok(result);
    assert_eq!(result.storage, StoreKind::Memory);
    assert!(result.transaction.is_some());
}

// ----------------------------------------------------------------------- the guard

#[test]
fn a_second_commit_while_one_is_pending_is_refused_also_from_another_thread() {
    let env = Env::commit_phase();
    let client = env.client();
    // The first call parks at its first wait, with its commit sent and recorded.
    env.world.freeze();
    let bounty = env.bounty;
    let first = env.start(&client, move |c| c.commit(&bounty, &SOLUTION_A));
    env.world.wait_parked(1);
    for solution in [SOLUTION_A, SOLUTION_B] {
        let sent_before = env.world.sent().len();
        let error = env.err(env.commit(&client, &solution));
        let (b, s) = pending_error(&env, error);
        assert_eq!((b, s), (env.bounty, env.solver.address()));
        assert_eq!(
            env.world.sent().len(),
            sent_before,
            "the refused call sent something"
        );
    }
    env.world.thaw();
    env.ok(first.join(&env));
    // The guard is released once the first call has ended.
    let again = env.commit(&client, &SOLUTION_A);
    assert!(again.is_ok(), "{again:?}");
}

#[test]
fn a_commit_is_allowed_again_after_the_first_call_failed() {
    let env = Env::commit_phase();
    env.world.policy(Box::new(|tx, _| {
        Fate::Land(Land::default().err(custom(
            code::COMMIT_CLOSED,
            tx.parsed.program_ixs()[0].position,
        )))
    }));
    let client = env.client();
    env.err(env.commit(&client, &SOLUTION_A));
    env.world.land_everything();
    let second = env.commit(&client, &SOLUTION_A);
    assert!(second.is_ok(), "{second:?}\n{}", env.world.log_text());
}

#[test]
fn a_pending_commit_of_another_solver_or_another_bounty_blocks_nothing() {
    let env = Env::commit_phase();
    env.world.drop_everything();
    let abort = AbortSignal::new();
    let trigger = abort.clone();
    env.world.after_ms(20_000, move |_| trigger.abort());
    let client = env.client();
    env.err(env.commit_with(
        &client,
        &SOLUTION_A,
        Replace::No,
        ActionOptions {
            abort,
            ..ActionOptions::default()
        },
    ));
    let old = env.world.signatures()[0];
    // Another solver, on the same store.
    env.world.land_everything();
    let other = env
        .builder()
        .wallet(env.payer.clone())
        .build()
        .expect("client");
    let statuses_before = env.world.status_queries().len();
    let result = env.commit(&other, &SOLUTION_A);
    assert!(result.is_ok(), "{result:?}\n{}", env.world.log_text());
    let asked_about_old = env.world.status_queries()[statuses_before..]
        .iter()
        .any(|q| q.signatures.contains(&old));
    assert!(
        !asked_about_old,
        "another solver's commit waited for the first one"
    );
}

// ------------------------------------------------------------------ after a restart

fn restart_flow(first: Arc<dyn SolutionStore>, second: Arc<dyn SolutionStore>) {
    let env = Env::commit_phase();
    // The first process signs and sends a commit that never lands, and is then killed: here, aborted.
    env.world.drop_everything();
    let abort = AbortSignal::new();
    let trigger = abort.clone();
    env.world.after_ms(20_000, move |_| trigger.abort());
    let before = env.client_with_store(first);
    env.err(env.commit_with(
        &before,
        &SOLUTION_A,
        Replace::No,
        ActionOptions {
            abort,
            ..ActionOptions::default()
        },
    ));
    let old = env.world.signatures()[0];
    let old_sends = env.world.sends_of(&old).len();
    let entry = second
        .get(&env.solution_id(&SOLUTION_A))
        .expect("read")
        .expect("an entry");
    assert_eq!(entry.pending.len(), 1, "{:?}", entry.pending);

    // The new process settles the old commit first: it expires, is never sent again, and a new
    // commit is signed.
    env.world.land_everything();
    let after = env.client_with_store(second.clone());
    let result = env.commit(&after, &SOLUTION_A);
    env.ok(result);
    assert_eq!(
        env.world.sends_of(&old).len(),
        old_sends,
        "the old commit was sent again"
    );
    let signatures = env.world.signatures();
    assert_eq!(signatures.len(), 2, "{}", env.world.log_text());
    let new_send = env.world.sends_of(&signatures[1])[0].clone();
    assert!(
        env.world
            .height_at_ms(new_send.at_ms, Commitment::Finalized)
            > env.world.sends_of(&old)[0].last_valid,
        "the new commit was signed before the old one could no longer land"
    );
    let entry = second
        .get(&env.solution_id(&SOLUTION_A))
        .expect("read")
        .expect("an entry");
    assert!(entry.pending.is_empty(), "{:?}", entry.pending);
}

#[test]
fn over_a_restart_with_the_same_memory_store_a_pending_commit_is_settled_first() {
    let store: Arc<dyn SolutionStore> = Arc::new(MemorySolutionStore::new());
    restart_flow(store.clone(), store);
}

#[test]
fn over_a_restart_with_the_same_file_store_a_pending_commit_is_settled_first() {
    let dir = TempDir::new();
    restart_flow(
        Arc::new(FileSolutionStore::new(&dir.0)),
        Arc::new(FileSolutionStore::new(&dir.0)),
    );
}

#[test]
fn a_recorded_commit_that_landed_makes_the_same_solution_already_committed() {
    let env = Env::commit_phase();
    let store = MemorySolutionStore::new();
    let attempt = land_old_commit(&env, &SOLUTION_A);
    seed(&store, &env, &SOLUTION_A, &[attempt]);
    let store: Arc<dyn SolutionStore> = Arc::new(store);
    let client = env.client_with_store(store.clone());
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    assert!(result.transaction.is_none(), "a commit was sent again");
    assert!(env.world.sent().is_empty(), "{}", env.world.log_text());
    assert!(env
        .world
        .status_queries()
        .iter()
        .any(|q| q.signatures.contains(&attempt.signature)));
    let entry = store
        .get(&env.solution_id(&SOLUTION_A))
        .expect("read")
        .expect("entry");
    assert!(entry.pending.is_empty());
    let landing = env.world.landing(&attempt.signature).expect("landing");
    // The slot a commit landed by: the landing's own slot or a later one at which it was seen.
    let slot = entry.landed_slot.expect("the landed slot is kept");
    assert!(slot >= landing.height + 500, "{slot}");
    assert!(slot <= env.world.processed_height() + 500, "{slot}");
}

#[test]
fn a_recorded_commit_that_can_no_longer_land_is_settled_and_not_sent_again() {
    let env = Env::commit_phase();
    let store = MemorySolutionStore::new();
    let old = SignedAttempt {
        signature: unique_signature(),
        last_valid_block_height: env.world.height(Commitment::Finalized) - 1,
    };
    seed(&store, &env, &SOLUTION_A, &[old]);
    let store: Arc<dyn SolutionStore> = Arc::new(store);
    let client = env.client_with_store(store.clone());
    env.ok(env.commit(&client, &SOLUTION_A));
    assert!(env.world.sends_of(&old.signature).is_empty());
    assert_eq!(env.world.signatures().len(), 1, "{}", env.world.log_text());
    let entry = store
        .get(&env.solution_id(&SOLUTION_A))
        .expect("read")
        .expect("entry");
    assert!(entry.pending.is_empty(), "{:?}", entry.pending);
}

#[test]
fn a_recorded_commit_whose_outcome_is_unknown_stops_a_new_one() {
    let env = Env::commit_phase();
    let store = MemorySolutionStore::new();
    let old = SignedAttempt {
        signature: unique_signature(),
        last_valid_block_height: env.world.processed_height() + 100,
    };
    seed(&store, &env, &SOLUTION_A, &[old]);
    let store: Arc<dyn SolutionStore> = Arc::new(store);
    env.world
        .fail_always(&[Method::GetSignatureStatuses], Fail::Error(unavailable()));
    let client = env.client_with_store(store.clone());
    let error = env.err(env.commit(&client, &SOLUTION_A));
    match error {
        Error::OutcomeUnknown(u) => {
            assert_eq!(u.attempts, vec![old]);
            assert!(matches!(u.cause, Error::Network { .. }), "{:?}", u.cause);
        }
        other => env.fail(format!("expected OutcomeUnknown, got {other:?}")),
    }
    assert!(env.world.sent().is_empty(), "something new was sent");
    let entry = store
        .get(&env.solution_id(&SOLUTION_A))
        .expect("read")
        .expect("entry");
    assert_eq!(
        entry.pending,
        vec![old],
        "the record was removed with its outcome unknown"
    );
}

#[test]
fn a_recorded_commit_that_landed_with_an_error_does_not_block() {
    let env = Env::commit_phase();
    let store = MemorySolutionStore::new();
    let old = SignedAttempt {
        signature: unique_signature(),
        last_valid_block_height: env.world.processed_height() + 100,
    };
    seed(&store, &env, &SOLUTION_A, &[old]);
    let height = env.world.processed_height() - 10;
    env.world.add_landing(
        old.signature,
        height,
        Some(custom(code::COMMIT_CLOSED, 2)),
        1,
        32,
    );
    let store: Arc<dyn SolutionStore> = Arc::new(store);
    let client = env.client_with_store(store.clone());
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    assert!(result.transaction.is_some());
    let entry = store
        .get(&env.solution_id(&SOLUTION_A))
        .expect("read")
        .expect("entry");
    assert!(entry.pending.is_empty(), "{:?}", entry.pending);
}

#[test]
fn a_recorded_commit_of_another_bounty_is_ignored() {
    let env = Env::commit_phase();
    let store = MemorySolutionStore::new();
    // An entry of the same solver on another bounty, with a commit that can still land.
    let other_bounty = solana_address::Address::new_unique();
    let id = SolutionId {
        bounty: other_bounty,
        solver: env.solver.address(),
        created_slot: 1,
        commitment: [7; 32],
    };
    let entry = StoredSolution {
        id,
        solution: SOLUTION_A.to_vec(),
        pending: Vec::new(),
        landed_slot: None,
    };
    store.put(&entry).expect("put");
    let stale = SignedAttempt {
        signature: unique_signature(),
        last_valid_block_height: env.world.processed_height() + 100,
    };
    store.add_pending(&id, &stale).expect("record");
    let client = env.client_with_store(Arc::new(store));
    env.ok(env.commit(&client, &SOLUTION_A));
    assert!(!env
        .world
        .status_queries()
        .iter()
        .any(|q| q.signatures.contains(&stale.signature)));
}

#[test]
fn a_commit_of_another_solution_also_waits_for_the_recorded_one_and_then_decides() {
    let env = Env::commit_phase();
    let store = MemorySolutionStore::new();
    let attempt = land_old_commit(&env, &SOLUTION_A);
    seed(&store, &env, &SOLUTION_A, &[attempt]);
    let store: Arc<dyn SolutionStore> = Arc::new(store);
    let client = env.client_with_store(store);

    // Replacing nothing: refused, with the commitment that is held.
    let (bounty, b) = (env.bounty, SOLUTION_B);
    let error = env.err(env.run(&client, move |c| c.commit(&bounty, &b)));
    match error {
        Error::ReplaceRequired {
            existing_commitment,
            seq,
        } => {
            assert_eq!(existing_commitment, env.commitment_of(&SOLUTION_A));
            assert_eq!(seq, 0);
        }
        other => env.fail(format!("expected ReplaceRequired, got {other:?}")),
    }
    assert!(env.world.sent().is_empty());

    // Naming another commitment is refused the same way.
    let error = env.err(env.commit_with(
        &client,
        &SOLUTION_B,
        Replace::Commitment([9; 32]),
        ActionOptions::default(),
    ));
    assert!(matches!(error, Error::ReplaceRequired { .. }), "{error:?}");

    // Naming the held one lets it through; the settled record was read first.
    let held = env.commitment_of(&SOLUTION_A);
    let statuses_before = env.world.status_queries().len();
    env.ok(env.commit_with(
        &client,
        &SOLUTION_B,
        Replace::Commitment(held),
        ActionOptions::default(),
    ));
    let sends = env.world.sent();
    assert_eq!(env.world.signatures().len(), 1, "{}", env.world.log_text());
    let data = &sends[0].parsed.program_ixs()[0].data;
    assert_eq!(&data[1..33], &env.commitment_of(&SOLUTION_B));
    assert!(env.world.status_queries().len() >= statuses_before);
}

// ------------------------------------------------------------------ Committing again

fn committed_env(created_slot: u64) -> Env {
    let env = Env::with(Opts {
        submission: Some((0, false)),
        stored: false,
        ..Opts::default()
    });
    let mut sub = SubmissionSpec::new(env.bounty, env.solver.address(), env.commit_a(), 0);
    sub.bounty_created_slot = created_slot;
    env.world.put_submission(&sub);
    env
}

impl Env {
    fn commit_a(&self) -> [u8; 32] {
        self.commitment_of(&SOLUTION_A)
    }
}

#[test]
fn the_same_solution_again_is_stored_and_nothing_is_sent() {
    let env = committed_env(777);
    let client = env.client();
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    assert!(result.transaction.is_none());
    assert_eq!(result.seq, Some(0));
    assert_eq!(result.commitment, env.commit_a());
    assert!(env.world.sent().is_empty());
    assert_eq!(
        env.entry(&SOLUTION_A).map(|e| e.solution),
        Some(SOLUTION_A.to_vec())
    );
}

#[test]
fn a_different_solution_is_refused_unless_replacing_is_asked_for() {
    let env = committed_env(777);
    let client = env.client();
    let error = env.err(env.commit(&client, &SOLUTION_B));
    match error {
        Error::ReplaceRequired {
            existing_commitment,
            seq,
        } => {
            assert_eq!(existing_commitment, env.commit_a());
            assert_eq!(seq, 0);
        }
        other => env.fail(format!("expected ReplaceRequired, got {other:?}")),
    }
    assert!(env.world.sent().is_empty());
    for named in [false, true] {
        let env = committed_env(777);
        // The commitment depends on the solver, so it is taken from this world's own.
        let replace = if named {
            Replace::Commitment(env.commit_a())
        } else {
            Replace::Any
        };
        let client = env.client();
        let result =
            env.ok(env.commit_with(&client, &SOLUTION_B, replace, ActionOptions::default()));
        assert!(result.transaction.is_some(), "{replace:?}");
        assert_eq!(env.world.signatures().len(), 1, "{replace:?}");
    }
}

#[test]
fn a_submission_of_an_earlier_bounty_instance_is_no_reason_to_send_nothing() {
    let env = committed_env(1);
    let client = env.client();
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    assert!(
        result.transaction.is_some(),
        "the leftover was taken for a commit"
    );
}

#[test]
fn a_submission_seen_only_at_processed_does_not_count() {
    let env = Env::commit_phase();
    let sub = SubmissionSpec::new(env.bounty, env.solver.address(), env.commit_a(), 0);
    env.world.write_account_for(
        env.submission,
        Some(solana_account_snapshot(&sub)),
        &[Commitment::Processed],
    );
    let client = env.client();
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    assert!(
        result.transaction.is_some(),
        "a Submission seen at processed counted"
    );
}

fn solana_account_snapshot(sub: &SubmissionSpec) -> AccountSnapshot {
    AccountSnapshot {
        address: sub.address(),
        owner: PROGRAM,
        lamports: sub.lamports,
        data: sub.bytes(),
    }
}

#[test]
fn the_instruction_level_commit_applies_neither_guard_and_stores_nothing() {
    let env = committed_env(777);
    let client = env.client();
    for solution in [SOLUTION_A, SOLUTION_B] {
        let bounty = env.bounty;
        let built = env.run(&client, move |c| {
            c.instructions().commit(&bounty, &solution)
        });
        let built = env.ok(built);
        assert!(!built.instructions.is_empty());
    }
    assert!(env.world.sent().is_empty());
    assert!(env.entry(&SOLUTION_A).is_none() && env.entry(&SOLUTION_B).is_none());
}

// ------------------------------------------- what a failed commit does with its entry (spec 8)

/// The entry is there, whole, with no record of the failed commit and no landed slot (spec 7.2:
/// a failed commit leaves its entry and removes its own records).
#[track_caller]
fn assert_kept_clean(env: &Env, what: &str) {
    let entry = env
        .entry(&SOLUTION_A)
        .unwrap_or_else(|| env.fail(format!("the entry was {what}")));
    assert_eq!(entry.solution, SOLUTION_A, "{what}");
    assert!(entry.pending.is_empty(), "{what}: {:?}", entry.pending);
    assert_eq!(entry.landed_slot, None, "{what}");
}

#[test]
fn a_commit_that_is_known_to_have_had_no_effect_keeps_the_entry_it_wrote_without_its_records() {
    // The wallet refused.
    let env = Env::commit_phase();
    env.solver.set_mode(SignMode::Refuse);
    let client = env.client();
    env.err(env.commit(&client, &SOLUTION_A));
    assert_kept_clean(&env, "removed after a refused signature");
    // Nothing was signed, so the entry is not rewritten: another process may be recording on it.
    assert!(
        !env.world
            .log()
            .iter()
            .any(|l| l.contains("store clears pending")),
        "a commit that signed nothing rewrote the entry:\n{}",
        env.world.log_text()
    );

    // The node refused it before sending it on.
    let env = Env::commit_phase();
    env.world.policy(Box::new(|tx, _| {
        Fate::sim_failed(custom(
            code::COMMIT_CLOSED,
            tx.parsed.program_ixs()[0].position,
        ))
    }));
    let client = env.client();
    env.err(env.commit(&client, &SOLUTION_A));
    assert_kept_clean(&env, "removed after a failed simulation");

    // It was included with an error.
    let env = Env::commit_phase();
    env.world.policy(Box::new(|tx, _| {
        Fate::Land(Land::default().err(custom(
            code::COMMIT_CLOSED,
            tx.parsed.program_ixs()[0].position,
        )))
    }));
    let client = env.client();
    env.err(env.commit(&client, &SOLUTION_A));
    assert!(!env.world.signatures().is_empty(), "nothing was signed");
    assert_kept_clean(&env, "removed after a landed error");

    // Nothing that was sent can still land, and none has a status.
    let env = Env::with(Opts {
        commit_in: 400,
        ..Opts::default()
    });
    env.world.drop_everything();
    let client = env.client();
    env.err(env.commit(&client, &SOLUTION_A));
    assert!(!env.world.signatures().is_empty(), "nothing was signed");
    assert_kept_clean(&env, "removed after every version expired");
}

#[test]
fn a_commit_that_may_have_landed_keeps_its_solution_whatever_stopped_the_call() {
    // A network error: every status read fails until the deadline.
    let env = Env::with(Opts {
        commit_in: 400,
        ..Opts::default()
    });
    env.world
        .fail_always(&[Method::GetSignatureStatuses], Fail::Error(unavailable()));
    let client = env.client();
    let error = env.err(env.commit(&client, &SOLUTION_A));
    assert!(matches!(error, Error::OutcomeUnknown(_)), "{error:?}");
    let entry = env.entry(&SOLUTION_A).expect("the solution was lost");
    assert_eq!(entry.solution, SOLUTION_A);
    assert_eq!(entry.pending.len(), env.world.signatures().len());
}

#[test]
fn an_entry_that_existed_before_a_failed_commit_is_kept_and_other_identities_are_not_replaced() {
    let env = Env::commit_phase();
    // An entry of the same identity from an earlier attempt, which this commit does not remove.
    let earlier = StoredSolution {
        id: env.solution_id(&SOLUTION_A),
        solution: SOLUTION_A.to_vec(),
        pending: Vec::new(),
        landed_slot: Some(3),
    };
    assert!(env.store.inner.put(&earlier).is_ok());
    env.solver.set_mode(SignMode::Refuse);
    let client = env.client();
    env.err(env.commit(&client, &SOLUTION_A));
    assert_eq!(env.entry(&SOLUTION_A), Some(earlier));

    // Another solution is another identity: both are kept, each as it was written.
    env.solver.set_mode(SignMode::Ok);
    env.ok(env.commit_with(&client, &SOLUTION_B, Replace::Any, ActionOptions::default()));
    assert_eq!(
        env.entry(&SOLUTION_A).map(|e| e.solution),
        Some(SOLUTION_A.to_vec())
    );
    assert_eq!(
        env.entry(&SOLUTION_B).map(|e| e.solution),
        Some(SOLUTION_B.to_vec())
    );
}

#[test]
fn a_store_that_panics_leaves_no_guard_behind() {
    for (name, set) in [
        (
            "put",
            (|f: &mut StoreFaults| f.panic_put = true) as fn(&mut StoreFaults),
        ),
        ("add_pending", |f| f.panic_pending = true),
    ] {
        let env = Env::commit_phase();
        let client = env.client();
        set(&mut env.store.faults.lock().expect("lock"));
        // Whether the SDK lets the panic through or turns it into an error is not specified.
        let first = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            env.commit(&client, &SOLUTION_A)
        }));
        if let Ok(result) = &first {
            assert!(
                result.is_err(),
                "{name}: the commit went through: {result:?}"
            );
        }
        assert!(env.world.sent().is_empty(), "{name}: something was sent");
        *env.store.faults.lock().expect("lock") = StoreFaults::default();
        let result = env.commit(&client, &SOLUTION_A);
        assert!(
            result.is_ok(),
            "{name}: after the panic the same client cannot commit: {result:?}\n{}",
            env.world.log_text()
        );
    }
}
