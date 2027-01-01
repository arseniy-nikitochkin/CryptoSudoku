//! The STARK scheme (spec 15.17): Statement v1 (15.3) for 4x4 boards, proved with
//! Plonky3 in its hiding mode, and the byte form of the proof that the program
//! reads.

pub mod air;
pub mod config;
pub mod layout;

use p3_uni_stark::verify;
use sha2::{Digest, Sha256};

pub use air::CELLS;
use air::{public_inputs, trace, SudokuAir};
use config::{config, Proof, LOG_ROWS};

#[derive(Debug, thiserror::Error)]
pub enum ProveError {
    /// The solution breaks a rule or does not match the givens.
    #[error("the solution does not solve this puzzle")]
    InvalidSolution,
    #[error("the proof could not be made")]
    Proving,
    /// Plonky3's own verifier refused the new proof.
    #[error("the new proof does not verify")]
    Unverified,
}

/// Proves the statement and returns the proof as the program reads it.
///
/// `entropy` is 32 bytes from the operating system's or the browser's random
/// source, fresh for every proof. Whoever knows it can test guesses of the
/// solution against the proof. The statement is hashed into the seed so that two
/// statements never share their masks, which hide the solution only while no two
/// proofs do.
pub fn prove(
    wallet: &[u8; 32],
    givens: &[u8; CELLS],
    solution: &[u8; CELLS],
    entropy: [u8; 32],
) -> Result<Vec<u8>, ProveError> {
    if !solves(givens, solution) {
        return Err(ProveError::InvalidSolution);
    }
    let proof = prove_unchecked(
        wallet,
        givens,
        solution,
        seed(wallet, givens, solution, entropy),
    )?;
    if !plonky3_accepts(wallet, givens, &proof) {
        return Err(ProveError::Unverified);
    }
    Ok(layout::proof_bytes(&proof))
}

/// Plonky3's proof of a solution that is not checked. With one that breaks a rule,
/// a release build gives a proof that does not verify and a debug build of Plonky3
/// panics. For tests; clients call [`prove`].
pub fn prove_unchecked(
    wallet: &[u8; 32],
    givens: &[u8; CELLS],
    solution: &[u8; CELLS],
    seed: [u8; 32],
) -> Result<Proof, ProveError> {
    let inputs = public_inputs(wallet, givens);
    let trace = trace(solution, LOG_ROWS);
    p3_uni_stark::prove(&config(seed), &SudokuAir, trace, &inputs).map_err(|_| ProveError::Proving)
}

/// Whether Plonky3's own verifier accepts the proof.
pub fn plonky3_accepts(wallet: &[u8; 32], givens: &[u8; CELLS], proof: &Proof) -> bool {
    let inputs = public_inputs(wallet, givens);
    verify(&config([0; 32]), &SudokuAir, proof, &inputs).is_ok()
}

fn seed(
    wallet: &[u8; 32],
    givens: &[u8; CELLS],
    solution: &[u8; CELLS],
    entropy: [u8; 32],
) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(b"sudoku-bounty/plonky3-prover/v1");
    hasher.update(entropy);
    hasher.update(wallet);
    hasher.update(givens);
    hasher.update(solution);
    hasher.finalize().into()
}

/// The rules of Statement v1, checked before proving.
fn solves(givens: &[u8; CELLS], solution: &[u8; CELLS]) -> bool {
    let matches = givens.iter().zip(solution).all(|(g, c)| *g == 0 || g == c);
    // Each group holds 1, 2, 3 and 4, one bit each.
    let complete = air::groups().all(|group| {
        group.iter().fold(0u8, |seen, cell| match solution[*cell] {
            value @ 1..=4 => seen | 1 << value,
            _ => seen,
        }) == 0b11110
    });
    matches && complete
}
