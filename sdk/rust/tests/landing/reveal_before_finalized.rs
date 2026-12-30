//! Spec 7.2 "Chain time, not local time": a Bounty that exists at confirmed commitment and not yet
//! at finalized was created moments ago, so reveals cannot be open. A reveal that waits goes on
//! until the Bounty is finalized, for as long as failed reads are repeated, and one that does not
//! wait fails with `RevealNotOpen`, not as if the Bounty did not exist.

use sudoku_bounty_sdk::*;

use crate::chain::*;
use crate::env::*;
use crate::world::*;

/// Reveals are open by the clocks, and the Bounty is visible at confirmed commitment only.
fn young() -> Env {
    let env = Env::with(Opts {
        commit_in: -100,
        reveal_window: 3_600,
        submission: Some((0, false)),
        ..Opts::default()
    });
    env.world.remove_account(env.bounty);
    env.world.write_account_for(
        env.bounty,
        Some(AccountSnapshot {
            address: env.bounty,
            owner: PROGRAM,
            lamports: env.spec.lamports,
            data: env.spec.bytes(),
        }),
        &[Commitment::Confirmed],
    );
    env
}

fn asked(env: &Env) -> usize {
    env.world
        .log()
        .iter()
        .filter(|l| l.contains("solver signs") || l.contains("solver refuses"))
        .count()
}

fn carries_solution(env: &Env) -> bool {
    env.world.sent().iter().any(|tx| {
        tx.parsed
            .ixs
            .iter()
            .any(|ix| ix.data.windows(16).any(|w| w == SOLUTION_A))
    })
}

fn not_open(env: &Env, error: Error) {
    match error {
        Error::WrongPhase(w) => {
            assert_eq!(w.program_error, ProgramError::RevealNotOpen);
            assert_eq!(w.opens_at, Some(env.opens_at));
        }
        other => env.fail(format!("expected WrongPhase(RevealNotOpen), got {other:?}")),
    }
}

#[test]
fn a_waiting_reveal_goes_on_once_the_bounty_is_finalized_and_reveals_after_the_clock_opens() {
    let env = young();
    let opens = env.opens_at;
    // The finalized clock stands one second short for a minute.
    env.world.pin_clock(Commitment::Finalized, Some(opens - 1));
    env.world.after_ms(60_000, move |w| {
        w.pin_clock(Commitment::Finalized, Some(opens))
    });
    let client = env.client();
    let result = env.ok(env.reveal(&client));
    assert_eq!(result.outcome, RevealOutcome::Revealed);
    let sends: Vec<SentTx> = env
        .world
        .sent()
        .into_iter()
        .filter(|s| s.parsed.has(3))
        .collect();
    assert!(!sends.is_empty(), "{}", env.world.log_text());
    assert!(
        sends[0].at_ms >= 60_000,
        "sent at {} ms, before the finalized clock opened",
        sends[0].at_ms
    );
    for tx in env.world.sent() {
        assert!(
            tx.clock[2] >= opens,
            "sent with the finalized clock at {}",
            tx.clock[2]
        );
    }
    assert!(carries_solution(&env));
}

#[test]
fn nothing_with_the_solution_is_signed_or_sent_while_the_bounty_is_not_finalized() {
    let env = young();
    let opens = env.opens_at;
    env.world.pin_clock(Commitment::Finalized, Some(opens));
    // At the moment it would be finalized the test looks at what the call has done.
    let seen = std::sync::Arc::new(std::sync::Mutex::new(None));
    let log = seen.clone();
    env.world.after_ms(5_000, move |w| {
        *log.lock().unwrap() = Some((w.sent().len(), w.log().join("\n")));
    });
    let client = env.client();
    env.ok(env.reveal(&client));
    let (sent, log) = seen.lock().unwrap().clone().expect("the event ran");
    assert_eq!(sent, 0, "{log}");
    assert!(!log.contains("solver signs"), "{log}");
}

#[test]
fn one_that_does_not_wait_fails_with_reveal_not_open_and_signs_and_sends_nothing() {
    let env = young();
    let client = env.client();
    let bounty = env.bounty;
    let error = env.err(env.run(&client, move |c| {
        c.reveal_with(
            Reveal {
                wait_for_opening: false,
                ..Reveal::new(bounty)
            },
            &ActionOptions::default(),
        )
    }));
    not_open(&env, error);
    assert!(env.world.sent().is_empty());
    assert_eq!(asked(&env), 0);
}

#[test]
fn the_instruction_level_reveal_fails_the_same_way() {
    let env = young();
    let client = env.client();
    let bounty = env.bounty;
    let error = env.err(env.run(&client, move |c| {
        let solution = SOLUTION_A;
        c.instructions().reveal(&Reveal {
            solution: Some(&solution),
            ..Reveal::new(bounty)
        })
    }));
    not_open(&env, error);
    assert!(env.world.sent().is_empty());
}

#[test]
fn a_bounty_absent_at_both_commitments_keeps_its_error() {
    let env = young();
    env.world.remove_account(env.bounty);
    let client = env.client();
    let bounty = env.bounty;
    for wait in [false, true] {
        let error = env.err(env.run(&client, move |c| {
            c.reveal_with(
                Reveal {
                    wait_for_opening: wait,
                    ..Reveal::new(bounty)
                },
                &ActionOptions::default(),
            )
        }));
        match error {
            Error::InvalidAccount(e) => assert_eq!(e.reason, AccountReason::NotFound),
            other => env.fail(format!("expected InvalidAccount(NotFound), got {other:?}")),
        }
    }
    assert!(env.world.sent().is_empty());
    assert_eq!(asked(&env), 0);
}

#[test]
fn an_abort_during_the_wait_ends_the_call() {
    let env = young();
    // Finalized after about twelve seconds: the abort comes first.
    let abort = AbortSignal::new();
    let trigger = abort.clone();
    env.world.after_ms(3_000, move |_| trigger.abort());
    let client = env.client();
    let error = env.err(env.reveal_with(
        &client,
        ActionOptions {
            abort,
            ..ActionOptions::default()
        },
    ));
    assert!(matches!(error, Error::Aborted), "{error:?}");
    assert!(env.world.now_ms() < 12_000);
    assert!(env.world.sent().is_empty());
    assert_eq!(asked(&env), 0);
}

#[test]
fn a_bounty_that_never_becomes_finalized_ends_the_call_after_the_time_for_failed_reads() {
    let env = young();
    env.world.knobs(|k| k.finalized_lag = 1_000_000_000);
    env.world
        .pin_clock(Commitment::Finalized, Some(env.opens_at));
    let client = env.client();
    let error = env.err(env.reveal(&client));
    not_open(&env, error);
    let seconds = env.world.now_ms() / 1_000;
    assert!(
        (100..=200).contains(&seconds),
        "it ended after {seconds} s of simulated time"
    );
    assert!(env.world.sent().is_empty());
    assert_eq!(asked(&env), 0);
}
