//! Setup, prover and the byte form of proofs and verifying keys (spec 15.6,
//! 15.11, 15.12).
//!
//! arkworks writes the points of BLS12-381 in the encoding the program reads:
//! big-endian, flags in the top bits (Zcash).

use ark_bls12_381::{Bls12_381, Fr, G1Affine};
use ark_ec::{
    short_weierstrass::{Affine, SWCurveConfig},
    AffineRepr,
};
use ark_groth16::Groth16;
use ark_relations::gr1cs::{ConstraintSynthesizer, ConstraintSystem, SynthesisError};
use ark_serialize::{CanonicalDeserialize, CanonicalSerialize, SerializationError};
use ark_snark::SNARK;
use ark_std::rand::{rngs::StdRng, SeedableRng};

use crate::circuit::{StatementError, SudokuCircuit};

pub type Proof = ark_groth16::Proof<Bls12_381>;
pub type ProvingKey = ark_groth16::ProvingKey<Bls12_381>;
pub type VerifyingKey = ark_groth16::VerifyingKey<Bls12_381>;

/// A in G1 (48 bytes), B in G2 (96) and C in G1 (48), compressed.
pub const PROOF_LEN: usize = 192;

/// Starts the file of every verifying key made by a one-party setup.
pub const INSECURE_SETUP_MARKER: &[u8] = b"sudoku-bounty/insecure-test-setup/v1";

#[derive(Debug, thiserror::Error)]
pub enum ProveError {
    /// The solution breaks a rule or does not match the givens.
    #[error("the solution does not solve this puzzle")]
    InvalidSolution,
    #[error("the proving key is for another board size")]
    WrongKey,
    #[error(transparent)]
    Statement(#[from] StatementError),
    #[error("the circuit could not be proved: {0}")]
    Synthesis(#[from] SynthesisError),
}

/// A verifying key has a point that is off its curve, outside its subgroup or at
/// infinity, or it does not have the number of points its board size needs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("the verifying key has an invalid point or the wrong number of points")]
pub struct InvalidKey;

/// Makes the keys of one board size. Whoever knows `entropy` can forge proofs
/// for them.
pub fn one_party_setup(box_side: u8, entropy: [u8; 32]) -> Result<ProvingKey, ProveError> {
    let shape = SudokuCircuit::shape(box_side)?;
    let mut rng = StdRng::from_seed(entropy);
    Ok(Groth16::<Bls12_381>::generate_random_parameters_with_reduction(shape, &mut rng)?)
}

/// Proves the statement.
///
/// `entropy` is 32 bytes from the operating system's or the browser's random
/// source, fresh for every proof. Whoever knows it can test guesses of the
/// solution against the proof.
///
/// The statement is hashed into the seed so that two statements never share `r`
/// and `s`. If they did, a few proofs of one solution for different wallets
/// would be enough to compute a proof for any other wallet.
pub fn prove(
    key: &ProvingKey,
    circuit: SudokuCircuit,
    entropy: [u8; 32],
) -> Result<Proof, ProveError> {
    if key.vk.gamma_abc_g1.len() != input_points(&circuit) {
        return Err(ProveError::WrongKey);
    }
    // arkworks makes this check in debug builds only.
    let cs = ConstraintSystem::<Fr>::new_ref();
    circuit.clone().generate_constraints(cs.clone())?;
    if !cs.is_satisfied()? {
        return Err(ProveError::InvalidSolution);
    }
    let mut rng = StdRng::from_seed(circuit.seed(entropy));
    Ok(Groth16::<Bls12_381>::prove(key, circuit, &mut rng)?)
}

/// The points of `gamma_abc_g1`: one for the constant and one per public input.
fn input_points(circuit: &SudokuCircuit) -> usize {
    1 + circuit.public_inputs().len()
}

/// The proof as the program reads it.
pub fn proof_bytes(proof: &Proof) -> [u8; PROOF_LEN] {
    let mut bytes = [0; PROOF_LEN];
    proof
        .serialize_compressed(&mut bytes[..])
        .expect("three points fill the buffer");
    bytes
}

/// Reads a proving key of `keys/`. Its points are not checked, not even for being
/// on their curves, which takes much longer than reading them: use it only for a
/// file whose hash is known.
pub fn read_proving_key(bytes: &[u8]) -> Result<ProvingKey, SerializationError> {
    ProvingKey::deserialize_uncompressed_unchecked(bytes)
}

/// The proving key in the form of `keys/`.
pub fn proving_key_bytes(key: &ProvingKey) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(key.uncompressed_size());
    key.serialize_uncompressed(&mut bytes)
        .expect("writing to a Vec does not fail");
    bytes
}

/// The verifying key as the program reads it, uncompressed: `-alpha`, `beta`,
/// `-gamma`, `-delta`, then one G1 point for the constant and one per public
/// input. Refuses a key with a point that is not a valid point of its group, and
/// one that is not for this board size.
pub fn verifying_key_bytes(box_side: u8, key: &VerifyingKey) -> Result<Vec<u8>, InvalidKey> {
    let shape = SudokuCircuit::shape(box_side).map_err(|_| InvalidKey)?;
    if key.gamma_abc_g1.len() != input_points(&shape) {
        return Err(InvalidKey);
    }
    let mut bytes = Vec::new();
    push_point(&mut bytes, -key.alpha_g1)?;
    push_point(&mut bytes, key.beta_g2)?;
    push_point(&mut bytes, -key.gamma_g2)?;
    push_point(&mut bytes, -key.delta_g2)?;
    let points: &[G1Affine] = &key.gamma_abc_g1;
    for point in points {
        push_point(&mut bytes, *point)?;
    }
    Ok(bytes)
}

fn push_point<P: SWCurveConfig>(bytes: &mut Vec<u8>, point: Affine<P>) -> Result<(), InvalidKey> {
    let valid =
        !point.is_zero() && point.is_on_curve() && point.is_in_correct_subgroup_assuming_on_curve();
    if !valid {
        return Err(InvalidKey);
    }
    point
        .serialize_uncompressed(bytes)
        .expect("writing to a Vec does not fail");
    Ok(())
}
