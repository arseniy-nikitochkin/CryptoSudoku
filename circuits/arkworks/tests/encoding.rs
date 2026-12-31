//! Encoding (spec 15.3, 15.13): the shared vectors of
//! `circuits/vectors/public_inputs.json`, whose values were computed outside
//! this crate, and the one-to-one property.

mod common;

use common::*;
use sudoku_circuit_arkworks::circuit::{public_inputs, SudokuCircuit};

#[test]
fn the_vector_file_covers_every_board_and_every_wallet_kind() {
    let all = vectors();
    for box_side in BOX_SIDES {
        let of_size: Vec<&Vector> = all.iter().filter(|v| v.box_side == box_side).collect();
        assert!(!of_size.is_empty(), "no vector for box side {box_side}");
        let has = |f: &dyn Fn(&Vector) -> bool| of_size.iter().any(|v| f(v));
        assert!(has(&|v| v.wallet == [0; 32]));
        assert!(has(&|v| v.wallet == [0xFF; 32]));
        assert!(has(&|v| {
            let mut bytes = v.wallet.to_vec();
            bytes.sort_unstable();
            bytes.dedup();
            bytes.len() == 32
        }));
        assert!(has(&|v| v.givens.iter().all(|g| *g == 0)));
        assert!(has(&|v| v.givens.iter().all(|g| *g != 0)));
    }
}

#[test]
fn every_vector_is_a_well_formed_board_with_the_input_count_of_the_table() {
    for v in vectors() {
        assert_eq!(v.givens.len(), cells(v.box_side), "{}", v.name);
        assert!(
            sudoku_core::check_givens(v.box_side, &v.givens).is_ok(),
            "{}",
            v.name
        );
        let expected = match v.box_side {
            2 => 3,
            3 => 5,
            _ => 11,
        };
        assert_eq!(v.public_inputs.len(), expected, "{}", v.name);
    }
}

#[test]
fn the_crate_encodes_every_vector_as_the_file_says() {
    for v in vectors() {
        let encoded: Vec<[u8; 32]> = public_inputs(&v.wallet, &v.givens)
            .into_iter()
            .map(be_bytes)
            .collect();
        assert_eq!(encoded, v.public_inputs, "{}", v.name);
    }
}

#[test]
fn the_helper_of_these_tests_agrees_with_the_file() {
    for v in vectors() {
        let encoded: Vec<[u8; 32]> = encode(&v.wallet, &v.givens)
            .into_iter()
            .map(be_bytes)
            .collect();
        assert_eq!(encoded, v.public_inputs, "{}", v.name);
    }
}

#[test]
fn the_circuit_exposes_the_public_inputs_of_the_file_in_that_order() {
    // A full vector is solved by its own givens, so it can be synthesized.
    for v in vectors() {
        if v.givens.contains(&0) {
            continue;
        }
        let system = System::new(v.box_side, &v.givens, &v.givens, v.wallet);
        assert_eq!(system.z[0], ark_bls12_381::Fr::from(1u8));
        let exposed: Vec<[u8; 32]> = system.z[1..system.num_instance]
            .iter()
            .copied()
            .map(be_bytes)
            .collect();
        assert_eq!(exposed, v.public_inputs, "{}", v.name);
        assert_eq!(
            SudokuCircuit::new(v.box_side, &v.givens, &v.givens, v.wallet)
                .unwrap()
                .public_inputs()
                .into_iter()
                .map(be_bytes)
                .collect::<Vec<_>>(),
            v.public_inputs
        );
    }
}

#[test]
fn the_assignment_layout_the_other_tests_rely_on_holds() {
    for box_side in BOX_SIDES {
        let mut r = rng(7);
        let grid = random_grid(box_side, &mut r);
        let givens = random_givens(&grid, 40, &mut r);
        let system = honest(box_side, &givens, &grid, wallet());
        for i in 0..cells(box_side) {
            assert_eq!(
                system.z[system.givens_base + i],
                ark_bls12_381::Fr::from(givens[i])
            );
            assert_eq!(
                system.z[system.solution_base + i],
                ark_bls12_381::Fr::from(grid[i])
            );
        }
    }
}

#[test]
fn each_wallet_byte_changes_exactly_its_own_chunk_and_no_other_input() {
    for box_side in BOX_SIDES {
        let givens = vec![0; cells(box_side)];
        let base = wallet();
        let reference = public_inputs(&base, &givens);
        for index in 0..32 {
            let mut other = base;
            other[index] ^= 0x01;
            let changed = public_inputs(&other, &givens);
            let differing: Vec<usize> = (0..reference.len())
                .filter(|&i| reference[i] != changed[i])
                .collect();
            assert_eq!(differing, vec![index / 31], "wallet byte {index}");
        }
    }
}

#[test]
fn each_given_changes_exactly_its_own_chunk_and_no_other_input() {
    for box_side in BOX_SIDES {
        let count = cells(box_side);
        let base = vec![0; count];
        let reference = public_inputs(&wallet(), &base);
        for index in 0..count {
            for value in [1u8, 7, 0xFF] {
                let mut givens = base.clone();
                givens[index] = value;
                let changed = public_inputs(&wallet(), &givens);
                let differing: Vec<usize> = (0..reference.len())
                    .filter(|&i| reference[i] != changed[i])
                    .collect();
                assert_eq!(differing, vec![2 + index / 31], "cell {index}");
            }
        }
    }
}

#[test]
fn swapping_two_wallet_bytes_or_two_givens_changes_the_inputs() {
    let givens: Vec<u8> = (0..81).map(|i| (i % 9) as u8 + 1).collect();
    let reference = public_inputs(&wallet(), &givens);
    for i in 0..32 {
        for j in i + 1..32 {
            let mut other = wallet();
            other.swap(i, j);
            assert_ne!(public_inputs(&other, &givens), reference, "wallet {i} {j}");
        }
    }
    for i in 0..81 {
        for j in i + 1..81 {
            if givens[i] == givens[j] {
                continue;
            }
            let mut other = givens.clone();
            other.swap(i, j);
            assert_ne!(
                public_inputs(&wallet(), &other),
                reference,
                "givens {i} {j}"
            );
        }
    }
}

#[test]
fn different_statements_of_one_size_never_share_public_inputs() {
    let all = vectors();
    for (i, x) in all.iter().enumerate() {
        for y in &all[i + 1..] {
            if x.box_side == y.box_side && (x.wallet != y.wallet || x.givens != y.givens) {
                assert_ne!(
                    x.public_inputs, y.public_inputs,
                    "{} and {}",
                    x.name, y.name
                );
            }
        }
    }
}

#[test]
fn a_chunk_of_31_bytes_of_ff_is_below_the_modulus_and_is_not_reduced() {
    // The largest chunk: 31 bytes of 0xFF read little-endian is 2^248 - 1.
    let inputs = public_inputs(&[0xFF; 32], &[0; 16]);
    let mut expected = [0u8; 32];
    expected[1..].fill(0xFF);
    assert_eq!(be_bytes(inputs[0]), expected);
    let mut one_byte = [0u8; 32];
    one_byte[31] = 0xFF;
    assert_eq!(be_bytes(inputs[1]), one_byte);
}
