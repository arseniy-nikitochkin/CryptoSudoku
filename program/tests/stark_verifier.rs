//! The program's STARK verifier on the host (spec 15.17, "Tests", "Verifier"): it agrees with
//! Plonky3's own on valid proofs over several boards, wallets and entropies; it refuses a
//! change of one bit in every word, every changed wallet byte and given, every element that
//! is not below `P`, and every wrong length, with the error of the spec's steps.
//!
//! Proofs are made by the native prover. The layout and the steps are those of the spec, not
//! read from the program.
#![allow(
    clippy::assertions_on_constants,
    clippy::useless_conversion,
    clippy::needless_range_loop,
    clippy::unnecessary_cast,
    clippy::manual_is_multiple_of
)]

mod stark_support;

use stark_support::*;
use sudoku_circuit_plonky3::plonky3_accepts;

fn flipped(proof: &[u8], word: usize, bit: u32) -> Vec<u8> {
    let mut copy = proof.to_vec();
    let value = word_at(&copy, word) ^ (1 << bit);
    set_word(&mut copy, word, value);
    copy
}

fn word_at(proof: &[u8], index: usize) -> u32 {
    word(proof, index)
}

#[test]
fn the_parameters_file_is_the_marker_and_the_three_strings_of_the_spec() {
    let file = params_file();
    assert!(file.starts_with(MARKER));
    assert_eq!(file.len(), MARKER.len() + 268 + 364 + 220);
    assert_eq!(params_body().len(), PARAMS_LEN);
}

#[test]
fn the_test_profile_checks_overflow_and_debug_assertions() {
    // The field products of the verifier carry a `debug_assert` and the program's release
    // profile has overflow checks (spec 5.3); these tests need both live.
    assert!(cfg!(debug_assertions));
    let overflow =
        std::panic::catch_unwind(|| std::hint::black_box(u64::MAX) + std::hint::black_box(1));
    assert!(overflow.is_err(), "overflow checks are off");
}

#[test]
fn valid_proofs_are_accepted_and_plonky3_agrees() {
    for (n, case) in cases().iter().enumerate() {
        assert_eq!(verdict_of(case, &case.proof), Ok(()), "case {n}");
        assert!(
            plonky3_accepts(&case.wallet, &case.board.givens, &case.plonky3),
            "case {n}"
        );
        let len = case.proof.len();
        assert!((FIXED_BYTES..=FIXED_BYTES + 32 * MAX_DIGESTS).contains(&len));
        assert_eq!((len - FIXED_BYTES) % 32, 0, "case {n}");
        assert!(len <= 48_660, "case {n}");
    }
    // The cases differ in board, wallet and entropy.
    let wallets: std::collections::HashSet<_> = cases().iter().map(|c| c.wallet).collect();
    let givens: std::collections::HashSet<_> = cases().iter().map(|c| c.board.givens).collect();
    assert_eq!(wallets.len(), cases().len());
    assert!(givens.len() >= 4);
}

#[test]
fn the_proof_of_the_prover_is_accepted() {
    let board = &boards()[0];
    let proof =
        sudoku_circuit_plonky3::prove(&wallet(9), &board.givens, &board.solution, entropy(9))
            .unwrap();
    assert_eq!(verdict(&wallet(9), &board.givens, &proof), Ok(()));
    assert_eq!(
        verdict(&wallet(8), &board.givens, &proof),
        Err(INVALID_PROOF)
    );
}

#[test]
fn every_changed_wallet_byte_is_refused_and_plonky3_refuses_it_too() {
    for case in &cases()[..2] {
        let mut jobs = vec![];
        for byte in 0..32 {
            for bit in [0u8, 7] {
                jobs.push((byte, bit));
            }
        }
        par_each(&jobs, |(byte, bit)| {
            let mut other = case.wallet;
            other[*byte] ^= 1 << bit;
            assert_eq!(
                verdict(&other, &case.board.givens, &case.proof),
                Err(INVALID_PROOF),
                "wallet byte {byte} bit {bit}"
            );
            assert!(!plonky3_accepts(&other, &case.board.givens, &case.plonky3));
        });
    }
}

#[test]
fn every_changed_given_is_refused_and_plonky3_refuses_it_too() {
    for case in &cases()[..3] {
        let mut jobs = vec![];
        for cell in 0..16 {
            for value in [0u8, 1, 2, 3, 4, 5, 255] {
                if value != case.board.givens[cell] {
                    jobs.push((cell, value));
                }
            }
        }
        par_each(&jobs, |(cell, value)| {
            let mut other = case.board.givens;
            other[*cell] = *value;
            assert_eq!(
                verdict(&case.wallet, &other, &case.proof),
                Err(INVALID_PROOF),
                "given {cell} = {value}"
            );
            assert!(!plonky3_accepts(&case.wallet, &other, &case.plonky3));
        });
    }
}

#[test]
fn a_change_of_one_bit_in_every_word_is_refused() {
    let case = first();
    let words = case.proof.len() / 4;
    let all: Vec<usize> = (0..words).collect();
    par_each(&all, |w| {
        let damaged = flipped(&case.proof, *w, (*w % 32) as u32);
        assert_eq!(
            verdict_of(case, &damaged),
            Err(INVALID_PROOF),
            "word {w} of {words}"
        );
    });
}

#[test]
fn every_bit_of_every_word_of_the_fixed_head_is_refused() {
    let case = &cases()[1];
    let jobs: Vec<(usize, u32)> = (0..QUERIES_AT)
        .flat_map(|w| [(w, 0), (w, 15), (w, 30), (w, 31)])
        .collect();
    par_each(&jobs, |(w, bit)| {
        assert_eq!(
            verdict_of(case, &flipped(&case.proof, *w, *bit)),
            Err(INVALID_PROOF),
            "word {w} bit {bit}"
        );
    });
}

#[test]
fn every_digest_is_checked_in_every_word_and_every_bit_region() {
    let case = &cases()[2];
    let digests = digests_of(&case.proof);
    let jobs: Vec<(usize, usize)> = (0..digests)
        .flat_map(|d| (0..8).map(move |w| (d, w)))
        .collect();
    par_each(&jobs, |(d, w)| {
        let damaged = flipped(&case.proof, DIGESTS_AT + 8 * d + w, ((d + w) % 32) as u32);
        assert_eq!(
            verdict_of(case, &damaged),
            Err(INVALID_PROOF),
            "digest {d} word {w}"
        );
    });
}

#[test]
fn the_last_digest_removed_and_one_added_are_length_errors() {
    for case in cases() {
        let mut short = case.proof.clone();
        short.truncate(short.len() - 32);
        assert_eq!(verdict_of(case, &short), Err(INVALID_PROOF_LENGTH));
        let mut long = case.proof.clone();
        long.extend([0x5a; 32]);
        assert_eq!(verdict_of(case, &long), Err(INVALID_PROOF_LENGTH));
        // One more digest of any content is one too many, and so is each of a few.
        long.extend([0xa5; 32]);
        assert_eq!(verdict_of(case, &long), Err(INVALID_PROOF_LENGTH));
    }
}

#[test]
fn a_digest_missing_elsewhere_fails_at_the_root_of_the_tree_that_reads_the_wrong_ones() {
    // Spec 15.17, step 8: the trees go in the order of the layout and each root is compared
    // before the next tree. A digest missing from a tree's block shifts what that tree reads
    // from there on, so its root does not match: `InvalidProof`. In the last tree's block
    // no digest is left for its own last one: a digest is needed and none is left.
    let case = first();
    let drawn = transcript(&case.wallet, &case.board.givens, &case.proof);
    let needed = digests_needed(&drawn.indices);
    let mut first_of_tree = [0usize; 6];
    for t in 1..6 {
        first_of_tree[t] = first_of_tree[t - 1] + needed[t - 1];
    }
    for tree in 0..6 {
        for d in [
            first_of_tree[tree],
            first_of_tree[tree] + needed[tree] / 2,
            first_of_tree[tree] + needed[tree] - 1,
        ] {
            // The last digest of the proof is the case of the spec's own sentence.
            let mut cut = case.proof.clone();
            let at = FIXED_BYTES + 32 * d;
            cut.drain(at..at + 32);
            let expected = if tree == 5 {
                INVALID_PROOF_LENGTH
            } else {
                INVALID_PROOF
            };
            assert_eq!(
                verdict_of(case, &cut),
                Err(expected),
                "tree {tree}, digest {d}"
            );
        }
    }
}

#[test]
fn every_length_that_is_not_a_whole_proof_is_a_length_error() {
    let case = first();
    let good = case.proof.len();
    let lengths = [
        0,
        1,
        3,
        4,
        100,
        FIXED_BYTES - 32,
        FIXED_BYTES - 4,
        FIXED_BYTES - 1,
        // The fixed part alone needs a digest of the first tree.
        FIXED_BYTES,
        FIXED_BYTES + 1,
        FIXED_BYTES + 3,
        FIXED_BYTES + 4,
        FIXED_BYTES + 28,
        FIXED_BYTES + 31,
        FIXED_BYTES + 33,
        FIXED_BYTES + 36,
        good - 1,
        good - 3,
        good - 4,
        good - 28,
        good - 31,
        good - 32,
        good + 1,
        good + 3,
        good + 4,
        good + 28,
        good + 31,
        good + 32,
        good + 33,
    ];
    for length in lengths {
        let mut proof = case.proof.clone();
        proof.resize(length, 0);
        assert_eq!(
            verdict_of(case, &proof),
            Err(INVALID_PROOF_LENGTH),
            "length {length} (proof of {good})"
        );
    }
    // The empty proof, too.
    assert_eq!(verdict_of(case, &[]), Err(INVALID_PROOF_LENGTH));
}

#[test]
fn a_proof_of_the_fixed_length_with_no_digests_fails_on_the_first_digest_it_needs() {
    let case = first();
    let proof = &case.proof[..FIXED_BYTES];
    assert_eq!(FIXED_BYTES, 24_212);
    assert_eq!(verdict_of(case, proof), Err(INVALID_PROOF_LENGTH));
}

#[test]
fn a_proof_that_starts_at_an_odd_address_is_a_length_error_and_an_aligned_one_is_valid() {
    let case = first();
    for offset in 0..4 {
        let verdict = verdict_at(offset, &case.wallet, &case.board.givens, &case.proof);
        if offset == 0 {
            assert_eq!(verdict, Ok(()));
        } else {
            assert_eq!(verdict, Err(INVALID_PROOF_LENGTH), "offset {offset}");
        }
    }
    // A misaligned proof of an invalid length is also a length error.
    let mut cut = case.proof.clone();
    cut.truncate(cut.len() - 4);
    assert_eq!(
        verdict_at(2, &case.wallet, &case.board.givens, &cut),
        Err(INVALID_PROOF_LENGTH)
    );
}

#[test]
fn an_element_that_is_not_below_p_is_refused_in_every_place() {
    let case = first();
    let mut places: Vec<usize> = (OPENED_AT..OPENED_AT + OPENED_WORDS).collect();
    // The final polynomial and the witness.
    places.extend(FINAL_AT..QUERIES_AT);
    // Values of the queries' rows and of the folding rounds, in every query.
    let (rows, siblings) = (row_words(), sibling_words());
    for q in 0..QUERIES {
        for w in rows.iter().chain(&siblings) {
            places.push(QUERIES_AT + q * QUERY_WORDS + w);
        }
    }
    par_each(&places, |at| {
        let value = word(&case.proof, *at);
        // A second way to write the same element, and the limits.
        for bad in [value.wrapping_add(P), P, P + 1, u32::MAX, 0x8000_0000] {
            let mut proof = case.proof.clone();
            set_word(&mut proof, *at, bad);
            assert_eq!(
                verdict_of(case, &proof),
                Err(INVALID_PROOF),
                "word {at} = {bad:#x}"
            );
        }
    });
}

#[test]
fn the_salts_are_hashed_as_they_are_and_a_second_form_of_one_does_not_reach_the_root() {
    let case = first();
    let salts = salt_words();
    let mut jobs = vec![];
    for q in [0usize, 7, 21] {
        for s in &salts {
            jobs.push(QUERIES_AT + q * QUERY_WORDS + s);
        }
    }
    par_each(&jobs, |at| {
        let mut proof = case.proof.clone();
        let value = word(&proof, *at);
        // The salt plus `P` is a second form of the same element, with another hash.
        set_word(&mut proof, *at, value.wrapping_add(P));
        assert_eq!(
            verdict_of(case, &proof),
            Err(INVALID_PROOF),
            "salt word {at}"
        );
    });
}

#[test]
fn challenges_and_positions_follow_the_spec_on_numbers_that_are_not_below_p() {
    // A challenge skips a number whose low 31 bits are not below `P`. The query positions
    // and the grinding number skip nothing, so a verifier that does get about one proof
    // in six wrong (spec 15.17).
    let mut skipped_in_challenges = 0;
    let mut position_above_p = 0;
    let mut tried = 0;
    let mut n = 0u8;
    while (skipped_in_challenges < 2 || position_above_p < 2) && tried < 120 {
        let owned;
        let case = if usize::from(n) < cases().len() {
            &cases()[usize::from(n)]
        } else {
            owned = make_case(n);
            &owned
        };
        let drawn = transcript(&case.wallet, &case.board.givens, &case.proof);
        let above = drawn.numbers.iter().any(|v| (v & 0x7fff_ffff) >= P);
        if drawn.skipped > 0 {
            skipped_in_challenges += 1;
        }
        if above {
            position_above_p += 1;
        }
        // Whatever the numbers are, the valid proof is accepted.
        assert_eq!(verdict_of(case, &case.proof), Ok(()), "entropy {n}");
        n = n.wrapping_add(1);
        tried += 1;
    }
    assert!(
        skipped_in_challenges >= 2,
        "no proof skipped a challenge number"
    );
    assert!(
        position_above_p >= 2,
        "no proof drew a position from a number above P"
    );
}

#[test]
fn values_at_the_top_of_the_field_reach_every_product_without_overflow() {
    // Every word as large as a canonical word can be. The verifier multiplies these in the
    // constraints, the quotient, the folding and the reduction of the openings; in a debug
    // build a product over 64 bits panics. The answer is a plain refusal.
    let case = first();
    let regions: [(usize, usize); 6] = [
        (OPENED_AT, OPENED_WORDS),
        (FINAL_AT, 5),
        (FOLD_ROOTS_AT, 24),
        (0, 24),
        (QUERIES_AT, QUERIES * QUERY_WORDS),
        (OPENED_AT + 8, 16),
    ];
    for (at, len) in regions {
        let mut proof = case.proof.clone();
        for w in at..at + len {
            set_word(&mut proof, w, P - 1);
        }
        assert_eq!(
            verdict_of(case, &proof),
            Err(INVALID_PROOF),
            "region at {at}"
        );
    }
    // All of the opened values, the final polynomial and every value of every query at once.
    let mut proof = case.proof.clone();
    let values = (OPENED_AT..OPENED_AT + OPENED_WORDS).chain(FINAL_AT..FINAL_AT + 4);
    for w in values {
        set_word(&mut proof, w, P - 1);
    }
    for q in 0..QUERIES {
        for w in row_words().into_iter().chain(sibling_words()) {
            set_word(&mut proof, QUERIES_AT + q * QUERY_WORDS + w, P - 1);
        }
    }
    assert_eq!(verdict_of(case, &proof), Err(INVALID_PROOF));
    // Zero everywhere is refused too, and nothing divides by it.
    assert_eq!(
        verdict_of(case, &vec![0; case.proof.len()]),
        Err(INVALID_PROOF)
    );
}

#[test]
fn a_wrong_parameters_file_is_an_invalid_verifying_key() {
    let case = first();
    let body = params_body();
    let mut longer = body.to_vec();
    longer.push(0);
    let lengths: [&[u8]; 6] = [
        &[],
        &body[..1],
        &body[..PARAMS_LEN - 1],
        &longer,
        params_file(),
        &body[1..],
    ];
    for (i, file) in lengths.iter().enumerate() {
        assert_eq!(
            verdict_with(file, &case.wallet, &case.board.givens, &case.proof),
            Err(INVALID_VERIFYING_KEY),
            "file {i}"
        );
    }
    // The parameters come before the proof's length: a too short proof changes nothing.
    assert_eq!(
        verdict_with(&body[1..], &case.wallet, &case.board.givens, &[]),
        Err(INVALID_VERIFYING_KEY)
    );
}

#[test]
fn a_parameters_file_with_another_content_of_the_right_length_is_an_invalid_proof() {
    // The file's content fixes the transcript: another byte changes every challenge.
    let case = first();
    for at in [0, 267, 268, 631, 632, 851] {
        let mut file = params_body().to_vec();
        file[at] ^= 1;
        assert_eq!(
            verdict_with(&file, &case.wallet, &case.board.givens, &case.proof),
            Err(INVALID_PROOF),
            "byte {at}"
        );
    }
}

#[test]
fn the_length_check_comes_before_the_check_of_the_elements() {
    // A proof that is too short and has elements that are not below P: the length error.
    let case = first();
    let mut proof = case.proof[..FIXED_BYTES - 4].to_vec();
    for w in OPENED_AT..OPENED_AT + OPENED_WORDS {
        set_word(&mut proof, w, u32::MAX);
    }
    assert_eq!(verdict_of(case, &proof), Err(INVALID_PROOF_LENGTH));
    // With a whole number of digests, the elements are what fails.
    let mut proof = case.proof.clone();
    set_word(&mut proof, OPENED_AT, u32::MAX);
    assert_eq!(verdict_of(case, &proof), Err(INVALID_PROOF));
}

/// Queries that open one leaf of a tree with this shift: the later ones, in the order the
/// verifier takes them (ascending position, then query number).
fn repeated(indices: &[u32; 22], shift: usize) -> Vec<usize> {
    let mut order: Vec<usize> = (0..22).collect();
    order.sort_by_key(|q| (indices[*q], *q));
    let mut later = vec![];
    for pair in order.windows(2) {
        if indices[pair[0]] >> shift == indices[pair[1]] >> shift {
            later.push(pair[1]);
        }
    }
    later
}

#[test]
fn two_queries_of_one_leaf_must_open_the_same_data_in_each_of_the_three_folding_trees() {
    // Spec 15.17, step 8. Changing the salt of the later query of a pair leaves the folding
    // alone and changes only that query's leaf: only the comparison of the two leaves sees it.
    let case = &cases()[0];
    let drawn = transcript(&case.wallet, &case.board.givens, &case.proof);
    for (shift, salt_at) in [(3, 200usize), (6, 236), (7, 248)] {
        let later = repeated(&drawn.indices, shift);
        assert!(!later.is_empty(), "no query shares a leaf at shift {shift}");
        for q in later {
            let at = QUERIES_AT + q * QUERY_WORDS + salt_at;
            let mut proof = case.proof.clone();
            let w = word(&proof, at);
            set_word(&mut proof, at, w ^ 1);
            assert_eq!(
                verdict_of(case, &proof),
                Err(INVALID_PROOF),
                "shift {shift} query {q}"
            );
        }
    }
}

#[test]
fn a_proof_that_repeats_a_query_position_is_accepted_and_its_copies_must_agree() {
    // About one proof in thirty repeats a position in the trees of the opened rows. Search
    // the entropies for one, so that the comparison of two queries of one leaf is reached
    // there too (shift 0).
    let mut found = None;
    for n in 0..=255u8 {
        let case = make_case(n.wrapping_add(100));
        let drawn = transcript(&case.wallet, &case.board.givens, &case.proof);
        if !repeated(&drawn.indices, 0).is_empty() {
            found = Some((case, drawn));
            break;
        }
    }
    let (case, drawn) = found.expect("no entropy repeats a position in 256 proofs");
    assert_eq!(verdict_of(&case, &case.proof), Ok(()));
    // Each of the three opened trees: the salt of the later copy, in its row.
    for salt_at in [8usize, 36, 52] {
        for q in repeated(&drawn.indices, 0) {
            let at = QUERIES_AT + q * QUERY_WORDS + salt_at;
            let mut proof = case.proof.clone();
            let w = word(&proof, at);
            set_word(&mut proof, at, w ^ 1);
            assert_eq!(
                verdict_of(&case, &proof),
                Err(INVALID_PROOF),
                "salt {salt_at} query {q}"
            );
        }
    }
}

#[test]
fn every_value_word_of_every_query_at_u32_max_is_refused_through_the_opening_reduction() {
    // Spec 15.17, "Compute": field products stay below 2^64 because the values are reduced
    // before they are multiplied, also those read before their canonical check. Here every
    // value word of every row of every query is 0xffffffff at once, so the sums of four
    // products would overflow 64 bits in a debug build without the reduction. The proof
    // passes steps 2 to 5 and the opening reduction of step 6 is the step that refuses it.
    let case = first();
    let mut proof = case.proof.clone();
    for q in 0..QUERIES {
        for w in row_words() {
            set_word(&mut proof, QUERIES_AT + q * QUERY_WORDS + w, u32::MAX);
        }
    }
    let (result, calls) = plonk_hash_recording::verify_stark_recording(
        params_body(),
        &case.wallet,
        &case.board.givens,
        &proof,
    );
    assert_eq!(result, Err(INVALID_PROOF));
    // The whole transcript was taken and no tree: the refusal is in steps 6 and 7.
    let drawn = transcript(&case.wallet, &case.board.givens, &proof);
    assert_eq!(calls.len(), drawn.preimages.len());
    // The same with the sibling values of the folding rounds, and with all of them together.
    let mut all = proof.clone();
    for q in 0..QUERIES {
        for w in sibling_words() {
            set_word(&mut all, QUERIES_AT + q * QUERY_WORDS + w, u32::MAX);
        }
    }
    assert_eq!(verdict_of(case, &all), Err(INVALID_PROOF));
}
