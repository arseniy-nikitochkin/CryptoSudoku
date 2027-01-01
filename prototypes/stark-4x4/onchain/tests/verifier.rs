//! The verifier of `verifier.rs` on the host: against Plonky3's proofs, damaged proofs, and
//! proofs that break one rule and are honest otherwise.
use p3_uni_stark::{prove, verify as plonky3_verify};
use stark_4x4::config::{config, Proof, RECORD};
use stark_4x4::flat::{flat, PARAMS};
use stark_4x4::{public_inputs, trace, SudokuAir, CELLS, GIVENS, SOLUTION};
use stark_4x4_onchain::verifier::{
    verify, NOT_CANONICAL, WRONG_CONSTRAINTS, WRONG_FOLDING, WRONG_GRINDING, WRONG_LENGTH,
    WRONG_PATH,
};
use std::collections::BTreeMap;

const WALLET: [u8; 32] = [0xfe; 32];
const P: u32 = 0x7f00_0001;
const HEAD: usize = 24 + 4 * 92 + 24 + 4 + 1;
const DIGESTS: usize = HEAD + 22 * 256;

fn proof(wallet: &[u8; 32], solution: &[u8; CELLS], seed: u8) -> Proof {
    let inputs = public_inputs(wallet, &GIVENS);
    let config = config(PARAMS, [seed; 32]);
    prove(
        &config,
        &SudokuAir,
        trace(solution, PARAMS.log_rows),
        &inputs,
    )
    .unwrap_or_else(|e| panic!("{e:?}"))
}

fn plonky3_accepts(wallet: &[u8; 32], proof: &Proof) -> bool {
    let inputs = public_inputs(wallet, &GIVENS);
    plonky3_verify(&config(PARAMS, [0; 32]), &SudokuAir, proof, &inputs).is_ok()
}

/// `SEEDS=write cargo test ...` writes the files; otherwise they are compared.
#[test]
fn the_seeds_are_what_plonky3_absorbs() {
    let proof = proof(&WALLET, &SOLUTION, 1);
    RECORD.set(Some(vec![]));
    assert!(plonky3_accepts(&WALLET, &proof));
    let hashed = RECORD.take().unwrap();
    let words = flat(&proof);
    let bytes = |range: std::ops::Range<usize>| -> Vec<u8> {
        words[range].iter().flat_map(|w| w.to_le_bytes()).collect()
    };
    let cut = |part: &[u8], skip: usize| {
        hashed
            .iter()
            .find_map(|h| {
                let at = h.windows(part.len()).position(|w| w == part)?;
                (at > skip).then(|| h[skip..at].to_vec())
            })
            .unwrap()
    };
    // Before the trace's root, the opened values and the first folding root; the last two come
    // after a digest.
    for (name, seed) in [
        ("stark", cut(&bytes(0..8), 0)),
        ("pcs", cut(&bytes(24..24 + 368), 32)),
        ("fri", cut(&bytes(392..400), 32)),
    ] {
        let file = format!("{}/src/seeds/{name}.bin", env!("CARGO_MANIFEST_DIR"));
        if std::env::var("SEEDS").is_ok_and(|v| v == "write") {
            std::fs::write(&file, &seed).unwrap();
        }
        assert_eq!(std::fs::read(&file).unwrap(), seed, "{name}");
    }
}

#[test]
fn accepts_what_plonky3_accepts() {
    for seed in 0..60 {
        let wallet = [seed ^ 0x5a; 32];
        let proof = proof(&wallet, &SOLUTION, seed);
        assert!(plonky3_accepts(&wallet, &proof));
        assert_eq!(
            verify(&wallet, &GIVENS, &flat(&proof)),
            Ok(()),
            "seed {seed}"
        );
    }
}

#[test]
fn refuses_another_wallet_and_other_givens() {
    let words = flat(&proof(&WALLET, &SOLUTION, 1));
    assert_eq!(verify(&WALLET, &GIVENS, &words), Ok(()));
    for byte in 0..32 {
        let mut other = WALLET;
        other[byte] ^= 1;
        assert!(
            verify(&other, &GIVENS, &words).is_err(),
            "wallet byte {byte}"
        );
    }
    for cell in 0..CELLS {
        let mut other = GIVENS;
        other[cell] = if other[cell] == 0 { SOLUTION[cell] } else { 0 };
        assert!(verify(&WALLET, &other, &words).is_err(), "given {cell}");
    }
}

#[test]
fn refuses_a_change_in_any_word() {
    let words = flat(&proof(&WALLET, &SOLUTION, 1));
    let mut errors = BTreeMap::<u32, usize>::new();
    for at in 0..words.len() {
        let mut damaged = words.clone();
        damaged[at] ^= 1;
        let error = verify(&WALLET, &GIVENS, &damaged).expect_err(&format!("word {at}"));
        *errors.entry(error).or_default() += 1;
    }
    println!("{} words, errors {errors:?}", words.len());
    for error in [WRONG_CONSTRAINTS, WRONG_FOLDING, WRONG_GRINDING, WRONG_PATH] {
        assert!(errors.contains_key(&error), "no damage gives error {error}");
    }
}

#[test]
fn refuses_a_value_plus_the_prime() {
    let words = flat(&proof(&WALLET, &SOLUTION, 1));
    let mut tried = 0;
    let salt = |at: usize| {
        let in_query = (at - HEAD) % 256;
        match in_query {
            0..16 => in_query >= 8,
            16..44 => in_query >= 36,
            44..172 => (in_query - 44) % 16 >= 8,
            172..244 => (in_query - 172) % 36 >= 28,
            _ => in_query >= 248,
        }
    };
    let values = (24..392)
        .chain(416..HEAD)
        .chain((HEAD..DIGESTS).filter(|at| !salt(*at)));
    for at in values {
        let mut changed = words.clone();
        changed[at] += P;
        assert_eq!(
            verify(&WALLET, &GIVENS, &changed),
            Err(NOT_CANONICAL),
            "word {at}"
        );
        tried += 1;
    }
    // 92 opened values, the final polynomial and the witness; per query 92 base values and 15
    // extension siblings.
    assert_eq!(tried, 4 * 92 + 5 + 22 * (92 + 4 * 15));
}

#[test]
fn refuses_a_wrong_length() {
    let words = flat(&proof(&WALLET, &SOLUTION, 1));
    for length in [
        0,
        HEAD,
        DIGESTS - 1,
        DIGESTS,
        words.len() - 8,
        words.len() - 1,
    ] {
        let error = verify(&WALLET, &GIVENS, &words[..length]);
        assert_eq!(error, Err(WRONG_LENGTH), "{length} words");
    }
    for extra in [1, 8] {
        let longer = [&words[..], &vec![0; extra]].concat();
        assert_eq!(
            verify(&WALLET, &GIVENS, &longer),
            Err(WRONG_LENGTH),
            "{extra} more"
        );
    }
}

/// A release build's prover does not check its witness, so everything in these proofs is honest
/// but the quotient, which is not a polynomial of the degree it should have.
#[test]
#[cfg(not(debug_assertions))]
fn refuses_a_proof_of_a_wrong_solution() {
    for cell in 0..CELLS {
        let mut wrong = SOLUTION;
        wrong[cell] = wrong[cell] % 4 + 1;
        let proof = proof(&WALLET, &wrong, 1);
        assert!(!plonky3_accepts(&WALLET, &proof), "cell {cell}");
        let result = verify(&WALLET, &GIVENS, &flat(&proof));
        assert_eq!(result, Err(WRONG_CONSTRAINTS), "cell {cell}");
    }
}
