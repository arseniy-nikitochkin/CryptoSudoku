//! Spec 7.2 "Schedule".

use std::time::Duration;

use sudoku_bounty_sdk::*;

use crate::chain::*;
use crate::env::*;
use crate::world::*;

fn create_args(env: &Env, signature: &solana_signature::Signature) -> CreateArgs {
    let tx = env.world.sends_of(signature)[0].clone();
    tx.parsed
        .program_ixs()
        .first()
        .and_then(|i| decode_create(&i.data))
        .unwrap_or_else(|| env.fail("a transaction that is not a create"))
}

fn input(schedule: Schedule, id: Option<u64>) -> CreateBounty {
    CreateBounty {
        schedule,
        ..create_input(id)
    }
}

fn create(run: &LimitedRun, input: CreateBounty) -> Result<CreatedBounty> {
    let client = run.client.clone();
    run.env.run_fn(move || client.create_bounty(input))
}

fn relative(commit_for: Duration, reveal_for: Duration) -> Schedule {
    Schedule::Relative {
        commit_for,
        reveal_for,
    }
}

#[test]
fn a_relative_schedule_is_computed_from_the_chains_confirmed_clock() {
    let run = Limited::Create.setup();
    let env = &run.env;
    // The processed clock is far ahead, the finalized one far behind: only confirmed counts.
    env.world.lag_clock(Commitment::Finalized, 500);
    env.world.set_unix(env.world.now_unix() + 40);
    let confirmed = env.world.unix(Commitment::Confirmed);
    env.ok(create(&run, input(relative(hours(1), hours(2)), Some(5))));
    let args = create_args(env, &env.world.signatures()[0]);
    assert_eq!(args.commit_deadline, confirmed + 3_600);
    assert_eq!(args.reveal_deadline, confirmed + 3_600 + 60 + 7_200);
    assert!(env
        .world
        .reads()
        .iter()
        .any(|r| r.commitment == Commitment::Confirmed && r.addresses.contains(&SYSVAR_CLOCK)));
}

#[test]
fn the_shortest_relative_windows_are_90_seconds_and_an_hour() {
    for (commit_for, reveal_for, accepted) in [
        (89, 3_600, false),
        (90, 3_600, true),
        (90, 3_599, false),
        (3_600, 3_600, true),
    ] {
        let run = Limited::Create.setup();
        let schedule = relative(
            Duration::from_secs(commit_for),
            Duration::from_secs(reveal_for),
        );
        let result = create(&run, input(schedule, Some(5)));
        let env = &run.env;
        if accepted {
            env.ok(result);
        } else {
            let error = env.err(result);
            assert!(
                matches!(error, Error::InvalidSchedule(_)),
                "{commit_for}/{reveal_for}: {error:?}"
            );
            assert!(env.world.sent().is_empty());
            assert!(env.world.signatures().is_empty());
        }
    }
}

#[test]
fn a_schedule_beyond_a_year_is_refused_before_anything_is_sent() {
    let run = Limited::Create.setup();
    // 364 days, a minute and 25 hours reach past 365 days.
    let result = create(&run, input(relative(days(364), hours(25)), Some(5)));
    let error = run.env.err(result);
    assert!(matches!(error, Error::InvalidSchedule(_)), "{error:?}");
    assert!(run.env.world.sent().is_empty());
    let run = Limited::Create.setup();
    let ok = create(&run, input(relative(days(364), hours(23)), Some(5)));
    run.env.ok(ok);
}

#[test]
fn an_absolute_schedule_is_checked_against_the_chains_clock_before_anything_is_sent() {
    let now = Env::commit_phase().world.now_unix();
    for (commit, reveal) in [
        (now + 10, now + 10 + 60 + 3_600),
        (now - 100, now + 10_000),
        (now + 1_000, now + 1_000 + 60 + 3_599),
        (now + 1_000, now + 366 * 86_400),
    ] {
        let run = Limited::Create.setup();
        let schedule = Schedule::Absolute {
            commit_deadline: commit,
            reveal_deadline: reveal,
        };
        let error = run.env.err(create(&run, input(schedule, Some(5))));
        assert!(
            matches!(error, Error::InvalidSchedule(_)),
            "{commit}/{reveal}: {error:?}"
        );
        assert!(run.env.world.sent().is_empty());
    }
}

#[test]
fn resolve_gives_the_deadlines_of_spec_5_2() {
    let schedule = relative(Duration::from_secs(90), hours(1));
    let d = schedule.resolve(1_000).expect("a schedule at the limits");
    assert_eq!(d.commit_deadline, 1_090);
    assert_eq!(d.reveal_opens, 1_150);
    assert_eq!(d.reveal_deadline, 1_090 + 60 + 3_600);
    assert!(matches!(
        relative(Duration::from_secs(89), hours(1)).resolve(1_000),
        Err(Error::InvalidSchedule(_))
    ));
    assert!(matches!(
        relative(Duration::from_secs(90), Duration::from_secs(3_599)).resolve(1_000),
        Err(Error::InvalidSchedule(_))
    ));
}

#[test]
fn signing_again_recomputes_a_relative_schedule_and_keeps_the_id() {
    let run = Limited::Create.setup();
    let env = &run.env;
    env.world.policy(by_signing(vec![Fate::Drop], Fate::land()));
    env.ok(create(&run, input(relative(hours(1), hours(2)), Some(5))));
    let signatures = env.world.signatures();
    assert_eq!(signatures.len(), 2, "{}", env.world.log_text());
    let (a, b) = (
        create_args(env, &signatures[0]),
        create_args(env, &signatures[1]),
    );
    let second = env.world.sends_of(&signatures[1])[0].clone();
    assert_eq!(a.id, b.id);
    assert_eq!(
        b.commit_deadline,
        second.clock[1] + 3_600,
        "not from the clock at the second signing"
    );
    assert!(b.commit_deadline >= a.commit_deadline + 60);
    assert_eq!(b.reveal_deadline - b.commit_deadline, 60 + 7_200);
    // The clock was read at confirmed commitment between the two signings.
    let first = env.world.sends_of(&signatures[0])[0].clone();
    assert!(env.world.reads().iter().any(|r| r.seq > first.seq
        && r.seq < second.seq
        && r.commitment == Commitment::Confirmed
        && r.addresses.contains(&SYSVAR_CLOCK)));
}

#[test]
fn signing_again_keeps_an_absolute_schedule() {
    let run = Limited::Create.setup();
    let env = &run.env;
    let now = env.world.now_unix();
    let schedule = Schedule::Absolute {
        commit_deadline: now + 86_400,
        reveal_deadline: now + 86_400 + 60 + 7_200,
    };
    env.world.policy(by_signing(vec![Fate::Drop], Fate::land()));
    env.ok(create(&run, input(schedule, Some(5))));
    let signatures = env.world.signatures();
    assert_eq!(signatures.len(), 2);
    let (a, b) = (
        create_args(env, &signatures[0]),
        create_args(env, &signatures[1]),
    );
    assert_eq!(
        (a.commit_deadline, a.reveal_deadline),
        (now + 86_400, now + 86_400 + 60 + 7_200)
    );
    assert_eq!(
        (b.commit_deadline, b.reveal_deadline),
        (a.commit_deadline, a.reveal_deadline)
    );
}

#[test]
fn a_signed_create_is_not_resent_once_the_clock_is_less_than_60_seconds_before_its_deadline() {
    let run = Limited::Create.setup();
    let env = &run.env;
    env.world.policy(by_signing(vec![Fate::Drop], Fate::land()));
    env.ok(create(
        &run,
        input(relative(Duration::from_secs(90), hours(1)), Some(5)),
    ));
    let signatures = env.world.signatures();
    assert_eq!(signatures.len(), 2, "{}", env.world.log_text());
    let args = create_args(env, &signatures[0]);
    let sends = env.world.sends_of(&signatures[0]);
    assert!(sends.len() >= 2, "the first version was never resent");
    for send in &sends {
        // The SDK judges by the last clock it read plus the time since: allow it to be two
        // seconds behind the chain.
        assert!(
            args.commit_deadline - send.clock[1] >= 60 - 2,
            "send {} at {} ms was made {} seconds before the deadline",
            send.send_index,
            send.at_ms,
            args.commit_deadline - send.clock[1]
        );
    }
}
