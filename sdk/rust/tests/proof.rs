//! Proof mode in the Rust SDK (spec 7.5, 15.2, 15.10, 15.13), against the real program of the
//! devnet build in LiteSVM, with the real token programs and the real prover of scheme 1.

#![allow(dead_code, clippy::result_large_err)]

mod world;

#[path = "flows/check.rs"]
mod check;
#[path = "flows/scene.rs"]
mod scene;

#[path = "proof/create.rs"]
mod create;
#[path = "proof/landing.rs"]
mod landing;
#[path = "proof/plonk.rs"]
mod plonk;
#[path = "proof/provers.rs"]
mod provers;
#[path = "proof/reads.rs"]
mod reads;
#[path = "proof/refusals.rs"]
mod refusals;
#[path = "proof/solve.rs"]
mod solve;
#[path = "proof/support.rs"]
mod support;
#[path = "proof/upload_landing.rs"]
mod upload_landing;
#[path = "proof/upload_states.rs"]
mod upload_states;
#[path = "proof/upload_support.rs"]
mod upload_support;
#[path = "proof/upload_wins.rs"]
mod upload_wins;
