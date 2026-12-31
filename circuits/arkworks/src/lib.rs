//! The first proof scheme: Statement v1 (spec 15.3) as an arkworks circuit,
//! proved with Groth16 over BLS12-381 (spec 15.12).
//!
//! `circuit` holds the statement, `groth16` the setup, the prover and the byte
//! form of proofs and verifying keys that the program reads (spec 15.11).

pub mod circuit;
pub mod groth16;
