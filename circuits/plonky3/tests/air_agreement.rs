//! The constraints themselves (spec 15.17, "Constraints"), evaluated by Plonky3's own
//! constraint checker on a trace, against `sudoku-core`. The checker panics on a broken
//! constraint, so the panic hook is silenced in this file, which has no other test.

mod common;

use common::*;
use p3_air::check_constraints;
use sudoku_circuit_plonky3::air::{public_inputs, trace, SudokuAir};

fn holds(wallet: &[u8; 32], givens: &[u8; 16], grid: &[u8; 16]) -> bool {
    let inputs = public_inputs(wallet, givens);
    std::panic::catch_unwind(|| check_constraints(&SudokuAir, &trace(grid, 1), &inputs)).is_ok()
}

#[test]
fn the_constraints_hold_exactly_where_sudoku_core_accepts() {
    std::panic::set_hook(Box::new(|_| {}));
    let w = wallet(0);
    let mut state = 0x9e37_79b9_7f4a_7c15u64;
    let mut next = || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state
    };
    let solutions = all_solutions();
    // Every valid board with no givens and with all of them.
    for s in &solutions {
        assert!(holds(&w, &[0; 16], s));
        assert!(holds(&w, s, s));
    }
    let (mut accepted, mut refused) = (0, 0);
    for _ in 0..60_000 {
        let mut grid = solutions[(next() % 288) as usize];
        for _ in 0..next() % 4 {
            grid[(next() % 16) as usize] = (next() % 7) as u8;
        }
        let givens: [u8; 16] = std::array::from_fn(|i| match next() % 4 {
            0 => (next() % 5) as u8,
            1 => grid[i],
            _ => 0,
        });
        let core = sudoku_core::check_solution(2, &givens, &grid).is_ok();
        assert_eq!(holds(&w, &givens, &grid), core, "{givens:?} {grid:?}");
        if core {
            accepted += 1
        } else {
            refused += 1
        }
    }
    assert!(accepted > 1_000 && refused > 1_000, "{accepted} {refused}");
    // The wallet is in no constraint.
    assert!(holds(&wallet(200), &[0; 16], &BASE));
}
