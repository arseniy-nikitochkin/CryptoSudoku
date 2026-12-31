//! Setup, proving and the byte form of keys and proofs for the on-chain verifier.
//!
//! arkworks writes BLS12-381 points in the encoding the runtime's syscalls read:
//! big-endian, with flags in the top bits (Zcash).

use ark_bls12_381::{Bls12_381, Fr, G1Affine};
use ark_groth16::{Groth16, Proof, ProvingKey, VerifyingKey};
use ark_relations::gr1cs::{ConstraintSynthesizer, ConstraintSystem, SynthesisError};
use ark_serialize::CanonicalSerialize;
use ark_snark::SNARK;
use ark_std::rand::{CryptoRng, RngCore};

use crate::SudokuCircuit;

/// A compressed proof: A (48 bytes), B (96), C (48).
pub const PROOF_LEN: usize = 192;

/// A setup run by one party, who could forge proofs with what it knows.
pub fn insecure_setup(rng: &mut (impl RngCore + CryptoRng)) -> ProvingKey<Bls12_381> {
    let shape = SudokuCircuit {
        givens: [0; 16],
        wallet: [0; 32],
        solution: [0; 16],
    };
    Groth16::<Bls12_381>::generate_random_parameters_with_reduction(shape, rng)
        .expect("the circuit has a fixed shape")
}

/// Proves the statement, or fails with `Unsatisfiable` if it is false. arkworks
/// checks this only in debug builds.
pub fn prove(
    key: &ProvingKey<Bls12_381>,
    circuit: SudokuCircuit,
    rng: &mut (impl RngCore + CryptoRng),
) -> Result<Proof<Bls12_381>, SynthesisError> {
    let cs = ConstraintSystem::<Fr>::new_ref();
    circuit.clone().generate_constraints(cs.clone())?;
    if !cs.is_satisfied()? {
        return Err(SynthesisError::Unsatisfiable);
    }
    Groth16::<Bls12_381>::prove(key, circuit, rng)
}

pub fn proof_bytes(proof: &Proof<Bls12_381>) -> [u8; PROOF_LEN] {
    let mut bytes = [0; PROOF_LEN];
    proof
        .serialize_compressed(&mut bytes[..])
        .expect("three points fill the buffer");
    bytes
}

/// The verifying key as the on-chain verifier reads it, uncompressed: -alpha,
/// beta, -gamma, -delta, then one G1 point for the constant and one per public
/// input. With three points negated, the check is that the product of the four
/// pairings is 1.
pub fn verifying_key_bytes(key: &VerifyingKey<Bls12_381>) -> Vec<u8> {
    fn push(bytes: &mut Vec<u8>, point: impl CanonicalSerialize) {
        point
            .serialize_uncompressed(bytes)
            .expect("writing to a Vec does not fail");
    }
    let mut bytes = Vec::new();
    push(&mut bytes, -key.alpha_g1);
    push(&mut bytes, key.beta_g2);
    push(&mut bytes, -key.gamma_g2);
    push(&mut bytes, -key.delta_g2);
    let inputs: &[G1Affine] = &key.gamma_abc_g1;
    for point in inputs {
        push(&mut bytes, *point);
    }
    bytes
}
