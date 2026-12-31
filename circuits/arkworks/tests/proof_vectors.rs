//! Proof vectors of the first scheme (spec 15.12, 15.13): for each board size one
//! statement, a fixed entropy and the proof the native prover makes from them,
//! in `circuits/vectors/proofs.json`.
//!
//! The TypeScript SDK's test of the committed WebAssembly module reads the same
//! file and calls the module's `Prover` with the same entropy. A module that is
//! not the build of this crate gives other bytes, so the file is the stale-module
//! check. The engine draws its own entropy, which is why the module is called
//! directly there.
//!
//! The file is written by the ignored test `write_proof_vectors`:
//! `cargo test -p sudoku-circuit-arkworks --test proof_vectors -- --ignored`.
//! Run it only when the circuit or a key changes on purpose, then rebuild the
//! module with `pnpm build:prover`.

mod common;

use std::{fs, path::PathBuf};

use common::*;
use sudoku_circuit_arkworks::{
    circuit::SudokuCircuit,
    groth16::{proof_bytes, prove, read_proving_key},
};

fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn vectors_path() -> PathBuf {
    crate_dir().join("../vectors/proofs.json")
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The valid grid `(b * (r mod b) + r div b + c) mod n + 1` of spec 5.5's pattern.
fn grid(box_side: u8) -> Vec<u8> {
    let b = usize::from(box_side);
    let n = b * b;
    (0..n * n)
        .map(|i| {
            let (r, c) = (i / n, i % n);
            ((b * (r % b) + r / b + c) % n + 1) as u8
        })
        .collect()
}

/// The solved grid with every third cell blank, as the SDK tests' givens.
fn givens(box_side: u8) -> Vec<u8> {
    let mut cells = grid(box_side);
    for i in (0..cells.len()).step_by(3) {
        cells[i] = 0;
    }
    cells
}

/// Every byte different, so a swapped or dropped byte shows.
fn fixed_wallet() -> [u8; 32] {
    core::array::from_fn(|i| 0x21 + 3 * i as u8)
}

/// Not secret: these entropies are used for test vectors only.
fn fixed_entropy(box_side: u8) -> [u8; 32] {
    core::array::from_fn(|i| 0x90 ^ (i as u8).wrapping_mul(5) ^ box_side)
}

fn proving_key(box_side: u8) -> sudoku_circuit_arkworks::groth16::ProvingKey {
    let n = side(box_side);
    let path = crate_dir().join(format!("keys/{n}x{n}.pk"));
    read_proving_key(&fs::read(path).unwrap()).unwrap()
}

fn native_proof(
    box_side: u8,
    givens: &[u8],
    solution: &[u8],
    wallet: [u8; 32],
    entropy: [u8; 32],
) -> Vec<u8> {
    let circuit = SudokuCircuit::new(box_side, givens, solution, wallet).unwrap();
    let proof = prove(&proving_key(box_side), circuit, entropy).unwrap();
    proof_bytes(&proof).to_vec()
}

#[test]
#[ignore = "writes circuits/vectors/proofs.json; run on purpose"]
fn write_proof_vectors() {
    let vectors: Vec<serde_json::Value> = BOX_SIDES
        .iter()
        .map(|&box_side| {
            let (givens, solution) = (givens(box_side), grid(box_side));
            let (wallet, entropy) = (fixed_wallet(), fixed_entropy(box_side));
            let proof = native_proof(box_side, &givens, &solution, wallet, entropy);
            serde_json::json!({
                "name": format!("{0}x{0}", side(box_side)),
                "box_side": box_side,
                "givens": givens,
                "solution": solution,
                "wallet": hex(&wallet),
                "entropy": hex(&entropy),
                "proof": hex(&proof),
            })
        })
        .collect();
    let file = serde_json::json!({
        "note": "Proofs of the first scheme (Groth16 over BLS12-381, arkworks) made by the native prover of circuits/arkworks from a fixed statement and a fixed entropy, one per board size. givens and solution have one integer per cell, row by row; wallet and entropy are 64 hex digits, the proof 384 (192 bytes). The native prover and the committed WebAssembly module must both give exactly this proof: a module that is not the build of the current circuit crate does not. The entropy is a test value, not a secret. Written by the ignored test write_proof_vectors in circuits/arkworks/tests/proof_vectors.rs.",
        "vectors": vectors,
    });
    fs::write(
        vectors_path(),
        format!("{}\n", serde_json::to_string_pretty(&file).unwrap()),
    )
    .unwrap();
}

fn read_vectors() -> Vec<serde_json::Value> {
    let text = fs::read_to_string(vectors_path()).unwrap();
    let json: serde_json::Value = serde_json::from_str(&text).unwrap();
    json["vectors"].as_array().unwrap().clone()
}

fn bytes(value: &serde_json::Value) -> Vec<u8> {
    match value {
        serde_json::Value::String(text) => hex_decode(text),
        serde_json::Value::Array(items) => {
            items.iter().map(|x| x.as_u64().unwrap() as u8).collect()
        }
        other => panic!("not bytes: {other}"),
    }
}

#[test]
fn the_vector_file_has_one_statement_per_board_size() {
    let all = read_vectors();
    assert_eq!(all.len(), BOX_SIDES.len());
    for (vector, box_side) in all.iter().zip(BOX_SIDES) {
        assert_eq!(vector["box_side"].as_u64().unwrap(), u64::from(box_side));
        assert_eq!(bytes(&vector["givens"]).len(), cells(box_side));
        assert_eq!(bytes(&vector["solution"]).len(), cells(box_side));
        assert_eq!(bytes(&vector["wallet"]).len(), 32);
        assert_eq!(bytes(&vector["entropy"]).len(), 32);
        assert_eq!(bytes(&vector["proof"]).len(), 192);
        // The solution solves the givens: the file is not a statement that cannot be proved.
        assert!(sudoku_core::check_givens(box_side, &bytes(&vector["givens"])).is_ok());
        for (g, s) in bytes(&vector["givens"])
            .iter()
            .zip(bytes(&vector["solution"]))
        {
            assert!(*g == 0 || *g == s);
        }
    }
}

#[test]
fn the_native_prover_still_gives_every_committed_proof() {
    for vector in read_vectors() {
        let box_side = vector["box_side"].as_u64().unwrap() as u8;
        let proof = native_proof(
            box_side,
            &bytes(&vector["givens"]),
            &bytes(&vector["solution"]),
            bytes(&vector["wallet"]).try_into().unwrap(),
            bytes(&vector["entropy"]).try_into().unwrap(),
        );
        assert_eq!(
            hex(&proof),
            vector["proof"].as_str().unwrap(),
            "{}: the native prover changed, or the vectors are stale",
            vector["name"]
        );
    }
}
