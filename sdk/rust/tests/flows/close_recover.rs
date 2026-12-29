//! `close_bounty` and `recover_rent`: each case in which they are allowed, and the refusals.

use solana_account::Account;
use solana_address::Address;
use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::per_asset;
use crate::scene::*;
use crate::world::*;

fn recover_deltas(
    bounty: &Address,
    solver: &Address,
    rent_s: u64,
    fee: i128,
) -> Vec<(Address, Delta)> {
    vec![
        (*solver, sol(i128::from(rent_s) - fee)),
        (submission_pda(bounty, solver).0, sol(-i128::from(rent_s))),
    ]
}

fn close_returns_everything_when_nobody_commits(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let created = s.create(3, 1);
    let bounty = created.bounty;
    let creator = s.creator.address;
    let tracked = s.track(&bounty, &[&creator]);
    w.warp_to(RD);
    let st = s.client.status(&bounty).unwrap();
    assert_eq!(st.phase, BountyPhase::Settlement);
    assert_eq!(st.refundable, asset.prize() * 3);
    assert_eq!(
        st.creator_action,
        CreatorAction::Close {
            refund: asset.prize() * 3,
            closes_accounts: true
        }
    );
    let before = w.snapshot(&tracked);
    let r = s.client.close_bounty(&bounty).unwrap();
    assert_eq!(
        (r.refunded, r.closed, r.unpaid_winners),
        (asset.prize() * 3, true, 0)
    );
    let fee = s.fee(&r.transaction);
    let expected = s.close_deltas(&bounty, &creator, fee, &before, asset.prize() * 3);
    w.assert_changes("close with a full refund", &before, &expected);
    assert!(!w.exists(&bounty));
    if asset.is_token() {
        assert!(!w.exists(&s.vault(&bounty)));
    }
}
per_asset!(
    close_without_winners,
    close_returns_everything_when_nobody_commits
);

fn close_before_the_deadline_when_every_prize_is_paid(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let created = s.create(1, 2);
    let bounty = created.bounty;
    let a = s.solver("a");
    a.client.commit(&bounty, &solution(2)).unwrap();
    w.warp_to(OPENS);
    let r = a.client.reveal(&bounty).unwrap();
    assert!(r.claimed);
    let st = s.client.status(&bounty).unwrap();
    assert!(w.unix() < RD);
    assert_eq!(st.phase, BountyPhase::Closed);
    assert!(st.winners_final);
    assert_eq!(
        st.creator_action,
        CreatorAction::Close {
            refund: 0,
            closes_accounts: true
        }
    );
    let r = s.client.close_bounty(&bounty).unwrap();
    assert_eq!((r.refunded, r.closed, r.unpaid_winners), (0, true, 0));
    assert!(!w.exists(&bounty));
}
per_asset!(
    close_when_paid,
    close_before_the_deadline_when_every_prize_is_paid
);

fn close_with_an_unpaid_winner_leaves_the_accounts(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let created = s.create(2, 3);
    let bounty = created.bounty;
    let creator = s.creator.address;
    let (a, b) = (s.solver("a"), s.solver("b"));
    // Both win; the one with the higher sequence number is not paid until the deadline, and A is
    // paid after the refund, which is zero: a single winner is unwon.
    a.client.commit(&bounty, &solution(2)).unwrap();
    b.client.commit(&bounty, &solution(2)).unwrap();
    w.warp_to(OPENS);
    a.client
        .reveal_with(
            Reveal {
                claim: false,
                ..Reveal::new(bounty)
            },
            &ActionOptions::default(),
        )
        .unwrap();
    w.warp_to(RD);
    let tracked = s.track(&bounty, &[&creator, &a.address(), &b.address()]);
    let before = w.snapshot(&tracked);
    let r = s.client.close_bounty(&bounty).unwrap();
    // One of two prizes is unwon (B did not reveal), one winner (A) is unpaid.
    assert_eq!(
        (r.refunded, r.closed, r.unpaid_winners),
        (asset.prize(), false, 1)
    );
    let fee = s.fee(&r.transaction);
    let mut expected = s.pay(&bounty, &creator, asset.prize());
    expected.push((creator, sol(-fee)));
    w.assert_changes("refund while a winner is unpaid", &before, &expected);
    assert!(
        w.exists(&bounty),
        "the Bounty stays until every winner is paid"
    );
    // Closing again does not return the prize a second time: the flag is set.
    let before = w.snapshot(&tracked);
    let again = s.client.close_bounty(&bounty);
    match again {
        Ok(r) => {
            assert_eq!((r.refunded, r.closed), (0, false));
            let fee = s.fee(&r.transaction);
            w.assert_changes("a second close", &before, &[(creator, sol(-fee))]);
        }
        Err(e) => match e {
            Error::InvalidState { .. } => {}
            other => panic!("a second close is a no-op or refused as InvalidState, got {other:?}"),
        },
    }
    // After A is paid the accounts close.
    s.client
        .claim_with(
            Claim {
                bounty,
                solver: Some(a.address()),
            },
            &ActionOptions::default(),
        )
        .unwrap();
    let r = s.client.close_bounty(&bounty).unwrap();
    assert!(r.closed);
    assert!(!w.exists(&bounty));
}
per_asset!(
    close_unpaid,
    close_with_an_unpaid_winner_leaves_the_accounts
);

fn missing_creator_account_is_created_for_a_refund(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let created = s.create(2, 4);
    let bounty = created.bounty;
    let creator = s.creator.address;
    let account = s.ata_of(&creator);
    // The creator closed their token account after the deposit.
    w.put(
        &account,
        Account {
            lamports: 0,
            data: vec![],
            owner: system_program(),
            executable: false,
            rent_epoch: 0,
        },
    );
    w.warp_to(RD);
    let tracked = s.track(&bounty, &[&creator]);
    let before = w.snapshot(&tracked);
    let r = s.client.close_bounty(&bounty).unwrap();
    assert!(r.closed);
    assert_eq!(r.refunded, asset.prize() * 2);
    let fee = s.fee(&r.transaction);
    let held = i128::from(before.balances[&bounty].0);
    let vault = s.vault(&bounty);
    let vault_rent = i128::from(before.balances[&vault].0);
    let account_rent = i128::from(w.rent(w.data(&account).len()));
    w.assert_changes(
        "close that creates the creator's token account",
        &before,
        &[
            (vault, both(-vault_rent, -i128::from(asset.prize() * 2))),
            (bounty, sol(-held)),
            (account, both(account_rent, i128::from(asset.prize() * 2))),
            (creator, sol(held + vault_rent - fee - account_rent)),
        ],
    );
}
#[test]
fn close_creates_a_missing_creator_account_spl() {
    missing_creator_account_is_created_for_a_refund(Asset::Spl)
}
#[test]
fn close_creates_a_missing_creator_account_token_2022() {
    missing_creator_account_is_created_for_a_refund(Asset::Token2022)
}
#[test]
fn close_creates_a_missing_creator_account_token_2022_with_extensions() {
    missing_creator_account_is_created_for_a_refund(Asset::Token2022Extensions)
}

fn final_close_needs_no_token_account_when_nothing_comes_back(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let created = s.create(1, 5);
    let bounty = created.bounty;
    let creator = s.creator.address;
    let a = s.solver("a");
    a.client.commit(&bounty, &solution(2)).unwrap();
    w.warp_to(OPENS);
    assert!(a.client.reveal(&bounty).unwrap().claimed);
    let account = s.ata_of(&creator);
    w.put(
        &account,
        Account {
            lamports: 0,
            data: vec![],
            owner: system_program(),
            executable: false,
            rent_epoch: 0,
        },
    );
    let sent = s.sent();
    let r = s.client.close_bounty(&bounty).unwrap();
    assert_eq!((r.refunded, r.closed), (0, true));
    assert_eq!(s.sent(), sent + 1);
    assert!(
        !w.exists(&account),
        "no token account was created for a close that returns no tokens"
    );
    assert!(!w.exists(&bounty));
}
#[test]
fn final_close_without_a_token_account_spl() {
    final_close_needs_no_token_account_when_nothing_comes_back(Asset::Spl)
}
#[test]
fn final_close_without_a_token_account_token_2022() {
    final_close_needs_no_token_account_when_nothing_comes_back(Asset::Token2022)
}

// ---- recover_rent ----

/// A bounty with `winners` winners and committed solvers `names`, in that order of sequence number.
fn committed(s: &Scene, winners: u8, id: u64, names: &[&str]) -> (Address, Vec<Solver>) {
    let created = s.create(winners, id);
    let solvers: Vec<Solver> = names.iter().map(|n| s.solver(n)).collect();
    for solver in &solvers {
        solver.client.commit(&created.bounty, &solution(2)).unwrap();
    }
    (created.bounty, solvers)
}

fn recover_checks(s: &Scene, bounty: &Address, solver: &Solver) {
    let w = &s.w;
    let rent_s = s.rent_submission();
    let tracked = s.track(bounty, &[&s.creator.address, &solver.address()]);
    let before = w.snapshot(&tracked);
    let r = solver.client.recover_rent(bounty).unwrap();
    assert_eq!(r.rent_returned, rent_s);
    let fee = s.fee(&r.transaction);
    w.assert_changes(
        "recover rent",
        &before,
        &recover_deltas(bounty, &solver.address(), rent_s, fee),
    );
    assert!(!w.has_submission(bounty, &solver.address()));
}

fn recover_is_refused_while_the_submission_can_still_be_revealed(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let (bounty, solvers) = committed(&s, 2, 6, &["a"]);
    let a = &solvers[0];
    let sent = s.sent();
    // Commit phase, the gap and the reveal phase while it can win: refused, nothing sent.
    for t in [NOW, CD, OPENS, RD - 1] {
        w.warp_to(t.max(w.unix()));
        invalid_state(a.client.recover_rent(&bounty), StateReason::NotRecoverable);
    }
    assert_eq!(s.sent(), sent, "nothing was sent");
    assert!(w.has_submission(&bounty, &a.address()));
}
per_asset!(
    recover_refused_early,
    recover_is_refused_while_the_submission_can_still_be_revealed
);

fn recover_after_the_missed_reveal(asset: Asset) {
    let s = Scene::new(asset);
    let (bounty, solvers) = committed(&s, 2, 7, &["a"]);
    s.w.warp_to(RD);
    recover_checks(&s, &bounty, &solvers[0]);
}
per_asset!(recover_missed, recover_after_the_missed_reveal);

fn recover_when_the_submission_cannot_win(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    // One prize, two solvers: A wins, so B (a higher number) cannot.
    let (bounty, solvers) = committed(&s, 1, 8, &["a", "b"]);
    let (a, b) = (&solvers[0], &solvers[1]);
    w.warp_to(OPENS);
    a.client
        .reveal_with(
            Reveal {
                claim: false,
                ..Reveal::new(bounty)
            },
            &ActionOptions::default(),
        )
        .unwrap();
    let st = b.client.status(&bounty).unwrap();
    let side = st.solver.as_ref().unwrap();
    assert_eq!(side.outcome, SolverOutcome::Missed);
    assert_eq!(side.next_action, SolverAction::RecoverRent);
    // The winner is not recoverable: it leaves only through a claim.
    invalid_state(a.client.recover_rent(&bounty), StateReason::NotRecoverable);
    recover_checks(&s, &bounty, b);
}
per_asset!(recover_cannot_win, recover_when_the_submission_cannot_win);

fn recover_a_verified_submission_that_lost_its_place(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let (bounty, solvers) = committed(&s, 1, 9, &["a", "b"]);
    let (a, b) = (&solvers[0], &solvers[1]);
    w.warp_to(OPENS);
    // B (seq 1) reveals first and holds the only place; A (seq 0) then takes it.
    b.client
        .reveal_with(
            Reveal {
                claim: false,
                ..Reveal::new(bounty)
            },
            &ActionOptions::default(),
        )
        .unwrap();
    assert_eq!(w.bounty_view(&bounty).winners, vec![1]);
    a.client
        .reveal_with(
            Reveal {
                claim: false,
                ..Reveal::new(bounty)
            },
            &ActionOptions::default(),
        )
        .unwrap();
    assert_eq!(w.bounty_view(&bounty).winners, vec![0]);
    let st = b.client.status(&bounty).unwrap();
    let side = st.solver.as_ref().unwrap();
    assert_eq!(side.outcome, SolverOutcome::NotAWinner);
    assert_eq!(side.next_action, SolverAction::RecoverRent);
    recover_checks(&s, &bounty, b);
}
per_asset!(
    recover_displaced,
    recover_a_verified_submission_that_lost_its_place
);

fn recover_after_the_bounty_is_gone(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let (bounty, solvers) = committed(&s, 2, 10, &["a"]);
    w.warp_to(RD);
    s.client.close_bounty(&bounty).unwrap();
    assert!(!w.exists(&bounty));
    recover_checks(&s, &bounty, &solvers[0]);
}
per_asset!(recover_bounty_closed, recover_after_the_bounty_is_gone);

fn recover_a_submission_of_an_earlier_bounty(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let (bounty, solvers) = committed(&s, 2, 11, &["a"]);
    let a = &solvers[0];
    w.warp_to(RD);
    s.client.close_bounty(&bounty).unwrap();
    // The same creator and id make a bounty at the same address, in a later slot.
    let again = s.create(2, 11);
    assert_eq!(again.bounty, bounty);
    let st = a.client.status(&bounty).unwrap();
    let side = st.solver.as_ref().unwrap();
    assert!(!side.belongs_to_this_bounty);
    assert_eq!(side.outcome, SolverOutcome::None);
    assert_eq!(side.next_action, SolverAction::RecoverRent);
    assert!(side.submission.is_some());
    // Reveal and claim refuse it as stale.
    invalid_state(a.client.claim(&bounty), StateReason::StaleSubmission);
    recover_checks(&s, &bounty, a);
}
per_asset!(recover_stale, recover_a_submission_of_an_earlier_bounty);

fn a_winner_is_not_recoverable(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let (bounty, solvers) = committed(&s, 1, 12, &["a", "b"]);
    let b = &solvers[1];
    w.warp_to(OPENS);
    // N is 1, B has seq 1: it wins the only place alone because A does not reveal, and is paid at
    // the deadline.
    b.client.reveal(&bounty).unwrap();
    w.warp_to(RD);
    invalid_state(b.client.recover_rent(&bounty), StateReason::NotRecoverable);
    s.client
        .claim_with(
            Claim {
                bounty,
                solver: Some(b.address()),
            },
            &ActionOptions::default(),
        )
        .unwrap();
}
per_asset!(recover_winner, a_winner_is_not_recoverable);
