//! The BLS12-381 operations of the verifiers, as the runtime's syscalls.
//!
//! Points are big-endian in the encoding of the Zcash specification, scalars
//! are big-endian.
//!
//! What the syscalls check themselves (`solana-bls12-381-syscall` 0.1.1):
//! decompression refuses a coordinate that is not below the field's prime, a
//! missing compression flag, a point off its curve and a point outside its
//! subgroup, but accepts the point at infinity. Multiplication and pairing
//! check curve and subgroup of every point they are given, and multiplication
//! refuses a scalar that is not below the scalar field's prime. Addition checks
//! only the curve; the verifiers add only points of a key, decompressed points
//! and results of other operations. All of them take and return the point at
//! infinity.

pub use operations::{add_g1, decompress_g1, decompress_g2, multiply_g1, pairing_product};

pub const G1_COMPRESSED_LEN: usize = 48;
pub const G2_COMPRESSED_LEN: usize = 96;
pub const G1_LEN: usize = 96;
pub const G2_LEN: usize = 192;
const GT_LEN: usize = 576;

/// The bit of a point's first byte that marks the point at infinity.
pub const INFINITY_FLAG: u8 = 0x40;

/// 1 in the pairing's target group, as the syscall writes it.
pub const GT_ONE: [u8; GT_LEN] = {
    let mut one = [0; GT_LEN];
    one[GT_LEN - 1] = 1;
    one
};

pub type G1 = [u8; G1_LEN];
pub type G2 = [u8; G2_LEN];

/// The curve operations as syscalls. `None` means that an input was refused.
#[cfg(target_os = "solana")]
mod operations {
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
mod operations {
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
