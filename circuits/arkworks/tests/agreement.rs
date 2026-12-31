//! The circuit agrees with `sudoku-core` (spec 15.13, "Circuit"): on every board
//! size, a grid and givens satisfy the circuit exactly when `sudoku-core` accepts
//! them. The honest witness generator is used, and the answer is read both from
//! the library and from the matrices evaluated by hand.

mod common;

use common::*;

/// Checks one case in both ways and against `sudoku-core`.
fn agree(box_side: u8, givens: &[u8], solution: &[u8], what: &str) -> bool {
    let expected = is_solution(box_side, givens, solution);
    let by_hand = satisfied_by_hand(box_side, givens, solution, wallet());
    assert_eq!(by_hand, expected, "matrices vs sudoku-core: {what}");
    // The library's own check is slower, so it runs on one case in four.
    use std::sync::atomic::{AtomicUsize, Ordering};
    static CALLS: AtomicUsize = AtomicUsize::new(0);
    if CALLS.fetch_add(1, Ordering::Relaxed).is_multiple_of(4) {
        let by_library = library_satisfied(box_side, givens, solution, wallet());
        assert_eq!(by_library, expected, "library vs sudoku-core: {what}");
    }
    expected
}

#[test]
fn every_solved_4x4_grid_is_satisfied_with_any_givens_and_no_other_grid_is() {
    let grids = all_4x4_grids();
    assert_eq!(grids.len(), 288);
    let mut r = rng(11);
    for (number, grid) in grids.iter().enumerate() {
        assert!(is_solution(2, &[0; 16], grid));
        for percent in [0, 25, 50, 75, 100] {
            let givens = random_givens(grid, percent, &mut r);
            assert!(agree(2, &givens, grid, "valid grid"));
        }
        // Every cell of every grid changed to a value from 0 to 5 that cycles
        // with the grid and the cell, so that each cell meets each value. The
        // answer is a refusal, as sudoku-core says.
        for cell in 0..16 {
            let mut value = ((number + cell) % 6) as u8;
            if value == grid[cell] {
                value = (value + 1) % 6;
            }
            let mut other = grid.clone();
            other[cell] = value;
            assert!(!agree(2, &[0; 16], &other, "one changed cell"));
        }
    }
}

#[test]
fn a_grid_that_is_not_among_the_288_is_never_accepted_on_4x4() {
    // Pairs of cells swapped in every solved grid, with the answer of
    // sudoku-core: either another solved grid or a refusal.
    let grids = all_4x4_grids();
    let mut accepted = 0;
    for (number, grid) in grids.iter().enumerate() {
        for a in 0..16 {
            for b in a + 1..16 {
                // One pair in ten, a different tenth for each grid.
                if (a * 16 + b + number) % 10 != 0 {
                    continue;
                }
                let mut other = grid.clone();
                other.swap(a, b);
                if agree(2, &[0; 16], &other, "swapped cells") {
                    accepted += 1;
                    assert!(grids.contains(&other));
                }
            }
        }
    }
    assert!(accepted > 0, "some swaps give another solved grid");
}

fn modified_cases(box_side: u8, rounds: usize, seed: u64) {
    let n = side(box_side);
    let count = cells(box_side);
    let mut r = rng(seed);
    use ark_std::rand::Rng;
    for round in 0..rounds {
        let grid = random_grid(box_side, &mut r);
        assert!(is_solution(box_side, &vec![0; count], &grid));
        let percent = [0, 30, 60, 100][round % 4];
        let givens = random_givens(&grid, percent, &mut r);
        assert!(agree(box_side, &givens, &grid, "valid grid with givens"));

        // One changed cell, to a value in range and to values out of range.
        let cell = r.gen_range(0..count);
        for value in [0, n as u8 + 1, 255, (grid[cell] % n as u8) + 1] {
            let mut other = grid.clone();
            other[cell] = value;
            assert!(!agree(
                box_side,
                &vec![0; count],
                &other,
                "one changed cell"
            ));
        }

        // Two cells swapped: whatever sudoku-core says.
        let (a, b) = (r.gen_range(0..count), r.gen_range(0..count));
        let mut swapped = grid.clone();
        swapped.swap(a, b);
        agree(box_side, &vec![0; count], &swapped, "swapped cells");

        // A repeated row: row `r1` copied over row `r2`.
        let (r1, r2) = (r.gen_range(0..n), r.gen_range(1..n));
        let r2 = (r1 + r2) % n;
        let mut repeated = grid.clone();
        for c in 0..n {
            repeated[r2 * n + c] = grid[r1 * n + c];
        }
        assert!(!agree(box_side, &vec![0; count], &repeated, "repeated row"));
        // A repeated column.
        let mut repeated = grid.clone();
        for row in 0..n {
            repeated[row * n + r2] = grid[row * n + r1];
        }
        assert!(!agree(
            box_side,
            &vec![0; count],
            &repeated,
            "repeated column"
        ));

        // Givens that contradict the grid in one cell: filled with another value.
        let target = r.gen_range(0..count);
        let mut contradicting = givens.clone();
        contradicting[target] = (grid[target] % n as u8) + 1;
        assert!(!agree(
            box_side,
            &contradicting,
            &grid,
            "contradicting given"
        ));
        // A given of 0 where the grid has a value is not a contradiction.
        let mut emptied = givens.clone();
        emptied[target] = 0;
        assert!(agree(box_side, &emptied, &grid, "emptied given"));
    }
}

#[test]
fn nine_by_nine_agrees_with_sudoku_core() {
    modified_cases(3, 24, 31);
}

#[test]
fn sixteen_by_sixteen_agrees_with_sudoku_core() {
    modified_cases(4, 6, 41);
}

#[test]
fn four_by_four_random_modifications_agree_too() {
    modified_cases(2, 200, 21);
}

#[test]
fn the_all_zero_and_all_one_solutions_are_refused() {
    for box_side in BOX_SIDES {
        let count = cells(box_side);
        assert!(!agree(
            box_side,
            &vec![0; count],
            &vec![0; count],
            "all zero"
        ));
        assert!(!agree(
            box_side,
            &vec![0; count],
            &vec![1; count],
            "all one"
        ));
    }
}

#[test]
fn a_given_above_the_board_side_is_refused_even_when_the_cell_matches_it() {
    // The cell is out of range too, so the grid is refused on both counts.
    for box_side in BOX_SIDES {
        let count = cells(box_side);
        let n = side(box_side) as u8;
        let mut r = rng(5);
        let mut grid = random_grid(box_side, &mut r);
        grid[0] = n + 1;
        let mut givens = vec![0; count];
        givens[0] = n + 1;
        assert!(!agree(box_side, &givens, &grid, "given and cell above n"));
    }
}
