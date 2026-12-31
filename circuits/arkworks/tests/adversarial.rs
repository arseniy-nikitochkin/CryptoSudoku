//! Adversarial witnesses (spec 15.13, "Circuit"; threat model row 37).
//!
//! The constraint system is read as matrices and an assignment is tampered with
//! directly, not through the honest witness generator. A tamper changes one
//! instance of one rule, and every helper value that depends on it (a product, an
//! inverse) is then recomputed in the cheater's favour, or set to 0, 1 or a random
//! value. The rows A*z o B*z = C*z are evaluated here, and the unsatisfied ones
//! are named by what they are for, so that a test can say which rule caught the
//! cheat and not only that something did.

mod common;

use std::collections::BTreeSet;

use ark_bls12_381::Fr;
use ark_ff::{Field, One, Zero};
use ark_std::UniformRand;
use common::*;

fn fr(value: u8) -> Fr {
    Fr::from(value)
}

struct Base {
    system: System,
    grid: Vec<u8>,
    givens: Vec<u8>,
    rows: std::collections::HashMap<Kind, usize>,
}

fn base(box_side: u8, percent: u32, seed: u64) -> Base {
    let mut r = rng(seed);
    let grid = random_grid(box_side, &mut r);
    let givens = random_givens(&grid, percent, &mut r);
    let system = honest(box_side, &givens, &grid, wallet());
    let rows = system.rows_by_kind();
    Base {
        system,
        grid,
        givens,
        rows,
    }
}

macro_rules! per_size {
    ($test:ident) => {
        mod $test {
            #[test]
            fn board_4x4() {
                super::$test(2);
            }
            #[test]
            fn board_9x9() {
                super::$test(3);
            }
            #[test]
            fn board_16x16() {
                super::$test(4);
            }
        }
    };
}

// ------------------------------------------------------------ the table of 15.12

fn structure(box_side: u8) {
    let n = side(box_side);
    let count = cells(box_side);
    let index = usize::from(box_side) - 2;
    let Base { system, .. } = base(box_side, 0, 1);

    // The rows of 15.12, one by one.
    let table_given = [16, 81, 256][index];
    let table_range = [48, 648, 3840][index];
    let table_pairs = [56, 810, 4992][index];
    let table_packed = [1, 3, 9][index];
    let table_total = [123, 1544, 9099][index];
    let of = |f: &dyn Fn(&Kind) -> bool| system.kinds.iter().filter(|k| f(k)).count();
    assert_eq!(of(&|k| matches!(k, Kind::Given(_))), table_given);
    assert_eq!(
        of(&|k| matches!(k, Kind::Chain(_) | Kind::RangeFinal(_))),
        table_range
    );
    assert_eq!(of(&|k| matches!(k, Kind::Pair(..))), table_pairs);
    assert_eq!(of(&|k| matches!(k, Kind::Packed(_))), table_packed);
    assert_eq!(of(&|k| matches!(k, Kind::Wallet(_))), 2);
    assert_eq!(system.rows(), table_total);

    // Exactly the rows that the rules ask for: every pair of cells that shares a
    // unit by `sudoku-core`, once, and no other pair.
    let sharing = sharing(box_side);
    let mut expected = Vec::new();
    for i in 0..count {
        expected.push(Kind::Given(i));
        expected.push(Kind::RangeFinal(i));
        expected.extend(std::iter::repeat_n(Kind::Chain(i), n - 2));
    }
    for a in 0..count {
        for b in a + 1..count {
            if sharing[a * count + b] {
                expected.push(Kind::Pair(a, b));
            }
        }
    }
    expected.extend((0..count.div_ceil(31)).map(Kind::Packed));
    expected.extend([Kind::Wallet(0), Kind::Wallet(1)]);
    expected.sort();
    let mut actual = system.kinds.clone();
    actual.sort();
    assert_eq!(actual, expected);

    // The matrices do not depend on the values of the statement.
    let mut r = rng(1234);
    let grid = random_grid(box_side, &mut r);
    let givens = random_givens(&grid, 50, &mut r);
    let other = System::new(box_side, &givens, &grid, [0xFF; 32]);
    assert_eq!(
        (&other.a, &other.b, &other.c),
        (&system.a, &system.b, &system.c)
    );
    assert_eq!(other.kinds, system.kinds);

    // A pair row says cell_a - cell_b, with exactly these coefficients.
    for (row, kind) in system.kinds.iter().enumerate() {
        if let Kind::Pair(a, b) = kind {
            let mut terms = system.a[row].clone();
            terms.sort_by_key(|(_, var)| *var);
            assert_eq!(
                terms,
                vec![
                    (Fr::one(), system.solution_var(*a)),
                    (-Fr::one(), system.solution_var(*b))
                ]
            );
            assert_eq!(system.c[row], vec![(Fr::one(), 0)]);
        }
    }

    // Every public input is in a constraint, and the ones that the rules do
    // not use are in the rows that square them or pack them.
    for var in system.public_vars() {
        assert!(!system.rows_of[var].is_empty(), "input {var} is unused");
        let kinds = system.kinds_of(&system.rows_of[var]);
        if var <= 2 {
            assert_eq!(kinds, BTreeSet::from([Kind::Wallet(var - 1)]));
        } else {
            assert_eq!(kinds, BTreeSet::from([Kind::Packed(var - 3)]));
        }
    }
    assert_eq!(system.num_instance, 1 + 2 + count.div_ceil(31));
}
per_size!(structure);

// ---------------------------------------------------------------- pairs

/// Make cell `b` hold the value of cell `a`, for every ordered pair, with every
/// inverse recomputed in the cheater's favour. The rows that fail are exactly the
/// pair rows of the cells that now collide in a row, column or box.
fn equalize_every_pair(box_side: u8) {
    let count = cells(box_side);
    let Base { system, grid, .. } = base(box_side, 0, 2);
    let sharing = sharing(box_side);
    let mut z = system.z.clone();
    for a in 0..count {
        for b in 0..count {
            if a == b {
                continue;
            }
            let value = grid[a];
            let mut edit = Edit::new(&mut z);
            edit.set(system.solution_var(b), fr(value));
            system.recompute(&mut edit);
            let failing = system.unsatisfied_among(edit.z, &edit.changed());
            let got = system.kinds_of(&failing);
            let mut expected = BTreeSet::new();
            for x in 0..count {
                if x != b && sharing[b * count + x] && grid[x] == value {
                    expected.insert(Kind::Pair(x.min(b), x.max(b)));
                }
            }
            assert_eq!(got, expected, "cell {b} set to the value of cell {a}");
            let pair = Kind::Pair(a.min(b), a.max(b));
            assert_eq!(
                got.contains(&pair),
                sharing[a * count + b],
                "pair {a} {b}: shares a unit by sudoku-core"
            );
            edit.undo();
        }
    }
    assert_eq!(z, system.z);
}
per_size!(equalize_every_pair);

/// For every pair that shares no unit by `sudoku-core`, a whole valid assignment
/// in which the two cells are equal satisfies every row. Together with the rows
/// of `structure`, this is "no other pair is constrained", by behaviour.
fn non_sharing_pairs_may_be_equal(box_side: u8) {
    let count = cells(box_side);
    let sharing = sharing(box_side);
    let mut r = rng(77);
    let mut grids: Vec<Vec<u8>> = if box_side == 2 {
        all_4x4_grids()
    } else {
        (0..20).map(|_| random_grid(box_side, &mut r)).collect()
    };
    let mut covered = vec![false; count * count];
    let mark = |grid: &[u8], covered: &mut Vec<bool>| {
        for a in 0..count {
            for b in a + 1..count {
                if grid[a] == grid[b] {
                    assert!(!sharing[a * count + b], "a valid grid repeats in a unit");
                    covered[a * count + b] = true;
                }
            }
        }
    };
    for grid in &grids {
        mark(grid, &mut covered);
    }
    loop {
        let missing = (0..count)
            .flat_map(|a| (a + 1..count).map(move |b| (a, b)))
            .find(|&(a, b)| !sharing[a * count + b] && !covered[a * count + b]);
        let Some((a, b)) = missing else { break };
        let grid = (0..8)
            .find_map(|_| solve_with(box_side, &[(a, 1), (b, 1)], &mut r, 400_000))
            .unwrap_or_else(|| panic!("no valid grid with cells {a} and {b} equal was found"));
        mark(&grid, &mut covered);
        assert!(covered[a * count + b]);
        grids.push(grid);
    }
    for a in 0..count {
        for b in a + 1..count {
            assert_eq!(covered[a * count + b], !sharing[a * count + b]);
        }
    }
    for grid in &grids {
        assert!(is_solution(box_side, &vec![0; count], grid));
        assert!(satisfied_by_hand(box_side, &vec![0; count], grid, wallet()));
    }
}
per_size!(non_sharing_pairs_may_be_equal);

/// The inverse of every pair row is checked: any value but the right one fails
/// that row alone; and for an equal pair no inverse works.
fn inverse_helpers(box_side: u8) {
    let count = cells(box_side);
    let Base { system, grid, .. } = base(box_side, 0, 3);
    let mut r = rng(4);
    let mut z = system.z.clone();
    let pair_rows: Vec<(usize, usize, usize)> = system
        .kinds
        .iter()
        .enumerate()
        .filter_map(|(row, kind)| match kind {
            Kind::Pair(a, b) => Some((row, *a, *b)),
            _ => None,
        })
        .collect();
    assert!(!pair_rows.is_empty());
    for &(row, a, b) in &pair_rows {
        let inverse = system.inverse_var(row);
        let right = system.z[inverse];
        assert_eq!(right * (fr(grid[a]) - fr(grid[b])), Fr::one());
        let random = Fr::rand(&mut r);
        for wrong in [Fr::zero(), Fr::one(), random, -right, right + Fr::one()] {
            if wrong == right {
                continue;
            }
            let mut edit = Edit::new(&mut z);
            edit.set(inverse, wrong);
            let failing = system.unsatisfied_among(edit.z, &edit.changed());
            assert_eq!(failing, vec![row], "inverse of pair {a} {b} set to {wrong}");
            edit.undo();
        }
        // The cells made equal, in either direction, with the inverse set to
        // 0, 1, a random value, the inverse of the old difference, and the old
        // inverse.
        for (from, to) in [(a, b), (b, a)] {
            let mut edit = Edit::new(&mut z);
            edit.set(system.solution_var(to), fr(grid[from]));
            system.recompute(&mut edit);
            for trial in [
                Fr::zero(),
                Fr::one(),
                random,
                right,
                -right,
                Fr::rand(&mut r),
            ] {
                edit.set(inverse, trial);
                let failing = system.unsatisfied_among(edit.z, &edit.changed());
                assert!(
                    failing.contains(&row),
                    "equal cells {a} {b}, inverse {trial}: row holds"
                );
            }
            edit.undo();
        }
    }
    let _ = count;
    assert_eq!(z, system.z);
}
per_size!(inverse_helpers);

// ---------------------------------------------------------------- cells

/// Every cell at 0, n + 1, p - 1 and a large field element. The range row of the
/// cell fails and nothing else does; and no choice of a helper of its product,
/// 0, 1 or a random value, makes the cell pass.
fn cell_values(box_side: u8) {
    let n = side(box_side);
    let count = cells(box_side);
    let Base { system, .. } = base(box_side, 0, 5);
    let mut r = rng(6);
    let mut z = system.z.clone();
    let mut chain: Vec<Vec<usize>> = vec![Vec::new(); count];
    for (row, kind) in system.kinds.iter().enumerate() {
        if let Kind::Chain(cell) = kind {
            assert_eq!(system.c[row].len(), 1);
            chain[*cell].push(system.c[row][0].1);
        }
    }
    let values = [
        Fr::zero(),
        fr(n as u8 + 1),
        -Fr::one(),
        Fr::from(u128::MAX),
        Fr::from(2u64).pow([200]),
    ];
    for (cell, helpers) in chain.iter().enumerate() {
        assert_eq!(helpers.len(), n - 2);
        for value in values {
            let mut edit = Edit::new(&mut z);
            edit.set(system.solution_var(cell), value);
            system.recompute(&mut edit);
            let failing = system.unsatisfied_among(edit.z, &edit.changed());
            assert_eq!(
                system.kinds_of(&failing),
                BTreeSet::from([Kind::RangeFinal(cell)]),
                "cell {cell} = {value}"
            );
            let allowed = BTreeSet::from([Kind::RangeFinal(cell), Kind::Chain(cell)]);
            for &helper in helpers {
                let old = edit.z[helper];
                for trial in [Fr::zero(), Fr::one(), Fr::rand(&mut r)] {
                    edit.set(helper, trial);
                    let failing = system.unsatisfied_among(edit.z, &edit.changed());
                    assert!(!failing.is_empty(), "cell {cell} = {value}, helper {trial}");
                    assert!(system.kinds_of(&failing).is_subset(&allowed));
                }
                edit.set(helper, old);
            }
            // Every helper of the product at 0 at once.
            for &helper in helpers {
                edit.set(helper, Fr::zero());
            }
            assert!(!system.unsatisfied_among(edit.z, &edit.changed()).is_empty());
            edit.undo();
        }
    }
    assert_eq!(z, system.z);
}
per_size!(cell_values);

// ---------------------------------------------------------------- givens

/// The rule for givens: a given is 0 or its cell.
fn given_rule(box_side: u8) {
    let n = side(box_side);
    let count = cells(box_side);
    // Every cell is a given, so that the rule is exercised for every cell.
    let Base {
        system,
        grid,
        givens,
        rows,
    } = base(box_side, 100, 8);
    assert_eq!(givens, grid);
    let mut z = system.z.clone();
    let mut r = rng(9);
    for i in 0..count {
        let chunk = i / 31;
        let packed_var = 3 + chunk;
        let given_row = rows[&Kind::Given(i)];
        let other = (grid[i] % n as u8) + 1;

        // The cell differs from its given, and is in range.
        let mut edit = Edit::new(&mut z);
        edit.set(system.solution_var(i), fr(other));
        system.recompute(&mut edit);
        let failing = system.unsatisfied_among(edit.z, &edit.changed());
        assert!(
            failing.contains(&given_row),
            "cell {i} differs from its given"
        );
        assert!(!system.kinds_of(&failing).contains(&Kind::RangeFinal(i)));
        edit.undo();

        // The given is neither 0 nor its cell, and the public input is made to
        // match, so that only the rule for givens is broken.
        for wrong in [fr(other), -Fr::one(), Fr::rand(&mut r), fr(grid[i]) + fr(1)] {
            let mut edit = Edit::new(&mut z);
            edit.set(system.givens_base + i, wrong);
            edit.set(
                packed_var,
                system.z[packed_var] + (wrong - fr(grid[i])) * weight(i % 31),
            );
            let failing = system.unsatisfied_among(edit.z, &edit.changed());
            assert_eq!(failing, vec![given_row], "given {i} = {wrong}");
            edit.undo();
        }

        // The given is 0, or its cell, which the rule allows, with the public
        // input left alone: only the packing fails.
        for allowed in [Fr::zero(), fr(grid[i])] {
            if allowed == fr(grid[i]) {
                continue;
            }
            let mut edit = Edit::new(&mut z);
            edit.set(system.givens_base + i, allowed);
            let failing = system.unsatisfied_among(edit.z, &edit.changed());
            assert_eq!(failing, vec![rows[&Kind::Packed(chunk)]], "given {i} = 0");
            edit.undo();
        }

        // A carry: 256 more in this given and 1 less in the next one keeps the
        // packed sum, and so would let a bigger "byte" pass if the rule for
        // givens were not there.
        if (i + 1) % 31 != 0 && i + 1 < count {
            for (up, down) in [(256u64, 1u64), (512, 2)] {
                let mut edit = Edit::new(&mut z);
                edit.set(system.givens_base + i, fr(grid[i]) + Fr::from(up));
                edit.set(system.givens_base + i + 1, fr(grid[i + 1]) - Fr::from(down));
                let failing = system.unsatisfied_among(edit.z, &edit.changed());
                assert!(
                    !failing.contains(&rows[&Kind::Packed(chunk)]),
                    "the sum is kept"
                );
                assert!(failing.contains(&given_row), "carry from given {i}");
                edit.undo();
            }
            // A borrow the other way.
            let mut edit = Edit::new(&mut z);
            edit.set(system.givens_base + i, fr(grid[i]) - Fr::from(256u64));
            edit.set(system.givens_base + i + 1, fr(grid[i + 1]) + Fr::one());
            let failing = system.unsatisfied_among(edit.z, &edit.changed());
            assert!(failing.contains(&given_row), "borrow into given {i}");
            edit.undo();
        }
    }
    assert_eq!(z, system.z);
}
per_size!(given_rule);

/// A given of an empty cell is 0 and may be 0 only: setting it, with its public
/// input made to match, is a statement with other givens, which holds exactly
/// when `sudoku-core` accepts the grid for those givens.
fn changing_givens_and_inputs_together_is_another_statement(box_side: u8) {
    let count = cells(box_side);
    let Base {
        system,
        grid,
        givens,
        ..
    } = base(box_side, 50, 10);
    let mut z = system.z.clone();
    let w = wallet();
    for i in 0..count {
        for new in 0..=side(box_side) as u8 + 1 {
            if new == givens[i] {
                continue;
            }
            let mut other = givens.clone();
            other[i] = new;
            let old_inputs = encode(&w, &givens);
            let new_inputs = encode(&w, &other);
            let mut edit = Edit::new(&mut z);
            edit.set(system.givens_base + i, fr(new));
            for k in 0..new_inputs.len() {
                if new_inputs[k] != old_inputs[k] {
                    edit.set(1 + k, new_inputs[k]);
                }
            }
            let failing = system.unsatisfied_among(edit.z, &edit.changed());
            assert_eq!(
                failing.is_empty(),
                is_solution(box_side, &other, &grid),
                "given {i} = {new}"
            );
            edit.undo();
        }
    }
}
per_size!(changing_givens_and_inputs_together_is_another_statement);

// ---------------------------------------------------------------- packed givens

/// Every byte of the packed givens: the public input alone, the witness alone,
/// and swapped bytes.
fn packed_givens(box_side: u8) {
    let count = cells(box_side);
    let w = wallet();
    for percent in [50, 100] {
        let Base {
            system,
            grid,
            givens,
            rows,
        } = base(box_side, percent, 12);
        let mut z = system.z.clone();
        let old_inputs = encode(&w, &givens);
        for i in 0..count {
            let chunk = i / 31;
            // The public input alone.
            let mut edit = Edit::new(&mut z);
            edit.set(3 + chunk, system.z[3 + chunk] + weight(i % 31));
            let failing = system.unsatisfied_among(edit.z, &edit.changed());
            assert_eq!(failing, vec![rows[&Kind::Packed(chunk)]], "input, byte {i}");
            edit.undo();
            // The witness alone: a given set to 0 or to its cell, the other one.
            let toggled = if givens[i] == 0 { grid[i] } else { 0 };
            let mut edit = Edit::new(&mut z);
            edit.set(system.givens_base + i, fr(toggled));
            let failing = system.unsatisfied_among(edit.z, &edit.changed());
            assert_eq!(
                failing,
                vec![rows[&Kind::Packed(chunk)]],
                "witness, byte {i}"
            );
            edit.undo();
        }
        for i in 0..count {
            for j in i + 1..count {
                if givens[i] == givens[j] {
                    continue;
                }
                let (ci, cj) = (i / 31, j / 31);
                let mut swapped = givens.clone();
                swapped.swap(i, j);
                let new_inputs = encode(&w, &swapped);
                let chunks: BTreeSet<Kind> = [ci, cj].into_iter().map(Kind::Packed).collect();

                // The public input alone, as if the givens were swapped.
                let mut edit = Edit::new(&mut z);
                for k in 0..new_inputs.len() {
                    if new_inputs[k] != old_inputs[k] {
                        edit.set(1 + k, new_inputs[k]);
                    }
                }
                let failing = system.unsatisfied_among(edit.z, &edit.changed());
                assert_eq!(system.kinds_of(&failing), chunks, "inputs swapped {i} {j}");
                edit.undo();

                // The witness alone.
                let mut edit = Edit::new(&mut z);
                edit.set(system.givens_base + i, fr(givens[j]));
                edit.set(system.givens_base + j, fr(givens[i]));
                let failing = system.unsatisfied_among(edit.z, &edit.changed());
                let kinds = system.kinds_of(&failing);
                assert!(chunks.is_subset(&kinds), "witness swapped {i} {j}");
                let mut allowed = chunks.clone();
                allowed.extend([Kind::Given(i), Kind::Given(j)]);
                assert!(kinds.is_subset(&allowed));
                edit.undo();

                // Both: another statement, accepted exactly when `sudoku-core`
                // accepts the grid for the swapped givens.
                let mut edit = Edit::new(&mut z);
                edit.set(system.givens_base + i, fr(givens[j]));
                edit.set(system.givens_base + j, fr(givens[i]));
                for k in 0..new_inputs.len() {
                    if new_inputs[k] != old_inputs[k] {
                        edit.set(1 + k, new_inputs[k]);
                    }
                }
                let failing = system.unsatisfied_among(edit.z, &edit.changed());
                assert_eq!(
                    failing.is_empty(),
                    is_solution(box_side, &swapped, &grid),
                    "both swapped {i} {j}"
                );
                assert!(system
                    .kinds_of(&failing)
                    .is_subset(&BTreeSet::from([Kind::Given(i), Kind::Given(j)])));
                edit.undo();
            }
        }
        assert_eq!(z, system.z);
    }
}
per_size!(packed_givens);

// ---------------------------------------------------------------- wallet

/// Every byte of the wallet. The rules do not use the wallet; the circuit squares
/// its two inputs so that each is in a constraint (spec 15.3). Changing the input
/// or the square alone fails that row. With the square recomputed the system holds,
/// which is right: the proof system binds a proof to the inputs it was made for,
/// and `groth16.rs` shows that a proof does not verify for another wallet.
fn wallet_bytes(box_side: u8) {
    let count = cells(box_side);
    let givens = vec![0u8; count];
    let w = wallet();
    let Base { system, rows, .. } = base(box_side, 0, 13);
    let mut z = system.z.clone();
    let old_inputs = encode(&w, &givens);
    assert_eq!(&system.z[1..3], &old_inputs[..2]);
    let mut r = rng(14);
    let square = |k: usize| system.c[rows[&Kind::Wallet(k)]][0].1;
    for (j, &byte) in w.iter().enumerate() {
        let k = j / 31;
        let kind = Kind::Wallet(k);
        // The public input alone.
        for new in [byte ^ 0x5A, 0, 0xFF] {
            if new == byte {
                continue;
            }
            let mut edit = Edit::new(&mut z);
            let delta = (fr(new) - fr(byte)) * weight(j % 31);
            edit.set(1 + k, system.z[1 + k] + delta);
            let failing = system.unsatisfied_among(edit.z, &edit.changed());
            assert_eq!(failing, vec![rows[&kind]], "input of wallet byte {j}");
            // With the square recomputed, the statement of another wallet holds.
            system.recompute(&mut edit);
            assert!(system.unsatisfied_among(edit.z, &edit.changed()).is_empty());
            edit.undo();
        }
        // The square alone.
        for new in [
            Fr::zero(),
            Fr::one(),
            Fr::rand(&mut r),
            system.z[square(k)] + Fr::one(),
        ] {
            let mut edit = Edit::new(&mut z);
            edit.set(square(k), new);
            let failing = system.unsatisfied_among(edit.z, &edit.changed());
            assert_eq!(failing, vec![rows[&kind]], "square of wallet byte {j}");
            edit.undo();
        }
    }
    // Two bytes swapped, in the public input.
    for i in 0..32 {
        for j in i + 1..32 {
            if w[i] == w[j] {
                continue;
            }
            let mut swapped = w;
            swapped.swap(i, j);
            let new_inputs = encode(&swapped, &givens);
            let mut edit = Edit::new(&mut z);
            let mut chunks = BTreeSet::new();
            for k in 0..2 {
                if new_inputs[k] != old_inputs[k] {
                    edit.set(1 + k, new_inputs[k]);
                    chunks.insert(Kind::Wallet(k));
                }
            }
            assert!(!chunks.is_empty());
            let failing = system.unsatisfied_among(edit.z, &edit.changed());
            assert_eq!(system.kinds_of(&failing), chunks, "wallet bytes {i} {j}");
            edit.undo();
        }
    }
    assert_eq!(z, system.z);
}
per_size!(wallet_bytes);
