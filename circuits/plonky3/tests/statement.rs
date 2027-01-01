//! Statement v1 for the 4x4 board (spec 15.3, 15.13 "Circuit", 15.17 "Constraints"):
//! honest solutions are accepted, a solution that breaks a rule or a given is refused by
//! `prove` before proving, and agrees with `sudoku-core`.

mod common;

use common::*;
use sudoku_circuit_plonky3::{plonky3_accepts, prove, prove_unchecked, ProveError};

#[test]
fn there_are_288_solved_boards_and_prove_accepts_several_of_them() {
    let all = all_solutions();
    assert_eq!(all.len(), 288);
    for (n, solution) in all.iter().step_by(97).enumerate() {
        let givens = givens_of(solution, [0b1001_0110_0110_1001, 0, 0xffff][n % 3]);
        let proof = prove(&wallet(n as u8), &givens, solution, [n as u8; 32]).unwrap();
        assert!(proof.len() >= 24_212);
    }
}

#[test]
fn every_single_cell_change_of_every_solution_is_refused() {
    let mut refused = 0;
    for solution in all_solutions() {
        for cell in 0..16 {
            for value in 0..=5u8 {
                if value == solution[cell] {
                    continue;
                }
                let mut wrong = solution;
                wrong[cell] = value;
                assert!(matches!(
                    prove(&wallet(1), &[0; 16], &wrong, [0; 32]),
                    Err(ProveError::InvalidSolution)
                ));
                refused += 1;
            }
        }
    }
    assert_eq!(refused, 288 * 16 * 5);
}

#[test]
fn a_pair_of_cells_that_share_a_group_and_are_equal_is_refused() {
    let mut pairs = 0;
    for group in groups() {
        for a in 0..4 {
            for b in a + 1..4 {
                let mut wrong = BASE;
                wrong[group[a]] = BASE[group[b]];
                assert_eq!(
                    prove(&wallet(2), &[0; 16], &wrong, [1; 32])
                        .err()
                        .map(|_| ()),
                    Some(())
                );
                assert!(sudoku_core::check_solution(2, &[0; 16], &wrong).is_err());
                pairs += 1;
            }
        }
    }
    assert_eq!(pairs, 72);
}

#[test]
fn a_value_out_of_range_and_a_given_that_the_solution_does_not_match_are_refused() {
    for cell in 0..16 {
        for value in [0u8, 5, 9, 255] {
            let mut wrong = BASE;
            wrong[cell] = value;
            assert!(matches!(
                prove(&wallet(3), &[0; 16], &wrong, [2; 32]),
                Err(ProveError::InvalidSolution)
            ));
        }
    }
    // A valid board that is not the one the givens describe: every given in turn.
    let other = all_solutions()
        .into_iter()
        .find(|s| s.iter().zip(BASE).all(|(a, b)| *a != b))
        .unwrap();
    for cell in 0..16 {
        let mut givens = [0u8; 16];
        givens[cell] = other[cell];
        assert!(matches!(
            prove(&wallet(3), &givens, &BASE, [2; 32]),
            Err(ProveError::InvalidSolution)
        ));
    }
    // And a given of a value that no cell holds.
    let mut givens = [0u8; 16];
    givens[4] = 7;
    assert!(matches!(
        prove(&wallet(3), &givens, &BASE, [2; 32]),
        Err(ProveError::InvalidSolution)
    ));
}

#[test]
fn prove_agrees_with_sudoku_core_on_a_spread_of_grids() {
    let mut state = 0x1234_5678_9abc_def0u64;
    let mut next = || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state
    };
    let (mut refused, mut accepted) = (0, 0);
    for round in 0..20_000 {
        let mut solution = BASE;
        // A few random cells changed, or the solution of another board.
        for _ in 0..next() % 4 {
            solution[(next() % 16) as usize] = (next() % 6) as u8;
        }
        let givens: [u8; 16] = std::array::from_fn(|i| {
            if next() % 4 == 0 {
                (next() % 5) as u8
            } else if next() % 3 == 0 {
                solution[i]
            } else {
                0
            }
        });
        let core = sudoku_core::check_solution(2, &givens, &solution);
        if core.is_err() {
            assert!(
                matches!(
                    prove(&wallet(4), &givens, &solution, [3; 32]),
                    Err(ProveError::InvalidSolution)
                ),
                "round {round}: {givens:?} {solution:?}"
            );
            refused += 1;
        } else if accepted < 3 {
            assert!(prove(&wallet(4), &givens, &solution, [3; 32]).is_ok());
            accepted += 1;
        }
    }
    assert!(refused > 10_000);
}

#[test]
fn an_unchecked_trace_that_breaks_a_rule_gives_a_proof_that_plonky3_refuses() {
    let w = wallet(5);
    let givens = givens_of(&BASE, 0b0000_1111_0000_0001);
    let honest = prove_unchecked(&w, &givens, &BASE, [9; 32]).unwrap();
    assert!(plonky3_accepts(&w, &givens, &honest));
    let mut cases: Vec<([u8; 16], [u8; 16])> = vec![];
    // Every cell changed to every other value.
    for cell in 0..16 {
        for value in [0u8, 1, 2, 3, 4, 5] {
            if value != BASE[cell] {
                let mut g = BASE;
                g[cell] = value;
                cases.push((givens, g));
            }
        }
    }
    // A given that differs from its cell, alone: the only broken constraint.
    for cell in 0..16 {
        let mut g = [0u8; 16];
        g[cell] = BASE[cell] % 4 + 1;
        cases.push((g, BASE));
    }
    let cases: Vec<_> = cases.into_iter().step_by(3).collect();
    std::thread::scope(|s| {
        for part in cases.chunks(cases.len() / 6 + 1) {
            s.spawn(move || {
                for (givens, grid) in part {
                    let proof = prove_unchecked(&w, givens, grid, [9; 32]).unwrap();
                    assert!(!plonky3_accepts(&w, givens, &proof), "{givens:?} {grid:?}");
                }
            });
        }
    });
}
