//! Whole lifecycles in LiteSVM with the clock moved across both deadlines,
//! written from `docs/spec.md` 5.3 and 5.4. A separate fee payer pays every
//! transaction fee, so the balances of creators, solvers and the bounty move
//! only by what the program transfers and every balance is asserted exactly.

mod common;

use common::*;
use solana_keypair::Keypair;

// ---------------------------------------------------------------------------
// One winner
// ---------------------------------------------------------------------------

#[test]
fn flow_one_winner_from_creation_to_close() {
    let mut w = World::new(1, 1);
    // Creation: the creator paid rent and the pool; the bounty holds both.
    assert_eq!(w.bal(&w.creator), 10 * SOL - w.r - PRIZE);
    assert_eq!(w.bounty_lamports(), w.r + PRIZE);
    let state = w.env.bounty_state(&w.bounty);
    assert_eq!(state.created_slot, SLOT);
    assert_eq!(state.commit_count, 0);

    // Commit phase.
    w.env.set_time(NOW + 100);
    w.commit(0);
    assert_eq!(w.bal(&w.solvers[0]), SOL - w.rs);
    assert_eq!(w.env.balance(&w.sub(0)), w.rs);
    assert_eq!(w.env.bounty_state(&w.bounty).commit_count, 1);

    // Commits are closed from the deadline; reveals open one gap later.
    w.env.set_time(CD);
    let sol = w.sol();
    let other = w.env.wallet(SOL);
    let c = commitment(&w.bounty, &pk(&other), &sol);
    let ix = commit_ix(
        &pk(&other),
        &w.bounty,
        &submission_pda(&w.bounty, &pk(&other)).0,
        &c,
    );
    w.env
        .send_err(&[ix], &[&other], 0, custom(code::COMMIT_CLOSED));
    w.env.set_time(CD + REVEAL_GAP - 1);
    let (reveal, claim) = (w.reveal_ix(0), w.claim_ix(0));
    w.env.send_err(
        std::slice::from_ref(&reveal),
        &[&w.solvers[0]],
        0,
        custom(code::REVEAL_NOT_OPEN),
    );

    // Reveal and claim in one transaction: seq 0 < N = 1, paid at once.
    w.env.set_time(CD + REVEAL_GAP);
    let before = w.bounty_lamports();
    w.env.send_ok(&[reveal, claim], &[&w.solvers[0]]);
    assert_eq!(w.bal(&w.solvers[0]), SOL + PRIZE, "prize, rent returned");
    assert_eq!(w.bounty_lamports(), before - PRIZE);
    assert_eq!(
        w.bounty_lamports(),
        w.r,
        "bounty holds exactly its rent deposit"
    );
    w.env.assert_gone(&w.sub(0));
    let state = w.env.bounty_state(&w.bounty);
    assert_eq!((state.claimed, state.winners.clone()), (1, vec![0]));

    // All N prizes are paid, so the creator closes before reveal_deadline.
    assert!(w.env.time() < RD);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), 10 * SOL - PRIZE);
    w.env.assert_gone(&w.bounty);
}

#[test]
fn flow_the_claim_cannot_be_sent_twice_and_the_closed_bounty_cannot_be_used() {
    let mut w = World::new(1, 1);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    w.env
        .send_ok(&[w.reveal_ix(0), w.claim_ix(0)], &[&w.solvers[0]]);
    let paid = w.bal(&w.solvers[0]);
    // The submission is gone.
    w.env.send_err(
        &[w.claim_ix(0)],
        &[],
        0,
        InstructionError::InvalidAccountOwner,
    );
    assert_eq!(w.bal(&w.solvers[0]), paid);
    // After the close nothing of the bounty is left to act on.
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    w.env.set_time(RD + 1);
    w.env.send_err(
        &[w.close_ix()],
        &[&w.creator],
        0,
        InstructionError::InvalidAccountOwner,
    );
}

// ---------------------------------------------------------------------------
// N winners, all revealed and paid before reveal_deadline
// ---------------------------------------------------------------------------

#[test]
fn flow_n_winners_are_paid_early_and_the_bounty_closes_at_once() {
    let n = 3u8;
    let mut w = World::new(n, 3);
    assert_eq!(w.bounty_lamports(), w.r + 3 * PRIZE);
    w.env.set_time(NOW + 1);
    for i in 0..3 {
        w.commit(i);
        assert_eq!(w.env.sub_state(&w.sub(i)).seq, i as u32);
    }
    w.env.set_time(REVEAL_OPENS);
    // Reveal and claim in reverse commit order; each is below N.
    for (paid, i) in [2usize, 0, 1].into_iter().enumerate() {
        let before = w.bal(&w.solvers[i]);
        w.env
            .send_ok(&[w.reveal_ix(i), w.claim_ix(i)], &[&w.solvers[i]]);
        assert_eq!(
            w.bal(&w.solvers[i]),
            before + PRIZE + w.rs,
            "prize paid, rent returned"
        );
        let remaining = 3 - (paid as u64 + 1);
        assert_eq!(w.bounty_lamports(), w.r + remaining * PRIZE);
        assert!(w.bounty_lamports() >= w.r, "never below the rent deposit");
    }
    let state = w.env.bounty_state(&w.bounty);
    assert_eq!(state.winners, vec![0, 1, 2]);
    assert_eq!(state.claimed, 3);

    assert!(w.env.time() < RD);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), 10 * SOL - 3 * PRIZE);
    w.env.assert_gone(&w.bounty);
}

#[test]
fn flow_a_nine_by_nine_bounty_runs_the_same_lifecycle() {
    let mut w = World::with_board(2, 2, 3);
    w.commit(0);
    w.commit(1);
    w.env.set_time(REVEAL_OPENS);
    w.env
        .send_ok(&[w.reveal_ix(1), w.claim_ix(1)], &[&w.solvers[1]]);
    w.env
        .send_ok(&[w.reveal_ix(0), w.claim_ix(0)], &[&w.solvers[0]]);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.solvers[0]), SOL + PRIZE);
    assert_eq!(w.bal(&w.solvers[1]), SOL + PRIZE);
    assert_eq!(w.bal(&w.creator), 10 * SOL - 2 * PRIZE);
    w.env.assert_gone(&w.bounty);
}

#[test]
fn flow_a_sixteen_by_sixteen_bounty_reveals_within_the_default_compute_budget() {
    let mut w = World::with_board(1, 1, 4);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    w.env
        .send_ok(&[w.reveal_ix(0), w.claim_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.bal(&w.solvers[0]), SOL + PRIZE);
}

// ---------------------------------------------------------------------------
// More verified submissions than N: a lower sequence number displaces
// ---------------------------------------------------------------------------

#[test]
fn flow_a_lower_sequence_number_displaces_a_higher_one() {
    let mut w = World::new(2, 5);
    w.env.set_time(NOW + 1);
    for i in 0..5 {
        w.commit(i);
    }
    w.env.set_time(REVEAL_OPENS);

    // Seq 3 and seq 2 reveal first; the list fills with them.
    w.env.send_ok(&[w.reveal_ix(3)], &[&w.solvers[3]]);
    w.env.send_ok(&[w.reveal_ix(2)], &[&w.solvers[2]]);
    assert_eq!(w.env.bounty_state(&w.bounty).winners, vec![2, 3]);
    // Neither may be paid before reveal_deadline: a lower number can still come.
    w.env
        .send_err(&[w.claim_ix(3)], &[], 0, custom(code::CLAIM_NOT_OPEN));
    w.env
        .send_err(&[w.claim_ix(2)], &[], 0, custom(code::CLAIM_NOT_OPEN));
    // Nor may the bounty close or refund yet.
    w.env.send_err(
        &[w.close_ix()],
        &[&w.creator],
        0,
        custom(code::CLOSE_NOT_ALLOWED),
    );

    // Seq 1 takes seq 3's place, then seq 0 takes seq 2's.
    w.env.send_ok(&[w.reveal_ix(1)], &[&w.solvers[1]]);
    assert_eq!(w.env.bounty_state(&w.bounty).winners, vec![1, 2]);
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.env.bounty_state(&w.bounty).winners, vec![0, 1]);
    // Reveal order earned the late revealers nothing (threat row 7).
    assert_eq!(w.env.sub_state(&w.sub(3)).state, VERIFIED);

    // Seq 4 commits late and can no longer win.
    w.env.send_err(
        &[w.reveal_ix(4)],
        &[&w.solvers[4]],
        0,
        custom(code::NOT_A_WINNER),
    );

    // The displaced are not paid.
    w.env
        .send_err(&[w.claim_ix(3)], &[], 0, custom(code::NOT_A_WINNER));
    w.env
        .send_err(&[w.claim_ix(2)], &[], 0, custom(code::NOT_A_WINNER));
    // A winner cannot close its submission: it leaves only through claim.
    w.env.send_err(
        &[w.close_sub_ix(0)],
        &[&w.solvers[0]],
        0,
        custom(code::CLOSE_NOT_ALLOWED),
    );

    // Displaced and unrevealed submissions recover their rent.
    for i in [2usize, 3, 4] {
        let before = w.bal(&w.solvers[i]);
        w.env.send_ok(&[w.close_sub_ix(i)], &[&w.solvers[i]]);
        assert_eq!(w.bal(&w.solvers[i]), before + w.rs);
        w.env.assert_gone(&w.sub(i));
    }

    // The two winners are paid before reveal_deadline, and the bounty closes.
    for i in [1usize, 0] {
        let before = w.bal(&w.solvers[i]);
        w.env.send_ok(&[w.claim_ix(i)], &[]);
        assert_eq!(w.bal(&w.solvers[i]), before + PRIZE + w.rs);
    }
    assert_eq!(w.bounty_lamports(), w.r);
    assert!(w.env.time() < RD);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), 10 * SOL - 2 * PRIZE);
    w.env.assert_gone(&w.bounty);
}

#[test]
fn flow_junk_commits_take_low_numbers_but_the_honest_winner_is_paid() {
    // Threat row 6. Three junk commits, one honest solver at seq 3, N = 1.
    let mut w = World::new(1, 4);
    for i in 0..3 {
        let junk = [i as u8 + 1; 32];
        let kp = Keypair::try_from(&w.solvers[i].to_bytes()[..]).unwrap();
        w.env.commit(&kp, &w.bounty, &junk);
    }
    w.commit(3);
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(3)], &[&w.solvers[3]]);
    // Junk never verifies, so nothing outranks the honest solver.
    for i in 0..3 {
        w.env.send_err(
            &[w.reveal_ix(i)],
            &[&w.solvers[i]],
            0,
            custom(code::COMMITMENT_MISMATCH),
        );
    }
    assert_eq!(w.env.bounty_state(&w.bounty).winners, vec![3]);
    // Seq 3 is not below N = 1: it waits for reveal_deadline.
    w.env
        .send_err(&[w.claim_ix(3)], &[], 0, custom(code::CLAIM_NOT_OPEN));
    w.env.set_time(RD);
    let before = w.bal(&w.solvers[3]);
    w.env.send_ok(&[w.claim_ix(3)], &[]);
    assert_eq!(w.bal(&w.solvers[3]), before + PRIZE + w.rs);
    // The creator takes back nothing but the rent.
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), 10 * SOL - PRIZE);
    w.env.assert_gone(&w.bounty);
}

#[test]
fn flow_reveal_fails_after_a_refund_even_if_the_clock_is_inside_the_window() {
    let mut w = World::new(2, 3);
    for i in 0..3 {
        w.commit(i);
    }
    w.env.set_time(REVEAL_OPENS);
    // One winner reveals but is not paid yet, so the bounty outlives the refund.
    w.env.send_ok(&[w.reveal_ix(2)], &[&w.solvers[2]]);
    w.env.set_time(RD);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.env.bounty_state(&w.bounty).refunded, 1);
    // The clock moves back inside the reveal window.
    w.env.set_time(RD - 1);
    w.env.send_err(
        &[w.reveal_ix(0)],
        &[&w.solvers[0]],
        0,
        custom(code::REVEAL_CLOSED),
    );
}

// ---------------------------------------------------------------------------
// Fewer winners than N: refund and close
// ---------------------------------------------------------------------------

#[test]
fn flow_fewer_winners_than_n_refund_unwon_prizes_and_close_after_payment() {
    let mut w = World::new(2, 3);
    for i in 0..3 {
        w.commit(i);
    }
    w.env.set_time(REVEAL_OPENS);
    // Only seq 2 reveals. It is not below N = 2, so it waits for the deadline.
    w.env.send_ok(&[w.reveal_ix(2)], &[&w.solvers[2]]);
    w.env
        .send_err(&[w.claim_ix(2)], &[], 0, custom(code::CLAIM_NOT_OPEN));
    // Nobody may take the unwon prizes before the list is final.
    w.env.set_time(RD - 1);
    w.env.send_err(
        &[w.close_ix()],
        &[&w.creator],
        0,
        custom(code::CLOSE_NOT_ALLOWED),
    );
    assert_eq!(w.bounty_lamports(), w.r + 2 * PRIZE);
    // Reveals end at the deadline.
    w.env.set_time(RD);
    w.env.send_err(
        &[w.reveal_ix(1)],
        &[&w.solvers[1]],
        0,
        custom(code::REVEAL_CLOSED),
    );

    // Creator: refund one unwon prize; the won one stays, so the bounty stays.
    let creator_before = w.bal(&w.creator);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), creator_before + PRIZE);
    assert_eq!(w.bounty_lamports(), w.r + PRIZE);
    assert_eq!(w.env.bounty_state(&w.bounty).refunded, 1);

    // Calling it again changes nothing: the refund is paid once.
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), creator_before + PRIZE);
    assert_eq!(w.bounty_lamports(), w.r + PRIZE);

    // A third party sends the claim; the winner is paid, never the sender.
    let before = w.bal(&w.solvers[2]);
    w.env.send_ok(&[w.claim_ix(2)], &[]);
    assert_eq!(w.bal(&w.solvers[2]), before + PRIZE + w.rs);
    assert_eq!(w.bounty_lamports(), w.r);

    // Now the close takes the rent and finishes.
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), creator_before + PRIZE + w.r);
    assert_eq!(w.bal(&w.creator), 10 * SOL - PRIZE);
    w.env.assert_gone(&w.bounty);

    // The two never-revealed submissions recover their rent, bounty gone.
    for i in [0usize, 1] {
        let before = w.bal(&w.solvers[i]);
        w.env.send_ok(&[w.close_sub_ix(i)], &[&w.solvers[i]]);
        assert_eq!(w.bal(&w.solvers[i]), before + w.rs);
    }
}

#[test]
fn flow_no_winner_returns_the_whole_pool_and_the_rent() {
    let mut w = World::new(3, 1);
    w.commit(0);
    w.env.set_time(RD - 1);
    w.env.send_err(
        &[w.close_ix()],
        &[&w.creator],
        0,
        custom(code::CLOSE_NOT_ALLOWED),
    );
    w.env.set_time(RD);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), 10 * SOL, "every lamport is back");
    w.env.assert_gone(&w.bounty);
    // The committed submission is recoverable with the bounty gone.
    let before = w.bal(&w.solvers[0]);
    w.env.send_ok(&[w.close_sub_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.bal(&w.solvers[0]), before + w.rs);
}

#[test]
fn flow_the_bounty_never_falls_below_its_rent_before_the_final_close() {
    // Threat row 22, checked at every step of a mixed lifecycle.
    let mut w = World::new(3, 4);
    for i in 0..4 {
        w.commit(i);
    }
    w.env.set_time(REVEAL_OPENS);
    let mut seen = vec![w.bounty_lamports()];
    for i in [1usize, 0] {
        w.env
            .send_ok(&[w.reveal_ix(i), w.claim_ix(i)], &[&w.solvers[i]]);
        seen.push(w.bounty_lamports());
    }
    w.env.send_ok(&[w.reveal_ix(3)], &[&w.solvers[3]]);
    w.env.set_time(RD);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    seen.push(w.bounty_lamports());
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    seen.push(w.bounty_lamports());
    w.env.send_ok(&[w.claim_ix(3)], &[]);
    seen.push(w.bounty_lamports());
    assert!(seen.iter().all(|l| *l >= w.r), "balances {seen:?}");
    // The sequence: pool, one prize out, two out, refund of the one unwon
    // prize, no change on the second close, last prize out.
    assert_eq!(
        seen,
        vec![
            w.r + 3 * PRIZE, // after creation
            w.r + 2 * PRIZE, // first early claim
            w.r + PRIZE,     // second early claim
            w.r + PRIZE,     // close at the deadline: no unwon prize, winner unpaid
            w.r + PRIZE,     // second close: no change
            w.r,             // last winner paid
        ]
    );
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    w.env.assert_gone(&w.bounty);
    assert_eq!(w.bal(&w.creator), 10 * SOL - 3 * PRIZE);
}

// ---------------------------------------------------------------------------
// Winner paid by someone else's transaction
// ---------------------------------------------------------------------------

#[test]
fn flow_a_winner_is_paid_by_a_claim_from_another_wallet() {
    let mut w = World::new(1, 1);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
    let bystander = w.env.wallet(SOL);
    let solver_before = w.bal(&w.solvers[0]);

    // The bystander signs and sends a claim that names itself as payee: fails,
    // because the submission address derives from the payee.
    let sub = w.sub(0);
    let hijack = claim_ix(&pk(&bystander), &w.bounty, &sub);
    w.env
        .send_err(&[hijack], &[], 0, InstructionError::InvalidSeeds);
    assert_eq!(w.bal(&bystander), SOL);

    // The bystander sends the right claim; the prize goes to the solver.
    w.env.send_ok(&[w.claim_ix(0)], &[]);
    assert_eq!(w.bal(&w.solvers[0]), solver_before + PRIZE + w.rs);
    assert_eq!(w.bal(&bystander), SOL, "the sender gains nothing");
    w.env.assert_gone(&sub);
}

// ---------------------------------------------------------------------------
// close_submission, every case
// ---------------------------------------------------------------------------

#[test]
fn flow_close_submission_of_a_committed_submission_at_any_time() {
    let mut w = World::new(1, 1);
    w.commit(0);
    // Right away, in the commit phase: recovered, and the solver can commit again.
    let before = w.bal(&w.solvers[0]);
    w.env.send_ok(&[w.close_sub_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.bal(&w.solvers[0]), before + w.rs);
    w.env.assert_gone(&w.sub(0));
    w.commit(0);
    assert_eq!(w.env.sub_state(&w.sub(0)).seq, 1, "a new, later number");
    // Also in the reveal phase.
    w.env.set_time(REVEAL_OPENS + 5);
    w.env.send_ok(&[w.close_sub_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.bal(&w.solvers[0]), before + w.rs);
}

#[test]
fn flow_close_submission_of_a_displaced_submission_after_the_bounty_is_closed() {
    // The creator cannot close while a winner is unpaid, so a submission left
    // behind by a closed bounty is a displaced Verified one (or a Committed one).
    let mut w = World::new(1, 2);
    w.commit(0);
    w.commit(1);
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(1)], &[&w.solvers[1]]);
    w.env
        .send_ok(&[w.reveal_ix(0), w.claim_ix(0)], &[&w.solvers[0]]);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    w.env.assert_gone(&w.bounty);
    let before = w.bal(&w.solvers[1]);
    w.env.send_ok(&[w.close_sub_ix(1)], &[&w.solvers[1]]);
    assert_eq!(w.bal(&w.solvers[1]), before + w.rs);
}

#[test]
fn flow_close_submission_of_a_verified_non_winner() {
    let mut w = World::new(1, 2);
    w.commit(0);
    w.commit(1);
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(1)], &[&w.solvers[1]]);
    // Seq 1 holds the only slot for now: refused.
    w.env.send_err(
        &[w.close_sub_ix(1)],
        &[&w.solvers[1]],
        0,
        custom(code::CLOSE_NOT_ALLOWED),
    );
    // Seq 0 displaces it; now it is not a winner and may leave.
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
    let before = w.bal(&w.solvers[1]);
    w.env.send_ok(&[w.close_sub_ix(1)], &[&w.solvers[1]]);
    assert_eq!(w.bal(&w.solvers[1]), before + w.rs);
}

#[test]
fn flow_close_submission_of_a_winner_is_refused_until_it_is_claimed() {
    let mut w = World::new(1, 1);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
    for t in [REVEAL_OPENS, RD - 1, RD, RD + 5_000_000] {
        w.env.set_time(t);
        w.env.send_err(
            &[w.close_sub_ix(0)],
            &[&w.solvers[0]],
            0,
            custom(code::CLOSE_NOT_ALLOWED),
        );
    }
    // The prize is still there to claim.
    w.env.send_ok(&[w.claim_ix(0)], &[]);
    assert_eq!(w.bal(&w.solvers[0]), SOL + PRIZE);
}

#[test]
fn flow_close_submission_of_a_submission_from_an_earlier_bounty_instance() {
    let mut w = World::new(1, 1);
    w.commit(0);
    // Close the bounty after reveal_deadline and create another at the same
    // address in a later slot.
    w.env.set_time(RD);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    w.env.assert_gone(&w.bounty);
    w.env.set_slot(SLOT + 50);
    w.env.set_time(RD + 10);
    let args = CreateArgs {
        commit_deadline: RD + 1_000,
        reveal_deadline: RD + 100_000,
        ..CreateArgs::new(1)
    };
    let again = w.env.create(&w.creator, &args);
    assert_eq!(again, w.bounty);
    assert_eq!(w.env.bounty_state(&w.bounty).created_slot, SLOT + 50);

    // Verified is not needed for case 2: the instance differs. Show it for a
    // Verified leftover too by rewriting the stored state, as only a Verified
    // submission from the earlier instance could reach this case.
    let sub = w.sub(0);
    let mut acct = w.env.account(&sub).unwrap();
    acct.data[3] = VERIFIED;
    w.env.svm.set_account(sub, acct).unwrap();
    let before = w.bal(&w.solvers[0]);
    w.env.send_ok(&[w.close_sub_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.bal(&w.solvers[0]), before + w.rs);
}
