//! Spec 7.2 "Landing transactions": resending, signing again, how a call ends, simulation, a
//! claim that fails, a limit that is too low, the compute limit.

use sudoku_bounty_sdk::*;

use crate::chain::*;
use crate::env::*;
use crate::world::*;

/// The position in the transaction of the program instruction a send is about.
fn first_program_position(tx: &SentTx) -> usize {
    tx.parsed.program_ixs().first().map_or(0, |i| i.position)
}

fn transaction_failed(env: &Env, error: Error) -> TransactionFailed {
    match error {
        Error::TransactionFailed(f) => *f,
        other => env.fail(format!("expected TransactionFailed, got {other:?}")),
    }
}

fn outcome_unknown(env: &Env, error: Error) -> OutcomeUnknown {
    match error {
        Error::OutcomeUnknown(u) => *u,
        other => env.fail(format!("expected OutcomeUnknown, got {other:?}")),
    }
}

// ------------------------------------------------------------------------------ Resending

#[test]
fn a_signed_transaction_is_resent_unchanged_and_only_its_first_send_is_simulated() {
    let env = Env::commit_phase();
    env.world.policy(Box::new(|tx, _| {
        if tx.send_index < 4 {
            Fate::Drop
        } else {
            Fate::land()
        }
    }));
    let client = env.client();
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    let signatures = env.world.signatures();
    assert_eq!(signatures.len(), 1, "{}", env.world.log_text());
    let sends = env.world.sends_of(&signatures[0]);
    assert!(sends.len() >= 4, "only {} sends", sends.len());
    for (i, send) in sends.iter().enumerate() {
        assert_eq!(
            send.wire(),
            sends[0].wire(),
            "send {i} differs from the first"
        );
        assert_eq!(
            send.simulate,
            i == 0,
            "send {i}: simulate is {}",
            send.simulate
        );
    }
    assert_eq!(result.transaction.map(|t| t.signatures), Some(signatures));
}

#[test]
fn a_late_transaction_is_waited_for_while_it_can_still_land() {
    // It lands 50 seconds after the send. The blockhash is valid for 60.
    let env = Env::commit_phase();
    env.world
        .policy(Box::new(|_, _| Fate::Land(Land::default().after(50_000))));
    let client = env.client();
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    assert_eq!(env.world.signatures().len(), 1, "{}", env.world.log_text());
    assert_eq!(result.transaction.map(|t| t.signatures.len()), Some(1));
}

#[test]
fn a_transaction_with_a_status_is_never_called_expired_however_far_the_finalized_height_goes() {
    // Included at once, and only processed for 400 blocks (160 seconds), far past its last valid
    // block height.
    let env = Env::commit_phase();
    env.world.policy(Box::new(|_, _| {
        Fate::Land(Land::default().confirm_after(400))
    }));
    let client = env.client();
    env.ok(env.commit(&client, &SOLUTION_A));
    let sent = env.world.sent();
    assert_eq!(env.world.signatures().len(), 1, "{}", env.world.log_text());
    assert!(
        env.world.height(Commitment::Finalized) > sent[0].last_valid,
        "the finalized height never passed the last valid height"
    );
}

#[test]
fn a_new_version_is_signed_only_after_expiry_is_proven_by_a_history_search() {
    let env = Env::commit_phase();
    env.world.policy(by_signing(vec![Fate::Drop], Fate::land()));
    let client = env.client();
    env.ok(env.commit(&client, &SOLUTION_A));
    let signatures = env.world.signatures();
    assert_eq!(signatures.len(), 2, "{}", env.world.log_text());
    let first = env.world.sends_of(&signatures[0])[0].clone();
    let second = env.world.sends_of(&signatures[1])[0].clone();
    // The finalized block was past the last valid height when the second was signed.
    assert!(
        env.world.height_at_ms(second.at_ms, Commitment::Finalized) > first.last_valid,
        "second signed at {} ms; finalized height {} <= last valid {}",
        second.at_ms,
        env.world.height_at_ms(second.at_ms, Commitment::Finalized),
        first.last_valid
    );
    // A status query for the first signature, answered at or after the slot of the first finalized
    // block past its last valid height, found nothing, before the second was signed.
    let slot_past = first.last_valid + 1 + 500;
    let proof = env.world.status_queries().into_iter().find(|q| {
        q.seq < second.seq && q.signatures.contains(&signatures[0]) && q.context_slot >= slot_past
    });
    assert!(
        proof.is_some(),
        "no status query proves the expiry\n{}",
        env.world.log_text()
    );
    // A new blockhash and a higher fee.
    assert_ne!(first.parsed.blockhash, second.parsed.blockhash);
    assert_eq!(second.parsed.price, first.parsed.price * 2);
}

#[test]
fn a_failed_status_query_proves_nothing() {
    let run = Limited::Claim.setup();
    let env = &run.env;
    env.world.drop_everything();
    // From the moment expiry could be proven, every status query fails.
    let proven: When = std::sync::Arc::new(|w: &World| {
        w.sent()
            .first()
            .is_some_and(|s| w.height(Commitment::Finalized) > s.last_valid)
    });
    env.world.fail_when(
        &[Method::GetSignatureStatuses],
        i64::MAX,
        Fail::Error(unavailable()),
        Some(proven),
    );
    let error = env.err(run.go(ActionOptions::default()));
    let unknown = outcome_unknown(env, error);
    let sent = env.world.sent();
    assert_eq!(env.world.signatures().len(), 1, "{}", env.world.log_text());
    assert_eq!(unknown.attempts.len(), 1);
    assert_eq!(unknown.attempts[0].signature, sent[0].signature);
    assert_eq!(
        unknown.attempts[0].last_valid_block_height,
        sent[0].last_valid
    );
    assert!(env.world.height(Commitment::Finalized) > sent[0].last_valid);
    assert!(
        matches!(unknown.cause, Error::Network { .. }),
        "{:?}",
        unknown.cause
    );
}

#[test]
fn an_answer_from_a_node_behind_the_finalized_block_proves_nothing() {
    let run = Limited::Claim.setup();
    let env = &run.env;
    env.world.drop_everything();
    // The node that answers status queries stays one block short of the processed head.
    let stuck = env.world.processed_height() - 1;
    env.world.knobs(|k| k.status_pinned_height = Some(stuck));
    let error = env.err(run.go(ActionOptions::default()));
    let unknown = outcome_unknown(env, error);
    assert_eq!(env.world.signatures().len(), 1, "{}", env.world.log_text());
    assert_eq!(unknown.attempts.len(), 1);
    assert!(
        env.world.height(Commitment::Finalized) > env.world.sent()[0].last_valid,
        "the finalized block never passed the last valid height"
    );
}

#[test]
fn slow_requests_and_rate_limits_do_not_hasten_expiry() {
    let env = Env::commit_phase();
    env.world.policy(by_signing(vec![Fate::Drop], Fate::land()));
    env.world.knobs(|k| {
        k.latency_ms.insert(Method::GetFinalizedBlock, 15_000);
        k.latency_ms.insert(Method::GetSignatureStatuses, 15_000);
        k.sleep_skew = (3, 1);
    });
    env.world.fail(
        &[Method::GetSignatureStatuses],
        3,
        Fail::Error(rate_limited(Some(std::time::Duration::from_secs(8)))),
    );
    let client = env.client();
    env.ok(env.commit(&client, &SOLUTION_A));
    // The world records a violation if the second version was signed while the first could land.
    assert_eq!(env.world.signatures().len(), 2, "{}", env.world.log_text());
}

#[test]
fn a_status_that_shows_processed_and_is_then_forgotten_is_still_found_expired() {
    let env = Env::commit_phase();
    env.world.policy(by_signing(
        vec![Fate::ProcessedThenGone { show_blocks: 5 }],
        Fate::land(),
    ));
    let client = env.client();
    env.ok(env.commit(&client, &SOLUTION_A));
    assert_eq!(env.world.signatures().len(), 2, "{}", env.world.log_text());
}

#[test]
fn resends_go_on_while_an_earlier_send_is_unanswered() {
    let env = Env::commit_phase();
    env.world.fail(&[Method::SendTransaction], 1, Fail::Hang);
    env.world.policy(Box::new(|tx, _| {
        if tx.send_index >= 3 {
            Fate::land()
        } else {
            Fate::Drop
        }
    }));
    let client = env.client();
    env.ok(env.commit(&client, &SOLUTION_A));
    let signatures = env.world.signatures();
    assert_eq!(signatures.len(), 1, "{}", env.world.log_text());
    let sends = env.world.sends_of(&signatures[0]);
    let gap = sends[1].at_ms - sends[0].at_ms;
    assert!(
        (5_000..30_000).contains(&gap),
        "the first resend came {gap} ms after a send that never answered"
    );
}

#[test]
fn a_send_without_an_answer_counts_as_sent_and_the_transaction_is_not_signed_again() {
    let env = Env::commit_phase();
    env.world.fail(&[Method::SendTransaction], 1, Fail::Hang);
    let client = env.client();
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    assert_eq!(env.world.signatures().len(), 1, "{}", env.world.log_text());
    assert!(result.transaction.is_some());
}

// ------------------------------------------------------------------------------ Simulation

#[test]
fn the_first_send_is_waited_for_up_to_five_seconds_before_anything_is_resent() {
    // The node answers after three seconds.
    let env = Env::commit_phase();
    env.world
        .fail(&[Method::SendTransaction], 1, Fail::Delay(3_000));
    env.world.policy(Box::new(|tx, _| {
        if tx.send_index >= 2 {
            Fate::land()
        } else {
            Fate::Drop
        }
    }));
    let client = env.client();
    env.ok(env.commit(&client, &SOLUTION_A));
    let sends = env.world.sends_of(&env.world.signatures()[0]);
    assert!(
        sends[1].at_ms - sends[0].at_ms >= 3_000,
        "resent {} ms after a send that answered after 3,000",
        sends[1].at_ms - sends[0].at_ms
    );

    // The node never answers: five seconds.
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
    env.ok(env.commit(&client, &SOLUTION_A));
    let sends = env.world.sends_of(&env.world.signatures()[0]);
    assert!(
        sends[1].at_ms - sends[0].at_ms >= 5_000,
        "resent {} ms after a send that never answered",
        sends[1].at_ms - sends[0].at_ms
    );
}

#[test]
fn a_simulation_that_fails_within_five_seconds_ends_the_call() {
    let env = Env::commit_phase();
    env.world.policy(Box::new(|tx, _| {
        Fate::sim_failed(custom(code::COMMIT_CLOSED, first_program_position(tx)))
    }));
    let client = env.client();
    let failed = transaction_failed(&env, env.err(env.commit(&client, &SOLUTION_A)));
    assert_eq!(failed.stage, FailureStage::Simulation);
    assert_eq!(failed.program_error(), Some(ProgramError::CommitClosed));
    assert_eq!(failed.slot, None);
    assert_eq!(env.world.sent().len(), 1, "{}", env.world.log_text());
    assert_eq!(failed.signature, env.world.signatures()[0]);
    assert!(env.world.landed_signatures().is_empty());
}

#[test]
fn a_simulation_that_fails_after_five_seconds_changes_nothing_when_the_transaction_lands() {
    // The first answer is a failure, eight seconds late. The resend, which skips the simulation,
    // lands only at eleven seconds, after that failure has arrived.
    let env = Env::commit_phase();
    env.world.policy(Box::new(|tx, _| {
        if tx.send_index == 1 {
            Fate::SimFailed {
                failure: custom(code::COMMIT_CLOSED, first_program_position(tx)),
                answer_after_ms: 8_000,
            }
        } else {
            Fate::Land(Land::default().after(6_000))
        }
    }));
    let client = env.client();
    let result = env.commit(&client, &SOLUTION_A);
    assert!(result.is_ok(), "{result:?}\n{}", env.world.log_text());
    assert_eq!(env.world.signatures().len(), 1);
}

#[test]
fn a_late_failed_simulation_leaves_the_decision_to_the_status_or_the_expiry() {
    let env = Env::commit_phase();
    env.world
        .policy(Box::new(|tx, _| match (tx.signing_index, tx.send_index) {
            (0, 1) => Fate::SimFailed {
                failure: custom(code::COMMIT_CLOSED, first_program_position(tx)),
                answer_after_ms: 8_000,
            },
            (0, _) => Fate::Drop,
            _ => Fate::land(),
        }));
    let client = env.client();
    let result = env.commit(&client, &SOLUTION_A);
    assert!(result.is_ok(), "{result:?}\n{}", env.world.log_text());
    assert_eq!(env.world.signatures().len(), 2, "{}", env.world.log_text());
}

#[test]
fn a_node_that_does_not_know_the_blockhash_yet_is_asked_again() {
    let env = Env::commit_phase();
    env.world.policy(Box::new(|tx, _| {
        if tx.send_index == 1 {
            Fate::sim_failed(transaction_error(
                solana_transaction_error::TransactionError::BlockhashNotFound,
            ))
        } else {
            Fate::land()
        }
    }));
    let client = env.client();
    let result = env.commit(&client, &SOLUTION_A);
    assert!(result.is_ok(), "{result:?}\n{}", env.world.log_text());
    assert_eq!(env.world.signatures().len(), 1);
    assert!(env.world.sent().len() >= 2);
}

#[test]
fn an_answer_that_the_transaction_was_processed_already_means_it_landed() {
    let env = Env::commit_phase();
    env.world.policy(Box::new(|_, _| {
        Fate::Land(Land::default().already_processed())
    }));
    let client = env.client();
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    let signatures = env.world.signatures();
    assert_eq!(signatures.len(), 1, "{}", env.world.log_text());
    assert_eq!(result.transaction.map(|t| t.signature), Some(signatures[0]));
    assert!(env
        .world
        .status_queries()
        .iter()
        .any(|q| q.signatures.contains(&signatures[0])));
}

// -------------------------------------------------------------------------- Signing again

#[test]
fn an_action_other_than_a_commit_or_a_reveal_is_signed_at_most_three_times() {
    for action in LIMITED {
        let run = action.setup();
        let env = &run.env;
        env.world.drop_everything();
        let error = env.err(run.go(ActionOptions::default()));
        let failed = transaction_failed(env, error);
        let signatures = env.world.signatures();
        assert_eq!(signatures.len(), 3, "{action:?}: {}", env.world.log_text());
        assert_eq!(failed.stage, FailureStage::Expiry, "{action:?}");
        assert!(failed.failure.is_none(), "{action:?}");
        assert_eq!(failed.slot, None, "{action:?}");
        assert_eq!(
            failed.signature, signatures[2],
            "{action:?}: the last signature"
        );
        let prices: Vec<u64> = signatures
            .iter()
            .map(|s| env.world.sends_of(s)[0].parsed.price)
            .collect();
        assert_eq!(prices[1], prices[0] * 2, "{action:?}: {prices:?}");
        assert_eq!(prices[2], prices[0] * 4, "{action:?}: {prices:?}");
    }
}

#[test]
fn the_third_signature_can_land() {
    for action in LIMITED {
        let run = action.setup();
        let env = &run.env;
        env.world
            .policy(by_signing(vec![Fate::Drop, Fate::Drop], Fate::land()));
        let signatures = env.ok(run.go(ActionOptions::default()));
        assert_eq!(signatures.len(), 3, "{action:?}: {}", env.world.log_text());
        assert_eq!(signatures, env.world.signatures(), "{action:?}");
    }
}

#[test]
fn a_create_signed_again_keeps_its_id_and_its_address() {
    let run = Limited::Create.setup();
    let env = &run.env;
    env.world.policy(by_signing(vec![Fate::Drop], Fate::land()));
    env.ok(run.go(ActionOptions::default()));
    let sent = env.world.sent();
    let sigs = env.world.signatures();
    let args: Vec<CreateArgs> = sigs
        .iter()
        .filter_map(|s| {
            let t = env.world.sends_of(s)[0].clone();
            t.parsed
                .program_ixs()
                .first()
                .and_then(|i| decode_create(&i.data))
        })
        .collect();
    assert_eq!(args.len(), 2, "{sent:?}");
    assert_eq!(args[0].id, args[1].id);
    let accounts: Vec<_> = sigs
        .iter()
        .map(|s| env.world.sends_of(s)[0].parsed.program_ixs()[0].accounts[1])
        .collect();
    assert_eq!(accounts[0], accounts[1]);
}

#[test]
fn a_commit_is_signed_again_until_its_deadline_and_never_after() {
    // Commits close in 400 seconds; every version is dropped.
    let env = Env::with(Opts {
        commit_in: 400,
        ..Opts::default()
    });
    env.world.drop_everything();
    let client = env.client();
    let error = env.err(env.commit(&client, &SOLUTION_A));
    let signatures = env.world.signatures();
    assert!(signatures.len() > 3, "signed {} times", signatures.len());
    for s in &signatures {
        let sent = &env.world.sends_of(s)[0];
        assert!(
            sent.clock[1] < env.commit_deadline,
            "{s} was signed at {} ms, when the chain's clock {} had reached the deadline {}",
            sent.at_ms,
            sent.clock[1],
            env.commit_deadline
        );
    }
    let ended_properly = match &error {
        Error::TransactionFailed(f) => f.stage == FailureStage::Expiry,
        Error::WrongPhase(_) => true,
        _ => false,
    };
    assert!(ended_properly, "{error:?}");
}

#[test]
fn a_reveal_is_signed_again_until_its_deadline_and_never_after() {
    let env = Env::with(Opts {
        commit_in: -100,
        reveal_window: 400,
        submission: Some((0, false)),
        ..Opts::default()
    });
    env.world.drop_everything();
    let client = env.client();
    let error = env.err(env.reveal(&client));
    let signatures = env.world.signatures();
    assert!(signatures.len() > 3, "signed {} times", signatures.len());
    for s in &signatures {
        let sent = &env.world.sends_of(s)[0];
        assert!(
            sent.clock[1] < env.reveal_deadline,
            "{s} was signed after the reveal deadline: clock {} deadline {}",
            sent.clock[1],
            env.reveal_deadline
        );
    }
    let ended_properly = match &error {
        Error::TransactionFailed(f) => f.stage == FailureStage::Expiry,
        Error::WrongPhase(_) => true,
        _ => false,
    };
    assert!(ended_properly, "{error:?}");
}

#[test]
fn a_commit_that_lands_on_a_late_signature_succeeds() {
    let env = Env::commit_phase();
    env.world.policy(by_signing(
        vec![Fate::Drop, Fate::Drop, Fate::Drop, Fate::Drop],
        Fate::land(),
    ));
    let client = env.client();
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    assert_eq!(env.world.signatures().len(), 5, "{}", env.world.log_text());
    assert_eq!(result.transaction.map(|t| t.signatures.len()), Some(5));
}

// ------------------------------------------------------------------------ How a call ends

#[test]
fn a_transaction_has_landed_when_it_is_confirmed_not_when_it_is_processed() {
    // Confirmed 40 blocks (16 seconds) after it was included.
    let env = Env::commit_phase();
    env.world.policy(Box::new(|_, _| {
        Fate::Land(Land::default().confirm_after(40))
    }));
    let client = env.client();
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    let landing = env
        .world
        .landing(&env.world.signatures()[0])
        .expect("it was included");
    assert!(
        env.world.now_ms() >= landing.at_ms + 16_000,
        "the call returned at {} ms; the transaction was confirmed at {} ms",
        env.world.now_ms(),
        landing.at_ms + 16_000
    );
    assert_eq!(
        result.transaction.map(|t| t.slot),
        Some(landing.height + 500),
        "the slot is that of the block that included it"
    );
}

#[test]
fn a_landed_error_ends_the_call_with_that_error_after_one_signature() {
    let env = Env::commit_phase();
    env.world.policy(Box::new(|tx, _| {
        Fate::Land(Land::default().err(custom(code::COMMIT_CLOSED, first_program_position(tx))))
    }));
    let client = env.client();
    let failed = transaction_failed(&env, env.err(env.commit(&client, &SOLUTION_A)));
    let signatures = env.world.signatures();
    assert_eq!(signatures.len(), 1, "{}", env.world.log_text());
    assert_eq!(failed.stage, FailureStage::Execution);
    assert_eq!(failed.program_error(), Some(ProgramError::CommitClosed));
    assert_eq!(failed.signature, signatures[0]);
    let landing = env.world.landing(&signatures[0]).expect("it landed");
    assert_eq!(failed.slot, Some(landing.height + 500));
}

#[test]
fn a_landed_error_is_reported_once_confirmed_not_once_processed() {
    let env = Env::commit_phase();
    env.world.policy(Box::new(|tx, _| {
        Fate::Land(
            Land::default()
                .confirm_after(40)
                .err(custom(code::COMMIT_CLOSED, first_program_position(tx))),
        )
    }));
    let client = env.client();
    env.err(env.commit(&client, &SOLUTION_A));
    let landing = env
        .world
        .landing(&env.world.signatures()[0])
        .expect("it landed");
    assert!(env.world.now_ms() >= landing.at_ms + 16_000);
}

#[test]
fn a_landed_error_on_a_later_signature_carries_that_signature() {
    let env = Env::commit_phase();
    env.world.policy(Box::new(|tx, _| {
        if tx.signing_index == 0 {
            Fate::Drop
        } else {
            Fate::Land(Land::default().err(custom(code::COMMIT_CLOSED, first_program_position(tx))))
        }
    }));
    let client = env.client();
    let failed = transaction_failed(&env, env.err(env.commit(&client, &SOLUTION_A)));
    let signatures = env.world.signatures();
    assert_eq!(signatures.len(), 2);
    assert_eq!(failed.signature, signatures[1]);
}

#[test]
fn an_error_that_is_not_the_programs_keeps_the_raw_failure() {
    let env = Env::commit_phase();
    env.world.policy(Box::new(|tx, _| {
        Fate::Land(Land::default().err(instruction_error(
            solana_instruction::error::InstructionError::Custom(1),
            first_program_position(tx),
        )))
    }));
    let client = env.client();
    let failed = transaction_failed(&env, env.err(env.commit(&client, &SOLUTION_A)));
    assert_eq!(failed.program_error(), None);
    let failure = failed.failure.expect("the failure is kept");
    assert!(matches!(
        failure.error,
        Some(solana_transaction_error::TransactionError::InstructionError(_, _))
    ));
}

#[test]
fn an_abort_after_signing_ends_with_an_unknown_outcome_that_carries_every_signature() {
    for action in [Limited::Claim, Limited::Close, Limited::RecoverRent] {
        let run = action.setup();
        let env = &run.env;
        env.world.drop_everything();
        let abort = AbortSignal::new();
        let trigger = abort.clone();
        // Long enough for the first version to expire and a second to be signed.
        env.world.after_ms(100_000, move |_| trigger.abort());
        let options = ActionOptions {
            abort,
            ..ActionOptions::default()
        };
        let unknown = outcome_unknown(env, env.err(run.go(options)));
        assert!(
            matches!(unknown.cause, Error::Aborted),
            "{action:?}: {:?}",
            unknown.cause
        );
        let signatures = env.world.signatures();
        assert_eq!(signatures.len(), 2, "{action:?}: {}", env.world.log_text());
        assert_eq!(unknown.attempts.len(), 2, "{action:?}");
        for (attempt, signature) in unknown.attempts.iter().zip(&signatures) {
            assert_eq!(&attempt.signature, signature);
            assert_eq!(
                attempt.last_valid_block_height,
                env.world.sends_of(signature)[0].last_valid
            );
        }
        assert!(unknown.created.is_none(), "{action:?}");
    }
}

#[test]
fn an_unknown_create_carries_the_address_and_the_id_and_calling_again_with_it_cannot_fund_twice() {
    let run = Limited::Create.setup();
    let env = &run.env;
    // The create lands, but nothing about it can be read.
    env.world
        .fail_always(&[Method::GetSignatureStatuses], Fail::Error(unavailable()));
    let unknown = outcome_unknown(env, env.err(run.go(ActionOptions::default())));
    let (address, id) = unknown.created.expect("a create carries its bounty and id");
    assert_eq!(address, env.bounty);
    assert_eq!(id, env.spec.id);
    assert_eq!(env.world.signatures().len(), 1);
    assert!(
        env.world.account(&address).is_some(),
        "the bounty exists in the world"
    );

    // Again, with that id: nothing is sent, and the error says why.
    env.world.heal();
    let sent_before = env.world.sent().len();
    let error = env.err(env.run_fn({
        let client = run.client.clone();
        move || client.create_bounty(create_input(Some(id)))
    }));
    match error {
        Error::BountyExists(exists) => {
            assert_eq!(exists.bounty, address);
            assert_eq!(exists.id, id);
            assert!(exists.failed.is_none());
        }
        other => env.fail(format!("expected BountyExists, got {other:?}")),
    }
    assert_eq!(
        env.world.sent().len(),
        sent_before,
        "a second create was sent"
    );
}

#[test]
fn a_create_that_did_not_land_can_be_repeated_with_its_id() {
    let run = Limited::Create.setup();
    let env = &run.env;
    env.world.drop_everything();
    let abort = AbortSignal::new();
    let trigger = abort.clone();
    env.world.after_ms(20_000, move |_| trigger.abort());
    let unknown = outcome_unknown(
        env,
        env.err(run.go(ActionOptions {
            abort,
            ..ActionOptions::default()
        })),
    );
    let (_, id) = unknown.created.expect("the id");
    // Everything it sent has expired; the node now lands what it is sent.
    env.world.advance_ms(200_000);
    env.world.land_everything();
    let created = env.ok(env.run_fn({
        let client = run.client.clone();
        move || client.create_bounty(create_input(Some(id)))
    }));
    assert_eq!(created.id, id);
    assert_eq!(created.bounty, env.bounty);
}

#[test]
fn a_create_without_an_id_picks_a_new_one_each_time() {
    let run = Limited::Create.setup();
    let env = &run.env;
    let client = run.client.clone();
    let a = env.ok(env.run_fn({
        let client = client.clone();
        move || client.create_bounty(create_input(None))
    }));
    let b = env.ok(env.run_fn(move || client.create_bounty(create_input(None))));
    assert_ne!(a.id, b.id);
    assert_ne!(a.bounty, b.bounty);
}

#[test]
fn a_bounty_that_appears_after_the_create_was_signed_fails_with_the_transaction_that_found_it() {
    let run = Limited::Create.setup();
    let env = &run.env;
    // The create of an earlier call, made elsewhere, lands first.
    let spec = env.spec.clone();
    env.world.after_ms(100, move |w| {
        w.put_bounty(&spec);
    });
    let error = env.err(run.go(ActionOptions::default()));
    match error {
        Error::BountyExists(exists) => {
            assert_eq!(exists.bounty, env.bounty);
            let failed = exists.failed.expect("the failed create is carried");
            assert_eq!(failed.signature, env.world.signatures()[0]);
            assert_eq!(failed.stage, FailureStage::Execution);
            assert!(failed.slot.is_some());
            assert!(matches!(
                failed.failure.as_ref().and_then(|f| f.error.clone()),
                Some(
                    solana_transaction_error::TransactionError::InstructionError(
                        _,
                        solana_instruction::error::InstructionError::AccountAlreadyInitialized
                    )
                )
            ));
        }
        other => env.fail(format!("expected BountyExists, got {other:?}")),
    }
    assert_eq!(env.world.signatures().len(), 1);
}

#[test]
fn a_bounty_found_by_the_simulation_says_that_the_create_did_not_land() {
    let run = Limited::Create.setup();
    let env = &run.env;
    let spec = env.spec.clone();
    // The bounty appears while the node simulates the first send, which then fails.
    env.world.policy(Box::new(move |tx, w| {
        w.put_bounty(&spec);
        Fate::sim_failed(instruction_error(
            solana_instruction::error::InstructionError::AccountAlreadyInitialized,
            first_program_position(tx),
        ))
    }));
    let error = env.err(run.go(ActionOptions::default()));
    match error {
        Error::BountyExists(exists) => {
            let failed = exists.failed.expect("the failed create is carried");
            assert_eq!(failed.stage, FailureStage::Simulation);
            assert_eq!(failed.slot, None);
            assert_eq!(failed.signature, env.world.signatures()[0]);
        }
        other => env.fail(format!("expected BountyExists, got {other:?}")),
    }
}

// ------------------------------------------------------------------------ A claim that fails

fn claim_position(tx: &SentTx) -> usize {
    tx.parsed.position_of(4).unwrap_or(usize::MAX)
}

fn reveal_position(tx: &SentTx) -> usize {
    tx.parsed.position_of(3).unwrap_or(usize::MAX)
}

#[test]
fn a_reveal_with_a_claim_that_fails_in_the_simulation_is_signed_again_alone_at_once() {
    let env = Env::reveal_phase();
    env.world.policy(Box::new(|tx, _| {
        if tx.signing_index == 0 {
            Fate::sim_failed(custom(code::CLAIM_NOT_OPEN, claim_position(tx)))
        } else {
            Fate::land()
        }
    }));
    let client = env.client();
    let result = env.ok(env.reveal(&client));
    let sigs = env.world.signatures();
    assert_eq!(sigs.len(), 2, "{}", env.world.log_text());
    let (a, b) = (
        env.world.sends_of(&sigs[0])[0].clone(),
        env.world.sends_of(&sigs[1])[0].clone(),
    );
    assert_eq!(a.parsed.discriminators(), vec![3, 4]);
    assert_eq!(b.parsed.discriminators(), vec![3]);
    assert!(
        b.at_ms - a.at_ms <= 1_000,
        "the lone reveal came {} ms later",
        b.at_ms - a.at_ms
    );
    assert_eq!(result.outcome, RevealOutcome::Revealed);
    assert!(!result.claimed);
    assert!(result.claim_due);
    assert_eq!(
        result.claim_skipped,
        Some(ClaimSkipped::ClaimFailed(Some(ProgramError::ClaimNotOpen)))
    );
}

#[test]
fn a_reveal_with_a_claim_that_fails_on_landing_is_signed_again_alone() {
    let env = Env::reveal_phase();
    env.world.policy(Box::new(|tx, _| {
        if tx.signing_index == 0 {
            Fate::Land(Land::default().err(custom(code::CLAIM_NOT_OPEN, claim_position(tx))))
        } else {
            Fate::land()
        }
    }));
    let client = env.client();
    let result = env.ok(env.reveal(&client));
    let sigs = env.world.signatures();
    assert_eq!(sigs.len(), 2, "{}", env.world.log_text());
    assert_eq!(
        env.world.sends_of(&sigs[1])[0].parsed.discriminators(),
        vec![3]
    );
    assert_eq!(result.outcome, RevealOutcome::Revealed);
    assert!(result.claim_due && !result.claimed);
}

#[test]
fn a_failure_of_the_reveal_instruction_itself_ends_the_call_and_is_not_signed_again() {
    let env = Env::reveal_phase();
    env.world.policy(Box::new(|tx, _| {
        Fate::sim_failed(custom(code::REVEAL_CLOSED, reveal_position(tx)))
    }));
    let client = env.client();
    let failed = transaction_failed(&env, env.err(env.reveal(&client)));
    assert_eq!(failed.program_error(), Some(ProgramError::RevealClosed));
    assert_eq!(env.world.signatures().len(), 1);
}

#[test]
fn a_lone_reveal_that_fails_too_ends_the_call_with_its_error() {
    let env = Env::reveal_phase();
    env.world.policy(Box::new(|tx, _| match tx.signing_index {
        0 => Fate::sim_failed(custom(code::CLAIM_NOT_OPEN, claim_position(tx))),
        _ => Fate::Land(Land::default().err(custom(code::REVEAL_CLOSED, reveal_position(tx)))),
    }));
    let client = env.client();
    let failed = transaction_failed(&env, env.err(env.reveal(&client)));
    let sigs = env.world.signatures();
    assert_eq!(sigs.len(), 2, "{}", env.world.log_text());
    assert_eq!(failed.program_error(), Some(ProgramError::RevealClosed));
    assert_eq!(failed.signature, sigs[1]);
}

#[test]
fn an_already_verified_of_the_other_version_is_not_an_error() {
    let env = Env::reveal_phase();
    let (bounty, solver, commitment) = (env.bounty, env.solver.address(), env.commitment);
    let mut spec = env.spec.clone();
    spec.winners = vec![0];
    env.world
        .policy(Box::new(move |tx, _| match tx.signing_index {
            0 => Fate::sim_failed(custom(code::CLAIM_NOT_OPEN, claim_position(tx))),
            _ => {
                // The other version took effect before this one was included.
                let spec = spec.clone();
                Fate::Land(
                    Land::default()
                        .err(custom(code::ALREADY_VERIFIED, reveal_position(tx)))
                        .hook(move |w, _| {
                            let mut sub = SubmissionSpec::new(bounty, solver, commitment, 0);
                            sub.verified = true;
                            w.put_submission(&sub);
                            w.put_bounty(&spec);
                        }),
                )
            }
        }));
    let client = env.client();
    let result = env.ok(env.reveal(&client));
    assert_ne!(result.outcome, RevealOutcome::SubmissionClosed);
    assert!(result.claim_due || result.claimed, "{result:?}");
}

// ----------------------------------------------------------------- A limit that is too low

fn limit_of(env: &Env, signature: &solana_signature::Signature) -> u32 {
    env.world.sends_of(signature)[0].parsed.limit.unwrap_or(0)
}

#[test]
fn a_transaction_that_ran_out_of_compute_is_signed_again_once_with_twice_the_limit() {
    for kind in ["simulation", "landed"] {
        for failure in [
            out_of_compute as fn(usize) -> TransactionFailure,
            failed_to_complete,
        ] {
            let run = Limited::Claim.setup();
            let env = &run.env;
            let landed = kind == "landed";
            env.world.policy(Box::new(move |tx, _| {
                if tx.signing_index > 0 {
                    return Fate::land();
                }
                let f = failure(first_program_position(tx));
                if landed {
                    Fate::Land(Land::default().err(f))
                } else {
                    Fate::sim_failed(f)
                }
            }));
            let signatures = env.ok(run.go(ActionOptions::default()));
            let sigs = env.world.signatures();
            assert_eq!(sigs.len(), 2, "{kind}: {}", env.world.log_text());
            assert_eq!(signatures, sigs);
            assert_eq!(
                limit_of(env, &sigs[1]),
                2 * limit_of(env, &sigs[0]),
                "{kind}"
            );
        }
    }
}

#[test]
fn it_is_signed_again_with_more_compute_only_once() {
    let run = Limited::Claim.setup();
    let env = &run.env;
    env.world.policy(Box::new(|tx, _| {
        Fate::sim_failed(out_of_compute(first_program_position(tx)))
    }));
    let failed = transaction_failed(env, env.err(run.go(ActionOptions::default())));
    assert_eq!(env.world.signatures().len(), 2, "{}", env.world.log_text());
    assert_eq!(failed.stage, FailureStage::Simulation);
    assert_eq!(failed.signature, env.world.signatures()[1]);
}

#[test]
fn compute_that_runs_out_after_the_reveal_sends_the_reveal_alone() {
    let env = Env::reveal_phase();
    env.world.policy(Box::new(|tx, _| {
        if tx.signing_index == 0 {
            Fate::sim_failed(out_of_compute(claim_position(tx)))
        } else {
            Fate::land()
        }
    }));
    let client = env.client();
    let result = env.ok(env.reveal(&client));
    let sigs = env.world.signatures();
    assert_eq!(sigs.len(), 2, "{}", env.world.log_text());
    assert_eq!(
        env.world.sends_of(&sigs[1])[0].parsed.discriminators(),
        vec![3]
    );
    assert!(result.claim_due && !result.claimed);
}

#[test]
fn compute_that_runs_out_in_the_reveal_itself_signs_both_again_with_twice_the_limit() {
    let env = Env::reveal_phase();
    env.world.policy(Box::new(|tx, _| {
        if tx.signing_index == 0 {
            Fate::sim_failed(out_of_compute(reveal_position(tx)))
        } else {
            Fate::land()
        }
    }));
    let client = env.client();
    let result = env.ok(env.reveal(&client));
    let sigs = env.world.signatures();
    assert_eq!(sigs.len(), 2, "{}", env.world.log_text());
    assert_eq!(
        env.world.sends_of(&sigs[1])[0].parsed.discriminators(),
        vec![3, 4]
    );
    assert_eq!(limit_of(&env, &sigs[1]), 2 * limit_of(&env, &sigs[0]));
    assert!(result.claimed, "{result:?}");
}

// ------------------------------------------------------------------------- Compute limit

#[test]
fn every_transaction_sets_its_compute_limit_and_price() {
    let env = Env::reveal_phase();
    let client = env.client();
    env.ok(env.reveal(&client));
    for tx in env.world.sent() {
        let limit = tx.parsed.limit.expect("a compute limit instruction");
        assert!(limit > 0 && limit <= 200_000, "limit {limit}");
        assert!(tx.parsed.price >= 1_000, "price {}", tx.parsed.price);
    }
}

#[test]
fn the_limit_grows_with_the_board() {
    let small = Env::reveal_phase();
    let client = small.client();
    small.ok(small.reveal(&client));
    let small_limit = small.world.sent()[0].parsed.limit.unwrap_or(0);

    let big = Env::with(Opts {
        commit_in: -100,
        box_side: 3,
        cells: vec![0; 81],
        submission: Some((0, false)),
        ..Opts::default()
    });
    let client = big.client();
    big.ok(big.reveal(&client));
    let big_limit = big.world.sent()[0].parsed.limit.unwrap_or(0);
    assert!(
        big_limit > small_limit,
        "a 9x9 reveal has limit {big_limit}, a 4x4 one {small_limit}"
    );
}

#[test]
fn the_limit_is_that_of_a_full_winners_list_whatever_the_list_holds_now() {
    let mut limits = Vec::new();
    for winners in [vec![0u32], vec![0, 1]] {
        let env = Env::with(Opts {
            commit_in: -4_000,
            winners,
            submission: Some((0, true)),
            stored: false,
            ..Opts::default()
        });
        let client = env.client();
        env.ok(env.claim(&client));
        limits.push(env.world.sent()[0].parsed.limit.unwrap_or(0));
    }
    assert_eq!(limits[0], limits[1], "limits {limits:?}");
}

#[test]
fn a_third_signature_that_lands_out_of_compute_ends_with_that_failure_not_with_expiry() {
    let run = Limited::Claim.setup();
    let env = &run.env;
    env.world.policy(Box::new(|tx, _| {
        if tx.signing_index < 2 {
            Fate::Drop
        } else {
            Fate::Land(Land::default().err(out_of_compute(claim_position(tx))))
        }
    }));
    let error = env.err(run.go(ActionOptions::default()));
    let failed = transaction_failed(env, error);
    assert_eq!(failed.stage, FailureStage::Execution, "{failed:?}");
    let failure = failed.failure.clone().expect("the error of the failure");
    assert_eq!(
        failure,
        out_of_compute(usize::from(failure.instruction.unwrap_or(0))),
        "{failed:?}"
    );
    assert!(failed.slot.is_some(), "{failed:?}");
    assert_eq!(env.world.signatures().len(), 3, "{}", env.world.log_text());
}

#[test]
fn close_bounty_reports_what_an_answer_at_or_after_the_landing_shows() {
    let env = Env::close_phase();
    let bounty = env.bounty;
    // At inclusion the Bounty is closed; for a few seconds the node answers from blocks before.
    env.world.policy(Box::new(move |_, _| {
        Fate::Land(Land::default().hook(move |w, _| {
            w.write_account_now(bounty, None);
            w.knobs(|k| k.account_lag_blocks = 6);
            w.after_ms(8_000, |w| w.knobs(|k| k.account_lag_blocks = 0));
        }))
    }));
    let client = env.creator_client();
    let result = env.ok(env.close(&client));
    assert!(
        result.closed,
        "the result comes from an answer before the landing: {result:?}\n{}",
        env.world.log_text()
    );
}

// ------------------------------------------- the boundary of expiry (7.2 "Resending")

/// The last valid block height of the first signature, as the world's blockhash gives it.
fn last_valid_of_first_signature(env: &Env) -> u64 {
    env.world.sends_of(&env.world.signatures()[0])[0].last_valid
}

#[test]
fn a_finalized_height_equal_to_the_last_valid_height_does_not_expire_a_transaction() {
    let env = Env::commit_phase();
    // The transaction is signed with the first blockhash; it lands 30 s later, in a block that is
    // still valid, while the finalized height stands exactly at its last valid height.
    let last_valid = env.world.height(Commitment::Processed) + 149;
    env.world
        .knobs(|k| k.finalized_pinned_height = Some(last_valid));
    env.world
        .policy(Box::new(|_, _| Fate::Land(Land::default().after(30_000))));
    let client = env.client();
    env.ok(env.commit(&client, &crate::chain::SOLUTION_A));
    assert_eq!(
        last_valid_of_first_signature(&env),
        last_valid,
        "the test's premise"
    );
    assert_eq!(
        env.world.signatures().len(),
        1,
        "a second version was signed at the last valid height\n{}",
        env.world.log_text()
    );
}

#[test]
fn a_finalized_height_that_stays_at_the_last_valid_height_signs_nothing_again() {
    let run = Limited::Claim.setup();
    let env = &run.env;
    let last_valid = env.world.height(Commitment::Processed) + 149;
    env.world
        .knobs(|k| k.finalized_pinned_height = Some(last_valid));
    env.world.drop_everything();
    // Well past the time at which an answer at the last valid height could be taken for proof,
    // and before the chain's own finalized height passes it.
    let abort = AbortSignal::new();
    let trigger = abort.clone();
    env.world.after_ms(70_000, move |_| trigger.abort());
    let unknown = outcome_unknown(
        env,
        env.err(run.go(ActionOptions {
            abort,
            ..ActionOptions::default()
        })),
    );
    assert!(
        matches!(unknown.cause, Error::Aborted),
        "{:?}",
        unknown.cause
    );
    assert_eq!(unknown.attempts.len(), 1, "{}", env.world.log_text());
    assert_eq!(env.world.signatures().len(), 1, "{}", env.world.log_text());
}

#[test]
fn a_finalized_height_one_past_the_last_valid_height_with_nothing_found_expires_it() {
    let env = Env::commit_phase();
    let last_valid = env.world.height(Commitment::Processed) + 149;
    // The node's finalized block stands at the last valid height, and moves one block on at 75 s,
    // when the chain's own finalized height is past it too.
    env.world
        .knobs(|k| k.finalized_pinned_height = Some(last_valid));
    env.world.after_ms(75_000, move |w| {
        w.knobs(|k| k.finalized_pinned_height = Some(last_valid + 1))
    });
    env.world.policy(by_signing(vec![Fate::Drop], Fate::land()));
    let client = env.client();
    env.ok(env.commit(&client, &crate::chain::SOLUTION_A));
    let signatures = env.world.signatures();
    assert_eq!(
        last_valid_of_first_signature(&env),
        last_valid,
        "the test's premise"
    );
    assert_eq!(
        signatures.len(),
        2,
        "no new version after the proof of expiry\n{}",
        env.world.log_text()
    );
    let second = env.world.sends_of(&signatures[1])[0].at_ms;
    assert!(
        second >= 75_000,
        "the second version was signed at {second} ms, before the finalized height passed the \
         last valid one\n{}",
        env.world.log_text()
    );
}

// ------------------------------- an abort while the first send has no answer (7.2 "How a call ends")

/// The node takes the transaction at once and lands it, and answers the send a minute late. The
/// call is aborted two seconds in, within the five it waits for the first send.
fn hanging_first_send(world: &World) -> AbortSignal {
    world.policy(Box::new(|_, _| {
        Fate::Land(Land::default().answer_after(60_000))
    }));
    let abort = AbortSignal::new();
    let trigger = abort.clone();
    world.after_ms(2_000, move |_| trigger.abort());
    abort
}

#[test]
fn an_abort_within_the_first_send_of_a_commit_is_an_unknown_outcome_with_the_signature() {
    let env = Env::commit_phase();
    let abort = hanging_first_send(&env.world);
    let recorder = Recorder::new();
    let client = env.client();
    let start = env.world.now_ms();
    let unknown = outcome_unknown(
        &env,
        env.err(env.commit_with(
            &client,
            &crate::chain::SOLUTION_A,
            Replace::No,
            ActionOptions {
                on_progress: Some(recorder.callback()),
                abort,
                ..ActionOptions::default()
            },
        )),
    );
    assert!(
        matches!(unknown.cause, Error::Aborted),
        "{:?}",
        unknown.cause
    );
    assert_eq!(unknown.attempts.len(), 1, "{unknown:?}");
    let signatures = env.world.signatures();
    assert_eq!(signatures.len(), 1);
    assert_eq!(unknown.attempts[0].signature, signatures[0]);
    assert!(
        env.world.now_ms() - start < 5_000,
        "the call ended after {} ms, not at once\n{}",
        env.world.now_ms() - start,
        env.world.log_text()
    );

    // The solution and its pending record stay.
    let entry = env
        .entry(&crate::chain::SOLUTION_A)
        .expect("the stored solution");
    assert_eq!(entry.pending.len(), 1, "{entry:?}");
    assert_eq!(entry.pending[0].signature, signatures[0]);

    // Ended says the outcome is unknown, and names the signature.
    let ended: Vec<_> = recorder
        .all()
        .into_iter()
        .filter_map(|p| match p {
            Progress::Ended {
                outcome,
                signatures,
                ..
            } => Some((outcome, signatures)),
            _ => None,
        })
        .collect();
    assert_eq!(
        ended,
        vec![(Outcome::Unknown, vec![signatures[0]])],
        "{}",
        recorder.text()
    );

    // The commit did land. A second commit of the same solution settles it and sends nothing.
    let sends = env.world.sent().len();
    let again = env.client();
    let result = env.ok(env.commit(&again, &crate::chain::SOLUTION_A));
    assert!(result.transaction.is_none(), "{result:?}");
    assert_eq!(env.world.sent().len(), sends, "{}", env.world.log_text());
    assert_eq!(env.world.signatures().len(), 1);
    let entry = env
        .entry(&crate::chain::SOLUTION_A)
        .expect("the stored solution");
    assert!(entry.pending.is_empty(), "{entry:?}");
}

#[test]
fn an_abort_within_the_first_send_of_a_create_is_an_unknown_outcome_with_its_address_and_id() {
    let run = Limited::Create.setup();
    let env = &run.env;
    let abort = hanging_first_send(&env.world);
    let recorder = Recorder::new();
    let start = env.world.now_ms();
    let unknown = outcome_unknown(
        env,
        env.err(run.go(ActionOptions {
            on_progress: Some(recorder.callback()),
            abort,
            ..ActionOptions::default()
        })),
    );
    assert!(
        matches!(unknown.cause, Error::Aborted),
        "{:?}",
        unknown.cause
    );
    assert_eq!(unknown.attempts.len(), 1, "{unknown:?}");
    assert!(
        env.world.now_ms() - start < 5_000,
        "the call ended after {} ms\n{}",
        env.world.now_ms() - start,
        env.world.log_text()
    );
    let signatures = env.world.signatures();
    assert_eq!(unknown.attempts[0].signature, signatures[0]);
    let (address, id) = unknown.created.expect("the address and the id");
    let sent = env.world.sends_of(&signatures[0])[0].clone();
    let args = sent
        .parsed
        .program_ixs()
        .first()
        .and_then(|i| decode_create(&i.data))
        .expect("a create");
    assert_eq!(args.id, id);
    assert!(
        sent.parsed.program_ixs()[0].accounts.contains(&address),
        "the address is not one of the create's accounts"
    );
    let outcomes: Vec<Outcome> = recorder
        .all()
        .into_iter()
        .filter_map(|p| match p {
            Progress::Ended { outcome, .. } => Some(outcome),
            _ => None,
        })
        .collect();
    assert_eq!(outcomes, vec![Outcome::Unknown], "{}", recorder.text());
}
