//! Splitting a prize pool.

use crate::error::{Error, Result};

/// The most winners a bounty has.
pub(crate) const MAX_WINNERS: u8 = 32;

pub(crate) fn check_winners(winners: u8) -> Result<()> {
    if (1..=MAX_WINNERS).contains(&winners) {
        return Ok(());
    }
    Err(Error::InvalidInput {
        field: "winners",
        message: format!("winners must be a whole number from 1 to {MAX_WINNERS}."),
    })
}

/// How a total is split among the winners.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PrizeSplit {
    /// The prize of each winner, for [`Prize`](crate::Prize).
    pub per_winner: u64,
    /// What a create deposits: `per_winner` times the number of winners.
    pub deposited: u64,
    /// What does not divide evenly and stays with the creator.
    pub remainder: u64,
}

/// Splits `total` among `winners`, rounding down.
///
/// # Errors
///
/// [`Error::InvalidInput`](crate::Error::InvalidInput) when `winners` is not 1 to 32, or when a
/// winner would get nothing.
pub fn split_prize(total: u64, winners: u8) -> Result<PrizeSplit> {
    check_winners(winners)?;
    let per_winner = total / u64::from(winners);
    if per_winner == 0 {
        return Err(Error::InvalidInput {
            field: "prize",
            message: "The total prize must be at least one unit per winner.".into(),
        });
    }
    // `per_winner * winners` is at most `total`, so it cannot overflow.
    let deposited = per_winner * u64::from(winners);
    Ok(PrizeSplit {
        per_winner,
        deposited,
        remainder: total - deposited,
    })
}
