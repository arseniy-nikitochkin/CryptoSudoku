//! Tests of the Rust SDK that need no network and no program: the shared vectors, boards,
//! schedules, prize splits, the solution stores, `Debug`, aborting and the shape of the client.

#![allow(dead_code)]

mod world;

#[path = "offline/abort.rs"]
mod abort;
#[path = "offline/boards.rs"]
mod boards;
#[path = "offline/builder.rs"]
mod builder;
#[path = "offline/debug.rs"]
mod debug;
#[path = "offline/errors.rs"]
mod errors;
#[path = "offline/file_store.rs"]
mod file_store;
#[path = "offline/prize.rs"]
mod prize;
#[path = "offline/schedule.rs"]
mod schedule;
#[path = "offline/store_contract.rs"]
mod store_contract;
#[path = "offline/store_races.rs"]
mod store_races;
#[path = "offline/vectors.rs"]
mod vectors;
