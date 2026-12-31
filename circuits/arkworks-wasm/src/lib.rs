//! The prover of `sudoku-circuit-arkworks` behind a JavaScript interface
//! (spec 7.5). Proving is all it does: the caller fetches the proving key,
//! checks its hash and supplies the randomness.

use sudoku_circuit_arkworks::{
    circuit::SudokuCircuit,
    groth16::{proof_bytes, prove, read_proving_key, ProvingKey},
};
use wasm_bindgen::prelude::*;

/// The proving key of one board size, parsed.
#[wasm_bindgen]
pub struct Prover {
    key: ProvingKey,
}

#[wasm_bindgen]
impl Prover {
    /// Reads a file of `circuits/arkworks/keys/`. Its points are not checked:
    /// the caller has compared the file's hash.
    #[wasm_bindgen(constructor)]
    pub fn new(key: &[u8]) -> Result<Prover, JsError> {
        Ok(Prover {
            key: read_proving_key(key)?,
        })
    }

    /// The proof as the program reads it, 192 bytes. `givens` and `solution`
    /// have one byte per cell, `wallet` is the solver's address, and `entropy`
    /// is 32 random bytes used for this proof only: whoever knows them can test
    /// guesses of the solution against it.
    pub fn prove(
        &self,
        box_side: u8,
        givens: &[u8],
        solution: &[u8],
        wallet: &[u8],
        entropy: &[u8],
    ) -> Result<Vec<u8>, JsError> {
        let circuit = SudokuCircuit::new(box_side, givens, solution, wallet.try_into()?)?;
        let proof = prove(&self.key, circuit, entropy.try_into()?)?;
        Ok(proof_bytes(&proof).to_vec())
    }
}
