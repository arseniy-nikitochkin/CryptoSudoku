//! The scheme table (spec 15.2): which verifier and which key check the proofs
//! of a bounty, by its scheme id and its board size.
//!
//! An id never changes meaning: a changed circuit or key gets a new one. To
//! revoke a scheme, its rows are removed; creation and `submit_proof_*` then
//! refuse it.

use pinocchio::{error::ProgramError, ProgramResult};

use super::{
    groth16::{self, VerifyingKey},
    PublicInputs,
};
use crate::error::SudokuBountyError;

/// Groth16 over BLS12-381 with arkworks, under the devnet test keys (spec 15.6).
#[cfg(feature = "devnet-test-keys")]
pub const GROTH16_ARKWORKS_TEST: u16 = 1;

/// Groth16 over BLS12-381 with gnark, under devnet test keys of its own (spec
/// 15.14).
#[cfg(feature = "devnet-test-keys")]
pub const GROTH16_GNARK_TEST: u16 = 2;

/// Groth16 over BLS12-381 with Circom, under devnet test keys of its own (spec
/// 15.15).
#[cfg(feature = "devnet-test-keys")]
pub const GROTH16_CIRCOM_TEST: u16 = 3;

/// Starts the file of every key made by a one-party setup, whose operator could
/// forge proofs. Such a key is compiled in only with `devnet-test-keys`, with
/// this marker beside it, so that a test finds it in a binary (spec 15.6).
#[cfg(feature = "devnet-test-keys")]
pub const INSECURE_SETUP_MARKER: &[u8] = b"sudoku-bounty/insecure-test-setup/v1";

/// A proof system with the key of one scheme and board size.
pub enum Verifier {
    Groth16(VerifyingKey<'static>),
}

impl Verifier {
    /// The verifier of `scheme` for a board of `box_side`. Fails with
    /// `UnsupportedScheme` if this build has none.
    #[cfg_attr(not(feature = "devnet-test-keys"), allow(clippy::match_single_binding))]
    pub fn find(scheme: u16, box_side: u8) -> Result<Self, ProgramError> {
        match (scheme, box_side) {
            #[cfg(feature = "devnet-test-keys")]
            (GROTH16_ARKWORKS_TEST, 2) => test_key(include_bytes!("keys/4x4.vk")),
            #[cfg(feature = "devnet-test-keys")]
            (GROTH16_ARKWORKS_TEST, 3) => test_key(include_bytes!("keys/9x9.vk")),
            #[cfg(feature = "devnet-test-keys")]
            (GROTH16_ARKWORKS_TEST, 4) => test_key(include_bytes!("keys/16x16.vk")),
            #[cfg(feature = "devnet-test-keys")]
            (GROTH16_GNARK_TEST, 2) => test_key(include_bytes!("keys/gnark/4x4.vk")),
            #[cfg(feature = "devnet-test-keys")]
            (GROTH16_GNARK_TEST, 3) => test_key(include_bytes!("keys/gnark/9x9.vk")),
            #[cfg(feature = "devnet-test-keys")]
            (GROTH16_GNARK_TEST, 4) => test_key(include_bytes!("keys/gnark/16x16.vk")),
            #[cfg(feature = "devnet-test-keys")]
            (GROTH16_CIRCOM_TEST, 2) => test_key(include_bytes!("keys/circom/4x4.vk")),
            #[cfg(feature = "devnet-test-keys")]
            (GROTH16_CIRCOM_TEST, 3) => test_key(include_bytes!("keys/circom/9x9.vk")),
            #[cfg(feature = "devnet-test-keys")]
            (GROTH16_CIRCOM_TEST, 4) => test_key(include_bytes!("keys/circom/16x16.vk")),
            _ => Err(SudokuBountyError::UnsupportedScheme.into()),
        }
    }

    /// Checks that `proof` proves the statement with these public inputs.
    pub fn verify(&self, inputs: &PublicInputs, proof: &[u8]) -> ProgramResult {
        match self {
            Verifier::Groth16(key) => groth16::verify(key, inputs.as_slice(), proof),
        }
    }
}

/// Reads a key file of the one-party setup, which must start with the marker.
#[cfg(feature = "devnet-test-keys")]
fn test_key(file: &'static [u8]) -> Result<Verifier, ProgramError> {
    let key = file
        .strip_prefix(INSECURE_SETUP_MARKER)
        .ok_or(SudokuBountyError::InvalidVerifyingKey)?;
    Ok(Verifier::Groth16(VerifyingKey::parse(key)?))
}
