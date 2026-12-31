use ark_bls12_381::Fr;
use ark_relations::gr1cs::{ConstraintSynthesizer, ConstraintSystem};
use groth16_4x4::{share_a_unit, SudokuCircuit};

#[rustfmt::skip]
const SOLUTION: [u8; 16] = [
    1, 2, 3, 4,
    3, 4, 1, 2,
    2, 1, 4, 3,
    4, 3, 2, 1,
];

fn holds(givens: [u8; 16], solution: [u8; 16]) -> bool {
    let cs = ConstraintSystem::<Fr>::new_ref();
    let circuit = SudokuCircuit {
        givens,
        wallet: [7; 32],
        solution,
    };
    circuit.generate_constraints(cs.clone()).unwrap();
    cs.is_satisfied().unwrap()
}

/// The sudoku rules, written without the circuit.
fn is_solved(grid: &[u8; 16]) -> bool {
    let full = |cells: [usize; 4]| {
        let mut values = cells.map(|cell| grid[cell]);
        values.sort_unstable();
        values == [1, 2, 3, 4]
    };
    (0..4).all(|i| {
        let corner = i / 2 * 8 + i % 2 * 2;
        full([0, 1, 2, 3].map(|j| i * 4 + j))
            && full([0, 1, 2, 3].map(|j| j * 4 + i))
            && full([0, 1, 4, 5].map(|j| corner + j))
    })
}

#[test]
fn all_1s_is_refused() {
    assert!(!holds([0; 16], [1; 16]));
}

#[test]
fn there_are_56_pairs() {
    let pairs = (0..16).flat_map(|a| (a + 1..16).map(move |b| (a, b)));
    assert_eq!(pairs.filter(|(a, b)| share_a_unit(*a, *b)).count(), 56);
}

/// Every grid whose rows are permutations of 1 to 4: 24^4 of them, 288 solved.
/// A sample of the unsolved ones, and all of the solved ones.
#[test]
fn the_circuit_agrees_with_the_rules() {
    let mut rows = Vec::new();
    for value in 0..256usize {
        let row = [value & 3, value >> 2 & 3, value >> 4 & 3, value >> 6].map(|v| v as u8 + 1);
        let mut sorted = row;
        sorted.sort_unstable();
        if sorted == [1, 2, 3, 4] {
            rows.push(row);
        }
    }
    assert_eq!(rows.len(), 24);
    let mut solved = 0;
    for number in 0..24usize.pow(4) {
        let mut grid = [0; 16];
        for (index, row) in grid.chunks_mut(4).enumerate() {
            row.copy_from_slice(&rows[number / 24usize.pow(index as u32) % 24]);
        }
        let expected = is_solved(&grid);
        solved += usize::from(expected);
        if expected || number % 499 == 0 {
            assert_eq!(holds([0; 16], grid), expected, "{grid:?}");
        }
    }
    assert_eq!(solved, 288);
}

#[test]
fn size() {
    let cs = ConstraintSystem::<Fr>::new_ref();
    let circuit = SudokuCircuit {
        givens: SOLUTION,
        wallet: [7; 32],
        solution: SOLUTION,
    };
    circuit.generate_constraints(cs.clone()).unwrap();
    println!("constraints: {}", cs.num_constraints());
}
