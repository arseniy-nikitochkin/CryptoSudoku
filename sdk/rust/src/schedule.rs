//! Durations and schedules.

use std::time::Duration;

use crate::error::{Error, Result};
use crate::types::{Deadlines, Schedule};

/// `commit_deadline` is at least this far after creation (spec 5.2).
const MIN_COMMIT_WINDOW: i64 = 60;
/// Reveals stay open at least this long (spec 5.2).
const MIN_REVEAL_WINDOW: i64 = 3_600;
/// `reveal_deadline` is at most this far after creation (spec 5.2).
const MAX_SCHEDULE: i64 = 365 * 86_400;
/// The smallest `commit_for` the SDK accepts: `MIN_COMMIT_WINDOW` plus 30 seconds to land.
pub(crate) const MIN_COMMIT_FOR: i64 = MIN_COMMIT_WINDOW + 30;
/// A proof-mode bounty's expiry is at least this far after creation (spec 15.10).
pub(crate) const MIN_PROOF_WINDOW: i64 = 3_600;
/// The smallest `expires_in` the SDK accepts: `MIN_PROOF_WINDOW` plus 30 seconds to land (spec
/// 7.5).
pub(crate) const MIN_EXPIRES_IN: i64 = MIN_PROOF_WINDOW + 30;

fn invalid(message: impl Into<String>) -> Error {
    Error::InvalidSchedule(message.into())
}

/// Whole seconds of `duration`.
fn whole_seconds(name: &str, duration: Duration) -> Result<i64> {
    if duration.subsec_nanos() != 0 {
        return Err(invalid(format!(
            "{name} must be a whole number of seconds."
        )));
    }
    i64::try_from(duration.as_secs()).map_err(|_| invalid(format!("{name} is too long.")))
}

/// Reveals open this many seconds after commits close.
pub const REVEAL_GAP: i64 = 60;

/// `n` minutes.
pub const fn minutes(n: u64) -> Duration {
    Duration::from_secs(n.saturating_mul(60))
}

/// `n` hours.
pub const fn hours(n: u64) -> Duration {
    Duration::from_secs(n.saturating_mul(3_600))
}

/// `n` days.
pub const fn days(n: u64) -> Duration {
    Duration::from_secs(n.saturating_mul(86_400))
}

impl Schedule {
    /// The deadlines of a create signed when the chain's clock reads `now`.
    ///
    /// # Errors
    ///
    /// [`Error::InvalidSchedule`](crate::Error::InvalidSchedule) when they break a limit of
    /// spec 5.2, 7.2, 7.5 or 15.10. Whether the scheme is known and fits the board is checked
    /// with the board, by `create_bounty`.
    pub fn resolve(&self, now: i64) -> Result<Deadlines> {
        let (commit_deadline, reveal_deadline) = match *self {
            Self::ProofRelative { expires_in, .. } => {
                let expires_in = whole_seconds("expires_in", expires_in)?;
                if expires_in < MIN_EXPIRES_IN {
                    return Err(invalid(format!(
                        "expires_in must be at least {MIN_EXPIRES_IN} seconds: \
                         {MIN_PROOF_WINDOW} for the program plus 30 to land."
                    )));
                }
                let expiry = now
                    .checked_add(expires_in)
                    .ok_or_else(|| invalid("the schedule reaches past the end of time."))?;
                return proof_deadlines(now, expiry);
            }
            Self::ProofAbsolute { expires_at, .. } => return proof_deadlines(now, expires_at),
            Self::Relative {
                commit_for,
                reveal_for,
            } => {
                let commit_for = whole_seconds("commit_for", commit_for)?;
                let reveal_for = whole_seconds("reveal_for", reveal_for)?;
                if commit_for < MIN_COMMIT_FOR {
                    return Err(invalid(format!(
                        "commit_for must be at least {MIN_COMMIT_FOR} seconds: \
                         {MIN_COMMIT_WINDOW} for the program plus 30 to land."
                    )));
                }
                if reveal_for < MIN_REVEAL_WINDOW {
                    return Err(invalid(format!(
                        "reveal_for must be at least {MIN_REVEAL_WINDOW} seconds (1 hour)."
                    )));
                }
                let overflow = || invalid("the schedule reaches past the end of time.".to_owned());
                let commit = now.checked_add(commit_for).ok_or_else(overflow)?;
                let reveal = commit
                    .checked_add(REVEAL_GAP)
                    .and_then(|t| t.checked_add(reveal_for))
                    .ok_or_else(overflow)?;
                (commit, reveal)
            }
            Self::Absolute {
                commit_deadline,
                reveal_deadline,
            } => (commit_deadline, reveal_deadline),
        };
        if commit_deadline < now.saturating_add(MIN_COMMIT_WINDOW) {
            return Err(invalid(format!(
                "commit_deadline must be at least {MIN_COMMIT_WINDOW} seconds after the \
                 chain's clock ({now})."
            )));
        }
        let reveal_opens = commit_deadline.saturating_add(REVEAL_GAP);
        if reveal_deadline < reveal_opens.saturating_add(MIN_REVEAL_WINDOW) {
            return Err(invalid(format!(
                "reveal_deadline must be at least {} seconds after commit_deadline.",
                REVEAL_GAP + MIN_REVEAL_WINDOW
            )));
        }
        if reveal_deadline > now.saturating_add(MAX_SCHEDULE) {
            return Err(invalid(
                "reveal_deadline must be at most 365 days after the chain's clock.",
            ));
        }
        Ok(Deadlines {
            commit_deadline,
            reveal_opens,
            reveal_deadline,
        })
    }
}

/// The deadlines of a proof-mode bounty that expires at `expiry`: `commit_deadline` and
/// `reveal_opens` are 0, and `reveal_deadline` is the expiry (spec 15.10).
fn proof_deadlines(now: i64, expiry: i64) -> Result<Deadlines> {
    if expiry < now.saturating_add(MIN_PROOF_WINDOW) {
        return Err(invalid(format!(
            "the expiry must be at least {MIN_PROOF_WINDOW} seconds (1 hour) after the chain's \
             clock ({now})."
        )));
    }
    if expiry > now.saturating_add(MAX_SCHEDULE) {
        return Err(invalid(
            "the expiry must be at most 365 days after the chain's clock.",
        ));
    }
    Ok(Deadlines {
        commit_deadline: 0,
        reveal_opens: 0,
        reveal_deadline: expiry,
    })
}
