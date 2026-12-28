//! The shared vectors in `vectors.json` (spec 5.3, 5.5) run against the board
//! checks. The expected results are those of the file, computed outside this
//! crate; the file is also read by the program tests and the SDK tests.

use serde_json::Value;
use sudoku_core::{check_givens, check_solution, BoardError};

fn vectors() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/vectors.json");
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("cannot read {path}: {e}"));
    serde_json::from_str(&text).expect("vectors.json is valid JSON")
}

fn bytes(v: &Value) -> Vec<u8> {
    v.as_array()
        .expect("array of cells")
        .iter()
        .map(|x| u8::try_from(x.as_u64().expect("cell is a number")).expect("cell fits a byte"))
        .collect()
}

fn list<'a>(root: &'a Value, key: &str) -> &'a Vec<Value> {
    root[key]
        .as_array()
        .unwrap_or_else(|| panic!("{key} is an array"))
}

#[test]
fn givens_vectors() {
    let root = vectors();
    let all = list(&root, "givens_checks");
    assert!(all.len() >= 100, "the file lost vectors: {}", all.len());
    let mut seen = [0usize; 3];
    for v in all {
        let name = v["name"].as_str().unwrap();
        let box_side = u8::try_from(v["box_side"].as_u64().unwrap()).unwrap();
        let cells = bytes(&v["cells"]);
        let expected = match v["expected"].as_str().unwrap() {
            "valid" => {
                seen[0] += 1;
                Ok(())
            }
            "InvalidBoard" => {
                seen[1] += 1;
                Err(BoardError::InvalidBoard)
            }
            "InvalidGivens" => {
                seen[2] += 1;
                Err(BoardError::InvalidGivens)
            }
            other => panic!("{name}: unknown expected result {other}"),
        };
        assert_eq!(check_givens(box_side, &cells), expected, "{name}");
    }
    assert!(
        seen.iter().all(|&n| n >= 10),
        "every outcome is covered: {seen:?}"
    );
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
        let result = check_solution(box_side, &givens, &solution);
        match v["expected"].as_str().unwrap() {
            "valid" => {
                valid += 1;
                assert_eq!(result, Ok(()), "{name}");
            }
            "invalid" => {
                invalid += 1;
                assert!(result.is_err(), "{name}: accepted");
                // Where the file names the error (spec 5.7), it is that one.
                if let Some(error) = v.get("error") {
                    assert_eq!(error, "InvalidSolution", "{name}: unknown error name");
                    assert_eq!(result, Err(BoardError::InvalidSolution), "{name}");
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

/// Every size has its valid and invalid vectors in both files, so a size that is
/// never exercised cannot hide behind the others.
#[test]
fn every_board_size_is_covered() {
    let root = vectors();
    let outcomes = [
        ("givens_checks", ["valid", "InvalidGivens"]),
        ("solution_checks", ["valid", "invalid"]),
    ];
    for (key, expected_values) in outcomes {
        for box_side in [2u64, 3, 4] {
            for expected in expected_values {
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
