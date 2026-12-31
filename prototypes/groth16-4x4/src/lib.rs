//! Prototype of milestone M11: a 4x4 sudoku circuit over the BLS12-381 scalar field.

use ark_bls12_381::Fr;
use ark_ff::{Field, PrimeField};
use ark_r1cs_std::{
    alloc::AllocVar,
    eq::EqGadget,
    fields::{fp::FpVar, FieldVar},
    GR1CSVar,
};
use ark_relations::gr1cs::{ConstraintSynthesizer, ConstraintSystemRef, SynthesisError};

pub mod groth16;

/// Requires `cell` to equal `given`, unless `given` is 0 (an empty cell).
pub fn enforce_given(given: &FpVar<Fr>, cell: &FpVar<Fr>) -> Result<(), SynthesisError> {
    let difference = cell - given;
    given.mul_equals(&difference, &FpVar::zero())
}

/// Requires `cell` to be 1, 2, 3 or 4.
pub fn enforce_in_range(cell: &FpVar<Fr>) -> Result<(), SynthesisError> {
    let low = (cell - Fr::from(1u64)) * (cell - Fr::from(2u64));
    let high = (cell - Fr::from(3u64)) * (cell - Fr::from(4u64));
    low.mul_equals(&high, &FpVar::zero())
}

/// Applies `enforce_given` and `enforce_in_range` to each of the 16 cells.
pub fn enforce_cells(
    givens: &[FpVar<Fr>; 16],
    solution: &[FpVar<Fr>; 16],
) -> Result<(), SynthesisError> {
    for (given, cell) in givens.iter().zip(solution) {
        enforce_given(given, cell)?;
        enforce_in_range(cell)?;
    }
    Ok(())
}

/// Requires `a` and `b` to be different.
///
/// Every field element except 0 has an inverse, so `(a - b) * inverse = 1` has a
/// solution exactly when `a - b` is not 0.
pub fn enforce_different(a: &FpVar<Fr>, b: &FpVar<Fr>) -> Result<(), SynthesisError> {
    let difference = a - b;
    let inverse = FpVar::new_witness(a.cs(), || {
        Ok(difference.value()?.inverse().unwrap_or_default())
    })?;
    difference.mul_equals(&inverse, &FpVar::one())
}

/// Whether two different cells, numbered row by row, share a row, column or box.
pub fn share_a_unit(a: usize, b: usize) -> bool {
    let (row_a, column_a) = (a / 4, a % 4);
    let (row_b, column_b) = (b / 4, b % 4);
    row_a == row_b || column_a == column_b || (row_a / 2, column_a / 2) == (row_b / 2, column_b / 2)
}

/// Requires any two cells that share a row, column or box to be different.
pub fn enforce_no_repeats(solution: &[FpVar<Fr>; 16]) -> Result<(), SynthesisError> {
    for (a, cell) in solution.iter().enumerate() {
        for (b, other) in solution.iter().enumerate().skip(a + 1) {
            if share_a_unit(a, b) {
                enforce_different(cell, other)?;
            }
        }
    }
    Ok(())
}

/// Bytes packed into one field element. A field element holds any 31 bytes, so
/// two different chunks never give the same element.
const CHUNK: usize = 31;

/// The public inputs, in order: the wallet in two chunks, the givens in one.
/// A chunk is read as a little-endian number. Provisional until M12.
pub fn public_inputs(givens: &[u8; 16], wallet: &[u8; 32]) -> Vec<Fr> {
    wallet
        .chunks(CHUNK)
        .chain(givens.chunks(CHUNK))
        .map(Fr::from_le_bytes_mod_order)
        .collect()
}

/// Requires `packed` to be the little-endian number whose bytes are `givens`.
///
/// The equation has one solution only if every given is a byte. `enforce_given`
/// and `enforce_in_range` make each one 0 or the value of its cell, so it is
/// from 0 to 4.
pub fn enforce_packed(packed: &FpVar<Fr>, givens: &[FpVar<Fr>; 16]) -> Result<(), SynthesisError> {
    let mut sum = FpVar::zero();
    let mut weight = Fr::from(1u64);
    for given in givens {
        sum += given * weight;
        weight *= Fr::from(256u64);
    }
    sum.enforce_equal(packed)
}

/// Statement v1 (spec 15.3) for a 4x4 board.
#[derive(Clone)]
pub struct SudokuCircuit {
    pub givens: [u8; 16],
    pub wallet: [u8; 32],
    pub solution: [u8; 16],
}

impl ConstraintSynthesizer<Fr> for SudokuCircuit {
    fn generate_constraints(self, cs: ConstraintSystemRef<Fr>) -> Result<(), SynthesisError> {
        let mut inputs = Vec::new();
        for input in public_inputs(&self.givens, &self.wallet) {
            inputs.push(FpVar::new_input(cs.clone(), || Ok(input))?);
        }
        let [wallet_low, wallet_high, packed_givens] =
            <[FpVar<Fr>; 3]>::try_from(inputs).expect("two chunks of wallet, one of givens");

        let givens = witnesses(&cs, &self.givens)?;
        let solution = witnesses(&cs, &self.solution)?;
        enforce_cells(&givens, &solution)?;
        enforce_no_repeats(&solution)?;
        enforce_packed(&packed_givens, &givens)?;

        // The rules do not use the wallet. Squaring its two inputs puts each of
        // them in a constraint, so the proof is bound to them (spec 15.3).
        let _ = wallet_low.square()?;
        let _ = wallet_high.square()?;
        Ok(())
    }
}

fn witnesses(
    cs: &ConstraintSystemRef<Fr>,
    values: &[u8; 16],
) -> Result<[FpVar<Fr>; 16], SynthesisError> {
    let variables = values
        .iter()
        .map(|value| FpVar::new_witness(cs.clone(), || Ok(Fr::from(*value))))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(variables.try_into().expect("one variable per value"))
}
