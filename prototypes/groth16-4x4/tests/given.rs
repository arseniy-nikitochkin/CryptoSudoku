use ark_bls12_381::Fr;
use ark_r1cs_std::{alloc::AllocVar, fields::fp::FpVar};
use ark_relations::gr1cs::ConstraintSystem;
use groth16_4x4::enforce_given;

/// Whether the equation holds for this given and this solution cell.
fn holds(given: u64, cell: u64) -> bool {
    let cs = ConstraintSystem::<Fr>::new_ref();
    let given = FpVar::new_input(cs.clone(), || Ok(Fr::from(given))).unwrap();
    let cell = FpVar::new_witness(cs.clone(), || Ok(Fr::from(cell))).unwrap();
    enforce_given(&given, &cell).unwrap();
    println!("constraints: {}", cs.num_constraints());
    cs.is_satisfied().unwrap()
}

#[test]
fn an_empty_cell_accepts_every_value() {
    for cell in 0..=5 {
        assert!(holds(0, cell), "given 0, cell {cell}");
    }
}

#[test]
fn a_filled_cell_accepts_only_its_own_value() {
    for given in 1..=4 {
        for cell in 0..=5 {
            assert_eq!(
                holds(given, cell),
                cell == given,
                "given {given}, cell {cell}"
            );
        }
    }
}
