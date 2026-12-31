#![allow(clippy::needless_range_loop)] // the loops index a proof element and its name together
//! The PLONK verifier of spec 15.16, at three levels:
//!
//! - in `verifier-harness`, a built program that compiles the verifier's own
//!   source files, through the real BLS12-381 syscalls, with a key the test
//!   chooses (keys do not fit in a transaction, so the key sits in an account);
//! - on the host, the same source over the runtime's own implementation of the
//!   syscalls, for the sweeps that would be slow one program run at a time;
//! - against the reference verifier of `common/plonk.rs`, written from the spec,
//!   and against gnark's own verdicts, hashes and preimages recorded in
//!   `circuits/vectors/proofs-scheme-4.json`.
//!
//! Each step of 15.16 has a test that violates only it and asserts its error,
//! and one that shows it runs before the steps after it. The harness is built by
//! hand: see `BUILD_HARNESS` in `common`.

mod common;

use ark_bls12_381::{Fq, Fr, G1Affine};
use ark_ec::{AffineRepr, CurveGroup};
use ark_ff::{BigInteger, Field, PrimeField};
use common::code::*;
use common::plonk::*;
use common::*;
use mollusk_svm::{result::InstructionResult, Mollusk};
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use sudoku_bounty::admission::proof::{plonk, MAX_INPUTS};

// ---------------------------------------------------------------------------
// Running the verifier
// ---------------------------------------------------------------------------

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
    m.compute_budget.compute_unit_limit = 1_400_000;
    m
}

/// A key as an account: the bytes, for a board size, and the inputs it is for.
struct Case {
    key: Vec<u8>,
    log_size: u32,
    key_inputs: u32,
    inputs: Vec<[u8; 32]>,
    proof: Vec<u8>,
}

impl Case {
    /// The valid proof of a board size with its real key.
    fn valid(box_side: u8) -> Self {
        let v = vector("valid", box_side);
        Self {
            key: key_bytes(box_side),
            log_size: log_size(box_side),
            key_inputs: input_count(box_side) as u32,
            inputs: v.inputs,
            proof: v.proof,
        }
    }

    fn with_proof(mut self, proof: Vec<u8>) -> Self {
        self.proof = proof;
        self
    }

    fn with_key(mut self, key: Vec<u8>) -> Self {
        self.key = key;
        self
    }

    fn run(&self) -> InstructionResult {
        let key_address = Address::from([0x77; 32]);
        let size_address = Address::from([0x78; 32]);
        let mut data = (self.inputs.len() as u16).to_le_bytes().to_vec();
        for i in &self.inputs {
            data.extend_from_slice(i);
        }
        data.extend_from_slice(&self.proof);
        let ix = Instruction {
            program_id: harness_id(),
            accounts: vec![
                AccountMeta::new_readonly(key_address, false),
                AccountMeta::new_readonly(size_address, false),
            ],
            data,
        };
        let account = |data: Vec<u8>| Account {
            lamports: 1_000_000_000,
            data,
            owner: system_program(),
            executable: false,
            rent_epoch: 0,
        };
        let mut size = self.log_size.to_le_bytes().to_vec();
        size.extend_from_slice(&self.key_inputs.to_le_bytes());
        harness().process_instruction(
            &ix,
            &[
                (key_address, account(self.key.clone())),
                (size_address, account(size)),
            ],
        )
    }

    /// Runs it and asserts the custom error. Returns the compute units used.
    fn refused(&self, code: u32, what: &str) -> u64 {
        let res = self.run();
        assert_eq!(res.raw_result, Err(custom(code)), "{what}");
        res.compute_units_consumed
    }

    fn accepted(&self, what: &str) -> u64 {
        let res = self.run();
        assert_eq!(res.raw_result, Ok(()), "{what}");
        res.compute_units_consumed
    }
}

/// What the host verifier says, as the error's custom code.
fn host(
    key: &[u8],
    log_size: u32,
    key_inputs: usize,
    inputs: &[[u8; 32]],
    proof: &[u8],
) -> Result<(), u32> {
    use pinocchio::error::ProgramError;
    let code = |e: ProgramError| match e {
        ProgramError::Custom(c) => c,
        other => panic!("not a custom error: {other:?}"),
    };
    let key = plonk::VerifyingKey::parse(key, log_size, key_inputs).map_err(code)?;
    plonk::verify(&key, inputs, proof).map_err(code)
}

fn host_case(c: &Case) -> Result<(), u32> {
    host(
        &c.key,
        c.log_size,
        c.key_inputs as usize,
        &c.inputs,
        &c.proof,
    )
}

// ---------------------------------------------------------------------------
// Proof surgery
// ---------------------------------------------------------------------------

const POINTS_LEN: usize = 9 * 48;

fn with_point(proof: &[u8], i: usize, bytes: &[u8; 48]) -> Vec<u8> {
    let mut p = proof.to_vec();
    p[48 * i..48 * (i + 1)].copy_from_slice(bytes);
    p
}

fn with_value(proof: &[u8], i: usize, bytes: &[u8; 32]) -> Vec<u8> {
    let mut p = proof.to_vec();
    p[POINTS_LEN + 32 * i..POINTS_LEN + 32 * (i + 1)].copy_from_slice(bytes);
    p
}

fn value_at(proof: &[u8], i: usize) -> [u8; 32] {
    proof[POINTS_LEN + 32 * i..POINTS_LEN + 32 * (i + 1)]
        .try_into()
        .unwrap()
}

/// The scalar field's prime, from arkworks.
fn prime() -> [u8; 32] {
    Fr::MODULUS.to_bytes_be().try_into().unwrap()
}

fn plus_one(mut b: [u8; 32]) -> [u8; 32] {
    for byte in b.iter_mut().rev() {
        if *byte == 0xff {
            *byte = 0;
        } else {
            *byte += 1;
            break;
        }
    }
    b
}

fn minus_one(mut b: [u8; 32]) -> [u8; 32] {
    for byte in b.iter_mut().rev() {
        if *byte == 0 {
            *byte = 0xff;
        } else {
            *byte -= 1;
            break;
        }
    }
    b
}

/// Values that are not below the prime.
fn at_or_above_prime() -> Vec<(&'static str, [u8; 32])> {
    vec![
        ("p", prime()),
        ("p + 1", plus_one(prime())),
        ("2^256 - 1", [0xff; 32]),
        ("p with a larger top byte", {
            let mut b = prime();
            b[0] += 1;
            b
        }),
    ]
}

// ---------------------------------------------------------------------------
// Points that the decompression must refuse
// ---------------------------------------------------------------------------

/// Compressed infinity, written in the ways a sender might.
fn infinity_forms() -> Vec<(&'static str, [u8; 48])> {
    let mut canonical = [0u8; 48];
    canonical[0] = 0xc0;
    let mut flag_only = [0u8; 48];
    flag_only[0] = 0x40;
    let mut with_sort = [0u8; 48];
    with_sort[0] = 0xe0;
    let mut infinity_with_x = [0u8; 48];
    infinity_with_x[0] = 0xc0;
    infinity_with_x[47] = 1;
    vec![
        ("0xc0 and zeros", canonical),
        ("the infinity flag alone", flag_only),
        ("infinity with the sort flag", with_sort),
        ("infinity flag with a nonzero x", infinity_with_x),
    ]
}

fn x_without_a_point() -> [u8; 48] {
    let x = (1u64..)
        .map(Fq::from)
        .find(|x| G1Affine::get_point_from_x_unchecked(*x, false).is_none())
        .unwrap();
    let mut bytes = fq_be(&x);
    bytes[0] |= 0x80;
    bytes
}

fn x_not_below_the_field_prime() -> [u8; 48] {
    let mut bytes: [u8; 48] = Fq::MODULUS.to_bytes_be().try_into().unwrap();
    bytes[0] |= 0x80;
    bytes
}

fn outside_the_subgroup() -> G1Affine {
    (1u64..)
        .filter_map(|x| G1Affine::get_point_from_x_unchecked(Fq::from(x), false))
        .find(|p| !p.is_in_correct_subgroup_assuming_on_curve())
        .unwrap()
}

fn without_the_compression_flag(point: &[u8; 48]) -> [u8; 48] {
    let mut b = *point;
    b[0] &= 0x7f;
    b
}

/// Every way a point can be unreadable, for step 3.
fn unreadable_points(valid: &[u8; 48]) -> Vec<(&'static str, [u8; 48])> {
    let mut all = infinity_forms();
    all.push(("no compression flag", without_the_compression_flag(valid)));
    all.push(("an x that has no point", x_without_a_point()));
    all.push((
        "an x not below the field's prime",
        x_not_below_the_field_prime(),
    ));
    all.push((
        "a point outside the subgroup",
        g1_compressed(&outside_the_subgroup()),
    ));
    all
}

fn point_of(proof: &[u8], i: usize) -> [u8; 48] {
    proof[48 * i..48 * (i + 1)].try_into().unwrap()
}

fn base_case_with(base: &Case, proof: Vec<u8>) -> Case {
    Case {
        key: base.key.clone(),
        log_size: base.log_size,
        key_inputs: base.key_inputs,
        inputs: base.inputs.clone(),
        proof,
    }
}

// ---------------------------------------------------------------------------
// Valid proofs
// ---------------------------------------------------------------------------

#[test]
fn the_harness_accepts_every_gnark_proof_for_its_inputs() {
    for v in vectors() {
        let case = Case {
            key: key_bytes(v.box_side),
            log_size: log_size(v.box_side),
            key_inputs: input_count(v.box_side) as u32,
            inputs: v.inputs.clone(),
            proof: v.proof.clone(),
        };
        let used = case.accepted(&format!("{} {}", v.kind, v.box_side));
        println!(
            "plonk, {}, box side {}: {used} compute units",
            v.kind, v.box_side
        );
        assert_eq!(
            host_case(&case),
            Ok(()),
            "on the host: {} {}",
            v.kind,
            v.box_side
        );
    }
}

#[test]
fn the_harness_accepts_the_proofs_of_the_module_the_sdks_use() {
    // `circuits/gnark/plonk`, the prover module, writes the proof's 624 bytes
    // itself; its output is what a wallet sends.
    let all = prover_vectors();
    assert_eq!(all.len(), 2);
    for v in all {
        let case = Case {
            key: key_bytes(v.box_side),
            log_size: log_size(v.box_side),
            key_inputs: input_count(v.box_side) as u32,
            inputs: v.inputs.clone(),
            proof: v.proof.clone(),
        };
        case.accepted(&format!("the prover module, box side {}", v.box_side));
        assert_eq!(host_case(&case), Ok(()));
        // And it is a proof of that statement only.
        let mut other = base_case_with(&case, v.proof.clone());
        other.inputs[0] = plus_one(other.inputs[0]);
        other.refused(INVALID_PROOF, "the prover module's proof for other inputs");
    }
}

#[test]
fn a_proof_is_refused_with_the_inputs_of_another_statement() {
    let other = vector("other_givens", 2);
    let b = vector("valid_b", 2);
    for (inputs, what) in [
        (&other.inputs, "other givens"),
        (&b.inputs, "another wallet"),
    ] {
        let mut case = Case::valid(2);
        case.inputs = inputs.clone();
        case.refused(INVALID_PROOF, what);
        assert_eq!(host_case(&case), Err(INVALID_PROOF), "on the host: {what}");
    }
    // Each input alone: changing one scalar by one refuses the proof.
    for i in 0..3 {
        let mut case = Case::valid(2);
        case.inputs[i] = plus_one(case.inputs[i]);
        case.refused(INVALID_PROOF, &format!("input {i} plus one"));
    }
    // The other board size's proof does not mix with this key.
    let nine = vector("valid", 3);
    let mut case = Case::valid(2);
    case.proof = nine.proof.clone();
    case.refused(INVALID_PROOF, "a 9x9 proof under the 4x4 key");
}

#[test]
fn the_two_keys_are_not_interchangeable() {
    let mut case = Case::valid(3);
    case.key = key_bytes(2);
    case.log_size = log_size(2);
    case.refused(
        INVALID_PROOF,
        "the 4x4 key and domain for a 9x9 proof and inputs",
    );
    // The count of inputs is the key's: the 9x9 count with the 4x4 key.
    let mut case = Case::valid(3);
    case.key = key_bytes(2);
    case.log_size = log_size(2);
    case.key_inputs = 3;
    case.refused(INVALID_VERIFYING_KEY, "five inputs for a key of three");
}

// ---------------------------------------------------------------------------
// Step 9 and agreement with gnark: damage to each of the fifteen elements
// ---------------------------------------------------------------------------

#[test]
fn every_proof_that_gnark_refuses_is_refused_with_invalid_proof() {
    let all = damaged();
    assert_eq!(all.len(), 30);
    for d in all {
        let case = Case::valid(d.box_side).with_proof(d.proof.clone());
        case.refused(
            INVALID_PROOF,
            &format!(
                "{} damaged, box side {}, gnark: {}",
                d.name, d.box_side, d.gnark_error
            ),
        );
        assert_eq!(
            host_case(&case),
            Err(INVALID_PROOF),
            "on the host: {} damaged, box side {}",
            d.name,
            d.box_side
        );
    }
}

#[test]
fn each_of_the_nine_points_replaced_by_another_valid_point_is_refused() {
    for box_side in [2u8, 3] {
        let base = Case::valid(box_side);
        let generator = g1_compressed(&G1Affine::generator());
        for i in 0..9 {
            let next = point_of(&base.proof, (i + 1) % 9);
            for (what, point) in [("the generator", generator), ("the next point", next)] {
                if point == point_of(&base.proof, i) {
                    continue;
                }
                base_case_with(&base, with_point(&base.proof, i, &point)).refused(
                    INVALID_PROOF,
                    &format!("{} replaced by {what}, box side {box_side}", POINT_NAMES[i]),
                );
            }
        }
    }
}

#[test]
fn each_of_the_six_values_changed_by_one_either_way_is_refused() {
    for box_side in [2u8, 3] {
        let base = Case::valid(box_side);
        for i in 0..6 {
            let value = value_at(&base.proof, i);
            for (what, changed) in [
                ("plus one", plus_one(value)),
                ("minus one", minus_one(value)),
            ] {
                base_case_with(&base, with_value(&base.proof, i, &changed)).refused(
                    INVALID_PROOF,
                    &format!("{} {what}, box side {box_side}", VALUE_NAMES[i]),
                );
            }
        }
    }
}

#[test]
fn each_of_the_six_values_swapped_with_another_is_refused() {
    let base = Case::valid(2);
    for i in 0..6 {
        let j = (i + 1) % 6;
        let (a, b) = (value_at(&base.proof, i), value_at(&base.proof, j));
        if a == b {
            continue;
        }
        let swapped = with_value(&with_value(&base.proof, i, &b), j, &a);
        base_case_with(&base, swapped).refused(
            INVALID_PROOF,
            &format!("{} and {} swapped", VALUE_NAMES[i], VALUE_NAMES[j]),
        );
    }
}

#[test]
fn the_points_of_the_proof_in_another_order_are_refused() {
    let base = Case::valid(2);
    for (i, j) in [(0, 1), (1, 2), (4, 5), (5, 6), (7, 8)] {
        let (a, b) = (point_of(&base.proof, i), point_of(&base.proof, j));
        let swapped = with_point(&with_point(&base.proof, i, &b), j, &a);
        base_case_with(&base, swapped).refused(
            INVALID_PROOF,
            &format!("{} and {} swapped", POINT_NAMES[i], POINT_NAMES[j]),
        );
    }
}

#[test]
fn l_r_or_o_set_to_zero_is_refused_with_invalid_proof() {
    for box_side in [2u8, 3] {
        let base = Case::valid(box_side);
        let full = base.accepted("the unchanged proof");
        for (i, name) in [(0, "l"), (1, "r"), (2, "o")] {
            let case = base_case_with(&base, with_value(&base.proof, i, &[0u8; 32]));
            let used = case.refused(INVALID_PROOF, &format!("{name} = 0, box side {box_side}"));
            // It went through the pairing check, the last step.
            assert!(
                used > full / 2,
                "{name} = 0 stopped early: {used} against {full}"
            );
            assert_eq!(
                host_case(&case),
                Err(INVALID_PROOF),
                "on the host: {name} = 0"
            );
        }
    }
    // All three together.
    let base = Case::valid(2);
    let mut proof = base.proof.clone();
    for i in 0..3 {
        proof = with_value(&proof, i, &[0u8; 32]);
    }
    base_case_with(&base, proof).refused(INVALID_PROOF, "l = r = o = 0");
}

// ---------------------------------------------------------------------------
// Step 1: the key and the number of inputs
// ---------------------------------------------------------------------------

#[test]
fn step_1_a_key_of_another_length_is_refused_with_invalid_verifying_key() {
    let key = key_bytes(2);
    assert_eq!(key.len(), KEY_LEN);
    for length in [
        0,
        1,
        31,
        95,
        96,
        97,
        8 * 96 - 1,
        8 * 96,
        8 * 96 + 191,
        8 * 96 + 192,
        KEY_LEN - 96,
        KEY_LEN - 33,
        KEY_LEN - 32,
        KEY_LEN - 1,
        KEY_LEN + 1,
        KEY_LEN + 32,
        KEY_LEN + 96,
        2 * KEY_LEN,
    ] {
        let mut bytes = key.clone();
        bytes.resize(length, 0);
        Case::valid(2)
            .with_key(bytes)
            .refused(INVALID_VERIFYING_KEY, &format!("a key of {length} bytes"));
    }
}

#[test]
fn step_1_every_length_around_the_key_on_the_host() {
    for box_side in [2u8, 3] {
        let key = key_bytes(box_side);
        let v = vector("valid", box_side);
        for length in 0..=KEY_LEN + 200 {
            let mut bytes = key.clone();
            bytes.resize(length, 0);
            let parsed =
                plonk::VerifyingKey::parse(&bytes, log_size(box_side), input_count(box_side));
            if length == KEY_LEN {
                assert!(parsed.is_ok(), "the exact length");
                assert_eq!(
                    host(
                        &bytes,
                        log_size(box_side),
                        v.inputs.len(),
                        &v.inputs,
                        &v.proof
                    ),
                    Ok(())
                );
            } else {
                assert!(
                    matches!(
                        parsed,
                        Err(pinocchio::error::ProgramError::Custom(c)) if c == INVALID_VERIFYING_KEY
                    ),
                    "length {length}"
                );
            }
        }
    }
}

#[test]
fn step_1_each_scalar_of_the_key_not_below_the_prime_is_refused() {
    let offsets = [8 * 96 + 192, 8 * 96 + 192 + 32, 8 * 96 + 192 + 64];
    for (name, offset) in ["1/n", "omega", "the coset shift"].iter().zip(offsets) {
        for (what, bad) in at_or_above_prime() {
            let mut key = key_bytes(2);
            key[offset..offset + 32].copy_from_slice(&bad);
            Case::valid(2)
                .with_key(key)
                .refused(INVALID_VERIFYING_KEY, &format!("{name} = {what}"));
        }
        // The largest value below the prime is read; the proof then fails.
        let mut key = key_bytes(2);
        key[offset..offset + 32].copy_from_slice(&minus_one(prime()));
        Case::valid(2)
            .with_key(key)
            .refused(INVALID_PROOF, &format!("{name} = p - 1"));
    }
}

#[test]
fn step_1_a_number_of_inputs_that_is_not_the_keys_is_refused() {
    let v = vector("valid", 2);
    let extra = {
        let mut i = v.inputs.clone();
        i.push([0u8; 32]);
        i
    };
    let fewer = v.inputs[..v.inputs.len() - 1].to_vec();
    for (what, inputs) in [
        ("none", vec![]),
        ("one short", fewer),
        ("one more", extra),
        ("the 9x9 count", vector("valid", 3).inputs),
    ] {
        let mut case = Case::valid(2);
        case.inputs = inputs.clone();
        case.refused(INVALID_VERIFYING_KEY, what);
        assert_eq!(
            host(&key_bytes(2), 9, 3, &inputs, &v.proof),
            Err(INVALID_VERIFYING_KEY),
            "on the host: {what}"
        );
    }
    // A key for another count than the inputs it is given.
    let mut case = Case::valid(2);
    case.key_inputs = 5;
    case.refused(INVALID_VERIFYING_KEY, "a key for 5 inputs, 3 given");
}

#[test]
fn step_1_more_inputs_than_any_board_has_are_refused_even_when_the_key_agrees() {
    assert_eq!(MAX_INPUTS, 11);
    let v = vector("valid", 2);
    for count in [MAX_INPUTS + 1, MAX_INPUTS + 2, 40] {
        let inputs = vec![v.inputs[0]; count];
        let mut case = Case::valid(2);
        case.inputs = inputs.clone();
        case.key_inputs = count as u32;
        case.refused(
            INVALID_VERIFYING_KEY,
            &format!("{count} inputs, the key says {count}"),
        );
        assert_eq!(
            host(&key_bytes(2), 9, count, &inputs, &v.proof),
            Err(INVALID_VERIFYING_KEY)
        );
    }
}

#[test]
fn step_1_the_most_inputs_of_a_board_are_read_and_the_proof_then_fails() {
    // 11 inputs, those of a 16x16 board, are the most the verifier takes.
    let v = vector("valid", 2);
    let mut case = Case::valid(2);
    case.inputs = vec![v.inputs[0]; MAX_INPUTS];
    case.key_inputs = MAX_INPUTS as u32;
    case.refused(INVALID_PROOF, "11 inputs for a key that says 11");
}

#[test]
fn step_1_comes_before_the_proof_is_looked_at() {
    // A wrong number of inputs, with a proof of the wrong length, with a point
    // at infinity and with a value above the prime: the key's error.
    let mut case = Case::valid(2);
    case.inputs.pop();
    case.proof = with_value(&case.proof, 0, &[0xff; 32]);
    case.proof = with_point(&case.proof, 0, &infinity_forms()[0].1);
    case.proof.pop();
    case.refused(
        INVALID_VERIFYING_KEY,
        "inputs, length, infinity and a large value",
    );
    // And a bad key with a proof of the wrong length.
    let mut key = key_bytes(2);
    key.pop();
    let mut case = Case::valid(2).with_key(key);
    case.proof.pop();
    case.refused(INVALID_VERIFYING_KEY, "a bad key and a bad length");
}

// ---------------------------------------------------------------------------
// Step 2: the length of the proof
// ---------------------------------------------------------------------------

#[test]
fn step_2_a_proof_of_another_length_is_refused_with_invalid_proof_length() {
    let base = Case::valid(2);
    for length in [
        0,
        1,
        47,
        48,
        POINTS_LEN,
        POINTS_LEN + 1,
        PLONK_PROOF_LEN - 32,
        PLONK_PROOF_LEN - 1,
        PLONK_PROOF_LEN + 1,
        PLONK_PROOF_LEN + 32,
        664,
        2 * PLONK_PROOF_LEN,
        1_000,
    ] {
        let mut proof = base.proof.clone();
        proof.resize(length, 0);
        let case = base_case_with(&base, proof);
        let used = case.refused(INVALID_PROOF_LENGTH, &format!("a proof of {length} bytes"));
        println!("plonk refused at step 2, {length} bytes: {used} compute units");
        assert_eq!(
            host_case(&case),
            Err(INVALID_PROOF_LENGTH),
            "on the host: {length}"
        );
    }
}

#[test]
fn step_2_every_length_up_to_the_proof_and_past_it_on_the_host() {
    let v = vector("valid", 2);
    let key = key_bytes(2);
    for length in 0..=PLONK_PROOF_LEN + 100 {
        let mut proof = v.proof.clone();
        proof.resize(length, 0);
        let got = host(&key, 9, 3, &v.inputs, &proof);
        if length == PLONK_PROOF_LEN {
            assert_eq!(got, Ok(()));
        } else {
            assert_eq!(got, Err(INVALID_PROOF_LENGTH), "length {length}");
        }
    }
}

#[test]
fn step_2_comes_before_the_points_and_the_values() {
    let base = Case::valid(2);
    // One byte short, with infinity in the first point and a value above the
    // prime: the length's error.
    let mut proof = with_point(&base.proof, 0, &infinity_forms()[0].1);
    proof = with_value(&proof, 0, &[0xff; 32]);
    proof.pop();
    base_case_with(&base, proof).refused(
        INVALID_PROOF_LENGTH,
        "a short proof with infinity and a large value",
    );
}

#[test]
fn step_2_gnarks_664_bytes_are_not_accepted() {
    // gnark writes two length fields more and the linearised value (spec 15.16).
    let base = Case::valid(2);
    let mut proof = vec![0u8; 4];
    proof.extend_from_slice(&base.proof);
    proof.resize(664, 0);
    base_case_with(&base, proof).refused(INVALID_PROOF_LENGTH, "664 bytes");
}

// ---------------------------------------------------------------------------
// Step 3: the nine points
// ---------------------------------------------------------------------------

#[test]
fn step_3_each_point_that_cannot_be_read_in_each_place_is_refused() {
    for box_side in [2u8, 3] {
        let base = Case::valid(box_side);
        for i in 0..9 {
            let valid = point_of(&base.proof, i);
            for (what, bytes) in unreadable_points(&valid) {
                let case = base_case_with(&base, with_point(&base.proof, i, &bytes));
                case.refused(
                    INVALID_PROOF_POINT,
                    &format!("{}: {what}, box side {box_side}", POINT_NAMES[i]),
                );
                assert_eq!(
                    host_case(&case),
                    Err(INVALID_PROOF_POINT),
                    "on the host: {}: {what}",
                    POINT_NAMES[i]
                );
            }
        }
    }
}

#[test]
fn step_3_a_point_at_infinity_costs_less_than_a_whole_proof() {
    let base = Case::valid(2);
    let full = base.accepted("valid");
    // The infinity flags are looked at before any decompression.
    let early = base_case_with(&base, with_point(&base.proof, 8, &infinity_forms()[0].1))
        .refused(INVALID_PROOF_POINT, "infinity in the last point");
    assert!(early < full / 10, "{early} against {full}");
    println!("plonk refused at step 3, infinity: {early} compute units");
    let no_point = base_case_with(&base, with_point(&base.proof, 0, &x_without_a_point()))
        .refused(INVALID_PROOF_POINT, "the first point does not decompress");
    println!("plonk refused at step 3, first point: {no_point} compute units");
}

#[test]
fn step_3_comes_before_the_values() {
    let base = Case::valid(2);
    // A point at infinity and values above the prime: the point's error.
    let mut proof = with_point(&base.proof, 4, &infinity_forms()[0].1);
    for i in 0..6 {
        proof = with_value(&proof, i, &[0xff; 32]);
    }
    base_case_with(&base, proof).refused(INVALID_PROOF_POINT, "infinity and large values");
    // The same with a point that has no compression flag.
    let mut proof = with_point(
        &base.proof,
        0,
        &without_the_compression_flag(&point_of(&base.proof, 0)),
    );
    proof = with_value(&proof, 0, &prime());
    base_case_with(&base, proof).refused(INVALID_PROOF_POINT, "no flag and a large value");
}

// ---------------------------------------------------------------------------
// Step 4: the six values
// ---------------------------------------------------------------------------

#[test]
fn step_4_each_value_not_below_the_prime_is_refused_before_the_pairing() {
    for box_side in [2u8, 3] {
        let base = Case::valid(box_side);
        let full = base.accepted("valid");
        for i in 0..6 {
            for (what, bad) in at_or_above_prime() {
                let case = base_case_with(&base, with_value(&base.proof, i, &bad));
                let used = case.refused(
                    INVALID_PROOF,
                    &format!("{} = {what}, box side {box_side}", VALUE_NAMES[i]),
                );
                // The error is the one of step 9; what tells the steps apart is
                // that this one stops after the nine decompressions.
                assert!(
                    used < full / 2,
                    "{} = {what}: {used} compute units against {full}",
                    VALUE_NAMES[i]
                );
                println!("plonk refused at step 4, box side {box_side}, {} = {what}: {used} compute units", VALUE_NAMES[i]);
                assert_eq!(host_case(&case), Err(INVALID_PROOF));
            }
        }
    }
}

#[test]
fn step_4_the_same_element_written_with_the_prime_added_is_refused() {
    // value + p is the same element written a second way; it fits in 256 bits.
    let base = Case::valid(2);
    let full = base.accepted("valid");
    let mut tried = 0;
    for i in 0..6 {
        let value = fr_of(&value_at(&base.proof, i)).unwrap();
        let mut bytes = value_at(&base.proof, i);
        let p = prime();
        let mut carry = 0u16;
        for k in (0..32).rev() {
            let sum = u16::from(bytes[k]) + u16::from(p[k]) + carry;
            bytes[k] = (sum & 0xff) as u8;
            carry = sum >> 8;
        }
        if carry != 0 {
            continue;
        }
        tried += 1;
        assert_eq!(Fr::from_be_bytes_mod_order(&bytes), value);
        let used = base_case_with(&base, with_value(&base.proof, i, &bytes))
            .refused(INVALID_PROOF, &format!("{} plus the prime", VALUE_NAMES[i]));
        assert!(
            used < full / 2,
            "{} plus p reached the pairing",
            VALUE_NAMES[i]
        );
    }
    assert!(tried > 0, "at least one value fits with the prime added");
}

#[test]
fn step_4_the_value_just_below_the_prime_is_read() {
    // p - 1 is a canonical element: the proof is read, and fails only at step 9.
    let base = Case::valid(2);
    let full = base.accepted("valid");
    for i in 0..6 {
        let used = base_case_with(&base, with_value(&base.proof, i, &minus_one(prime())))
            .refused(INVALID_PROOF, &format!("{} = p - 1", VALUE_NAMES[i]));
        assert!(used > full / 2, "{} = p - 1 stopped early", VALUE_NAMES[i]);
    }
}

// ---------------------------------------------------------------------------
// Step 5: a product of zero
// ---------------------------------------------------------------------------

/// A key and a proof for which `zeta - omega^power` is zero, by choosing
/// `omega` after `zeta`. The committed keys cannot be made to do it: `zeta` is a
/// hash. The proof is the valid one with another `H0`, which changes `zeta`; it
/// is invalid, which does not matter: step 5 comes before the pairing.
fn key_with_zeta_as_a_root(box_side: u8, power: u32) -> Option<(Vec<u8>, Vec<u8>)> {
    let v = vector("valid", box_side);
    let key = KeyRef::parse(&key_bytes(box_side), log_size(box_side));
    let mut proof = ProofRef::parse(&v.proof);
    for attempt in 0..64u64 {
        proof.points[4] = (G1Affine::generator() * Fr::from(attempt + 2)).into_affine();
        let t = transcript(&key, &v.inputs, &proof, Last::Spec).ok()?;
        // omega with omega^power = zeta, for a power of two, by square roots.
        let mut root = Some(t.zeta);
        let mut left = power;
        while left > 1 {
            root = root.and_then(|r| r.sqrt());
            left /= 2;
        }
        if let Some(root) = root {
            let mut changed = key.clone();
            changed.omega = root;
            return Some((changed.to_bytes(), proof.to_bytes()));
        }
    }
    None
}

#[test]
fn step_5_zeta_equal_to_a_point_of_the_public_inputs_is_refused_before_the_syscalls() {
    // With 3 inputs the factors are zeta - 1, zeta - omega, zeta - omega^2; with
    // 5 they go up to omega^4. Powers 1, 2 and 4 are the second, third and fifth.
    for (box_side, powers) in [(2u8, vec![1u32, 2]), (3, vec![1, 2, 4])] {
        let full = Case::valid(box_side).accepted("valid");
        for power in powers {
            let (key, proof) = key_with_zeta_as_a_root(box_side, power)
                .unwrap_or_else(|| panic!("no zeta with a root of order {power}"));
            let case = base_case_with(&Case::valid(box_side), proof.clone()).with_key(key.clone());
            let used = case.refused(
                INVALID_PROOF,
                &format!("zeta = omega^{power}, box side {box_side}"),
            );
            // The reference says the same: there is no inverse.
            let t = transcript(
                &KeyRef::parse(&key, log_size(box_side)),
                &case.inputs,
                &ProofRef::parse(&proof),
                Last::Spec,
            );
            assert!(matches!(t, Err(Stop::NoInverse)), "omega^{power}");
            assert_eq!(host_case(&case), Err(INVALID_PROOF));
            // It stopped after the decompressions of step 3, before the
            // multiplications of steps 6 to 8.
            assert!(
                used < full / 2,
                "zeta = omega^{power}: {used} against {full}"
            );
            println!(
                "plonk refused at step 5, box side {box_side}, omega^{power}: {used} compute units"
            );
        }
    }
}

#[test]
fn step_5_the_same_proof_with_the_real_key_goes_on_to_the_pairing() {
    // Control for the test above: the proof with the changed H0 and the real key
    // fails at step 9, after the syscalls.
    let (_, proof) = key_with_zeta_as_a_root(2, 1).unwrap();
    let case = base_case_with(&Case::valid(2), proof);
    let used = case.refused(INVALID_PROOF, "the real key");
    let full = Case::valid(2).accepted("valid");
    assert!(used > full / 2, "{used} against {full}");
}

// ---------------------------------------------------------------------------
// Steps 6 to 8: a key that makes a syscall fail
// ---------------------------------------------------------------------------

fn off_curve_g1() -> [u8; 96] {
    // (1, 1) is not on y^2 = x^3 + 4.
    let mut out = [0u8; 96];
    out[47] = 1;
    out[95] = 1;
    out
}

fn with_key_point(key: &[u8], i: usize, bytes: &[u8]) -> Vec<u8> {
    let mut k = key.to_vec();
    k[96 * i..96 * i + bytes.len()].copy_from_slice(bytes);
    k
}

const KEY_POINT_NAMES: [&str; 8] = ["S1", "S2", "S3", "Ql", "Qr", "Qm", "Qo", "Qk"];

#[test]
fn steps_6_and_7_a_key_point_off_the_curve_is_refused_with_invalid_verifying_key() {
    for box_side in [2u8, 3] {
        for (i, name) in KEY_POINT_NAMES.iter().enumerate() {
            let key = with_key_point(&key_bytes(box_side), i, &off_curve_g1());
            Case::valid(box_side).with_key(key).refused(
                INVALID_VERIFYING_KEY,
                &format!("{name} off the curve, box side {box_side}"),
            );
        }
    }
}

#[test]
fn step_8_a_secret_off_the_curve_is_refused_with_invalid_verifying_key() {
    let mut key = key_bytes(2);
    let mut bad = [0u8; 192];
    bad[47] = 1;
    bad[191] = 1;
    key[8 * 96..8 * 96 + 192].copy_from_slice(&bad);
    let used = Case::valid(2)
        .with_key(key)
        .refused(INVALID_VERIFYING_KEY, "the secret off the curve");
    let full = Case::valid(2).accepted("valid");
    // The pairing is the last syscall.
    assert!(used > full / 2, "{used} against {full}");
}

#[test]
fn steps_6_and_7_a_key_point_outside_the_subgroup_is_refused_with_invalid_verifying_key() {
    // On the curve, but in a group of another order: the runtime's
    // multiplication refuses it, and the verifier maps that to the key's error
    // (the test of a built key's points, 15.13, is what keeps it out of a key).
    let outside = g1_raw_unchecked(&outside_the_subgroup());
    for (i, name) in KEY_POINT_NAMES.iter().enumerate() {
        let key = with_key_point(&key_bytes(2), i, &outside);
        Case::valid(2).with_key(key).refused(
            INVALID_VERIFYING_KEY,
            &format!("{name} outside the subgroup"),
        );
    }
}

fn g1_raw_unchecked(p: &G1Affine) -> [u8; 96] {
    let (x, y) = p.xy().unwrap();
    let mut out = [0u8; 96];
    out[..48].copy_from_slice(&fq_be(&x));
    out[48..].copy_from_slice(&fq_be(&y));
    out
}

#[test]
fn a_selector_point_at_infinity_is_read_and_the_proof_fails() {
    // 15.16: a Q point may be at infinity. The verifier does not crash on it, and
    // the proof, made for the real key, no longer holds.
    let mut infinity = [0u8; 96];
    infinity[0] = 0x40;
    for (i, name) in KEY_POINT_NAMES.iter().enumerate().skip(3) {
        let key = with_key_point(&key_bytes(2), i, &infinity);
        Case::valid(2)
            .with_key(key)
            .refused(INVALID_PROOF, &format!("{name} at infinity"));
    }
}

#[test]
fn a_permutation_point_or_the_secret_at_infinity_is_read_and_the_proof_fails() {
    // The syscalls take infinity as an input (spec 15.16, first steps); the
    // proof, made for the real key, no longer holds.
    let mut infinity = [0u8; 96];
    infinity[0] = 0x40;
    for (i, name) in KEY_POINT_NAMES.iter().enumerate().take(3) {
        let key = with_key_point(&key_bytes(2), i, &infinity);
        Case::valid(2)
            .with_key(key)
            .refused(INVALID_PROOF, &format!("{name} at infinity"));
    }
    let mut key = key_bytes(2);
    let mut secret = [0u8; 192];
    secret[0] = 0x40;
    key[8 * 96..8 * 96 + 192].copy_from_slice(&secret);
    Case::valid(2)
        .with_key(key)
        .refused(INVALID_PROOF, "the secret at infinity");
}

#[test]
fn a_key_point_that_is_another_valid_point_gives_invalid_proof() {
    let g = g1_raw(&G1Affine::generator());
    for (i, name) in KEY_POINT_NAMES.iter().enumerate() {
        let key = with_key_point(&key_bytes(2), i, &g);
        Case::valid(2)
            .with_key(key)
            .refused(INVALID_PROOF, &format!("{name} replaced by the generator"));
    }
}

#[test]
fn a_domain_of_another_size_gives_invalid_proof() {
    for log in [0u32, 1, 8, 10, 12, 13, 31] {
        let mut case = Case::valid(2);
        case.log_size = log;
        case.refused(INVALID_PROOF, &format!("log_size {log} for the 4x4 key"));
    }
}

// ---------------------------------------------------------------------------
// Public inputs
// ---------------------------------------------------------------------------

#[test]
fn a_public_input_not_below_the_prime_is_refused_with_invalid_proof() {
    // `PublicInputs` always writes canonical scalars (15.3); the verifier itself
    // refuses the others, at step 5, with the error of an invalid proof.
    let full = Case::valid(2).accepted("valid");
    for i in 0..3 {
        for (what, bad) in at_or_above_prime() {
            let mut case = Case::valid(2);
            case.inputs[i] = bad;
            let used = case.refused(INVALID_PROOF, &format!("input {i} = {what}"));
            // Step 5 comes before the multiplications of steps 6 to 8 and the
            // pairing: the refusal costs well under half of a whole proof.
            assert!(used < full / 2, "input {i} = {what}: {used} against {full}");
            assert_eq!(host_case(&case), Err(INVALID_PROOF));
        }
    }
}

// ---------------------------------------------------------------------------
// The reference verifier and the program agree on what they accept and refuse
// ---------------------------------------------------------------------------

#[test]
fn the_program_and_the_reference_agree_on_a_spread_of_damaged_proofs() {
    for box_side in [2u8, 3] {
        let v = vector("valid", box_side);
        let key = KeyRef::parse(&key_bytes(box_side), log_size(box_side));
        let proof = ProofRef::parse(&v.proof);
        let mut cases: Vec<ProofRef> = vec![proof.clone()];
        for i in 0..6 {
            let mut p = proof.clone();
            p.values[i] += Fr::from(1u64);
            cases.push(p);
            let mut p = proof.clone();
            p.values[i] = Fr::from(0u64);
            cases.push(p);
        }
        for i in 0..9 {
            let mut p = proof.clone();
            p.points[i] = (p.points[i] + G1Affine::generator()).into_affine();
            cases.push(p);
        }
        for p in cases {
            let want = accepts(&key, &v.inputs, &p, Last::Spec);
            let case = base_case_with(&Case::valid(box_side), p.to_bytes());
            let got = host_case(&case);
            assert_eq!(got.is_ok(), want);
            if !want {
                assert_eq!(got, Err(INVALID_PROOF));
            }
        }
    }
}

// ---------------------------------------------------------------------------
// The forgeries of spec 15.16: a last challenge that does not cover everything
// ---------------------------------------------------------------------------
//
// The forgeries need no secret. The key's G1 points and the proof's are known
// multiples of the generator G (a real key's points are commitments to
// polynomials the circuit fixes; here the test fixes them), while the G2 point
// is the real ceremony's, whose secret nobody knows. The pairing check passes
// when both sides are the point at infinity:
//
//   right: W + lambda W' = 0           so W' = -W / lambda
//   left:  F - f G + lambda (Z - zw G) + zeta W + lambda omega zeta W' = 0
//
// With Z = zw G, the left side is F - f G + (zeta - omega zeta) W, so
// W = (F - f G) / (omega zeta - zeta). It is solvable only when lambda does not
// get in the way: when it is constant, or leaves out W or W' (or both) or other
// parts. Each test below builds the forgery for one flawed last challenge. The
// reference with that flaw accepts it, the reference of the spec does not, and
// the program refuses it with `InvalidProof` after the pairing. So each flaw is
// pinned: the program's last challenge covers the item the flaw leaves out.
// The forgeries are made in `common/plonk.rs`; `plonk_hashes.rs` compares every
// hash the program takes with the reference's.

fn forged_case(key: &KeyRef, inputs: Vec<[u8; 32]>, proof: &ProofRef) -> Case {
    Case {
        key: key.to_bytes(),
        log_size: log_size(2),
        key_inputs: 3,
        inputs,
        proof: proof.to_bytes(),
    }
}

/// The forgery works against `flaw`, not against the spec's hash, and the
/// program, in the harness and on the host, refuses it after the pairing.
fn assert_forgery_is_refused(
    flaw: Last,
    (key, inputs, proof): (KeyRef, Vec<[u8; 32]>, ProofRef),
    what: &str,
) {
    assert!(
        accepts(&key, &inputs, &proof, flaw),
        "{what}: the forgery works against the flaw"
    );
    assert!(
        !accepts(&key, &inputs, &proof, Last::Spec),
        "{what}: the reference follows the spec"
    );
    let case = forged_case(&key, inputs, &proof);
    let used = case.refused(INVALID_PROOF, what);
    let full = Case::valid(2).accepted("valid");
    assert!(
        used > full / 2,
        "{what}: it must reach the pairing: {used} against {full}"
    );
    assert_eq!(host_case(&case), Err(INVALID_PROOF), "{what}: on the host");
}

#[test]
fn a_proof_forged_against_a_last_hash_without_w_is_refused() {
    assert_forgery_is_refused(Last::WithoutW, forge_without_w(), "W left out");
}

#[test]
fn a_proof_forged_against_a_last_hash_without_w_prime_is_refused() {
    assert_forgery_is_refused(
        Last::WithoutWPrime,
        forge_without_w_prime(Last::WithoutWPrime),
        "W' left out",
    );
}

#[test]
fn a_proof_forged_against_a_last_hash_without_w_and_w_prime_is_refused() {
    assert_forgery_is_refused(
        Last::WithoutBoth,
        forge_without_w_prime(Last::WithoutBoth),
        "W and W' left out",
    );
}

#[test]
fn a_proof_forged_against_a_last_hash_of_zeta_and_v_only_is_refused() {
    assert_forgery_is_refused(
        Last::ZetaAndVOnly,
        forge_without_w_prime(Last::ZetaAndVOnly),
        "zeta and v only",
    );
}

#[test]
fn a_proof_forged_against_a_last_challenge_fixed_at_one_is_refused() {
    assert_forgery_is_refused(Last::One, forge_without_w_prime(Last::One), "lambda = 1");
}

#[test]
fn a_proof_forged_against_a_last_challenge_equal_to_v_is_refused() {
    assert_forgery_is_refused(Last::V, forge_without_w_prime(Last::V), "lambda = v");
}

#[test]
fn each_flaw_accepts_only_its_own_forgery() {
    let (key, inputs, proof) = forge_without_w();
    assert!(!accepts(&key, &inputs, &proof, Last::WithoutWPrime));
    assert!(!accepts(&key, &inputs, &proof, Last::One));
    let (key, inputs, proof) = forge_without_w_prime(Last::One);
    assert!(!accepts(&key, &inputs, &proof, Last::WithoutW));
    assert!(!accepts(&key, &inputs, &proof, Last::V));
}

#[test]
fn a_forgery_needs_the_ceremony_secret_to_be_unknown_to_it() {
    // A forgery built for the real secret point does not pass against another
    // point: the pairing's two sides are both infinity only by construction.
    let (mut key, inputs, proof) = forge_without_w_prime(Last::One);
    assert!(accepts(&key, &inputs, &proof, Last::One));
    key.s[0] = (g1() * Fr::from(5u64)).into_affine();
    assert!(!accepts(&key, &inputs, &proof, Last::One));
}

// ---------------------------------------------------------------------------
// A refused proof whose pairing product shares its last byte with 1
// ---------------------------------------------------------------------------

/// The 576 bytes of the pairing product of step 9, `e(left, G2) * e(-right,
/// secret)`, for a proof, formed as the program forms it and by the runtime's
/// own pairing.
fn pairing_product_of(key: &KeyRef, inputs: &[[u8; 32]], proof: &ProofRef) -> Vec<u8> {
    use solana_bls12_381_syscall::{
        bls12_381_pairing_map, Endianness::BE, PodG1Point, PodG2Point, Version::V0,
    };
    let t = transcript(key, inputs, proof, Last::Spec).unwrap();
    let (left, right) = sides(key, proof, &t);
    let minus_right = (-right.into_group()).into_affine();
    bls12_381_pairing_map(
        V0,
        &[PodG1Point(g1_raw(&left)), PodG1Point(g1_raw(&minus_right))],
        &[
            PodG2Point(g2_raw(&ark_bls12_381::G2Affine::generator())),
            PodG2Point(g2_raw(&key.secret)),
        ],
        BE,
    )
    .unwrap()
    .0
    .to_vec()
}

/// The valid 4x4 proof with W' moved by `k` generators.
fn proof_with_w_prime_moved(k: u64) -> ProofRef {
    let mut proof = ProofRef::parse(&vector("valid", 2).proof);
    proof.points[8] = (proof.points[8] + G1Affine::generator() * Fr::from(k)).into_affine();
    proof
}

/// The smallest `k` for which the valid proof with W' moved by `k` generators
/// is wrong but has a pairing product that ends in the byte 1, as 1 does.
/// Found by search over `1..`.
const K_LAST_BYTE_ONE: u64 = 70;

#[test]
fn a_wrong_proof_whose_pairing_product_ends_in_the_byte_of_one_is_refused() {
    // A verifier that compared only the last byte of the product with that of 1
    // would accept it.
    let key = KeyRef::parse(&key_bytes(2), log_size(2));
    let inputs = vector("valid", 2).inputs;
    let one = pairing_product_of(&key, &inputs, &proof_with_w_prime_moved(0));
    assert_eq!(one[..575], [0u8; 575], "the valid proof gives 1");
    assert_eq!(one[575], 1);
    let wrong = proof_with_w_prime_moved(K_LAST_BYTE_ONE);
    let product = pairing_product_of(&key, &inputs, &wrong);
    assert_eq!(product[575], 1);
    assert_ne!(product, one, "the proof is wrong");
    let case = base_case_with(&Case::valid(2), wrong.to_bytes());
    let used = case.refused(INVALID_PROOF, "last byte of the product is 1");
    let full = Case::valid(2).accepted("valid");
    assert!(
        used > full / 2,
        "it must reach the pairing: {used} against {full}"
    );
    assert_eq!(host_case(&case), Err(INVALID_PROOF));
}

// ---------------------------------------------------------------------------
// The order of the steps, by what each refusal costs
// ---------------------------------------------------------------------------

#[test]
fn the_refusals_cost_more_the_later_the_step_that_makes_them() {
    for box_side in [2u8, 3] {
        let base = Case::valid(box_side);
        let full = base.accepted("valid");
        // Step 3, a point at infinity in the last point: looked at before any
        // decompression, so it costs less than the failure of the first point's
        // decompression.
        let infinity = base_case_with(&base, with_point(&base.proof, 8, &infinity_forms()[0].1))
            .refused(INVALID_PROOF_POINT, "infinity in the last point");
        let first_point = base_case_with(&base, with_point(&base.proof, 0, &x_without_a_point()))
            .refused(INVALID_PROOF_POINT, "the first point does not decompress");
        // Step 4, a value not below the prime: after the nine decompressions.
        let step_4 = base_case_with(&base, with_value(&base.proof, 5, &prime()))
            .refused(INVALID_PROOF, "zw = the prime");
        // Step 5, a public input not below the prime: after the first hashes.
        let mut case = base_case_with(&base, base.proof.clone());
        case.inputs[0] = prime();
        let step_5 = case.refused(INVALID_PROOF, "the first input = the prime");
        println!(
            "plonk box side {box_side}: infinity {infinity}, first point {first_point}, step 4 {step_4}, step 5 {step_5}, whole {full}"
        );
        assert!(infinity < first_point, "{infinity} against {first_point}");
        assert!(first_point < step_4, "{first_point} against {step_4}");
        assert!(step_4 < step_5, "{step_4} against {step_5}");
        // And a refusal at step 5 stops before the multiplications of steps 6 to 8.
        assert!(step_5 < full / 2, "{step_5} against {full}");
    }
}
