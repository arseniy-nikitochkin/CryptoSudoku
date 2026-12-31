//! Every hash the program's PLONK verifier takes (spec 15.16, table of
//! challenges), compared with the reference verifier of `common/plonk.rs`: the
//! bytes that go in and the 32 bytes that come out, all six challenges in
//! order. The program's source files are compiled in `plonk-hash-recording`
//! with a hasher that records its calls in place of `solana-sha256-hasher`.
//!
//! A hash that leaves out an item, reorders items or renames a challenge changes
//! the input bytes and fails here, even where no proof could show it.

mod common;

use ark_bls12_381::{Fr, G1Affine};
use ark_ec::{AffineRepr, CurveGroup};
use common::code::*;
use common::plonk::*;
use plonk_hash_recording::verify_recording;

type Forgery = (KeyRef, Vec<[u8; 32]>, ProofRef);

const NAMES: [&str; 6] = ["gamma", "beta", "alpha", "zeta", "v", "lambda"];

fn is_infinity_flagged(proof: &[u8]) -> bool {
    (0..9).any(|i| proof[48 * i] & 0x40 != 0)
}

/// What the program hashed, against what the reference hashes for the same
/// proof. Returns how many hashes the program took.
fn compare(
    box_side: u8,
    key: &[u8],
    inputs: &[[u8; 32]],
    proof: &[u8],
    what: &str,
) -> (Result<(), u32>, usize) {
    let (result, calls) = verify_recording(
        key,
        log_size(box_side),
        input_count(box_side),
        inputs,
        proof,
    );
    let key_ref = KeyRef::parse(key, log_size(box_side));
    let Some(proof_ref) = ProofRef::try_parse(proof) else {
        // The program stops before it hashes anything: a point or a value it
        // refuses comes first.
        assert!(calls.is_empty(), "{what}: it hashed a proof it refuses");
        return (result, 0);
    };
    let Ok(t) = transcript(&key_ref, inputs, &proof_ref, Last::Spec) else {
        return (result, calls.len());
    };
    assert!(calls.len() <= 6, "{what}: {} hashes", calls.len());
    for (i, call) in calls.iter().enumerate() {
        assert_eq!(
            call.input, t.preimages[i],
            "{what}: the bytes hashed for {}",
            NAMES[i]
        );
        assert_eq!(call.output, t.hashes[i], "{what}: the hash of {}", NAMES[i]);
    }
    if !is_infinity_flagged(proof) {
        assert_eq!(
            calls.len(),
            6,
            "{what}: the program took {} hashes",
            calls.len()
        );
    }
    (result, calls.len())
}

#[test]
fn the_program_takes_the_six_hashes_of_the_reference_on_every_valid_proof() {
    for v in vectors() {
        let (result, taken) = compare(
            v.box_side,
            &key_bytes(v.box_side),
            &v.inputs,
            &v.proof,
            &format!(
                "{} {}x{}",
                v.kind,
                v.box_side * v.box_side,
                v.box_side * v.box_side
            ),
        );
        assert_eq!(result, Ok(()), "{} box {}", v.kind, v.box_side);
        assert_eq!(taken, 6);
    }
}

#[test]
fn the_program_takes_the_six_hashes_of_the_reference_on_every_damaged_proof() {
    let mut full = 0;
    for d in damaged() {
        let v = vector("valid", d.box_side);
        let (_, taken) = compare(
            d.box_side,
            &key_bytes(d.box_side),
            &v.inputs,
            &d.proof,
            &format!("{} (element {}, box {})", d.name, d.element, d.box_side),
        );
        if taken == 6 {
            full += 1;
        }
    }
    assert!(
        full >= 10,
        "only {full} damaged proofs reached the last hash"
    );
}

#[test]
fn the_program_takes_the_six_hashes_of_the_reference_on_a_spread_of_changed_proofs() {
    for box_side in [2u8, 3] {
        let v = vector("valid", box_side);
        let key = key_bytes(box_side);
        let proof = ProofRef::parse(&v.proof);
        let mut cases: Vec<(String, ProofRef)> = Vec::new();
        for i in 0..6 {
            let mut p = proof.clone();
            p.values[i] += Fr::from(1u64);
            cases.push((format!("{} + 1", VALUE_NAMES[i]), p));
        }
        for i in 0..9 {
            let mut p = proof.clone();
            p.points[i] = (p.points[i] + G1Affine::generator()).into_affine();
            cases.push((format!("{} + G", POINT_NAMES[i]), p));
        }
        for (what, p) in cases {
            let (result, taken) = compare(box_side, &key, &v.inputs, &p.to_bytes(), &what);
            assert_eq!(taken, 6, "{what}");
            assert_eq!(result, Err(INVALID_PROOF), "{what}");
        }
    }
}

#[test]
fn the_program_takes_the_six_hashes_of_the_reference_on_other_public_inputs() {
    for box_side in [2u8, 3] {
        let v = vector("valid", box_side);
        let other = vector("other_givens", box_side);
        let (_, taken) = compare(
            box_side,
            &key_bytes(box_side),
            &other.inputs,
            &v.proof,
            "inputs of another board",
        );
        assert_eq!(taken, 6);
        let mut changed = v.inputs.clone();
        changed[0][31] ^= 1;
        let (_, taken) = compare(
            box_side,
            &key_bytes(box_side),
            &changed,
            &v.proof,
            "first input changed",
        );
        assert_eq!(taken, 6);
    }
}

#[test]
fn the_program_takes_the_six_hashes_of_the_reference_on_the_forged_proofs() {
    // The forgeries have a key of their own: their preimages differ from every
    // proof above in the bytes of the key, of the proof and of the challenges.
    let forgeries: Vec<(&str, Forgery)> = vec![
        ("without W", forge_without_w()),
        ("without W'", forge_without_w_prime(Last::WithoutWPrime)),
        ("without both", forge_without_w_prime(Last::WithoutBoth)),
        ("zeta and v only", forge_without_w_prime(Last::ZetaAndVOnly)),
        ("lambda = 1", forge_without_w_prime(Last::One)),
        ("lambda = v", forge_without_w_prime(Last::V)),
    ];
    for (what, (key, inputs, proof)) in forgeries {
        let (result, taken) = compare(2, &key.to_bytes(), &inputs, &proof.to_bytes(), what);
        assert_eq!(taken, 6, "{what}");
        assert_eq!(result, Err(INVALID_PROOF), "{what}");
    }
}

#[test]
fn the_hashes_of_the_flawed_forgeries_differ_from_the_spec_ones_where_they_should() {
    // A check of the test itself: for each flawed last challenge the reference
    // hashes other bytes than the spec's, so comparing the program's bytes with
    // the spec's tells them apart.
    let (key, inputs, proof) = forge_without_w_prime(Last::WithoutBoth);
    let spec = transcript(&key, &inputs, &proof, Last::Spec).unwrap();
    for flaw in [
        Last::WithoutW,
        Last::WithoutWPrime,
        Last::WithoutBoth,
        Last::ZetaAndVOnly,
    ] {
        let t = transcript(&key, &inputs, &proof, flaw).unwrap();
        assert_ne!(t.preimages[5], spec.preimages[5], "{flaw:?}");
        assert_eq!(t.preimages[..5], spec.preimages[..5], "{flaw:?}");
    }
    let one = transcript(&key, &inputs, &proof, Last::One).unwrap();
    assert_eq!(one.lambda, Fr::from(1u64));
    let v = transcript(&key, &inputs, &proof, Last::V).unwrap();
    assert_eq!(v.lambda, v.v);
}
