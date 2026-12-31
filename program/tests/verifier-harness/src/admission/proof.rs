//! The parent of the verifier's source file, as in the program.

/// Bytes of a scalar, as in the program's `admission::proof`.
pub const SCALAR_LEN: usize = 32;

// The program's own verifier, the same file. `proof.rs` is the module file of
// `admission::proof`, so the path is relative to `src/admission/`.
#[path = "../../../../src/admission/proof/groth16.rs"]
pub mod groth16;
