//! The Groth16 verifier over BLS12-381 (spec 15.11).
//!
//! It checks `e(A, B) * e(-alpha, beta) * e(X, -gamma) * e(C, -delta) = 1`,
//! where `X` is the key's constant point plus each public input times its
//! point. Points are big-endian in the encoding of the Zcash specification: the
//! proof's compressed, the key's not.
//!
//! What the runtime's syscalls check themselves (`solana-bls12-381-syscall`
//! 0.1.1): decompression refuses a coordinate that is not below the field's
//! prime, a missing compression flag, a point off its curve and a point outside
//! its subgroup, but accepts the point at infinity. Multiplication and pairing
//! check curve and subgroup of every point they are given. Addition checks only
//! the curve; here it adds points of the key and results of multiplications.

use pinocchio::{error::ProgramError, ProgramResult};

use super::SCALAR_LEN;
use crate::error::SudokuBountyError;

const G1_COMPRESSED_LEN: usize = 48;
const G2_COMPRESSED_LEN: usize = 96;
const G1_LEN: usize = 96;
const G2_LEN: usize = 192;
const GT_LEN: usize = 576;

/// A in G1, B in G2 and C in G1, compressed: 192 bytes.
pub const PROOF_LEN: usize = G1_COMPRESSED_LEN + G2_COMPRESSED_LEN + G1_COMPRESSED_LEN;

/// The bit of a point's first byte that marks the point at infinity.
const INFINITY_FLAG: u8 = 0x40;

/// 1 in the pairing's target group, as the syscall writes it.
const GT_ONE: [u8; GT_LEN] = {
    let mut one = [0; GT_LEN];
    one[GT_LEN - 1] = 1;
    one
};

type G1 = [u8; G1_LEN];
type G2 = [u8; G2_LEN];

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

/// The curve operations as syscalls. `None` means that an input was refused.
#[cfg(target_os = "solana")]
mod curve {
    use pinocchio::syscalls::{sol_curve_decompress, sol_curve_group_op, sol_curve_pairing_map};
    use solana_define_syscall::curve_constants::{
        BLS12_381_BE, BLS12_381_G1_BE, BLS12_381_G2_BE, GROUP_OP_ADD, GROUP_OP_MUL,
    };

    use super::{G1, G1_COMPRESSED_LEN, G2, G2_COMPRESSED_LEN, GT_LEN};
    use crate::admission::proof::SCALAR_LEN;

    /// What every syscall below returns on success.
    const SUCCESS: u64 = 0;

    pub fn decompress_g1(point: &[u8; G1_COMPRESSED_LEN]) -> Option<G1> {
        let mut result = [0; _];
        // SAFETY: for this curve id the syscall reads 48 bytes at `point` and
        // writes 96 at `result`, the sizes of the two arrays.
        let status =
            unsafe { sol_curve_decompress(BLS12_381_G1_BE, point.as_ptr(), result.as_mut_ptr()) };
        (status == SUCCESS).then_some(result)
    }

    pub fn decompress_g2(point: &[u8; G2_COMPRESSED_LEN]) -> Option<G2> {
        let mut result = [0; _];
        // SAFETY: for this curve id the syscall reads 96 bytes at `point` and
        // writes 192 at `result`, the sizes of the two arrays.
        let status =
            unsafe { sol_curve_decompress(BLS12_381_G2_BE, point.as_ptr(), result.as_mut_ptr()) };
        (status == SUCCESS).then_some(result)
    }

    pub fn multiply_g1(scalar: &[u8; SCALAR_LEN], point: &G1) -> Option<G1> {
        let mut result = [0; _];
        // SAFETY: for this curve id and operation the syscall reads a scalar of
        // 32 bytes, then a point of 96, and writes a point of 96: the sizes of
        // the three arrays.
        let status = unsafe {
            sol_curve_group_op(
                BLS12_381_G1_BE,
                GROUP_OP_MUL,
                scalar.as_ptr(),
                point.as_ptr(),
                result.as_mut_ptr(),
            )
        };
        (status == SUCCESS).then_some(result)
    }

    pub fn add_g1(left: &G1, right: &G1) -> Option<G1> {
        let mut result = [0; _];
        // SAFETY: for this curve id and operation the syscall reads two points of
        // 96 bytes and writes one: the sizes of the three arrays.
        let status = unsafe {
            sol_curve_group_op(
                BLS12_381_G1_BE,
                GROUP_OP_ADD,
                left.as_ptr(),
                right.as_ptr(),
                result.as_mut_ptr(),
            )
        };
        (status == SUCCESS).then_some(result)
    }

    pub fn pairing_product<const N: usize>(g1: &[G1; N], g2: &[G2; N]) -> Option<[u8; GT_LEN]> {
        let mut result = [0; GT_LEN];
        // SAFETY: the syscall reads `N` points of 96 bytes and `N` of 192, which
        // are the sizes of `g1` and `g2` (arrays of arrays have no padding), and
        // writes 576 bytes, the size of `result`.
        let status = unsafe {
            sol_curve_pairing_map(
                BLS12_381_BE,
                N as u64,
                g1.as_ptr().cast(),
                g2.as_ptr().cast(),
                result.as_mut_ptr(),
            )
        };
        (status == SUCCESS).then_some(result)
    }
}

/// The same operations off-chain, by the crate the runtime implements the
/// syscalls with.
#[cfg(not(target_os = "solana"))]
mod curve {
    use solana_bls12_381_syscall::{
        bls12_381_g1_addition_unchecked, bls12_381_g1_decompress, bls12_381_g1_multiplication,
        bls12_381_g2_decompress, bls12_381_pairing_map, Endianness::BE, PodG1Compressed,
        PodG1Point, PodG2Compressed, PodG2Point, PodScalar, Version::V0,
    };

    use super::{G1, G1_COMPRESSED_LEN, G2, G2_COMPRESSED_LEN, GT_LEN};
    use crate::admission::proof::SCALAR_LEN;

    pub fn decompress_g1(point: &[u8; G1_COMPRESSED_LEN]) -> Option<G1> {
        bls12_381_g1_decompress(V0, &PodG1Compressed(*point), BE).map(|point| point.0)
    }

    pub fn decompress_g2(point: &[u8; G2_COMPRESSED_LEN]) -> Option<G2> {
        bls12_381_g2_decompress(V0, &PodG2Compressed(*point), BE).map(|point| point.0)
    }

    pub fn multiply_g1(scalar: &[u8; SCALAR_LEN], point: &G1) -> Option<G1> {
        bls12_381_g1_multiplication(V0, &PodG1Point(*point), &PodScalar(*scalar), BE)
            .map(|point| point.0)
    }

    pub fn add_g1(left: &G1, right: &G1) -> Option<G1> {
        bls12_381_g1_addition_unchecked(V0, &PodG1Point(*left), &PodG1Point(*right), BE)
            .map(|point| point.0)
    }

    pub fn pairing_product<const N: usize>(g1: &[G1; N], g2: &[G2; N]) -> Option<[u8; GT_LEN]> {
        bls12_381_pairing_map(V0, &g1.map(PodG1Point), &g2.map(PodG2Point), BE)
            .map(|product| product.0)
    }
}
