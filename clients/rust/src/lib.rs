//! Rust client of the Sudoku Bounty program: its accounts, instruction builders
//! and errors, rendered by Codama from the program's IDL. Run `pnpm generate`
//! to regenerate `src/generated`; never edit it by hand.
//!
//! Decoding an account (`from_bytes` and the `TryFrom<&AccountInfo>`
//! conversions of `Bounty` and `Submission`) checks neither the owner, the
//! discriminator, the version nor the mode. Data shorter than `LEN` is an
//! error, but bytes after `LEN` are ignored, so the caller also compares the
//! length. All of this is the caller's job.
//!
//! An instruction builder panics when a required field is not set.

// The generated mod.rs re-exports `programs::*` for the crate, which nothing uses.
#[allow(unused_imports)]
mod generated;

// The generated code refers to `crate::SUDOKU_BOUNTY_ID` and `crate::shared`.
pub use generated::programs::SUDOKU_BOUNTY_ID;
pub use generated::*;
