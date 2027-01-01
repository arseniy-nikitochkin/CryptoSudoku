//! The bytes of the proof (spec 15.17, "Proof"): 32-bit little-endian words, elements in
//! the form `a * 2^32 mod P`, with the positions and lengths of the spec's table. The
//! expected positions are the spec's numbers; the values are read from Plonky3's proof.

mod common;

use common::*;
use p3_field::{BasedVectorSpace, PrimeField32};
use std::sync::OnceLock;
use sudoku_circuit_plonky3::{layout::proof_bytes, prove, prove_unchecked};

fn fixture() -> &'static (sudoku_circuit_plonky3::config::Proof, Vec<u8>) {
    static F: OnceLock<(sudoku_circuit_plonky3::config::Proof, Vec<u8>)> = OnceLock::new();
    F.get_or_init(|| {
        let p = prove_unchecked(&wallet(1), &givens_of(&BASE, 0x5a5a), &BASE, [4; 32]).unwrap();
        let bytes = proof_bytes(&p);
        (p, bytes)
    })
}

fn word(bytes: &[u8], i: usize) -> u32 {
    u32::from_le_bytes(bytes[4 * i..4 * i + 4].try_into().unwrap())
}

fn digest_words(d: &[u8; 32]) -> Vec<u32> {
    d.chunks(4)
        .map(|c| u32::from_le_bytes(c.try_into().unwrap()))
        .collect()
}

fn ext_words(values: &[sudoku_circuit_plonky3::config::Challenge]) -> Vec<u32> {
    values
        .iter()
        .flat_map(|v| {
            let c: &[sudoku_circuit_plonky3::air::Val] = v.as_basis_coefficients_slice();
            c.iter().map(|c| c.to_unique_u32()).collect::<Vec<_>>()
        })
        .collect()
}

#[test]
fn the_head_of_the_proof_is_the_roots_the_values_at_zeta_and_the_folding_data() {
    let (proof, bytes) = fixture();
    let words: Vec<u32> = (0..bytes.len() / 4).map(|i| word(bytes, i)).collect();
    // 3 x 8: the roots of the trace, the quotient and the random polynomial.
    let c = &proof.commitments;
    assert_eq!(words[0..8], digest_words(&c.trace.roots()[0])[..]);
    assert_eq!(
        words[8..16],
        digest_words(&c.quotient_chunks.roots()[0])[..]
    );
    assert_eq!(
        words[16..24],
        digest_words(&c.random.as_ref().unwrap().roots()[0])[..]
    );
    // 368 words: 4 + 4 of the random polynomial, 16 + 4 of the trace, 4 + 4 of each chunk.
    let o = &proof.opened_values;
    assert_eq!(
        words[24..24 + 16],
        ext_words(o.random.as_ref().unwrap())[..]
    );
    assert_eq!(words[24 + 32..24 + 32 + 64], ext_words(&o.trace_local)[..]);
    assert_eq!(o.quotient_chunks.len(), 8);
    for (k, chunk) in o.quotient_chunks.iter().enumerate() {
        let at = 24 + 4 * (28 + 8 * k);
        assert_eq!(words[at..at + 16], ext_words(chunk)[..], "chunk {k}");
    }
    // Everything is canonical, and the prime is the KoalaBear one.
    assert!(words[24..24 + 368].iter().all(|w| *w < 0x7f00_0001));
    // 3 x 8 roots of the folding rounds, 4 words of the final polynomial, 1 of witness.
    let fri = &proof.opening_proof.1;
    assert_eq!(fri.commit_phase_commits.len(), 3);
    for (r, root) in fri.commit_phase_commits.iter().enumerate() {
        assert_eq!(
            words[392 + 8 * r..400 + 8 * r],
            digest_words(&root.roots()[0])[..]
        );
    }
    assert_eq!(words[416..420], ext_words(&fri.final_poly)[..]);
    assert_eq!(fri.final_poly.len(), 1);
    assert_eq!(words[420], fri.query_pow_witness.to_unique_u32());
}

#[test]
fn each_query_has_256_words_in_the_order_of_the_table() {
    let (proof, bytes) = fixture();
    let fri = &proof.opening_proof.1;
    for q in 0..22 {
        let at = 421 + 256 * q;
        let w = |from: usize, len: usize| -> Vec<u32> {
            (at + from..at + from + len)
                .map(|i| word(bytes, i))
                .collect()
        };
        let base = |v: &[sudoku_circuit_plonky3::air::Val]| -> Vec<u32> {
            v.iter().map(|x| x.to_unique_u32()).collect()
        };
        let salt = |s: &[sudoku_circuit_plonky3::air::Val]| base(s);
        let trees = &fri.input_openings;
        // Random polynomial: 8 + 8 of salt. Trace: 20 + 8. Quotient: 8 chunks of 8 + 8.
        assert_eq!(w(0, 8), base(&trees[0].opened_values[q][0]));
        assert_eq!(w(8, 8), salt(&trees[0].opening_proof.0[q][0]));
        assert_eq!(w(16, 20), base(&trees[1].opened_values[q][0]));
        assert_eq!(w(36, 8), salt(&trees[1].opening_proof.0[q][0]));
        for k in 0..8 {
            assert_eq!(
                w(44 + 16 * k, 8),
                base(&trees[2].opened_values[q][k]),
                "chunk {k}"
            );
            assert_eq!(
                w(52 + 16 * k, 8),
                salt(&trees[2].opening_proof.0[q][k]),
                "salt {k}"
            );
        }
        // Folding rounds: 28, 28 and 4 values, then 8 of salt each.
        let rounds = &fri.commit_phase_openings;
        for (r, (from, len)) in [(172usize, 28usize), (208, 28), (244, 4)]
            .into_iter()
            .enumerate()
        {
            assert_eq!(
                w(from, len),
                ext_words(&rounds[r].sibling_values[q]),
                "round {r}"
            );
            assert_eq!(
                w(from + len, 8),
                salt(&rounds[r].opening_proof.0[q][0]),
                "round {r} salt"
            );
        }
    }
}

#[test]
fn the_length_is_24212_bytes_plus_whole_digests_and_at_most_48660() {
    let mut lengths = vec![];
    for n in 0..8u8 {
        let bytes = prove(&wallet(n), &givens_of(&BASE, 0x0ff0), &BASE, [n; 32]).unwrap();
        assert!(bytes.len() >= 24_212, "{}", bytes.len());
        assert_eq!((bytes.len() - 24_212) % 32, 0);
        assert!(bytes.len() - 24_212 <= 764 * 32);
        assert!(bytes.len() <= 48_660);
        lengths.push(bytes.len());
    }
    // The digests vary with the queries: the lengths are not all equal.
    assert!(lengths.iter().any(|l| *l != lengths[0]));
    // The fixed part is 6053 words of 4 bytes.
    assert_eq!(24_212, 4 * (24 + 368 + 24 + 4 + 1 + 22 * 256));
}
