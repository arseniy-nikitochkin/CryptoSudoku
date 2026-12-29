//! The admission method (plan 2.5, spec 7.2 "Mode-aware"): what decides who wins and when. Phase 1
//! ships one, commit-reveal (mode 0). This module holds the pure rules: the phase from the clock
//! and the deadlines (5.4), and the solver's and creator's next action. Nothing here reads the
//! chain.

use crate::accounts::MODE_COMMIT_REVEAL;
use crate::schedule::REVEAL_GAP;
use crate::types::{
    BountyAccount, BountyPhase, CreatorAction, SolverAction, SolverOutcome, SubmissionAccount,
    SubmissionState,
};

/// One admission method. Phase 1 has [`CommitReveal`] only; a later mode adds another
/// implementation without touching this one.
pub(crate) trait AdmissionMethod: Sync {
    /// The `mode` value it handles.
    fn mode(&self) -> u8;
    /// The phase at `now`.
    fn phase(&self, bounty: &BountyAccount, now: i64) -> BountyPhase;
    /// Whether the winners list can no longer change, so the refund and the close may run.
    fn winners_final(&self, bounty: &BountyAccount, now: i64) -> bool;
    /// The solver's result so far.
    fn solver_outcome(
        &self,
        bounty: &BountyAccount,
        submission: Option<&SubmissionAccount>,
        now: i64,
    ) -> SolverOutcome;
    /// The solver's next action; `submission` is `None` when the solver has none.
    fn solver_action(
        &self,
        bounty: &BountyAccount,
        submission: Option<&SubmissionAccount>,
        now: i64,
    ) -> SolverAction;
    /// The creator's next action.
    fn creator_action(&self, bounty: &BountyAccount, now: i64) -> CreatorAction;
}

/// The method for a mode, or `None` for one this SDK does not know.
pub(crate) fn admission_for(mode: u8) -> Option<&'static dyn AdmissionMethod> {
    (mode == CommitReveal.mode()).then_some(&CommitReveal as &dyn AdmissionMethod)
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
    let unwon = usize::from(bounty.max_winners).saturating_sub(bounty.winners.len());
    u64::try_from(unwon)
        .unwrap_or(0)
        .saturating_mul(bounty.prize_per_winner)
}

/// Winners not paid yet.
pub(crate) fn unpaid_winners(bounty: &BountyAccount) -> u8 {
    u8::try_from(bounty.winners.len())
        .unwrap_or(u8::MAX)
        .saturating_sub(bounty.claimed)
}

/// The commit-reveal admission method (mode 0).
pub(crate) struct CommitReveal;

impl AdmissionMethod for CommitReveal {
    fn mode(&self) -> u8 {
        MODE_COMMIT_REVEAL
    }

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
        submission: Option<&SubmissionAccount>,
        now: i64,
    ) -> SolverOutcome {
        let Some(submission) = submission.filter(|s| belongs_to(bounty, s)) else {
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

    fn solver_action(
        &self,
        bounty: &BountyAccount,
        submission: Option<&SubmissionAccount>,
        now: i64,
    ) -> SolverAction {
        let opens_at = bounty.commit_deadline.saturating_add(REVEAL_GAP);
        let Some(submission) = submission else {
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
        if !self.winners_final(bounty, now) {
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
}
