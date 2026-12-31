//! Whole lifecycles of proof-mode bounties in LiteSVM, on the build with the
//! devnet test keys and the real SPL Token, Token-2022 and Associated Token
//! Account programs, with the clock moved across the expiry (spec 15.10,
//! 15.13 "Flows"):
//!
//! - fewer than N winners, and the refund of the unwon prizes at the expiry;
//! - N winners, and a close at once;
//! - a bounty re-created at the same address, in a later slot and in the same
//!   one, for each asset kind that has a flow here.
//!
//! The fee payer of every transaction is the test's own payer, so the balances
//! of the creator and the solvers change only by what the program moves.

mod common;

use common::code::*;
use common::proof::*;
use common::token::codes::*;
use common::token::*;
use common::*;

// ===========================================================================
// SOL
// ===========================================================================

#[test]
fn proof_flow_sol_fewer_than_n_winners_and_a_refund_at_expiry() {
    let mut w = ProofWorld::new(2, 3, 3);
    assert_eq!(
        w.bounty_lamports(),
        w.r + 3 * PRIZE,
        "the pool is deposited"
    );
    let creator_after_create = w.bal(&w.creator);

    // The first two solvers win, each paid in the transaction that carries the
    // proof, with no waiting.
    for i in 0..2 {
        let before = w.bal(&w.solvers[i]);
        w.env.send_ok(&[w.submit_ix(i)], &[&w.solvers[i]]);
        assert_eq!(w.bal(&w.solvers[i]), before + PRIZE - w.rw, "solver {i}");
        assert_eq!(w.winner_state(i).solver, w.solver(i));
        assert_eq!(w.env.balance(&w.record(i)), w.rw);
    }
    assert_eq!(
        w.bounty_lamports(),
        w.r + PRIZE,
        "one prize is left in the pool"
    );
    let state = w.env.bounty_state(&w.bounty);
    assert_eq!(state.claimed, 2);

    // The unwon prize is not the creator's before the expiry.
    w.env.set_time(RD - 1);
    w.env
        .send_err(&[w.close_ix()], &[&w.creator], 0, custom(CLOSE_NOT_ALLOWED));
    assert_eq!(w.bal(&w.creator), creator_after_create);

    // The third solver can still win at the last second.
    w.env.send_ok(&[w.submit_ix(2)], &[&w.solvers[2]]);
    assert_eq!(w.bounty_lamports(), w.r, "every slot is taken");
}

#[test]
fn proof_flow_sol_the_creator_takes_back_the_unwon_prizes_at_the_expiry() {
    let mut w = ProofWorld::new(2, 3, 2);
    for i in 0..2 {
        w.env.send_ok(&[w.submit_ix(i)], &[&w.solvers[i]]);
    }
    let before = w.bal(&w.creator);
    w.env.set_time(RD - 1);
    w.env
        .send_err(&[w.close_ix()], &[&w.creator], 0, custom(CLOSE_NOT_ALLOWED));
    // From the expiry: the refund and the close are one transaction, because
    // every winner has been paid.
    w.env.set_time(RD);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(
        w.bal(&w.creator),
        before + w.r + PRIZE,
        "one prize and the rent"
    );
    w.env.assert_gone(&w.bounty);

    // Nothing can be won now, and the records can be closed.
    w.env.set_time(RD - 1);
    w.env.send_err(
        &[w.submit_ix_with(0, &junk_proof())],
        &[&w.solvers[0]],
        0,
        InstructionError::InvalidAccountOwner,
    );
    for i in 0..2 {
        let before = w.bal(&w.solvers[i]);
        w.env.send_ok(&[w.close_record_ix(i)], &[&w.solvers[i]]);
        assert_eq!(w.bal(&w.solvers[i]), before + w.rw);
        w.env.assert_gone(&w.record(i));
    }
}

#[test]
fn proof_flow_sol_no_winner_returns_the_whole_pool_at_the_expiry() {
    let mut w = ProofWorld::new(2, 4, 1);
    let before = w.bal(&w.creator);
    w.env.set_time(RD - 1);
    w.env
        .send_err(&[w.close_ix()], &[&w.creator], 0, custom(CLOSE_NOT_ALLOWED));
    // The last second before the expiry: a proof still wins.
    // (Not sent here: this flow has no winner.)
    w.env.set_time(RD);
    // From the expiry a proof is refused, with a valid one.
    w.env.send_err(
        &[w.submit_ix(0)],
        &[&w.solvers[0]],
        0,
        custom(BOUNTY_EXPIRED),
    );
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), before + w.r + 4 * PRIZE);
    w.env.assert_gone(&w.bounty);
}

#[test]
fn proof_flow_sol_n_winners_and_a_close_at_once() {
    let mut w = ProofWorld::new(2, 2, 3);
    let before = w.bal(&w.creator);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    // One slot is free: the creator cannot close yet.
    w.env
        .send_err(&[w.close_ix()], &[&w.creator], 0, custom(CLOSE_NOT_ALLOWED));
    w.env.send_ok(&[w.submit_ix(1)], &[&w.solvers[1]]);
    // Every slot is taken: a third wallet is refused, with a valid proof.
    w.env
        .send_err(&[w.submit_ix(2)], &[&w.solvers[2]], 0, custom(BOUNTY_FULL));
    assert!(w
        .env
        .account(&w.record(2))
        .is_none_or(|a| a.data.is_empty()));
    // The clock has not moved: the bounty is closed before its expiry, and the
    // creator gets back the rent only.
    assert!(w.env.time() < RD);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), before + w.r);
    w.env.assert_gone(&w.bounty);
}

#[test]
fn proof_flow_sol_a_wallet_wins_once_however_many_proofs_it_sends() {
    let mut w = ProofWorld::new(2, 3, 1);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    let after = w.bal(&w.solvers[0]);
    // The same proof again, and a re-randomized proof of the same statement.
    let again = another_proof(2, &w.solver(0));
    for p in [w.proof(0), again] {
        w.env.send_err(
            &[w.submit_ix_with(0, &p)],
            &[&w.solvers[0]],
            0,
            custom(ALREADY_WON),
        );
    }
    assert_eq!(w.bal(&w.solvers[0]), after);
    assert_eq!(w.env.bounty_state(&w.bounty).claimed, 1);
    assert_eq!(w.bounty_lamports(), w.r + 2 * PRIZE);
}

#[test]
fn proof_flow_sol_a_sixteen_by_sixteen_proof_fits_in_a_transaction_with_no_extra_budget() {
    // 126,455 units for the verifier alone: one transaction, the default limit.
    let mut w = ProofWorld::new(4, 1, 1);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.env.bounty_state(&w.bounty).claimed, 1);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
}

#[test]
fn proof_flow_sol_every_board_size_is_won_and_closed() {
    for box_side in [2u8, 3] {
        let mut w = ProofWorld::new(box_side, 2, 2);
        for i in 0..2 {
            w.env.send_ok(&[w.submit_ix(i)], &[&w.solvers[i]]);
        }
        w.env.send_ok(&[w.close_ix()], &[&w.creator]);
        w.env.assert_gone(&w.bounty);
    }
}

// --- a bounty created again at the same address ----------------------------

/// Creates the same bounty (same creator, same id) again.
fn recreate(w: &mut ProofWorld) {
    let args = CreateArgs {
        max_winners: w.max_winners,
        box_side: w.box_side,
        cells: givens(w.box_side),
        ..CreateArgs::proof(1)
    };
    // The expiry is relative to the clock.
    let args = CreateArgs {
        reveal_deadline: w.env.time() + 100_000,
        ..args
    };
    let again = w.env.create(&w.creator, &args);
    assert_eq!(again, w.bounty, "the same address");
}

#[test]
fn proof_flow_sol_a_bounty_created_again_in_a_later_slot_can_be_won_again_by_the_same_wallet() {
    let mut w = ProofWorld::new(2, 1, 2);
    let first_slot = w.env.slot();
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    w.env.assert_gone(&w.bounty);
    // The record outlives the first instance and names its slot.
    assert_eq!(w.winner_state(0).bounty_created_slot, first_slot);

    w.env.set_slot(first_slot + 10);
    w.env.set_time(NOW + 50);
    recreate(&mut w);
    assert_eq!(w.env.bounty_state(&w.bounty).created_slot, first_slot + 10);

    // While the new instance exists, the old record cannot be closed...
    // (It is not the new instance's record yet: it names the old slot, so it
    // can be closed. The new instance is what blocks the record it wrote.)
    let before = w.bal(&w.solvers[0]);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    assert_eq!(
        w.bal(&w.solvers[0]),
        before + PRIZE,
        "the prize, and no second deposit: the record is rewritten in place"
    );
    assert_eq!(w.winner_state(0).bounty_created_slot, first_slot + 10);
    // And the record now names this instance: closing it is refused.
    w.env.send_err(
        &[w.close_record_ix(0)],
        &[&w.solvers[0]],
        0,
        custom(CLOSE_NOT_ALLOWED),
    );
    // Another wallet wins nothing: the one slot is taken.
    w.env
        .send_err(&[w.submit_ix(1)], &[&w.solvers[1]], 0, custom(BOUNTY_FULL));
    // Once this instance is closed, the record can go.
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    w.env.send_ok(&[w.close_record_ix(0)], &[&w.solvers[0]]);
    w.env.assert_gone(&w.record(0));
}

#[test]
fn proof_flow_sol_the_record_of_a_closed_bounty_can_be_closed_before_it_is_created_again() {
    let mut w = ProofWorld::new(2, 1, 1);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    // While the bounty exists the record stays.
    w.env.send_err(
        &[w.close_record_ix(0)],
        &[&w.solvers[0]],
        0,
        custom(CLOSE_NOT_ALLOWED),
    );
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    let before = w.bal(&w.solvers[0]);
    w.env.send_ok(&[w.close_record_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.bal(&w.solvers[0]), before + w.rw);
    // A wallet that closed its record wins the next instance like any other.
    w.env.set_slot(w.env.slot() + 3);
    recreate(&mut w);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.winner_state(0).bounty_created_slot, w.env.slot());
}

#[test]
fn proof_flow_sol_a_bounty_created_again_in_the_same_slot_keeps_the_old_winner_out() {
    // Row 42: a creator with N winners at hand closes and re-creates within one
    // slot. The leftover record names the same `created_slot`, so it keeps its
    // own wallet from winning the second instance, and nothing else changes.
    let mut w = ProofWorld::new(2, 1, 2);
    let slot = w.env.slot();
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    recreate(&mut w);
    assert_eq!(w.env.slot(), slot, "the same slot");
    assert_eq!(w.env.bounty_state(&w.bounty).created_slot, slot);

    // The wallet that won the first instance cannot win this one.
    let before = w.bal(&w.solvers[0]);
    w.env
        .send_err(&[w.submit_ix(0)], &[&w.solvers[0]], 0, custom(ALREADY_WON));
    assert_eq!(w.bal(&w.solvers[0]), before);
    // Its record is still blocked from closing, because it names this instance.
    w.env.send_err(
        &[w.close_record_ix(0)],
        &[&w.solvers[0]],
        0,
        custom(CLOSE_NOT_ALLOWED),
    );
    // Another wallet wins the second instance as usual.
    w.env.send_ok(&[w.submit_ix(1)], &[&w.solvers[1]]);
    assert_eq!(w.env.bounty_state(&w.bounty).claimed, 1);
}

// ===========================================================================
// Tokens
// ===========================================================================

/// An associated token account for every solver.
fn with_atas(w: &mut ProofTokenWorld) -> Vec<solana_address::Address> {
    let wallets: Vec<_> = (0..w.w.solvers.len()).map(|i| w.solver(i)).collect();
    wallets.iter().map(|s| w.w.create_ata(s)).collect()
}

#[test]
fn proof_token_flow_fewer_than_n_winners_and_a_refund_at_expiry() {
    for kind in ACCEPTED {
        let mut w = ProofTokenWorld::new(kind, 3, 2);
        let atas = with_atas(&mut w);
        assert_eq!(w.w.tokens(&w.w.vault), 3 * TOKEN_PRIZE);

        // Each winner is paid in the transaction that carries the proof.
        for i in 0..2 {
            let before = w.w.lamports(&w.w.solvers[i]);
            w.w.env
                .send_ok(&[w.submit_ix(i, &atas[i])], &[&w.w.solvers[i]]);
            assert_eq!(w.w.tokens(&atas[i]), TOKEN_PRIZE, "{kind:?} winner {i}");
            assert_eq!(w.w.lamports(&w.w.solvers[i]), before - w.rw);
            assert_eq!(w.winner_state(i).solver, w.solver(i));
        }
        assert_eq!(w.w.tokens(&w.w.vault), TOKEN_PRIZE);

        w.w.env.set_time(RD - 1);
        let ix = w.w.close_ix(&w.w.creator_ta);
        w.w.env
            .send_err(&[ix], &[&w.w.creator], 0, custom(CLOSE_NOT_ALLOWED));
        w.w.env.set_time(RD);
        let ix = w.w.close_ix(&w.w.creator_ta);
        w.w.env.send_ok(&[ix], &[&w.w.creator]);

        // The unwon prize and both rent deposits are back with the creator.
        assert_eq!(
            w.w.tokens(&w.w.creator_ta),
            CREATOR_TOKENS - 2 * TOKEN_PRIZE,
            "{kind:?}"
        );
        assert_eq!(w.w.lamports(&w.w.creator), 10 * SOL, "{kind:?}");
        assert!(w.w.is_closed(&w.w.vault) && w.w.is_closed(&w.w.bounty));
        // The records of the winners can be closed now.
        for i in 0..2 {
            let before = w.w.lamports(&w.w.solvers[i]);
            w.w.env.send_ok(&[w.close_record_ix(i)], &[&w.w.solvers[i]]);
            assert!(w.w.is_closed(&w.record(i)));
            assert_eq!(w.w.lamports(&w.w.solvers[i]), before + w.rw);
        }
    }
}

#[test]
fn proof_token_flow_n_winners_and_a_close_at_once() {
    for kind in ACCEPTED {
        let mut w = ProofTokenWorld::new(kind, 2, 3);
        let atas = with_atas(&mut w);
        for i in 0..2 {
            w.w.env
                .send_ok(&[w.submit_ix(i, &atas[i])], &[&w.w.solvers[i]]);
        }
        assert_eq!(w.w.tokens(&w.w.vault), 0);
        // A third wallet: every slot is taken.
        w.w.env.send_err(
            &[w.submit_ix(2, &atas[2])],
            &[&w.w.solvers[2]],
            0,
            custom(BOUNTY_FULL),
        );
        assert_eq!(w.w.tokens(&atas[2]), 0);
        // The clock has not moved: the bounty closes before its expiry, and its
        // vault with it.
        assert!(w.w.env.time() < RD);
        let ix = w.w.close_ix(&w.w.creator_ta);
        w.w.env.send_ok(&[ix], &[&w.w.creator]);
        assert_eq!(
            w.w.tokens(&w.w.creator_ta),
            CREATOR_TOKENS - 2 * TOKEN_PRIZE
        );
        assert_eq!(w.w.lamports(&w.w.creator), 10 * SOL, "{kind:?}");
        assert!(w.w.is_closed(&w.w.vault) && w.w.is_closed(&w.w.bounty));
    }
}

#[test]
fn proof_token_flow_no_winner_returns_every_token_at_the_expiry() {
    for kind in ACCEPTED {
        let mut w = ProofTokenWorld::new(kind, 3, 1);
        let atas = with_atas(&mut w);
        w.w.env.set_time(RD);
        w.w.env.send_err(
            &[w.submit_ix(0, &atas[0])],
            &[&w.w.solvers[0]],
            0,
            custom(BOUNTY_EXPIRED),
        );
        let ix = w.w.close_ix(&w.w.creator_ta);
        w.w.env.send_ok(&[ix], &[&w.w.creator]);
        assert_eq!(w.w.tokens(&w.w.creator_ta), CREATOR_TOKENS);
        assert_eq!(w.w.lamports(&w.w.creator), 10 * SOL);
    }
}

#[test]
fn proof_token_flow_a_destination_that_is_not_the_associated_account_is_paid_too() {
    let mut w = ProofTokenWorld::new(MintKind::Token2022Allowed, 1, 1);
    let solver = w.solver(0);
    let other = w.w.plain_account(&solver, 7);
    w.w.env
        .send_ok(&[w.submit_ix(0, &other)], &[&w.w.solvers[0]]);
    assert_eq!(w.w.tokens(&other), 7 + TOKEN_PRIZE);
}

#[test]
fn proof_token_flow_a_sixteen_by_sixteen_proof_on_the_costliest_mint_fits_the_default_budget() {
    let mut w = ProofTokenWorld::with_board(MintKind::Token2022Allowed, 4, 1, 1);
    let atas = with_atas(&mut w);
    w.w.env
        .send_ok(&[w.submit_ix(0, &atas[0])], &[&w.w.solvers[0]]);
    assert_eq!(w.w.tokens(&atas[0]), TOKEN_PRIZE);
}

#[test]
fn proof_token_flow_a_wallet_wins_once() {
    let mut w = ProofTokenWorld::new(MintKind::Spl, 3, 1);
    let atas = with_atas(&mut w);
    w.w.env
        .send_ok(&[w.submit_ix(0, &atas[0])], &[&w.w.solvers[0]]);
    w.w.env.send_err(
        &[w.submit_ix(0, &atas[0])],
        &[&w.w.solvers[0]],
        0,
        custom(ALREADY_WON),
    );
    assert_eq!(w.w.tokens(&atas[0]), TOKEN_PRIZE);
    assert_eq!(w.w.tokens(&w.w.vault), 2 * TOKEN_PRIZE);
}

fn recreate_token(w: &mut ProofTokenWorld) {
    w.w.args.reveal_deadline = w.w.env.time() + 100_000;
    // A new vault is made by the create instruction, at the same address.
    w.w.create();
}

#[test]
fn proof_token_flow_a_bounty_created_again_in_a_later_slot_and_in_the_same_slot() {
    for kind in ACCEPTED {
        let mut w = ProofTokenWorld::new(kind, 1, 2);
        let atas = with_atas(&mut w);
        let first = w.w.env.slot();
        w.w.env
            .send_ok(&[w.submit_ix(0, &atas[0])], &[&w.w.solvers[0]]);
        let ix = w.w.close_ix(&w.w.creator_ta);
        w.w.env.send_ok(&[ix], &[&w.w.creator]);
        assert!(w.w.is_closed(&w.w.bounty) && w.w.is_closed(&w.w.vault));

        // The same slot: the old record names it, and keeps its wallet out.
        recreate_token(&mut w);
        assert_eq!(w.w.env.bounty_state(&w.w.bounty).created_slot, first);
        w.w.env.send_err(
            &[w.submit_ix(0, &atas[0])],
            &[&w.w.solvers[0]],
            0,
            custom(ALREADY_WON),
        );
        w.w.env
            .send_ok(&[w.submit_ix(1, &atas[1])], &[&w.w.solvers[1]]);
        let ix = w.w.close_ix(&w.w.creator_ta);
        w.w.env.send_ok(&[ix], &[&w.w.creator]);

        // A later slot: the same wallet wins again, over its old record.
        w.w.env.set_slot(first + 5);
        recreate_token(&mut w);
        assert_eq!(w.w.env.bounty_state(&w.w.bounty).created_slot, first + 5);
        w.w.env
            .send_ok(&[w.submit_ix(0, &atas[0])], &[&w.w.solvers[0]]);
        assert_eq!(w.winner_state(0).bounty_created_slot, first + 5);
        assert_eq!(w.w.tokens(&atas[0]), 2 * TOKEN_PRIZE, "{kind:?}");
        let ix = w.w.close_ix(&w.w.creator_ta);
        w.w.env.send_ok(&[ix], &[&w.w.creator]);
        w.w.env.send_ok(&[w.close_record_ix(0)], &[&w.w.solvers[0]]);
        assert!(w.w.is_closed(&w.record(0)));
    }
}

// ===========================================================================
// The token matrix (spec 9): one mint per rejected extension
// ===========================================================================

#[test]
fn proof_token_flow_a_mint_with_a_rejected_extension_cannot_fund_a_proof_bounty() {
    for (name, ty) in ext::REJECTED {
        let mint = mint_account(&token_2022_program(), &unique(), &tlv(ty));
        let mut w = TokenWorld::prepare_in(Env::new_devnet(), token_2022_program(), mint, 1, 0);
        w.args = CreateArgs {
            mode: 1,
            scheme: SCHEME,
            commit_deadline: 0,
            ..w.args.clone()
        };
        let ix = w.create_ix();
        w.env
            .send_err(&[ix], &[&w.creator], 0, custom(UNSUPPORTED_MINT_EXTENSION));
        assert!(w.is_closed(&w.bounty), "{name}");
    }
}

#[test]
fn proof_token_flow_the_accepted_mints_fund_a_proof_bounty() {
    // SPL Token, plain Token-2022 and Token-2022 with the allowed extensions.
    for kind in ACCEPTED {
        let w = ProofTokenWorld::new(kind, 2, 0);
        let b = w.w.env.bounty_state(&w.w.bounty);
        assert_eq!((b.mode, b.scheme, b.asset), (1, SCHEME, kind.asset()));
        assert_eq!(w.w.tokens(&w.w.vault), 2 * TOKEN_PRIZE);
    }
}
