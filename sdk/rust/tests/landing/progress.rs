//! Spec 7.2 "Progress", and the finalization bullet of 7.3.

use std::sync::{Arc, Mutex};

use solana_signature::Signature;
use sudoku_bounty_sdk::*;

use crate::chain::*;
use crate::env::*;
use crate::world::*;

fn signed(p: &[Progress]) -> Vec<&Progress> {
    p.iter()
        .filter(|r| matches!(r, Progress::Signed { .. }))
        .collect()
}

fn ended(env: &Env, p: &[Progress]) -> (Action, Outcome, Vec<Signature>) {
    match p.iter().find(|r| matches!(r, Progress::Ended { .. })) {
        Some(Progress::Ended {
            action,
            outcome,
            signatures,
        }) => (*action, *outcome, signatures.clone()),
        _ => env.fail(format!("no Ended report in\n{p:#?}")),
    }
}

fn index_of(p: &[Progress], pick: impl Fn(&Progress) -> bool) -> Option<usize> {
    p.iter().position(pick)
}

#[test]
fn a_landed_commit_reports_signing_sending_confirmation_and_the_end_in_order() {
    let env = Env::commit_phase();
    let client = env.client();
    let recorder = Recorder::new();
    let result = env.ok(env.commit_with(&client, &SOLUTION_A, Replace::No, recorder.options()));
    let reports = recorder.all();
    let sent = env.world.sent()[0].clone();
    let landing = env.world.landing(&sent.signature).expect("it landed");

    match &reports[0] {
        Progress::Signed {
            label,
            signing,
            signature,
            blockhash,
            last_valid_block_height,
            compute_unit_limit,
            price_micro_lamports,
            fee_lamports,
            fee_payer,
            capped,
            ..
        } => {
            assert_eq!(*label, TransactionLabel::Commit);
            assert_eq!(*signing, 1);
            assert_eq!(*signature, sent.signature);
            assert_eq!(*blockhash, sent.parsed.blockhash);
            assert_eq!(*last_valid_block_height, sent.last_valid);
            assert_eq!(Some(*compute_unit_limit), sent.parsed.limit);
            assert_eq!(*price_micro_lamports, sent.parsed.price);
            let priority = sent.parsed.priority_fee();
            assert!(
                (BASE_FEE + priority.saturating_sub(1)..=BASE_FEE + priority + 1)
                    .contains(fee_lamports),
                "fee {fee_lamports}, base {BASE_FEE} priority {priority}"
            );
            assert_eq!(*fee_payer, env.solver.address());
            assert!(!capped);
        }
        other => env.fail(format!(
            "the first report is {other:?}, not Signed\n{}",
            recorder.text()
        )),
    }
    let signed_at = 0;
    let sent_at =
        index_of(&reports, |r| matches!(r, Progress::Sent { .. })).expect("a Sent report");
    let confirmed_at = index_of(&reports, |r| {
        matches!(
            r,
            Progress::Reached {
                commitment: Commitment::Confirmed,
                ..
            }
        )
    })
    .expect("Reached at confirmed");
    let ended_at = index_of(&reports, |r| matches!(r, Progress::Ended { .. })).expect("Ended");
    assert!(
        signed_at < sent_at && sent_at < confirmed_at && confirmed_at < ended_at,
        "{}",
        recorder.text()
    );
    assert_eq!(
        ended_at,
        reports.len() - 1,
        "a report after the end: {}",
        recorder.text()
    );
    if let Progress::Sent {
        accepted,
        signature,
        ..
    } = &reports[sent_at]
    {
        assert!(accepted);
        assert_eq!(*signature, sent.signature);
    }
    if let Progress::Reached {
        slot, signature, ..
    } = &reports[confirmed_at]
    {
        assert_eq!(*slot, landing.height + 500);
        assert_eq!(*signature, sent.signature);
    }
    let (action, outcome, signatures) = ended(&env, &reports);
    assert_eq!((action, outcome), (Action::Commit, Outcome::Landed));
    assert_eq!(signatures, vec![sent.signature]);
    assert_eq!(result.transaction.map(|t| t.signatures), Some(signatures));

    // One number for every report of the transaction.
    let numbers: Vec<u64> = reports
        .iter()
        .filter_map(|r| match r {
            Progress::Signed { transaction, .. }
            | Progress::Sent { transaction, .. }
            | Progress::Reached { transaction, .. } => Some(*transaction),
            _ => None,
        })
        .collect();
    assert!(numbers.windows(2).all(|w| w[0] == w[1]), "{numbers:?}");
}

#[test]
fn reports_arrive_on_the_thread_of_the_call() {
    let env = Env::commit_phase();
    let client = env.client();
    let recorder = Recorder::new();
    let caller = Arc::new(Mutex::new(None));
    let (bounty, options, seen) = (env.bounty, recorder.options(), caller.clone());
    env.ok(env.run(&client, move |c| {
        *seen
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(std::thread::current().id());
        c.commit_with(Commit::new(bounty, &SOLUTION_A), &options)
    }));
    let caller = caller
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .expect("thread");
    let threads = recorder.threads();
    assert!(!threads.is_empty());
    assert!(
        threads.iter().all(|t| *t == caller),
        "a report came from another thread"
    );
}

#[test]
fn every_resend_the_node_took_is_reported_with_its_number() {
    let env = Env::commit_phase();
    env.world.policy(Box::new(|tx, _| {
        if tx.send_index < 4 {
            Fate::Drop
        } else {
            Fate::land()
        }
    }));
    let client = env.client();
    let recorder = Recorder::new();
    env.ok(env.commit_with(&client, &SOLUTION_A, Replace::No, recorder.options()));
    let sends = env.world.sends_of(&env.world.signatures()[0]).len();
    let numbers: Vec<u32> = recorder
        .all()
        .iter()
        .filter_map(|r| match r {
            Progress::Resent { resend, .. } => Some(*resend),
            _ => None,
        })
        .collect();
    assert!(sends >= 4);
    assert_eq!(
        numbers,
        (1..sends as u32).collect::<Vec<_>>(),
        "{}",
        recorder.text()
    );
}

#[test]
fn an_expiry_and_a_new_signature_are_reported_under_the_same_transaction_number() {
    let env = Env::commit_phase();
    env.world.policy(by_signing(vec![Fate::Drop], Fate::land()));
    let client = env.client();
    let recorder = Recorder::new();
    env.ok(env.commit_with(&client, &SOLUTION_A, Replace::No, recorder.options()));
    let reports = recorder.all();
    let signatures = env.world.signatures();
    let first = env.world.sends_of(&signatures[0])[0].clone();

    let expired = index_of(&reports, |r| matches!(r, Progress::Expired { .. })).expect("Expired");
    match &reports[expired] {
        Progress::Expired {
            signature,
            last_valid_block_height,
            ..
        } => {
            assert_eq!(*signature, signatures[0]);
            assert_eq!(*last_valid_block_height, first.last_valid);
        }
        _ => unreachable!(),
    }
    let signings = signed(&reports);
    assert_eq!(signings.len(), 2, "{}", recorder.text());
    let (a, b) = match (signings[0], signings[1]) {
        (
            Progress::Signed {
                transaction: ta,
                fee_lamports: fa,
                ..
            },
            Progress::Signed {
                transaction: tb,
                signing,
                fee_lamports: fb,
                signature,
                ..
            },
        ) => {
            assert_eq!(*signing, 2);
            assert_eq!(*signature, signatures[1]);
            ((*ta, *fa), (*tb, *fb))
        }
        _ => unreachable!(),
    };
    assert_eq!(
        a.0, b.0,
        "a new signature of the same transaction has a new number"
    );
    assert!(
        b.1 > a.1,
        "the new signature does not pay more: {} then {}",
        a.1,
        b.1
    );
    let second_signed = index_of(&reports, |r| {
        matches!(r, Progress::Signed { signing: 2, .. })
    })
    .expect("second");
    assert!(expired < second_signed);
    let (_, outcome, all) = ended(&env, &reports);
    assert_eq!(outcome, Outcome::Landed);
    assert_eq!(all, signatures, "every signature, the landed one last");
}

#[test]
fn a_landed_error_a_failed_simulation_and_a_refused_signature_are_reported_as_failures() {
    // Landed with an error.
    let env = Env::commit_phase();
    env.world.policy(Box::new(|tx, _| {
        Fate::Land(Land::default().err(custom(
            code::COMMIT_CLOSED,
            tx.parsed.program_ixs()[0].position,
        )))
    }));
    let client = env.client();
    let recorder = Recorder::new();
    env.err(env.commit_with(&client, &SOLUTION_A, Replace::No, recorder.options()));
    let reports = recorder.all();
    let failed = reports
        .iter()
        .find_map(|r| match r {
            Progress::Failed {
                signature,
                stage,
                failure,
                message,
                ..
            } => Some((*signature, *stage, failure.clone(), message.clone())),
            _ => None,
        })
        .unwrap_or_else(|| env.fail(format!("no Failed report: {}", recorder.text())));
    assert_eq!(failed.0, Some(env.world.signatures()[0]));
    assert_eq!(failed.1, Some(FailureStage::Execution));
    assert_eq!(
        failed.2.and_then(|f| f.program_error()),
        Some(ProgramError::CommitClosed)
    );
    assert!(!failed.3.is_empty());
    assert_eq!(ended(&env, &reports).1, Outcome::Failed);

    // A failed simulation: no Sent report.
    let env = Env::commit_phase();
    env.world.policy(Box::new(|tx, _| {
        Fate::sim_failed(custom(
            code::COMMIT_CLOSED,
            tx.parsed.program_ixs()[0].position,
        ))
    }));
    let client = env.client();
    let recorder = Recorder::new();
    env.err(env.commit_with(&client, &SOLUTION_A, Replace::No, recorder.options()));
    let reports = recorder.all();
    assert!(
        reports.iter().any(|r| matches!(
            r,
            Progress::Failed {
                stage: Some(FailureStage::Simulation),
                ..
            }
        )),
        "{}",
        recorder.text()
    );
    assert!(
        !reports.iter().any(|r| matches!(r, Progress::Sent { .. })),
        "a Sent report after a failed simulation: {}",
        recorder.text()
    );

    // A refused signature: no signature, no stage.
    let env = Env::commit_phase();
    env.solver.set_mode(SignMode::Refuse);
    let client = env.client();
    let recorder = Recorder::new();
    env.err(env.commit_with(&client, &SOLUTION_A, Replace::No, recorder.options()));
    let reports = recorder.all();
    assert!(
        reports.iter().any(|r| matches!(
            r,
            Progress::Failed {
                signature: None,
                stage: None,
                failure: None,
                ..
            }
        )),
        "{}",
        recorder.text()
    );
    let (_, outcome, signatures) = ended(&env, &reports);
    assert_eq!(outcome, Outcome::Failed);
    assert!(signatures.is_empty());
}

#[test]
fn an_abort_after_signing_ends_with_an_unknown_outcome() {
    let run = Limited::Claim.setup();
    let env = &run.env;
    env.world.drop_everything();
    let abort = AbortSignal::new();
    let trigger = abort.clone();
    env.world.after_ms(20_000, move |_| trigger.abort());
    let recorder = Recorder::new();
    env.err(run.go(ActionOptions {
        abort,
        ..recorder.options()
    }));
    let (action, outcome, signatures) = ended(env, &recorder.all());
    assert_eq!((action, outcome), (Action::Claim, Outcome::Unknown));
    assert_eq!(signatures, env.world.signatures());
}

#[test]
fn a_commit_that_sends_nothing_ends_as_not_sent() {
    let env = Env::with(Opts {
        submission: Some((0, false)),
        stored: false,
        ..Opts::default()
    });
    let client = env.client();
    let recorder = Recorder::new();
    env.ok(env.commit_with(&client, &SOLUTION_A, Replace::No, recorder.options()));
    let reports = recorder.all();
    let (action, outcome, signatures) = ended(&env, &reports);
    assert_eq!((action, outcome), (Action::Commit, Outcome::NotSent));
    assert!(signatures.is_empty());
    assert!(signed(&reports).is_empty());
}

#[test]
fn a_send_that_never_answers_is_reported_as_sent_once_and_not_accepted() {
    let env = Env::commit_phase();
    env.world.fail(&[Method::SendTransaction], 1, Fail::Hang);
    env.world.policy(Box::new(|tx, _| {
        if tx.send_index >= 2 {
            Fate::land()
        } else {
            Fate::Drop
        }
    }));
    let client = env.client();
    let recorder = Recorder::new();
    env.ok(env.commit_with(&client, &SOLUTION_A, Replace::No, recorder.options()));
    let sents: Vec<bool> = recorder
        .all()
        .iter()
        .filter_map(|r| match r {
            Progress::Sent { accepted, .. } => Some(*accepted),
            _ => None,
        })
        .collect();
    assert_eq!(sents, vec![false], "{}", recorder.text());
}

// ------------------------------------------------------------------------------ Finalization

#[test]
fn the_call_returns_at_confirmed_and_the_handle_waits_for_finalization_and_reports_it_once() {
    let env = Env::commit_phase();
    let client = env.client();
    let recorder = Recorder::new();
    let result = env.ok(env.commit_with(&client, &SOLUTION_A, Replace::No, recorder.options()));
    let landed = result.transaction.expect("landed");
    let landing = env.world.landing(&landed.signature).expect("landing");
    let finalized_at = landing.at_ms + 32 * SLOT_MS;
    assert!(
        env.world.now_ms() < finalized_at,
        "the call waited for finalization"
    );
    assert!(
        !recorder.all().iter().any(|r| matches!(
            r,
            Progress::Reached {
                commitment: Commitment::Finalized,
                ..
            }
        )),
        "finalization was reported before it was waited for"
    );

    let handle = landed.finalization.clone();
    let slot = env.run_fn(move || handle.wait());
    assert_eq!(slot, Some(landing.height + 500));
    assert!(env.world.now_ms() >= finalized_at);
    let reports = recorder.all();
    let finals: Vec<usize> = (0..reports.len())
        .filter(|i| {
            matches!(
                reports[*i],
                Progress::Reached {
                    commitment: Commitment::Finalized,
                    ..
                }
            )
        })
        .collect();
    assert_eq!(finals.len(), 1, "{}", recorder.text());
    let end = index_of(&reports, |r| matches!(r, Progress::Ended { .. })).expect("Ended");
    assert!(end < finals[0], "Finalized came before Ended");

    // A second wait gives the slot again and reports nothing more.
    let handle = landed.finalization.clone();
    assert_eq!(
        env.run_fn(move || handle.wait()),
        Some(landing.height + 500)
    );
    let again = recorder
        .all()
        .iter()
        .filter(|r| {
            matches!(
                r,
                Progress::Reached {
                    commitment: Commitment::Finalized,
                    ..
                }
            )
        })
        .count();
    assert_eq!(again, 1);
}

#[test]
fn the_option_makes_the_action_itself_wait_for_finalization() {
    let env = Env::commit_phase();
    let client = env.client();
    let recorder = Recorder::new();
    let result = env.ok(env.commit_with(
        &client,
        &SOLUTION_A,
        Replace::No,
        ActionOptions {
            wait_for_finalization: true,
            ..recorder.options()
        },
    ));
    let landing = env
        .world
        .landing(&env.world.signatures()[0])
        .expect("landing");
    assert!(env.world.now_ms() >= landing.at_ms + 32 * SLOT_MS);
    assert!(recorder.all().iter().any(|r| matches!(
        r,
        Progress::Reached {
            commitment: Commitment::Finalized,
            ..
        }
    )));
    assert!(result.transaction.is_some());
}

#[test]
fn finalization_that_is_not_seen_in_about_two_minutes_gives_none() {
    let env = Env::commit_phase();
    env.world.policy(Box::new(|_, _| {
        Fate::Land(Land::default().finalize_after(1_000_000))
    }));
    let client = env.client();
    let recorder = Recorder::new();
    let result = env.ok(env.commit_with(&client, &SOLUTION_A, Replace::No, recorder.options()));
    let handle = result.transaction.expect("landed").finalization;
    let start = env.world.now_ms();
    assert_eq!(env.run_fn(move || handle.wait()), None);
    let waited = env.world.now_ms() - start;
    assert!((100_000..=140_000).contains(&waited), "waited {waited} ms");
    assert!(!recorder.all().iter().any(|r| matches!(
        r,
        Progress::Reached {
            commitment: Commitment::Finalized,
            ..
        }
    )));

    // The action that waits for it returns all the same, after about the same time.
    let env = Env::commit_phase();
    env.world.policy(Box::new(|_, _| {
        Fate::Land(Land::default().finalize_after(1_000_000))
    }));
    let client = env.client();
    let start = env.world.now_ms();
    let result = env.commit_with(
        &client,
        &SOLUTION_A,
        Replace::No,
        ActionOptions {
            wait_for_finalization: true,
            ..ActionOptions::default()
        },
    );
    assert!(result.is_ok(), "{result:?}");
    assert!(env.world.now_ms() - start >= 100_000);
}

#[test]
fn an_abort_ends_the_wait_for_finalization_with_none() {
    let env = Env::commit_phase();
    env.world.policy(Box::new(|_, _| {
        Fate::Land(Land::default().finalize_after(1_000_000))
    }));
    let client = env.client();
    let abort = AbortSignal::new();
    let trigger = abort.clone();
    let result = env.ok(env.commit_with(
        &client,
        &SOLUTION_A,
        Replace::No,
        ActionOptions {
            abort,
            ..ActionOptions::default()
        },
    ));
    let handle = result.transaction.expect("landed").finalization;
    let start = env.world.now_ms();
    env.world.after_ms(5_000, move |_| trigger.abort());
    assert_eq!(env.run_fn(move || handle.wait()), None);
    assert_eq!(env.world.now_ms() - start, 5_000);
}

fn options_with(callback: ProgressCallback) -> ActionOptions {
    ActionOptions {
        on_progress: Some(callback),
        ..ActionOptions::default()
    }
}

#[test]
fn a_progress_callback_that_panics_changes_nothing() {
    let plain = Env::commit_phase();
    let client = plain.client();
    let expected = plain.ok(plain.commit(&client, &SOLUTION_A));

    let env = Env::commit_phase();
    let client = env.client();
    let calls = Arc::new(Mutex::new(0u32));
    let counted = calls.clone();
    let options = options_with(Arc::new(move |_: &Progress| {
        *counted.lock().unwrap_or_else(|e| e.into_inner()) += 1;
        panic!("the callback panics");
    }));
    let result = env.ok(env.commit_with(&client, &SOLUTION_A, Replace::No, options));
    assert_eq!(result.seq, expected.seq);
    assert_eq!(result.transaction.is_some(), expected.transaction.is_some());
    assert_eq!(env.world.signatures().len(), plain.world.signatures().len());
    // Called for every report, not only the first.
    assert!(*calls.lock().unwrap_or_else(|e| e.into_inner()) >= 3);
    // The call left no guard behind.
    env.ok(env.commit(&client, &SOLUTION_A));
}

#[test]
fn a_progress_callback_that_uses_the_same_client_changes_nothing_and_does_not_deadlock() {
    let plain = Env::commit_phase();
    let client = plain.client();
    let expected = plain.ok(plain.commit(&client, &SOLUTION_A));

    let env = Env::commit_phase();
    let client = env.client();
    let inner = client.clone();
    let (bounty, solution) = (env.bounty, SOLUTION_A);
    let seen: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    let options = options_with(Arc::new(move |p: &Progress| {
        if matches!(p, Progress::Sent { .. }) {
            // A read, and a second commit for the pair that is pending.
            let status = inner.status(&bounty);
            let again = inner.commit(&bounty, &solution);
            log.lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(format!("status {status:?}\nagain {again:?}"));
        }
    }));
    // The callback's own calls are calls of their own, which the per-call checks of `run` do not
    // separate from this one.
    let (b, o) = (env.bounty, options);
    let result = env
        .start(&client, move |c| {
            let mut input = Commit::new(b, &SOLUTION_A);
            input.replace = Replace::No;
            c.commit_with(input, &o)
        })
        .join(&env);
    let result = env.ok(result);
    assert_eq!(result.seq, expected.seq);
    assert_eq!(env.world.signatures().len(), plain.world.signatures().len());
    let seen = seen.lock().unwrap_or_else(|e| e.into_inner());
    assert_eq!(seen.len(), 1, "the callback did not run once: {seen:?}");
    // The pending commit blocks the second one (spec 7.2, "Pending commits").
    assert!(seen[0].contains("again Err(CommitPending"), "{}", seen[0]);
}

#[test]
fn when_recording_a_pending_commit_fails_ended_names_no_signature_that_was_never_sent() {
    let env = Env::commit_phase();
    env.store.faults.lock().expect("lock").pending = true;
    let client = env.client();
    let recorder = Recorder::new();
    let error = env.err(env.commit_with(&client, &SOLUTION_A, Replace::No, recorder.options()));
    assert!(matches!(error, Error::SolutionStore(_)), "{error:?}");
    assert!(env.world.sent().is_empty());
    let sent = env.world.signatures();
    for report in recorder.all() {
        if let Progress::Ended { signatures, .. } = &report {
            assert!(
                signatures.iter().all(|s| sent.contains(s)),
                "Ended lists a signature that was never sent: {report:?}\n{}",
                recorder.text()
            );
        }
    }
}
