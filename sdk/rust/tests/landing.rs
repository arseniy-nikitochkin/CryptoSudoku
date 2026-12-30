//! The landing rules of spec 7.2 and the Rust bullets of 7.3, on a fake chain with a simulated
//! clock (`world`).

#[path = "landing/chain.rs"]
mod chain;
#[path = "landing/commit.rs"]
mod commit;
#[path = "landing/env.rs"]
mod env;
#[path = "landing/extreme.rs"]
mod extreme;
#[path = "landing/failed_commit_shared_entry.rs"]
mod failed_commit_shared_entry;
#[path = "landing/fees.rs"]
mod fees;
#[path = "landing/landing_tx.rs"]
mod landing_tx;
#[path = "landing/progress.rs"]
mod progress;
#[path = "landing/reads.rs"]
mod reads;
#[path = "landing/reveal.rs"]
mod reveal;
#[path = "landing/reveal_before_finalized.rs"]
mod reveal_before_finalized;
#[path = "landing/schedule.rs"]
mod schedule;
#[path = "landing/signers.rs"]
mod signers;
#[path = "landing/stored_solution_commitment.rs"]
mod stored_solution_commitment;
#[path = "landing/world.rs"]
mod world;
