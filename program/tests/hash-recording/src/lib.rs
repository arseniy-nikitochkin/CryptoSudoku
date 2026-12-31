//! The program's PLONK verifier, compiled from the same source files as the
//! program (`program/src/admission/proof/{plonk,scalar,curve}.rs` and the error
//! codes), on the host, over the runtime's own BLS12-381 implementation, with a
//! hasher that records its calls. The test `plonk_hashes` compares those calls
//! with the reference verifier's.

use pinocchio::error::ProgramError;

// The program's own error codes, from the same file.
#[path = "../../../src/error.rs"]
pub mod error;

pub mod admission;

pub use solana_sha256_hasher::{take, Call};

/// Runs the verifier and returns its verdict as an error code, with every
/// hash it took, in order.
pub fn verify_recording(
    key: &[u8],
    log_size: u32,
    key_inputs: usize,
    inputs: &[[u8; 32]],
    proof: &[u8],
) -> (Result<(), u32>, Vec<Call>) {
    use admission::proof::plonk;
    take();
    let code = |e: ProgramError| match e {
        ProgramError::Custom(c) => c,
        other => panic!("not a custom error: {other:?}"),
    };
    let result = plonk::VerifyingKey::parse(key, log_size, key_inputs)
        .map_err(code)
        .and_then(|key| plonk::verify(&key, inputs, proof).map_err(code));
    (result, take())
}
