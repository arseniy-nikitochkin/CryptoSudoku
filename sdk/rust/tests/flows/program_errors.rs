//! The program's errors that a client can still run into after its own checks: the chain moved
//! between the read and the send. A hook changes the chain just before the first send.

use std::time::Duration;

use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::scene::*;
use crate::world::*;

/// Moves the chain's clock to `unix` just before the first transaction is sent.
fn move_clock_before_first_send(w: &World, unix: i64) {
    let svm = w.svm.clone();
    w.recording().set_before_send(move |_, index| {
        if index == 0 {
            let mut svm = lock(&svm);
            let mut clock = svm.get_sysvar::<solana_clock::Clock>();
            clock.unix_timestamp = unix;
            clock.slot += 1;
            svm.set_sysvar(&clock);
        }
    });
}

/// The failure landed on the chain with the program's error, and cost the fee and nothing else.
#[track_caller]
fn landed_with(
    s: &Scene,
    failed: &TransactionFailed,
    payer: &Party,
    fee_before: u64,
    expected: ProgramError,
) {
    assert_eq!(failed.program_error(), Some(expected));
    assert_eq!(failed.stage, FailureStage::Execution);
    assert!(failed.slot.is_some(), "it landed");
    let last = s.w.recording().last();
    assert_eq!(
        s.w.balance(&payer.address),
        fee_before - last.info.expected_fee(),
        "a landed error costs the fee"
    );
}

#[test]
fn a_commit_sent_as_commits_close_fails_with_commit_closed() {
    let s = Scene::new(Asset::Sol);
    let bounty = s.create(1, 1).bounty;
    let a = s.solver("a");
    move_clock_before_first_send(&s.w, CD);
    let before = s.w.balance(&a.address());
    let sent = s.sent();
    let failed = program_error(
        a.client.commit(&bounty, &solution(2)),
        ProgramError::CommitClosed,
    );
    s.w.recording().clear_before_send();
    assert_eq!(s.sent(), sent + 1, "a landed error ends the call");
    landed_with(&s, &failed, &a.p, before, ProgramError::CommitClosed);
    assert!(!s.w.has_submission(&bounty, &a.address()));
    assert_eq!(s.w.bounty_view(&bounty).commit_count, 0);
}

#[test]
fn a_reveal_sent_after_the_deadline_fails_with_reveal_closed() {
    let s = Scene::new(Asset::Sol);
    let bounty = s.create(1, 1).bounty;
    let a = s.solver("a");
    a.client.commit(&bounty, &solution(2)).unwrap();
    s.w.warp_to(OPENS);
    move_clock_before_first_send(&s.w, RD);
    let before = s.w.balance(&a.address());
    let failed = program_error(a.client.reveal(&bounty), ProgramError::RevealClosed);
    s.w.recording().clear_before_send();
    landed_with(&s, &failed, &a.p, before, ProgramError::RevealClosed);
    assert_eq!(s.w.submission_view(&bounty, &a.address()).state, COMMITTED);
}

#[test]
fn a_claim_sent_before_the_deadline_fails_with_claim_not_open() {
    let s = Scene::new(Asset::Sol);
    let bounty = s.create(1, 1).bounty;
    let (a, b) = (s.solver("a"), s.solver("b"));
    a.client.commit(&bounty, &solution(2)).unwrap();
    b.client.commit(&bounty, &solution(2)).unwrap();
    s.w.warp_to(OPENS);
    // B has sequence 1 and one prize: it is paid from the reveal deadline on.
    b.client.reveal(&bounty).unwrap();
    s.w.warp_to(RD);
    move_clock_before_first_send(&s.w, RD - 1);
    let before = s.w.balance(&s.creator.address);
    let failed = program_error(
        s.client.claim_with(
            Claim {
                bounty,
                solver: Some(b.address()),
            },
            &ActionOptions::default(),
        ),
        ProgramError::ClaimNotOpen,
    );
    s.w.recording().clear_before_send();
    landed_with(&s, &failed, &s.creator, before, ProgramError::ClaimNotOpen);
    assert_eq!(s.w.bounty_view(&bounty).claimed, 0);
}

#[test]
fn a_close_sent_early_fails_with_close_not_allowed() {
    let s = Scene::new(Asset::Sol);
    let bounty = s.create(1, 1).bounty;
    s.w.warp_to(RD);
    move_clock_before_first_send(&s.w, RD - 1);
    let before = s.w.balance(&s.creator.address);
    let failed = program_error(
        s.client.close_bounty(&bounty),
        ProgramError::CloseNotAllowed,
    );
    s.w.recording().clear_before_send();
    landed_with(
        &s,
        &failed,
        &s.creator,
        before,
        ProgramError::CloseNotAllowed,
    );
    assert!(s.w.exists(&bounty));
}

#[test]
fn a_create_whose_window_shrank_fails_with_invalid_schedule() {
    let s = Scene::new(Asset::Sol);
    let input = CreateBounty {
        schedule: Schedule::Relative {
            commit_for: Duration::from_secs(90),
            reveal_for: Duration::from_secs(3_600),
        },
        ..s.input(1, 1)
    };
    // 40 seconds pass between the read of the clock and the landing: 50 are left of the 90.
    move_clock_before_first_send(&s.w, NOW + 40);
    let before = s.w.balance(&s.creator.address);
    let failed = program_error(s.client.create_bounty(input), ProgramError::InvalidSchedule);
    s.w.recording().clear_before_send();
    landed_with(
        &s,
        &failed,
        &s.creator,
        before,
        ProgramError::InvalidSchedule,
    );
    assert!(!s.w.exists(&bounty_pda(&s.creator.address, 1).0));
}

#[test]
fn a_reveal_that_lost_a_race_with_itself_is_an_earlier_reveal() {
    // The same solver's reveal lands from another process just before this one is sent. The program
    // refuses the second with AlreadyVerified, and the call reports that an earlier reveal landed,
    // then goes on to the claim that is due.
    let s = Scene::new(Asset::Sol);
    let bounty = s.create(2, 1).bounty;
    let a = s.solver("a");
    a.client.commit(&bounty, &solution(2)).unwrap();
    s.w.warp_to(OPENS);
    {
        let (w_svm, ap) = (s.w.svm.clone(), a.p.keypair.insecure_clone());
        let ix = reveal_ix(&a.address(), &bounty, &solution(2));
        s.w.recording().set_before_send(move |_, index| {
            if index == 0 {
                let mut svm = lock(&w_svm);
                let tx = solana_transaction::Transaction::new_signed_with_payer(
                    std::slice::from_ref(&ix),
                    Some(&solana_signer::Signer::pubkey(&ap)),
                    &[&ap],
                    svm.latest_blockhash(),
                );
                svm.send_transaction(tx)
                    .expect("the other process's reveal lands");
                svm.expire_blockhash();
            }
        });
    }
    let r = a.client.reveal(&bounty).unwrap();
    s.w.recording().clear_before_send();
    assert_eq!(r.outcome, RevealOutcome::AlreadyVerified);
    assert!(r.claimed, "the claim that was due was paid: {r:?}");
    assert_eq!(r.prize, Some(SOL_PRIZE));
}
