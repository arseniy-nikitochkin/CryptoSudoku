//! A prover that cheats, for row 47 of the threat model (spec 6 and 15.17, "Forgeries"): one
//! lie per check of the verifier. Its honest proofs are accepted, so each refusal comes from
//! the lie, and the number of hashes the verifier took before it refused says which step
//! refused.
//!
//! That each forgery is accepted once the check that stops it is removed was shown by hand,
//! not by a test, because it needs a changed `stark.rs`: in a copy, one check at a time was
//! removed and every lie of this file was run. Only the lies named below were accepted, each
//! with its own check removed and with no other:
//! - step 4's comparison: a quotient of zero on a wrong grid, and each given alone;
//! - step 5: a witness without zero bits, and with 15 of 16;
//! - step 7's comparison with the final polynomial: invented values at zeta, a made-up
//!   quotient, and too high a degree (the forger commits to its own folded layers, so no
//!   tree refuses them);
//! - step 8's root comparison (one function for the six trees): values picked after the
//!   queries, and the wrong salts in each tree;
//! - step 3's checks of the values at zeta, of the final polynomial and of the witness, one
//!   each, and step 6's check of the rows (one flag for the three opened trees): the
//!   second forms of an element.
//!
//! Steps 6 and 7 are one refusal in the answer (`InvalidProof`, no tree hashed); the check
//! that stops each lie is the one named.
//!
//! Steps of spec 15.17: 3 (elements below `P`), 4 (constraints at zeta), 5 (grinding), 6 and
//! 7 (the opening reduction and the folding), 8 (the six trees, in order).

#![allow(
    clippy::assertions_on_constants,
    clippy::useless_conversion,
    clippy::needless_range_loop,
    clippy::unnecessary_cast,
    clippy::manual_is_multiple_of
)]

mod stark_support;

use plonk_hash_recording::verify_stark_recording;
use stark_support::forger::*;
use stark_support::*;

/// The step that refused, from the hashes the verifier took.
#[derive(Debug, PartialEq, Eq)]
enum Step {
    Accepted,
    /// A length error of step 2 or a check of step 3: no hash.
    Elements,
    Constraints,
    Grinding,
    /// Steps 6 and 7: the whole transcript and no tree.
    Folding,
    /// Step 8, in this tree (0 to 5) of the layout's order.
    Tree(usize),
    Length,
}

fn judge(lies: &Lies) -> Step {
    let board = &boards()[0];
    let givens = lies.givens.unwrap_or(board.givens);
    let wallet = lies.wallet.unwrap_or_else(|| wallet(0));
    let proof = forge(lies);
    judge_proof(&wallet, &givens, &proof)
}

fn judge_proof(wallet: &[u8; 32], givens: &[u8; 16], proof: &[u8]) -> Step {
    let (result, calls) = verify_stark_recording(params_body(), wallet, givens, proof);
    let taken = calls.len();
    match result {
        Ok(()) => Step::Accepted,
        Err(INVALID_PROOF_LENGTH) => Step::Length,
        Err(INVALID_PROOF) => {
            let drawn = transcript(wallet, givens, proof);
            if taken == 0 {
                return Step::Elements;
            }
            if taken == drawn.hashes_after_zeta {
                return Step::Constraints;
            }
            if taken == drawn.hashes_at_grinding {
                return Step::Grinding;
            }
            let trees = merkle_hashes(&drawn.indices);
            let mut done = drawn.preimages.len();
            if taken == done {
                return Step::Folding;
            }
            for (t, n) in trees.iter().enumerate() {
                done += n;
                if taken == done {
                    return Step::Tree(t);
                }
            }
            panic!("{taken} hashes fit no step");
        }
        Err(other) => panic!("error {other}"),
    }
}

fn lies(f: impl FnOnce(&mut Lies)) -> Lies {
    let mut l = Lies::default();
    f(&mut l);
    l
}

#[test]
fn an_honest_proof_of_the_forger_is_accepted_and_is_a_proof_of_the_prover_in_size() {
    let proof = forge(&Lies::default());
    assert_eq!(verdict(&wallet(0), &boards()[0].givens, &proof), Ok(()));
    assert_eq!(judge(&Lies::default()), Step::Accepted);
    // The same layout as the native prover's: the lengths are those of the spec.
    assert!(proof.len() >= FIXED_BYTES && (proof.len() - FIXED_BYTES) % 32 == 0);
    assert!(proof.len() <= FIXED_BYTES + 32 * MAX_DIGESTS);
    // The forger's proof is not Plonky3's: the roots differ from a native proof's.
    assert_ne!(proof[..96], first().proof[..96]);
}

#[test]
fn a_solver_without_a_solution_who_claims_a_quotient_of_zero_is_stopped_by_the_constraints() {
    // Row 47, "invent the values opened": columns of a grid that breaks the rules, a quotient
    // of zero. Step 4 refuses, after two hashes.
    for grid in [[1; 16], [4; 16], {
        let mut g = boards()[0].solution;
        g.swap(0, 1);
        g
    }] {
        let forged = lies(|l| {
            l.grid = Some(grid);
            l.zero_quotient = true;
        });
        assert_eq!(judge(&forged), Step::Constraints, "grid {grid:?}");
    }
}

#[test]
fn each_constraint_of_the_spec_alone_stops_a_trace_that_breaks_it() {
    // A valid grid, and one given that is another value than its cell's: only the
    // constraint `given * (cell - given)` of that cell is broken. With a quotient of zero,
    // step 4 is the only check that stops it.
    let board = &boards()[0];
    let jobs: Vec<usize> = (0..16).collect();
    stark_support::par_each(&jobs, |cell| {
        let mut givens = board.givens;
        givens[*cell] = board.solution[*cell] % 4 + 1;
        let forged = lies(|l| {
            l.givens = Some(givens);
            l.zero_quotient = true;
        });
        assert_eq!(judge(&forged), Step::Constraints, "given of cell {cell}");
    });
}

#[test]
fn a_grid_whose_every_group_is_right_but_one_cell_is_out_of_range_is_stopped_too() {
    // A solution with a cell raised to 5 in a row and lowered in the same row so that the
    // sum is 10: the range is broken, and the product is not 24.
    let mut grid = boards()[0].solution;
    grid[0] += 1;
    grid[1] -= 1;
    let forged = lies(|l| {
        l.grid = Some(grid);
        l.zero_quotient = true;
    });
    assert_eq!(judge(&forged), Step::Constraints);
    // Only the sum and the product of a group broken: 2, 2, 2, 3 for 1, 2, 3, 4 has a
    // product of 24 and a sum of 9.
    let mut grid = [0u8; 16];
    grid[..4].copy_from_slice(&[2, 2, 2, 3]);
    grid[4..].copy_from_slice(&boards()[0].solution[4..]);
    let forged = lies(|l| {
        l.grid = Some(grid);
        l.zero_quotient = true;
    });
    assert_eq!(judge(&forged), Step::Constraints);
}

#[test]
fn a_witness_without_sixteen_zero_bits_is_stopped_by_the_grinding() {
    let forged = lies(|l| l.skip_grinding = true);
    assert_eq!(judge(&forged), Step::Grinding);
}

#[test]
fn a_witness_with_fifteen_of_the_sixteen_zero_bits_is_stopped_too() {
    // The grinding number must have all of its low 16 bits zero: a number with one of them
    // set, in each place, and one with all of them set, is refused.
    let mut exact: Vec<u32> = (0..16).map(|b| 1u32 << b).collect();
    exact.push(0xffff);
    stark_support::par_each(&exact, |low| {
        let forged = lies(|l| l.grind_exact = Some(*low));
        assert_eq!(judge(&forged), Step::Grinding, "low bits {low:#x}");
    });
    // Control: no bit set is the honest case.
    assert_eq!(judge(&lies(|l| l.grind_exact = Some(0))), Step::Accepted);
}

#[test]
fn invented_values_at_zeta_are_stopped_by_the_folding() {
    // Row 47, "invent the values opened at the random point": values for the cells that
    // satisfy the constraints, with a quotient that fits them. The columns do not hold them.
    let invented = || lies(|l| l.invent_openings = true);
    assert_eq!(judge(&invented()), Step::Folding);
    // The committed columns are a grid that breaks the rules, or no polynomials at all.
    let grid = Some([1; 16]);
    assert_eq!(
        judge(&lies(|l| {
            l.invent_openings = true;
            l.grid = grid;
        })),
        Step::Folding
    );
    assert_eq!(
        judge(&lies(|l| {
            l.invent_openings = true;
            l.noise = true;
        })),
        Step::Folding
    );
}

#[test]
fn true_claims_about_the_cells_of_a_wrong_grid_with_a_made_up_quotient_are_stopped_too() {
    // The claims at zeta are those of the committed grid, and the quotient is made up to fit
    // the constraints: the committed quotient is zero, so the folding refuses it.
    let forged = lies(|l| l.grid = Some([1; 16]));
    assert_eq!(judge(&forged), Step::Folding);
}

#[test]
fn a_column_of_too_high_a_degree_is_stopped_by_the_folding() {
    // Row 47, "commit to columns of a degree that is too high". Dividing by (zeta - x) takes
    // one coefficient off, so a column of 129 still folds to a constant and is honest in
    // every way the verifier can tell; 130 and more do not.
    let columns = [0usize, 5, 24, 27, 32, 35, 36, 91];
    for column in columns {
        for (coefficients, expected) in [
            (DEGREE + 1, Step::Accepted),
            (DEGREE + 2, Step::Folding),
            (2 * DEGREE, Step::Folding),
        ] {
            // Mask columns of the quotient's chunks are the last four of each eight.
            if (28..92).contains(&column) && (column - 28) % 8 < 4 {
                continue;
            }
            let forged = lies(|l| l.high = Some((column, coefficients)));
            assert_eq!(
                judge(&forged),
                expected,
                "column {column}, {coefficients} coefficients"
            );
        }
    }
}

#[test]
fn values_chosen_after_the_queries_are_known_are_stopped_by_the_trees() {
    // Row 47, "choose values after the challenges are known": the last folding round's
    // openings are picked so that every query folds to the final polynomial. Every query
    // folds as it should, so only the last tree's root refuses it.
    let forged = lies(|l| {
        l.invent_openings = true;
        l.fit_last_round = true;
    });
    assert_eq!(judge(&forged), Step::Tree(5));
    // On an honest proof the picked openings are the committed ones.
    assert_eq!(judge(&lies(|l| l.fit_last_round = true)), Step::Accepted);
}

#[test]
fn a_row_that_was_not_committed_is_stopped_in_each_of_the_six_trees_in_its_turn() {
    // Row 47, "open rows that were never committed": the tree was committed with other salts
    // than the ones the proof opens. Each tree is refused by its own root, the earlier ones
    // having matched.
    let trees: Vec<usize> = (0..6).collect();
    stark_support::par_each(&trees, |tree| {
        let forged = lies(|l| l.other_salts_in = Some(*tree));
        assert_eq!(judge(&forged), Step::Tree(*tree), "tree {tree}");
    });
}

#[test]
fn a_second_form_of_an_element_is_stopped_where_it_is_written() {
    // The forger writes `a + P` for an element `a` in the proof and in the transcript, so
    // that nothing but the check of elements refuses it (spec 15.17, steps 3 and 6).
    let opened: Vec<usize> = vec![0, 1, 7, 8, 40, 100, 200, 367];
    stark_support::par_each(&opened, |w| {
        let forged = lies(|l| l.second_form_opened = Some(*w));
        assert_eq!(judge(&forged), Step::Elements, "value at zeta, word {w}");
    });
    assert_eq!(judge(&lies(|l| l.second_form_final = true)), Step::Elements);
    assert_eq!(
        judge(&lies(|l| l.second_form_witness = true)),
        Step::Elements
    );
    // A row of each of the three opened trees, committed with it.
    for tree in 0..3 {
        let forged = lies(|l| l.second_form_row = Some(tree));
        assert_eq!(judge(&forged), Step::Folding, "row of tree {tree}");
    }
}

#[test]
fn salts_of_any_word_are_accepted_because_they_are_hashed_as_they_are() {
    assert_eq!(judge(&lies(|l| l.wild_salts = true)), Step::Accepted);
}
