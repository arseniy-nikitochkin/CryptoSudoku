//! Constants of spec 5.2. Times are in seconds.

/// Bound on `max_winners` and on the winners list.
pub const MAX_WINNERS: usize = 32;

/// `commit_deadline` is at least this far after creation.
pub const MIN_COMMIT_WINDOW: i64 = 60;

/// Reveals open this long after `commit_deadline`.
pub const REVEAL_GAP: i64 = 60;

/// Reveals stay open at least this long: one hour.
pub const MIN_REVEAL_WINDOW: i64 = 3_600;

/// In proof mode, `reveal_deadline` is at least this far after creation: one hour.
pub const MIN_PROOF_WINDOW: i64 = 3_600;

/// `reveal_deadline` is at most this far after creation: 365 days.
pub const MAX_SCHEDULE: i64 = 31_536_000;
