//! The circuit: the rules of spec 15.12 for a board of side 4, 9 or 16.
//!
//! The `enforce_*` functions write equations into the constraint system. They
//! succeed for values that break the rule too; the system is then unsatisfied.

use ark_bls12_381::Fr;
use ark_ff::{Field, PrimeField};
use ark_r1cs_std::{
    alloc::AllocVar,
    eq::EqGadget,
    fields::{fp::FpVar, FieldVar},
    GR1CSVar,
};
use ark_relations::gr1cs::{ConstraintSynthesizer, ConstraintSystemRef, SynthesisError};

/// Bytes packed into one public input (spec 15.3).
pub const CHUNK: usize = 31;

/// Why a statement cannot be built.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum StatementError {
    #[error("the box side is not 2, 3 or 4")]
    UnsupportedBoard,
    #[error("the givens or the solution do not have one byte per cell")]
    WrongLength,
}

/// Statement v1 with its private input. The board size decides the shape of the
/// circuit, and so which key it goes with; the values do not.
#[derive(Clone)]
pub struct SudokuCircuit {
    box_side: usize,
    givens: Vec<u8>,
    solution: Vec<u8>,
    wallet: [u8; 32],
}

impl SudokuCircuit {
    /// `givens` and `solution` are one byte per cell, row by row, 0 for an empty
    /// given. Whether the solution is right is not checked here: the circuit is
    /// then unsatisfied.
    pub fn new(
        box_side: u8,
        givens: &[u8],
        solution: &[u8],
        wallet: [u8; 32],
    ) -> Result<Self, StatementError> {
        if !matches!(box_side, 2..=4) {
            return Err(StatementError::UnsupportedBoard);
        }
        let box_side = usize::from(box_side);
        let cells = box_side.pow(4);
        if givens.len() != cells || solution.len() != cells {
            return Err(StatementError::WrongLength);
        }
        Ok(Self {
            box_side,
            givens: givens.to_vec(),
            solution: solution.to_vec(),
            wallet,
        })
    }

    /// The circuit of a board size with no particular values, for the setup.
    pub fn shape(box_side: u8) -> Result<Self, StatementError> {
        let empty = vec![0; usize::from(box_side).pow(4)];
        Self::new(box_side, &empty, &empty, [0; 32])
    }

    /// The seed of the prover's random generator: never the same for two
    /// statements. The parts need no separators: the total length gives the board
    /// size, and with it the length of each.
    pub(crate) fn seed(&self, entropy: [u8; 32]) -> [u8; 32] {
        solana_sha256_hasher::hashv(&[
            b"sudoku-bounty/groth16-arkworks/randomness/v1",
            &entropy,
            &self.wallet,
            &self.givens,
            &self.solution,
        ])
        .to_bytes()
    }

    /// The statement's public inputs.
    pub fn public_inputs(&self) -> Vec<Fr> {
        public_inputs(&self.wallet, &self.givens)
    }
}

/// The public inputs of spec 15.3: the wallet's chunks, then the givens' chunks,
/// each read as a little-endian number. A chunk of 31 bytes is below the field's
/// modulus, so nothing is reduced.
pub fn public_inputs(wallet: &[u8; 32], givens: &[u8]) -> Vec<Fr> {
    wallet
        .chunks(CHUNK)
        .chain(givens.chunks(CHUNK))
        .map(Fr::from_le_bytes_mod_order)
        .collect()
}

impl ConstraintSynthesizer<Fr> for SudokuCircuit {
    fn generate_constraints(self, cs: ConstraintSystemRef<Fr>) -> Result<(), SynthesisError> {
        let wallet = inputs(&cs, &self.wallet)?;
        let packed_givens = inputs(&cs, &self.givens)?;
        let givens = witnesses(&cs, &self.givens)?;
        let solution = witnesses(&cs, &self.solution)?;

        for (given, cell) in givens.iter().zip(&solution) {
            enforce_given(given, cell)?;
            enforce_in_range(cell, self.box_side.pow(2))?;
        }
        enforce_no_repeats(&solution, self.box_side)?;
        for (packed, chunk) in packed_givens.iter().zip(givens.chunks(CHUNK)) {
            enforce_packed(packed, chunk)?;
        }
        // The rules do not use the wallet. Squaring puts each of its inputs in a
        // constraint, so that the proof is bound to it (spec 15.3).
        for input in &wallet {
            let _ = input.square()?;
        }
        Ok(())
    }
}

/// One public input per chunk of `bytes`.
fn inputs(cs: &ConstraintSystemRef<Fr>, bytes: &[u8]) -> Result<Vec<FpVar<Fr>>, SynthesisError> {
    bytes
        .chunks(CHUNK)
        .map(|chunk| FpVar::new_input(cs.clone(), || Ok(Fr::from_le_bytes_mod_order(chunk))))
        .collect()
}

/// One private value per byte.
fn witnesses(cs: &ConstraintSystemRef<Fr>, bytes: &[u8]) -> Result<Vec<FpVar<Fr>>, SynthesisError> {
    bytes
        .iter()
        .map(|byte| FpVar::new_witness(cs.clone(), || Ok(Fr::from(*byte))))
        .collect()
}

/// Requires `given` to be 0, an empty cell, or equal to `cell`.
fn enforce_given(given: &FpVar<Fr>, cell: &FpVar<Fr>) -> Result<(), SynthesisError> {
    given.mul_equals(&(cell - given), &FpVar::zero())
}

/// Requires `cell` to be from 1 to `side`: the product of `cell - k` over those
/// values is 0. `side - 1` constraints.
fn enforce_in_range(cell: &FpVar<Fr>, side: usize) -> Result<(), SynthesisError> {
    let minus = |value: usize| cell - Fr::from(value as u64);
    let mut product = minus(1);
    for value in 2..side {
        product *= minus(value);
    }
    product.mul_equals(&minus(side), &FpVar::zero())
}

/// Requires `a` and `b` to be different: only then does `a - b` have an inverse.
/// The prover supplies the inverse, and the equation checks it.
fn enforce_different(a: &FpVar<Fr>, b: &FpVar<Fr>) -> Result<(), SynthesisError> {
    let difference = a - b;
    let inverse = FpVar::new_witness(a.cs(), || {
        // No value satisfies the equation when the difference is 0.
        Ok(difference.value()?.inverse().unwrap_or_default())
    })?;
    difference.mul_equals(&inverse, &FpVar::one())
}

/// Requires any two cells that share a row, column or box to be different. With
/// each cell from 1 to n, every unit then holds each value exactly once.
fn enforce_no_repeats(solution: &[FpVar<Fr>], box_side: usize) -> Result<(), SynthesisError> {
    for (a, cell) in solution.iter().enumerate() {
        for (b, other) in solution.iter().enumerate().skip(a + 1) {
            if share_a_unit(a, b, box_side) {
                enforce_different(cell, other)?;
            }
        }
    }
    Ok(())
}

/// Whether two cells, numbered row by row, share a row, column or box.
fn share_a_unit(a: usize, b: usize, box_side: usize) -> bool {
    let side = box_side.pow(2);
    let (row_a, column_a) = (a / side, a % side);
    let (row_b, column_b) = (b / side, b % side);
    row_a == row_b
        || column_a == column_b
        || (row_a / box_side == row_b / box_side && column_a / box_side == column_b / box_side)
}

/// Requires `packed` to be the little-endian number whose bytes are `givens`.
///
/// This determines the givens because each is 0 or its cell (`enforce_given`)
/// and a cell is from 1 to n (`enforce_in_range`): all are bytes, and at most 31
/// bytes stay below the field's modulus.
fn enforce_packed(packed: &FpVar<Fr>, givens: &[FpVar<Fr>]) -> Result<(), SynthesisError> {
    let mut sum = FpVar::zero();
    let mut weight = Fr::ONE;
    for given in givens {
        sum += given * weight;
        weight *= Fr::from(256u64);
    }
    sum.enforce_equal(packed)
}
