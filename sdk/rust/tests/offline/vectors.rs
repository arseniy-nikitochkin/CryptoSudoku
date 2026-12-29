//! Every vector of `crates/sudoku-core/tests/vectors.json`, which the program, the core crate and
//! both SDKs read.

use std::str::FromStr;

use serde_json::Value;
use solana_address::Address;
use sudoku_bounty_sdk::*;

fn vectors() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../crates/sudoku-core/tests/vectors.json"
    );
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("cannot read {path}: {e}"));
    serde_json::from_str(&text).expect("vectors.json is valid JSON")
}

fn bytes(v: &Value) -> Vec<u8> {
    v.as_array()
        .expect("an array of numbers")
        .iter()
        .map(|x| u8::try_from(x.as_u64().expect("a number")).expect("a byte"))
        .collect()
}

fn list<'a>(root: &'a Value, key: &str) -> &'a Vec<Value> {
    root[key]
        .as_array()
        .unwrap_or_else(|| panic!("{key} is an array"))
}

fn reason_of(e: &Error) -> Option<BoardError> {
    match e {
        Error::InvalidBoard { reason, .. } => Some(*reason),
        _ => None,
    }
}

fn is_board_size(box_side: u64, n: usize) -> bool {
    matches!((box_side, n), (2, 16) | (3, 81) | (4, 256))
}

#[test]
fn givens_vectors_through_with_box_side_and_from_cells() {
    let root = vectors();
    let all = list(&root, "givens_checks");
    assert!(all.len() >= 100, "the file lost vectors: {}", all.len());
    let mut seen = [0usize; 3];
    for v in all {
        let name = v["name"].as_str().unwrap();
        let box_side_wide = v["box_side"].as_u64().unwrap();
        let box_side = u8::try_from(box_side_wide).unwrap();
        let cells = bytes(&v["cells"]);
        let expected = v["expected"].as_str().unwrap();
        let got = Board::with_box_side(box_side, &cells);
        match expected {
            "valid" => {
                seen[0] += 1;
                let board = got.unwrap_or_else(|e| panic!("{name}: {e:?}"));
                assert_eq!(board.cells(), &cells[..], "{name}");
                assert_eq!(board.box_side(), box_side, "{name}");
                assert_eq!(
                    board.side(),
                    usize::from(box_side) * usize::from(box_side),
                    "{name}"
                );
                assert!(board.check_givens().is_ok(), "{name}");
            }
            "InvalidBoard" => {
                seen[1] += 1;
                let e = got.expect_err(name);
                assert_eq!(
                    reason_of(&e),
                    Some(BoardError::InvalidBoard),
                    "{name}: {e:?}"
                );
            }
            "InvalidGivens" => {
                seen[2] += 1;
                let e = got.expect_err(name);
                assert_eq!(
                    reason_of(&e),
                    Some(BoardError::InvalidGivens),
                    "{name}: {e:?}"
                );
            }
            other => panic!("{name}: unknown expected result {other}"),
        }
        // `from_cells` infers the size from the number of cells.
        if is_board_size(box_side_wide, cells.len()) {
            let inferred = Board::from_cells(&cells);
            match expected {
                "valid" => assert_eq!(inferred.unwrap().cells(), &cells[..], "{name}"),
                "InvalidGivens" => {
                    let e = inferred.expect_err(name);
                    assert_eq!(
                        reason_of(&e),
                        Some(BoardError::InvalidGivens),
                        "{name}: {e:?}"
                    );
                }
                _ => {}
            }
        } else if ![16, 81, 256].contains(&cells.len()) {
            let e = Board::from_cells(&cells).expect_err(name);
            assert_eq!(
                reason_of(&e),
                Some(BoardError::InvalidBoard),
                "{name}: {e:?}"
            );
        }
    }
    assert!(
        seen.iter().all(|&n| n >= 10),
        "every outcome is covered: {seen:?}"
    );
}

#[test]
fn givens_vectors_through_parse_and_check_givens() {
    let root = vectors();
    let mut checked = 0;
    for v in list(&root, "givens_checks") {
        let name = v["name"].as_str().unwrap();
        let box_side = v["box_side"].as_u64().unwrap();
        let cells = bytes(&v["cells"]);
        let n = box_side * box_side;
        if !is_board_size(box_side, cells.len()) || cells.iter().any(|c| u64::from(*c) > n) {
            continue;
        }
        let text = cells
            .iter()
            .map(u8::to_string)
            .collect::<Vec<_>>()
            .join(",");
        let board = Board::parse(&text).unwrap_or_else(|e| panic!("{name}: {e:?}"));
        assert_eq!(board.cells(), &cells[..], "{name}");
        match v["expected"].as_str().unwrap() {
            "valid" => assert!(board.check_givens().is_ok(), "{name}"),
            "InvalidGivens" => {
                let e = board.check_givens().expect_err(name);
                assert_eq!(
                    reason_of(&e),
                    Some(BoardError::InvalidGivens),
                    "{name}: {e:?}"
                );
            }
            other => panic!("{name}: {other}"),
        }
        checked += 1;
    }
    assert!(checked >= 60, "only {checked} vectors reached the parser");
}

#[test]
fn solution_vectors() {
    let root = vectors();
    let all = list(&root, "solution_checks");
    assert!(all.len() >= 100, "the file lost vectors: {}", all.len());
    let (mut valid, mut invalid) = (0usize, 0usize);
    for v in all {
        let name = v["name"].as_str().unwrap();
        let box_side = u8::try_from(v["box_side"].as_u64().unwrap()).unwrap();
        let givens = bytes(&v["givens"]);
        let solution = bytes(&v["solution"]);
        let board = Board::with_box_side(box_side, &givens);
        match v["expected"].as_str().unwrap() {
            "valid" => {
                valid += 1;
                let board = board.unwrap_or_else(|e| panic!("{name}: {e:?}"));
                assert!(board.check_solution(&solution).is_ok(), "{name}");
            }
            "invalid" => {
                invalid += 1;
                let result = board.and_then(|b| b.check_solution(&solution));
                let e = result.expect_err(name);
                if let Some(error) = v.get("error") {
                    assert_eq!(error, "InvalidSolution", "{name}: unknown error name");
                    assert_eq!(
                        reason_of(&e),
                        Some(BoardError::InvalidSolution),
                        "{name}: {e:?}"
                    );
                } else {
                    assert!(matches!(e, Error::InvalidBoard { .. }), "{name}: {e:?}");
                }
            }
            other => panic!("{name}: unknown expected result {other}"),
        }
    }
    assert!(
        valid >= 15 && invalid >= 60,
        "valid {valid}, invalid {invalid}"
    );
}

#[test]
fn every_board_size_has_vectors_in_both_lists() {
    let root = vectors();
    for (key, outcomes) in [
        ("givens_checks", ["valid", "InvalidGivens"]),
        ("solution_checks", ["valid", "invalid"]),
    ] {
        for box_side in [2u64, 3, 4] {
            for expected in outcomes {
                let n = list(&root, key)
                    .iter()
                    .filter(|v| v["box_side"].as_u64() == Some(box_side))
                    .filter(|v| v["expected"].as_str() == Some(expected))
                    .count();
                assert!(
                    n >= 5,
                    "{key}: box side {box_side}, {expected}: only {n} vectors"
                );
            }
        }
    }
}

#[test]
fn commitment_vectors() {
    let root = vectors();
    let all = list(&root, "commitments");
    assert!(all.len() >= 20, "the file lost vectors: {}", all.len());
    for v in all {
        let name = v["name"].as_str().unwrap();
        let bounty = Address::from_str(v["bounty"].as_str().unwrap())
            .unwrap_or_else(|e| panic!("{name}: {e:?}"));
        let solver = Address::from_str(v["solver"].as_str().unwrap()).unwrap();
        let solution = bytes(&v["solution"]);
        let digest = compute_commitment(&bounty, &solver, &solution);
        let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, v["digest"].as_str().unwrap(), "{name}");
    }
}

#[test]
fn a_commitment_depends_on_each_of_its_inputs() {
    let a = Address::new_from_array([1; 32]);
    let b = Address::new_from_array([2; 32]);
    let s = [1u8, 2, 3, 4];
    let base = compute_commitment(&a, &b, &s);
    assert_ne!(base, compute_commitment(&b, &b, &s), "the bounty");
    assert_ne!(base, compute_commitment(&a, &a, &s), "the solver");
    assert_ne!(
        base,
        compute_commitment(&b, &a, &s),
        "the order of the two addresses"
    );
    assert_ne!(
        base,
        compute_commitment(&a, &b, &[1, 2, 3, 5]),
        "the solution"
    );
    assert_ne!(base, compute_commitment(&a, &b, &[1, 2, 3]), "its length");
    assert_eq!(base, compute_commitment(&a, &b, &s), "it is a function");
}
