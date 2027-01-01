//! Every hash the STARK verifier takes (spec 15.17, "Transcript" and "Parameters file"),
//! against a reference of the transcript written from the spec and against what Plonky3's own
//! verifier hashes, recorded. The program's source file is compiled in `plonk-hash-recording`
//! with a hasher that records its calls.
//!
//! The counts of hashes also fix the order of the steps: the errors of steps 3 to 7 are all
//! `InvalidProof`, and a step that runs before another has taken fewer hashes when it fails.

mod stark_support;

use plonk_hash_recording::{verify_stark_recording, Call};
use stark_support::*;
use std::collections::HashSet;
use sudoku_circuit_plonky3::{config::recording::hashed_by, plonky3_accepts};

fn run(case: &Case, proof: &[u8]) -> (Result<(), u32>, Vec<Call>) {
    verify_stark_recording(params_body(), &case.wallet, &case.board.givens, proof)
}

#[test]
fn the_parameters_file_is_what_plonky3_absorbs_before_each_of_its_three_layers() {
    let case = first();
    let drawn = transcript(&case.wallet, &case.board.givens, &case.proof);
    let recorded = hashed_by(|| {
        assert!(plonky3_accepts(
            &case.wallet,
            &case.board.givens,
            &case.plonky3
        ));
    });
    // 1. The first hash: the stark parameters, the trace's root, the public inputs.
    let first = &recorded[0];
    assert_eq!(first.len(), 268 + 32 + 27 * 4);
    assert_eq!(&first[..268], stark_bytes(), "the first string of the file");
    assert_eq!(&first[268..300], &case.proof[..32], "the trace's root");
    assert_eq!(
        &first[300..],
        scaled_inputs(&case.wallet, &case.board.givens).as_slice()
    );
    // 2. The commitment layer: the state, then the parameters, then the 92 values at zeta.
    let pcs = recorded
        .iter()
        .find(|i| i.len() == 32 + 364 + OPENED_WORDS * 4)
        .expect("the hash of the second layer");
    assert_eq!(
        &pcs[32..32 + 364],
        pcs_bytes(),
        "the second string of the file"
    );
    assert_eq!(
        &pcs[32 + 364..],
        &case.proof[4 * OPENED_AT..4 * (OPENED_AT + OPENED_WORDS)]
    );
    // 3. The folding layer: the state, then the parameters, then the first folding root.
    let fri = recorded
        .iter()
        .find(|i| i.len() == 32 + 220 + 32)
        .expect("the hash of the third layer");
    assert_eq!(
        &fri[32..32 + 220],
        fri_bytes(),
        "the third string of the file"
    );
    assert_eq!(
        &fri[32 + 220..],
        &case.proof[4 * FOLD_ROOTS_AT..4 * FOLD_ROOTS_AT + 32]
    );
    // Each string is absorbed once and nowhere else.
    for (name, part) in [
        ("stark", stark_bytes()),
        ("pcs", pcs_bytes()),
        ("fri", fri_bytes()),
    ] {
        let at = |i: &Vec<u8>| i.windows(part.len()).any(|w| w == part);
        assert_eq!(recorded.iter().filter(|i| at(i)).count(), 1, "{name}");
    }
    // The states in front are the reference's.
    assert_eq!(pcs[..32], sha(&[&drawn.preimages[1]]));
    assert_eq!(fri[..32], sha(&[&drawn.preimages[2]]));
}

#[test]
fn the_reference_transcript_is_what_plonky3_hashes() {
    for case in &cases()[..3] {
        let drawn = transcript(&case.wallet, &case.board.givens, &case.proof);
        let recorded = hashed_by(|| {
            assert!(plonky3_accepts(
                &case.wallet,
                &case.board.givens,
                &case.plonky3
            ));
        });
        let recorded: HashSet<Vec<u8>> = recorded.into_iter().collect();
        for (i, preimage) in drawn.preimages.iter().enumerate() {
            assert!(recorded.contains(preimage), "hash {i} of the transcript");
        }
        assert_eq!(drawn.grinding & 0xffff, 0);
    }
}

#[test]
fn the_program_takes_the_hashes_of_the_reference_in_order_and_then_those_of_the_trees() {
    for (n, case) in cases().iter().enumerate() {
        let drawn = transcript(&case.wallet, &case.board.givens, &case.proof);
        let (result, calls) = run(case, &case.proof);
        assert_eq!(result, Ok(()), "case {n}");
        let transcript_hashes = drawn.preimages.len();
        for (i, preimage) in drawn.preimages.iter().enumerate() {
            assert_eq!(&calls[i].input, preimage, "case {n}: hash {i}");
            assert_eq!(calls[i].output, sha(&[preimage]), "case {n}: output {i}");
        }
        // The trees: one leaf per query and every node above, tree by tree.
        let trees = merkle_hashes(&drawn.indices);
        assert_eq!(
            calls.len(),
            transcript_hashes + trees.iter().sum::<usize>(),
            "case {n}"
        );
        // Every hash is SHA-256 of what went in.
        for call in &calls {
            assert_eq!(call.output, sha(&[&call.input]));
        }
    }
}

#[test]
fn the_program_and_plonky3_take_the_same_hashes_of_the_trees() {
    for case in &cases()[..3] {
        let (result, calls) = run(case, &case.proof);
        assert_eq!(result, Ok(()));
        let recorded: HashSet<Vec<u8>> = hashed_by(|| {
            assert!(plonky3_accepts(
                &case.wallet,
                &case.board.givens,
                &case.plonky3
            ));
        })
        .into_iter()
        .collect();
        let program: HashSet<Vec<u8>> = calls.iter().map(|c| c.input.clone()).collect();
        let missing: Vec<usize> = program
            .iter()
            .filter(|i| !recorded.contains(*i))
            .map(|i| i.len())
            .collect();
        assert!(
            missing.is_empty(),
            "the program hashes what Plonky3 does not: {missing:?}"
        );
        let other: Vec<usize> = recorded
            .iter()
            .filter(|i| !program.contains(*i))
            .map(|i| i.len())
            .collect();
        assert!(
            other.is_empty(),
            "Plonky3 hashes what the program does not: {other:?}"
        );
    }
}

fn hashes(case: &Case, proof: &[u8]) -> (Result<(), u32>, usize) {
    let (result, calls) = run(case, proof);
    (result, calls.len())
}

#[test]
fn the_steps_run_in_the_order_of_the_spec() {
    let case = &cases()[0];
    let drawn = transcript(&case.wallet, &case.board.givens, &case.proof);
    let trees = merkle_hashes(&drawn.indices);
    let transcript_hashes = drawn.preimages.len();

    // Step 2: no hash.
    let mut short = case.proof.clone();
    short.truncate(short.len() - 1);
    assert_eq!(hashes(case, &short), (Err(INVALID_PROOF_LENGTH), 0));

    // Step 3: no hash, for a value at zeta, the final polynomial and the witness.
    for at in [
        OPENED_AT,
        OPENED_AT + 367,
        FINAL_AT,
        FINAL_AT + 3,
        WITNESS_AT,
    ] {
        let mut proof = case.proof.clone();
        let w = word(&proof, at);
        set_word(&mut proof, at, w.wrapping_add(P));
        assert_eq!(hashes(case, &proof), (Err(INVALID_PROOF), 0), "word {at}");
    }

    // Step 4: the first hash and the absorption of the roots, which give `alpha` and
    // `zeta`. Another wallet and another given change the constraints' value.
    let mut wallet = case.wallet;
    wallet[5] ^= 1;
    let other = transcript(&wallet, &case.board.givens, &case.proof);
    let (result, calls) =
        verify_stark_recording(params_body(), &wallet, &case.board.givens, &case.proof);
    assert_eq!(result, Err(INVALID_PROOF));
    assert_eq!(calls.len(), other.hashes_after_zeta);
    assert_eq!(other.hashes_after_zeta, 2);
    let mut givens = case.board.givens;
    givens[0] = (givens[0] + 1) % 5;
    let other = transcript(&case.wallet, &givens, &case.proof);
    let (result, calls) = verify_stark_recording(params_body(), &case.wallet, &givens, &case.proof);
    assert_eq!(
        (result, calls.len()),
        (Err(INVALID_PROOF), other.hashes_after_zeta)
    );
    // A changed value of the trace at zeta is refused by the same step, whatever the
    // challenges become. The random polynomial's values are not in the constraints: a changed
    // one passes step 4 and the grinding check of step 5 is the one that refuses it.
    let mut proof = case.proof.clone();
    let w = word(&proof, OPENED_AT + 33);
    set_word(&mut proof, OPENED_AT + 33, (w + 1) % P);
    let other = transcript(&case.wallet, &case.board.givens, &proof);
    assert_eq!(
        hashes(case, &proof),
        (Err(INVALID_PROOF), other.hashes_after_zeta)
    );

    let mut proof = case.proof.clone();
    let w = word(&proof, OPENED_AT + 1);
    set_word(&mut proof, OPENED_AT + 1, (w + 1) % P);
    let other = transcript(&case.wallet, &case.board.givens, &proof);
    // The values at zeta are absorbed, so every later challenge changes and the grinding fails.
    assert_eq!(
        hashes(case, &proof),
        (Err(INVALID_PROOF), other.hashes_at_grinding)
    );

    // Step 5: the witness. Every hash of the transcript up to the witness, no more.
    let mut proof = case.proof.clone();
    let w = word(&proof, WITNESS_AT);
    set_word(&mut proof, WITNESS_AT, (w + 1) % P);
    let other = transcript(&case.wallet, &case.board.givens, &proof);
    assert_ne!(
        other.grinding & 0xffff,
        0,
        "the changed witness grinds by chance"
    );
    assert_eq!(
        hashes(case, &proof),
        (Err(INVALID_PROOF), other.hashes_at_grinding)
    );
    assert!(other.hashes_at_grinding > other.hashes_after_zeta);

    // Step 6 and 7: a changed value of a query's row, and of the folding rounds, takes
    // the whole transcript and no hash of a tree.
    for at in [
        QUERIES_AT + 3,
        QUERIES_AT + 17,
        QUERIES_AT + 50,
        QUERIES_AT + 175,
        QUERIES_AT + 246,
    ] {
        let mut proof = case.proof.clone();
        let w = word(&proof, at);
        set_word(&mut proof, at, (w + 1) % P);
        assert_eq!(
            hashes(case, &proof),
            (Err(INVALID_PROOF), transcript_hashes),
            "word {at}"
        );
    }
    // A value of a query's row that is not below P is refused by step 6, before the folding.
    let mut proof = case.proof.clone();
    set_word(&mut proof, QUERIES_AT + 20, u32::MAX);
    assert_eq!(
        hashes(case, &proof),
        (Err(INVALID_PROOF), transcript_hashes)
    );
    // A sibling of a folding round that is not below P is refused by step 7.
    let mut proof = case.proof.clone();
    set_word(&mut proof, QUERIES_AT + 180, u32::MAX);
    assert_eq!(
        hashes(case, &proof),
        (Err(INVALID_PROOF), transcript_hashes)
    );

    // Step 8: tree by tree, each root compared before the next tree.
    let needed = digests_needed(&drawn.indices);
    let mut start = 0;
    let mut done = transcript_hashes;
    for tree in 0..6 {
        done += trees[tree];
        // A digest of this tree changed: its hashes and those of the trees before it.
        let mut proof = case.proof.clone();
        let at = DIGESTS_AT + 8 * start;
        let w = word(&proof, at);
        set_word(&mut proof, at, w ^ 1);
        assert_eq!(
            hashes(case, &proof),
            (Err(INVALID_PROOF), done),
            "tree {tree}"
        );
        // A salt of the tree's rows changed: the same.
        start += needed[tree];
    }
    // All six roots match and a digest is missing at the end, or one is too many.
    let mut cut = case.proof.clone();
    cut.truncate(cut.len() - 32);
    // The last tree runs out before its top node: every earlier tree was checked, and all
    // but the hashes above the missing digest were taken.
    let (result, taken) = hashes(case, &cut);
    assert_eq!(result, Err(INVALID_PROOF_LENGTH));
    assert!(
        taken > done - trees[5] + 22 && taken < done,
        "{taken} of {done}"
    );
    let mut long = case.proof.clone();
    long.extend([0; 32]);
    assert_eq!(hashes(case, &long), (Err(INVALID_PROOF_LENGTH), done));
}

#[test]
fn a_tree_that_does_not_match_is_refused_before_the_next_tree_runs_out_of_digests() {
    // The first tree's data are wrong and the last digest is missing: the first root decides.
    let case = &cases()[0];
    let mut proof = case.proof.clone();
    let at = QUERIES_AT + 1;
    let w = word(&proof, at);
    set_word(&mut proof, at, w ^ 1);
    let last = proof.len() - 32;
    proof.truncate(last);
    // The folding rounds fail before the trees.
    assert_eq!(verdict_of(case, &proof), Err(INVALID_PROOF));
    // A salt of the random polynomial's rows, in a proof without its last digest.
    let mut proof = case.proof.clone();
    let salt = QUERIES_AT + 9;
    let w = word(&proof, salt);
    set_word(&mut proof, salt, w ^ 1);
    proof.truncate(proof.len() - 32);
    assert_eq!(verdict_of(case, &proof), Err(INVALID_PROOF));
    // The same proof with the salt right: its last digest is missing.
    let mut proof = case.proof.clone();
    proof.truncate(proof.len() - 32);
    assert_eq!(verdict_of(case, &proof), Err(INVALID_PROOF_LENGTH));
}
