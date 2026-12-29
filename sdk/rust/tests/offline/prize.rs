//! `split_prize`.

use sudoku_bounty_sdk::*;

fn split(total: u64, winners: u8) -> PrizeSplit {
    split_prize(total, winners).unwrap_or_else(|e| panic!("({total}, {winners}): {e:?}"))
}

#[test]
fn an_even_total_splits_exactly() {
    assert_eq!(
        split(100_000_000, 5),
        PrizeSplit {
            per_winner: 20_000_000,
            deposited: 100_000_000,
            remainder: 0
        }
    );
    assert_eq!(
        split(32, 32),
        PrizeSplit {
            per_winner: 1,
            deposited: 32,
            remainder: 0
        }
    );
    assert_eq!(
        split(7, 1),
        PrizeSplit {
            per_winner: 7,
            deposited: 7,
            remainder: 0
        }
    );
}

#[test]
fn an_uneven_total_rounds_down_and_the_rest_stays_with_the_creator() {
    assert_eq!(
        split(10, 3),
        PrizeSplit {
            per_winner: 3,
            deposited: 9,
            remainder: 1
        }
    );
    assert_eq!(
        split(63, 32),
        PrizeSplit {
            per_winner: 1,
            deposited: 32,
            remainder: 31
        }
    );
    assert_eq!(
        split(u64::MAX, 2),
        PrizeSplit {
            per_winner: u64::MAX / 2,
            deposited: u64::MAX - 1,
            remainder: 1
        }
    );
    assert_eq!(
        split(u64::MAX, 32),
        PrizeSplit {
            per_winner: u64::MAX / 32,
            deposited: (u64::MAX / 32) * 32,
            remainder: u64::MAX % 32
        }
    );
}

#[test]
fn the_parts_always_add_up_to_the_total() {
    for winners in 1..=32u8 {
        for total in [
            u64::from(winners),
            100,
            999,
            1_000_003,
            u64::MAX / 3,
            u64::MAX,
        ] {
            if total < u64::from(winners) {
                continue;
            }
            let s = split(total, winners);
            assert_eq!(s.per_winner * u64::from(winners), s.deposited);
            assert_eq!(s.deposited + s.remainder, total, "({total}, {winners})");
            assert!(
                s.remainder < u64::from(winners),
                "({total}, {winners}): rounded down"
            );
            assert!(s.per_winner >= 1);
        }
    }
}

#[test]
fn a_split_that_gives_nobody_anything_is_refused() {
    for (total, winners) in [(0u64, 1u8), (1, 2), (31, 32), (0, 32)] {
        match split_prize(total, winners) {
            Err(Error::InvalidInput { .. }) => {}
            other => panic!("({total}, {winners}): expected InvalidInput, got {other:?}"),
        }
    }
}

#[test]
fn the_number_of_winners_is_one_to_thirty_two() {
    for winners in [0u8, 33, 64, 255] {
        match split_prize(1_000_000, winners) {
            Err(Error::InvalidInput { .. }) => {}
            other => panic!("{winners} winners: expected InvalidInput, got {other:?}"),
        }
    }
    assert!(split_prize(1_000_000, 1).is_ok());
    assert!(split_prize(1_000_000, 32).is_ok());
}
