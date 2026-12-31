//! The native prover of scheme 1, Groth16 over BLS12-381 with arkworks (spec 7.5 "Provers",
//! 15.12), behind the crate feature `arkworks`.

use std::sync::OnceLock;

use sudoku_circuit_arkworks::circuit::SudokuCircuit;
use sudoku_circuit_arkworks::groth16::{self, ProveError, ProvingKey};

use crate::error::ProverError;
use crate::provers::{ProveInput, SolutionProver};

/// The scheme id this prover proves (spec 15.2).
const SCHEME: u16 = 1;

/// The proving keys of `circuits/arkworks/keys/`, by box side 2, 3 and 4, compiled in.
const KEY_FILES: [&[u8]; 3] = [
    include_bytes!("../../../circuits/arkworks/keys/4x4.pk"),
    include_bytes!("../../../circuits/arkworks/keys/9x9.pk"),
    include_bytes!("../../../circuits/arkworks/keys/16x16.pk"),
];

/// The SHA-256 of each file of [`KEY_FILES`], in hex, in the same order. A key whose hash differs
/// is refused. These change with the key files and with nothing else.
const KEY_SHA256: [&str; 3] = [
    "030a6f637aa039d9992a571b0c133e21d2e4b239588eeb29b4b23a848a24c605",
    "60319e31e24ea65fb88434d241e3480370577204b4236c9bd8ee01b34a6a46e7",
    "8a46fd750fc5442f1a65aae20821ba94104a62c73dacc70a2bc9c9d85eaf47fc",
];

/// Each key, checked and parsed on its first use and kept, or why it cannot be used.
static KEYS: [OnceLock<Result<ProvingKey, ProverError>>; 3] =
    [OnceLock::new(), OnceLock::new(), OnceLock::new()];

/// The prover of scheme 1 for all three board sizes. Its keys come from the one-party test setup
/// of spec 15.6, so a bounty of this scheme is not safe for real funds. A 16x16 proof takes
/// seconds and blocks the thread that proves.
#[derive(Debug, Clone, Copy, Default)]
pub struct ArkworksGroth16;

impl ArkworksGroth16 {
    /// The prover.
    pub fn new() -> Self {
        Self
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The proving key for a box side, checked against its hash and parsed once.
fn key(box_side: u8) -> Result<&'static ProvingKey, ProverError> {
    let index = usize::from(box_side)
        .checked_sub(2)
        .filter(|i| *i < KEY_FILES.len())
        .ok_or(ProverError::UnsupportedBoard { box_side })?;
    let (Some(file), Some(expected), Some(slot)) =
        (KEY_FILES.get(index), KEY_SHA256.get(index), KEYS.get(index))
    else {
        return Err(ProverError::UnsupportedBoard { box_side });
    };
    slot.get_or_init(|| {
        if hex(&solana_sha256_hasher::hash(file).to_bytes()) != *expected {
            return Err(ProverError::KeyMismatch { box_side });
        }
        groth16::read_proving_key(file).map_err(|error| ProverError::KeyUnreadable {
            box_side,
            message: error.to_string(),
        })
    })
    .as_ref()
    .map_err(Clone::clone)
}

impl SolutionProver for ArkworksGroth16 {
    fn scheme(&self) -> u16 {
        SCHEME
    }

    fn supports(&self, box_side: u8) -> bool {
        matches!(box_side, 2..=4)
    }

    fn prove(&self, input: ProveInput<'_>) -> Result<Vec<u8>, ProverError> {
        let box_side = input.box_side;
        if !self.supports(box_side) {
            return Err(ProverError::UnsupportedBoard { box_side });
        }
        if input.abort.is_aborted() {
            return Err(ProverError::Aborted);
        }
        let key = key(box_side)?;
        let circuit = SudokuCircuit::new(
            box_side,
            input.givens,
            input.solution,
            input.wallet.to_bytes(),
        )
        .map_err(|error| ProverError::Failed(error.to_string()))?;
        // Fresh for each proof, from the operating system (spec 7.5, 15.12).
        let mut entropy = [0u8; 32];
        getrandom::fill(&mut entropy).map_err(|_| {
            ProverError::Failed("the system has no source of randomness".to_owned())
        })?;
        let proof = groth16::prove(key, circuit, entropy).map_err(|error| match error {
            ProveError::InvalidSolution => ProverError::InvalidSolution,
            ProveError::WrongKey => ProverError::KeyMismatch { box_side },
            other => ProverError::Failed(other.to_string()),
        })?;
        Ok(groth16::proof_bytes(&proof).to_vec())
    }
}
