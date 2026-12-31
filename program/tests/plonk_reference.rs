//! The reference verifier of `common/plonk.rs`, written from the hash lists and
//! steps of spec 15.16, against gnark itself: gnark's own hashes and what went
//! into them, recorded in `circuits/vectors/proofs-scheme-4.json` by running
//! gnark's verifier with a spy in place of each of its hashes. A reference that
//! agrees with gnark is what the program's verifier is then compared with.

mod common;

use common::plonk::*;

fn key_of(box_side: u8) -> KeyRef {
    KeyRef::parse(&key_bytes(box_side), log_size(box_side))
}

#[test]
fn the_vectors_have_both_board_sizes_and_the_three_kinds() {
    let v = vectors();
    assert_eq!(v.len(), 6);
    for (kind, box_side) in [
        ("valid", 2),
        ("other_givens", 2),
        ("valid_b", 2),
        ("valid", 3),
        ("other_givens", 3),
        ("valid_b", 3),
    ] {
        let one = vector(kind, box_side);
        assert_eq!(one.proof.len(), PLONK_PROOF_LEN, "{kind} {box_side}");
        assert_eq!(one.inputs.len(), input_count(box_side));
        assert_eq!(one.gnark.hashes.len(), 5, "gnark computed five hashes");
        assert_eq!(one.gnark.preimages.len(), 5);
    }
    assert_eq!(damaged().len(), 30);
}

#[test]
fn the_reference_accepts_every_gnark_proof() {
    for v in vectors() {
        let key = key_of(v.box_side);
        let proof = ProofRef::parse(&v.proof);
        assert!(
            accepts(&key, &v.inputs, &proof, Last::Spec),
            "{} {}",
            v.kind,
            v.box_side
        );
    }
}

#[test]
fn the_reference_refuses_a_proof_for_other_inputs() {
    let valid = vector("valid", 2);
    let other = vector("other_givens", 2);
    let key = key_of(2);
    let proof = ProofRef::parse(&valid.proof);
    assert_ne!(valid.inputs, other.inputs);
    assert!(!accepts(&key, &other.inputs, &proof, Last::Spec));
    let b = vector("valid_b", 2);
    assert!(!accepts(&key, &b.inputs, &proof, Last::Spec));
}

#[test]
fn every_hash_and_every_preimage_of_the_reference_is_gnarks_but_the_last() {
    for v in vectors() {
        let key = key_of(v.box_side);
        let proof = ProofRef::parse(&v.proof);
        let t = transcript(&key, &v.inputs, &proof, Last::Spec).unwrap();
        for (i, name) in ["gamma", "beta", "alpha", "zeta", "v"].iter().enumerate() {
            assert_eq!(
                t.preimages[i], v.gnark.preimages[i],
                "{name}: what is hashed, {} {}",
                v.kind, v.box_side
            );
            assert_eq!(
                t.hashes[i], v.gnark.hashes[i],
                "{name}: the hash, {} {}",
                v.kind, v.box_side
            );
        }
    }
}

#[test]
fn the_reference_hashes_of_damaged_proofs_are_gnarks_where_gnark_computed_them() {
    // The proof of a damaged element is the first valid proof of its board size
    // with that element changed. gnark stops before the fold when its algebraic
    // relation fails, which is most of them: it has four hashes then.
    let mut with_five = 0;
    for d in damaged() {
        let base = vector("valid", d.box_side);
        let key = key_of(d.box_side);
        let proof = ProofRef::parse(&d.proof);
        let t = transcript(&key, &base.inputs, &proof, Last::Spec).unwrap();
        let n = d.gnark.hashes.len();
        assert!(n == 4 || n == 5, "{} {}", d.name, d.box_side);
        for i in 0..n {
            assert_eq!(
                t.hashes[i], d.gnark.hashes[i],
                "hash {i} with {} damaged, box side {}",
                d.name, d.box_side
            );
        }
        if n == 5 {
            with_five += 1;
        }
    }
    // Only the two opening proofs leave gnark's algebraic relation unharmed.
    assert_eq!(with_five, 4);
}

#[test]
fn the_reference_refuses_every_damaged_proof_as_gnark_does() {
    for d in damaged() {
        let base = vector("valid", d.box_side);
        let key = key_of(d.box_side);
        let proof = ProofRef::parse(&d.proof);
        assert!(
            !accepts(&key, &base.inputs, &proof, Last::Spec),
            "{} {}",
            d.name,
            d.box_side
        );
        assert!(!d.gnark_error.is_empty());
    }
}
