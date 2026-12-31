//! Checks `e(A, B) * e(-alpha, beta) * e(X, -gamma) * e(C, -delta) = 1`, where
//! `X` is the key's constant point plus each public input times its point.
//!
//! What the syscalls check, read in `solana-bls12-381-syscall` 0.1.1:
//! decompression refuses a coordinate that is not below the field's prime, a
//! point off its curve and a point outside its subgroup, and accepts the point
//! at infinity. Multiplication and pairing check both points of every pair the
//! same way. Addition checks the curve but not the subgroup; here it adds only
//! points of the key and results of multiplications.

use pinocchio::{error::ProgramError, ProgramResult};

use crate::{INVALID_KEY, INVALID_PROOF};

const G1_COMPRESSED: usize = 48;
const G2_COMPRESSED: usize = 96;
const G1: usize = 96;
const G2: usize = 192;
const GT: usize = 576;
const SCALAR: usize = 32;

/// A, B and C, compressed.
pub const PROOF_LEN: usize = G1_COMPRESSED + G2_COMPRESSED + G1_COMPRESSED;

/// Bytes packed into one public input.
const CHUNK: usize = 31;
/// Two for the wallet, one for the givens of a 4x4 board.
const INPUTS: usize = 3;

/// The public inputs as big-endian scalars. Each chunk is read as a
/// little-endian number, so it is written reversed, behind a zero byte.
pub fn public_inputs(wallet: &[u8; 32], givens: &[u8; 16]) -> [[u8; SCALAR]; INPUTS] {
    let mut inputs = [[0; SCALAR]; INPUTS];
    let chunks = wallet.chunks(CHUNK).chain(givens.chunks(CHUNK));
    for (input, chunk) in inputs.iter_mut().zip(chunks) {
        for (to, from) in input.iter_mut().rev().zip(chunk) {
            *to = *from;
        }
    }
    inputs
}

pub fn verify(key: &[u8], inputs: &[[u8; SCALAR]], proof: &[u8; PROOF_LEN]) -> ProgramResult {
    let key_error = ProgramError::Custom(INVALID_KEY);
    let (alpha, rest) = key.split_first_chunk::<G1>().ok_or(key_error.clone())?;
    let (beta, rest) = rest.split_first_chunk::<G2>().ok_or(key_error.clone())?;
    let (gamma, rest) = rest.split_first_chunk::<G2>().ok_or(key_error.clone())?;
    let (delta, rest) = rest.split_first_chunk::<G2>().ok_or(key_error.clone())?;
    let (constant, points) = rest.split_first_chunk::<G1>().ok_or(key_error.clone())?;
    if points.len() != inputs.len() * G1 {
        return Err(key_error);
    }

    let (a, rest) = proof.split_first_chunk::<G1_COMPRESSED>().unwrap();
    let (b, c) = rest.split_first_chunk::<G2_COMPRESSED>().unwrap();
    let c: &[u8; G1_COMPRESSED] = c.try_into().unwrap();
    let a = syscalls::decompress_g1(a)?;
    let b = syscalls::decompress_g2(b)?;
    let c = syscalls::decompress_g1(c)?;

    let mut folded = *constant;
    for (scalar, point) in inputs.iter().zip(points.chunks_exact(G1)) {
        let term = syscalls::multiply_g1(scalar, point.try_into().unwrap())?;
        folded = syscalls::add_g1(&folded, &term)?;
    }

    let g1 = [a, *alpha, folded, c];
    let g2 = [b, *beta, *gamma, *delta];
    // The product is 1: big-endian, so only the last byte is set.
    let product = syscalls::pairing_product(&g1, &g2)?;
    let (last, zeros) = product.split_last().unwrap();
    if *last == 1 && zeros.iter().all(|byte| *byte == 0) {
        Ok(())
    } else {
        Err(ProgramError::Custom(INVALID_PROOF))
    }
}

#[cfg(target_os = "solana")]
mod syscalls {
    use core::mem::MaybeUninit;

    use pinocchio::{error::ProgramError, syscalls};
    use solana_define_syscall::curve_constants::{
        BLS12_381_BE, BLS12_381_G1_BE, BLS12_381_G2_BE, GROUP_OP_ADD, GROUP_OP_MUL,
    };

    use super::{G1, G1_COMPRESSED, G2, G2_COMPRESSED, GT, SCALAR};
    use crate::{INVALID_KEY, INVALID_POINT};

    /// The bit of the first byte that marks the point at infinity.
    const INFINITY_FLAG: u8 = 0x40;

    /// Runs `call` on a result buffer and returns the buffer if it reports success.
    fn output<const N: usize>(
        error: u32,
        call: impl FnOnce(*mut u8) -> u64,
    ) -> Result<[u8; N], ProgramError> {
        let mut result = MaybeUninit::<[u8; N]>::uninit();
        if call(result.as_mut_ptr().cast()) != 0 {
            return Err(ProgramError::Custom(error));
        }
        // SAFETY: every caller passes the syscall's own result size as `N`, and a
        // syscall that returns 0 has written its whole result.
        Ok(unsafe { result.assume_init() })
    }

    pub fn decompress_g1(point: &[u8; G1_COMPRESSED]) -> Result<[u8; G1], ProgramError> {
        if point[0] & INFINITY_FLAG != 0 {
            return Err(ProgramError::Custom(INVALID_POINT));
        }
        output(INVALID_POINT, |result| {
            // SAFETY: the syscall reads 48 bytes and writes 96.
            unsafe { syscalls::sol_curve_decompress(BLS12_381_G1_BE, point.as_ptr(), result) }
        })
    }

    pub fn decompress_g2(point: &[u8; G2_COMPRESSED]) -> Result<[u8; G2], ProgramError> {
        if point[0] & INFINITY_FLAG != 0 {
            return Err(ProgramError::Custom(INVALID_POINT));
        }
        output(INVALID_POINT, |result| {
            // SAFETY: the syscall reads 96 bytes and writes 192.
            unsafe { syscalls::sol_curve_decompress(BLS12_381_G2_BE, point.as_ptr(), result) }
        })
    }

    pub fn multiply_g1(scalar: &[u8; SCALAR], point: &[u8; G1]) -> Result<[u8; G1], ProgramError> {
        output(INVALID_KEY, |result| {
            // SAFETY: the syscall reads a 32-byte scalar and a 96-byte point and
            // writes 96 bytes.
            unsafe {
                syscalls::sol_curve_group_op(
                    BLS12_381_G1_BE,
                    GROUP_OP_MUL,
                    scalar.as_ptr(),
                    point.as_ptr(),
                    result,
                )
            }
        })
    }

    pub fn add_g1(left: &[u8; G1], right: &[u8; G1]) -> Result<[u8; G1], ProgramError> {
        output(INVALID_KEY, |result| {
            // SAFETY: the syscall reads two 96-byte points and writes 96 bytes.
            unsafe {
                syscalls::sol_curve_group_op(
                    BLS12_381_G1_BE,
                    GROUP_OP_ADD,
                    left.as_ptr(),
                    right.as_ptr(),
                    result,
                )
            }
        })
    }

    pub fn pairing_product<const N: usize>(
        g1: &[[u8; G1]; N],
        g2: &[[u8; G2]; N],
    ) -> Result<[u8; GT], ProgramError> {
        output(INVALID_KEY, |result| {
            // SAFETY: the syscall reads `N` 96-byte points and `N` 192-byte points,
            // which the array types guarantee, and writes 576 bytes.
            unsafe {
                syscalls::sol_curve_pairing_map(
                    BLS12_381_BE,
                    N as u64,
                    g1.as_ptr().cast(),
                    g2.as_ptr().cast(),
                    result,
                )
            }
        })
    }
}

/// The host has no syscalls: the prototype is tested as a built program.
#[cfg(not(target_os = "solana"))]
mod syscalls {
    use pinocchio::error::ProgramError;

    use super::{G1, G1_COMPRESSED, G2, G2_COMPRESSED, GT, SCALAR};

    const ERROR: ProgramError = ProgramError::UnsupportedSysvar;

    pub fn decompress_g1(_: &[u8; G1_COMPRESSED]) -> Result<[u8; G1], ProgramError> {
        Err(ERROR)
    }
    pub fn decompress_g2(_: &[u8; G2_COMPRESSED]) -> Result<[u8; G2], ProgramError> {
        Err(ERROR)
    }
    pub fn multiply_g1(_: &[u8; SCALAR], _: &[u8; G1]) -> Result<[u8; G1], ProgramError> {
        Err(ERROR)
    }
    pub fn add_g1(_: &[u8; G1], _: &[u8; G1]) -> Result<[u8; G1], ProgramError> {
        Err(ERROR)
    }
    pub fn pairing_product<const N: usize>(
        _: &[[u8; G1]; N],
        _: &[[u8; G2]; N],
    ) -> Result<[u8; GT], ProgramError> {
        Err(ERROR)
    }
}
