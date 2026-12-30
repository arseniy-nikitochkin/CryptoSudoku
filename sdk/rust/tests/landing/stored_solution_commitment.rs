//! Spec 7.2 "Solution storage": `reveal` uses the stored entry matching the Submission once the
//! solution in it is found to give its commitment; an entry where it does not is not used.
//! Nothing that holds the solution is sent or signed for it, and `status` does not say it is
//! stored.

use sudoku_bounty_sdk::*;

use crate::chain::*;
use crate::env::*;

/// A reveal phase with a Committed Submission holding the commitment of `SOLUTION_A` and, in the
/// store, an entry with that identity whose solution is `solution`.
fn with_entry(solution: &[u8]) -> Env {
    let env = Env::with(Opts {
        commit_in: -100,
        submission: Some((0, false)),
        stored: false,
        ..Opts::default()
    });
    let entry = StoredSolution {
        id: env.solution_id(&SOLUTION_A),
        solution: solution.to_vec(),
        pending: Vec::new(),
        landed_slot: None,
    };
    assert_eq!(env.store.inner.put(&entry), Ok(true));
    env
}

fn signatures_asked(env: &Env) -> usize {
    env.world
        .log()
        .iter()
        .filter(|line| line.contains("solver signs") || line.contains("solver refuses"))
        .count()
}

fn tampered() -> Vec<(&'static str, Vec<u8>)> {
    let mut changed = SOLUTION_A.to_vec();
    changed[15] = 2;
    let mut long = SOLUTION_A.to_vec();
    long.push(1);
    vec![
        // Another solution of the same board: it passes the board's checks and does not give the
        // commitment.
        ("another solution of the same board", SOLUTION_B.to_vec()),
        ("one cell changed", changed),
        ("one cell short", SOLUTION_A[..15].to_vec()),
        ("one cell too many", long),
        ("no cells", Vec::new()),
        ("the cells of a 9x9 board", vec![1; 81]),
    ]
}

#[test]
fn a_stored_solution_that_does_not_give_its_commitment_is_not_revealed() {
    for (label, solution) in tampered() {
        let env = with_entry(&solution);
        let client = env.client();
        match env.err(env.reveal(&client)) {
            Error::SolutionNotFound { commitment } => {
                assert_eq!(commitment, env.commitment, "{label}")
            }
            other => env.fail(format!("{label}: expected SolutionNotFound, got {other:?}")),
        }
        assert!(
            env.world.sent().is_empty(),
            "{label}: something was sent\n{}",
            env.world.log_text()
        );
        assert_eq!(signatures_asked(&env), 0, "{label}: the wallet was asked");
    }
}

#[test]
fn status_does_not_say_that_a_tampered_solution_is_stored() {
    for (label, solution) in tampered() {
        let env = with_entry(&solution);
        let client = env.client();
        let status = env.ok(client.status(&env.bounty));
        let solver = status.solver.expect("a solver's side");
        assert!(solver.submission.is_some(), "{label}");
        assert_eq!(solver.solution_stored, None, "{label}");
    }
}

#[test]
fn a_good_entry_still_works() {
    let env = with_entry(&SOLUTION_A);
    let client = env.client();
    let status = env.ok(client.status(&env.bounty));
    assert_eq!(
        status.solver.expect("a solver's side").solution_stored,
        Some(StoreKind::Memory)
    );
    let result = env.ok(env.reveal(&client));
    assert_eq!(result.outcome, RevealOutcome::Revealed);
    let sends = env.world.sent();
    assert!(!sends.is_empty());
    assert!(signatures_asked(&env) > 0, "{}", env.world.log_text());
}

#[test]
fn a_good_entry_in_the_second_store_is_used_when_the_first_holds_a_tampered_one() {
    let env = Env::with(Opts {
        commit_in: 120,
        stored: false,
        ..Opts::default()
    });
    let client = env.client();
    // The configured store refuses the write, so the commit keeps the solution in memory.
    env.store.faults.lock().expect("lock").put = true;
    let (bounty, solution) = (env.bounty, SOLUTION_A);
    let committed = env.ok(env.run(&client, move |c| {
        let mut input = Commit::new(bounty, &solution);
        input.allow_memory_only = true;
        c.commit_with(input, &ActionOptions::default())
    }));
    assert_eq!(committed.storage, StoreKind::Memory);
    env.store.faults.lock().expect("lock").put = false;
    // The configured store now holds a tampered entry with the same identity.
    let entry = StoredSolution {
        id: env.solution_id(&SOLUTION_A),
        solution: SOLUTION_B.to_vec(),
        pending: Vec::new(),
        landed_slot: None,
    };
    assert_eq!(env.store.inner.put(&entry), Ok(true));
    // Let the commit finalize and the chain pass the opening second at every commitment.
    env.world.advance_ms(60_000);
    env.world.set_unix(env.opens_at + 50);
    let status = env.ok(client.status(&env.bounty));
    assert_eq!(
        status.solver.expect("a solver's side").solution_stored,
        Some(StoreKind::Memory)
    );
    let before = env.world.sent().len();
    let outcome = env.ok(env.reveal(&client));
    assert_eq!(outcome.outcome, RevealOutcome::Revealed);
    let sent = env.world.sent();
    let reveals = &sent[before..];
    assert!(
        !reveals.is_empty(),
        "the reveal was sent\n{}",
        env.world.log_text()
    );
    let carries = |solution: &[u8]| {
        reveals.iter().any(|tx| {
            tx.parsed
                .ixs
                .iter()
                .any(|ix| ix.data.windows(solution.len()).any(|w| w == solution))
        })
    };
    assert!(carries(&SOLUTION_A));
    assert!(!carries(&SOLUTION_B));
}

/// A commit kept in memory because the configured store refused the write; then the reveal phase.
fn kept_in_memory() -> (Env, SudokuBountyClient) {
    let env = Env::with(Opts {
        commit_in: 120,
        stored: false,
        ..Opts::default()
    });
    let client = env.client();
    env.store.faults.lock().expect("lock").put = true;
    let (bounty, solution) = (env.bounty, SOLUTION_A);
    let committed = env.ok(env.run(&client, move |c| {
        let mut input = Commit::new(bounty, &solution);
        input.allow_memory_only = true;
        c.commit_with(input, &ActionOptions::default())
    }));
    assert_eq!(committed.storage, StoreKind::Memory);
    env.world.advance_ms(60_000);
    env.world.set_unix(env.opens_at + 50);
    (env, client)
}

#[test]
fn a_store_that_cannot_be_read_does_not_hide_a_solution_kept_in_memory() {
    let (env, client) = kept_in_memory();
    env.store.faults.lock().expect("lock").read = true;
    let status = env.ok(client.status(&env.bounty));
    assert_eq!(
        status.solver.expect("a solver's side").solution_stored,
        Some(StoreKind::Memory)
    );
    let before = env.world.sent().len();
    let outcome = env.ok(env.reveal(&client));
    assert_eq!(outcome.outcome, RevealOutcome::Revealed);
    let sent = env.world.sent();
    assert!(
        sent[before..].iter().any(|tx| tx
            .parsed
            .ixs
            .iter()
            .any(|ix| ix.data.windows(16).any(|w| w == SOLUTION_A))),
        "{}",
        env.world.log_text()
    );
}

#[test]
fn when_nothing_matches_anywhere_the_stores_own_error_comes_out() {
    let env = Env::with(Opts {
        commit_in: -100,
        submission: Some((0, false)),
        stored: false,
        ..Opts::default()
    });
    env.store.faults.lock().expect("lock").read = true;
    let client = env.client();
    match env.err(env.reveal(&client)) {
        Error::SolutionStore(e) => assert_eq!(e.operation, StoreOperation::Read),
        other => env.fail(format!("expected SolutionStore(Read), got {other:?}")),
    }
    assert!(env.world.sent().is_empty());
    assert_eq!(signatures_asked(&env), 0);
}
