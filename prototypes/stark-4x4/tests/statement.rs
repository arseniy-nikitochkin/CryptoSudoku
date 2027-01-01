//! What the 4x4 statement accepts and refuses, with the real prover and verifier.
use p3_uni_stark::{prove, verify};
use stark_4x4::config::{config, Params, Proof};
use stark_4x4::{groups, public_inputs, trace, SudokuAir, CELLS, GIVENS, SOLUTION};

const PARAMS: Params = Params {
    log_rows: 6,
    log_blowup: 6,
    queries: 22,
    query_pow: 16,
    log_arity: 3,
    log_final: 0,
};
const WALLET: [u8; 32] = [0xfe; 32];

/// A proof for a witness that may break the rules. The prover does not check it in a release
/// build; a debug build panics on the first broken constraint, which counts as refused.
fn accepted(solution: [u8; CELLS]) -> bool {
    std::panic::catch_unwind(|| {
        let inputs = public_inputs(&WALLET, &GIVENS);
        let proof = prove(
            &config(PARAMS, [7; 32]),
            &SudokuAir,
            trace(&solution, PARAMS.log_rows),
            &inputs,
        );
        proof.is_ok_and(|p| verify(&config(PARAMS, [0; 32]), &SudokuAir, &p, &inputs).is_ok())
    })
    .unwrap_or(false)
}

fn proof() -> Proof {
    let inputs = public_inputs(&WALLET, &GIVENS);
    prove(
        &config(PARAMS, [7; 32]),
        &SudokuAir,
        trace(&SOLUTION, PARAMS.log_rows),
        &inputs,
    )
    .unwrap_or_else(|e| panic!("{e:?}"))
}

#[test]
fn four_cells_from_1_to_4_with_sum_10_and_product_24_are_all_different() {
    for n in 0..256u32 {
        let cells = [0, 2, 4, 6].map(|shift| (n >> shift & 3) + 1);
        let mut sorted = cells;
        sorted.sort_unstable();
        let rule = cells.iter().sum::<u32>() == 10 && cells.iter().product::<u32>() == 24;
        assert_eq!(rule, sorted == [1, 2, 3, 4], "{cells:?}");
    }
}

#[test]
fn every_cell_is_in_one_row_one_column_and_one_box() {
    let all: Vec<_> = groups().collect();
    assert_eq!(all.len(), 12);
    assert!((0..CELLS).all(|c| all.iter().filter(|g| g.contains(&c)).count() == 3));
}

#[test]
fn the_solution_is_accepted_and_a_change_in_any_cell_is_refused() {
    assert!(accepted(SOLUTION));
    for cell in 0..CELLS {
        let mut wrong = SOLUTION;
        wrong[cell] = wrong[cell] % 4 + 1;
        assert!(!accepted(wrong), "cell {cell}");
    }
}

#[test]
fn a_valid_grid_that_breaks_a_given_is_refused() {
    // 1 and 2 swapped everywhere: the rules hold, the givens do not.
    assert!(!accepted(SOLUTION.map(|c| [0, 2, 1, 3, 4][usize::from(c)])));
}

#[test]
fn a_proof_is_refused_for_another_wallet_and_for_other_givens() {
    let (proof, verifier) = (proof(), config(PARAMS, [0; 32]));
    let check = |wallet: &[u8; 32], givens: &[u8; CELLS]| {
        verify(
            &verifier,
            &SudokuAir,
            &proof,
            &public_inputs(wallet, givens),
        )
        .is_ok()
    };
    assert!(check(&WALLET, &GIVENS));
    for byte in 0..32 {
        let mut other = WALLET;
        other[byte] ^= 1;
        assert!(!check(&other, &GIVENS), "wallet byte {byte}");
    }
    for cell in 0..CELLS {
        let mut other = GIVENS;
        other[cell] = if other[cell] == 0 { SOLUTION[cell] } else { 0 };
        assert!(!check(&WALLET, &other), "given {cell}");
    }
}
