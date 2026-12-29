//! `Schedule::resolve`, the duration helpers and the constants of spec 5.2.

use std::time::Duration;

use sudoku_bounty_sdk::*;

const NOW: i64 = 1_700_000_000;
const YEAR: i64 = 365 * 86_400;

fn relative(commit_for: u64, reveal_for: u64) -> Schedule {
    Schedule::Relative {
        commit_for: Duration::from_secs(commit_for),
        reveal_for: Duration::from_secs(reveal_for),
    }
}

fn absolute(commit_deadline: i64, reveal_deadline: i64) -> Schedule {
    Schedule::Absolute {
        commit_deadline,
        reveal_deadline,
    }
}

#[track_caller]
fn refused(s: Schedule, now: i64) {
    match s.resolve(now) {
        Err(Error::InvalidSchedule(_)) => {}
        other => panic!("{s:?} at {now}: expected InvalidSchedule, got {other:?}"),
    }
}

#[test]
fn the_helpers_and_constants() {
    assert_eq!(minutes(3), Duration::from_secs(180));
    assert_eq!(hours(2), Duration::from_secs(7_200));
    assert_eq!(days(1), Duration::from_secs(86_400));
    assert_eq!(minutes(0), Duration::ZERO);
    assert_eq!(REVEAL_GAP, 60);
    assert_eq!(
        PROGRAM_ID.to_string(),
        "Eby5azNebEU1Cpx5vuDmHf54T81soAH5yQL3MMRod18a"
    );
}

#[test]
fn a_relative_schedule_counts_from_the_clock_of_the_signature() {
    let d = relative(1_000, 7_200).resolve(NOW).unwrap();
    assert_eq!(
        d,
        Deadlines {
            commit_deadline: NOW + 1_000,
            reveal_opens: NOW + 1_060,
            reveal_deadline: NOW + 1_000 + 60 + 7_200,
        }
    );
    let later = relative(1_000, 7_200).resolve(NOW + 500).unwrap();
    assert_eq!(later.commit_deadline, NOW + 1_500);
    let d = Schedule::Relative {
        commit_for: hours(1),
        reveal_for: hours(2),
    }
    .resolve(0)
    .unwrap();
    assert_eq!(
        (d.commit_deadline, d.reveal_opens, d.reveal_deadline),
        (3_600, 3_660, 3_660 + 7_200)
    );
}

#[test]
fn relative_limits_at_the_edge() {
    refused(relative(89, 3_600), NOW);
    refused(relative(90, 3_599), NOW);
    refused(relative(0, 3_600), NOW);
    refused(relative(90, 0), NOW);
    let d = relative(90, 3_600).resolve(NOW).unwrap();
    assert_eq!(d.commit_deadline, NOW + 90);
    assert_eq!(d.reveal_deadline, NOW + 90 + 60 + 3_600);
    // The reveal deadline is at most a year from now.
    let reveal_for = (YEAR - 150) as u64;
    assert_eq!(
        relative(90, reveal_for)
            .resolve(NOW)
            .unwrap()
            .reveal_deadline,
        NOW + YEAR
    );
    refused(relative(90, reveal_for + 1), NOW);
}

#[test]
fn a_relative_schedule_is_whole_seconds() {
    refused(
        Schedule::Relative {
            commit_for: Duration::from_millis(90_500),
            reveal_for: hours(1),
        },
        NOW,
    );
    refused(
        Schedule::Relative {
            commit_for: Duration::from_secs(90),
            reveal_for: Duration::from_millis(3_600_001),
        },
        NOW,
    );
}

#[test]
fn absolute_limits_at_the_edge() {
    let cd = NOW + 1_000;
    let min_reveal = cd + 60 + 3_600;
    // The commit deadline is at least 60 seconds from now.
    refused(absolute(NOW + 59, NOW + 59 + 60 + 3_600), NOW);
    refused(absolute(NOW, NOW + 60 + 3_600), NOW);
    refused(absolute(NOW - 1, NOW + 100_000), NOW);
    let d = absolute(NOW + 60, NOW + 60 + 60 + 3_600)
        .resolve(NOW)
        .unwrap();
    assert_eq!(d.commit_deadline, NOW + 60);
    // The reveal window is at least an hour after the gap.
    refused(absolute(cd, min_reveal - 1), NOW);
    refused(absolute(cd, cd), NOW);
    refused(absolute(cd, cd - 1), NOW);
    assert_eq!(
        absolute(cd, min_reveal)
            .resolve(NOW)
            .unwrap()
            .reveal_deadline,
        min_reveal
    );
    // At most a year from now.
    refused(absolute(cd, NOW + YEAR + 1), NOW);
    assert_eq!(
        absolute(cd, NOW + YEAR)
            .resolve(NOW)
            .unwrap()
            .reveal_deadline,
        NOW + YEAR
    );
    // Reveals open a minute after commits close.
    assert_eq!(
        absolute(cd, min_reveal).resolve(NOW).unwrap().reveal_opens,
        cd + 60
    );
}

#[test]
fn absurd_values_are_refused_and_do_not_overflow() {
    refused(absolute(i64::MAX, i64::MAX), NOW);
    refused(absolute(i64::MAX - 10, i64::MAX), NOW);
    refused(absolute(i64::MIN, i64::MAX), NOW);
    refused(absolute(NOW + 100, i64::MAX), NOW);
    refused(
        Schedule::Relative {
            commit_for: Duration::MAX,
            reveal_for: hours(1),
        },
        NOW,
    );
    refused(
        Schedule::Relative {
            commit_for: Duration::from_secs(90),
            reveal_for: Duration::MAX,
        },
        NOW,
    );
    refused(
        Schedule::Relative {
            commit_for: Duration::from_secs(u64::MAX),
            reveal_for: Duration::from_secs(u64::MAX),
        },
        NOW,
    );
}

/// A clock reading so late that the deadlines cannot be told apart is not a schedule: the
/// commit window is at least 60 seconds and the reveal window at least an hour (spec 5.2).
#[test]
fn a_clock_near_the_largest_value_gives_no_schedule_with_equal_deadlines() {
    refused(relative(90, 3_600), i64::MAX - 10);
}

#[test]
fn an_absolute_schedule_at_the_largest_clock_is_refused() {
    refused(absolute(NOW + 1_000, NOW + 100_000), i64::MAX);
}

#[test]
fn the_duration_helpers_do_not_panic_on_the_largest_numbers() {
    for n in [
        u64::MAX,
        u64::MAX / 60 + 1,
        u64::MAX / 3_600 + 1,
        u64::MAX / 86_400 + 1,
    ] {
        let (m, h, d) = (minutes(n), hours(n), days(n));
        // Too long to be a schedule, and refused as one without a panic.
        for long in [m, h, d] {
            refused(
                Schedule::Relative {
                    commit_for: long,
                    reveal_for: hours(1),
                },
                NOW,
            );
            refused(
                Schedule::Relative {
                    commit_for: Duration::from_secs(90),
                    reveal_for: long,
                },
                NOW,
            );
        }
    }
    // Exact where the number fits.
    assert_eq!(minutes(2), Duration::from_secs(120));
    assert_eq!(hours(2), Duration::from_secs(7_200));
    assert_eq!(days(2), Duration::from_secs(172_800));
}
