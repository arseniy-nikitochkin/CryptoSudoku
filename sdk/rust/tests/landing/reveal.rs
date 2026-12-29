//! Spec 7.2 "Chain time, not local time" and "Revealing again".

use sudoku_bounty_sdk::*;

use crate::chain::*;
use crate::env::*;
use crate::world::*;

fn reveal_sends(env: &Env) -> Vec<SentTx> {
    env.world
        .sent()
        .into_iter()
        .filter(|s| s.parsed.has(3))
        .collect()
}

fn verified_env(seq: u32, winners: Vec<u32>, stored: bool) -> Env {
    Env::with(Opts {
        commit_in: -100,
        winners,
        submission: Some((seq, true)),
        stored,
        ..Opts::default()
    })
}

// ----------------------------------------------------------------- Chain time, not local time

#[test]
fn a_reveal_waits_for_the_finalized_clock_to_reach_the_opening_second() {
    let env = Env::reveal_opens_in(30);
    let opens = env.opens_at;
    // The finalized clock stands one second short until 40 seconds have passed, then reads the
    // opening second. The confirmed clock passed the opening at 30 seconds.
    env.world.pin_clock(Commitment::Finalized, Some(opens - 1));
    env.world.after_ms(40_000, move |w| {
        w.pin_clock(Commitment::Finalized, Some(opens))
    });
    let client = env.client();
    env.ok(env.reveal(&client));
    let sends = reveal_sends(&env);
    assert!(!sends.is_empty());
    assert!(
        sends[0].at_ms >= 40_000,
        "the first reveal was sent at {} ms, with the finalized clock at {}",
        sends[0].at_ms,
        sends[0].clock[2]
    );
    assert_eq!(sends[0].clock[2], opens, "sent at the opening second");
}

#[test]
fn a_confirmed_clock_far_past_the_opening_does_not_open_the_gate() {
    let env = Env::reveal_opens_in(30);
    let opens = env.opens_at;
    env.world.pin_clock(Commitment::Finalized, Some(opens - 1));
    env.world.after_ms(40_000, move |w| {
        w.pin_clock(Commitment::Finalized, Some(opens))
    });
    // Half an hour ahead at processed and confirmed, still inside the reveal window.
    env.world.set_unix(env.world.now_unix() + 1_800);
    let client = env.client();
    env.ok(env.reveal(&client));
    assert!(reveal_sends(&env)[0].at_ms >= 40_000);
    assert!(reveal_sends(&env)[0].clock[1] > opens + 1_000);
}

#[test]
fn the_clock_that_opens_reveals_is_read_at_finalized_commitment() {
    let env = Env::reveal_phase();
    let client = env.client();
    env.ok(env.reveal(&client));
    let first_send = env.world.sent()[0].seq;
    assert!(
        env.world.reads().iter().any(|r| r.seq < first_send
            && r.commitment == Commitment::Finalized
            && r.addresses.contains(&SYSVAR_CLOCK)),
        "no read of the Clock at finalized commitment before the reveal was sent\n{}",
        env.world.log_text()
    );
}

#[test]
fn a_reveal_waiting_for_the_opening_goes_on_when_reads_fail_until_it_is_aborted() {
    let env = Env::reveal_opens_in(100);
    env.world
        .pin_clock(Commitment::Finalized, Some(env.opens_at - 1));
    let failing: When = std::sync::Arc::new(|w: &World| w.now_ms() >= 5_000);
    env.world
        .fail_when(READS, i64::MAX, Fail::Error(unavailable()), Some(failing));
    let abort = AbortSignal::new();
    let trigger = abort.clone();
    env.world.after_ms(600_000, move |_| trigger.abort());
    let client = env.client();
    let start = env.world.now_ms();
    let error = env.err(env.reveal_with(
        &client,
        ActionOptions {
            abort,
            ..ActionOptions::default()
        },
    ));
    assert!(matches!(error, Error::Aborted), "{error:?}");
    assert_eq!(
        env.world.now_ms() - start,
        600_000,
        "it ended before the abort"
    );
    assert!(
        env.world.calls().iter().any(|c| c.at_ms > 300_000),
        "the call stopped reading after two minutes of failures"
    );
    assert!(env.world.sent().is_empty());
}

#[test]
fn the_instruction_level_reveal_applies_the_same_gate() {
    let env = Env::reveal_opens_in(30);
    let opens = env.opens_at;
    env.world.pin_clock(Commitment::Finalized, Some(opens - 1));
    env.world.set_unix(env.world.now_unix() + 1_800);
    let client = env.client();
    let bounty = env.bounty;
    let early = env.run(&client, move |c| {
        c.instructions().reveal(&Reveal::new(bounty))
    });
    match env.err(early) {
        Error::WrongPhase(w) => {
            assert_eq!(w.program_error, ProgramError::RevealNotOpen);
            assert_eq!(w.opens_at, Some(opens));
        }
        other => env.fail(format!("expected WrongPhase, got {other:?}")),
    }
    env.world.pin_clock(Commitment::Finalized, Some(opens));
    let on_time = env.run(&client, move |c| {
        c.instructions().reveal(&Reveal::new(bounty))
    });
    let built = env.ok(on_time);
    assert!(!built.instructions.is_empty());
    assert!(env.world.sent().is_empty());
}

#[test]
fn a_reveal_told_not_to_wait_fails_at_once_before_the_opening() {
    let env = Env::reveal_opens_in(30);
    env.world
        .pin_clock(Commitment::Finalized, Some(env.opens_at - 1));
    let client = env.client();
    let bounty = env.bounty;
    let start = env.world.now_ms();
    let result = env.run(&client, move |c| {
        c.reveal_with(
            Reveal {
                wait_for_opening: false,
                ..Reveal::new(bounty)
            },
            &ActionOptions::default(),
        )
    });
    assert!(matches!(env.err(result), Error::WrongPhase(_)));
    assert_eq!(env.world.now_ms(), start);
    assert!(env.world.sent().is_empty());
}

// --------------------------------------------------------------------- Revealing again

#[test]
fn before_each_signature_the_submission_is_read_at_confirmed_at_or_after_the_opening_slot() {
    let env = Env::reveal_opens_in(30);
    env.world
        .pin_clock(Commitment::Finalized, Some(env.opens_at - 1));
    let opens = env.opens_at;
    env.world.after_ms(40_000, move |w| {
        w.pin_clock(Commitment::Finalized, Some(opens))
    });
    env.world.policy(by_signing(vec![Fate::Drop], Fate::land()));
    let client = env.client();
    env.ok(env.reveal(&client));
    let reads = env.world.reads();
    let signatures = env.world.signatures();
    assert_eq!(signatures.len(), 2, "{}", env.world.log_text());
    let firsts: Vec<SentTx> = signatures
        .iter()
        .map(|s| env.world.sends_of(s)[0].clone())
        .collect();
    // The finalized read of the Clock that opened reveals: the last one before the first send.
    let opening = reads
        .iter()
        .rfind(|r| {
            r.seq < firsts[0].seq
                && r.commitment == Commitment::Finalized
                && r.addresses.contains(&SYSVAR_CLOCK)
        })
        .expect("a finalized read of the Clock");
    let mut after = 0;
    for (i, first) in firsts.iter().enumerate() {
        let found = reads.iter().any(|r| {
            r.seq > after
                && r.seq < first.seq
                && r.commitment == Commitment::Confirmed
                && r.addresses.contains(&env.submission)
                && r.min_context_slot
                    .is_some_and(|m| m >= opening.context_slot)
        });
        assert!(
            found,
            "signature {i} was made without a read of the Submission at confirmed, at or after \
             slot {}\n{}",
            opening.context_slot,
            env.world.log_text()
        );
        after = first.seq;
    }
}

#[test]
fn a_verified_submission_is_not_revealed_again_and_its_claim_goes_on() {
    let env = verified_env(0, vec![0], true);
    let client = env.client();
    let result = env.ok(env.reveal(&client));
    assert_eq!(result.outcome, RevealOutcome::AlreadyVerified);
    assert!(result.claimed, "{result:?}");
    let sent = env.world.sent();
    assert_eq!(env.world.signatures().len(), 1, "{}", env.world.log_text());
    assert_eq!(sent[0].parsed.discriminators(), vec![4], "a claim alone");
}

#[test]
fn a_verified_submission_that_cannot_be_paid_yet_sends_nothing_and_says_the_claim_is_due() {
    // Sequence number 5 is a winner, but not below the number of winners (2).
    let env = verified_env(5, vec![0, 5], true);
    let client = env.client();
    let result = env.ok(env.reveal(&client));
    assert_eq!(result.outcome, RevealOutcome::AlreadyVerified);
    assert!(result.claim_due && !result.claimed, "{result:?}");
    assert_eq!(
        result.claim_skipped,
        Some(ClaimSkipped::SeqNotBelowWinners),
        "{result:?}"
    );
    assert!(env.world.sent().is_empty());
}

#[test]
fn a_verified_submission_with_no_claim_asked_for_sends_nothing() {
    let env = verified_env(0, vec![0], true);
    let client = env.client();
    let bounty = env.bounty;
    let result = env.run(&client, move |c| {
        c.reveal_with(
            Reveal {
                claim: false,
                ..Reveal::new(bounty)
            },
            &ActionOptions::default(),
        )
    });
    let result = env.ok(result);
    assert_eq!(result.outcome, RevealOutcome::AlreadyVerified);
    assert!(env.world.sent().is_empty());
}

#[test]
fn a_missing_submission_with_a_recorded_landed_commit_says_it_was_paid_or_closed() {
    let env = Env::with(Opts {
        commit_in: -100,
        ..Opts::default()
    });
    let id = env.solution_id(&SOLUTION_A);
    let entry = StoredSolution {
        id,
        solution: SOLUTION_A.to_vec(),
        pending: Vec::new(),
        landed_slot: None,
    };
    assert!(env.store.inner.put(&entry).is_ok());
    assert!(env.store.inner.clear_pending(&id, &[], Some(5)).is_ok());
    let client = env.client();
    let result = env.ok(env.reveal(&client));
    assert_eq!(result.outcome, RevealOutcome::SubmissionClosed);
    assert!(result.transaction.is_none());
    assert!(!result.claimed);
    assert!(env.world.sent().is_empty());
}

#[test]
fn a_missing_submission_without_such_a_record_names_both_possibilities() {
    for entry in [false, true] {
        let env = Env::with(Opts {
            commit_in: -100,
            ..Opts::default()
        });
        if entry {
            // A commit was sent for it, and nothing says that it landed.
            let e = StoredSolution {
                id: env.solution_id(&SOLUTION_A),
                solution: SOLUTION_A.to_vec(),
                pending: Vec::new(),
                landed_slot: None,
            };
            assert!(env.store.inner.put(&e).is_ok());
        }
        let client = env.client();
        let error = env.err(env.reveal(&client));
        match error {
            Error::InvalidState { reason, message } => {
                assert_eq!(reason, StateReason::NoSubmission, "entry: {entry}");
                let message = message.to_lowercase();
                assert!(
                    message.contains("commit") && message.contains("closed"),
                    "the message names only one possibility: {message}"
                );
            }
            other => env.fail(format!(
                "entry {entry}: expected InvalidState, got {other:?}"
            )),
        }
        assert!(env.world.sent().is_empty());
    }
}

#[test]
fn after_a_failed_reveal_a_submission_that_is_verified_now_is_answered_not_failed() {
    let env = Env::reveal_phase();
    let (bounty, solver, commitment) = (env.bounty, env.solver.address(), env.commitment);
    let mut spec = env.spec.clone();
    spec.winners = vec![0];
    env.world.policy(Box::new(move |tx, w| {
        if tx.signing_index > 0 {
            return Fate::land();
        }
        // Another version of the reveal took effect while this one was simulated.
        let mut sub = SubmissionSpec::new(bounty, solver, commitment, 0);
        sub.verified = true;
        sub.bounty_created_slot = spec.created_slot;
        w.put_submission(&sub);
        w.put_bounty(&spec);
        Fate::sim_failed(custom(
            code::ALREADY_VERIFIED,
            tx.parsed.position_of(3).unwrap_or(0),
        ))
    }));
    let client = env.client();
    let result = env.ok(env.reveal(&client));
    assert_eq!(result.outcome, RevealOutcome::AlreadyVerified, "{result:?}");
    // A claim alone may follow; a second reveal may not.
    let reveals: std::collections::HashSet<_> = env
        .world
        .sent()
        .iter()
        .filter(|s| s.parsed.discriminators().contains(&3))
        .map(|s| s.signature)
        .collect();
    assert_eq!(
        reveals.len(),
        1,
        "a reveal was signed again\n{}",
        env.world.log_text()
    );
}

#[test]
fn after_a_failed_reveal_a_submission_that_is_gone_now_is_answered_not_failed() {
    let env = Env::reveal_phase();
    let submission = env.submission;
    env.world.policy(Box::new(move |tx, w| {
        if tx.signing_index > 0 {
            return Fate::land();
        }
        w.remove_account(submission);
        Fate::Land(Land::default().err(custom(
            code::ALREADY_VERIFIED,
            tx.parsed.position_of(3).unwrap_or(0),
        )))
    }));
    let client = env.client();
    let result = env.ok(env.reveal(&client));
    assert_eq!(
        result.outcome,
        RevealOutcome::SubmissionClosed,
        "{result:?}\n{}",
        env.world.log_text()
    );
    assert_eq!(env.world.signatures().len(), 1);
}

#[test]
fn a_reveal_with_its_claim_in_one_transaction_pays_at_once() {
    let env = Env::reveal_phase();
    let client = env.client();
    let result = env.ok(env.reveal(&client));
    assert_eq!(result.outcome, RevealOutcome::Revealed);
    assert!(result.claimed, "{result:?}");
    assert_eq!(env.world.sent()[0].parsed.discriminators(), vec![3, 4]);
}

#[test]
fn a_verified_submission_that_is_not_a_winner_has_no_claim_due() {
    // Sequence number 3 is not in the winners list [0].
    let env = verified_env(3, vec![0], true);
    let client = env.client();
    let result = env.ok(env.reveal(&client));
    assert_eq!(result.outcome, RevealOutcome::AlreadyVerified);
    assert!(!result.claim_due && !result.claimed, "{result:?}");
    assert_eq!(
        result.claim_skipped,
        Some(ClaimSkipped::NotAWinner),
        "{result:?}"
    );
    assert!(env.world.sent().is_empty(), "{}", env.world.log_text());
}

#[test]
fn a_submission_paid_by_somebody_else_between_the_two_reads_is_answered_as_closed() {
    let env = verified_env(0, vec![0], true);
    let submission = env.submission;
    // The reveal call has read the Submission as Verified once. Before the claim reads it again,
    // it is paid and closed.
    let when: When = std::sync::Arc::new(move |w: &World| {
        let seen = w
            .reads()
            .iter()
            .filter(|r| r.addresses.contains(&submission))
            .count();
        if seen >= 1 {
            w.remove_account(submission);
        }
        false
    });
    env.world
        .fail_when(&[Method::GetAccounts], i64::MAX, Fail::Delay(0), Some(when));
    let client = env.client();
    let result = env.ok(env.reveal(&client));
    assert_eq!(
        result.outcome,
        RevealOutcome::SubmissionClosed,
        "{result:?}"
    );
    assert!(
        !result.claimed && result.transaction.is_none(),
        "{result:?}"
    );
    assert!(env.world.sent().is_empty(), "{}", env.world.log_text());
}
