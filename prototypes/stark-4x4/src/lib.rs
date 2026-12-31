//! Prototype of milestone M17: a 4x4 sudoku STARK with Plonky3 in its hiding mode.
#![allow(clippy::type_complexity)]
extern crate alloc;

use alloc::vec::Vec;
use p3_air::{Air, AirBuilder, BaseAir, WindowAccess};
use p3_field::{PrimeCharacteristicRing, PrimeField64};
use p3_koala_bear::KoalaBear;

pub type Val = KoalaBear;
pub const CELLS: usize = 16;
/// The wallet's 32 bytes in chunks of 3 bytes: 3 bytes are below the field's prime.
pub const WALLET_INPUTS: usize = 11;
pub const PUBLIC_INPUTS: usize = WALLET_INPUTS + CELLS;

/// Every row holds one complete solution. No constraint links two rows.
pub struct SudokuAir;

impl<F> BaseAir<F> for SudokuAir {
    fn width(&self) -> usize {
        CELLS
    }
    fn num_public_values(&self) -> usize {
        PUBLIC_INPUTS
    }
    fn main_next_row_columns(&self) -> Vec<usize> {
        Vec::new()
    }
    fn max_constraint_degree(&self) -> Option<usize> {
        Some(4)
    }
}

/// The rows, columns and boxes of a 4x4 board.
pub fn groups() -> impl Iterator<Item = [usize; 4]> {
    (0..4).flat_map(|i| {
        let corner = (i / 2) * 8 + (i % 2) * 2;
        [
            [4 * i, 4 * i + 1, 4 * i + 2, 4 * i + 3],
            [i, i + 4, i + 8, i + 12],
            [corner, corner + 1, corner + 4, corner + 5],
        ]
    })
}

impl<AB: AirBuilder> Air<AB> for SudokuAir {
    fn eval(&self, builder: &mut AB) {
        let main = builder.main();
        let cells: Vec<AB::Expr> = main.current_slice().iter().map(|c| (*c).into()).collect();
        let givens: Vec<AB::Expr> = builder.public_values()[WALLET_INPUTS..]
            .iter()
            .map(|g| (*g).into())
            .collect();
        for (cell, given) in cells.iter().zip(givens) {
            // The given is 0 or the cell.
            builder.assert_zero(given.clone() * (cell.clone() - given));
            // The cell is 1, 2, 3 or 4: (c - 1)(c - 4) and (c - 2)(c - 3) differ by 2.
            let square = cell.clone() * cell.clone() - cell.clone() * AB::Expr::from_u8(5);
            builder.assert_zero(
                (square.clone() + AB::Expr::from_u8(4)) * (square + AB::Expr::from_u8(6)),
            );
        }
        // Four numbers from 1 to 4 with sum 10 and product 24 are 1, 2, 3 and 4.
        for [a, b, c, d] in groups() {
            let [a, b, c, d] = [a, b, c, d].map(|i| cells[i].clone());
            builder.assert_eq(
                a.clone() + b.clone() + c.clone() + d.clone(),
                AB::Expr::from_u8(10),
            );
            builder.assert_eq((a * b) * (c * d), AB::Expr::from_u8(24));
        }
    }
}

pub fn public_inputs(wallet: &[u8; 32], givens: &[u8; CELLS]) -> Vec<Val> {
    let chunk = |c: &[u8]| c.iter().rev().fold(0u64, |n, b| n << 8 | u64::from(*b));
    let out: Vec<Val> = wallet
        .chunks(3)
        .map(chunk)
        .chain(givens.iter().map(|g| u64::from(*g)))
        .map(Val::from_u64)
        .collect();
    debug_assert!(out.iter().all(|v| v.as_canonical_u64() < 1 << 24));
    out
}

pub mod config;
pub mod flat;

pub const SOLUTION: [u8; CELLS] = [1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1];
pub const GIVENS: [u8; CELLS] = [1, 0, 0, 4, 0, 4, 1, 0, 0, 1, 4, 0, 4, 0, 0, 1];

/// The solution on every row.
pub fn trace(solution: &[u8; CELLS], log_rows: usize) -> p3_matrix::dense::RowMajorMatrix<Val> {
    let row = solution.map(Val::from_u8);
    p3_matrix::dense::RowMajorMatrix::new(row.repeat(1 << log_rows), CELLS)
}
