//! The admission methods (plan 2.5, spec 7.2 "Mode-aware"): what decides who wins and when.
//! Commit-reveal is mode 0, proof mode mode 1 (spec 7.5, 15.10). This module holds the pure rules:
//! the phase from the clock and the deadlines (5.4), and the solver's and creator's next action.
//! Nothing here reads the chain.

use crate::accounts::won_this_instance;
use crate::schedule::REVEAL_GAP;
use crate::types::{
    AdmissionMode, BountyAccount, BountyPhase, CreatorAction, SolverAction, SolverOutcome,
    SubmissionAccount, SubmissionState, WinnerRecordAccount,
};

/// What a solver holds at a bounty's addresses: their Submission and their winner record, each of
/// this instance of the bounty or of an earlier one.
#[derive(Clone, Copy, Default)]
pub(crate) struct Holdings<'a> {
    pub submission: Option<&'a SubmissionAccount>,
    pub record: Option<&'a WinnerRecordAccount>,
}

/// One admission method: [`CommitReveal`] or [`Proof`]. A later mode adds another implementation
/// without touching these.
pub(crate) trait AdmissionMethod: Sync {
    /// The phase at `now`.
    fn phase(&self, bounty: &BountyAccount, now: i64) -> BountyPhase;
    /// Whether the winners list can no longer change, so the refund and the close may run.
    fn winners_final(&self, bounty: &BountyAccount, now: i64) -> bool;
    /// The solver's result so far.
    fn solver_outcome(&self, bounty: &BountyAccount, held: Holdings<'_>, now: i64)
        -> SolverOutcome;
    /// The solver's next action.
    fn solver_action(&self, bounty: &BountyAccount, held: Holdings<'_>, now: i64) -> SolverAction;
    /// The creator's next action.
    fn creator_action(&self, bounty: &BountyAccount, now: i64) -> CreatorAction;
}

/// The method of a bounty's mode. `decode_bounty` refuses every mode this SDK does not know.
pub(crate) fn admission_for(mode: AdmissionMode) -> &'static dyn AdmissionMethod {
    match mode {
        AdmissionMode::CommitReveal => &CommitReveal,
        AdmissionMode::Proof => &Proof,
    }
}

/// Whether `seq` is in the winners list.
pub(crate) fn is_winner(bounty: &BountyAccount, seq: u32) -> bool {
    bounty.winners.contains(&seq)
}

/// Whether a submission with `seq` could still enter the winners list (spec 5.3 `reveal`).
pub(crate) fn can_still_win(bounty: &BountyAccount, seq: u32) -> bool {
    bounty.winners.len() < usize::from(bounty.max_winners)
        || bounty.winners.last().is_some_and(|highest| seq < *highest)
}

/// Whether the submission belongs to this instance of the bounty (`bounty_created_slot`).
pub(crate) fn belongs_to(bounty: &BountyAccount, submission: &SubmissionAccount) -> bool {
    submission.bounty_created_slot == bounty.created_slot
}

/// What a refund returns now.
pub(crate) fn refundable(bounty: &BountyAccount) -> u64 {
    if bounty.refunded {
        return 0;
    }
    let unwon = bounty.max_winners.saturating_sub(bounty.winner_count);
    u64::from(unwon).saturating_mul(bounty.prize_per_winner)
}

/// Winners not paid yet.
pub(crate) fn unpaid_winners(bounty: &BountyAccount) -> u8 {
    bounty.winner_count.saturating_sub(bounty.claimed)
}

/// Whether a proof-mode bounty takes proofs now: before the expiry, with a slot free, and not
/// refunded (spec 15.10, the checks of `submit_proof_*` before the proof).
pub(crate) fn proof_open(bounty: &BountyAccount, now: i64) -> bool {
    now < bounty.reveal_deadline && bounty.winner_count < bounty.max_winners && !bounty.refunded
}

/// The creator's next action in either mode: the rule of `close_bounty_*` is the same (15.10).
fn creator_action(bounty: &BountyAccount, winners_final: bool) -> CreatorAction {
    if !winners_final {
        return CreatorAction::Wait {
            until: bounty.reveal_deadline,
        };
    }
    let unpaid = unpaid_winners(bounty);
    let refund = refundable(bounty);
    if unpaid > 0 && refund == 0 {
        CreatorAction::PayWinners { unpaid }
    } else {
        CreatorAction::Close {
            refund,
            closes_accounts: unpaid == 0,
        }
    }
}

/// The commit-reveal admission method (mode 0).
pub(crate) struct CommitReveal;

impl AdmissionMethod for CommitReveal {
    fn phase(&self, bounty: &BountyAccount, now: i64) -> BountyPhase {
        let all_paid = usize::from(bounty.claimed) == bounty.winners.len();
        if bounty.claimed == bounty.max_winners
            || (now >= bounty.reveal_deadline && bounty.refunded && all_paid)
        {
            BountyPhase::Closed
        } else if now < bounty.commit_deadline {
            BountyPhase::Commit
        } else if now < bounty.commit_deadline.saturating_add(REVEAL_GAP) {
            BountyPhase::Gap
        } else if now < bounty.reveal_deadline {
            BountyPhase::Reveal
        } else {
            BountyPhase::Settlement
        }
    }

    fn winners_final(&self, bounty: &BountyAccount, now: i64) -> bool {
        now >= bounty.reveal_deadline || bounty.claimed == bounty.max_winners
    }

    fn solver_outcome(
        &self,
        bounty: &BountyAccount,
        held: Holdings<'_>,
        now: i64,
    ) -> SolverOutcome {
        let Some(submission) = held.submission.filter(|s| belongs_to(bounty, s)) else {
            return SolverOutcome::None;
        };
        if submission.state == SubmissionState::Verified {
            return if is_winner(bounty, submission.seq) {
                SolverOutcome::WonUnpaid
            } else {
                SolverOutcome::NotAWinner
            };
        }
        let over = now >= bounty.reveal_deadline
            || bounty.refunded
            || !can_still_win(bounty, submission.seq);
        if over && now >= bounty.commit_deadline {
            SolverOutcome::Missed
        } else {
            SolverOutcome::Pending
        }
    }

    fn solver_action(&self, bounty: &BountyAccount, held: Holdings<'_>, now: i64) -> SolverAction {
        let opens_at = bounty.commit_deadline.saturating_add(REVEAL_GAP);
        let Some(submission) = held.submission else {
            return if now < bounty.commit_deadline {
                SolverAction::Commit {
                    closes_at: bounty.commit_deadline,
                }
            } else {
                SolverAction::Nothing
            };
        };
        if !belongs_to(bounty, submission) {
            return SolverAction::RecoverRent;
        }
        if submission.state == SubmissionState::Committed {
            let reveal_open = now >= opens_at && now < bounty.reveal_deadline && !bounty.refunded;
            return if reveal_open {
                if can_still_win(bounty, submission.seq) {
                    SolverAction::Reveal {
                        closes_at: bounty.reveal_deadline,
                        also_claims: submission.seq < u32::from(bounty.max_winners),
                    }
                } else {
                    SolverAction::RecoverRent
                }
            } else if now < opens_at {
                SolverAction::WaitForReveal {
                    opens_at,
                    commit_again_until: (now < bounty.commit_deadline)
                        .then_some(bounty.commit_deadline),
                }
            } else {
                SolverAction::RecoverRent
            };
        }
        if is_winner(bounty, submission.seq) {
            if submission.seq < u32::from(bounty.max_winners) || now >= bounty.reveal_deadline {
                SolverAction::Claim
            } else {
                SolverAction::WaitForClaim {
                    opens_at: bounty.reveal_deadline,
                }
            }
        } else {
            SolverAction::RecoverRent
        }
    }

    fn creator_action(&self, bounty: &BountyAccount, now: i64) -> CreatorAction {
        creator_action(bounty, self.winners_final(bounty, now))
    }
}

/// The proof-mode admission method (mode 1, spec 7.5 "Status", 15.10). A verified proof takes the
/// next free slot and is paid at once, so `winner_count` and `claimed` rise together, and one close
/// refunds and closes. `reveal_deadline` is the expiry.
pub(crate) struct Proof;

impl AdmissionMethod for Proof {
    fn phase(&self, bounty: &BountyAccount, now: i64) -> BountyPhase {
        // All N won, or the unwon prizes went back: nothing more can be won or returned.
        if bounty.winner_count >= bounty.max_winners || bounty.refunded {
            BountyPhase::Closed
        } else if now < bounty.reveal_deadline {
            BountyPhase::Open
        } else {
            BountyPhase::Settlement
        }
    }

    fn winners_final(&self, bounty: &BountyAccount, now: i64) -> bool {
        now >= bounty.reveal_deadline || bounty.claimed == bounty.max_winners
    }

    fn solver_outcome(
        &self,
        bounty: &BountyAccount,
        held: Holdings<'_>,
        _now: i64,
    ) -> SolverOutcome {
        if held.record.is_some_and(|r| won_this_instance(bounty, r)) {
            SolverOutcome::WonPaid
        } else {
            SolverOutcome::None
        }
    }

    fn solver_action(&self, bounty: &BountyAccount, held: Holdings<'_>, now: i64) -> SolverAction {
        if held.record.is_some_and(|r| won_this_instance(bounty, r)) {
            return SolverAction::Nothing;
        }
        if proof_open(bounty, now) {
            return SolverAction::Solve {
                closes_at: bounty.reveal_deadline,
            };
        }
        // What is left at the bounty's addresses belongs to an earlier instance: a proof-mode
        // bounty takes no commit, and the record of this one was handled above.
        let stale_submission = held.submission.is_some_and(|s| !belongs_to(bounty, s));
        if stale_submission || held.record.is_some() {
            SolverAction::RecoverRent
        } else {
            SolverAction::Nothing
        }
    }

    fn creator_action(&self, bounty: &BountyAccount, now: i64) -> CreatorAction {
        creator_action(bounty, self.winners_final(bounty, now))
    }
}
