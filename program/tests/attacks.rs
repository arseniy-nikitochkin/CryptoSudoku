//! One test per row of the threat model (spec 6) that needs no token. Each test
//! attempts the attack with real transactions in LiteSVM, asserts the specific
//! error, and asserts that no balance or state moved. Test names carry the row.

mod common;

use common::*;
use solana_address::Address;
use solana_instruction::Instruction;
use solana_keypair::Keypair;

fn untouched(w: &World, bounty_lamports: u64) {
    assert_eq!(w.bounty_lamports(), bounty_lamports, "bounty balance moved");
}

// ---------------------------------------------------------------------------
// Rows 1 and 2: copying a solution, in flight or landed
// ---------------------------------------------------------------------------

#[test]
fn attack_row_01_copy_a_solution_from_a_landed_reveal() {
    // N = 2, so the attacker's sequence number could still win a slot: only the
    // commitment stands in the way.
    let mut w = World::new(2, 2); // solver 0 honest, solver 1 attacker
    w.commit(0);
    // The attacker commits junk in the commit phase: it has no solution yet.
    let attacker = Keypair::try_from(&w.solvers[1].to_bytes()[..]).unwrap();
    w.env.commit(&attacker, &w.bounty, &[0xAB; 32]);

    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
    // The solution is now public. Commits are closed for good.
    let sol = w.sol();
    let c = commitment(&w.bounty, &pk(&attacker), &sol);
    let ix = commit_ix(&pk(&attacker), &w.bounty, &w.sub(1), &c);
    w.env
        .send_err(&[ix], &[&attacker], 0, custom(code::COMMIT_CLOSED));
    // Revealing the copied solution against the junk commitment fails.
    w.env.send_err(
        &[w.reveal_ix(1)],
        &[&w.solvers[1]],
        0,
        custom(code::COMMITMENT_MISMATCH),
    );
    w.env.set_time(RD + 1);
    let ix = commit_ix(&pk(&attacker), &w.bounty, &w.sub(1), &c);
    w.env
        .send_err(&[ix], &[&attacker], 0, custom(code::COMMIT_CLOSED));
    assert_eq!(w.env.bounty_state(&w.bounty).winners, vec![0]);
}

#[test]
fn attack_row_01_reveal_without_any_commit() {
    let mut w = World::new(1, 2);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    w.env.send_err(
        &[w.reveal_ix(1)],
        &[&w.solvers[1]],
        0,
        InstructionError::InvalidAccountOwner,
    );
}

#[test]
fn attack_row_02_front_run_a_reveal_that_is_still_in_flight() {
    let mut w = World::new(1, 2);
    w.commit(0);
    let attacker = Keypair::try_from(&w.solvers[1].to_bytes()[..]).unwrap();
    w.env.commit(&attacker, &w.bounty, &[0xCD; 32]);
    w.env.set_time(REVEAL_OPENS);
    // The attacker sees the victim's reveal in the mempool and sends the same
    // solution first, from its own address.
    w.env.send_err(
        &[w.reveal_ix(1)],
        &[&w.solvers[1]],
        0,
        custom(code::COMMITMENT_MISMATCH),
    );
    assert_eq!(w.env.sub_state(&w.sub(1)).state, COMMITTED);
    // The victim's transaction still lands and wins.
    w.env
        .send_ok(&[w.reveal_ix(0), w.claim_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.bal(&w.solvers[0]), SOL + PRIZE);
    // An in-flight reveal cannot be replayed under the attacker's signature.
    let sub0 = w.sub(0);
    let stolen = reveal_ix(&pk(&attacker), &w.bounty, &sub0, &w.sol());
    w.env.send_err(
        &[stolen],
        &[&attacker],
        0,
        InstructionError::InvalidAccountOwner,
    );
}

// ---------------------------------------------------------------------------
// Rows 4 and 5: reusing a commitment
// ---------------------------------------------------------------------------

#[test]
fn attack_row_04_reuse_another_solvers_commitment() {
    let mut w = World::new(2, 2);
    w.commit(0);
    // The attacker copies the victim's commitment hash into its own commit.
    let victim_hash = w.env.sub_state(&w.sub(0)).commitment;
    let attacker = Keypair::try_from(&w.solvers[1].to_bytes()[..]).unwrap();
    w.env.commit(&attacker, &w.bounty, &victim_hash);
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
    // With the solution public, the attacker reveals it against the copied hash.
    w.env.send_err(
        &[w.reveal_ix(1)],
        &[&w.solvers[1]],
        0,
        custom(code::COMMITMENT_MISMATCH),
    );
    assert_eq!(w.env.sub_state(&w.sub(1)).state, COMMITTED);
    assert_eq!(w.env.bounty_state(&w.bounty).winners, vec![0]);
}

#[test]
fn attack_row_05_reuse_a_commitment_on_another_bounty() {
    let mut env = Env::new();
    let creator = env.wallet(10 * SOL);
    let solver = env.wallet(SOL);
    let a = env.create(&creator, &CreateArgs::new(1));
    let b = env.create(&creator, &CreateArgs::new(2));
    let sol = solution(2);
    // The solver commits on A properly, and copies the same hash onto B.
    let hash_for_a = commitment(&a, &pk(&solver), &sol);
    env.commit(&solver, &a, &hash_for_a);
    env.commit(&solver, &b, &hash_for_a);
    env.set_time(REVEAL_OPENS);
    let sub_b = submission_pda(&b, &pk(&solver)).0;
    let ix = reveal_ix(&pk(&solver), &b, &sub_b, &sol);
    env.send_err(&[ix], &[&solver], 0, custom(code::COMMITMENT_MISMATCH));
    // On A the same solution works.
    let sub_a = submission_pda(&a, &pk(&solver)).0;
    env.send_ok(&[reveal_ix(&pk(&solver), &a, &sub_a, &sol)], &[&solver]);
}

// ---------------------------------------------------------------------------
// Rows 6 and 7: junk commits, outbidding at reveal time
// ---------------------------------------------------------------------------

#[test]
fn attack_row_06_junk_commits_to_take_low_sequence_numbers() {
    let mut w = World::new(1, 4);
    for i in 0..3 {
        let kp = Keypair::try_from(&w.solvers[i].to_bytes()[..]).unwrap();
        w.env.commit(&kp, &w.bounty, &[i as u8 + 1; 32]);
    }
    w.commit(3);
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(3)], &[&w.solvers[3]]);
    assert_eq!(w.env.bounty_state(&w.bounty).winners, vec![3]);
    // Won prizes wait for the deadline but are not lost.
    w.env
        .send_err(&[w.claim_ix(3)], &[], 0, custom(code::CLAIM_NOT_OPEN));
    w.env.set_time(RD);
    // The creator's refund covers unwon prizes only: none here.
    let creator_before = w.bal(&w.creator);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(
        w.bal(&w.creator),
        creator_before,
        "no refund, bounty stays open"
    );
    assert_eq!(w.bounty_lamports(), w.r + PRIZE);
    w.env.send_ok(&[w.claim_ix(3)], &[]);
    assert_eq!(w.bal(&w.solvers[3]), SOL + PRIZE);
}

#[test]
fn attack_row_07_outbid_others_at_reveal_time() {
    let mut w = World::new(1, 2);
    w.commit(0); // seq 0: honest
    w.commit(1); // seq 1: reveals first, with a better fee
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(1)], &[&w.solvers[1]]);
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.env.bounty_state(&w.bounty).winners, vec![0]);
    // The first to reveal is not paid: its number was displaced.
    w.env
        .send_err(&[w.claim_ix(1)], &[], 0, custom(code::NOT_A_WINNER));
    w.env.set_time(RD);
    w.env
        .send_err(&[w.claim_ix(1)], &[], 0, custom(code::NOT_A_WINNER));
    let before = w.bal(&w.solvers[1]);
    w.env.send_ok(&[w.claim_ix(0)], &[]);
    assert_eq!(w.bal(&w.solvers[0]), SOL + PRIZE);
    assert_eq!(w.bal(&w.solvers[1]), before);
}

// ---------------------------------------------------------------------------
// Row 8: claim twice
// ---------------------------------------------------------------------------

#[test]
fn attack_row_08_claim_twice() {
    let mut w = World::new(2, 1);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    w.env
        .send_ok(&[w.reveal_ix(0), w.claim_ix(0)], &[&w.solvers[0]]);
    let solver_after = w.bal(&w.solvers[0]);
    let bounty_after = w.bounty_lamports();
    assert_eq!(bounty_after, w.r + PRIZE);

    // The same claim again: the submission is gone.
    w.env.send_err(
        &[w.claim_ix(0)],
        &[],
        0,
        InstructionError::InvalidAccountOwner,
    );
    // Refunding lamports to the closed address does not bring it back.
    let sub = w.sub(0);
    w.env.svm.airdrop(&sub, w.env.rent(0)).unwrap();
    w.env.send_err(
        &[w.claim_ix(0)],
        &[],
        0,
        InstructionError::InvalidAccountOwner,
    );
    // Re-creating it with a commit is impossible: commits are closed.
    let attacker = Keypair::try_from(&w.solvers[0].to_bytes()[..]).unwrap();
    let ix = commit_ix(&pk(&attacker), &w.bounty, &sub, &[7; 32]);
    w.env
        .send_err(&[ix], &[&attacker], 0, custom(code::COMMIT_CLOSED));
    assert_eq!(w.bal(&w.solvers[0]), solver_after);
    untouched(&w, bounty_after);
    assert_eq!(w.env.bounty_state(&w.bounty).claimed, 1);
}

// ---------------------------------------------------------------------------
// Row 9: close another solver's submission
// ---------------------------------------------------------------------------

#[test]
fn attack_row_09_close_another_solvers_submission() {
    let mut w = World::new(1, 2);
    w.commit(0);
    let victim_sub = w.sub(0);
    let attacker = Keypair::try_from(&w.solvers[1].to_bytes()[..]).unwrap();
    let victim = pk(&w.solvers[0]);
    let before = (
        w.bal(&w.solvers[0]),
        w.bal(&w.solvers[1]),
        w.env.balance(&victim_sub),
    );

    // The attacker signs, names the victim's submission.
    let ix = close_submission_ix(&pk(&attacker), &victim_sub, &w.bounty);
    w.env
        .send_err(&[ix], &[&attacker], 0, InstructionError::InvalidSeeds);
    // The attacker names the victim as solver but cannot sign for them.
    let mut ix = close_submission_ix(&victim, &victim_sub, &w.bounty);
    ix.accounts[0].is_signer = false;
    w.env
        .send_err(&[ix], &[], 0, InstructionError::MissingRequiredSignature);
    // Same for a forged "solver" field inside the stored account.
    w.env.patch(&victim_sub, |a| {
        a.data[36..68].copy_from_slice(pk(&attacker).as_ref());
    });
    let ix = close_submission_ix(&pk(&attacker), &victim_sub, &w.bounty);
    w.env
        .send_err(&[ix], &[&attacker], 0, InstructionError::InvalidSeeds);
    assert_eq!(
        (
            w.bal(&w.solvers[0]),
            w.bal(&w.solvers[1]),
            w.env.balance(&victim_sub)
        ),
        before
    );
}

// ---------------------------------------------------------------------------
// Row 10: fake bounty, someone else's submission, fake system program
// ---------------------------------------------------------------------------

/// A copy of the real bounty's account at `addr`, with a new owner.
fn fake_bounty(w: &mut World, addr: Address, owner: Address, lamports: u64) {
    let mut acct = w.env.account(&w.bounty).unwrap();
    acct.owner = owner;
    acct.lamports = lamports;
    w.env.put(&addr, acct);
}

#[test]
fn attack_row_10_fake_bounty_at_an_address_that_is_not_the_pda() {
    let mut w = World::new(1, 1);
    w.commit(0);
    // The attacker plants a bounty-shaped account of this program at a random
    // address, full of lamports, and points instructions at it.
    let fake = Address::new_unique();
    fake_bounty(&mut w, fake, program_id(), 50 * SOL);
    w.env.set_time(REVEAL_OPENS);
    let sub = w.sub(0);
    let solver = pk(&w.solvers[0]);
    let reveal = reveal_ix(&solver, &fake, &sub, &w.sol());
    w.env.send_err(
        &[reveal],
        &[&w.solvers[0]],
        0,
        InstructionError::InvalidSeeds,
    );
    let claim = claim_ix(&solver, &fake, &sub);
    w.env
        .send_err(&[claim], &[], 0, InstructionError::InvalidSeeds);
    let close = close_bounty_ix(&pk(&w.creator), &fake);
    w.env
        .send_err(&[close], &[&w.creator], 0, InstructionError::InvalidSeeds);
}

#[test]
fn attack_row_10_fake_bounty_owned_by_another_program() {
    let mut w = World::new(1, 1);
    w.commit(0);
    let other_program = Address::new_unique();
    // At the real address, so only the owner differs.
    let real = w.bounty;
    let saved = w.env.account(&real).unwrap();
    w.env.patch(&real, |a| a.owner = other_program);
    w.env.set_time(REVEAL_OPENS);
    let solver = pk(&w.solvers[0]);
    let sub = w.sub(0);
    let reveal = reveal_ix(&solver, &real, &sub, &w.sol());
    w.env.send_err(
        &[reveal],
        &[&w.solvers[0]],
        0,
        InstructionError::InvalidAccountOwner,
    );
    let claim = claim_ix(&solver, &real, &sub);
    w.env
        .send_err(&[claim], &[], 0, InstructionError::InvalidAccountOwner);
    let close = close_bounty_ix(&pk(&w.creator), &real);
    w.env.send_err(
        &[close],
        &[&w.creator],
        0,
        InstructionError::InvalidAccountOwner,
    );
    w.env.put(&real, saved);
}

#[test]
fn attack_row_10_someone_elses_submission() {
    let mut w = World::new(1, 2);
    w.commit(0);
    w.commit(1);
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
    let victim_sub = w.sub(0);
    let thief = pk(&w.solvers[1]);

    // Reveal and claim with the victim's submission and the thief's address.
    let ix = reveal_ix(&thief, &w.bounty, &victim_sub, &w.sol());
    w.env
        .send_err(&[ix], &[&w.solvers[1]], 0, InstructionError::InvalidSeeds);
    let ix = claim_ix(&thief, &w.bounty, &victim_sub);
    w.env
        .send_err(&[ix], &[], 0, InstructionError::InvalidSeeds);
    // The submission of another bounty with the same solver.
    let later = CreateArgs {
        commit_deadline: RD,
        reveal_deadline: RD + 100_000,
        ..CreateArgs::new(2)
    };
    let other = w.env.create(&w.creator, &later);
    let ix = claim_ix(&pk(&w.solvers[0]), &other, &victim_sub);
    w.env
        .send_err(&[ix], &[], 0, InstructionError::InvalidSeeds);
    assert_eq!(w.bal(&w.solvers[1]), SOL - w.rs);
}

#[test]
fn attack_row_10_fake_submission_owned_by_another_program_or_the_system_program() {
    let mut w = World::new(1, 1);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
    let sub = w.sub(0);
    let saved = w.env.account(&sub).unwrap();
    for owner in [Address::new_unique(), system_program()] {
        w.env.patch(&sub, |a| a.owner = owner);
        w.env.send_err(
            &[w.claim_ix(0)],
            &[],
            0,
            InstructionError::InvalidAccountOwner,
        );
    }
    w.env.put(&sub, saved);
    w.env.send_ok(&[w.claim_ix(0)], &[]);
}

#[test]
fn attack_row_10_fake_system_program() {
    let mut env = Env::new();
    let creator = env.wallet(10 * SOL);
    let fake = Address::new_unique();
    let args = CreateArgs::new(1);
    let bounty = bounty_pda(&pk(&creator), 1).0;
    let mut ix = create_ix(&pk(&creator), &bounty, &args);
    ix.accounts[2].pubkey = fake;
    env.send_err(&[ix], &[&creator], 0, InstructionError::IncorrectProgramId);

    let mut w = World::new(1, 1);
    let sub = w.sub(0);
    let c = commitment(&w.bounty, &pk(&w.solvers[0]), &w.sol());
    let mut ix = commit_ix(&pk(&w.solvers[0]), &w.bounty, &sub, &c);
    ix.accounts[3].pubkey = fake;
    w.env.send_err(
        &[ix],
        &[&w.solvers[0]],
        0,
        InstructionError::IncorrectProgramId,
    );
}

// ---------------------------------------------------------------------------
// Row 12: SOL instructions on a token bounty
// ---------------------------------------------------------------------------

#[test]
fn attack_row_12_sol_instructions_on_a_bounty_of_another_asset() {
    for asset in [1u8, 2] {
        let mut w = World::new(1, 1);
        w.commit(0);
        w.env.set_time(REVEAL_OPENS);
        w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
        let bounty = w.bounty;
        w.env.patch(&bounty, |a| a.data[3] = asset);
        let before = w.bounty_lamports();
        w.env
            .send_err(&[w.claim_ix(0)], &[], 0, custom(code::WRONG_ASSET));
        w.env.set_time(RD);
        w.env
            .send_err(&[w.close_ix()], &[&w.creator], 0, custom(code::WRONG_ASSET));
        untouched(&w, before);
    }
}

// ---------------------------------------------------------------------------
// Row 13: a Submission where a Bounty is expected, and the reverse
// ---------------------------------------------------------------------------

#[test]
fn attack_row_13_submission_where_a_bounty_is_expected_and_the_reverse() {
    let mut w = World::new(1, 1);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    let solver = pk(&w.solvers[0]);
    let (b, s) = (w.bounty, w.sub(0));
    let bad = InstructionError::InvalidAccountData;

    // reveal
    w.env.send_err(
        &[reveal_ix(&solver, &s, &b, &w.sol())],
        &[&w.solvers[0]],
        0,
        bad.clone(),
    );
    // commit: the Submission in the Bounty slot
    let c = commitment(&b, &solver, &w.sol());
    w.env.send_err(
        &[commit_ix(&solver, &s, &s, &c)],
        &[&w.solvers[0]],
        0,
        bad.clone(),
    );
    // Bounty in the Submission slot of commit hits the PDA check first.
    w.env.set_time(NOW + 5);
    w.env.send_err(
        &[commit_ix(&solver, &b, &b, &c)],
        &[&w.solvers[0]],
        0,
        InstructionError::InvalidSeeds,
    );
    w.env.set_time(REVEAL_OPENS);

    // claim
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
    w.env
        .send_err(&[claim_ix(&solver, &s, &b)], &[], 0, bad.clone());
    // close_bounty with a Submission
    w.env.set_time(RD);
    w.env.send_err(
        &[close_bounty_ix(&pk(&w.creator), &s)],
        &[&w.creator],
        0,
        bad.clone(),
    );
    // close_submission: Bounty in the Submission slot, and Submission in the
    // Bounty slot (rejected by the stored-address comparison).
    w.env.send_err(
        &[close_submission_ix(&solver, &b, &b)],
        &[&w.solvers[0]],
        0,
        bad,
    );
    w.env.send_err(
        &[close_submission_ix(&solver, &s, &s)],
        &[&w.solvers[0]],
        0,
        custom(code::BOUNTY_MISMATCH),
    );
}

// ---------------------------------------------------------------------------
// Row 14: re-initialize a live bounty
// ---------------------------------------------------------------------------

#[test]
fn attack_row_14_reinitialize_a_live_bounty() {
    let mut w = World::new(2, 1);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
    let snapshot = w.env.account(&w.bounty).unwrap();

    // The same creator re-creates (creator, id) with other terms.
    let evil = CreateArgs {
        max_winners: 1,
        prize: 1,
        commit_deadline: RD + 10,
        reveal_deadline: RD + 100_000,
        ..CreateArgs::new(1)
    };
    let ix = create_ix(&pk(&w.creator), &w.bounty, &evil);
    w.env.send_err(
        &[ix],
        &[&w.creator],
        0,
        InstructionError::AccountAlreadyInitialized,
    );
    assert_eq!(w.env.account(&w.bounty).unwrap(), snapshot);

    // Another wallet cannot reach the address with its own key.
    let stranger = w.env.wallet(SOL);
    let ix = create_ix(&pk(&stranger), &w.bounty, &evil);
    w.env
        .send_err(&[ix], &[&stranger], 0, InstructionError::InvalidSeeds);
    assert_eq!(w.env.account(&w.bounty).unwrap(), snapshot);
}

// ---------------------------------------------------------------------------
// Row 15: leftover submission against a re-created bounty
// ---------------------------------------------------------------------------

#[test]
fn attack_row_15_use_a_leftover_submission_after_the_bounty_is_recreated() {
    // Instance 1: N = 1. A (seq 0) wins, B (seq 1) reveals and is displaced,
    // E (seq 2) never reveals. B and E leave their submissions behind.
    let mut w = World::new(1, 3);
    for i in 0..3 {
        w.commit(i);
    }
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(1)], &[&w.solvers[1]]);
    w.env
        .send_ok(&[w.reveal_ix(0), w.claim_ix(0)], &[&w.solvers[0]]);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    w.env.assert_gone(&w.bounty);
    assert_eq!(w.env.sub_state(&w.sub(1)).state, VERIFIED);

    // Instance 2 at the same address, in a later slot. D (seq 1 of the new
    // instance) wins; C commits as seq 0.
    w.env.set_slot(SLOT + 100);
    w.env.set_time(RD + 10);
    let args = CreateArgs {
        commit_deadline: RD + 1_000,
        reveal_deadline: RD + 100_000,
        ..CreateArgs::new(1)
    };
    let again = w.env.create(&w.creator, &args);
    assert_eq!(again, w.bounty);
    let d = w.env.wallet(SOL);
    let c = w.env.wallet(SOL);
    w.env.commit_solution(&c, &w.bounty, &solution(2));
    w.env.commit_solution(&d, &w.bounty, &solution(2));
    w.env.set_time(RD + 1_000 + REVEAL_GAP);
    let d_sub = submission_pda(&w.bounty, &pk(&d)).0;
    w.env.send_ok(
        &[reveal_ix(&pk(&d), &w.bounty, &d_sub, &solution(2))],
        &[&d],
    );
    assert_eq!(w.env.bounty_state(&w.bounty).winners, vec![1]);
    let pool = w.bounty_lamports();

    // B's leftover is Verified with seq 1, which is now in the winners list.
    // Without the slot check B would take D's prize.
    w.env
        .send_err(&[w.claim_ix(1)], &[], 0, custom(code::STALE_SUBMISSION));
    // E's leftover is still Committed; its commitment is valid for this address.
    w.env.send_err(
        &[w.reveal_ix(2)],
        &[&w.solvers[2]],
        0,
        custom(code::STALE_SUBMISSION),
    );
    untouched(&w, pool);

    // Both leftovers can be closed, rent back to their solvers.
    for i in [1usize, 2] {
        let before = w.bal(&w.solvers[i]);
        w.env.send_ok(&[w.close_sub_ix(i)], &[&w.solvers[i]]);
        assert_eq!(w.bal(&w.solvers[i]), before + w.rs);
    }
}

// ---------------------------------------------------------------------------
// Row 16: pre-funded addresses
// ---------------------------------------------------------------------------

#[test]
fn attack_row_16_prefund_the_bounty_address_before_creation() {
    for extra in [0u64, 1_234_567] {
        let mut env = Env::new();
        let creator = env.wallet(10 * SOL);
        let bounty = bounty_pda(&pk(&creator), 9).0;
        let r = env.rent(BOUNTY_LEN);
        let prefund = env.rent(0) + extra;
        // A real transfer from another wallet.
        env.svm.airdrop(&bounty, prefund).unwrap();
        assert_eq!(env.balance(&bounty), prefund);

        let before = env.balance(&pk(&creator));
        let args = CreateArgs::new(9);
        env.create(&creator, &args);
        let acct = env.account(&bounty).unwrap();
        assert_eq!(acct.owner, program_id());
        assert_eq!(acct.data, args.expected(&pk(&creator), SLOT).bytes());
        let held = prefund.max(r);
        assert_eq!(acct.lamports, held + PRIZE);
        assert_eq!(
            env.balance(&pk(&creator)),
            before - (held - prefund) - PRIZE
        );
    }
}

#[test]
fn attack_row_16_prefund_the_submission_address_before_commit() {
    let mut w = World::new(1, 1);
    let sub = w.sub(0);
    let prefund = w.env.rent(0);
    w.env.svm.airdrop(&sub, prefund).unwrap();
    w.commit(0);
    let state = w.env.sub_state(&sub);
    assert_eq!((state.seq, state.state), (0, COMMITTED));
    assert_eq!(w.env.balance(&sub), w.rs);
    assert_eq!(w.bal(&w.solvers[0]), SOL - (w.rs - prefund));
}

// ---------------------------------------------------------------------------
// Row 18: overflow of a total, a counter or the winners list
// ---------------------------------------------------------------------------

#[test]
fn attack_row_18_overflow_the_total_the_counter_and_the_winners_list() {
    let mut env = Env::new();
    let creator = env.wallet(10 * SOL);
    // Total.
    let args = CreateArgs {
        prize: (u64::MAX / 2) + 1,
        max_winners: 2,
        ..CreateArgs::new(1)
    };
    let bounty = bounty_pda(&pk(&creator), 1).0;
    env.send_err(
        &[create_ix(&pk(&creator), &bounty, &args)],
        &[&creator],
        0,
        custom(code::AMOUNT_OVERFLOW),
    );
    assert!(env.account(&bounty).is_none());
    // Winners.
    let args = CreateArgs {
        max_winners: 33,
        ..CreateArgs::new(1)
    };
    env.send_err(
        &[create_ix(&pk(&creator), &bounty, &args)],
        &[&creator],
        0,
        custom(code::INVALID_WINNER_COUNT),
    );

    // Counter at its maximum.
    let mut w = World::new(1, 1);
    let bounty = w.bounty;
    w.env.patch(&bounty, |a| {
        a.data[148..152].copy_from_slice(&u32::MAX.to_le_bytes())
    });
    let solver = pk(&w.solvers[0]);
    let c = commitment(&bounty, &solver, &w.sol());
    let ix = commit_ix(&solver, &bounty, &w.sub(0), &c);
    w.env.send_err(
        &[ix],
        &[&w.solvers[0]],
        0,
        InstructionError::ArithmeticOverflow,
    );

    // Winners list at its maximum of 32: a lower number replaces the highest.
    let mut w = World::new(32, 1);
    let bounty = w.bounty;
    w.commit(0);
    w.env.patch(&bounty, |a| {
        a.data[6] = 32;
        for i in 0..32usize {
            a.data[152 + 4 * i..156 + 4 * i].copy_from_slice(&(i as u32 + 1).to_le_bytes());
        }
        a.data[148..152].copy_from_slice(&40u32.to_le_bytes());
    });
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
    let winners = w.env.bounty_state(&bounty).winners;
    assert_eq!(winners, (0..32).collect::<Vec<u32>>());
}

// ---------------------------------------------------------------------------
// Row 19: creator withdraws early or takes won prizes
// ---------------------------------------------------------------------------

#[test]
fn attack_row_19_creator_withdraws_early_or_takes_back_won_prizes() {
    let mut w = World::new(2, 2);
    w.commit(0);
    w.commit(1);
    let creator_before = w.bal(&w.creator);
    let pool = w.bounty_lamports();

    // No close in the commit phase or the reveal phase.
    for t in [NOW + 1, CD, REVEAL_OPENS] {
        w.env.set_time(t);
        w.env.send_err(
            &[w.close_ix()],
            &[&w.creator],
            0,
            custom(code::CLOSE_NOT_ALLOWED),
        );
    }
    // There is no cancel or any other instruction.
    for d in [12u8, 13, 100, 255] {
        let ix = Instruction {
            program_id: program_id(),
            accounts: vec![],
            data: vec![d],
        };
        w.env
            .send_err(&[ix], &[], 0, InstructionError::InvalidInstructionData);
    }
    assert_eq!(w.bal(&w.creator), creator_before);
    untouched(&w, pool);

    // One winner revealed (seq 1 is below N = 2, so it may be paid at once),
    // another prize unwon. After the deadline the creator gets only the unwon one.
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(1)], &[&w.solvers[1]]);
    w.env.set_time(RD);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), creator_before + PRIZE);
    assert_eq!(w.bounty_lamports(), w.r + PRIZE, "the won prize stays");
    // Closing again, or by anyone else, moves nothing.
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), creator_before + PRIZE);
    let stranger = w.env.wallet(SOL);
    let ix = close_bounty_ix(&pk(&stranger), &w.bounty);
    w.env
        .send_err(&[ix], &[&stranger], 0, InstructionError::IncorrectAuthority);
    assert_eq!(w.bounty_lamports(), w.r + PRIZE);
    // The winner still collects.
    w.env.send_ok(&[w.claim_ix(1)], &[]);
    assert_eq!(w.bal(&w.solvers[1]), SOL + PRIZE);
}

// ---------------------------------------------------------------------------
// Row 22: drain below the rent deposit
// ---------------------------------------------------------------------------

#[test]
fn attack_row_22_drain_a_sol_bounty_below_its_rent_deposit() {
    let mut w = World::new(2, 3);
    for i in 0..3 {
        w.commit(i);
    }
    w.env.set_time(REVEAL_OPENS);
    // N = 2. Seq 2 reveals; seq 0 and seq 1 commit but never reveal.
    w.env.send_ok(&[w.reveal_ix(2)], &[&w.solvers[2]]);
    let mut seen = vec![w.bounty_lamports()];
    w.env.set_time(RD);

    // Every way to pull lamports out: close (repeatedly), claim by a non-winner,
    // claim of an unrevealed submission, claim twice.
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    seen.push(w.bounty_lamports());
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    seen.push(w.bounty_lamports());
    w.env
        .send_err(&[w.claim_ix(0)], &[], 0, custom(code::NOT_VERIFIED));
    w.env
        .send_err(&[w.claim_ix(1)], &[], 0, custom(code::NOT_VERIFIED));
    seen.push(w.bounty_lamports());
    w.env.send_ok(&[w.claim_ix(2)], &[]);
    seen.push(w.bounty_lamports());
    w.env.send_err(
        &[w.claim_ix(2)],
        &[],
        0,
        InstructionError::InvalidAccountOwner,
    );
    seen.push(w.bounty_lamports());
    assert_eq!(
        seen,
        vec![
            w.r + 2 * PRIZE,
            w.r + PRIZE,
            w.r + PRIZE,
            w.r + PRIZE,
            w.r,
            w.r
        ]
    );
    assert!(seen.iter().all(|l| *l >= w.r));
    // Only the final close takes the rent deposit.
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    w.env.assert_gone(&w.bounty);
}

// ---------------------------------------------------------------------------
// Rows 24 and 25: the refund
// ---------------------------------------------------------------------------

#[test]
fn attack_row_24_take_the_refund_twice() {
    let mut w = World::new(3, 1);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
    w.env.set_time(RD);
    let before = w.bal(&w.creator);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), before + 2 * PRIZE);
    assert_eq!(w.env.bounty_state(&w.bounty).refunded, 1);
    // A second and third attempt: nothing more is paid, and the winner's prize
    // stays where it is.
    for _ in 0..2 {
        w.env.send_ok(&[w.close_ix()], &[&w.creator]);
        assert_eq!(w.bal(&w.creator), before + 2 * PRIZE);
        assert_eq!(w.bounty_lamports(), w.r + PRIZE);
    }
    // After the winner is paid, the final close returns only the rent.
    w.env.send_ok(&[w.claim_ix(0)], &[]);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), before + 2 * PRIZE + w.r);
}

#[test]
fn attack_row_25_take_the_refund_before_the_winners_list_is_final() {
    let mut w = World::new(2, 2);
    w.commit(0);
    w.commit(1);
    w.env.set_time(REVEAL_OPENS);
    // One of the two prizes is paid early; the list could still change.
    w.env
        .send_ok(&[w.reveal_ix(0), w.claim_ix(0)], &[&w.solvers[0]]);
    let creator_before = w.bal(&w.creator);
    let pool = w.bounty_lamports();
    for t in [REVEAL_OPENS, RD - 1] {
        w.env.set_time(t);
        w.env.send_err(
            &[w.close_ix()],
            &[&w.creator],
            0,
            custom(code::CLOSE_NOT_ALLOWED),
        );
    }
    assert_eq!(w.bal(&w.creator), creator_before);
    untouched(&w, pool);
    assert_eq!(w.env.bounty_state(&w.bounty).refunded, 0);
    // Once the list is final, the refund and close work.
    w.env.set_time(RD);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), creator_before + PRIZE + w.r);
}

// ---------------------------------------------------------------------------
// Row 27: a mode the program does not implement
// ---------------------------------------------------------------------------

#[test]
fn attack_row_27_create_a_bounty_in_another_mode() {
    let mut env = Env::new();
    let creator = env.wallet(10 * SOL);
    let bounty = bounty_pda(&pk(&creator), 1).0;
    // The default build has no key for any scheme, so mode 1 is refused with
    // `UnsupportedScheme`; an unknown mode, or a scheme with mode 0, with
    // `UnsupportedMode`.
    for (mode, scheme, expected) in [
        (1u8, 0u16, code::UNSUPPORTED_SCHEME),
        (0, 1, code::UNSUPPORTED_MODE),
        (1, 1, code::UNSUPPORTED_SCHEME),
        (2, 0, code::UNSUPPORTED_MODE),
        (2, 1, code::UNSUPPORTED_MODE),
        (255, 0xFFFF, code::UNSUPPORTED_MODE),
    ] {
        let args = CreateArgs {
            mode,
            scheme,
            commit_deadline: if mode == 1 { 0 } else { CD },
            ..CreateArgs::new(1)
        };
        env.send_err(
            &[create_ix(&pk(&creator), &bounty, &args)],
            &[&creator],
            0,
            custom(expected),
        );
        assert!(env.account(&bounty).is_none());
    }
}

#[test]
fn attack_row_27_use_commit_reveal_instructions_on_a_bounty_in_another_mode() {
    let mut w = World::new(1, 3);
    w.commit(0); // committed under mode 0
    w.commit(1);
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(1)], &[&w.solvers[1]]); // verified, winner
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]); // verified, displaces seq 1
                                                        // From here on the bounty claims to be in mode 1.
    let bounty = w.bounty;
    let pool = w.bounty_lamports();

    // Mode 1 is known and 2 and 255 are not: each instruction takes mode 0 only.
    for mode in [1u8, 2, 255] {
        w.env.patch(&bounty, |a| a.data[9] = mode);
        // reveal
        w.env.send_err(
            &[w.reveal_ix(2)],
            &[&w.solvers[2]],
            0,
            custom(code::UNSUPPORTED_MODE),
        );
        // claim
        w.env
            .send_err(&[w.claim_ix(0)], &[], 0, custom(code::UNSUPPORTED_MODE));
        // close_submission, last case (Verified, same instance, not a winner)
        w.env.send_err(
            &[w.close_sub_ix(1)],
            &[&w.solvers[1]],
            0,
            custom(code::UNSUPPORTED_MODE),
        );
    }
    // commit, in the commit phase
    w.env.set_time(NOW + 5);
    let solver = pk(&w.solvers[2]);
    let c = commitment(&bounty, &solver, &w.sol());
    let ix = commit_ix(&solver, &bounty, &w.sub(2), &c);
    for mode in [1u8, 2, 255] {
        w.env.patch(&bounty, |a| a.data[9] = mode);
        w.env.send_err(
            std::slice::from_ref(&ix),
            &[&w.solvers[2]],
            0,
            custom(code::UNSUPPORTED_MODE),
        );
    }
    untouched(&w, pool);
}

#[test]
fn attack_row_27_only_the_last_case_of_close_submission_reads_the_mode() {
    // A Committed submission needs no bounty fact, so it may leave even from a
    // bounty in another mode.
    let mut w = World::new(1, 1);
    w.commit(0);
    let bounty = w.bounty;
    w.env.patch(&bounty, |a| a.data[9] = 1);
    let before = w.bal(&w.solvers[0]);
    w.env.send_ok(&[w.close_sub_ix(0)], &[&w.solvers[0]]);
    assert_eq!(w.bal(&w.solvers[0]), before + w.rs);
}
