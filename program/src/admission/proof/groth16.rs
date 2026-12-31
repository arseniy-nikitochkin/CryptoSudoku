//! The Groth16 verifier over BLS12-381 (spec 15.11).
//!
//! It checks `e(A, B) * e(-alpha, beta) * e(X, -gamma) * e(C, -delta) = 1`,
//! where `X` is the key's constant point plus each public input times its
//! point. Points are big-endian in the encoding of the Zcash specification: the
//! proof's compressed, the key's not.

use pinocchio::{error::ProgramError, ProgramResult};

use super::{
    curve::{self, G1, G1_COMPRESSED_LEN, G2, G2_COMPRESSED_LEN, GT_ONE, INFINITY_FLAG},
    SCALAR_LEN,
};
use crate::error::SudokuBountyError;

/// A in G1, B in G2 and C in G1, compressed: 192 bytes.
pub const PROOF_LEN: usize = G1_COMPRESSED_LEN + G2_COMPRESSED_LEN + G1_COMPRESSED_LEN;

/// A verifying key, uncompressed. Its points were checked when it was made
/// (spec 15.12), and a test checks those of every key compiled in.
pub struct VerifyingKey<'a> {
    minus_alpha: &'a G1,
    beta: &'a G2,
    minus_gamma: &'a G2,
    minus_delta: &'a G2,
    constant: &'a G1,
    /// One point per public input.
    inputs: &'a [G1],
}

impl<'a> VerifyingKey<'a> {
    /// Splits the bytes of a key into its points: `-alpha`, `beta`, `-gamma`,
    /// `-delta`, the constant, then one point per public input. Fails with
    /// `InvalidVerifyingKey` if they are not a whole number of points.
    pub fn parse(bytes: &'a [u8]) -> Result<Self, ProgramError> {
        fn split<const N: usize>(bytes: &[u8]) -> Result<(&[u8; N], &[u8]), ProgramError> {
            bytes
                .split_first_chunk()
                .ok_or(SudokuBountyError::InvalidVerifyingKey.into())
        }
        let (minus_alpha, bytes) = split(bytes)?;
        let (beta, bytes) = split(bytes)?;
        let (minus_gamma, bytes) = split(bytes)?;
        let (minus_delta, bytes) = split(bytes)?;
        let (constant, bytes) = split(bytes)?;
        let (inputs, rest) = bytes.as_chunks();
        if !rest.is_empty() {
            return Err(SudokuBountyError::InvalidVerifyingKey.into());
        }
        Ok(Self {
            minus_alpha,
            beta,
            minus_gamma,
            minus_delta,
            constant,
            inputs,
        })
    }
}

/// Checks a proof for these public inputs, big-endian scalars, in the steps of
/// spec 15.11: `InvalidVerifyingKey` if the key is for another number of inputs,
/// `InvalidProofLength`, `InvalidProofPoint`, then `InvalidProof` if the proof
/// does not hold.
#[inline(never)]
pub fn verify(key: &VerifyingKey<'_>, inputs: &[[u8; SCALAR_LEN]], proof: &[u8]) -> ProgramResult {
    if inputs.len() != key.inputs.len() {
        return Err(SudokuBountyError::InvalidVerifyingKey.into());
    }

    let (a, b, c) = split_proof(proof).ok_or(SudokuBountyError::InvalidProofLength)?;
    // All three flags first: decompression costs more than the rest together.
    if [a.first(), b.first(), c.first()]
        .into_iter()
        .flatten()
        .any(|byte| byte & INFINITY_FLAG != 0)
    {
        return Err(SudokuBountyError::InvalidProofPoint.into());
    }
    let a = curve::decompress_g1(a).ok_or(SudokuBountyError::InvalidProofPoint)?;
    let b = curve::decompress_g2(b).ok_or(SudokuBountyError::InvalidProofPoint)?;
    let c = curve::decompress_g1(c).ok_or(SudokuBountyError::InvalidProofPoint)?;

    let mut folded = *key.constant;
    for (scalar, point) in inputs.iter().zip(key.inputs) {
        folded = curve::multiply_g1(scalar, point)
            .and_then(|term| curve::add_g1(&folded, &term))
            .ok_or(SudokuBountyError::InvalidVerifyingKey)?;
    }

    let product = curve::pairing_product(
        &[a, *key.minus_alpha, folded, c],
        &[b, *key.beta, *key.minus_gamma, *key.minus_delta],
    )
    .ok_or(SudokuBountyError::InvalidVerifyingKey)?;
    if product == GT_ONE {
        Ok(())
    } else {
        Err(SudokuBountyError::InvalidProof.into())
    }
}

type SplitProof<'a> = (
    &'a [u8; G1_COMPRESSED_LEN],
    &'a [u8; G2_COMPRESSED_LEN],
    &'a [u8; G1_COMPRESSED_LEN],
);

/// A, B and C, or `None` unless the proof has exactly [`PROOF_LEN`] bytes.
fn split_proof(proof: &[u8]) -> Option<SplitProof<'_>> {
    let (a, rest) = proof.split_first_chunk()?;
    let (b, c) = rest.split_first_chunk()?;
    Some((a, b, c.try_into().ok()?))
}
