//! The shared scheme tests of spec 15.13 for the second and third schemes
//! (Groth16 with gnark, ids 2; Groth16 with Circom, id 3), on the build with the
//! devnet test keys, with proofs that their own provers made and that are
//! committed in `circuits/vectors/proofs-scheme-2.json` and
//! `proofs-scheme-3.json` (how they were made is in each file's note):
//!
//! - a valid proof wins, with the record, the counters and the money;
//! - these fail: one sent by another wallet, one made for other givens, a second
//!   one from the same wallet, one sent after the last slot is taken, after the
//!   expiry or after the refund, and one for a bounty that is not in proof mode
//!   or whose scheme this build does not have;
//! - a proof of one scheme is refused by a bounty of each other scheme, and a
//!   proof for one board size by a bounty of another;
//! - whole lifecycles in LiteSVM with the clock moved across the expiry.
//!
//! The solvers are the keypairs of the seeds `0x51` and `0x52` repeated 32 times,
//! because a committed proof is for one wallet. The seeds are test values.

mod common;

use std::sync::OnceLock;

use common::code::*;
use common::proof::*;
use common::token::*;
use common::*;
use solana_account::Account;
use solana_address::Address;
use solana_keypair::Keypair;

const T: i64 = NOW + 10;
const SCHEMES: [u16; 2] = [2, 3];

// ---------------------------------------------------------------------------
// The vectors
// ---------------------------------------------------------------------------

struct Vector {
    scheme: u16,
    kind: String,
    box_side: u8,
    wallet: [u8; 32],
    givens: Vec<u8>,
    solution: Vec<u8>,
    proof: [u8; PROOF_LEN],
}

fn vectors() -> &'static [Vector] {
    static ALL: OnceLock<Vec<Vector>> = OnceLock::new();
    ALL.get_or_init(|| {
        let mut all = Vec::new();
        for scheme in SCHEMES {
            let path = format!(
                "{}/../circuits/vectors/proofs-scheme-{scheme}.json",
                env!("CARGO_MANIFEST_DIR")
            );
            let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
            let file: serde_json::Value = serde_json::from_str(&text).unwrap();
            assert_eq!(file["scheme"], u64::from(scheme), "{path}");
            for v in file["vectors"].as_array().unwrap() {
                let bytes = |key: &str| -> Vec<u8> {
                    v[key]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|x| u8::try_from(x.as_u64().unwrap()).unwrap())
                        .collect()
                };
                let unhex = |s: &str| -> Vec<u8> {
                    (0..s.len() / 2)
                        .map(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap())
                        .collect()
                };
                all.push(Vector {
                    scheme,
                    kind: v["kind"].as_str().unwrap().to_string(),
                    box_side: u8::try_from(v["box_side"].as_u64().unwrap()).unwrap(),
                    wallet: unhex(v["wallet"].as_str().unwrap()).try_into().unwrap(),
                    givens: bytes("givens"),
                    solution: bytes("solution"),
                    proof: unhex(v["proof"].as_str().unwrap()).try_into().unwrap(),
                });
            }
        }
        all
    })
}

fn vector(scheme: u16, kind: &str, box_side: u8) -> &'static Vector {
    vectors()
        .iter()
        .find(|v| v.scheme == scheme && v.kind == kind && v.box_side == box_side)
        .unwrap_or_else(|| panic!("no {kind} vector for scheme {scheme}, box side {box_side}"))
}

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

// ---------------------------------------------------------------------------
// The vectors are what the tests say they are
// ---------------------------------------------------------------------------

#[test]
fn the_vectors_are_the_fixtures_statements_for_the_two_wallets() {
    assert_eq!(vectors().len(), 14, "seven vectors for each of two schemes");
    for v in vectors() {
        let what = format!("scheme {}, {}, box side {}", v.scheme, v.kind, v.box_side);
        assert_eq!(v.solution, solution(v.box_side), "{what}");
        match v.kind.as_str() {
            "valid" | "valid_b" => assert_eq!(v.givens, givens(v.box_side), "{what}"),
            "other_givens" => {
                // The puzzle of the bounty with the given at cell 1 emptied.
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
    }
}

// ---------------------------------------------------------------------------
// Mollusk: SOL
// ---------------------------------------------------------------------------

fn run_at(case: &Case, t: i64) -> mollusk_svm::result::InstructionResult {
    case.run(&mollusk_tokens_devnet_at(t))
}

/// A bounty of `scheme` and `box_side` with two slots, for the solver of wallet A.
fn fx(scheme: u16, box_side: u8) -> ProofFx {
    let mut fx = ProofFx::new(2).with_box(box_side);
    fx.solver = wallet_a();
    fx.bounty.scheme = scheme;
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
fn a_valid_proof_wins_and_is_paid_at_once_for_every_scheme_and_board_size() {
    for scheme in SCHEMES {
        for box_side in [2u8, 3, 4] {
            let fx = fx(scheme, box_side);
            let proof = vector(scheme, "valid", box_side).proof;
            let case = fx.submit_case(&proof);
            let res = run_at(&case, T);
            assert_ok(&res);
            let baddr = fx.bounty.address();
            let raddr = fx.record_address();
            let what = format!("scheme {scheme}, box side {box_side}");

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
                "scheme {scheme}, {}: {} compute units",
                key_name(box_side),
                res.compute_units_consumed
            );
        }
    }
}

#[test]
fn a_proof_sent_by_another_wallet_fails_with_invalid_proof() {
    for scheme in SCHEMES {
        for box_side in [2u8, 3, 4] {
            let proof = vector(scheme, "valid", box_side).proof;
            let mut other = fx(scheme, box_side);
            for wallet in [wallet_b(), unique()] {
                other.solver = wallet;
                fails(&other, &proof, T, INVALID_PROOF);
            }
        }
    }
}

#[test]
fn a_proof_made_for_other_givens_fails_with_invalid_proof_in_both_directions() {
    for scheme in SCHEMES {
        for box_side in [2u8, 3, 4] {
            let (valid, other) = (
                vector(scheme, "valid", box_side),
                vector(scheme, "other_givens", box_side),
            );
            // A bounty with the given, a proof for the puzzle without it.
            let on_bounty = fx(scheme, box_side);
            fails(&on_bounty, &other.proof, T, INVALID_PROOF);
            // A bounty without the given, a proof for the puzzle with it.
            let mut without = fx(scheme, box_side);
            without.bounty.cells = other.givens.clone();
            fails(&without, &valid.proof, T, INVALID_PROOF);
            // And the proof made for exactly its puzzle wins there.
            let res = run_at(&without.submit_case(&other.proof), T);
            assert_ok(&res);
        }
    }
}

#[test]
fn a_second_proof_from_a_wallet_that_already_won_fails_with_already_won() {
    for scheme in SCHEMES {
        let fx = fx(scheme, 2);
        let proof = vector(scheme, "valid", 2).proof;
        for p in [proof, junk_proof()] {
            let case = fx.submit_case_with(&p, fx.winner().account());
            let res = run_at(&case, T);
            assert_eq!(res.raw_result, Err(custom(ALREADY_WON)), "scheme {scheme}");
        }
    }
}

#[test]
fn a_proof_after_the_last_slot_is_taken_fails_with_bounty_full() {
    for scheme in SCHEMES {
        let fx = fx(scheme, 2);
        let mut case = fx.submit_case(&vector(scheme, "valid", 2).proof);
        case = case.replace(1, pool_acct(&fx, 2));
        case.account_mut(&fx.bounty.address()).data[6] = 2; // winners_len = max_winners
        assert_eq!(
            run_at(&case, T).raw_result,
            Err(custom(BOUNTY_FULL)),
            "scheme {scheme}"
        );
    }
}

#[test]
fn a_proof_is_accepted_before_the_expiry_and_refused_from_it_and_after_the_refund() {
    for scheme in SCHEMES {
        let fx = fx(scheme, 2);
        let proof = vector(scheme, "valid", 2).proof;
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
}

#[test]
fn a_bounty_that_is_not_in_proof_mode_or_has_no_such_scheme_refuses_the_proof() {
    for scheme in SCHEMES {
        let proof = vector(scheme, "valid", 2).proof;
        for mode in [0u8, 2, 255] {
            let mut fx = fx(scheme, 2);
            fx.bounty.mode = mode;
            fails(&fx, &proof, T, UNSUPPORTED_MODE);
        }
        // Ids 1 to 4 are the schemes of the devnet build; 0 names none.
        for lacking in [0u16, 5, 6, u16::MAX] {
            let mut fx = fx(scheme, 2);
            fx.bounty.scheme = lacking;
            fails(&fx, &proof, T, UNSUPPORTED_SCHEME);
        }
    }
}

#[test]
fn the_default_build_has_no_key_for_any_scheme_and_refuses_a_valid_proof() {
    for scheme in SCHEMES {
        for box_side in [2u8, 3, 4] {
            let fx = fx(scheme, box_side);
            let case = fx.submit_case(&vector(scheme, "valid", box_side).proof);
            let res = case.run(&mollusk_tokens_at(T));
            assert_eq!(res.raw_result, Err(custom(UNSUPPORTED_SCHEME)));
        }
    }
}

// ---------------------------------------------------------------------------
// Proofs of another scheme, another board and a changed encoding
// ---------------------------------------------------------------------------

/// The proof of scheme 1 (arkworks) for wallet A and the fixtures' statement.
fn arkworks_proof(box_side: u8) -> [u8; PROOF_LEN] {
    static CACHE: OnceLock<[OnceLock<[u8; PROOF_LEN]>; 3]> = OnceLock::new();
    CACHE.get_or_init(Default::default)[usize::from(box_side) - 2]
        .get_or_init(|| {
            make_proof(
                box_side,
                &givens(box_side),
                &solution(box_side),
                &wallet_a(),
            )
        })
        .to_owned()
}

fn proof_of(scheme: u16, box_side: u8) -> [u8; PROOF_LEN] {
    if scheme == 1 {
        arkworks_proof(box_side)
    } else {
        vector(scheme, "valid", box_side).proof
    }
}

#[test]
fn a_proof_of_one_scheme_is_refused_by_a_bounty_of_each_other_scheme() {
    for box_side in [2u8, 3, 4] {
        for bounty_scheme in [1u16, 2, 3] {
            for proof_scheme in [1u16, 2, 3] {
                let fx = fx(bounty_scheme, box_side);
                let case = fx.submit_case(&proof_of(proof_scheme, box_side));
                let res = run_at(&case, T);
                let what = format!(
                    "a scheme {proof_scheme} proof on a scheme {bounty_scheme} bounty, box side {box_side}"
                );
                if bounty_scheme == proof_scheme {
                    assert_ok(&res);
                } else {
                    assert_eq!(res.raw_result, Err(custom(INVALID_PROOF)), "{what}");
                }
            }
        }
    }
}

#[test]
fn a_proof_for_one_board_size_is_refused_by_a_bounty_of_another() {
    for scheme in SCHEMES {
        for (proof_box, bounty_box) in [(2u8, 3u8), (3, 2), (3, 4), (4, 2), (2, 4)] {
            let fx = fx(scheme, bounty_box);
            fails(
                &fx,
                &vector(scheme, "valid", proof_box).proof,
                T,
                INVALID_PROOF,
            );
        }
    }
}

#[test]
fn the_other_sign_of_any_point_of_a_proof_fails_with_invalid_proof() {
    // The sign bit picks the point or its negation, both on the curve and in the
    // subgroup: the proof is read and does not hold.
    for scheme in SCHEMES {
        let fx = fx(scheme, 2);
        for at in [0usize, 48, 144] {
            let mut proof = vector(scheme, "valid", 2).proof;
            proof[at] ^= 0x20;
            fails(&fx, &proof, T, INVALID_PROOF);
        }
    }
}

#[test]
fn a_proof_of_the_wrong_length_or_at_infinity_is_refused_with_the_verifier_errors() {
    for scheme in SCHEMES {
        let fx = fx(scheme, 2);
        let proof = vector(scheme, "valid", 2).proof;
        for len in [0usize, 191, 193] {
            let mut p = proof.to_vec();
            p.resize(len, 0);
            fails(&fx, &p, T, INVALID_PROOF_LENGTH);
        }
        for at in [0usize, 48, 144] {
            let mut p = proof;
            p[at] |= 0x40;
            fails(&fx, &p, T, INVALID_PROOF_POINT);
        }
    }
}

// ---------------------------------------------------------------------------
// Mollusk: tokens
// ---------------------------------------------------------------------------

fn tok(kind: MintKind, scheme: u16) -> ProofTokFx {
    let mut fx = ProofTokFx::new(kind, 2);
    fx.tok.solver = wallet_a();
    fx.tok.bounty.scheme = scheme;
    fx
}

#[test]
fn a_valid_proof_wins_a_token_prize_for_every_scheme_and_accepted_mint() {
    for scheme in SCHEMES {
        for kind in ACCEPTED {
            let fx = tok(kind, scheme);
            let proof = vector(scheme, "valid", 2).proof;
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
                "vault, scheme {scheme}, {kind:?}"
            );
            assert_eq!(
                amount_of(res.get_account(&t.solver_ata(0).0).unwrap()),
                5 + TOKEN_PRIZE,
                "destination, scheme {scheme}, {kind:?}"
            );
            assert_eq!(
                counters(data_of(&res, &t.bounty.address())),
                (1, 1, 0, true)
            );
        }
    }
}

#[test]
fn a_proof_of_another_wallet_or_scheme_fails_for_a_token_prize() {
    for scheme in SCHEMES {
        for kind in ACCEPTED {
            let proof = vector(scheme, "valid", 2).proof;
            // Another wallet sends it.
            let mut fx = tok(kind, scheme);
            fx.tok.solver = wallet_b();
            let case = fx.submit_case(&proof, 2 * TOKEN_PRIZE);
            assert_eq!(
                case.run(&mollusk_tokens_devnet_at(T)).raw_result,
                Err(custom(INVALID_PROOF)),
                "scheme {scheme}, {kind:?}"
            );
            // The proof of the other new scheme, and of the first, from the right wallet.
            let other = if scheme == 2 { 3 } else { 2 };
            for p in [vector(other, "valid", 2).proof, arkworks_proof(2)] {
                let fx = tok(kind, scheme);
                let case = fx.submit_case(&p, 2 * TOKEN_PRIZE);
                assert_eq!(
                    case.run(&mollusk_tokens_devnet_at(T)).raw_result,
                    Err(custom(INVALID_PROOF)),
                    "scheme {scheme}, {kind:?}"
                );
            }
        }
    }
}

// ---------------------------------------------------------------------------
// LiteSVM: whole lifecycles
// ---------------------------------------------------------------------------

/// A bounty of `scheme` in the runtime with the devnet build, and the solvers of
/// wallets A and B.
fn world(scheme: u16, box_side: u8, max_winners: u8) -> ProofWorld {
    let mut env = Env::new_devnet();
    let creator = env.wallet(10_000 * SOL);
    let args = CreateArgs {
        box_side,
        cells: givens(box_side),
        max_winners,
        scheme,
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

fn proof_for(w: &ProofWorld, scheme: u16, i: usize) -> [u8; PROOF_LEN] {
    vector(scheme, if i == 0 { "valid" } else { "valid_b" }, w.box_side).proof
}

#[test]
fn flow_n_winners_are_paid_at_once_and_the_bounty_closes_at_once() {
    for scheme in SCHEMES {
        let mut w = world(scheme, 2, 2);
        assert_eq!(w.bounty_lamports(), w.r + 2 * PRIZE);
        for i in 0..2 {
            let before = w.bal(&w.solvers[i]);
            let ix = w.submit_ix_with(i, &proof_for(&w, scheme, i));
            w.env.send_ok(&[ix], &[&w.solvers[i]]);
            assert_eq!(w.bal(&w.solvers[i]), before + PRIZE - w.rw, "solver {i}");
            assert_eq!(w.winner_state(i).solver, w.solver(i));
            if i == 0 {
                // A second proof from the wallet that won, while a slot is free.
                let again = w.submit_ix_with(0, &proof_for(&w, scheme, 0));
                w.env
                    .send_err(&[again], &[&w.solvers[0]], 0, custom(ALREADY_WON));
            }
        }
        assert_eq!(w.bounty_lamports(), w.r, "every slot is taken");

        // Once the last slot is taken a proof fails, a winner's second one too: the
        // free-slot check of spec 15.10 comes before the record check.
        let again = w.submit_ix_with(0, &proof_for(&w, scheme, 0));
        w.env
            .send_err(&[again], &[&w.solvers[0]], 0, custom(BOUNTY_FULL));
        let late = w.env.wallet(SOL);
        let record = winner_pda(&w.bounty, &pk(&late)).0;
        let ix = submit_sol_ix(&pk(&late), &w.bounty, &record, &proof_for(&w, scheme, 0));
        w.env.send_err(&[ix], &[&late], 0, custom(BOUNTY_FULL));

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
    for scheme in SCHEMES {
        let mut w = world(scheme, 2, 3);
        w.env.send_ok(
            &[w.submit_ix_with(0, &proof_for(&w, scheme, 0))],
            &[&w.solvers[0]],
        );
        assert_eq!(w.bounty_lamports(), w.r + 2 * PRIZE);

        // Before the expiry the creator cannot take the unwon prizes, and the
        // second solver can still win at the last second.
        w.env.set_time(RD - 1);
        w.env
            .send_err(&[w.close_ix()], &[&w.creator], 0, custom(CLOSE_NOT_ALLOWED));
        w.env.send_ok(
            &[w.submit_ix_with(1, &proof_for(&w, scheme, 1))],
            &[&w.solvers[1]],
        );
        assert_eq!(w.bounty_lamports(), w.r + PRIZE);

        // From the expiry a valid proof is refused, and the creator takes back the rest.
        w.env.set_time(RD);
        let late = w.env.wallet(SOL);
        let record = winner_pda(&w.bounty, &pk(&late)).0;
        let ix = submit_sol_ix(&pk(&late), &w.bounty, &record, &proof_for(&w, scheme, 0));
        w.env.send_err(&[ix], &[&late], 0, custom(BOUNTY_EXPIRED));
        let before = w.bal(&w.creator);
        w.env.send_ok(&[w.close_ix()], &[&w.creator]);
        assert_eq!(w.bal(&w.creator), before + w.r + PRIZE, "scheme {scheme}");
        w.env.assert_gone(&w.bounty);
    }
}

#[test]
fn flow_a_proof_for_one_bounty_wins_only_the_bounty_of_its_scheme() {
    // Two bounties of the same givens and board, one of each new scheme: the proof
    // of one scheme wins its bounty and is refused by the other.
    let mut w = world(2, 2, 1);
    let args = CreateArgs {
        cells: givens(2),
        scheme: 3,
        ..CreateArgs::proof(2)
    };
    let second = w.env.create(&w.creator, &args);
    let record = winner_pda(&second, &w.solver(0)).0;
    let wrong = submit_sol_ix(&w.solver(0), &second, &record, &vector(2, "valid", 2).proof);
    w.env
        .send_err(&[wrong], &[&w.solvers[0]], 0, custom(INVALID_PROOF));
    let right = submit_sol_ix(&w.solver(0), &second, &record, &vector(3, "valid", 2).proof);
    w.env.send_ok(&[right], &[&w.solvers[0]]);
    let first = w.submit_ix_with(0, &vector(2, "valid", 2).proof);
    w.env.send_ok(&[first], &[&w.solvers[0]]);
}

#[test]
fn flow_token_prizes_are_paid_for_both_schemes_and_the_vault_closes() {
    for scheme in SCHEMES {
        for kind in ACCEPTED {
            let mut w = ProofTokenWorld::new(kind, 2, 2);
            // The scheme is a field of the Bounty: rewrite it to the scheme under test.
            let bounty = w.w.bounty;
            w.w.env.patch(&bounty, |a| {
                a.data[10..12].copy_from_slice(&scheme.to_le_bytes())
            });
            // The solvers are the committed wallets.
            w.w.solvers = vec![keypair_a(), keypair_b()];
            for solver in &w.w.solvers {
                w.w.env.svm.airdrop(&pk(solver), SOL).unwrap();
            }
            let atas: Vec<_> = (0..2).map(|i| w.w.create_ata(&w.solver(i))).collect();
            for i in 0..2 {
                let proof = vector(scheme, if i == 0 { "valid" } else { "valid_b" }, 2).proof;
                let ix = w.submit_ix_with(i, &atas[i], &proof);
                w.w.env.send_ok(&[ix], &[&w.w.solvers[i]]);
                assert_eq!(w.w.tokens(&atas[i]), TOKEN_PRIZE, "{kind:?}, solver {i}");
            }
            assert_eq!(w.w.tokens(&w.w.vault), 0, "{kind:?}");
        }
    }
}
