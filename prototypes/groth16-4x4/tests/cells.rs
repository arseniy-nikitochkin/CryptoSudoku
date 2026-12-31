use ark_bls12_381::Fr;
use ark_r1cs_std::{alloc::AllocVar, fields::fp::FpVar};
use ark_relations::gr1cs::ConstraintSystem;
use groth16_4x4::enforce_cells;

#[rustfmt::skip]
const SOLUTION: [u8; 16] = [
    1, 2, 3, 4,
    3, 4, 1, 2,
    2, 1, 4, 3,
    4, 3, 2, 1,
];
const EMPTY: [u8; 16] = [0; 16];

/// Whether the equations hold for these givens and this solution.
fn holds(givens: [u8; 16], solution: [u8; 16]) -> bool {
    let cs = ConstraintSystem::<Fr>::new_ref();
    let givens = givens.map(|v| FpVar::new_input(cs.clone(), || Ok(Fr::from(v))).unwrap());
    let solution = solution.map(|v| FpVar::new_witness(cs.clone(), || Ok(Fr::from(v))).unwrap());
    enforce_cells(&givens, &solution).unwrap();
    println!("constraints: {}", cs.num_constraints());
    cs.is_satisfied().unwrap()
}

#[test]
fn the_solution_is_accepted_for_empty_partial_and_full_givens() {
    let mut partial = EMPTY;
    partial[0] = SOLUTION[0];
    partial[15] = SOLUTION[15];
    for givens in [EMPTY, partial, SOLUTION] {
        assert!(holds(givens, SOLUTION), "givens {givens:?}");
    }
}

#[test]
fn a_cell_that_differs_from_its_given_is_refused_at_every_position() {
    for index in 0..16 {
        let mut givens = EMPTY;
        givens[index] = SOLUTION[index] % 4 + 1;
        assert!(!holds(givens, SOLUTION), "cell {index}");
    }
}

#[test]
fn a_value_out_of_range_is_refused_at_every_position() {
    for index in 0..16 {
        for value in [0, 5] {
            let mut solution = SOLUTION;
            solution[index] = value;
            assert!(!holds(EMPTY, solution), "cell {index}, value {value}");
        }
    }
}
