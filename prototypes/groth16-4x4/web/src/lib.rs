//! The 4x4 prover for the browser. Proving is all it does: the keys come from
//! the page.

use ark_bls12_381::Bls12_381;
use ark_groth16::ProvingKey;
use ark_serialize::CanonicalDeserialize;
use ark_std::rand::{rngs::StdRng, SeedableRng};
use groth16_4x4::{groth16, SudokuCircuit};
use wasm_bindgen::prelude::*;

/// A parsed proving key.
#[wasm_bindgen]
pub struct Prover {
    key: ProvingKey<Bls12_381>,
}

#[wasm_bindgen]
impl Prover {
    /// Reads an uncompressed proving key without checking its points: a wrong
    /// key gives a proof that does not verify, and cannot leak the solution to
    /// anyone but the caller's own page.
    #[wasm_bindgen(constructor)]
    pub fn new(key: &[u8]) -> Result<Prover, JsError> {
        let key = ProvingKey::deserialize_uncompressed_unchecked(key)?;
        Ok(Prover { key })
    }

    /// `entropy` is 32 fresh random bytes from `crypto.getRandomValues`. Reusing
    /// or guessing them would let an observer learn about the solution.
    pub fn prove(
        &self,
        givens: &[u8],
        solution: &[u8],
        wallet: &[u8],
        entropy: &[u8],
    ) -> Result<Vec<u8>, JsError> {
        let circuit = SudokuCircuit {
            givens: givens.try_into()?,
            solution: solution.try_into()?,
            wallet: wallet.try_into()?,
        };
        let mut rng = StdRng::from_seed(entropy.try_into()?);
        let proof = groth16::prove(&self.key, circuit, &mut rng)
            .map_err(|_| JsError::new("the solution does not solve the puzzle"))?;
        Ok(groth16::proof_bytes(&proof).to_vec())
    }
}
