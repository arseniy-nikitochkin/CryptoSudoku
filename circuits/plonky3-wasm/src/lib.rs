//! The prover of `sudoku-circuit-plonky3` behind a JavaScript interface (spec 7.5,
//! 15.17). There is no proving key. The caller supplies the randomness.

use wasm_bindgen::prelude::*;

/// The proof of a 4x4 board as the program reads it, at most 48,660 bytes. `givens`
/// and `solution` have one byte per cell, `wallet` is the solver's address, and
/// `entropy` is 32 random bytes used for this proof only: whoever knows them can
/// test guesses of the solution against it.
#[wasm_bindgen]
pub fn prove(
    givens: &[u8],
    solution: &[u8],
    wallet: &[u8],
    entropy: &[u8],
) -> Result<Vec<u8>, JsError> {
    Ok(sudoku_circuit_plonky3::prove(
        wallet.try_into()?,
        givens.try_into()?,
        solution.try_into()?,
        entropy.try_into()?,
    )?)
}
