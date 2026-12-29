//! Fixtures shared by the SDK tests that run against the real program in LiteSVM.
//!
//! Everything here is written from `docs/spec.md`: the account layouts of 5.1, the seeds of 5.1,
//! the commitment of 5.5, the token programs' own byte layouts and the fees of the runtime. None
//! of it calls the SDK except to build the client under test, so that a mistake in the SDK cannot
//! hide in the fixtures.

#![allow(dead_code, unused_imports, clippy::result_large_err)]

pub mod accounts;
pub mod boards;
pub mod chain;
pub mod ledger;
pub mod mints;
pub mod raw;
pub mod recording;

pub use accounts::*;
pub use boards::*;
pub use chain::*;
pub use ledger::*;
pub use mints::*;
pub use raw::*;
pub use recording::*;
