//! The scheme table (spec 15.2): which verifier and which key check the proofs
//! of a bounty, by its scheme id and its board size.
//!
//! An id never changes meaning: a changed circuit or key gets a new one. To
//! revoke a scheme, its rows are removed; creation, `submit_proof_*`
//! and `submit_uploaded_proof_*` then refuse it.

use pinocchio::{error::ProgramError, ProgramResult};

use super::{groth16, plonk, stark, PublicInputs};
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

/// PLONK over BLS12-381 with gnark, under Ethereum's KZG ceremony (spec 15.16).
/// Not a test key, but its verifier is unaudited, so it is compiled in only with
/// the test keys.
#[cfg(feature = "devnet-test-keys")]
pub const PLONK_GNARK: u16 = 4;

/// A hash-based STARK with Plonky3, for 4x4 boards (spec 15.17). It has no key,
/// but its verifier is unaudited too, and its security is 81 proven bits.
#[cfg(feature = "devnet-test-keys")]
pub const STARK_PLONKY3: u16 = 5;

/// Starts the file of every key made by a one-party setup, whose operator could
/// forge proofs. Such a key is compiled in only with `devnet-test-keys`, with
/// this marker beside it, so that a test finds it in a binary (spec 15.6).
#[cfg(feature = "devnet-test-keys")]
pub const INSECURE_SETUP_MARKER: &[u8] = b"sudoku-bounty/insecure-test-setup/v1";

/// Starts the file of every key whose verifier nobody outside the project has
/// audited, for the same kind of test (spec 15.16).
#[cfg(feature = "devnet-test-keys")]
pub const UNAUDITED_VERIFIER_MARKER: &[u8] = b"sudoku-bounty/unaudited-verifier/v1";

/// A proof system with the key of one scheme and board size.
pub enum Verifier {
    Groth16(groth16::VerifyingKey<'static>),
    Plonk(plonk::VerifyingKey<'static>),
    Stark(stark::Parameters<'static>),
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
            // The domain's size and the number of public inputs of each circuit.
            #[cfg(feature = "devnet-test-keys")]
            (PLONK_GNARK, 2) => plonk_key(include_bytes!("keys/plonk/4x4.vk"), 9, 3),
            #[cfg(feature = "devnet-test-keys")]
            (PLONK_GNARK, 3) => plonk_key(include_bytes!("keys/plonk/9x9.vk"), 12, 5),
            #[cfg(feature = "devnet-test-keys")]
            (STARK_PLONKY3, 2) => stark_parameters(include_bytes!("keys/plonky3/4x4.params")),
            _ => Err(SudokuBountyError::UnsupportedScheme.into()),
        }
    }

    /// Checks that `proof` proves the statement with these public inputs.
    pub fn verify(&self, inputs: &PublicInputs, proof: &[u8]) -> ProgramResult {
        match self {
            Verifier::Groth16(key) => groth16::verify(key, inputs.as_slice(), proof),
            Verifier::Plonk(key) => plonk::verify(key, inputs.as_slice(), proof),
            Verifier::Stark(parameters) => {
                // The table has this scheme for 4x4 boards only.
                let (wallet, givens) = inputs.for_4x4().ok_or(SudokuBountyError::InvalidBoard)?;
                stark::verify(parameters, &wallet, &givens, proof)
            }
        }
    }
}

/// Reads a key file of the one-party setup, which must start with the marker.
#[cfg(feature = "devnet-test-keys")]
fn test_key(file: &'static [u8]) -> Result<Verifier, ProgramError> {
    let key = file
        .strip_prefix(INSECURE_SETUP_MARKER)
        .ok_or(SudokuBountyError::InvalidVerifyingKey)?;
    Ok(Verifier::Groth16(groth16::VerifyingKey::parse(key)?))
}

/// Reads a PLONK key file, which must start with its marker.
#[cfg(feature = "devnet-test-keys")]
fn plonk_key(file: &'static [u8], log_size: u32, inputs: usize) -> Result<Verifier, ProgramError> {
    let key = file
        .strip_prefix(UNAUDITED_VERIFIER_MARKER)
        .ok_or(SudokuBountyError::InvalidVerifyingKey)?;
    Ok(Verifier::Plonk(plonk::VerifyingKey::parse(
        key, log_size, inputs,
    )?))
}

/// Reads the STARK scheme's parameters file, which must start with its marker.
#[cfg(feature = "devnet-test-keys")]
fn stark_parameters(file: &'static [u8]) -> Result<Verifier, ProgramError> {
    let parameters = file
        .strip_prefix(UNAUDITED_VERIFIER_MARKER)
        .ok_or(SudokuBountyError::InvalidVerifyingKey)?;
    Ok(Verifier::Stark(stark::Parameters::parse(parameters)?))
}
