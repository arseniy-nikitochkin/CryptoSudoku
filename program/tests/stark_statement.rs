//! The statement in the verifier (spec 15.13 "Circuit", 15.17 "Constraints"): an unchecked
//! trace that breaks a constraint gives a proof that Plonky3 refuses and the program refuses
//! with `InvalidProof`, for each of the 56 constraints, with the fewest other constraints
//! broken that a witness can have (a range cannot be broken alone: four numbers of 1 to 4
//! with sum 10 and product 24 are 1, 2, 3 and 4). A given broken alone is possible and is
//! tested alone.

mod stark_support;

use stark_support::forger::groups;
use stark_support::*;
use sudoku_circuit_plonky3::{plonky3_accepts, prove_unchecked};

/// The constraints of spec 15.17 a grid breaks, numbered in the spec's order.
fn broken(grid: &[u8; 16], givens: &[u8; 16]) -> Vec<usize> {
    let mut out = vec![];
    for i in 0..16 {
        let (g, c) = (i64::from(givens[i]), i64::from(grid[i]));
        if g * (c - g) != 0 {
            out.push(2 * i);
        }
        if (c - 1) * (c - 2) * (c - 3) * (c - 4) != 0 {
            out.push(2 * i + 1);
        }
    }
    for (k, group) in groups().iter().enumerate() {
        let cells = group.map(|i| i64::from(grid[i]));
        if cells.iter().sum::<i64>() != 10 {
            out.push(32 + 2 * k);
        }
        if cells.iter().product::<i64>() != 24 {
            out.push(33 + 2 * k);
        }
    }
    out
}

/// For each constraint, a witness that breaks it and the fewest others, among the valid
/// board with one or two cells changed.
fn witnesses() -> Vec<(usize, [u8; 16], Vec<usize>)> {
    let base = boards()[0].solution;
    let mut best: Vec<Option<([u8; 16], Vec<usize>)>> = vec![None; 56];
    let mut consider = |grid: [u8; 16]| {
        let set = broken(&grid, &[0; 16]);
        for k in &set {
            if best[*k].as_ref().is_none_or(|(_, s)| set.len() < s.len()) {
                best[*k] = Some((grid, set.clone()));
            }
        }
    };
    for a in 0..16 {
        for x in 0..=6u8 {
            let mut g = base;
            g[a] = x;
            consider(g);
            for b in a + 1..16 {
                for y in 0..=6u8 {
                    let mut h = g;
                    h[b] = y;
                    consider(h);
                }
            }
        }
    }
    best.into_iter()
        .enumerate()
        .filter_map(|(k, w)| w.map(|(g, s)| (k, g, s)))
        .filter(|(k, _, _)| k % 2 == 1 && *k < 32 || *k >= 32)
        .collect()
}

#[test]
fn every_group_and_range_constraint_has_a_witness_and_no_range_is_broken_alone() {
    let found = witnesses();
    // 16 ranges and 24 group constraints.
    assert_eq!(found.len(), 40);
    for (k, _, set) in &found {
        if *k < 32 {
            assert!(set.len() > 1, "a range alone: constraint {k}");
        }
    }
}

#[test]
fn a_trace_that_breaks_a_constraint_is_refused_by_plonky3_and_by_the_program() {
    let w = wallet(0);
    let mut jobs: Vec<([u8; 16], [u8; 16])> = witnesses()
        .into_iter()
        .map(|(_, g, _)| ([0u8; 16], g))
        .collect();
    jobs.sort();
    jobs.dedup();
    // The given of each cell broken alone.
    let board = &boards()[0];
    for cell in 0..16 {
        let mut givens = [0u8; 16];
        givens[cell] = board.solution[cell] % 4 + 1;
        assert_eq!(broken(&board.solution, &givens), vec![2 * cell]);
        jobs.push((givens, board.solution));
    }
    par_each(&jobs, |(givens, grid)| {
        let proof = prove_unchecked(&w, givens, grid, [3; 32]).unwrap();
        assert!(!plonky3_accepts(&w, givens, &proof), "{grid:?} {givens:?}");
        let bytes = sudoku_circuit_plonky3::layout::proof_bytes(&proof);
        assert_eq!(
            verdict(&w, givens, &bytes),
            Err(INVALID_PROOF),
            "{grid:?} {givens:?}"
        );
    });
    assert!(jobs.len() >= 40);
}

#[test]
fn a_proof_of_a_solution_of_another_board_is_refused_for_these_givens() {
    // A valid grid that is not the givens' board: only the givens are broken.
    let w = wallet(0);
    let board = &boards()[1];
    let other = &boards()[0].solution;
    assert_ne!(board.solution, *other);
    let proof = prove_unchecked(&w, &board.givens, other, [3; 32]).unwrap();
    assert!(!plonky3_accepts(&w, &board.givens, &proof));
    let bytes = sudoku_circuit_plonky3::layout::proof_bytes(&proof);
    assert_eq!(verdict(&w, &board.givens, &bytes), Err(INVALID_PROOF));
}
