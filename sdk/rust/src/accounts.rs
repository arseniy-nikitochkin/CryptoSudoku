//! Decoding and finding the program's accounts (spec 5.1, 5.3 "Existence").
//!
//! The generated decoder checks only that enough bytes are there (spec 7.1), so this module checks
//! the rest. An account counts only when it is owned by the program, has the right size and
//! discriminator, and its `version` is 1. A Bounty must also have a `mode` this SDK knows (spec
//! 7.2 "Mode-aware"). Anything else is refused with a reason: actions return it, listings leave
//! the account out.

use solana_address::Address;
use sudoku_bounty_client::accounts::{Bounty, Submission};
use sudoku_bounty_client::SUDOKU_BOUNTY_ID;

use crate::board::Board;
use crate::error::{AccountReason, Error, InvalidAccount};
use crate::programs::{SPL_TOKEN, TOKEN_2022};
use crate::transport::AccountSnapshot;
use crate::types::{AssetKind, BountyAccount, SubmissionAccount, SubmissionState};

/// Layout version this SDK reads.
const LAYOUT_VERSION: u8 = 1;
/// The only admission mode phase 1 knows: commit-reveal.
pub(crate) const MODE_COMMIT_REVEAL: u8 = 0;
const BOUNTY_DISCRIMINATOR: u8 = 1;
const SUBMISSION_DISCRIMINATOR: u8 = 2;
const STATE_COMMITTED: u8 = 1;
const STATE_VERIFIED: u8 = 2;

/// Byte offsets the listings filter on (spec 5.1).
pub(crate) const BOUNTY_MODE_OFFSET: usize = 9;
pub(crate) const BOUNTY_CREATOR_OFFSET: usize = 12;
pub(crate) const SUBMISSION_BOUNTY_OFFSET: usize = 4;
pub(crate) const SUBMISSION_SOLVER_OFFSET: usize = 36;

pub(crate) const BOUNTY_SIZE: usize = Bounty::LEN;
pub(crate) const SUBMISSION_SIZE: usize = Submission::LEN;
pub(crate) const BOUNTY_TAG: u8 = BOUNTY_DISCRIMINATOR;
pub(crate) const SUBMISSION_TAG: u8 = SUBMISSION_DISCRIMINATOR;

/// A refused account.
pub(crate) type Decoded<T> = Result<T, InvalidAccount>;

fn refuse<T>(address: &Address, reason: AccountReason) -> Decoded<T> {
    Err(InvalidAccount {
        address: *address,
        reason,
    })
}

/// Whether the account is absent: none exists, or none of the program's.
pub(crate) fn is_absent(refused: &InvalidAccount) -> bool {
    refused.reason == AccountReason::NotFound
}

impl From<InvalidAccount> for Error {
    fn from(refused: InvalidAccount) -> Self {
        Error::InvalidAccount(Box::new(refused))
    }
}

/// The checks every account of the program passes before it is decoded: owner, discriminator,
/// size and layout version.
fn checked<'a>(
    address: &Address,
    snapshot: Option<&'a AccountSnapshot>,
    tag: u8,
    size: usize,
) -> Decoded<&'a [u8]> {
    // Existence (spec 5.3): an account not owned by the program is absent, however many lamports
    // it holds. Owned by the program but malformed is an error, never absent.
    let Some(snapshot) = snapshot.filter(|s| s.owner == SUDOKU_BOUNTY_ID) else {
        return refuse(address, AccountReason::NotFound);
    };
    let data = snapshot.data.as_slice();
    if data.first() != Some(&tag) {
        return refuse(address, AccountReason::WrongDiscriminator);
    }
    if data.len() != size {
        return refuse(address, AccountReason::WrongSize);
    }
    match data.get(1) {
        Some(&LAYOUT_VERSION) => Ok(data),
        Some(other) => refuse(address, AccountReason::UnsupportedVersion(*other)),
        None => refuse(address, AccountReason::WrongSize),
    }
}

/// Decodes a Bounty.
pub(crate) fn decode_bounty(
    address: &Address,
    snapshot: Option<&AccountSnapshot>,
) -> Decoded<BountyAccount> {
    let data = checked(address, snapshot, BOUNTY_DISCRIMINATOR, BOUNTY_SIZE)?;
    let Ok(raw) = Bounty::from_bytes(data) else {
        return refuse(address, AccountReason::WrongSize);
    };
    if raw.mode != MODE_COMMIT_REVEAL {
        return refuse(address, AccountReason::UnsupportedMode(raw.mode));
    }
    let asset = match raw.asset {
        0 => AssetKind::Sol,
        1 => AssetKind::SplToken,
        2 => AssetKind::Token2022,
        other => return refuse(address, AccountReason::UnsupportedAsset(other)),
    };
    let cells = usize::from(raw.box_side).pow(4);
    let board = (2..=4)
        .contains(&raw.box_side)
        .then(|| raw.cells.get(..cells))
        .flatten()
        .map(|cells| Board::trusted(raw.box_side, cells));
    let Some(board) = board else {
        return refuse(address, AccountReason::WrongSize);
    };
    let token = asset != AssetKind::Sol;
    Ok(BountyAccount {
        address: *address,
        asset,
        board,
        max_winners: raw.max_winners,
        claimed: raw.claimed,
        refunded: raw.refunded != 0,
        creator: raw.creator,
        mint: token.then_some(raw.mint),
        vault: token.then_some(raw.vault),
        id: raw.id,
        prize_per_winner: raw.prize_per_winner,
        created_slot: raw.created_slot,
        commit_deadline: raw.commit_deadline,
        reveal_deadline: raw.reveal_deadline,
        commit_count: raw.commit_count,
        winners: raw
            .winners
            .iter()
            .take(usize::from(raw.winners_len))
            .copied()
            .collect(),
    })
}

/// Decodes a Submission.
pub(crate) fn decode_submission(
    address: &Address,
    snapshot: Option<&AccountSnapshot>,
) -> Decoded<SubmissionAccount> {
    let data = checked(address, snapshot, SUBMISSION_DISCRIMINATOR, SUBMISSION_SIZE)?;
    let Ok(raw) = Submission::from_bytes(data) else {
        return refuse(address, AccountReason::WrongSize);
    };
    let state = match raw.state {
        STATE_COMMITTED => SubmissionState::Committed,
        STATE_VERIFIED => SubmissionState::Verified,
        other => return refuse(address, AccountReason::UnsupportedState(other)),
    };
    Ok(SubmissionAccount {
        address: *address,
        state,
        bounty: raw.bounty,
        solver: raw.solver,
        commitment: raw.commitment,
        seq: raw.seq,
        bounty_created_slot: raw.bounty_created_slot,
        lamports: snapshot.map_or(0, |s| s.lamports),
    })
}

/// The Bounty address for `(creator, id)`, and its bump.
pub(crate) fn derive_bounty(creator: &Address, id: u64) -> (Address, u8) {
    Bounty::find_pda(creator, id)
}

/// The Submission address for `(bounty, solver)`, and its bump.
pub(crate) fn derive_submission(bounty: &Address, solver: &Address) -> (Address, u8) {
    Submission::find_pda(bounty, solver)
}

/// The token program of a bounty's asset; `None` for SOL.
pub(crate) fn token_program_of(asset: AssetKind) -> Option<Address> {
    match asset {
        AssetKind::Sol => None,
        AssetKind::SplToken => Some(SPL_TOKEN),
        AssetKind::Token2022 => Some(TOKEN_2022),
    }
}

/// What the Clock sysvar says: `slot` u64 at 0 and `unix_timestamp` i64 at 32.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ClockReading {
    pub slot: u64,
    pub now: i64,
}

/// Reads the Clock sysvar from its account.
pub(crate) fn decode_clock(snapshot: Option<&AccountSnapshot>) -> Option<ClockReading> {
    let data = &snapshot?.data;
    Some(ClockReading {
        slot: u64::from_le_bytes(data.get(0..8)?.try_into().ok()?),
        now: i64::from_le_bytes(data.get(32..40)?.try_into().ok()?),
    })
}
