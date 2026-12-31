//! The Groth16 verifier of spec 15.11 and the keys of 15.6, at the levels of
//! 15.13 "Verifier" and "Keys":
//!
//! - **In the built program** (the build with the devnet test keys): rows 2, 3,
//!   4 and 7, for each of A, B and C where the row applies, with the error.
//! - **In the test program** (`program/tests/verifier-harness`, the same
//!   verifier source over the real syscalls, the key taken from an account):
//!   rows 1, 5 and 6, by keys that make each syscall fail.
//! - **On the host**: the same answer as `ark-groth16` on valid and invalid
//!   proofs over the three real keys, a public input of zero and one of 31
//!   bytes of `0xFF`, `VerifyingKey::parse` at its length boundaries.
//! - **Keys**: every compiled-in point is on its curve, in its subgroup and not
//!   at infinity, and each verifying key belongs to its proving key.
//!
//! The syscalls on the host are those of `solana-bls12-381-syscall`, which the
//! runtime itself uses. That is a second code path (15.11), which is why the
//! rows that depend on the syscalls run in an SBF program as well.

mod common;

use ark_bls12_381::{Bls12_381, Fq, Fq2, Fr, G1Affine, G2Affine};
use ark_ec::{short_weierstrass::Affine, AffineRepr};
use ark_ff::{BigInteger, PrimeField};
use ark_groth16::Groth16;
use ark_serialize::{CanonicalDeserialize, CanonicalSerialize};
use ark_snark::SNARK;
use common::code::*;
use common::proof::*;
use common::*;
use mollusk_svm::{result::InstructionResult, Mollusk};
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use sudoku_bounty::admission::proof::groth16::{verify, VerifyingKey};
use sudoku_bounty::error::SudokuBountyError;
use sudoku_circuit_arkworks::{circuit::public_inputs, groth16 as arkgroth};

const G1_LEN: usize = 96;
const G2_LEN: usize = 192;
/// `-alpha`, `beta`, `-gamma`, `-delta`.
const HEADER_LEN: usize = G1_LEN + 3 * G2_LEN;

// ---------------------------------------------------------------------------
// Points, written by hand where arkworks would refuse to
// ---------------------------------------------------------------------------

fn fq_be(x: &Fq) -> Vec<u8> {
    x.into_bigint().to_bytes_be()
}

/// The prime of the base field, 48 bytes big-endian.
fn prime_be() -> Vec<u8> {
    Fq::MODULUS.to_bytes_be()
}

fn g1_off_curve() -> G1Affine {
    Affine::new_unchecked(Fq::from(1u64), Fq::from(1u64))
}

fn g2_off_curve() -> G2Affine {
    let one = Fq2::new(Fq::from(1u64), Fq::from(0u64));
    Affine::new_unchecked(one, one)
}

/// A point of the curve that is not in the subgroup.
fn g1_outside_subgroup() -> G1Affine {
    (1u64..)
        .filter_map(|x| G1Affine::get_point_from_x_unchecked(Fq::from(x), false))
        .find(|p| !p.is_in_correct_subgroup_assuming_on_curve())
        .unwrap()
}

fn g2_outside_subgroup() -> G2Affine {
    (1u64..)
        .filter_map(|x| {
            G2Affine::get_point_from_x_unchecked(Fq2::new(Fq::from(x), Fq::from(1u64)), false)
        })
        .find(|p| !p.is_in_correct_subgroup_assuming_on_curve())
        .unwrap()
}

fn uncompressed<T: CanonicalSerialize>(point: &T) -> Vec<u8> {
    let mut out = Vec::new();
    point.serialize_uncompressed(&mut out).unwrap();
    out
}

fn compressed<T: CanonicalSerialize>(point: &T) -> Vec<u8> {
    let mut out = Vec::new();
    point.serialize_compressed(&mut out).unwrap();
    out
}

/// A compressed x for which no point exists: x^3 + 4 is not a square.
fn g1_x_without_a_point() -> Vec<u8> {
    let x = (1u64..)
        .map(Fq::from)
        .find(|x| G1Affine::get_point_from_x_unchecked(*x, false).is_none())
        .unwrap();
    let mut bytes = fq_be(&x);
    bytes[0] |= 0x80;
    bytes
}

fn g2_x_without_a_point() -> Vec<u8> {
    let x = (1u64..)
        .map(|i| Fq2::new(Fq::from(i), Fq::from(1u64)))
        .find(|x| G2Affine::get_point_from_x_unchecked(*x, false).is_none())
        .unwrap();
    let mut bytes = fq_be(&x.c1);
    bytes.extend(fq_be(&x.c0));
    bytes[0] |= 0x80;
    bytes
}

// ---------------------------------------------------------------------------
// Keys, proofs and public inputs of the real keys
// ---------------------------------------------------------------------------

/// The key of a board size as the verifier reads it: the file without its marker.
fn vk_bytes(box_side: u8) -> Vec<u8> {
    let file = vk_file(box_side);
    file.strip_prefix(MARKER)
        .expect("the key file starts with the marker")
        .to_vec()
}

fn inputs_of(box_side: u8) -> usize {
    match box_side {
        2 => 3,
        3 => 5,
        4 => 11,
        _ => unreachable!(),
    }
}

/// The public inputs of spec 15.3 as the verifier takes them (big-endian
/// scalars), computed by the circuit crate.
fn scalars(wallet: &Address, givens: &[u8]) -> Vec<[u8; 32]> {
    public_inputs(&wallet.to_bytes(), givens)
        .iter()
        .map(|x| x.into_bigint().to_bytes_be().try_into().unwrap())
        .collect()
}

fn good_scalars(box_side: u8, wallet: &Address) -> Vec<[u8; 32]> {
    scalars(wallet, &givens(box_side))
}

fn parts(proof: &[u8]) -> (&[u8], &[u8], &[u8]) {
    (&proof[..48], &proof[48..144], &proof[144..192])
}

fn join(a: &[u8], b: &[u8], c: &[u8]) -> Vec<u8> {
    let mut v = a.to_vec();
    v.extend_from_slice(b);
    v.extend_from_slice(c);
    v
}

// ===========================================================================
// In the built program: rows 2, 3, 4 and 7 of 15.11, for each of A, B and C
// ===========================================================================

#[derive(Clone, Copy, Debug)]
enum Part {
    A,
    B,
    C,
}

const PARTS: [Part; 3] = [Part::A, Part::B, Part::C];

/// `proof` with one of its three points replaced by `bytes` (of that point's
/// compressed length).
fn replace_part(proof: &[u8], part: Part, bytes: &[u8]) -> Vec<u8> {
    let (a, b, c) = parts(proof);
    match part {
        Part::A => {
            assert_eq!(bytes.len(), 48);
            join(bytes, b, c)
        }
        Part::B => {
            assert_eq!(bytes.len(), 96);
            join(a, bytes, c)
        }
        Part::C => {
            assert_eq!(bytes.len(), 48);
            join(a, b, bytes)
        }
    }
}

fn part_bytes(proof: &[u8], part: Part) -> Vec<u8> {
    let (a, b, c) = parts(proof);
    match part {
        Part::A => a.to_vec(),
        Part::B => b.to_vec(),
        Part::C => c.to_vec(),
    }
}

fn part_len(part: Part) -> usize {
    match part {
        Part::B => 96,
        _ => 48,
    }
}

/// Sends `proof` for the fixture's solver to the built program.
fn submit(proof: &[u8]) -> InstructionResult {
    let fx = ProofFx::new(1);
    fx.submit_case(proof).run(&mollusk_devnet_at(NOW + 10))
}

fn submit_err(proof: &[u8], code: u32, what: &str) {
    let res = submit(proof);
    assert_eq!(res.raw_result, Err(custom(code)), "{what}");
}

fn good_proof() -> Vec<u8> {
    ProofFx::new(1).proof().to_vec()
}

#[test]
fn the_built_program_accepts_the_unchanged_proof() {
    assert_ok(&submit(&good_proof()));
}

#[test]
fn row_2_a_proof_of_another_length_is_refused_with_invalid_proof_length() {
    let good = good_proof();
    for len in [0usize, 1, 47, 48, 96, 144, 191, 193, 240, 384, 1000] {
        let mut p = good.clone();
        p.resize(len, 0);
        submit_err(&p, INVALID_PROOF_LENGTH, &format!("{len} bytes"));
    }
    // An uncompressed proof: 384 bytes, as arkworks can write it.
    let mut un = good.clone();
    un.extend_from_slice(&[0; 192]);
    submit_err(&un, INVALID_PROOF_LENGTH, "384 bytes");
}

#[test]
fn row_2_comes_before_the_point_checks() {
    // 191 bytes that start with the infinity flag: the length decides.
    let mut p = vec![0xC0u8];
    p.resize(191, 0);
    submit_err(&p, INVALID_PROOF_LENGTH, "short and at infinity");
}

#[test]
fn row_3_a_point_at_infinity_is_refused_with_invalid_proof_point() {
    let good = good_proof();
    for part in PARTS {
        let n = part_len(part);
        // The canonical encoding: compression and infinity flags, zeros.
        let mut canonical = vec![0u8; n];
        canonical[0] = 0xC0;
        submit_err(
            &replace_part(&good, part, &canonical),
            INVALID_PROOF_POINT,
            &format!("{part:?}: canonical infinity"),
        );
        // The infinity flag on an otherwise valid point: the other bits of
        // the point do not matter.
        let mut flagged = part_bytes(&good, part);
        flagged[0] |= 0x40;
        submit_err(
            &replace_part(&good, part, &flagged),
            INVALID_PROOF_POINT,
            &format!("{part:?}: infinity flag on a valid point"),
        );
        // Infinity without the compression flag.
        let mut bare = vec![0u8; n];
        bare[0] = 0x40;
        submit_err(
            &replace_part(&good, part, &bare),
            INVALID_PROOF_POINT,
            &format!("{part:?}: infinity flag alone"),
        );
    }
    // All three at infinity at once, and all flags set everywhere.
    let mut p = vec![0u8; 192];
    p[0] = 0xC0;
    p[48] = 0xC0;
    p[144] = 0xC0;
    submit_err(&p, INVALID_PROOF_POINT, "all at infinity");
    submit_err(&[0xFF; 192], INVALID_PROOF_POINT, "all bytes 0xFF");
}

#[test]
fn row_4_a_coordinate_not_below_the_prime_is_refused() {
    let good = good_proof();
    let p = prime_be();
    let mut max = vec![0xFFu8; 48];
    max[0] = 0x80 | 0x1F; // compression flag, no other flag, x as large as it gets
    let mut p_plus_one = p.clone();
    *p_plus_one.last_mut().unwrap() += 1;
    for part in PARTS {
        for (name, x) in [("p", &p), ("p + 1", &p_plus_one), ("2^381 - 1", &max)] {
            let mut x = x.clone();
            x[0] |= 0x80;
            let bytes = match part {
                // G2: c1 then c0. The offending coordinate is c1, and then c0.
                Part::B => {
                    let (_, b, _) = parts(&good);
                    let mut first = x.clone();
                    first.extend_from_slice(&b[48..]);
                    let mut second = b[..48].to_vec();
                    second.extend_from_slice(&x);
                    second[48] &= 0x1F;
                    for (which, bytes) in [("c1", first), ("c0", second)] {
                        submit_err(
                            &replace_part(&good, part, &bytes),
                            INVALID_PROOF_POINT,
                            &format!("B: {which} = {name}"),
                        );
                    }
                    continue;
                }
                _ => x,
            };
            submit_err(
                &replace_part(&good, part, &bytes),
                INVALID_PROOF_POINT,
                &format!("{part:?}: x = {name}"),
            );
        }
    }
}

#[test]
fn row_4_a_missing_compression_flag_is_refused() {
    let good = good_proof();
    for part in PARTS {
        let mut bytes = part_bytes(&good, part);
        assert_ne!(bytes[0] & 0x80, 0, "the valid proof is compressed");
        bytes[0] &= !0x80;
        submit_err(
            &replace_part(&good, part, &bytes),
            INVALID_PROOF_POINT,
            &format!("{part:?}"),
        );
    }
    submit_err(&[0u8; 192], INVALID_PROOF_POINT, "all zeros");
}

#[test]
fn row_4_a_point_off_its_curve_is_refused() {
    let good = good_proof();
    for part in PARTS {
        let bytes = match part {
            Part::B => g2_x_without_a_point(),
            _ => g1_x_without_a_point(),
        };
        assert_eq!(bytes.len(), part_len(part));
        submit_err(
            &replace_part(&good, part, &bytes),
            INVALID_PROOF_POINT,
            &format!("{part:?}"),
        );
    }
}

#[test]
fn row_4_a_point_outside_its_subgroup_is_refused() {
    let good = good_proof();
    let g1 = compressed(&g1_outside_subgroup());
    let g2 = compressed(&g2_outside_subgroup());
    for part in PARTS {
        let bytes = match part {
            Part::B => g2.clone(),
            _ => g1.clone(),
        };
        assert_eq!(bytes.len(), part_len(part));
        assert_ne!(bytes[0] & 0x80, 0, "compressed");
        assert_eq!(bytes[0] & 0x40, 0, "not infinity");
        submit_err(
            &replace_part(&good, part, &bytes),
            INVALID_PROOF_POINT,
            &format!("{part:?}"),
        );
    }
}

#[test]
fn row_7_a_valid_point_in_place_of_a_proof_point_is_refused_with_invalid_proof() {
    // The same statement, a second proof of it: every point of it is valid, so
    // only the pairing can tell.
    let fx = ProofFx::new(1);
    let good = fx.proof().to_vec();
    let other = another_proof(2, &fx.solver);
    assert_ne!(part_bytes(&good, Part::A), part_bytes(&other, Part::A));
    for part in PARTS {
        let replaced = replace_part(&good, part, &part_bytes(&other, part));
        submit_err(
            &replaced,
            INVALID_PROOF,
            &format!("{part:?} from another proof"),
        );
    }
    // Two of three from the other proof, and a swap of A and C's roles by value
    // is a different encoding of a different statement.
    let mixed = join(
        &part_bytes(&other, Part::A),
        &part_bytes(&good, Part::B),
        &part_bytes(&other, Part::C),
    );
    submit_err(&mixed, INVALID_PROOF, "A and C from another proof");
}

#[test]
fn row_7_the_other_point_with_the_same_x_is_another_proof() {
    // Flipping the sort flag gives the point's negation, which is valid and
    // different. A point is never written in two ways (6, row 39): the other
    // way to write it is another point.
    let good = good_proof();
    for part in PARTS {
        let mut bytes = part_bytes(&good, part);
        bytes[0] ^= 0x20;
        submit_err(
            &replace_part(&good, part, &bytes),
            INVALID_PROOF,
            &format!("{part:?} negated"),
        );
    }
}

#[test]
fn row_7_a_proof_for_other_givens_or_another_wallet_is_refused() {
    let fx = ProofFx::new(1);
    let other_wallet = valid_proof(2, &unique());
    submit_err(&other_wallet, INVALID_PROOF, "another wallet");
    let other_givens = make_proof(2, &givens_without(2, 1), &solution(2), &fx.solver);
    submit_err(&other_givens, INVALID_PROOF, "other givens");
}

#[test]
fn rows_3_4_and_7_hold_for_every_board_size() {
    // The three keys differ in size and in the number of inputs folded.
    for box_side in [3u8, 4] {
        let fx = ProofFx::new(1).with_box(box_side);
        let good = fx.proof().to_vec();
        let run = |p: &[u8]| {
            fx.submit_case(p)
                .run(&mollusk_devnet_at(NOW + 10))
                .raw_result
        };
        assert_eq!(run(&good), Ok(()));
        let mut inf = good.clone();
        inf[0] |= 0x40;
        assert_eq!(run(&inf), Err(custom(INVALID_PROOF_POINT)));
        let mut flag = good.clone();
        flag[48] &= !0x80;
        assert_eq!(run(&flag), Err(custom(INVALID_PROOF_POINT)));
        let mut neg = good.clone();
        neg[144] ^= 0x20;
        assert_eq!(run(&neg), Err(custom(INVALID_PROOF)));
    }
}

// ===========================================================================
// In the test program: rows 1, 5 and 6, through the real syscalls
// ===========================================================================

fn harness_id() -> Address {
    Address::from([0x5a; 32])
}

fn harness() -> Mollusk {
    let elf = read_built(
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../target/deploy-harness/verifier_harness.so"
        ),
        BUILD_HARNESS,
    );
    let mut m = Mollusk::default();
    m.add_program_with_loader_and_elf(
        &harness_id(),
        &mollusk_svm::program::loader_keys::LOADER_V3,
        &elf,
    );
    m
}

/// Runs the verifier of the harness with this key, these inputs and this proof.
fn run_harness(key: &[u8], inputs: &[[u8; 32]], proof: &[u8]) -> InstructionResult {
    let key_address = Address::from([0x77; 32]);
    let mut data = (inputs.len() as u16).to_le_bytes().to_vec();
    for i in inputs {
        data.extend_from_slice(i);
    }
    data.extend_from_slice(proof);
    let ix = Instruction {
        program_id: harness_id(),
        accounts: vec![AccountMeta::new_readonly(key_address, false)],
        data,
    };
    let account = Account {
        lamports: 1_000_000_000,
        data: key.to_vec(),
        owner: system_program(),
        executable: false,
        rent_epoch: 0,
    };
    harness().process_instruction(&ix, &[(key_address, account)])
}

fn harness_err(key: &[u8], inputs: &[[u8; 32]], proof: &[u8], code: u32, what: &str) {
    let res = run_harness(key, inputs, proof);
    assert_eq!(res.raw_result, Err(custom(code)), "{what}");
}

/// The 4x4 key, the inputs and a valid proof for the fixture's wallet.
fn base() -> (Vec<u8>, Vec<[u8; 32]>, Vec<u8>) {
    let wallet = fixed_solver();
    (
        vk_bytes(2),
        good_scalars(2, &wallet),
        valid_proof(2, &wallet).to_vec(),
    )
}

/// The key with the point at `offset` replaced.
fn with_point(key: &[u8], offset: usize, point: &[u8]) -> Vec<u8> {
    let mut k = key.to_vec();
    k[offset..offset + point.len()].copy_from_slice(point);
    k
}

/// Offsets of the points of a key.
const ALPHA: usize = 0;
const BETA: usize = G1_LEN;
const GAMMA: usize = G1_LEN + G2_LEN;
const DELTA: usize = G1_LEN + 2 * G2_LEN;
const CONSTANT: usize = HEADER_LEN;
fn input_point(i: usize) -> usize {
    HEADER_LEN + G1_LEN * (1 + i)
}

#[test]
fn the_harness_accepts_a_valid_proof_and_refuses_an_invalid_one() {
    let (key, inputs, proof) = base();
    let res = run_harness(&key, &inputs, &proof);
    assert_ok(&res);
    println!(
        "harness: valid 4x4 proof, {} units",
        res.compute_units_consumed
    );
    // Another wallet's inputs: the same key, a proof that does not hold.
    let others = good_scalars(2, &unique());
    harness_err(&key, &others, &proof, INVALID_PROOF, "another wallet");
}

#[test]
fn the_harness_runs_the_program_source_the_same_way_for_every_proof_error() {
    // The harness and the built program give the same error to the same proof.
    let (key, inputs, proof) = base();
    for len in [0usize, 191, 193] {
        let mut p = proof.clone();
        p.resize(len, 0);
        harness_err(&key, &inputs, &p, INVALID_PROOF_LENGTH, "length");
    }
    let mut inf = proof.clone();
    inf[0] |= 0x40;
    harness_err(&key, &inputs, &inf, INVALID_PROOF_POINT, "infinity");
    let mut neg = proof.clone();
    neg[0] ^= 0x20;
    harness_err(&key, &inputs, &neg, INVALID_PROOF, "negated A");
}

#[test]
fn row_1_a_key_for_another_number_of_inputs_is_refused() {
    let (key, inputs, proof) = base();
    let w = 3; // the number of inputs of a 4x4 board
    assert_eq!(key.len(), HEADER_LEN + G1_LEN * (1 + w));
    // One point fewer, one more, the constant only, and no input points.
    let fewer = key[..key.len() - G1_LEN].to_vec();
    let mut more = key.clone();
    more.extend_from_slice(&key[key.len() - G1_LEN..]);
    let constant_only = key[..CONSTANT + G1_LEN].to_vec();
    for (what, k) in [
        ("one point fewer", fewer),
        ("one point more", more),
        ("the constant only", constant_only),
    ] {
        harness_err(&k, &inputs, &proof, INVALID_VERIFYING_KEY, what);
    }
    // The inputs do not match the key the other way round.
    harness_err(
        &key,
        &inputs[..2],
        &proof,
        INVALID_VERIFYING_KEY,
        "one input fewer",
    );
    let mut extra = inputs.clone();
    extra.push([0; 32]);
    harness_err(
        &key,
        &extra,
        &proof,
        INVALID_VERIFYING_KEY,
        "one input more",
    );
    harness_err(&key, &[], &proof, INVALID_VERIFYING_KEY, "no inputs");
    // The key of a board of another size.
    harness_err(
        &vk_bytes(3),
        &inputs,
        &proof,
        INVALID_VERIFYING_KEY,
        "9x9 key, 4x4 inputs",
    );
    harness_err(
        &key,
        &good_scalars(3, &fixed_solver()),
        &proof,
        INVALID_VERIFYING_KEY,
        "4x4 key, 9x9 inputs",
    );
}

#[test]
fn row_1_comes_before_the_proof_is_looked_at() {
    // A key of the wrong size and a proof of the wrong length: the key's error.
    let (key, inputs, _) = base();
    let fewer = key[..key.len() - G1_LEN].to_vec();
    harness_err(
        &fewer,
        &inputs,
        &[1, 2, 3],
        INVALID_VERIFYING_KEY,
        "key before length",
    );
    let mut inf = vec![0xC0u8];
    inf.resize(192, 0);
    harness_err(
        &fewer,
        &inputs,
        &inf,
        INVALID_VERIFYING_KEY,
        "key before points",
    );
}

#[test]
fn a_key_that_is_not_a_whole_number_of_points_is_refused() {
    let (key, inputs, proof) = base();
    for len in [
        0usize,
        95,
        96,
        HEADER_LEN,
        HEADER_LEN + 95,
        key.len() - 1,
        key.len() + 1,
    ] {
        let mut k = key.clone();
        k.resize(len, 0);
        harness_err(
            &k,
            &inputs,
            &proof,
            INVALID_VERIFYING_KEY,
            &format!("{len} bytes"),
        );
    }
}

#[test]
fn row_5_an_input_point_off_its_curve_or_outside_its_subgroup_makes_the_fold_fail() {
    let (key, inputs, proof) = base();
    let bad = [
        ("off the curve", uncompressed(&g1_off_curve())),
        ("outside the subgroup", uncompressed(&g1_outside_subgroup())),
    ];
    for (what, point) in &bad {
        for i in [0usize, 1, 2] {
            let k = with_point(&key, input_point(i), point);
            harness_err(
                &k,
                &inputs,
                &proof,
                INVALID_VERIFYING_KEY,
                &format!("input point {i} {what}"),
            );
        }
        // Also when the scalar is zero: the multiplication still checks its point.
        let k = with_point(&key, input_point(0), point);
        let mut zeros = inputs.clone();
        zeros[0] = [0; 32];
        harness_err(
            &k,
            &zeros,
            &proof,
            INVALID_VERIFYING_KEY,
            &format!("scalar zero, {what}"),
        );
    }
}

#[test]
fn row_5_a_constant_point_off_its_curve_makes_the_fold_fail() {
    let (key, inputs, proof) = base();
    let k = with_point(&key, CONSTANT, &uncompressed(&g1_off_curve()));
    harness_err(
        &k,
        &inputs,
        &proof,
        INVALID_VERIFYING_KEY,
        "constant off the curve",
    );
}

#[test]
fn row_6_a_constant_point_outside_its_subgroup_makes_the_pairing_fail() {
    // The addition checks the curve only; the folded point is then outside the
    // subgroup, and the pairing refuses it.
    let (key, inputs, proof) = base();
    let k = with_point(&key, CONSTANT, &uncompressed(&g1_outside_subgroup()));
    harness_err(
        &k,
        &inputs,
        &proof,
        INVALID_VERIFYING_KEY,
        "constant outside the subgroup",
    );
}

#[test]
fn row_6_a_key_point_that_makes_the_pairing_syscall_fail_is_refused() {
    let (key, inputs, proof) = base();
    let g1_bad = [
        ("off the curve", uncompressed(&g1_off_curve())),
        ("outside the subgroup", uncompressed(&g1_outside_subgroup())),
    ];
    let g2_bad = [
        ("off the curve", uncompressed(&g2_off_curve())),
        ("outside the subgroup", uncompressed(&g2_outside_subgroup())),
    ];
    for (what, p) in &g1_bad {
        let k = with_point(&key, ALPHA, p);
        harness_err(
            &k,
            &inputs,
            &proof,
            INVALID_VERIFYING_KEY,
            &format!("-alpha {what}"),
        );
    }
    for (name, offset) in [("beta", BETA), ("-gamma", GAMMA), ("-delta", DELTA)] {
        for (what, p) in &g2_bad {
            assert_eq!(p.len(), G2_LEN);
            let k = with_point(&key, offset, p);
            harness_err(
                &k,
                &inputs,
                &proof,
                INVALID_VERIFYING_KEY,
                &format!("{name} {what}"),
            );
        }
    }
}

#[test]
fn row_6_a_key_point_at_infinity_does_not_crash_the_verifier() {
    // Not a case the spec names as an error of its own: the converter that makes
    // a key refuses a point at infinity (spec 15.11 "Where the key is checked"),
    // so the program has no error for it. The pairing treats the point as a
    // valid one, so the proof does not hold (6038), or the multiplication or the
    // pairing refuses the key (6039). Either answer is a refusal; what the test
    // keeps is that the verifier neither crashes nor accepts.
    let (key, inputs, proof) = base();
    let mut inf1 = vec![0u8; G1_LEN];
    inf1[0] = 0x40;
    let k = with_point(&key, ALPHA, &inf1);
    let res = run_harness(&k, &inputs, &proof);
    assert!(
        matches!(
            res.raw_result,
            Err(InstructionError::Custom(c)) if c == INVALID_PROOF || c == INVALID_VERIFYING_KEY
        ),
        "{:?}",
        res.raw_result
    );
}

#[test]
fn a_point_of_the_key_that_is_a_valid_other_point_gives_invalid_proof() {
    // The pairing runs, and the product is not 1.
    let (key, inputs, proof) = base();
    let other = vk_bytes(3);
    for offset in [ALPHA, CONSTANT, input_point(0)] {
        let k = with_point(&key, offset, &other[offset..offset + G1_LEN]);
        harness_err(
            &k,
            &inputs,
            &proof,
            INVALID_PROOF,
            &format!("offset {offset}"),
        );
    }
    let k = with_point(&key, BETA, &other[BETA..BETA + G2_LEN]);
    harness_err(&k, &inputs, &proof, INVALID_PROOF, "beta of another key");
}

#[test]
fn the_harness_verifies_the_keys_of_every_board_size() {
    for box_side in [2u8, 3, 4] {
        let wallet = fixed_solver();
        let res = run_harness(
            &vk_bytes(box_side),
            &good_scalars(box_side, &wallet),
            &valid_proof(box_side, &wallet),
        );
        assert_ok(&res);
        println!(
            "harness: valid {} proof, {} units",
            key_name(box_side),
            res.compute_units_consumed
        );
    }
}

#[test]
fn public_inputs_of_zero_and_of_31_bytes_of_0xff_verify_through_the_syscalls() {
    // The wallet's first chunk is 31 bytes; an all-0xFF wallet makes it the
    // largest number of that length, and an all-zero wallet makes both chunks
    // zero. The prover proves any wallet.
    for wallet in [Address::from([0u8; 32]), Address::from([0xFF; 32])] {
        let inputs = good_scalars(2, &wallet);
        let proof = valid_proof(2, &wallet);
        let key = vk_bytes(2);
        if wallet.to_bytes() == [0u8; 32] {
            assert_eq!(inputs[0], [0u8; 32]);
            assert_eq!(inputs[1], [0u8; 32]);
        } else {
            let mut max = [0u8; 32];
            max[1..].fill(0xFF);
            assert_eq!(inputs[0], max, "31 bytes of 0xFF");
        }
        assert_ok(&run_harness(&key, &inputs, &proof));
        // And not for another wallet's inputs.
        harness_err(
            &key,
            &good_scalars(2, &unique()),
            &proof,
            INVALID_PROOF,
            "the same proof, other inputs",
        );
    }
}

#[test]
fn an_all_zero_givens_chunk_verifies_through_the_syscalls() {
    // A board with no givens: its packed input is zero.
    let wallet = fixed_solver();
    let empty = vec![0u8; 16];
    let proof = make_proof(2, &empty, &solution(2), &wallet);
    let inputs = scalars(&wallet, &empty);
    assert_eq!(inputs[2], [0u8; 32]);
    assert_ok(&run_harness(&vk_bytes(2), &inputs, &proof));
}

// ===========================================================================
// On the host: the same answer as ark-groth16
// ===========================================================================

fn program_accepts(key: &[u8], inputs: &[[u8; 32]], proof: &[u8]) -> Result<(), SudokuBountyError> {
    let key = VerifyingKey::parse(key).expect("the key parses");
    verify(&key, inputs, proof).map_err(|e| match e {
        pinocchio::error::ProgramError::Custom(c) => match c {
            6036 => SudokuBountyError::InvalidProofLength,
            6037 => SudokuBountyError::InvalidProofPoint,
            6038 => SudokuBountyError::InvalidProof,
            6039 => SudokuBountyError::InvalidVerifyingKey,
            other => panic!("unexpected custom error {other}"),
        },
        other => panic!("unexpected error {other:?}"),
    })
}

fn ark_accepts(box_side: u8, wallet: &Address, givens: &[u8], proof: &[u8]) -> bool {
    let vk = &proving_key(box_side).vk;
    let Ok(proof) = ark_groth16::Proof::<Bls12_381>::deserialize_compressed(proof) else {
        return false;
    };
    let inputs: Vec<Fr> = public_inputs(&wallet.to_bytes(), givens);
    Groth16::<Bls12_381>::verify(vk, &inputs, &proof).unwrap_or(false)
}

#[test]
fn the_verifier_agrees_with_ark_groth16_on_valid_and_invalid_proofs() {
    for box_side in [2u8, 3, 4] {
        let wallet = fixed_solver();
        let g = givens(box_side);
        let key = vk_bytes(box_side);
        let inputs = good_scalars(box_side, &wallet);
        let proof = valid_proof(box_side, &wallet);

        // Valid: both accept.
        assert!(ark_accepts(box_side, &wallet, &g, &proof));
        assert_eq!(program_accepts(&key, &inputs, &proof), Ok(()), "{box_side}");

        // The same proof for another wallet and for other givens: both refuse.
        let stranger = unique();
        assert!(!ark_accepts(box_side, &stranger, &g, &proof));
        assert_eq!(
            program_accepts(&key, &good_scalars(box_side, &stranger), &proof),
            Err(SudokuBountyError::InvalidProof)
        );
        let g2 = givens_without(box_side, 1);
        assert!(!ark_accepts(box_side, &wallet, &g2, &proof));
        assert_eq!(
            program_accepts(&key, &scalars(&wallet, &g2), &proof),
            Err(SudokuBountyError::InvalidProof)
        );

        // A proof made for other givens, with the matching inputs: both accept.
        let p2 = make_proof(box_side, &g2, &solution(box_side), &wallet);
        assert!(ark_accepts(box_side, &wallet, &g2, &p2));
        assert_eq!(program_accepts(&key, &scalars(&wallet, &g2), &p2), Ok(()));

        // A second proof of the same statement: both accept (malleability,
        // 15.11: nothing treats the proof's bytes as unique).
        let again = another_proof(box_side, &wallet);
        assert_ne!(again, proof);
        assert!(ark_accepts(box_side, &wallet, &g, &again));
        assert_eq!(program_accepts(&key, &inputs, &again), Ok(()));

        // A bit flipped anywhere in the proof: the program accepts exactly when
        // ark-groth16 does, which is never, here.
        for bit in (0..192 * 8).step_by(37) {
            let mut bad = proof.to_vec();
            bad[bit / 8] ^= 1 << (bit % 8);
            let ark = ark_accepts(box_side, &wallet, &g, &bad);
            let ours = program_accepts(&key, &inputs, &bad);
            assert_eq!(ours.is_ok(), ark, "bit {bit}, {box_side}");
            assert!(ours.is_err(), "bit {bit}: a changed proof must not verify");
        }
    }
}

#[test]
fn the_verifier_agrees_with_ark_groth16_on_inputs_of_zero_and_of_31_bytes_of_0xff() {
    for box_side in [2u8, 3, 4] {
        let key = vk_bytes(box_side);
        for wallet in [Address::from([0u8; 32]), Address::from([0xFFu8; 32])] {
            let g = givens(box_side);
            let proof = valid_proof(box_side, &wallet);
            let inputs = good_scalars(box_side, &wallet);
            assert!(ark_accepts(box_side, &wallet, &g, &proof));
            assert_eq!(program_accepts(&key, &inputs, &proof), Ok(()));
            // The same proof against the other of the two wallets' inputs.
            let other = if wallet.to_bytes() == [0u8; 32] {
                Address::from([0xFFu8; 32])
            } else {
                Address::from([0u8; 32])
            };
            assert!(!ark_accepts(box_side, &other, &g, &proof));
            assert_eq!(
                program_accepts(&key, &good_scalars(box_side, &other), &proof),
                Err(SudokuBountyError::InvalidProof)
            );
        }
        // An all-zero scalar for every input, and the largest 31-byte number
        // for every input: valid scalars, and no proof holds for them.
        let proof = valid_proof(box_side, &fixed_solver());
        let zero = vec![[0u8; 32]; inputs_of(box_side)];
        let mut max_one = [0u8; 32];
        max_one[1..].fill(0xFF);
        let max = vec![max_one; inputs_of(box_side)];
        for inputs in [zero, max] {
            assert_eq!(
                program_accepts(&key, &inputs, &proof),
                Err(SudokuBountyError::InvalidProof)
            );
        }
    }
}

#[test]
fn the_host_verifier_gives_the_errors_of_the_steps() {
    let (key, inputs, proof) = base();
    assert_eq!(
        program_accepts(&key, &inputs[..2], &proof),
        Err(SudokuBountyError::InvalidVerifyingKey)
    );
    assert_eq!(
        program_accepts(&key, &inputs, &proof[..191]),
        Err(SudokuBountyError::InvalidProofLength)
    );
    let mut inf = proof.clone();
    inf[48] |= 0x40;
    assert_eq!(
        program_accepts(&key, &inputs, &inf),
        Err(SudokuBountyError::InvalidProofPoint)
    );
    let mut neg = proof.clone();
    neg[144] ^= 0x20;
    assert_eq!(
        program_accepts(&key, &inputs, &neg),
        Err(SudokuBountyError::InvalidProof)
    );
}

// ===========================================================================
// VerifyingKey::parse at its length boundaries
// ===========================================================================

#[test]
fn parse_accepts_a_whole_number_of_points_after_the_four_of_the_header_and_the_constant() {
    // Only the length matters to `parse`: pad the key with zeros.
    let mut key = vk_bytes(2);
    key.resize(HEADER_LEN + G1_LEN * 6, 0);
    let smallest = HEADER_LEN + G1_LEN; // the constant, no inputs
    for len in 0..smallest {
        assert!(
            VerifyingKey::parse(&key[..len]).is_err(),
            "{len} bytes are too few"
        );
    }
    for inputs in 0..=3usize {
        let len = smallest + inputs * G1_LEN;
        assert!(VerifyingKey::parse(&key[..len]).is_ok(), "{len} bytes");
        assert!(
            VerifyingKey::parse(&key[..len + 1]).is_err(),
            "{} bytes",
            len + 1
        );
        if inputs > 0 {
            assert!(
                VerifyingKey::parse(&key[..len - 1]).is_err(),
                "{} bytes",
                len - 1
            );
        }
    }
}

#[test]
fn parse_of_each_real_key_is_exact_and_one_byte_either_side_fails() {
    for box_side in [2u8, 3, 4] {
        let key = vk_bytes(box_side);
        assert_eq!(key.len(), HEADER_LEN + G1_LEN * (1 + inputs_of(box_side)));
        assert!(VerifyingKey::parse(&key).is_ok());
        assert!(VerifyingKey::parse(&key[..key.len() - 1]).is_err());
        let mut long = key.clone();
        long.push(0);
        assert!(VerifyingKey::parse(&long).is_err());
        // The marker is not part of the key: with it the length is no whole
        // number of points.
        assert!(VerifyingKey::parse(&vk_file(box_side)).is_err());
    }
}

#[test]
fn a_key_that_parses_with_another_number_of_inputs_fails_in_verify() {
    // `parse` accepts any whole number of points; the count is checked by
    // `verify` (row 1).
    let (key, inputs, proof) = base();
    let longer = [key.clone(), key[key.len() - G1_LEN..].to_vec()].concat();
    assert!(VerifyingKey::parse(&longer).is_ok());
    assert_eq!(
        program_accepts(&longer, &inputs, &proof),
        Err(SudokuBountyError::InvalidVerifyingKey)
    );
    // And the other way: a key with one point fewer, and with the constant only.
    let shorter = &key[..key.len() - G1_LEN];
    assert!(VerifyingKey::parse(shorter).is_ok());
    assert_eq!(
        program_accepts(shorter, &inputs, &proof),
        Err(SudokuBountyError::InvalidVerifyingKey)
    );
    let constant_only = &key[..CONSTANT + G1_LEN];
    assert!(VerifyingKey::parse(constant_only).is_ok());
    assert_eq!(
        program_accepts(constant_only, &inputs, &proof),
        Err(SudokuBountyError::InvalidVerifyingKey)
    );
}

// ===========================================================================
// Keys
// ===========================================================================

#[test]
fn every_compiled_in_point_is_on_its_curve_in_its_subgroup_and_not_at_infinity() {
    for box_side in [2u8, 3, 4] {
        let key = vk_bytes(box_side);
        let points = 1 + 3 + 1 + inputs_of(box_side);
        let mut offset = 0;
        let mut seen = 0;
        while offset < key.len() {
            // `-alpha` and the points after the header are in G1.
            let g2 = (BETA..CONSTANT).contains(&offset);
            // Checked deserialization: on the curve and in the subgroup.
            if g2 {
                let p = G2Affine::deserialize_uncompressed(&key[offset..offset + G2_LEN])
                    .unwrap_or_else(|e| panic!("{box_side}: G2 point at {offset}: {e:?}"));
                assert!(
                    !p.is_zero(),
                    "{box_side}: G2 point at {offset} is at infinity"
                );
                assert!(p.is_on_curve() && p.is_in_correct_subgroup_assuming_on_curve());
                offset += G2_LEN;
            } else {
                let p = G1Affine::deserialize_uncompressed(&key[offset..offset + G1_LEN])
                    .unwrap_or_else(|e| panic!("{box_side}: G1 point at {offset}: {e:?}"));
                assert!(
                    !p.is_zero(),
                    "{box_side}: G1 point at {offset} is at infinity"
                );
                assert!(p.is_on_curve() && p.is_in_correct_subgroup_assuming_on_curve());
                offset += G1_LEN;
            }
            seen += 1;
        }
        assert_eq!(seen, points, "{box_side}: points in the key");
    }
}

#[test]
fn each_verifying_key_belongs_to_its_proving_key() {
    for box_side in [2u8, 3, 4] {
        let pk = proving_key(box_side);
        let expected = arkgroth::verifying_key_bytes(box_side, &pk.vk).expect("a valid key");
        assert_eq!(vk_bytes(box_side), expected, "{}", key_name(box_side));
        assert_eq!(pk.vk.gamma_abc_g1.len(), inputs_of(box_side) + 1);
    }
}

#[test]
fn the_three_keys_are_different_and_each_starts_with_the_marker() {
    let files: Vec<_> = [2u8, 3, 4].iter().map(|b| vk_file(*b)).collect();
    for f in &files {
        assert!(f.starts_with(MARKER));
        assert_eq!(MARKER, b"sudoku-bounty/insecure-test-setup/v1");
    }
    assert_ne!(files[0], files[1]);
    assert_ne!(files[1], files[2]);
    // Not even the alpha point is shared: three separate setups.
    assert_ne!(
        files[0][MARKER.len()..][..G1_LEN],
        files[1][MARKER.len()..][..G1_LEN]
    );
    assert_ne!(
        files[1][MARKER.len()..][..G1_LEN],
        files[2][MARKER.len()..][..G1_LEN]
    );
}

// ===========================================================================
// The program's public inputs against the circuit crate's
// ===========================================================================

#[test]
fn the_programs_public_inputs_equal_the_circuit_crates() {
    use sudoku_bounty::admission::proof::PublicInputs;
    let wallets = [
        Address::from([0u8; 32]),
        Address::from([0xFF; 32]),
        fixed_solver(),
        unique(),
        unique(),
    ];
    let boards: Vec<Vec<u8>> = vec![
        givens(2),
        givens(3),
        givens(4),
        vec![0u8; 16],
        vec![0u8; 81],
        vec![0u8; 256],
        solution(4),
    ];
    for wallet in &wallets {
        for board in &boards {
            let ours = PublicInputs::new(&sudoku_bounty_address(wallet), board).unwrap();
            let theirs = scalars(wallet, board);
            assert_eq!(ours.as_slice(), theirs.as_slice(), "{} cells", board.len());
            assert_eq!(theirs.len(), 2 + board.len().div_ceil(31));
        }
    }
}

fn sudoku_bounty_address(a: &Address) -> pinocchio::Address {
    pinocchio::Address::from(a.to_bytes())
}

#[test]
fn the_public_inputs_of_each_board_size_have_the_counts_of_15_3() {
    use sudoku_bounty::admission::proof::PublicInputs;
    for (cells, count) in [(16usize, 3usize), (81, 5), (256, 11)] {
        let inputs =
            PublicInputs::new(&pinocchio::Address::from([1u8; 32]), &vec![1u8; cells]).unwrap();
        assert_eq!(inputs.as_slice().len(), count);
    }
}

#[test]
fn public_inputs_hold_at_most_nine_chunks_of_givens() {
    use sudoku_bounty::admission::proof::PublicInputs;
    let w = pinocchio::Address::from([1u8; 32]);
    // Nine chunks of 31 bytes hold 279 givens; a 16x16 board has 256.
    assert!(PublicInputs::new(&w, &vec![0u8; 256]).is_ok());
    assert!(PublicInputs::new(&w, &vec![0u8; 257]).is_ok());
    assert!(
        PublicInputs::new(&w, &vec![0u8; 279]).is_ok(),
        "9 chunks of 31 bytes"
    );
    assert!(
        PublicInputs::new(&w, &vec![0u8; 280]).is_err(),
        "a tenth chunk of givens does not fit"
    );
}

#[test]
fn the_host_verifier_refuses_a_bad_key_point_as_the_key_not_the_proof() {
    // Rows 5 and 6 of spec 15.11 once more on the host, which uses the same
    // source file as the program (the harness program runs them on the
    // syscalls): a point of the key that the curve operations refuse blames
    // the key, never the proof.
    let (key, inputs, proof) = base();
    let g1_bad = [
        uncompressed(&g1_off_curve()),
        uncompressed(&g1_outside_subgroup()),
    ];
    let g2_bad = [
        uncompressed(&g2_off_curve()),
        uncompressed(&g2_outside_subgroup()),
    ];
    let mut cases: Vec<(String, Vec<u8>)> = Vec::new();
    for (n, p) in g1_bad.iter().enumerate() {
        cases.push((format!("-alpha, {n}"), with_point(&key, ALPHA, p)));
        cases.push((format!("input 0, {n}"), with_point(&key, input_point(0), p)));
        cases.push((format!("input 2, {n}"), with_point(&key, input_point(2), p)));
    }
    for (n, p) in g2_bad.iter().enumerate() {
        for (name, offset) in [("beta", BETA), ("-gamma", GAMMA), ("-delta", DELTA)] {
            cases.push((format!("{name}, {n}"), with_point(&key, offset, p)));
        }
    }
    // The addition checks the curve only, so a constant outside the subgroup
    // fails at the pairing, and one off the curve at the addition.
    cases.push((
        "constant outside the subgroup".into(),
        with_point(&key, CONSTANT, &g1_bad[1]),
    ));
    cases.push((
        "constant off the curve".into(),
        with_point(&key, CONSTANT, &g1_bad[0]),
    ));
    for (what, k) in cases {
        assert_eq!(
            program_accepts(&k, &inputs, &proof),
            Err(SudokuBountyError::InvalidVerifyingKey),
            "{what}"
        );
    }
}

fn unhex(s: &str) -> Vec<u8> {
    assert_eq!(s.len() % 2, 0, "odd hex length");
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex digit"))
        .collect()
}

#[test]
fn the_programs_public_inputs_equal_the_shared_vectors() {
    use sudoku_bounty::admission::proof::PublicInputs;
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../circuits/vectors/public_inputs.json"
    );
    let file: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("the vectors file exists"))
            .expect("the vectors file is JSON");
    let vectors = file["vectors"].as_array().expect("a list of vectors");
    assert_eq!(vectors.len(), 36, "the file is cut or has grown");
    let mut sizes = std::collections::BTreeSet::new();
    for v in vectors {
        let name = v["name"].as_str().expect("a name");
        let box_side = v["box_side"].as_u64().expect("box_side") as u8;
        sizes.insert(box_side);
        let wallet: [u8; 32] = unhex(v["wallet"].as_str().expect("wallet"))
            .try_into()
            .expect("32 wallet bytes");
        let givens: Vec<u8> = v["givens"]
            .as_array()
            .expect("givens")
            .iter()
            .map(|c| c.as_u64().expect("a cell") as u8)
            .collect();
        assert_eq!(givens.len(), usize::from(box_side).pow(4), "{name}");
        let expected: Vec<[u8; 32]> = v["public_inputs"]
            .as_array()
            .expect("public_inputs")
            .iter()
            .map(|s| {
                unhex(s.as_str().expect("hex"))
                    .try_into()
                    .expect("32 bytes per input")
            })
            .collect();
        let ours = PublicInputs::new(&pinocchio::Address::from(wallet), &givens).unwrap();
        assert_eq!(ours.as_slice(), expected.as_slice(), "{name}");
    }
    assert_eq!(
        sizes.into_iter().collect::<Vec<_>>(),
        vec![2u8, 3, 4],
        "all three board sizes"
    );
}

// ===========================================================================
// A refused proof whose pairing product shares its last byte with 1
// ===========================================================================

/// The 576 bytes of the pairing product of a proof under the key, as the
/// verifier forms it (spec 15.11).
fn pairing_product(
    key: &[u8],
    inputs: &[[u8; 32]],
    a: &G1Affine,
    b: &G2Affine,
    c: &G1Affine,
) -> Vec<u8> {
    use solana_bls12_381_syscall::{
        bls12_381_g1_addition_unchecked, bls12_381_g1_multiplication, bls12_381_pairing_map,
        Endianness::BE, PodG1Point, PodG2Point, PodScalar, Version::V0,
    };
    let g1 = |at: usize| PodG1Point(key[at..at + G1_LEN].try_into().unwrap());
    let g2 = |at: usize| PodG2Point(key[at..at + G2_LEN].try_into().unwrap());
    let mut folded = g1(CONSTANT);
    for (i, scalar) in inputs.iter().enumerate() {
        let term =
            bls12_381_g1_multiplication(V0, &g1(input_point(i)), &PodScalar(*scalar), BE).unwrap();
        folded = bls12_381_g1_addition_unchecked(V0, &folded, &term, BE).unwrap();
    }
    let point1 = |p: &G1Affine| PodG1Point(uncompressed(p).try_into().unwrap());
    let point2 = |p: &G2Affine| PodG2Point(uncompressed(p).try_into().unwrap());
    bls12_381_pairing_map(
        V0,
        &[point1(a), g1(ALPHA), folded, point1(c)],
        &[point2(b), g2(BETA), g2(GAMMA), g2(DELTA)],
        BE,
    )
    .unwrap()
    .0
    .to_vec()
}

/// The valid proof with C moved by `k` times the generator.
fn proof_with_c_moved(proof: &[u8], k: u64) -> (G1Affine, G2Affine, G1Affine) {
    use ark_ec::CurveGroup;
    let a = G1Affine::deserialize_compressed(&proof[..48]).unwrap();
    let b = G2Affine::deserialize_compressed(&proof[48..144]).unwrap();
    let c = G1Affine::deserialize_compressed(&proof[144..]).unwrap();
    let moved = (c + G1Affine::generator() * Fr::from(k)).into_affine();
    (a, b, moved)
}

/// The smallest `k` for which a proof with C moved by `k` generators is wrong
/// but has a pairing product that ends in the byte 1, as 1 does. Found by search.
const K_LAST_BYTE_ONE: u64 = 175;

#[test]
fn a_wrong_proof_whose_pairing_product_ends_in_the_byte_of_one_is_refused() {
    // A verifier that compared only the last byte of the product with that of 1
    // would accept it.
    let (key, inputs, proof) = base();
    let (a, b, c) = proof_with_c_moved(&proof, 0);
    let one = pairing_product(&key, &inputs, &a, &b, &c);
    assert_eq!(one[..575], [0u8; 575], "the valid proof gives 1");
    assert_eq!(one[575], 1);
    let (a, b, c) = proof_with_c_moved(&proof, K_LAST_BYTE_ONE);
    let product = pairing_product(&key, &inputs, &a, &b, &c);
    assert_eq!(product[575], 1);
    assert_ne!(product, one, "the proof is wrong");
    let wrong = [compressed(&a), compressed(&b), compressed(&c)].concat();
    assert_eq!(wrong.len(), 192);
    assert_eq!(
        program_accepts(&key, &inputs, &wrong),
        Err(SudokuBountyError::InvalidProof)
    );
    harness_err(&key, &inputs, &wrong, INVALID_PROOF, "through the syscalls");
    submit_err(
        &replace_part(&proof, Part::C, &compressed(&c)),
        INVALID_PROOF,
        "through the program",
    );
}
