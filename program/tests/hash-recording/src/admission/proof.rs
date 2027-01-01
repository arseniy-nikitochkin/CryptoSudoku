//! The parent of the verifier's source files, as in the program.

/// Bytes of a scalar, as in the program's `admission::proof`.
pub const SCALAR_LEN: usize = 32;

/// The most public inputs of any board size, as in the program's
/// `admission::proof`.
pub const MAX_INPUTS: usize = 32usize.div_ceil(31) + MAX_CELLS.div_ceil(31);

/// The most cells of a board (16 x 16), as in the program's `state`.
const MAX_CELLS: usize = 256;

// The program's own files, the same ones. `proof.rs` is the module file of
// `admission::proof`, so the paths are relative to `src/admission/`.
#[path = "../../../../src/admission/proof/curve.rs"]
pub mod curve;
#[path = "../../../../src/admission/proof/plonk.rs"]
pub mod plonk;
#[path = "../../../../src/admission/proof/scalar.rs"]
pub mod scalar;
// The STARK verifier itself, recorded by the hasher.
#[path = "../../../../src/admission/proof/stark.rs"]
pub mod stark;
// The same text with its private items public (see `build.rs`).
include!(concat!(env!("OUT_DIR"), "/stark_exposed.rs"));
