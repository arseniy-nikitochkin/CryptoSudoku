use ark_bls12_381::Fr;
use ark_r1cs_std::{alloc::AllocVar, fields::fp::FpVar};
use ark_relations::gr1cs::ConstraintSystem;
use groth16_4x4::enforce_in_range;

/// Whether the equations hold for this solution cell.
fn holds(cell: Fr) -> bool {
    let cs = ConstraintSystem::<Fr>::new_ref();
    let cell = FpVar::new_witness(cs.clone(), || Ok(cell)).unwrap();
    enforce_in_range(&cell).unwrap();
    println!("constraints: {}", cs.num_constraints());
    cs.is_satisfied().unwrap()
}

#[test]
fn values_from_1_to_4_are_accepted() {
    for cell in 1..=4u64 {
        assert!(holds(Fr::from(cell)), "cell {cell}");
    }
}

#[test]
fn every_other_value_is_refused() {
    for cell in [0, 5, 6, 9, 16, 255, u64::MAX] {
        assert!(!holds(Fr::from(cell)), "cell {cell}");
    }
}

#[test]
fn values_that_wrap_around_are_refused() {
    for below_zero in 1..=4u64 {
        assert!(!holds(-Fr::from(below_zero)), "cell -{below_zero}");
    }
}
