//! Values a node can send that a program never writes: clocks and deadlines at the ends of `i64`.
//! The calls end with a typed error or a sensible answer; none may panic or hang.

use sudoku_bounty_sdk::*;

use crate::env::*;

const EXTREMES: [i64; 2] = [i64::MIN, i64::MAX];

fn pin_all_clocks(env: &Env, seconds: i64) {
    for c in [
        Commitment::Processed,
        Commitment::Confirmed,
        Commitment::Finalized,
    ] {
        env.world.pin_clock(c, Some(seconds));
    }
}

fn calls(env: &Env, what: &str) {
    let client = env.client();
    let bounty = env.bounty;
    // Only that each call ends, and does not panic: `run` fails the test on a panic or a hang.
    let _ = env.run(&client, move |c| c.status(&bounty).map(|_| ()));
    let _ = env.commit(&client, &crate::chain::SOLUTION_A);
    // Not waiting for the opening: a bounty that opens in the far future is waited for, abortably.
    let _ = env.run(&client, move |c| {
        c.reveal_with(
            Reveal {
                wait_for_opening: false,
                ..Reveal::new(bounty)
            },
            &ActionOptions::default(),
        )
        .map(|_| ())
    });
    let _ = what;
}

#[test]
fn a_clock_at_the_end_of_i64_ends_status_commit_and_reveal_without_a_panic() {
    for value in EXTREMES {
        let env = Env::reveal_phase();
        pin_all_clocks(&env, value);
        calls(&env, "clock");
    }
}

#[test]
fn a_clock_at_the_end_of_i64_in_the_commit_phase_ends_without_a_panic() {
    for value in EXTREMES {
        let env = Env::commit_phase();
        pin_all_clocks(&env, value);
        calls(&env, "clock");
    }
}

#[test]
fn deadlines_at_the_end_of_i64_end_status_commit_and_reveal_without_a_panic() {
    for (commit, reveal) in [
        (i64::MIN, i64::MIN),
        (i64::MAX, i64::MAX),
        (i64::MIN, i64::MAX),
        (i64::MAX, i64::MIN),
    ] {
        for env in [Env::commit_phase(), Env::reveal_phase()] {
            let mut spec = env.spec.clone();
            spec.commit_deadline = commit;
            spec.reveal_deadline = reveal;
            env.world.put_bounty(&spec);
            calls(&env, "deadlines");
        }
    }
}
