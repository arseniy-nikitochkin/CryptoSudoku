use ark_bls12_381::Fr;
use ark_r1cs_std::{alloc::AllocVar, fields::fp::FpVar};
use ark_relations::gr1cs::ConstraintSystem;
use groth16_4x4::enforce_different;

/// Whether the equations hold for these two solution cells.
fn holds(a: u64, b: u64) -> bool {
    let cs = ConstraintSystem::<Fr>::new_ref();
    let a = FpVar::new_witness(cs.clone(), || Ok(Fr::from(a))).unwrap();
    let b = FpVar::new_witness(cs.clone(), || Ok(Fr::from(b))).unwrap();
    enforce_different(&a, &b).unwrap();
    println!("constraints: {}", cs.num_constraints());
    cs.is_satisfied().unwrap()
}

#[test]
fn different_values_are_accepted() {
    for a in 1..=4 {
        for b in 1..=4 {
            if a != b {
                assert!(holds(a, b), "{a} and {b}");
            }
        }
    }
}

#[test]
fn equal_values_are_refused() {
    for value in 0..=4 {
        assert!(!holds(value, value), "{value} twice");
    }
}
