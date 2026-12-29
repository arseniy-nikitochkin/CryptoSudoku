//! A reveal whose claim cannot be paid: the reveal lands alone and the result says why. Also a
//! reveal repeated after an earlier one landed.

use solana_address::Address;
use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::per_asset;
use crate::scene::*;
use crate::world::*;

/// One bounty of two prizes, a solver committed as sequence 0, reveals open.
fn ready(asset: Asset) -> (Scene, Address, Solver) {
    let s = Scene::new(asset);
    let created = s.create(2, 1);
    let a = s.solver("a");
    a.client.commit(&created.bounty, &solution(2)).unwrap();
    s.w.warp_to(OPENS);
    (s, created.bounty, a)
}

fn reveal_alone_checks(s: &Scene, bounty: &Address, a: &Solver, skipped: ClaimSkipped) {
    let w = &s.w;
    let tracked = s.track(bounty, &[&a.address(), &s.creator.address]);
    let before = w.snapshot(&tracked);
    let sent = s.sent();
    let cap = Capture::default();
    let r = a
        .client
        .reveal_with(Reveal::new(*bounty), &cap.options())
        .unwrap();
    assert_eq!(s.sent(), sent + 1, "one transaction, the reveal");
    assert_eq!(r.outcome, RevealOutcome::Revealed);
    assert!(!r.claimed);
    assert!(r.claim_due, "the claim is still due");
    assert_eq!(r.prize, None);
    assert_eq!(r.claim_skipped, Some(skipped));
    let landed = r.transaction.as_ref().expect("the reveal landed");
    let fee = s.fee(landed);
    w.assert_changes("the reveal alone", &before, &[(a.address(), sol(-fee))]);
    let sent_tx = w.recording().last();
    assert_eq!(sent_tx.info.instructions.len(), 1, "only the reveal");
    assert_eq!(
        sent_tx.info.instructions[0].1[0], 3,
        "the reveal instruction"
    );
    assert_eq!(w.submission_view(bounty, &a.address()).state, VERIFIED);
}

/// The transaction of a reveal whose claim was left out carries no claim, so it is reported as a
/// reveal (the variant's own description: "Reveals a solution and claims its prize").
#[test]
fn a_reveal_without_its_claim_is_reported_as_a_reveal() {
    let (s, bounty, a) = ready(Asset::Spl);
    let destination = s.ata_of(&a.address());
    s.w.put_token_account(
        &destination,
        &TokenAccountSpec::associated(asset_program(Asset::Spl), s.mint.unwrap(), a.address(), 0)
            .frozen(),
    );
    let cap = Capture::default();
    let r = a
        .client
        .reveal_with(Reveal::new(bounty), &cap.options())
        .unwrap();
    assert_eq!(r.claim_skipped, Some(ClaimSkipped::DestinationFrozen));
    assert_eq!(s.w.recording().last().info.instructions.len(), 1);
    assert_eq!(cap.labels(), vec![TransactionLabel::Reveal]);
}

fn asset_program(asset: Asset) -> Address {
    asset.program().unwrap()
}

fn destination_cases(asset: Asset) {
    let program = asset.program().unwrap();
    let mint = |s: &Scene| s.mint.unwrap();
    let cases: Vec<(&str, ClaimSkipped)> = {
        let mut v = vec![
            ("frozen", ClaimSkipped::DestinationFrozen),
            ("another owner", ClaimSkipped::DestinationWrongOwner),
        ];
        if program == token_2022_program() {
            v.push(("memo required", ClaimSkipped::DestinationMemoRequired));
        }
        v
    };
    for (what, skipped) in cases {
        let (s, bounty, a) = ready(asset);
        let destination = s.ata_of(&a.address());
        let spec = {
            let base = TokenAccountSpec::associated(program, mint(&s), a.address(), 0);
            match what {
                "frozen" => base.frozen(),
                "memo required" => base.with_extension_value(ext::MEMO_TRANSFER, &[1]),
                _ => TokenAccountSpec::associated(
                    program,
                    mint(&s),
                    Address::new_from_array([9; 32]),
                    0,
                ),
            }
        };
        s.w.put_token_account(&destination, &spec);
        reveal_alone_checks(&s, &bounty, &a, skipped);
        // The prize is still there, and nothing was paid.
        assert_eq!(
            s.w.token_balance(&s.vault(&bounty)),
            asset.prize() * 2,
            "{what}"
        );
        assert_eq!(s.w.bounty_view(&bounty).claimed, 0);
        // The claim is refused for the same reason until the account is made usable, and then paid.
        let reason = match what {
            "frozen" => TokenAccountReason::Frozen,
            "memo required" => TokenAccountReason::MemoRequired,
            _ => TokenAccountReason::WrongOwner,
        };
        token_account(
            a.client.claim(&bounty),
            TokenAccountRole::Destination,
            reason,
        );
        s.w.put_token_account(
            &destination,
            &TokenAccountSpec::associated(program, mint(&s), a.address(), 0),
        );
        let r = a.client.claim(&bounty).unwrap();
        assert_eq!(r.prize, asset.prize());
        assert_eq!(s.w.token_balance(&destination), asset.prize(), "{what}");
    }
}
#[test]
fn an_unusable_destination_leaves_the_claim_due_spl_token() {
    destination_cases(Asset::Spl)
}
#[test]
fn an_unusable_destination_leaves_the_claim_due_token_2022() {
    destination_cases(Asset::Token2022)
}
#[test]
fn an_unusable_destination_leaves_the_claim_due_token_2022_with_extensions() {
    destination_cases(Asset::Token2022Extensions)
}

fn unusable_vault(asset: Asset) {
    let (s, bounty, a) = ready(asset);
    let vault = s.vault(&bounty);
    s.w.put_token_account(
        &vault,
        &TokenAccountSpec::associated(
            asset.program().unwrap(),
            s.mint.unwrap(),
            bounty,
            asset.prize() * 2,
        )
        .frozen(),
    );
    reveal_alone_checks(&s, &bounty, &a, ClaimSkipped::VaultUnusable);
}
#[test]
fn a_frozen_vault_leaves_the_claim_due_spl_token() {
    unusable_vault(Asset::Spl)
}
#[test]
fn a_frozen_vault_leaves_the_claim_due_token_2022() {
    unusable_vault(Asset::Token2022)
}

fn claim_not_requested(asset: Asset) {
    let (s, bounty, a) = ready(asset);
    let r = a
        .client
        .reveal_with(
            Reveal {
                claim: false,
                ..Reveal::new(bounty)
            },
            &ActionOptions::default(),
        )
        .unwrap();
    assert_eq!(r.claim_skipped, Some(ClaimSkipped::NotRequested));
    assert!(!r.claimed);
    assert!(r.claim_due);
    assert_eq!(s.w.bounty_view(&bounty).claimed, 0);
}
per_asset!(not_requested, claim_not_requested);

fn claim_that_fails_on_chain(asset: Asset) {
    // The destination looked fine when the SDK read it, and was frozen before the send.
    let (s, bounty, a) = ready(asset);
    let program = asset.program().unwrap();
    let mint = s.mint.unwrap();
    let destination = s.ata_of(&a.address());
    let frozen = TokenAccountSpec::associated(program, mint, a.address(), 0).frozen();
    {
        let svm = s.w.svm.clone();
        let spec = frozen.clone();
        s.w.recording().set_before_send(move |_, index| {
            if index == 0 {
                let data = spec.bytes();
                let mut svm = lock(&svm);
                let lamports = svm.minimum_balance_for_rent_exemption(data.len());
                svm.set_account(
                    destination,
                    solana_account::Account {
                        lamports,
                        data,
                        owner: spec.program,
                        executable: false,
                        rent_epoch: 0,
                    },
                )
                .unwrap();
            }
        });
    }
    let sent = s.sent();
    let cap = Capture::default();
    let r = a
        .client
        .reveal_with(Reveal::new(bounty), &cap.options())
        .unwrap();
    s.w.recording().clear_before_send();
    assert_eq!(
        s.sent(),
        sent + 2,
        "the reveal with its claim, then the reveal alone"
    );
    assert_eq!(r.outcome, RevealOutcome::Revealed);
    assert!(!r.claimed);
    assert!(r.claim_due);
    // The token program's error is not the program's.
    assert_eq!(r.claim_skipped, Some(ClaimSkipped::ClaimFailed(None)));
    let last = s.w.recording().last();
    assert_eq!(last.info.instructions.len(), 1);
    assert_eq!(s.w.submission_view(&bounty, &a.address()).state, VERIFIED);
    assert_eq!(s.w.bounty_view(&bounty).claimed, 0);
}
#[test]
fn a_claim_that_fails_on_chain_is_left_due_spl_token() {
    claim_that_fails_on_chain(Asset::Spl)
}
#[test]
fn a_claim_that_fails_on_chain_is_left_due_token_2022() {
    claim_that_fails_on_chain(Asset::Token2022)
}

fn claim_that_fails_with_a_program_error(asset: Asset) {
    // The associated account exists, so no creation is sent; its owner changes before the send,
    // and the program refuses the destination.
    let (s, bounty, a) = ready(asset);
    let program = asset.program().unwrap();
    let mint = s.mint.unwrap();
    let destination = s.ata_of(&a.address());
    s.w.put_token_account(
        &destination,
        &TokenAccountSpec::associated(program, mint, a.address(), 0),
    );
    {
        let svm = s.w.svm.clone();
        let stranger =
            TokenAccountSpec::associated(program, mint, Address::new_from_array([9; 32]), 0);
        s.w.recording().set_before_send(move |_, index| {
            if index == 0 {
                let data = stranger.bytes();
                let mut svm = lock(&svm);
                let lamports = svm.minimum_balance_for_rent_exemption(data.len());
                svm.set_account(
                    destination,
                    solana_account::Account {
                        lamports,
                        data,
                        owner: program,
                        executable: false,
                        rent_epoch: 0,
                    },
                )
                .unwrap();
            }
        });
    }
    let r = a.client.reveal(&bounty).unwrap();
    s.w.recording().clear_before_send();
    assert_eq!(r.outcome, RevealOutcome::Revealed);
    assert!(!r.claimed && r.claim_due);
    assert_eq!(
        r.claim_skipped,
        Some(ClaimSkipped::ClaimFailed(Some(
            ProgramError::DestinationNotOwned
        )))
    );
}
#[test]
fn a_claim_the_program_refuses_is_named_spl_token() {
    claim_that_fails_with_a_program_error(Asset::Spl)
}
#[test]
fn a_claim_the_program_refuses_is_named_token_2022() {
    claim_that_fails_with_a_program_error(Asset::Token2022)
}

// ---- a reveal repeated ----

fn reveal_again_after_an_earlier_reveal(asset: Asset) {
    let (s, bounty, a) = ready(asset);
    let w = &s.w;
    a.client
        .reveal_with(
            Reveal {
                claim: false,
                ..Reveal::new(bounty)
            },
            &ActionOptions::default(),
        )
        .unwrap();
    // Nothing is revealed again: the call goes on to the claim that is due.
    let tracked = s.track(&bounty, &[&a.address(), &s.creator.address]);
    let before = w.snapshot(&tracked);
    let cap = Capture::default();
    let r = a
        .client
        .reveal_with(Reveal::new(bounty), &cap.options())
        .unwrap();
    assert_eq!(r.outcome, RevealOutcome::AlreadyVerified);
    assert!(r.claimed);
    assert_eq!(r.prize, Some(asset.prize()));
    assert_eq!(r.seq, Some(0));
    assert_eq!(cap.labels(), vec![TransactionLabel::Claim]);
    let fee = s.fee(r.transaction.as_ref().unwrap());
    w.assert_changes(
        "the claim of an earlier reveal",
        &before,
        &s.claim_deltas(&bounty, &a.address(), &a.address(), fee, &before),
    );
    // Once paid, the Submission is gone: nothing is sent, and the result says so.
    let sent = s.sent();
    let r = a.client.reveal(&bounty).unwrap();
    assert_eq!(r.outcome, RevealOutcome::SubmissionClosed);
    assert!(r.transaction.is_none());
    assert_eq!(
        (r.seq, r.claimed, r.claim_due, r.prize),
        (None, false, false, None)
    );
    assert_eq!(s.sent(), sent);
}
per_asset!(reveal_again, reveal_again_after_an_earlier_reveal);

#[test]
fn a_reveal_again_whose_claim_is_not_open_sends_nothing() {
    let s = Scene::new(Asset::Sol);
    let created = s.create(1, 1);
    let bounty = created.bounty;
    let (a, b) = (s.solver("a"), s.solver("b"));
    a.client.commit(&bounty, &solution(2)).unwrap();
    b.client.commit(&bounty, &solution(2)).unwrap();
    s.w.warp_to(OPENS);
    // B has sequence 1, not below the one prize, and A does not reveal.
    let first = b.client.reveal(&bounty).unwrap();
    assert_eq!(first.claim_skipped, Some(ClaimSkipped::SeqNotBelowWinners));
    let sent = s.sent();
    let again = b.client.reveal(&bounty).unwrap();
    assert_eq!(again.outcome, RevealOutcome::AlreadyVerified);
    assert!(again.transaction.is_none());
    assert!(!again.claimed);
    assert!(again.claim_due);
    assert_eq!(again.claim_skipped, Some(ClaimSkipped::SeqNotBelowWinners));
    assert_eq!(s.sent(), sent);
}

#[test]
fn a_reveal_that_cannot_win_is_refused_and_one_that_can_is_not() {
    let s = Scene::new(Asset::Sol);
    let created = s.create(1, 1);
    let bounty = created.bounty;
    let (a, b) = (s.solver("a"), s.solver("b"));
    a.client.commit(&bounty, &solution(2)).unwrap();
    b.client.commit(&bounty, &solution(2)).unwrap();
    s.w.warp_to(OPENS);
    a.client.reveal(&bounty).unwrap();
    let sent = s.sent();
    invalid_state(b.client.reveal(&bounty), StateReason::CannotWin);
    assert_eq!(s.sent(), sent);
}

/// A solver pushed out of the winners list who reveals again: nothing is sent, nothing is due,
/// and the reason is that lower sequence numbers took every prize.
#[test]
fn a_solver_pushed_out_of_the_winners_who_reveals_again_is_told_it_is_not_a_winner() {
    let s = Scene::new(Asset::Sol);
    let bounty = s.create(1, 1).bounty;
    let (a, b) = (s.solver("a"), s.solver("b"));
    a.client.commit(&bounty, &solution(2)).unwrap();
    b.client.commit(&bounty, &solution(2)).unwrap();
    s.w.warp_to(OPENS);
    let no_claim = || Reveal {
        claim: false,
        ..Reveal::new(bounty)
    };
    // B (seq 1) holds the only place, then A (seq 0) takes it.
    b.client
        .reveal_with(no_claim(), &ActionOptions::default())
        .unwrap();
    a.client
        .reveal_with(no_claim(), &ActionOptions::default())
        .unwrap();
    assert_eq!(s.w.bounty_view(&bounty).winners, vec![0]);
    let sent = s.sent();
    let r = b.client.reveal(&bounty).unwrap();
    assert_eq!(r.outcome, RevealOutcome::AlreadyVerified);
    assert!(r.transaction.is_none());
    assert!(!r.claimed);
    assert!(!r.claim_due, "nothing is due to a solver that did not win");
    assert_eq!(r.prize, None);
    assert_eq!(r.claim_skipped, Some(ClaimSkipped::NotAWinner));
    assert_eq!(s.sent(), sent);
    // After the deadline reveals are closed, for this solver too: nothing is sent.
    s.w.warp_to(RD);
    wrong_phase(b.client.reveal(&bounty), ProgramError::RevealClosed);
    assert_eq!(s.sent(), sent);
}
