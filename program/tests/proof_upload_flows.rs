//! Whole lifecycles of proof uploads in LiteSVM, on the build with the devnet
//! test keys and the real SPL Token, Token-2022 and Associated Token Account
//! programs, with the clock moved across the expiry (spec 15.10, 15.13 "Flows",
//! 15.17 "Tests" > "Upload"):
//!
//! - a real STARK proof through `resize_proof_upload` (five instructions in one
//!   transaction), `write_proof_upload` (chunks in reverse order),
//!   `submit_uploaded_proof_*` and `close_proof_upload`, for SOL, SPL Token and
//!   Token-2022, with the balances;
//! - an upload of Groth16 and PLONK proofs through the same instructions;
//! - an upload opened, written out of order, cut and grown again; closed and
//!   opened again in one transaction; one that holds lamports before it is
//!   opened; the largest proof;
//! - the clock moved across the expiry, and a bounty created again at the same
//!   address, in a later slot and in the same one.
//!
//! The fee payer of every transaction is the test's own payer, so the balances
//! of the creator and the solvers change only by what the program moves.

mod common;

use common::code::*;
use common::plonk::*;
use common::proof::*;
use common::token::*;
use common::upload::*;
use common::*;
use solana_keypair::Keypair;
use solana_signer::Signer;

fn counters_of(w: &UploadWorld) -> (u8, u8) {
    let data = w.env.account(&w.bounty).expect("bounty exists").data;
    let (winners_len, claimed, ..) = counters(&data);
    (winners_len, claimed)
}

// ===========================================================================
// SOL
// ===========================================================================

#[test]
fn upload_flow_sol_a_stark_proof_wins_through_resize_write_submit_and_close() {
    let mut w = UploadWorld::new(STARK_SCHEME, 2, 3);
    let proof = w.stark(0);
    let size = HEADER + proof.len();
    let before = w.bal(&w.solvers[0]);
    let bounty_before = w.env.balance(&w.bounty);

    // Five `resize_proof_upload` in one transaction open the account.
    assert_eq!(
        resizes_needed(proof.len()),
        5,
        "spec 15.10: 5 for a proof of 15.17"
    );
    w.open(0, proof.len());
    let up = w.env.account(&w.upload(0)).expect("the upload exists");
    assert_eq!(up.owner, program_id());
    assert_eq!(up.data.len(), size);
    assert_eq!(up.lamports, w.env.rent(size), "the deposit of its size");
    assert_eq!(w.bal(&w.solvers[0]), before - w.env.rent(size));
    let header = w.upload_state(0);
    assert_eq!(
        (header.discriminator, header.version, header.reserved),
        (4, 1, 0)
    );
    assert_eq!(header.bounty, w.bounty);
    assert_eq!(header.solver, w.solver(0));
    assert!(header.proof.iter().all(|b| *b == 0));

    // The chunks arrive in reverse order.
    w.write_all(0, &proof, max_chunk(true, false), true);
    assert_eq!(w.upload_state(0).proof, proof);

    // The winner submits and closes the upload in one transaction.
    let ixs = [w.submit_ix(0), w.close_upload_ix(0)];
    w.send_big_ok(0, &ixs);
    assert_eq!(
        w.bal(&w.solvers[0]),
        before + PRIZE - w.rw,
        "the prize, less the deposit of the record; the upload's rent came back"
    );
    assert_eq!(w.env.balance(&w.bounty), bounty_before - PRIZE);
    assert_eq!(w.env.balance(&w.record(0)), w.rw);
    let record = WinnerState::parse(&w.env.account(&w.record(0)).unwrap().data);
    assert_eq!(record.solver, w.solver(0));
    assert_eq!(record.bounty, w.bounty);
    w.env.assert_gone(&w.upload(0));
    assert_eq!(counters_of(&w), (1, 1));
}

#[test]
fn upload_flow_sol_a_second_submit_from_the_same_wallet_is_already_won() {
    let mut w = UploadWorld::new(STARK_SCHEME, 2, 2);
    let proof = w.stark(0);
    w.upload_proof(0, &proof);
    w.send_big_ok(0, &[w.submit_ix(0)]);
    // The upload is still there (the submit did not change it). A second submit
    // from the same wallet is refused before the proof is verified.
    assert_eq!(w.upload_state(0).proof, proof);
    let before = w.bal(&w.solvers[0]);
    let pool = w.env.balance(&w.bounty);
    w.send_big_err(0, &[w.submit_ix(0)], 1, custom(ALREADY_WON));
    assert_eq!(w.bal(&w.solvers[0]), before);
    assert_eq!(w.env.balance(&w.bounty), pool);
    assert_eq!(counters_of(&w), (1, 1));
    // Closing the upload returns its deposit.
    let size = HEADER + proof.len();
    let kp = w.keypair(0);
    let close = w.close_upload_ix(0);
    w.env.send_ok(&[close], &[&kp]);
    assert_eq!(w.bal(&w.solvers[0]), before + w.env.rent(size));
}

#[test]
fn upload_flow_sol_two_winners_fill_the_bounty_and_a_third_is_full() {
    let mut w = UploadWorld::new(STARK_SCHEME, 2, 3);
    // Interleaved: both solvers open first, and write in turns.
    let proofs: Vec<Vec<u8>> = (0..3).map(|i| w.stark(i)).collect();
    let start: Vec<u64> = (0..3).map(|i| w.bal(&w.solvers[i])).collect();
    w.open(0, proofs[0].len());
    w.open(1, proofs[1].len());
    let chunk = max_chunk(true, false);
    let kps = [w.keypair(0), w.keypair(1)];
    let starts0: Vec<usize> = (0..proofs[0].len()).step_by(chunk).collect();
    let starts1: Vec<usize> = (0..proofs[1].len()).step_by(chunk).collect();
    for k in 0..starts0.len().max(starts1.len()) {
        for (i, starts) in [(0usize, &starts0), (1, &starts1)] {
            if let Some(&start) = starts.get(k) {
                let end = (start + chunk).min(proofs[i].len());
                let ix = w.write_ix(i, start as u32, &proofs[i][start..end]);
                w.env.send_ok(&[ix], &[&kps[i]]);
            }
        }
    }
    for (i, proof) in proofs.iter().enumerate().take(2) {
        assert_eq!(&w.upload_state(i).proof, proof, "upload {i}");
    }
    // The third solver is refused at once, even with a proof uploaded.
    w.upload_proof(2, &proofs[2]);
    let pool = w.env.balance(&w.bounty);
    for i in 0..2 {
        w.send_big_ok(i, &[w.submit_ix(i), w.close_upload_ix(i)]);
        // The deposit of the upload came back, so only the record's is lost.
        assert_eq!(w.bal(&w.solvers[i]), start[i] + PRIZE - w.rw, "solver {i}");
    }
    assert_eq!(w.env.balance(&w.bounty), pool - 2 * PRIZE);
    w.send_big_err(2, &[w.submit_ix(2)], 1, custom(BOUNTY_FULL));
    assert!(w
        .env
        .account(&w.record(2))
        .is_none_or(|a| a.data.is_empty()));
    // Every slot is taken: the creator closes at once and gets the rent back.
    let creator = w.bal(&w.creator);
    let ix = w.close_bounty_ix();
    w.env.send_ok(&[ix], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), creator + w.r);
    w.env.assert_gone(&w.bounty);
}

#[test]
fn upload_flow_sol_the_clock_moves_across_the_expiry() {
    let mut w = UploadWorld::new(STARK_SCHEME, 2, 2);
    let proof = w.stark(0);
    w.upload_proof(0, &proof);
    // The last second before the expiry: the proof still wins.
    w.env.set_time(RD - 1);
    let before = w.bal(&w.solvers[0]);
    w.send_big_ok(0, &[w.submit_ix(0)]);
    assert_eq!(w.bal(&w.solvers[0]), before + PRIZE - w.rw);

    // A second solver uploads and is too late by one second.
    let other = w.stark(1);
    w.upload_proof(1, &other);
    w.env.set_time(RD);
    let before = w.bal(&w.solvers[1]);
    w.send_big_err(1, &[w.submit_ix(1)], 1, custom(BOUNTY_EXPIRED));
    assert_eq!(w.bal(&w.solvers[1]), before);

    // The upload can be written, cut and closed after the expiry.
    let kp = w.keypair(1);
    let ix = w.write_ix(1, 0, &[1, 2, 3]);
    w.env.send_ok(&[ix], &[&kp]);
    let ix = w.resize_ix(1, 100);
    w.env.send_ok(&[ix], &[&kp]);
    assert_eq!(
        w.env.account(&w.upload(1)).unwrap().data.len(),
        HEADER + 100
    );

    // The creator takes back the unwon prize, and the bounty closes.
    let creator = w.bal(&w.creator);
    let ix = w.close_bounty_ix();
    w.env.send_ok(&[ix], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), creator + w.r + PRIZE);
    w.env.assert_gone(&w.bounty);

    // Closing an upload needs no bounty: both uploads go, with all their lamports.
    for i in 0..2 {
        let before = w.bal(&w.solvers[i]);
        let held = w.env.balance(&w.upload(i));
        let kp = w.keypair(i);
        let ix = w.close_upload_ix(i);
        w.env.send_ok(&[ix], &[&kp]);
        assert_eq!(w.bal(&w.solvers[i]), before + held, "solver {i}");
        w.env.assert_gone(&w.upload(i));
    }
    // The record of the winner goes once the bounty is gone.
    let before = w.bal(&w.solvers[0]);
    let kp = w.keypair(0);
    let ix = w.close_record_ix(0);
    w.env.send_ok(&[ix], &[&kp]);
    assert_eq!(w.bal(&w.solvers[0]), before + w.rw);
}

#[test]
fn upload_flow_sol_a_bounty_created_again_is_won_again_through_the_same_upload() {
    let mut w = UploadWorld::new(STARK_SCHEME, 1, 1);
    let proof = w.stark(0);
    w.upload_proof(0, &proof);
    let first_slot = w.env.slot();
    w.send_big_ok(0, &[w.submit_ix(0)]);
    let ix = w.close_bounty_ix();
    w.env.send_ok(&[ix], &[&w.creator]);
    w.env.assert_gone(&w.bounty);

    let args = CreateArgs {
        scheme: STARK_SCHEME,
        max_winners: 1,
        reveal_deadline: RD + 1_000,
        ..CreateArgs::proof(1)
    };

    // The same slot: the old record names it and keeps its wallet out, and the
    // upload, kept, changes nothing about that.
    let again = w.env.create(&w.creator, &args);
    assert_eq!(again, w.bounty);
    assert_eq!(w.env.bounty_state(&w.bounty).created_slot, first_slot);
    w.send_big_err(0, &[w.submit_ix(0)], 1, custom(ALREADY_WON));
    let ix = w.close_bounty_ix();
    // Nothing is won, so the expiry has to come first.
    w.env.send_err(
        std::slice::from_ref(&ix),
        &[&w.creator],
        0,
        custom(CLOSE_NOT_ALLOWED),
    );
    w.env.set_time(RD + 1_000);
    w.env.send_ok(&[ix], &[&w.creator]);
    w.env.assert_gone(&w.bounty);

    // A later slot: the same wallet wins again with the same upload.
    w.env.set_slot(first_slot + 10);
    w.env.set_time(NOW + 50);
    let again = w.env.create(
        &w.creator,
        &CreateArgs {
            reveal_deadline: NOW + 100_000,
            ..args
        },
    );
    assert_eq!(again, w.bounty);
    assert_eq!(w.env.bounty_state(&w.bounty).created_slot, first_slot + 10);
    assert_eq!(
        w.upload_state(0).proof,
        proof,
        "the upload outlived the instance"
    );
    let before = w.bal(&w.solvers[0]);
    w.send_big_ok(0, &[w.submit_ix(0)]);
    assert_eq!(
        w.bal(&w.solvers[0]),
        before + PRIZE,
        "the record is rewritten in place"
    );
    assert_eq!(
        WinnerState::parse(&w.env.account(&w.record(0)).unwrap().data).bounty_created_slot,
        first_slot + 10
    );
}

// ===========================================================================
// Other schemes through the same instructions
// ===========================================================================

#[test]
fn upload_flow_sol_a_groth16_proof_wins_through_an_upload() {
    let mut w = UploadWorld::new(SCHEME, 1, 1);
    let proof = w.env_proof(0);
    assert_eq!(proof.len(), PROOF_LEN);
    let before = w.bal(&w.solvers[0]);
    w.upload_proof(0, &proof);
    assert_eq!(
        w.env.account(&w.upload(0)).unwrap().data.len(),
        HEADER + PROOF_LEN
    );
    let ixs = [w.submit_ix(0), w.close_upload_ix(0)];
    let kp = w.keypair(0);
    w.env.send_ok(&ixs, &[&kp]);
    assert_eq!(w.bal(&w.solvers[0]), before + PRIZE - w.rw);
    w.env.assert_gone(&w.upload(0));
}

#[test]
fn upload_flow_sol_a_plonk_proof_wins_through_an_upload() {
    // The committed proof is for the wallet of the seed 0x51.
    let mut w = UploadWorld::new(PLONK_SCHEME, 1, 0);
    let kp = Keypair::new_from_array([0x51; 32]);
    w.env.svm.airdrop(&kp.pubkey(), 10 * SOL).unwrap();
    w.solvers.push(kp);
    let proof = vector("valid", 2).proof;
    let before = w.bal(&w.solvers[0]);
    w.upload_proof(0, &proof);
    w.send_big_ok(0, &[w.submit_ix(0), w.close_upload_ix(0)]);
    assert_eq!(w.bal(&w.solvers[0]), before + PRIZE - w.rw);
}

// ===========================================================================
// The upload itself
// ===========================================================================

#[test]
fn upload_flow_several_resizes_in_one_transaction_reach_the_length_step_by_step() {
    let mut w = UploadWorld::new(STARK_SCHEME, 1, 1);
    let kp = w.keypair(0);
    for n in 1..=5usize {
        let ixs: Vec<_> = (0..n).map(|_| w.resize_ix(0, 50_000)).collect();
        w.env.send_ok(&ixs, &[&kp]);
        let len = w.env.account(&w.upload(0)).unwrap().data.len();
        // From n = 1 each transaction adds its own n instructions, at most
        // 10,240 bytes each, until the length asked for.
        assert!(len <= HEADER + 50_000, "n {n}");
        if n == 1 {
            assert_eq!(len, MAX_GROWTH);
        }
        assert_eq!(
            w.env.balance(&w.upload(0)),
            w.env.rent(len),
            "deposit of {len}"
        );
    }
    assert_eq!(
        w.env.account(&w.upload(0)).unwrap().data.len(),
        HEADER + 50_000
    );
}

#[test]
fn upload_flow_the_largest_proof_fits_an_upload_of_48728_bytes() {
    // Spec 15.17: the most a proof has, 48,660 bytes, in an account of 48,728.
    let mut w = UploadWorld::new(STARK_SCHEME, 1, 1);
    let padded = pattern(48_660, 6);
    w.upload_proof(0, &padded);
    let a = w.env.account(&w.upload(0)).unwrap();
    assert_eq!(a.data.len(), 48_728);
    assert_eq!(a.lamports, w.env.rent(48_728));
    assert_eq!(w.upload_state(0).proof, padded);
    // Bytes that no proof needs are refused by the verifier, and the bounty is untouched.
    let before = w.env.balance(&w.bounty);
    w.send_big_err(0, &[w.submit_ix(0)], 1, custom(INVALID_PROOF));
    assert_eq!(w.env.balance(&w.bounty), before);
}

#[test]
fn upload_flow_an_upload_is_opened_written_out_of_order_cut_and_grown_again() {
    let mut w = UploadWorld::new(STARK_SCHEME, 1, 1);
    let kp = w.keypair(0);
    let data = pattern(12_000, 8);
    w.open(0, data.len());
    // Out of order, with an overlap and a repeat.
    for (start, end) in [
        (9_000usize, 12_000usize),
        (0, 4_000),
        (3_500, 9_100),
        (0, 4_000),
    ] {
        let ix = w.write_ix(0, start as u32, &data[start..end]);
        w.env.send_ok(&[ix], &[&kp]);
    }
    // `open` asked for 12,000 in one transaction: the first creation gave 10,240
    // in all, and each further instruction up to the length. Check what it holds.
    assert_eq!(w.upload_state(0).proof, data);
    let rent_full = w.env.balance(&w.upload(0));

    // Cut at once to 5,000, in one instruction.
    let ix = w.resize_ix(0, 5_000);
    w.env.send_ok(&[ix], &[&kp]);
    let cut = w.upload_state(0);
    assert_eq!(
        cut.proof,
        data[..5_000].to_vec(),
        "the bytes that remain keep their value"
    );
    assert_eq!(
        w.env.balance(&w.upload(0)),
        rent_full,
        "the surplus stays until the close"
    );

    // Grown again, with two instructions in one transaction: the bytes cut
    // away come back as zeros, and the bytes that remained are kept.
    let ixs = [w.resize_ix(0, 12_000), w.resize_ix(0, 12_000)];
    w.env.send_ok(&ixs, &[&kp]);
    let grown = w.upload_state(0);
    assert_eq!(grown.proof.len(), 12_000);
    assert_eq!(&grown.proof[..5_000], &data[..5_000]);
    assert!(
        grown.proof[5_000..].iter().all(|b| *b == 0),
        "new bytes are zero"
    );
}

#[test]
fn upload_flow_a_cut_and_a_growth_in_one_transaction_leave_zeros_not_the_cut_bytes() {
    let mut w = UploadWorld::new(STARK_SCHEME, 1, 1);
    let kp = w.keypair(0);
    let data = pattern(9_000, 1);
    w.open(0, data.len());
    let ix = w.write_ix(0, 0, &data[..1_000]);
    w.env.send_ok(&[ix], &[&kp]);
    let ix = w.write_ix(0, 1_000, &data[1_000..2_000]);
    w.env.send_ok(&[ix], &[&kp]);
    let ix = w.write_ix(0, 8_000, &data[8_000..9_000]);
    w.env.send_ok(&[ix], &[&kp]);
    // Cut to 500 bytes, then grow to 9,000 again, in one transaction.
    let ixs = [w.resize_ix(0, 500), w.resize_ix(0, 9_000)];
    w.env.send_ok(&ixs, &[&kp]);
    let after = w.upload_state(0);
    assert_eq!(after.proof.len(), 9_000);
    assert_eq!(&after.proof[..500], &data[..500]);
    assert!(
        after.proof[500..].iter().all(|b| *b == 0),
        "nothing of what was cut comes back"
    );
}

#[test]
fn upload_flow_an_upload_is_closed_and_opened_again_in_one_transaction() {
    let mut w = UploadWorld::new(STARK_SCHEME, 1, 1);
    let kp = w.keypair(0);
    let data = pattern(3_000, 2);
    w.open(0, data.len());
    let ix = w.write_ix(0, 0, &data);
    w.env.send_ok(&[ix], &[&kp]);
    let before = w.bal(&w.solvers[0]);
    let ixs = [w.close_upload_ix(0), w.resize_ix(0, 4_000)];
    w.env.send_ok(&ixs, &[&kp]);
    let fresh = w.upload_state(0);
    assert_eq!(fresh.proof.len(), 4_000);
    assert!(fresh.proof.iter().all(|b| *b == 0), "a new, zeroed proof");
    assert_eq!(fresh.solver, w.solver(0));
    // The deposit of 3,068 bytes came back, and one of 4,068 was paid.
    assert_eq!(
        w.bal(&w.solvers[0]),
        before + w.env.rent(HEADER + 3_000) - w.env.rent(HEADER + 4_000)
    );
}

#[test]
fn upload_flow_an_upload_can_be_closed_at_any_time_and_returns_its_surplus() {
    let mut w = UploadWorld::new(STARK_SCHEME, 1, 1);
    let kp = w.keypair(0);
    w.open(0, 8_000);
    let held = w.env.balance(&w.upload(0));
    // A cut keeps the surplus; the close returns it all.
    let ix = w.resize_ix(0, 100);
    w.env.send_ok(&[ix], &[&kp]);
    assert_eq!(w.env.balance(&w.upload(0)), held);
    let before = w.bal(&w.solvers[0]);
    let ix = w.close_upload_ix(0);
    w.env.send_ok(&[ix], &[&kp]);
    assert_eq!(w.bal(&w.solvers[0]), before + held);
    w.env.assert_gone(&w.upload(0));
    // An upload for an address without a bounty costs its owner rent and gives
    // it back: the bounty account may be anything.
    let nowhere = unique();
    let upload = upload_pda(&nowhere, &w.solver(0)).0;
    let before = w.bal(&w.solvers[0]);
    let ix = resize_ix(&w.solver(0), &nowhere, &upload, 1_000);
    w.env.send_ok(&[ix], &[&kp]);
    assert_eq!(w.bal(&w.solvers[0]), before - w.env.rent(HEADER + 1_000));
    let ix = close_upload_ix(&w.solver(0), &upload);
    w.env.send_ok(&[ix], &[&kp]);
    assert_eq!(w.bal(&w.solvers[0]), before);
}

#[test]
fn upload_flow_lamports_at_the_address_before_it_is_opened_do_not_block_it() {
    // Spec 6, row 46, with the runtime's own rent rule: a transfer to a new
    // account has to leave it rent-exempt, so the smallest gift is the deposit
    // of an empty account.
    for extra in [0u64, 1, 5_000_000, 100_000_000] {
        let mut w = UploadWorld::new(STARK_SCHEME, 1, 2);
        let gift = w.env.rent(0) + extra;
        let upload = w.upload(0);
        let attacker = w.solver(1);
        let ix = solana_system_interface_transfer(&attacker, &upload, gift);
        let akp = w.keypair(1);
        w.env.send_ok(&[ix], &[&akp]);
        assert_eq!(w.env.balance(&upload), gift);

        let proof = w.stark(0);
        let size = HEADER + proof.len();
        let before = w.bal(&w.solvers[0]);
        w.open(0, proof.len());
        let a = w.env.account(&upload).unwrap();
        assert_eq!(a.owner, program_id(), "extra {extra}");
        assert_eq!(a.data.len(), size);
        assert_eq!(a.lamports, w.env.rent(size).max(gift));
        // The solver paid what the gift did not cover at each step.
        assert_eq!(
            w.bal(&w.solvers[0]),
            before - (w.env.rent(size).max(gift) - gift),
            "extra {extra}"
        );
        w.write_all(0, &proof, max_chunk(true, false), false);
        w.send_big_ok(0, &[w.submit_ix(0), w.close_upload_ix(0)]);
        // The gift came back to the solver, who won.
        assert_eq!(
            w.bal(&w.solvers[0]),
            before + gift + PRIZE - w.rw,
            "extra {extra}"
        );
    }
}

/// A System Program transfer, encoded by hand: instruction 2 and the amount.
fn solana_system_interface_transfer(
    from: &solana_address::Address,
    to: &solana_address::Address,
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

// ===========================================================================
// Tokens
// ===========================================================================

#[test]
fn upload_token_flow_a_stark_proof_wins_in_every_accepted_mint() {
    for kind in ACCEPTED {
        let mut w = UploadTokenWorld::new(kind, STARK_SCHEME, 2, 2);
        let solver = w.solver(0);
        let dest = w.w.create_ata(&solver);
        let proof = stark_proof(&solver);
        let lamports = w.w.lamports(&w.w.solvers[0]);
        let vault = w.w.tokens(&w.w.vault);
        assert_eq!(vault, 2 * TOKEN_PRIZE);

        w.upload_proof(0, &proof);
        let size = HEADER + proof.len();
        assert_eq!(
            w.w.lamports(&w.w.solvers[0]),
            lamports - w.w.env.rent(size),
            "{kind:?}: the upload's deposit"
        );
        let ixs = [w.submit_ix(0, &dest), w.close_upload_ix(0)];
        w.send_big_ok(0, &ixs);
        assert_eq!(w.w.tokens(&dest), TOKEN_PRIZE, "{kind:?}");
        assert_eq!(w.w.tokens(&w.w.vault), TOKEN_PRIZE, "{kind:?}");
        assert_eq!(
            w.w.lamports(&w.w.solvers[0]),
            lamports - w.rw,
            "{kind:?}: the record's deposit is all it cost"
        );
        assert!(w.w.is_closed(&w.upload(0)));
        assert!(!w.w.is_closed(&w.record(0)));

        // A second submit is refused, and pays nothing.
        w.upload_proof(0, &proof);
        w.send_big_err(0, &[w.submit_ix(0, &dest)], 1, custom(ALREADY_WON));
        assert_eq!(w.w.tokens(&dest), TOKEN_PRIZE, "{kind:?}");
    }
}

#[test]
fn upload_token_flow_a_destination_that_is_not_the_associated_account_is_paid_too() {
    let mut w = UploadTokenWorld::new(MintKind::Token2022, STARK_SCHEME, 1, 1);
    let solver = w.solver(0);
    let dest = w.w.plain_account(&solver, 0);
    let proof = stark_proof(&solver);
    w.upload_proof(0, &proof);
    w.send_big_ok(0, &[w.submit_ix(0, &dest)]);
    assert_eq!(w.w.tokens(&dest), TOKEN_PRIZE);
}

#[test]
fn upload_token_flow_the_clock_moves_across_the_expiry_and_the_creator_is_refunded() {
    for kind in [MintKind::Spl, MintKind::Token2022Allowed] {
        let mut w = UploadTokenWorld::new(kind, STARK_SCHEME, 2, 2);
        let dest: Vec<_> = (0..2)
            .map(|i| {
                let s = w.solver(i);
                w.w.create_ata(&s)
            })
            .collect();
        let proofs: Vec<_> = (0..2).map(|i| stark_proof(&w.solver(i))).collect();
        w.upload_proof(0, &proofs[0]);
        w.upload_proof(1, &proofs[1]);
        w.w.env.set_time(RD - 1);
        w.send_big_ok(0, &[w.submit_ix(0, &dest[0])]);
        w.w.env.set_time(RD);
        w.send_big_err(1, &[w.submit_ix(1, &dest[1])], 1, custom(BOUNTY_EXPIRED));
        assert_eq!(w.w.tokens(&dest[1]), 0);
        // The creator is refunded the unwon prize and the bounty closes.
        let ix = w.w.close_ix(&w.w.creator_ta);
        w.w.env.send_ok(&[ix], &[&w.w.creator]);
        assert_eq!(
            w.w.tokens(&w.w.creator_ta),
            CREATOR_TOKENS - TOKEN_PRIZE,
            "{kind:?}"
        );
        assert!(w.w.is_closed(&w.w.bounty) && w.w.is_closed(&w.w.vault));
        // The uploads close without a bounty.
        for i in 0..2 {
            let kp = w.keypair(i);
            let ix = w.close_upload_ix(i);
            w.w.env.send_ok(&[ix], &[&kp]);
            assert!(w.w.is_closed(&w.upload(i)));
        }
    }
}

#[test]
fn upload_token_flow_a_groth16_proof_wins_in_every_accepted_mint() {
    for kind in ACCEPTED {
        let mut w = UploadTokenWorld::new(kind, SCHEME, 1, 1);
        let solver = w.solver(0);
        let dest = w.w.create_ata(&solver);
        let proof = valid_proof(2, &solver);
        w.upload_proof(0, &proof);
        let ixs = [w.submit_ix(0, &dest), w.close_upload_ix(0)];
        let kp = w.keypair(0);
        w.w.env.send_ok(&ixs, &[&kp]);
        assert_eq!(w.w.tokens(&dest), TOKEN_PRIZE, "{kind:?}");
    }
}

impl UploadWorld {
    /// The Groth16 proof of `solution(2)` for solver `i`.
    fn env_proof(&self, i: usize) -> [u8; PROOF_LEN] {
        valid_proof(2, &self.solver(i))
    }
}
