//! Status, listings, winner records and `recover_rent` in proof mode (spec 7.5 "Status",
//! "Winner records", "Listings").

use solana_address::Address;
use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::scene::*;
use crate::support::*;
use crate::world::*;

fn sorted(mut v: Vec<Address>) -> Vec<Address> {
    v.sort();
    v
}

fn addresses(list: &[BountyStatus]) -> Vec<Address> {
    sorted(list.iter().map(|s| s.account.address).collect())
}

// ---------------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------------

#[test]
fn an_open_bounty_nobody_has_won_has_a_scheme_an_expiry_and_no_commits_or_winners() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(2, 1);
    let a = s.solver("a");
    let st = a.client.status(&created.bounty).unwrap();
    assert_eq!(st.phase, BountyPhase::Open);
    assert_eq!(st.account.mode, AdmissionMode::Proof);
    assert_eq!(st.account.scheme, Some(SCHEME));
    assert_eq!(st.account.expires_at(), Some(EXPIRY));
    assert_eq!(
        st.deadlines,
        Deadlines {
            commit_deadline: 0,
            reveal_opens: 0,
            reveal_deadline: EXPIRY
        }
    );
    assert_eq!(st.account.commit_deadline, 0);
    assert_eq!(st.account.commit_count, 0);
    assert!(st.account.winners.is_empty(), "no list of sequence numbers");
    assert_eq!((st.account.winner_count, st.account.claimed), (0, 0));
    assert_eq!(st.unpaid_winners, 0);
    assert!(!st.winners_final);
    assert_eq!(st.refundable, 2 * SOL_PRIZE, "the prizes nobody has won");
    assert_eq!(st.creator_action, CreatorAction::Wait { until: EXPIRY });
    let side = st.solver.expect("the caller's side");
    assert_eq!(side.solver, a.address());
    assert_eq!(side.outcome, SolverOutcome::None);
    assert_eq!(side.next_action, SolverAction::Solve { closes_at: EXPIRY });
    assert!(side.winner_record.is_none() && side.submission.is_none());
    assert_eq!(side.solution_stored, None);
    // A commit-reveal bounty has no scheme and no expiry.
    let cr = s.create(1, 2);
    let st = a.client.status(&cr.bounty).unwrap();
    assert_eq!(
        (st.account.mode, st.account.scheme, st.account.expires_at()),
        (AdmissionMode::CommitReveal, None, None)
    );
}

#[test]
fn the_status_has_no_list_of_sequence_numbers_once_winners_exist() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(3, 1);
    let (a, _) = s.real_solver("a");
    let (b, _) = s.real_solver("b");
    s.win(&a, &created.bounty, &solution(2));
    s.win(&b, &created.bounty, &solution(2));
    let st = s.client.status(&created.bounty).unwrap();
    assert!(
        st.account.winners.is_empty(),
        "proof mode has no winners list, not a list of zeros: {:?}",
        st.account.winners
    );
    assert_eq!(st.account.winner_count, 2);
    assert_eq!(st.account.claimed, 2);
    assert_eq!(st.unpaid_winners, 0, "every winner is paid at once");
    assert_eq!(st.account.commit_count, 0);
    assert_eq!(st.phase, BountyPhase::Open, "one slot is free");
    // The listing is the same.
    let listed = s.client.list_bounties(&BountyFilter::default()).unwrap();
    assert!(listed[0].account.winners.is_empty());
    assert_eq!(listed[0].account.winner_count, 2);
}

#[test]
fn the_solvers_side_before_and_after_winning() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(2, 1);
    let bounty = created.bounty;
    let (a, _) = s.real_solver("a");
    let bystander = s.solver("bystander");
    s.win(&a, &bounty, &solution(2));
    let st = a.client.status(&bounty).unwrap();
    let side = st.solver.unwrap();
    assert_eq!(side.outcome, SolverOutcome::WonPaid);
    assert_eq!(side.next_action, SolverAction::Nothing);
    let record = side.winner_record.expect("the winner record");
    assert_eq!(record.address, winner_pda(&bounty, &a.address()).0);
    assert_eq!((record.bounty, record.solver), (bounty, a.address()));
    assert_eq!(record.bounty_created_slot, st.account.created_slot);
    assert_eq!(record.lamports, s.w.rent(WINNER_RECORD_LEN));
    assert!(side.submission.is_none());
    // Another wallet's side is its own, read through the options.
    let named = bystander
        .client
        .status_with(
            &bounty,
            &StatusOptions {
                solver: Some(a.address()),
                ..StatusOptions::default()
            },
        )
        .unwrap();
    assert_eq!(named.solver.unwrap().outcome, SolverOutcome::WonPaid);
    let own = bystander.client.status(&bounty).unwrap().solver.unwrap();
    assert_eq!(own.outcome, SolverOutcome::None);
    assert_eq!(own.next_action, SolverAction::Solve { closes_at: EXPIRY });
    // A client that is not connected sees the bounty and no side.
    let reader = s.w.builder().build().unwrap();
    let st = reader.status(&bounty).unwrap();
    assert!(st.solver.is_none());
    let st = reader
        .status_with(
            &bounty,
            &StatusOptions {
                solver: Some(a.address()),
                ..StatusOptions::default()
            },
        )
        .unwrap();
    assert_eq!(st.solver.unwrap().outcome, SolverOutcome::WonPaid);
}

#[test]
fn all_n_won_is_closed_final_and_closable_at_once_and_nobody_else_has_anything_to_do() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let (a, _) = s.real_solver("a");
    let late = s.solver("late");
    s.win(&a, &created.bounty, &solution(2));
    let st = late.client.status(&created.bounty).unwrap();
    assert_eq!(st.phase, BountyPhase::Closed);
    assert!(st.winners_final);
    assert_eq!(
        st.creator_action,
        CreatorAction::Close {
            refund: 0,
            closes_accounts: true
        }
    );
    let side = st.solver.unwrap();
    assert_eq!(side.outcome, SolverOutcome::None);
    assert_eq!(side.next_action, SolverAction::Nothing);
}

#[test]
fn the_second_before_the_expiry_is_open_and_at_the_expiry_it_is_settlement_with_prizes_to_return() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(3, 1);
    let (a, _) = s.real_solver("a");
    s.win(&a, &created.bounty, &solution(2));
    s.w.warp_to(EXPIRY - 1);
    let st = a.client.status(&created.bounty).unwrap();
    assert_eq!(st.phase, BountyPhase::Open);
    assert!(!st.winners_final);
    assert_eq!(st.now, EXPIRY - 1);
    s.w.warp_to(EXPIRY);
    let st = s.client.status(&created.bounty).unwrap();
    assert_eq!(st.phase, BountyPhase::Settlement);
    assert!(st.winners_final);
    assert_eq!(st.refundable, 2 * SOL_PRIZE);
    assert_eq!(
        st.creator_action,
        CreatorAction::Close {
            refund: 2 * SOL_PRIZE,
            closes_accounts: true
        }
    );
    // A wallet that has not won has nothing left to do; the winner has nothing either.
    let other = s.solver("other");
    let side = other
        .client
        .status(&created.bounty)
        .unwrap()
        .solver
        .unwrap();
    assert_eq!(side.next_action, SolverAction::Nothing);
    let won = a.client.status(&created.bounty).unwrap().solver.unwrap();
    assert_eq!(
        (won.outcome, won.next_action),
        (SolverOutcome::WonPaid, SolverAction::Nothing)
    );
}

#[test]
fn a_leftover_record_of_an_earlier_instance_is_no_win_and_the_wallet_may_solve() {
    let s = Scene::devnet(Asset::Sol);
    let first = s.create_proof(1, 1);
    let (a, _) = s.real_solver("a");
    s.win(&a, &first.bounty, &solution(2));
    s.client.close_bounty(&first.bounty).unwrap();
    s.w.warp_to(NOW + 50);
    let second = s.create_proof(1, 1);
    let st = a.client.status(&second.bounty).unwrap();
    let side = st.solver.unwrap();
    assert_eq!(side.outcome, SolverOutcome::None);
    assert_eq!(
        side.next_action,
        SolverAction::Solve {
            closes_at: NOW + 50 + EXPIRES_IN as i64
        }
    );
    let record = side.winner_record.expect("the leftover record is shown");
    assert_ne!(record.bounty_created_slot, st.account.created_slot);
}

#[test]
fn a_status_at_the_close_of_a_bounty_is_not_found() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let (a, _) = s.real_solver("a");
    s.win(&a, &created.bounty, &solution(2));
    s.client.close_bounty(&created.bounty).unwrap();
    match err_of(s.client.status(&created.bounty)) {
        Error::InvalidAccount(e) => assert_eq!(e.reason, AccountReason::NotFound),
        other => panic!("expected InvalidAccount(NotFound), got {other:?}"),
    }
}

#[test]
fn the_status_of_a_token_bounty_in_proof_mode_has_its_mint() {
    let s = Scene::devnet(Asset::Token2022Extensions);
    let created = s.create_proof(1, 1);
    let st = s.client.status(&created.bounty).unwrap();
    assert_eq!(st.account.asset, AssetKind::Token2022);
    assert_eq!(st.account.mint, s.mint);
    assert!(st.mint.is_some());
}

// ---------------------------------------------------------------------------------------------
// Winner records
// ---------------------------------------------------------------------------------------------

#[test]
fn winner_records_by_bounty_are_the_winners_of_the_current_instance() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(3, 1);
    let bounty = created.bounty;
    assert!(s
        .client
        .list_winner_records(&WinnerRecordFilter::Bounty(bounty))
        .unwrap()
        .is_empty());
    let (a, _) = s.real_solver("a");
    let (b, _) = s.real_solver("b");
    s.win(&a, &bounty, &solution(2));
    s.win(&b, &bounty, &solution(2));
    let listed = s
        .client
        .list_winner_records(&WinnerRecordFilter::Bounty(bounty))
        .unwrap();
    let mut solvers: Vec<Address> = listed.iter().map(|l| l.record.solver).collect();
    solvers.sort();
    assert_eq!(solvers, sorted(vec![a.address(), b.address()]));
    for listing in &listed {
        assert!(!listing.recoverable, "the bounty exists");
        assert_eq!(listing.record.bounty, bounty);
        assert_eq!(
            listing.record.address,
            winner_pda(&bounty, &listing.record.solver).0
        );
        assert_eq!(listing.record.lamports, s.w.rent(WINNER_RECORD_LEN));
    }
}

#[test]
fn winner_records_by_bounty_leave_out_a_record_of_an_earlier_instance() {
    let s = Scene::devnet(Asset::Sol);
    let first = s.create_proof(1, 1);
    let (a, _) = s.real_solver("a");
    let (b, _) = s.real_solver("b");
    s.win(&a, &first.bounty, &solution(2));
    s.client.close_bounty(&first.bounty).unwrap();
    s.w.warp_to(NOW + 50);
    let second = s.create_proof(2, 1);
    assert_eq!(second.bounty, first.bounty);
    s.win(&b, &second.bounty, &solution(2));
    let listed = s
        .client
        .list_winner_records(&WinnerRecordFilter::Bounty(second.bounty))
        .unwrap();
    assert_eq!(listed.len(), 1, "{listed:?}");
    assert_eq!(listed[0].record.solver, b.address());
}

#[test]
fn winner_records_by_solver_are_those_whose_bounty_instance_is_gone() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let (a, _) = s.real_solver("a");
    s.win(&a, &created.bounty, &solution(2));
    let by_solver = WinnerRecordFilter::Solver(a.address());
    let reader = s.w.builder().build().unwrap();
    assert!(
        reader.list_winner_records(&by_solver).unwrap().is_empty(),
        "none while the bounty exists"
    );
    s.client.close_bounty(&created.bounty).unwrap();
    let listed = reader.list_winner_records(&by_solver).unwrap();
    assert_eq!(listed.len(), 1);
    assert!(listed[0].recoverable);
    assert_eq!(listed[0].record.bounty, created.bounty);
    // A record of an earlier instance is recoverable while a new bounty holds the address.
    s.w.warp_to(NOW + 50);
    let again = s.create_proof(1, 1);
    assert_eq!(again.bounty, created.bounty);
    let listed = reader.list_winner_records(&by_solver).unwrap();
    assert_eq!(listed.len(), 1, "the new instance does not hide it");
    assert!(listed[0].recoverable);
    // Another solver has none.
    let nobody = s.w.party("nobody", 0).address;
    assert!(reader
        .list_winner_records(&WinnerRecordFilter::Solver(nobody))
        .unwrap()
        .is_empty());
}

#[test]
fn winner_records_by_bounty_need_a_proof_mode_bounty_that_exists() {
    let s = Scene::devnet(Asset::Sol);
    let cr = s.create(1, 2);
    let gone = bounty_pda(&s.creator.address, 77).0;
    for bounty in [cr.bounty, gone] {
        assert!(
            s.client
                .list_winner_records(&WinnerRecordFilter::Bounty(bounty))
                .is_err(),
            "{bounty}"
        );
    }
    invalid_account(
        s.client
            .list_winner_records(&WinnerRecordFilter::Bounty(gone))
            .map(|_| ()),
        AccountReason::NotFound,
    );
    invalid_account(
        s.client
            .list_winner_records(&WinnerRecordFilter::Bounty(cr.bounty))
            .map(|_| ()),
        AccountReason::UnsupportedMode(0),
    );
}

// ---------------------------------------------------------------------------------------------
// recover_rent
// ---------------------------------------------------------------------------------------------

#[test]
fn a_record_of_a_live_bounty_is_refused_and_stays() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(2, 1);
    let (a, _) = s.real_solver("a");
    s.win(&a, &created.bounty, &solution(2));
    let sent = s.sent();
    invalid_state(
        a.client.recover_rent(&created.bounty),
        StateReason::NotRecoverable,
    );
    assert_eq!(s.sent(), sent, "nothing was sent");
    assert!(s.record(&created.bounty, &a.address()).is_some());
    // Also at the expiry, while the bounty is not closed: the record keeps the wallet from winning.
    s.w.warp_to(EXPIRY + 10);
    invalid_state(
        a.client.recover_rent(&created.bounty),
        StateReason::NotRecoverable,
    );
    assert_eq!(s.sent(), sent);
}

#[test]
fn a_wallet_with_neither_a_submission_nor_a_record_is_told_so() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let nobody = s.solver("nobody");
    let sent = s.sent();
    invalid_state(
        nobody.client.recover_rent(&created.bounty),
        StateReason::NoSubmission,
    );
    assert_eq!(s.sent(), sent);
}

#[test]
fn a_record_of_an_earlier_instance_is_recovered_while_the_new_bounty_is_live() {
    let s = Scene::devnet(Asset::Sol);
    let first = s.create_proof(1, 1);
    let (a, _) = s.real_solver("a");
    s.win(&a, &first.bounty, &solution(2));
    s.client.close_bounty(&first.bounty).unwrap();
    s.w.warp_to(NOW + 50);
    let second = s.create_proof(1, 1);
    let got = a.client.recover_rent(&second.bounty).unwrap();
    assert_eq!(got.account, RentAccount::WinnerRecord);
    assert_eq!(got.rent_returned, s.w.rent(WINNER_RECORD_LEN));
    assert!(s.record(&second.bounty, &a.address()).is_none());
    assert!(s.w.exists(&second.bounty), "the live bounty is untouched");
}

#[test]
fn a_leftover_record_does_not_stop_its_wallet_from_winning_the_new_instance() {
    let s = Scene::devnet(Asset::Sol);
    let first = s.create_proof(1, 1);
    let (a, _) = s.real_solver("a");
    s.win(&a, &first.bounty, &solution(2));
    s.client.close_bounty(&first.bounty).unwrap();
    s.w.warp_to(NOW + 50);
    let second = s.create_proof(1, 1);
    let won = s.win(&a, &second.bounty, &solution(2));
    assert_eq!(won.outcome, ProofOutcome::Won);
    // After the second win the record is of the second instance, and is kept until it is closed.
    invalid_state(
        a.client.recover_rent(&second.bounty),
        StateReason::NotRecoverable,
    );
}

#[test]
fn a_submission_and_a_record_at_one_address_are_closed_one_call_after_the_other() {
    // A proof-mode bounty at an address, won by `a`, then closed; the same address is made again as
    // a commit-reveal bounty, and `a` commits on it.
    let s = Scene::devnet(Asset::Sol);
    let first = s.create_proof(1, 1);
    let (a, _) = s.real_solver("a");
    s.win(&a, &first.bounty, &solution(2));
    s.client.close_bounty(&first.bounty).unwrap();
    s.w.warp_to(NOW + 50);
    let second = s.create(1, 1);
    assert_eq!(second.bounty, first.bounty);
    a.client.commit(&second.bounty, &solution(2)).unwrap();
    assert!(s.w.has_submission(&second.bounty, &a.address()));
    // While the commit can still be revealed only the record of the earlier instance can go.
    let got = a.client.recover_rent(&second.bounty).unwrap();
    assert_eq!(
        got.account,
        RentAccount::WinnerRecord,
        "the Submission is still live"
    );
    assert!(s.w.has_submission(&second.bounty, &a.address()));
    // The commit-reveal bounty is over: first the Submission, then, there being no record, nothing.
    s.w.warp_to(RD + 100);
    let got = a.client.recover_rent(&second.bounty).unwrap();
    assert_eq!(got.account, RentAccount::Submission);
    assert!(!s.w.has_submission(&second.bounty, &a.address()));
}

#[test]
fn a_submission_comes_first_when_both_can_be_closed() {
    let s = Scene::devnet(Asset::Sol);
    let first = s.create_proof(1, 1);
    let (a, _) = s.real_solver("a");
    s.win(&a, &first.bounty, &solution(2));
    s.client.close_bounty(&first.bounty).unwrap();
    s.w.warp_to(NOW + 50);
    let second = s.create(1, 1);
    a.client.commit(&second.bounty, &solution(2)).unwrap();
    s.w.warp_to(RD + 100);
    let one = a.client.recover_rent(&second.bounty).unwrap();
    assert_eq!(one.account, RentAccount::Submission, "the Submission first");
    assert!(s.record(&second.bounty, &a.address()).is_some());
    let two = a.client.recover_rent(&second.bounty).unwrap();
    assert_eq!(
        two.account,
        RentAccount::WinnerRecord,
        "the next call, the record"
    );
    assert!(s.record(&second.bounty, &a.address()).is_none());
}

// ---------------------------------------------------------------------------------------------
// Listings
// ---------------------------------------------------------------------------------------------

struct Shelf {
    s: Scene,
    c1: Address,
    p1: Address,
    p2: Address,
    p3: Address,
    winner: Solver,
    committer: Solver,
}

fn shelf() -> Shelf {
    let s = Scene::devnet(Asset::Sol);
    let c1 = s.create(1, 1).bounty;
    let p1 = s.create_proof(2, 2).bounty;
    let p2 = s.create_proof(1, 3).bounty;
    let p3 = s
        .client
        .create_bounty(CreateBounty {
            board: puzzle(2),
            prize: s.prize(),
            winners: 1,
            schedule: Schedule::ProofAbsolute {
                scheme: 2,
                expires_at: NOW + 3_700,
            },
            id: Some(4),
        })
        .unwrap()
        .bounty;
    let (winner, _) = s.real_solver("winner");
    s.win(&winner, &p2, &solution(2));
    let committer = s.solver("committer");
    committer.client.commit(&c1, &solution(2)).unwrap();
    Shelf {
        s,
        c1,
        p1,
        p2,
        p3,
        winner,
        committer,
    }
}

fn list(sh: &Shelf, filter: BountyFilter) -> Vec<Address> {
    addresses(&sh.s.client.list_bounties(&filter).unwrap())
}

#[test]
fn list_bounties_lists_both_modes_and_filters_by_mode() {
    let sh = shelf();
    let all = sorted(vec![sh.c1, sh.p1, sh.p2, sh.p3]);
    assert_eq!(list(&sh, BountyFilter::default()), all);
    assert_eq!(
        list(
            &sh,
            BountyFilter {
                mode: Some(AdmissionMode::Proof),
                ..Default::default()
            }
        ),
        sorted(vec![sh.p1, sh.p2, sh.p3])
    );
    assert_eq!(
        list(
            &sh,
            BountyFilter {
                mode: Some(AdmissionMode::CommitReveal),
                ..Default::default()
            }
        ),
        vec![sh.c1]
    );
    let listed = sh.s.client.list_bounties(&BountyFilter::default()).unwrap();
    for st in &listed {
        let is_proof = st.account.address != sh.c1;
        assert_eq!(st.account.mode == AdmissionMode::Proof, is_proof);
        assert_eq!(st.account.scheme.is_some(), is_proof);
        assert_eq!(
            st.account.scheme,
            if st.account.address == sh.p3 {
                Some(2)
            } else if is_proof {
                Some(1)
            } else {
                None
            }
        );
    }
}

#[test]
fn list_bounties_filters_by_phase_across_the_modes() {
    let sh = shelf();
    sh.s.w.warp_to(NOW + 3_700);
    let phase = |phases: Vec<BountyPhase>| {
        list(
            &sh,
            BountyFilter {
                phases,
                ..Default::default()
            },
        )
    };
    // c1 is in its reveal phase, p1 is open, p2 has all its winners, p3 has expired.
    assert_eq!(phase(vec![BountyPhase::Open]), vec![sh.p1]);
    assert_eq!(phase(vec![BountyPhase::Reveal]), vec![sh.c1]);
    assert_eq!(phase(vec![BountyPhase::Closed]), vec![sh.p2]);
    assert_eq!(phase(vec![BountyPhase::Settlement]), vec![sh.p3]);
    assert_eq!(
        phase(vec![BountyPhase::Commit, BountyPhase::Gap]),
        Vec::<Address>::new()
    );
    assert_eq!(
        phase(vec![BountyPhase::Open, BountyPhase::Commit]),
        vec![sh.p1],
        "a solver can enter these two phases only"
    );
    assert_eq!(
        phase(vec![BountyPhase::Open, BountyPhase::Settlement]),
        sorted(vec![sh.p1, sh.p3])
    );
    // At the start, p1 and p3 are open and c1 takes commits.
    sh.s.w.set_clock(sh.s.w.slot(), NOW);
    assert_eq!(phase(vec![BountyPhase::Open]), sorted(vec![sh.p1, sh.p3]));
    assert_eq!(phase(vec![BountyPhase::Commit]), vec![sh.c1]);
}

#[test]
fn list_bounties_filters_by_creator_asset_and_board_size_in_both_modes() {
    let sh = shelf();
    let other = sh.s.w.party("other creator", 100 * SOL);
    let client = sh.s.w.client(&other);
    client
        .create_bounty(CreateBounty {
            board: puzzle(3),
            prize: Prize::Sol {
                per_winner: SOL_PRIZE,
            },
            winners: 1,
            schedule: proof_schedule(SCHEME),
            id: Some(1),
        })
        .unwrap();
    let all = list(&sh, BountyFilter::default());
    assert_eq!(all.len(), 5);
    assert_eq!(
        list(
            &sh,
            BountyFilter {
                creator: Some(sh.s.creator.address),
                ..Default::default()
            }
        ),
        sorted(vec![sh.c1, sh.p1, sh.p2, sh.p3])
    );
    let theirs = list(
        &sh,
        BountyFilter {
            creator: Some(other.address),
            ..Default::default()
        },
    );
    assert_eq!(theirs, vec![bounty_pda(&other.address, 1).0]);
    assert_eq!(
        list(
            &sh,
            BountyFilter {
                box_side: Some(3),
                mode: Some(AdmissionMode::Proof),
                ..Default::default()
            }
        ),
        theirs
    );
    assert_eq!(
        list(
            &sh,
            BountyFilter {
                asset: Some(AssetKind::SplToken),
                ..Default::default()
            }
        ),
        Vec::<Address>::new()
    );
}

#[test]
fn list_bounties_by_solver_finds_a_submission_or_a_winner_record() {
    let sh = shelf();
    let by = |solver: Address, mode: Option<AdmissionMode>| {
        list(
            &sh,
            BountyFilter {
                solver: Some(solver),
                mode,
                ..Default::default()
            },
        )
    };
    assert_eq!(by(sh.winner.address(), None), vec![sh.p2]);
    assert_eq!(by(sh.committer.address(), None), vec![sh.c1]);
    // The mode filter skips the kind of account the other mode has.
    assert_eq!(
        by(sh.winner.address(), Some(AdmissionMode::Proof)),
        vec![sh.p2]
    );
    assert!(by(sh.winner.address(), Some(AdmissionMode::CommitReveal)).is_empty());
    assert_eq!(
        by(sh.committer.address(), Some(AdmissionMode::CommitReveal)),
        vec![sh.c1]
    );
    assert!(by(sh.committer.address(), Some(AdmissionMode::Proof)).is_empty());
    // A wallet with a Submission on one bounty and a record on another has both.
    let (both, _) = sh.s.real_solver("both");
    sh.s.win(&both, &sh.p1, &solution(2));
    both.client.commit(&sh.c1, &solution(2)).unwrap();
    assert_eq!(by(both.address(), None), sorted(vec![sh.c1, sh.p1]));
    let nobody = sh.s.w.party("nobody", 0).address;
    assert!(by(nobody, None).is_empty());
}

#[test]
fn a_client_without_a_prover_lists_every_bounty_and_so_does_one_with_a_prover() {
    let sh = shelf();
    let plain = sh.s.w.builder().build().unwrap();
    let with = sh.s.w.builder().prover(Probe::real()).build().unwrap();
    let a = addresses(&plain.list_bounties(&BountyFilter::default()).unwrap());
    let b = addresses(&with.list_bounties(&BountyFilter::default()).unwrap());
    assert_eq!(a, b);
    assert_eq!(
        a.len(),
        4,
        "the bounty of scheme 2, which this SDK cannot prove, is listed"
    );
}

#[test]
fn a_bounty_of_an_unknown_scheme_is_listed_and_read_and_a_mode_nobody_knows_is_left_out() {
    let sh = shelf();
    let unknown = sh.s.forge_proof(40, 9_999, 1, 0, EXPIRY);
    let mut spec = BountySpec::sol(sh.s.creator.address, 41, 2, givens(2));
    spec.mode = 2;
    sh.s.w.put_bounty(&spec, 0);
    let mut spec = BountySpec::sol(sh.s.creator.address, 42, 2, givens(2));
    spec.mode = 255;
    sh.s.w.put_bounty(&spec, 0);
    let listed = sh.s.client.list_bounties(&BountyFilter::default()).unwrap();
    assert_eq!(
        addresses(&listed),
        sorted(vec![sh.c1, sh.p1, sh.p2, sh.p3, unknown]),
        "only the mode-2 and mode-255 accounts are left out"
    );
    let found = listed
        .iter()
        .find(|l| l.account.address == unknown)
        .unwrap();
    assert_eq!(found.account.mode, AdmissionMode::Proof);
    assert_eq!(found.account.scheme, Some(9_999));
    assert_eq!(
        sh.s.client.status(&unknown).unwrap().account.scheme,
        Some(9_999)
    );
    // Its filters work as for the others.
    assert_eq!(
        list(
            &sh,
            BountyFilter {
                mode: Some(AdmissionMode::Proof),
                ..Default::default()
            }
        ),
        sorted(vec![sh.p1, sh.p2, sh.p3, unknown])
    );
}

#[test]
fn a_listing_carries_no_solver_side() {
    let sh = shelf();
    for st in sh.s.client.list_bounties(&BountyFilter::default()).unwrap() {
        assert!(st.solver.is_none());
    }
}
