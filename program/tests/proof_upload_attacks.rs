//! One test per row of the threat model (spec 6, rows 44 to 46) that attempts the
//! attack against the built program and shows that it fails:
//!
//! - 44: write into another solver's proof upload, shrink or close it, or have it
//!   paid out to oneself;
//! - 45: change an uploaded proof between its check and the payout;
//! - 46: block an upload by sending lamports to its address first.
//!
//! Row 47 is the STARK verifier's (`stark_*.rs`). Each attack test asserts the
//! specific error and that no money moved and that the victim's upload is as it
//! was. The fee payer of every transaction is the test's own payer.

mod common;

use common::code::*;
use common::proof::*;
use common::token::*;
use common::upload::*;
use common::*;
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};

/// A Groth16 bounty of two slots, two solvers, and solver 0's proof uploaded.
fn victim_world() -> (UploadWorld, Vec<u8>) {
    let mut w = UploadWorld::new(SCHEME, 2, 2);
    let proof = valid_proof(2, &w.solver(0)).to_vec();
    w.upload_proof(0, &proof);
    (w, proof)
}

fn snapshot(w: &UploadWorld, addr: &Address) -> Account {
    w.env.account(addr).expect("account exists")
}

/// The same instruction with the flag of the signer at `idx` cleared, as an
/// attacker would send it naming the victim and holding only his own key.
fn unsigned(mut ix: Instruction, idx: usize) -> Instruction {
    ix.accounts[idx] = AccountMeta {
        is_signer: false,
        ..ix.accounts[idx].clone()
    };
    ix
}

// ---------------------------------------------------------------------------
// Row 44
// ---------------------------------------------------------------------------

#[test]
fn attack_row_44_write_shrink_close_or_collect_the_upload_of_another_solver() {
    let (mut w, proof) = victim_world();
    let (victim, attacker) = (w.solver(0), w.solver(1));
    let theirs = w.upload(0);
    let akp = w.keypair(1);
    let upload_before = snapshot(&w, &theirs);
    let attacker_before = w.bal(&w.solvers[1]);
    let pool = w.env.balance(&w.bounty);

    // Write: the attacker signs, and names the victim's upload.
    let ix = write_ix(&attacker, &theirs, 0, &[0xFF; 192]);
    w.env
        .send_err(&[ix], &[&akp], 0, InstructionError::InvalidSeeds);
    // Shrink, and grow: the bounty is the right one, the address is the victim's.
    for length in [0u32, 1, 100_000] {
        let ix = resize_ix(&attacker, &w.bounty, &theirs, length);
        w.env
            .send_err(&[ix], &[&akp], 0, InstructionError::InvalidSeeds);
    }
    // Close, to take the rent.
    let ix = close_upload_ix(&attacker, &theirs);
    w.env
        .send_err(&[ix], &[&akp], 0, InstructionError::InvalidSeeds);
    // Have it paid out to himself: the victim's upload in a submit of his own.
    let record = w.record(1);
    let ix = submit_uploaded_sol_ix(&attacker, &w.bounty, &record, &theirs);
    w.env
        .send_err(&[ix], &[&akp], 0, InstructionError::InvalidSeeds);

    // Naming the victim as the solver needs the victim's signature.
    let ix = unsigned(write_ix(&victim, &theirs, 0, &[0xFF; 192]), 0);
    w.env
        .send_err(&[ix], &[], 0, InstructionError::MissingRequiredSignature);
    let ix = unsigned(resize_ix(&victim, &w.bounty, &theirs, 0), 0);
    w.env
        .send_err(&[ix], &[], 0, InstructionError::MissingRequiredSignature);
    let ix = unsigned(close_upload_ix(&victim, &theirs), 0);
    w.env
        .send_err(&[ix], &[], 0, InstructionError::MissingRequiredSignature);
    let ix = unsigned(
        submit_uploaded_sol_ix(&victim, &w.bounty, &w.record(0), &theirs),
        0,
    );
    w.env
        .send_err(&[ix], &[], 0, InstructionError::MissingRequiredSignature);

    // Nothing moved: the upload, the balances and the pool are as they were.
    assert_eq!(snapshot(&w, &theirs), upload_before);
    assert_eq!(w.upload_state(0).proof, proof);
    assert_eq!(w.bal(&w.solvers[1]), attacker_before);
    assert_eq!(w.env.balance(&w.bounty), pool);
    assert!(w.env.account(&record).is_none_or(|a| a.data.is_empty()));

    // The victim's own submit still lands and pays the victim.
    let victim_before = w.bal(&w.solvers[0]);
    w.env
        .send_ok(&[w.submit_ix(0), w.close_upload_ix(0)], &[&w.solvers[0]]);
    assert_eq!(
        w.bal(&w.solvers[0]),
        victim_before + PRIZE - w.rw + w.env.rent(HEADER + proof.len())
    );
}

#[test]
fn attack_row_44_the_upload_an_attacker_opens_is_his_own_even_when_it_names_the_victim() {
    // The address comes from the signer. An attacker who opens an upload for the
    // victim's wallet gets one for his own, and the victim's is not touched.
    let (mut w, _) = victim_world();
    let attacker = w.solver(1);
    let akp = w.keypair(1);
    let mine = upload_pda(&w.bounty, &attacker).0;
    let theirs = w.upload(0);
    assert_ne!(mine, theirs);
    let before = snapshot(&w, &theirs);
    w.env
        .send_ok(&[resize_ix(&attacker, &w.bounty, &mine, 100)], &[&akp]);
    let state = UploadState::parse(&snapshot(&w, &mine).data);
    assert_eq!(state.solver, attacker);
    assert_eq!(snapshot(&w, &theirs), before);
    // Naming the victim's address in the attacker's own resize is the seeds' error.
    w.env.send_err(
        &[resize_ix(&attacker, &w.bounty, &theirs, 100)],
        &[&akp],
        0,
        InstructionError::InvalidSeeds,
    );
}

#[test]
fn attack_row_44_a_proof_read_from_the_victims_upload_does_not_verify_for_the_attacker() {
    // Everything in an upload is public. Row 33 still holds: the wallet is a
    // public input, so the copied proof is no use in the attacker's own upload.
    let (mut w, proof) = victim_world();
    let copied = snapshot(&w, &w.upload(0)).data[HEADER..].to_vec();
    assert_eq!(copied, proof);
    w.upload_proof(1, &copied);
    let attacker_before = w.bal(&w.solvers[1]);
    let pool = w.env.balance(&w.bounty);
    w.env.send_err(
        &[w.submit_ix(1)],
        &[&w.solvers[1]],
        0,
        custom(INVALID_PROOF),
    );
    assert_eq!(w.bal(&w.solvers[1]), attacker_before);
    assert_eq!(w.env.balance(&w.bounty), pool);
    assert!(w
        .env
        .account(&w.record(1))
        .is_none_or(|a| a.data.is_empty()));
}

#[test]
fn attack_row_44_a_stark_proof_copied_from_the_victims_upload_does_not_verify_for_the_attacker() {
    let mut w = UploadWorld::new(STARK_SCHEME, 2, 2);
    let proof = w.stark(0);
    w.upload_proof(0, &proof);
    let copied = snapshot(&w, &w.upload(0)).data[HEADER..].to_vec();
    assert_eq!(copied, proof);
    w.upload_proof(1, &copied);
    let attacker_before = w.bal(&w.solvers[1]);
    w.send_big_err(1, &[w.submit_ix(1)], 1, custom(INVALID_PROOF));
    assert_eq!(w.bal(&w.solvers[1]), attacker_before);
    // The victim's own submit wins.
    let victim_before = w.bal(&w.solvers[0]);
    w.send_big_ok(0, &[w.submit_ix(0)]);
    assert_eq!(w.bal(&w.solvers[0]), victim_before + PRIZE - w.rw);
}

#[test]
fn attack_row_44_the_same_attacks_on_a_token_bounty() {
    for kind in ACCEPTED {
        let mut w = UploadTokenWorld::new(kind, SCHEME, 2, 2);
        let (victim, attacker) = (w.solver(0), w.solver(1));
        let proof = valid_proof(2, &victim).to_vec();
        w.upload_proof(0, &proof);
        let theirs = w.upload(0);
        let mine_ata = w.w.create_ata(&attacker);
        let akp = w.keypair(1);
        let before = w.w.env.account(&theirs).unwrap();
        let vault = w.w.tokens(&w.w.vault);

        let ix = write_ix(&attacker, &theirs, 0, &[0xFF; 10]);
        w.w.env
            .send_err(&[ix], &[&akp], 0, InstructionError::InvalidSeeds);
        let ix = resize_ix(&attacker, &w.w.bounty, &theirs, 0);
        w.w.env
            .send_err(&[ix], &[&akp], 0, InstructionError::InvalidSeeds);
        let ix = close_upload_ix(&attacker, &theirs);
        w.w.env
            .send_err(&[ix], &[&akp], 0, InstructionError::InvalidSeeds);
        // The victim's upload in a token submit of his own, paid to his own account.
        let ix = submit_uploaded_token_ix(
            &attacker,
            &w.w.bounty,
            &w.record(1),
            &theirs,
            &w.w.mint,
            &w.w.vault,
            &mine_ata,
            &w.w.program,
        );
        w.w.env
            .send_err(&[ix], &[&akp], 0, InstructionError::InvalidSeeds);

        assert_eq!(w.w.env.account(&theirs).unwrap(), before, "{kind:?}");
        assert_eq!(w.w.tokens(&mine_ata), 0, "{kind:?}");
        assert_eq!(w.w.tokens(&w.w.vault), vault, "{kind:?}");
    }
}

// ---------------------------------------------------------------------------
// Row 45
// ---------------------------------------------------------------------------

#[test]
fn attack_row_45_a_write_after_the_submit_changes_nothing_that_was_paid() {
    // The instruction verifies and pays; a write in the same transaction lands
    // after both. The payment stands once, and the second try is refused.
    let (mut w, _) = victim_world();
    let before = w.bal(&w.solvers[0]);
    let pool = w.env.balance(&w.bounty);
    let junk = write_ix(&w.solver(0), &w.upload(0), 0, &[0xAA; 192]);
    w.env.send_ok(&[w.submit_ix(0), junk], &[&w.solvers[0]]);
    assert_eq!(w.bal(&w.solvers[0]), before + PRIZE - w.rw);
    assert_eq!(w.env.balance(&w.bounty), pool - PRIZE);
    assert_eq!(
        w.upload_state(0).proof,
        vec![0xAA; 192],
        "the write landed after"
    );
    w.env
        .send_err(&[w.submit_ix(0)], &[&w.solvers[0]], 0, custom(ALREADY_WON));
    assert_eq!(w.env.balance(&w.bounty), pool - PRIZE);
}

#[test]
fn attack_row_45_a_write_before_the_submit_is_what_the_verifier_sees() {
    // Changing the proof right before the submit, in the same transaction, gets
    // the changed proof verified, and the failure undoes the whole transaction.
    let (mut w, proof) = victim_world();
    let before = w.bal(&w.solvers[0]);
    let pool = w.env.balance(&w.bounty);
    let upload_before = snapshot(&w, &w.upload(0));
    let junk = write_ix(&w.solver(0), &w.upload(0), 0, &junk_proof());
    w.env.send_err(
        &[junk, w.submit_ix(0)],
        &[&w.solvers[0]],
        1,
        custom(INVALID_PROOF_POINT),
    );
    assert_eq!(
        snapshot(&w, &w.upload(0)),
        upload_before,
        "the write was undone too"
    );
    assert_eq!(w.upload_state(0).proof, proof);
    assert_eq!(w.bal(&w.solvers[0]), before);
    assert_eq!(w.env.balance(&w.bounty), pool);
    // A cut before the submit: the proof the verifier sees is the short one.
    let cut = resize_ix(&w.solver(0), &w.bounty, &w.upload(0), 191);
    w.env.send_err(
        &[cut, w.submit_ix(0)],
        &[&w.solvers[0]],
        1,
        custom(INVALID_PROOF_LENGTH),
    );
    assert_eq!(snapshot(&w, &w.upload(0)), upload_before);
    // And the unchanged upload still wins.
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.env.balance(&w.bounty), pool - PRIZE);
}

#[test]
fn attack_row_45_a_failure_after_the_payout_undoes_the_payout() {
    // The payout is not a step that a later instruction can keep while
    // dropping the check: the transaction is atomic.
    let (mut w, _) = victim_world();
    let before = w.bal(&w.solvers[0]);
    let pool = w.env.balance(&w.bounty);
    let out_of_bounds = write_ix(&w.solver(0), &w.upload(0), 1_000_000, &[1]);
    w.env.send_err(
        &[w.submit_ix(0), out_of_bounds],
        &[&w.solvers[0]],
        1,
        custom(UPLOAD_OUT_OF_BOUNDS),
    );
    assert_eq!(w.bal(&w.solvers[0]), before);
    assert_eq!(w.env.balance(&w.bounty), pool);
    assert!(w
        .env
        .account(&w.record(0))
        .is_none_or(|a| a.data.is_empty()));
}

#[test]
fn attack_row_45_two_submits_in_one_transaction_pay_once() {
    let (mut w, _) = victim_world();
    let before = w.bal(&w.solvers[0]);
    let pool = w.env.balance(&w.bounty);
    w.env.send_err(
        &[w.submit_ix(0), w.submit_ix(0)],
        &[&w.solvers[0]],
        1,
        custom(ALREADY_WON),
    );
    assert_eq!(w.bal(&w.solvers[0]), before);
    assert_eq!(w.env.balance(&w.bounty), pool);
}

#[test]
fn attack_row_45_the_submit_does_not_change_the_upload_for_sol_and_tokens() {
    let (mut w, _) = victim_world();
    let before = snapshot(&w, &w.upload(0));
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    assert_eq!(snapshot(&w, &w.upload(0)), before);
    for kind in ACCEPTED {
        let mut t = UploadTokenWorld::new(kind, SCHEME, 1, 1);
        let solver = t.solver(0);
        let dest = t.w.create_ata(&solver);
        t.upload_proof(0, &valid_proof(2, &solver));
        let before = t.w.env.account(&t.upload(0)).unwrap();
        let kp = t.keypair(0);
        t.w.env.send_ok(&[t.submit_ix(0, &dest)], &[&kp]);
        assert_eq!(t.w.env.account(&t.upload(0)).unwrap(), before, "{kind:?}");
    }
}

#[test]
fn attack_row_45_a_stark_proof_cut_in_the_same_transaction_is_refused_for_its_length() {
    let mut w = UploadWorld::new(STARK_SCHEME, 1, 1);
    let proof = w.stark(0);
    w.upload_proof(0, &proof);
    let before = w.bal(&w.solvers[0]);
    let cut = resize_ix(
        &w.solver(0),
        &w.bounty,
        &w.upload(0),
        (proof.len() - 32) as u32,
    );
    w.send_big_err(0, &[cut, w.submit_ix(0)], 2, custom(INVALID_PROOF_LENGTH));
    assert_eq!(w.bal(&w.solvers[0]), before);
    assert_eq!(
        w.upload_state(0).proof,
        proof,
        "the cut was undone with the rest"
    );
}

// ---------------------------------------------------------------------------
// Row 46
// ---------------------------------------------------------------------------

fn gift(w: &mut UploadWorld, from: usize, to: &Address, lamports: u64) {
    let mut data = 2u32.to_le_bytes().to_vec();
    data.extend_from_slice(&lamports.to_le_bytes());
    let ix = Instruction {
        program_id: system_program(),
        accounts: vec![
            AccountMeta::new(w.solver(from), true),
            AccountMeta::new(*to, false),
        ],
        data,
    };
    let kp = w.keypair(from);
    w.env.send_ok(&[ix], &[&kp]);
}

#[test]
fn attack_row_46_lamports_sent_to_the_address_first_do_not_block_the_upload() {
    // The runtime refuses a new account below the rent of an empty one, so the
    // smallest gift is that deposit.
    for extra in [0u64, 1, 100_000_000] {
        let (mut w, proof) = {
            let mut w = UploadWorld::new(SCHEME, 2, 2);
            let proof = valid_proof(2, &w.solver(0)).to_vec();
            let target = w.upload(0);
            let amount = w.env.rent(0) + extra;
            gift(&mut w, 1, &target, amount);
            assert_eq!(w.env.balance(&target), amount);
            (w, proof)
        };
        let target = w.upload(0);
        let held = w.env.balance(&target);
        let before = w.bal(&w.solvers[0]);
        w.upload_proof(0, &proof);
        let size = HEADER + proof.len();
        let a = w.env.account(&target).unwrap();
        assert_eq!(a.owner, program_id(), "extra {extra}");
        assert_eq!(a.data.len(), size);
        assert_eq!(a.lamports, w.env.rent(size).max(held));
        assert_eq!(UploadState::parse(&a.data).solver, w.solver(0));
        // The upload works: the proof wins, and the close returns everything,
        // the gift included.
        w.env
            .send_ok(&[w.submit_ix(0), w.close_upload_ix(0)], &[&w.solvers[0]]);
        assert_eq!(
            w.bal(&w.solvers[0]),
            before + held + PRIZE - w.rw,
            "extra {extra}"
        );
        w.env.assert_gone(&target);
    }
}

#[test]
fn attack_row_46_lamports_sent_to_the_winner_record_first_do_not_block_the_submit() {
    let (mut w, _) = victim_world();
    let record = w.record(0);
    let amount = w.env.rent(0) + 7;
    gift(&mut w, 1, &record, amount);
    let before = w.bal(&w.solvers[0]);
    w.env.send_ok(&[w.submit_ix(0)], &[&w.solvers[0]]);
    // The record's deposit is topped up from the gift: the solver pays the rest.
    assert_eq!(
        w.bal(&w.solvers[0]),
        before + PRIZE - w.rw.saturating_sub(amount)
    );
    assert_eq!(w.env.balance(&record), w.rw.max(amount));
}

#[test]
fn attack_row_46_lamports_sent_in_the_middle_of_a_growth_do_not_block_it() {
    let mut w = UploadWorld::new(STARK_SCHEME, 1, 2);
    let target = w.upload(0);
    let kp = w.keypair(0);
    w.env.send_ok(&[w.resize_ix(0, 40_000)], &[&kp]);
    assert_eq!(w.env.account(&target).unwrap().data.len(), MAX_GROWTH);
    // A gift that covers part of the next deposit, and one that covers all of it.
    for amount in [1_234_567u64, 5 * SOL] {
        gift(&mut w, 1, &target, amount);
        let len = w.env.account(&target).unwrap().data.len();
        w.env.send_ok(&[w.resize_ix(0, 40_000)], &[&kp]);
        let a = w.env.account(&target).unwrap();
        assert_eq!(a.data.len(), len + MAX_GROWTH.min(HEADER + 40_000 - len));
        assert!(a.lamports >= w.env.rent(a.data.len()));
    }
}
