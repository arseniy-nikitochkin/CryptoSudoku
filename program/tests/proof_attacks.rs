//! One test per row of the threat model (spec 6, rows 33 to 36 and 39 to 42)
//! that attempts the attack against the built program and shows that it fails,
//! plus the rows 20 and 27 where proof mode adds to what they say, and the
//! "Shared scheme tests" of spec 15.13. Row 37 is the circuit level and row 38
//! the keys level (`proof_builds.rs`).
//!
//! Each attack test asserts the specific error and that no money moved.

mod common;

use common::code::*;
use common::proof::*;
use common::token::codes::DESTINATION_NOT_OWNED;
use common::token::*;
use common::*;
use solana_address::Address;

// ---------------------------------------------------------------------------
// Row 33: copy a proof from another solver's transaction
// ---------------------------------------------------------------------------

#[test]
fn attack_row_33_copy_a_proof_and_send_it_first_from_another_wallet() {
    let mut w = ProofWorld::new(2, 2, 2);
    // The victim's transaction is pending; the attacker has read its proof.
    let copied = w.proof(0);
    let attacker = 1usize;
    let before = (w.bal(&w.solvers[attacker]), w.bounty_lamports());
    w.env.send_err(
        &[w.submit_ix_with(attacker, &copied)],
        &[&w.solvers[attacker]],
        0,
        custom(INVALID_PROOF),
    );
    assert_eq!((w.bal(&w.solvers[attacker]), w.bounty_lamports()), before);
    assert!(w
        .env
        .account(&w.record(attacker))
        .is_none_or(|a| a.data.is_empty()));
    // The victim's own transaction still lands and pays the victim.
    let victim = w.bal(&w.solvers[0]);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.bal(&w.solvers[0]), victim + PRIZE - w.rw);
}

#[test]
fn attack_row_33_copy_a_proof_into_the_token_instruction() {
    let mut w = ProofTokenWorld::new(MintKind::Token2022, 2, 2);
    let solvers: Vec<_> = (0..2).map(|i| w.solver(i)).collect();
    let atas: Vec<_> = solvers.iter().map(|s| w.w.create_ata(s)).collect();
    let copied = w.proof(0);
    w.w.env.send_err(
        &[w.submit_ix_with(1, &atas[1], &copied)],
        &[&w.w.solvers[1]],
        0,
        custom(INVALID_PROOF),
    );
    assert_eq!(w.w.tokens(&atas[1]), 0);
    assert_eq!(w.w.tokens(&w.w.vault), 2 * TOKEN_PRIZE);
}

#[test]
fn attack_row_33_a_copied_proof_cannot_pay_the_copier_even_into_the_victims_account() {
    // The wallet is a public input taken from the signer, so there is no way to
    // pay a destination of the victim's choosing from another signature.
    let mut w = ProofTokenWorld::new(MintKind::Spl, 2, 2);
    let victim = w.solver(0);
    let victim_ata = w.w.create_ata(&victim);
    let copied = w.proof(0);
    w.w.env.send_err(
        &[w.submit_ix_with(1, &victim_ata, &copied)],
        &[&w.w.solvers[1]],
        0,
        custom(DESTINATION_NOT_OWNED),
    );
}

// ---------------------------------------------------------------------------
// Row 34: a proof made for other givens
// ---------------------------------------------------------------------------

#[test]
fn attack_row_34_use_a_proof_made_for_an_easier_puzzle() {
    let mut w = ProofWorld::new(2, 1, 1);
    let wallet = w.solver(0);
    // More cells given: an easier puzzle with the same solution.
    let mut easier = givens(2);
    for (i, c) in easier.iter_mut().enumerate() {
        if *c == 0 {
            *c = solution(2)[i];
        }
    }
    assert_ne!(easier, givens(2));
    let proof = make_proof(2, &easier, &solution(2), &wallet);
    w.env.send_err(
        &[w.submit_ix_with(0, &proof)],
        &[&w.solvers[0]],
        0,
        custom(INVALID_PROOF),
    );
    // Even a puzzle that differs in one cell only.
    let one_cell = givens_without(2, 1);
    let proof = make_proof(2, &one_cell, &solution(2), &wallet);
    w.env.send_err(
        &[w.submit_ix_with(0, &proof)],
        &[&w.solvers[0]],
        0,
        custom(INVALID_PROOF),
    );
    assert_eq!(w.bounty_lamports(), w.r + PRIZE);
}

#[test]
fn attack_row_34_a_proof_for_one_bounty_is_reused_only_by_its_wallet_on_a_same_givens_bounty() {
    let mut w = ProofWorld::new(2, 1, 2);
    // A second bounty with the same givens.
    let args = CreateArgs {
        reveal_deadline: RD,
        ..CreateArgs::proof(2)
    };
    let second = w.env.create(&w.creator, &args);
    let proof0 = w.proof(0);
    // Another wallet replays the proof on the second bounty: refused.
    let record1 = winner_pda(&second, &w.solver(1)).0;
    let ix = submit_sol_ix(&w.solver(1), &second, &record1, &proof0);
    w.env
        .send_err(&[ix], &[&w.solvers[1]], 0, custom(INVALID_PROOF));
    // The wallet it was made for may use it: it knows the solution.
    let record0 = winner_pda(&second, &w.solver(0)).0;
    let ix = submit_sol_ix(&w.solver(0), &second, &record0, &proof0);
    w.env.send_ok(&[ix], &[&w.solvers[0]]);
}

#[test]
fn attack_row_34_a_proof_made_for_a_board_of_another_size_is_refused() {
    let mut w = ProofWorld::new(3, 1, 1);
    let proof = valid_proof(2, &w.solver(0)); // a 4x4 proof on a 9x9 bounty
    w.env.send_err(
        &[w.submit_ix_with(0, &proof)],
        &[&w.solvers[0]],
        0,
        custom(INVALID_PROOF),
    );
}

// ---------------------------------------------------------------------------
// Row 35: several slots with one wallet
// ---------------------------------------------------------------------------

#[test]
fn attack_row_35_send_a_proof_twice_or_a_re_randomized_copy() {
    let mut w = ProofWorld::new(2, 3, 1);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    let balance = w.bal(&w.solvers[0]);
    let rerandomized = another_proof(2, &w.solver(0));
    assert_ne!(rerandomized, w.proof(0));
    for p in [w.proof(0), rerandomized] {
        w.env.send_err(
            &[w.submit_ix_with(0, &p)],
            &[&w.solvers[0]],
            0,
            custom(ALREADY_WON),
        );
    }
    assert_eq!(w.bal(&w.solvers[0]), balance);
    assert_eq!(w.env.bounty_state(&w.bounty).claimed, 1);
}

#[test]
fn attack_row_35_two_submissions_in_one_transaction_take_one_slot_or_none() {
    // The second instruction fails, and the whole transaction with it: nothing
    // is paid twice and the first is not kept either.
    let mut w = ProofWorld::new(2, 3, 1);
    let before = w.bal(&w.solvers[0]);
    w.env.send_err(
        &[w.submit_ix(0), w.submit_ix(0)],
        &[&w.solvers[0]],
        1,
        custom(ALREADY_WON),
    );
    assert_eq!(w.bal(&w.solvers[0]), before);
    assert_eq!(w.env.bounty_state(&w.bounty).claimed, 0);
    assert_eq!(w.bounty_lamports(), w.r + 3 * PRIZE);
}

#[test]
fn attack_row_35_two_versions_of_one_action_that_both_land_pay_once() {
    // An action signed twice whose versions both land: the second fails.
    let mut w = ProofWorld::new(2, 3, 1);
    let first = w.submit_ix(0);
    let second = w.submit_ix_with(0, &another_proof(2, &w.solver(0)));
    w.env.send_ok(&[first], &[&w.solvers[0]]);
    w.env
        .send_err(&[second], &[&w.solvers[0]], 0, custom(ALREADY_WON));
    assert_eq!(w.env.bounty_state(&w.bounty).claimed, 1);
}

#[test]
fn attack_row_35_a_record_account_of_another_address_does_not_get_a_second_slot() {
    // The record is derived from the signer; naming another address fails.
    let mut w = ProofWorld::new(2, 3, 1);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    let decoy = winner_pda(&w.bounty, &unique()).0;
    let ix = submit_sol_ix(&w.solver(0), &w.bounty, &decoy, &w.proof(0));
    w.env
        .send_err(&[ix], &[&w.solvers[0]], 0, InstructionError::InvalidSeeds);
    let decoy = unique();
    let ix = submit_sol_ix(&w.solver(0), &w.bounty, &decoy, &w.proof(0));
    w.env
        .send_err(&[ix], &[&w.solvers[0]], 0, InstructionError::InvalidSeeds);
    assert_eq!(w.env.bounty_state(&w.bounty).claimed, 1);
}

#[test]
fn attack_row_35_sending_lamports_to_the_record_address_first_does_not_block_a_win() {
    // As row 16 for the other accounts of the program.
    let mut w = ProofWorld::new(2, 1, 1);
    let griefer = w.env.wallet(SOL);
    // The runtime refuses a new account below its own rent-exempt minimum.
    let ix = solana_system_interface_transfer(&pk(&griefer), &w.record(0), w.env.rent(0));
    w.env.send_ok(&[ix], &[&griefer]);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.winner_state(0).solver, w.solver(0));
}

/// A System Program transfer, encoded by hand (instruction 2, a `u64`).
fn solana_system_interface_transfer(
    from: &Address,
    to: &Address,
    lamports: u64,
) -> solana_instruction::Instruction {
    let mut data = 2u32.to_le_bytes().to_vec();
    data.extend_from_slice(&lamports.to_le_bytes());
    solana_instruction::Instruction {
        program_id: system_program(),
        accounts: vec![
            solana_instruction::AccountMeta::new(*from, true),
            solana_instruction::AccountMeta::new(*to, false),
        ],
        data,
    }
}

// ---------------------------------------------------------------------------
// Row 36: remove the winner record and win again
// ---------------------------------------------------------------------------

#[test]
fn attack_row_36_close_the_winner_record_while_the_bounty_exists_and_win_again() {
    let mut w = ProofWorld::new(2, 3, 1);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    let record_lamports = w.env.balance(&w.record(0));
    w.env.send_err(
        &[w.close_record_ix(0)],
        &[&w.solvers[0]],
        0,
        custom(CLOSE_NOT_ALLOWED),
    );
    assert_eq!(
        w.env.balance(&w.record(0)),
        record_lamports,
        "the record stays"
    );
    w.env.send_err(
        &[w.submit_ix_with(0, &another_proof(2, &w.solver(0)))],
        &[&w.solvers[0]],
        0,
        custom(ALREADY_WON),
    );
    // Also once the bounty has expired and is fully paid: while it exists the
    // record stays.
    w.env.set_time(RD + 1);
    w.env.send_err(
        &[w.close_record_ix(0)],
        &[&w.solvers[0]],
        0,
        custom(CLOSE_NOT_ALLOWED),
    );
}

#[test]
fn attack_row_36_name_another_account_as_the_bounty_to_close_the_record() {
    let mut w = ProofWorld::new(2, 3, 1);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    // A decoy at another address, one that holds no Bounty.
    let ix = close_record_ix(&w.solver(0), &w.record(0), &unique());
    w.env
        .send_err(&[ix], &[&w.solvers[0]], 0, custom(BOUNTY_MISMATCH));
    // A real Bounty of the same creator at its own address: not the record's.
    let other = w.env.create(
        &w.creator,
        &CreateArgs {
            reveal_deadline: RD,
            ..CreateArgs::proof(2)
        },
    );
    let ix = close_record_ix(&w.solver(0), &w.record(0), &other);
    w.env
        .send_err(&[ix], &[&w.solvers[0]], 0, custom(BOUNTY_MISMATCH));
}

#[test]
fn attack_row_36_close_another_wallets_record() {
    // The record's address is derived from the signer: another wallet cannot
    // name it, with the bounty closed or not.
    let mut w = ProofWorld::new(2, 1, 2);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    let ix = close_record_ix(&w.solver(1), &w.record(0), &w.bounty);
    w.env
        .send_err(&[ix], &[&w.solvers[1]], 0, InstructionError::InvalidSeeds);
    assert_eq!(w.env.balance(&w.record(0)), w.rw, "the record is untouched");
}

// ---------------------------------------------------------------------------
// Row 39: points that are off the curve, outside the subgroup, at infinity or
// written in two ways, refused before the pairing
// ---------------------------------------------------------------------------

/// The result and the units of a submission of `proof` by the fixture's wallet.
fn run_units(proof: &[u8]) -> (Result<(), InstructionError>, u64) {
    let fx = ProofFx::new(1);
    let res = fx.submit_case(proof).run(&mollusk_devnet_at(NOW + 10));
    (res.raw_result, res.compute_units_consumed)
}

#[test]
fn attack_row_39_malformed_points_are_refused_before_the_pairing_check() {
    // The pairing check costs 64,514 units alone (15.4). A proof refused by the
    // point checks costs a fraction of it, and a proof that reaches the pairing
    // and does not hold costs far more.
    let fx = ProofFx::new(1);
    let good = fx.proof();
    let (wrong_result, wrong) = run_units(&valid_proof(2, &unique()));
    assert_eq!(wrong_result, Err(custom(INVALID_PROOF)));
    assert!(
        wrong > 80_000,
        "a valid-looking proof reaches the pairing: {wrong}"
    );

    let mut cases: Vec<(String, Vec<u8>)> = vec![];
    for (name, at, len) in [("A", 0usize, 48usize), ("B", 48, 96), ("C", 144, 48)] {
        // The canonical point at infinity: the flags 0xC0, then zeros.
        let mut inf = good.to_vec();
        inf[at] = 0xC0;
        inf[at + 1..at + len].fill(0);
        cases.push((format!("{name} at infinity"), inf));
        let mut noflag = good.to_vec();
        noflag[at] &= !0x80;
        cases.push((format!("{name} without the flag"), noflag));
        let mut big = good.to_vec();
        big[at] = 0x9F; // x = 0x1F.. >= the prime, compression flag set
        big[at + 1..at + len].fill(0xFF);
        cases.push((format!("{name} not below the prime"), big));
    }
    for (what, proof) in cases {
        let (result, used) = run_units(&proof);
        assert_eq!(result, Err(custom(INVALID_PROOF_POINT)), "{what}");
        assert!(
            used < 30_000,
            "{what}: {used} units, the pairing was reached"
        );
        assert!(used < wrong / 2, "{what}");
    }
}

#[test]
fn attack_row_39_a_point_written_two_ways_is_one_point_or_refused() {
    // The sort flag selects between a point and its negation: a different
    // point, so a different proof, which does not hold.
    let mut w = ProofWorld::new(2, 1, 1);
    let mut p = w.proof(0).to_vec();
    p[0] ^= 0x20;
    w.env.send_err(
        &[w.submit_ix_with(0, &p)],
        &[&w.solvers[0]],
        0,
        custom(INVALID_PROOF),
    );
    // The point at infinity in its two encodings, with and without the sort
    // flag: refused alike.
    for first in [0xC0u8, 0xE0, 0x40, 0x60] {
        let mut p = w.proof(0).to_vec();
        p[0] = first;
        p[1..48].fill(0);
        w.env.send_err(
            &[w.submit_ix_with(0, &p)],
            &[&w.solvers[0]],
            0,
            custom(INVALID_PROOF_POINT),
        );
    }
    assert_eq!(w.bounty_lamports(), w.r + PRIZE);
}

// ---------------------------------------------------------------------------
// Row 40: a bounty whose scheme or key accepts anything
// ---------------------------------------------------------------------------

#[test]
fn attack_row_40_create_a_bounty_with_a_scheme_that_accepts_anything() {
    let mut env = Env::new_devnet();
    let creator = env.wallet(10 * SOL);
    let bounty = bounty_pda(&pk(&creator), 1).0;
    // Scheme 0 names none, and no other id is in the table.
    // Ids 1 to 5 are the schemes of the devnet build; 6 is the next free one.
    for scheme in [0u16, 6, 7, 0x0100, u16::MAX] {
        let args = CreateArgs {
            scheme,
            ..CreateArgs::proof(1)
        };
        env.send_err(
            &[create_ix(&pk(&creator), &bounty, &args)],
            &[&creator],
            0,
            custom(UNSUPPORTED_SCHEME),
        );
        assert!(env.account(&bounty).is_none());
    }
}

#[test]
fn attack_row_40_supply_a_key_with_the_creation() {
    // The arguments end after the givens: a key after them is trailing bytes.
    let mut env = Env::new_devnet();
    let creator = env.wallet(10 * SOL);
    let bounty = bounty_pda(&pk(&creator), 1).0;
    let mut ix = create_ix(&pk(&creator), &bounty, &CreateArgs::proof(1));
    ix.data.extend_from_slice(&[0u8; 1056]); // a verifying key's size
    env.send_err(
        &[ix],
        &[&creator],
        0,
        InstructionError::InvalidInstructionData,
    );
    assert!(env.account(&bounty).is_none());
}

#[test]
fn attack_row_40_supply_a_key_or_a_scheme_with_the_proof() {
    let mut w = ProofWorld::new(2, 1, 1);
    let mut ix = w.submit_ix(0);
    ix.data.extend_from_slice(&[0u8; 1056]);
    w.env.send_err(
        &[ix],
        &[&w.solvers[0]],
        0,
        InstructionError::InvalidInstructionData,
    );
    let mut ix = w.submit_ix(0);
    ix.data.extend_from_slice(&SCHEME.to_le_bytes());
    w.env.send_err(
        &[ix],
        &[&w.solvers[0]],
        0,
        InstructionError::InvalidInstructionData,
    );
}

#[test]
fn attack_row_40_the_creator_wins_the_pool_back_with_a_proof_of_nothing() {
    let mut w = ProofWorld::new(2, 2, 0);
    let creator = pk(&w.creator);
    let record = winner_pda(&w.bounty, &creator).0;
    let all_zero = [0u8; 192];
    let mut at_infinity = [0u8; 192];
    at_infinity[0] = 0xC0;
    at_infinity[48] = 0xC0;
    at_infinity[144] = 0xC0;
    // Points that make a trivially true pairing equation: all three at
    // infinity, which the program refuses.
    for p in [all_zero, at_infinity, [0xFFu8; 192]] {
        let ix = submit_sol_ix(&creator, &w.bounty, &record, &p);
        w.env
            .send_err(&[ix], &[&w.creator], 0, custom(INVALID_PROOF_POINT));
    }
    assert_eq!(w.bounty_lamports(), w.r + 2 * PRIZE);
}

// ---------------------------------------------------------------------------
// Row 41: submit after expiry, after the refund or after the Nth winner
// ---------------------------------------------------------------------------

#[test]
fn attack_row_41_submit_after_the_expiry() {
    let mut w = ProofWorld::new(2, 1, 1);
    w.env.set_time(RD);
    w.env.send_err(
        &[w.submit_ix(0)],
        &[&w.solvers[0]],
        0,
        custom(BOUNTY_EXPIRED),
    );
    // Nothing about the solver is looked at first: not the record's address,
    // nor an existing record.
    let ix = submit_sol_ix(&w.solver(0), &w.bounty, &unique(), &junk_proof());
    w.env
        .send_err(&[ix], &[&w.solvers[0]], 0, custom(BOUNTY_EXPIRED));
    assert_eq!(w.bounty_lamports(), w.r + PRIZE);
}

#[test]
fn attack_row_41_submit_after_the_refund() {
    let mut w = ProofWorld::new(2, 2, 1);
    w.env.set_time(RD);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    // Closed with the refund: the bounty is gone, and nothing is paid.
    w.env.set_time(RD - 1);
    w.env.send_err(
        &[w.submit_ix(0)],
        &[&w.solvers[0]],
        0,
        InstructionError::InvalidAccountOwner,
    );
}

#[test]
fn attack_row_41_submit_after_the_refund_flag_is_set_on_a_bounty_that_still_exists() {
    // The refund runs only from the expiry; a clock that went back would let a
    // proof in without the flag. The flag is checked as well.
    let fx = ProofFx::new(2);
    let mut b = fx.bounty.clone();
    b.refunded = 1;
    let case = fx.submit_case(&fx.proof()).replace(1, b.account());
    assert_custom(&case.run(&mollusk_devnet_at(RD - 1)), BOUNTY_EXPIRED);
}

#[test]
fn attack_row_41_submit_after_the_nth_winner() {
    let mut w = ProofWorld::new(2, 2, 3);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    w.env.send_ok(&[w.submit_ix(1)], &[&w.solvers[1]]);
    w.env
        .send_err(&[w.submit_ix(2)], &[&w.solvers[2]], 0, custom(BOUNTY_FULL));
    // Before anything else about the solver: a record address that is not theirs.
    let ix = submit_sol_ix(&w.solver(2), &w.bounty, &unique(), &junk_proof());
    w.env
        .send_err(&[ix], &[&w.solvers[2]], 0, custom(BOUNTY_FULL));
    assert_eq!(w.bounty_lamports(), w.r);
}

#[test]
fn attack_row_41_the_last_slot_goes_to_only_one_of_two_proofs_in_the_same_block() {
    let mut w = ProofWorld::new(2, 1, 2);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    w.env
        .send_err(&[w.submit_ix(1)], &[&w.solvers[1]], 0, custom(BOUNTY_FULL));
}

// ---------------------------------------------------------------------------
// Row 42: close after the Nth winner, re-create, use a leftover record
// ---------------------------------------------------------------------------

#[test]
fn attack_row_42_use_a_leftover_record_after_the_bounty_is_created_again() {
    let mut w = ProofWorld::new(2, 1, 2);
    let first_slot = w.env.slot();
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    let leftover = w.winner_state(0);

    // Created again in a later slot: the leftover record is of an earlier
    // instance, so it neither blocks nor pays; the wallet may win again, and
    // the record is rewritten. Money moves only for a verified proof.
    w.env.set_slot(first_slot + 20);
    w.env.set_time(NOW + 20);
    w.env.create(
        &w.creator,
        &CreateArgs {
            max_winners: 2,
            reveal_deadline: NOW + 100_000,
            ..CreateArgs::proof(1)
        },
    );
    assert_eq!(leftover.bounty_created_slot, first_slot);
    assert_eq!(
        w.winner_state(0),
        leftover,
        "the record is still the old one"
    );
    // The leftover record is of no use to anyone else: another wallet's proof
    // with it named as its own record fails on the address.
    let ix = submit_sol_ix(&w.solver(1), &w.bounty, &w.record(0), &w.proof(1));
    w.env
        .send_err(&[ix], &[&w.solvers[1]], 0, InstructionError::InvalidSeeds);
    // The wallet wins the new instance with a fresh proof, once.
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    w.env
        .send_err(&[w.submit_ix(0)], &[&w.solvers[0]], 0, custom(ALREADY_WON));
}

#[test]
fn attack_row_42_within_one_slot_the_leftover_record_keeps_its_wallet_out_and_nothing_else_changes()
{
    let mut w = ProofWorld::new(2, 1, 2);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    w.env.create(
        &w.creator,
        &CreateArgs {
            reveal_deadline: RD,
            ..CreateArgs::proof(1)
        },
    );
    let pool = w.bounty_lamports();
    w.env
        .send_err(&[w.submit_ix(0)], &[&w.solvers[0]], 0, custom(ALREADY_WON));
    assert_eq!(w.bounty_lamports(), pool, "no money moved");
    assert_eq!(w.env.bounty_state(&w.bounty).claimed, 0);
    // Another wallet is not affected.
    w.env.send_ok(&[w.submit_ix(1)], &[&w.solvers[1]]);
    assert_eq!(w.env.bounty_state(&w.bounty).claimed, 1);
}

// ---------------------------------------------------------------------------
// Shared scheme tests (15.13)
// ---------------------------------------------------------------------------

#[test]
fn shared_a_valid_proof_wins() {
    let mut w = ProofWorld::new(2, 1, 1);
    let before = w.bal(&w.solvers[0]);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.bal(&w.solvers[0]), before + PRIZE - w.rw);
}

#[test]
fn shared_a_proof_for_a_bounty_that_is_not_in_proof_mode_fails() {
    // A commit-reveal bounty on the build that has the keys.
    let mut env = Env::new_devnet();
    let creator = env.wallet(10 * SOL);
    let bounty = env.create(&creator, &CreateArgs::new(1));
    let solver = env.wallet(SOL);
    let record = winner_pda(&bounty, &pk(&solver)).0;
    let ix = submit_sol_ix(
        &pk(&solver),
        &bounty,
        &record,
        &valid_proof(2, &pk(&solver)),
    );
    env.send_err(&[ix], &[&solver], 0, custom(UNSUPPORTED_MODE));
}

#[test]
fn shared_a_proof_for_a_bounty_whose_scheme_this_build_lacks_fails() {
    let mut w = ProofWorld::new(2, 1, 1);
    let bounty = w.bounty;
    // The Bounty names a scheme the table does not have (ids 1 to 5 are the
    // schemes of the devnet build).
    w.env.patch(&bounty, |a| {
        a.data[10..12].copy_from_slice(&6u16.to_le_bytes())
    });
    w.env.send_err(
        &[w.submit_ix(0)],
        &[&w.solvers[0]],
        0,
        custom(UNSUPPORTED_SCHEME),
    );
    w.env.patch(&bounty, |a| {
        a.data[10..12].copy_from_slice(&0u16.to_le_bytes())
    });
    w.env.send_err(
        &[w.submit_ix(0)],
        &[&w.solvers[0]],
        0,
        custom(UNSUPPORTED_SCHEME),
    );
}

// ---------------------------------------------------------------------------
// Rows 20 and 27 in proof mode
// ---------------------------------------------------------------------------

#[test]
fn attack_row_27_use_the_commit_reveal_instructions_on_a_proof_bounty() {
    let mut w = ProofWorld::new(2, 2, 2);
    let bounty = w.bounty;
    let b = w.env.bounty_state(&bounty);
    let solver = w.solver(1);
    // commit
    let c = commitment(&bounty, &solver, &solution(2));
    let sub = submission_pda(&bounty, &solver).0;
    w.env.send_err(
        &[commit_ix(&solver, &bounty, &sub, &c)],
        &[&w.solvers[1]],
        0,
        custom(UNSUPPORTED_MODE),
    );
    // A forged Submission: it cannot be made through `commit`, but an account
    // that looks like one is placed at its address by the test.
    let forged = SubState::new(&b, &solver, 0, &solution(2));
    w.env.put(&sub, forged.account());
    w.env.set_time(NOW + 100);
    w.env.send_err(
        &[reveal_ix(&solver, &bounty, &sub, &solution(2))],
        &[&w.solvers[1]],
        0,
        custom(UNSUPPORTED_MODE),
    );
    let verified = forged.verified();
    w.env.put(&sub, verified.account());
    w.env.send_err(
        &[claim_ix(&solver, &bounty, &sub)],
        &[],
        0,
        custom(UNSUPPORTED_MODE),
    );
    // close_submission, last case: Verified, same instance, a seq not in the list.
    w.env.send_err(
        &[close_submission_ix(&solver, &sub, &bounty)],
        &[&w.solvers[1]],
        0,
        custom(UNSUPPORTED_MODE),
    );
    assert_eq!(w.bounty_lamports(), w.r + 2 * PRIZE);
}

#[test]
fn attack_row_27_a_bounty_of_an_unknown_mode_can_be_neither_submitted_to_nor_closed() {
    let mut w = ProofWorld::new(2, 1, 1);
    let bounty = w.bounty;
    w.env.patch(&bounty, |a| a.data[9] = 2);
    w.env.send_err(
        &[w.submit_ix(0)],
        &[&w.solvers[0]],
        0,
        custom(UNSUPPORTED_MODE),
    );
    w.env.set_time(RD);
    w.env
        .send_err(&[w.close_ix()], &[&w.creator], 0, custom(UNSUPPORTED_MODE));
}

#[test]
fn attack_row_20_the_proof_window_is_at_least_an_hour() {
    // The expiry is at least MIN_PROOF_WINDOW after creation, so crowding the
    // Bounty account cannot cut the window short.
    let mut env = Env::new_devnet();
    let creator = env.wallet(10 * SOL);
    let bounty = bounty_pda(&pk(&creator), 1).0;
    let args = CreateArgs {
        reveal_deadline: NOW + MIN_PROOF_WINDOW - 1,
        ..CreateArgs::proof(1)
    };
    env.send_err(
        &[create_ix(&pk(&creator), &bounty, &args)],
        &[&creator],
        0,
        custom(INVALID_SCHEDULE),
    );
}
