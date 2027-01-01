//! The shared scheme tests of spec 15.13 for the fourth scheme (PLONK with
//! gnark, id 4, spec 15.16) on the build with the devnet test keys, with proofs
//! that gnark's prover made, committed in `circuits/vectors/proofs-scheme-4.json`:
//!
//! - a valid proof wins, with the record, the counters and the money;
//! - these fail: one sent by another wallet, one made for other givens, a second
//!   one from the same wallet, one sent after the last slot is taken, after the
//!   expiry or after the refund, and one for a bounty that is not in proof mode;
//! - a proof of one scheme is refused by a bounty of each other scheme;
//! - a 16x16 bounty cannot name the scheme: it is refused at creation, and a
//!   record that does name it cannot be won;
//! - whole lifecycles in LiteSVM with the clock moved across the expiry, with
//!   SOL and with the three accepted token mints.
//!
//! The solvers are the keypairs of the seeds `0x51` and `0x52` repeated 32 times,
//! because a committed proof is for one wallet. The seeds are test values. The
//! proof is 624 bytes and costs about 400,000 compute units, so every
//! transaction asks for the most the runtime gives.

mod common;

use common::code::*;
use common::plonk::*;
use common::proof::*;
use common::token::*;
use common::*;
use solana_account::Account;
use solana_address::Address;
use solana_instruction::Instruction;
use solana_keypair::Keypair;

const T: i64 = NOW + 10;
const SCHEME: u16 = PLONK_SCHEME;

fn keypair_a() -> Keypair {
    Keypair::new_from_array([0x51; 32])
}

fn keypair_b() -> Keypair {
    Keypair::new_from_array([0x52; 32])
}

fn wallet_a() -> Address {
    pk(&keypair_a())
}

fn wallet_b() -> Address {
    pk(&keypair_b())
}

fn proof_of(kind: &str, box_side: u8) -> Vec<u8> {
    vector(kind, box_side).proof
}

/// `SetComputeUnitLimit` for the most a transaction may use.
fn budget() -> Instruction {
    use std::str::FromStr;
    let mut data = vec![2u8];
    data.extend_from_slice(&1_400_000u32.to_le_bytes());
    Instruction {
        program_id: Address::from_str("ComputeBudget111111111111111111111111111111").unwrap(),
        accounts: vec![],
        data,
    }
}

fn junk() -> Vec<u8> {
    vec![7u8; PLONK_PROOF_LEN]
}

// ---------------------------------------------------------------------------
// The vectors are what the tests say they are
// ---------------------------------------------------------------------------

#[test]
fn the_vectors_are_the_fixtures_statements_for_the_two_wallets() {
    assert_eq!(vectors().len(), 6);
    for v in vectors() {
        let what = format!("{}, box side {}", v.kind, v.box_side);
        assert_eq!(v.solution, solution(v.box_side), "{what}");
        match v.kind.as_str() {
            "valid" | "valid_b" => assert_eq!(v.givens, givens(v.box_side), "{what}"),
            "other_givens" => {
                let mut other = givens(v.box_side);
                assert_ne!(other[1], 0, "{what}: cell 1 is a given");
                other[1] = 0;
                assert_eq!(v.givens, other, "{what}");
            }
            kind => panic!("unknown kind {kind}"),
        }
        let wallet = if v.kind == "valid_b" {
            wallet_b()
        } else {
            wallet_a()
        };
        assert_eq!(v.wallet, wallet.to_bytes(), "{what}: the wallet");
        assert_eq!(v.proof.len(), PLONK_PROOF_LEN, "{what}");
    }
}

#[test]
fn the_public_inputs_of_the_vectors_are_those_the_program_and_the_circuit_crate_build() {
    // The verifier is given the inputs the program builds from the signer and
    // the bounty's givens (15.3), not those of the vector. The vector's own list
    // is that encoding, which the circuit crate, written apart, also gives.
    use ark_ff::{BigInteger, PrimeField};
    for v in vectors() {
        let wallet = Address::from(v.wallet);
        let program =
            sudoku_bounty::admission::proof::PublicInputs::new(&wallet, &v.givens).expect("inputs");
        assert_eq!(
            program.as_slice(),
            v.inputs.as_slice(),
            "{} {}",
            v.kind,
            v.box_side
        );
        let circuit: Vec<[u8; 32]> =
            sudoku_circuit_arkworks::circuit::public_inputs(&v.wallet, &v.givens)
                .iter()
                .map(|x| x.into_bigint().to_bytes_be().try_into().unwrap())
                .collect();
        assert_eq!(circuit, v.inputs, "{} {}", v.kind, v.box_side);
    }
}

// ---------------------------------------------------------------------------
// Mollusk: SOL
// ---------------------------------------------------------------------------

fn run_at(case: &Case, t: i64) -> mollusk_svm::result::InstructionResult {
    case.run(&mollusk_tokens_devnet_at(t))
}

/// A PLONK bounty of `box_side` with two slots, for the solver of wallet A.
fn fx(box_side: u8) -> ProofFx {
    let mut fx = ProofFx::new(2).with_box(box_side);
    fx.solver = wallet_a();
    fx.bounty.scheme = SCHEME;
    fx
}

fn pool_acct(fx: &ProofFx, paid: u8) -> Account {
    let b = fx.bounty.clone().with_winners(paid);
    b.account_with(rent(BOUNTY_LEN) + (u64::from(fx.bounty.max_winners) - u64::from(paid)) * PRIZE)
}

fn fails(fx: &ProofFx, proof: &[u8], t: i64, code: u32) {
    let res = run_at(&fx.submit_case(proof), t);
    assert_eq!(res.raw_result, Err(custom(code)));
}

#[test]
fn a_valid_proof_wins_and_is_paid_at_once_for_both_board_sizes() {
    for box_side in [2u8, 3] {
        let fx = fx(box_side);
        let proof = proof_of("valid", box_side);
        let case = fx.submit_case(&proof);
        let res = run_at(&case, T);
        assert_ok(&res);
        let baddr = fx.bounty.address();
        let raddr = fx.record_address();
        let what = format!("box side {box_side}");

        assert_eq!(
            WinnerState::parse(data_of(&res, &raddr)),
            fx.winner(),
            "{what}"
        );
        assert_eq!(lamports_of(&res, &raddr), rent(WINNER_LEN), "{what}");
        // The bounty changed in winners_len and claimed, and nowhere else.
        assert_eq!(
            data_of(&res, &baddr),
            fx.bounty.clone().with_winners(1).bytes().as_slice(),
            "{what}"
        );
        assert_eq!(counters(data_of(&res, &baddr)), (1, 1, 0, true), "{what}");
        // One prize from the bounty to the solver, who pays the record's rent.
        assert_eq!(
            lamports_of(&res, &baddr),
            case.account(&baddr).lamports - PRIZE,
            "{what}"
        );
        assert_eq!(
            lamports_of(&res, &fx.solver),
            100_000_000 + PRIZE - rent(WINNER_LEN),
            "{what}"
        );
        println!(
            "plonk, {}: {} compute units",
            key_name(box_side),
            res.compute_units_consumed
        );
    }
}

#[test]
fn a_proof_sent_by_another_wallet_fails_with_invalid_proof() {
    for box_side in [2u8, 3] {
        let proof = proof_of("valid", box_side);
        let mut other = fx(box_side);
        for wallet in [wallet_b(), unique()] {
            other.solver = wallet;
            fails(&other, &proof, T, INVALID_PROOF);
        }
    }
}

#[test]
fn a_proof_made_for_other_givens_fails_with_invalid_proof_in_both_directions() {
    for box_side in [2u8, 3] {
        let (valid, other) = (vector("valid", box_side), vector("other_givens", box_side));
        // A bounty with the given, a proof for the puzzle without it.
        fails(&fx(box_side), &other.proof, T, INVALID_PROOF);
        // A bounty without the given, a proof for the puzzle with it.
        let mut without = fx(box_side);
        without.bounty.cells = other.givens.clone();
        fails(&without, &valid.proof, T, INVALID_PROOF);
        // And the proof made for exactly its puzzle wins there.
        assert_ok(&run_at(&without.submit_case(&other.proof), T));
    }
}

#[test]
fn a_second_proof_from_a_wallet_that_already_won_fails_with_already_won() {
    let fx = fx(2);
    for p in [proof_of("valid", 2), junk()] {
        let case = fx.submit_case_with(&p, fx.winner().account());
        let res = run_at(&case, T);
        assert_eq!(res.raw_result, Err(custom(ALREADY_WON)));
    }
}

#[test]
fn a_proof_after_the_last_slot_is_taken_fails_with_bounty_full() {
    let fx = fx(2);
    let mut case = fx.submit_case(&proof_of("valid", 2));
    case = case.replace(1, pool_acct(&fx, 2));
    case.account_mut(&fx.bounty.address()).data[6] = 2; // winners_len = max_winners
    assert_eq!(run_at(&case, T).raw_result, Err(custom(BOUNTY_FULL)));
}

#[test]
fn a_proof_is_accepted_before_the_expiry_and_refused_from_it_and_after_the_refund() {
    let fx = fx(2);
    let proof = proof_of("valid", 2);
    assert_ok(&run_at(&fx.submit_case(&proof), RD - 1));
    for t in [RD, RD + 1] {
        fails(&fx, &proof, t, BOUNTY_EXPIRED);
    }
    let mut refunded = fx.bounty.clone();
    refunded.refunded = 1;
    let mut after = ProofFx::new(2);
    after.solver = wallet_a();
    after.bounty = refunded;
    fails(&after, &proof, RD - 1, BOUNTY_EXPIRED);
}

#[test]
fn a_bounty_that_is_not_in_proof_mode_or_has_no_such_scheme_refuses_the_proof() {
    let proof = proof_of("valid", 2);
    for mode in [0u8, 2, 255] {
        let mut fx = fx(2);
        fx.bounty.mode = mode;
        fails(&fx, &proof, T, UNSUPPORTED_MODE);
    }
    // Ids 1 to 5 are the schemes of the devnet build; 0 and above 5 name none.
    for lacking in [0u16, 6, 7, u16::MAX] {
        let mut fx = fx(2);
        fx.bounty.scheme = lacking;
        fails(&fx, &proof, T, UNSUPPORTED_SCHEME);
    }
}

#[test]
fn a_record_that_names_the_scheme_for_a_16x16_board_cannot_be_won() {
    // The scheme has no key for the board (15.16). A Bounty that names it anyway,
    // which creation does not let happen, fails with the scheme's error rather
    // than reaching the verifier.
    let mut fx = fx(4);
    fx.bounty.scheme = SCHEME;
    for proof in [junk(), proof_of("valid", 3), proof_of("valid", 2)] {
        fails(&fx, &proof, T, UNSUPPORTED_SCHEME);
    }
    // The same board with a scheme that does support it is not refused for that.
    let mut gnark = ProofFx::new(2).with_box(4);
    gnark.bounty.scheme = 2;
    let res = run_at(&gnark.submit_case(&[7u8; 192]), T);
    assert_ne!(res.raw_result, Err(custom(UNSUPPORTED_SCHEME)));
}

// ---------------------------------------------------------------------------
// Proofs of another scheme, another board and a changed encoding
// ---------------------------------------------------------------------------

#[test]
fn a_proof_of_one_scheme_is_refused_by_a_bounty_of_each_other_scheme() {
    // The other schemes take 192 bytes and this one 624: each is refused for its
    // length by the verifier it meets, and a bounty of its own scheme takes it.
    let proof4 = proof_of("valid", 2);
    let proof2 = {
        // The proof of scheme 2 for wallet A, from its own file.
        let text = std::fs::read_to_string(format!(
            "{}/../circuits/vectors/proofs-scheme-2.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        let file: serde_json::Value = serde_json::from_str(&text).unwrap();
        let v = file["vectors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["kind"] == "valid" && v["box_side"] == 2)
            .unwrap();
        hex(v["proof"].as_str().unwrap())
    };
    assert_eq!(proof2.len(), 192);
    for bounty_scheme in [1u16, 2, 3] {
        let mut fx = fx(2);
        fx.bounty.scheme = bounty_scheme;
        fails(&fx, &proof4, T, INVALID_PROOF_LENGTH);
    }
    let fx4 = fx(2);
    fails(&fx4, &proof2, T, INVALID_PROOF_LENGTH);
    assert_ok(&run_at(&fx4.submit_case(&proof4), T));
}

#[test]
fn a_proof_for_one_board_size_is_refused_by_a_bounty_of_another() {
    for (proof_box, bounty_box) in [(2u8, 3u8), (3, 2)] {
        fails(
            &fx(bounty_box),
            &proof_of("valid", proof_box),
            T,
            INVALID_PROOF,
        );
    }
}

#[test]
fn a_proof_of_the_wrong_length_or_at_infinity_is_refused_with_the_verifier_errors() {
    let fx = fx(2);
    let proof = proof_of("valid", 2);
    for len in [0usize, 192, 623, 625, 664] {
        let mut p = proof.clone();
        p.resize(len, 0);
        fails(&fx, &p, T, INVALID_PROOF_LENGTH);
    }
    for at in 0..9 {
        let mut p = proof.clone();
        p[48 * at] |= 0x40;
        fails(&fx, &p, T, INVALID_PROOF_POINT);
    }
    // A value not below the prime.
    let mut p = proof.clone();
    p[9 * 48..9 * 48 + 32].copy_from_slice(&[0xff; 32]);
    fails(&fx, &p, T, INVALID_PROOF);
}

#[test]
fn the_other_sign_of_any_point_of_a_proof_fails_with_invalid_proof() {
    // The sign bit picks the point or its negation, both on the curve and in the
    // subgroup: the proof is read and does not hold.
    let fx = fx(2);
    for at in 0..9 {
        let mut proof = proof_of("valid", 2);
        proof[48 * at] ^= 0x20;
        fails(&fx, &proof, T, INVALID_PROOF);
    }
}

#[test]
fn a_bounty_cannot_be_won_for_a_wallet_other_than_the_signer_even_with_the_signers_own_proof() {
    // The statement binds the signer's address (15.3): wallet B's proof, sent by
    // wallet A, is refused although it is a valid proof of the same puzzle.
    let fx = fx(2);
    fails(&fx, &proof_of("valid_b", 2), T, INVALID_PROOF);
    let mut b = fx.bounty.clone();
    b.scheme = SCHEME;
    let mut fx_b = ProofFx::new(2);
    fx_b.solver = wallet_b();
    fx_b.bounty = b;
    assert_ok(&run_at(&fx_b.submit_case(&proof_of("valid_b", 2)), T));
}

// ---------------------------------------------------------------------------
// Mollusk: tokens
// ---------------------------------------------------------------------------

fn tok(kind: MintKind) -> ProofTokFx {
    let mut fx = ProofTokFx::new(kind, 2);
    fx.tok.solver = wallet_a();
    fx.tok.bounty.scheme = SCHEME;
    fx
}

#[test]
fn a_valid_proof_wins_a_token_prize_for_every_accepted_mint() {
    for kind in ACCEPTED {
        let fx = tok(kind);
        let proof = proof_of("valid", 2);
        let res = fx
            .submit_case(&proof, 2 * TOKEN_PRIZE)
            .run(&mollusk_tokens_devnet_at(T));
        assert_ok(&res);
        let t = &fx.tok;
        assert_eq!(
            WinnerState::parse(data_of(&res, &fx.record_address())),
            fx.winner()
        );
        assert_eq!(
            amount_of(res.get_account(&t.vault).unwrap()),
            TOKEN_PRIZE,
            "vault, {kind:?}"
        );
        assert_eq!(
            amount_of(res.get_account(&t.solver_ata(0).0).unwrap()),
            5 + TOKEN_PRIZE,
            "destination, {kind:?}"
        );
        assert_eq!(
            counters(data_of(&res, &t.bounty.address())),
            (1, 1, 0, true)
        );
        println!(
            "plonk token, {kind:?}: {} compute units",
            res.compute_units_consumed
        );
    }
}

#[test]
fn a_proof_of_another_wallet_or_of_other_givens_fails_for_a_token_prize() {
    for kind in ACCEPTED {
        let proof = proof_of("valid", 2);
        let mut fx = tok(kind);
        fx.tok.solver = wallet_b();
        let case = fx.submit_case(&proof, 2 * TOKEN_PRIZE);
        assert_eq!(
            case.run(&mollusk_tokens_devnet_at(T)).raw_result,
            Err(custom(INVALID_PROOF)),
            "{kind:?}"
        );
        let fx = tok(kind);
        let case = fx.submit_case(&proof_of("other_givens", 2), 2 * TOKEN_PRIZE);
        assert_eq!(
            case.run(&mollusk_tokens_devnet_at(T)).raw_result,
            Err(custom(INVALID_PROOF)),
            "{kind:?}"
        );
    }
}

#[test]
fn a_token_proof_after_the_expiry_or_for_a_scheme_without_a_key_is_refused() {
    for kind in ACCEPTED {
        let fx = tok(kind);
        let res = fx
            .submit_case(&proof_of("valid", 2), 2 * TOKEN_PRIZE)
            .run(&mollusk_tokens_devnet_at(RD));
        assert_eq!(res.raw_result, Err(custom(BOUNTY_EXPIRED)), "{kind:?}");
        let mut fx = tok(kind);
        fx.tok.bounty.scheme = 6;
        let res = fx
            .submit_case(&proof_of("valid", 2), 2 * TOKEN_PRIZE)
            .run(&mollusk_tokens_devnet_at(T));
        assert_eq!(res.raw_result, Err(custom(UNSUPPORTED_SCHEME)), "{kind:?}");
    }
}

// ---------------------------------------------------------------------------
// LiteSVM: whole lifecycles
// ---------------------------------------------------------------------------

/// A PLONK bounty in the runtime with the devnet build, and the solvers of
/// wallets A and B.
fn world(box_side: u8, max_winners: u8) -> ProofWorld {
    let mut env = Env::new_devnet();
    let creator = env.wallet(10_000 * SOL);
    let args = CreateArgs {
        box_side,
        cells: givens(box_side),
        max_winners,
        scheme: SCHEME,
        ..CreateArgs::proof(1)
    };
    let bounty = env.create(&creator, &args);
    let solvers = vec![keypair_a(), keypair_b()];
    for solver in &solvers {
        env.svm.airdrop(&pk(solver), SOL).unwrap();
    }
    ProofWorld {
        r: env.rent(BOUNTY_LEN),
        rw: env.rent(WINNER_LEN),
        env,
        creator,
        bounty,
        solvers,
        box_side,
        max_winners,
    }
}

fn proof_for(w: &ProofWorld, i: usize) -> Vec<u8> {
    proof_of(if i == 0 { "valid" } else { "valid_b" }, w.box_side)
}

#[test]
fn flow_n_winners_are_paid_at_once_and_the_bounty_closes_at_once() {
    for box_side in [2u8, 3] {
        let mut w = world(box_side, 2);
        assert_eq!(w.bounty_lamports(), w.r + 2 * PRIZE);
        for i in 0..2 {
            let before = w.bal(&w.solvers[i]);
            let ix = w.submit_ix_with(i, &proof_for(&w, i));
            w.env.send_ok(&[budget(), ix], &[&w.solvers[i]]);
            assert_eq!(w.bal(&w.solvers[i]), before + PRIZE - w.rw, "solver {i}");
            assert_eq!(w.winner_state(i).solver, w.solver(i));
            if i == 0 {
                // A second proof from the wallet that won, while a slot is free.
                let again = w.submit_ix_with(0, &proof_for(&w, 0));
                w.env
                    .send_err(&[budget(), again], &[&w.solvers[0]], 1, custom(ALREADY_WON));
            }
        }
        assert_eq!(w.bounty_lamports(), w.r, "every slot is taken");

        // Once the last slot is taken a proof fails, a winner's second one too.
        let again = w.submit_ix_with(0, &proof_for(&w, 0));
        w.env
            .send_err(&[budget(), again], &[&w.solvers[0]], 1, custom(BOUNTY_FULL));
        let late = w.env.wallet(SOL);
        let record = winner_pda(&w.bounty, &pk(&late)).0;
        let ix = submit_sol_ix(&pk(&late), &w.bounty, &record, &proof_for(&w, 0));
        w.env
            .send_err(&[budget(), ix], &[&late], 1, custom(BOUNTY_FULL));

        // The creator closes at once, before the expiry.
        let before = w.bal(&w.creator);
        w.env.send_ok(&[w.close_ix()], &[&w.creator]);
        assert_eq!(w.bal(&w.creator), before + w.r);
        w.env.assert_gone(&w.bounty);

        // The records can be closed now.
        for i in 0..2 {
            let before = w.bal(&w.solvers[i]);
            w.env.send_ok(&[w.close_record_ix(i)], &[&w.solvers[i]]);
            assert_eq!(w.bal(&w.solvers[i]), before + w.rw);
            w.env.assert_gone(&w.record(i));
        }
    }
}

#[test]
fn flow_fewer_than_n_winners_and_a_refund_at_the_expiry() {
    let mut w = world(2, 3);
    w.env.send_ok(
        &[budget(), w.submit_ix_with(0, &proof_for(&w, 0))],
        &[&w.solvers[0]],
    );
    assert_eq!(w.bounty_lamports(), w.r + 2 * PRIZE);

    // Before the expiry the creator cannot take the unwon prizes, and the second
    // solver can still win at the last second.
    w.env.set_time(RD - 1);
    w.env
        .send_err(&[w.close_ix()], &[&w.creator], 0, custom(CLOSE_NOT_ALLOWED));
    w.env.send_ok(
        &[budget(), w.submit_ix_with(1, &proof_for(&w, 1))],
        &[&w.solvers[1]],
    );
    assert_eq!(w.bounty_lamports(), w.r + PRIZE);

    // From the expiry a valid proof is refused, and the creator takes back the rest.
    w.env.set_time(RD);
    let late = w.env.wallet(SOL);
    let record = winner_pda(&w.bounty, &pk(&late)).0;
    let ix = submit_sol_ix(&pk(&late), &w.bounty, &record, &proof_for(&w, 0));
    w.env
        .send_err(&[budget(), ix], &[&late], 1, custom(BOUNTY_EXPIRED));
    let before = w.bal(&w.creator);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), before + w.r + PRIZE);
    w.env.assert_gone(&w.bounty);
}

#[test]
fn flow_a_bounty_nobody_wins_is_refunded_after_the_expiry_and_a_late_proof_fails() {
    let mut w = world(3, 2);
    w.env.set_time(RD + 1);
    let ix = w.submit_ix_with(0, &proof_for(&w, 0));
    w.env
        .send_err(&[budget(), ix], &[&w.solvers[0]], 1, custom(BOUNTY_EXPIRED));
    let before = w.bal(&w.creator);
    w.env.send_ok(&[w.close_ix()], &[&w.creator]);
    assert_eq!(w.bal(&w.creator), before + w.r + 2 * PRIZE);
    w.env.assert_gone(&w.bounty);
}

#[test]
fn flow_a_proof_for_one_bounty_wins_only_the_bounty_of_its_scheme() {
    // Two bounties of the same givens and board, one of scheme 4 and one of
    // scheme 2: a proof of one scheme wins its bounty and is refused by the
    // other, with the length error of the verifier it meets.
    let mut w = world(2, 1);
    let args = CreateArgs {
        cells: givens(2),
        scheme: 2,
        ..CreateArgs::proof(2)
    };
    let second = w.env.create(&w.creator, &args);
    let record = winner_pda(&second, &w.solver(0)).0;
    let wrong = submit_sol_ix(&w.solver(0), &second, &record, &proof_of("valid", 2));
    w.env.send_err(
        &[budget(), wrong],
        &[&w.solvers[0]],
        1,
        custom(INVALID_PROOF_LENGTH),
    );
    let first = w.submit_ix_with(0, &proof_of("valid", 2));
    w.env.send_ok(&[budget(), first], &[&w.solvers[0]]);
}

#[test]
fn flow_a_16x16_bounty_cannot_be_created_with_this_scheme() {
    let mut env = Env::new_devnet();
    let creator = env.wallet(10_000 * SOL);
    {
        let scheme = SCHEME;
        let args = CreateArgs {
            box_side: 4,
            cells: givens(4),
            scheme,
            ..CreateArgs::proof(1)
        };
        let bounty = bounty_pda(&pk(&creator), args.id).0;
        env.send_err(
            &[create_ix(&pk(&creator), &bounty, &args)],
            &[&creator],
            0,
            custom(UNSUPPORTED_SCHEME),
        );
        env.assert_gone(&bounty);
    }
    // The sizes the scheme has are created.
    for box_side in [2u8, 3] {
        let args = CreateArgs {
            box_side,
            cells: givens(box_side),
            scheme: SCHEME,
            ..CreateArgs::proof(10 + u64::from(box_side))
        };
        env.create(&creator, &args);
    }
}

/// A token bounty of the scheme under test with the committed solvers' wallets,
/// each with an associated token account.
fn plonk_token_world(kind: MintKind, winners: u8) -> (ProofTokenWorld, Vec<Address>) {
    let mut w = ProofTokenWorld::new(kind, winners, 2);
    // The scheme is a field of the Bounty: rewrite it to the scheme under test.
    let bounty = w.w.bounty;
    w.w.env.patch(&bounty, |a| {
        a.data[10..12].copy_from_slice(&SCHEME.to_le_bytes())
    });
    // The solvers are the committed wallets.
    w.w.solvers = vec![keypair_a(), keypair_b()];
    for solver in &w.w.solvers {
        w.w.env.svm.airdrop(&pk(solver), SOL).unwrap();
    }
    let atas: Vec<_> = (0..2).map(|i| w.w.create_ata(&w.solver(i))).collect();
    (w, atas)
}

#[test]
fn flow_token_prizes_are_paid_and_the_vault_closes() {
    for kind in ACCEPTED {
        let (mut w, atas) = plonk_token_world(kind, 2);
        for i in 0..2 {
            let proof = proof_of(if i == 0 { "valid" } else { "valid_b" }, 2);
            let ix = w.submit_ix_with(i, &atas[i], &proof);
            w.w.env.send_ok(&[budget(), ix], &[&w.w.solvers[i]]);
            assert_eq!(w.w.tokens(&atas[i]), TOKEN_PRIZE, "{kind:?}, solver {i}");
        }
        assert_eq!(w.w.tokens(&w.w.vault), 0, "{kind:?}");

        // Every prize is paid: the creator closes at once, before the expiry.
        assert!(w.w.env.time() < RD);
        let ix = w.w.close_ix(&w.w.creator_ta);
        w.w.env.send_ok(&[ix], &[&w.w.creator]);
        assert!(
            w.w.is_closed(&w.w.vault) && w.w.is_closed(&w.w.bounty),
            "{kind:?}"
        );
        assert_eq!(
            w.w.tokens(&w.w.creator_ta),
            CREATOR_TOKENS - 2 * TOKEN_PRIZE,
            "{kind:?}"
        );
    }
}

#[test]
fn flow_token_fewer_than_n_winners_and_a_refund_at_the_expiry() {
    for kind in ACCEPTED {
        let (mut w, atas) = plonk_token_world(kind, 3);
        assert_eq!(w.w.tokens(&w.w.vault), 3 * TOKEN_PRIZE);
        let proof = proof_of("valid", 2);
        let ix = w.submit_ix_with(0, &atas[0], &proof);
        w.w.env.send_ok(&[budget(), ix], &[&w.w.solvers[0]]);
        assert_eq!(w.w.tokens(&atas[0]), TOKEN_PRIZE, "{kind:?}");

        // Before the expiry the creator cannot take the unwon prizes, and the
        // second solver still wins at the last second.
        w.w.env.set_time(RD - 1);
        let ix = w.w.close_ix(&w.w.creator_ta);
        w.w.env
            .send_err(&[ix], &[&w.w.creator], 0, custom(CLOSE_NOT_ALLOWED));
        let proof = proof_of("valid_b", 2);
        let ix = w.submit_ix_with(1, &atas[1], &proof);
        w.w.env.send_ok(&[budget(), ix], &[&w.w.solvers[1]]);
        assert_eq!(w.w.tokens(&w.w.vault), TOKEN_PRIZE, "{kind:?}");

        // From the expiry a valid proof is refused, and the creator takes back
        // the prize nobody won.
        w.w.env.set_time(RD);
        let proof = proof_of("valid", 2);
        let ix = w.submit_ix_with(0, &atas[0], &proof);
        w.w.env.send_err(
            &[budget(), ix],
            &[&w.w.solvers[0]],
            1,
            custom(BOUNTY_EXPIRED),
        );
        let ix = w.w.close_ix(&w.w.creator_ta);
        w.w.env.send_ok(&[ix], &[&w.w.creator]);
        assert_eq!(
            w.w.tokens(&w.w.creator_ta),
            CREATOR_TOKENS - 2 * TOKEN_PRIZE,
            "{kind:?}"
        );
        assert!(
            w.w.is_closed(&w.w.vault) && w.w.is_closed(&w.w.bounty),
            "{kind:?}"
        );
    }
}
