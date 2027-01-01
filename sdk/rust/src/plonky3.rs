//! The native prover of scheme 5, a hash-based STARK with Plonky3 (spec 7.5 "Provers", 15.17),
//! behind the crate feature `plonky3`.

use sudoku_circuit_plonky3::{prove, ProveError, CELLS};

use crate::error::ProverError;
use crate::provers::{ProveInput, SolutionProver, STARK_SCHEME};

/// The prover of scheme 5, for 4x4 boards. There is no setup to trust and no key to load. Its
/// security is 81 proven bits and its verifier is unaudited, so a bounty of this scheme is for
/// devnet only.
#[derive(Debug, Clone, Copy, Default)]
pub struct Plonky3Stark;

impl Plonky3Stark {
    /// The prover.
    pub fn new() -> Self {
        Self
    }
}

impl SolutionProver for Plonky3Stark {
    fn scheme(&self) -> u16 {
        STARK_SCHEME
    }

    fn supports(&self, box_side: u8) -> bool {
        box_side == 2
    }

    fn prove(&self, input: ProveInput<'_>) -> Result<Vec<u8>, ProverError> {
        let box_side = input.box_side;
        if !self.supports(box_side) {
            return Err(ProverError::UnsupportedBoard { box_side });
        }
        if input.abort.is_aborted() {
            return Err(ProverError::Aborted);
        }
        let givens: &[u8; CELLS] = input
            .givens
            .try_into()
            .map_err(|_| ProverError::Failed("the givens are not those of a 4x4 board".into()))?;
        let solution: &[u8; CELLS] = input
            .solution
            .try_into()
            .map_err(|_| ProverError::InvalidSolution)?;
        // Fresh for each proof, from the operating system (spec 7.5, 15.17): a 4x4 board has so
        // few solutions that whoever could guess these bytes could find the one that was proved.
        let mut entropy = [0u8; 32];
        getrandom::fill(&mut entropy).map_err(|_| {
            ProverError::Failed("the system has no source of randomness".to_owned())
        })?;
        prove(&input.wallet.to_bytes(), givens, solution, entropy).map_err(|error| match error {
            ProveError::InvalidSolution => ProverError::InvalidSolution,
            other => ProverError::Failed(other.to_string()),
        })
    }
}
