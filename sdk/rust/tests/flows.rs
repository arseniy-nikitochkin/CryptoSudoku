#![allow(dead_code, clippy::result_large_err)]

mod world;

#[path = "flows/check.rs"]
mod check;
#[path = "flows/claim_skipped.rs"]
mod claim_skipped;
#[path = "flows/close_recover.rs"]
mod close_recover;
#[path = "flows/commit_again.rs"]
mod commit_again;
#[path = "flows/compute.rs"]
mod compute;
#[path = "flows/early.rs"]
mod early;
#[path = "flows/fixtures.rs"]
mod fixtures;
#[path = "flows/forms.rs"]
mod forms;
#[path = "flows/lifecycle.rs"]
mod lifecycle;
#[path = "flows/limits.rs"]
mod limits;
#[path = "flows/program_errors.rs"]
mod program_errors;
#[path = "flows/prune.rs"]
mod prune;
#[path = "flows/reads.rs"]
mod reads;
#[path = "flows/review.rs"]
mod review;
#[path = "flows/scene.rs"]
mod scene;
