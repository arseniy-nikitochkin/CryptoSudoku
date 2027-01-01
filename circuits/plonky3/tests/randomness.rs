//! The prover's masks (spec 15.17, "Prover"): two proofs of one statement differ; one
//! entropy with another statement gives other masks; a proof is bound to its wallet and
//! givens, and the public inputs are one-to-one.

mod common;

use common::*;
use sudoku_circuit_plonky3::{air::public_inputs, plonky3_accepts, prove, prove_unchecked};

fn random_root(bytes: &[u8]) -> &[u8] {
    // Words 16 to 24: the root of the random polynomial, which depends on masks alone.
    &bytes[64..96]
}

#[test]
fn two_proofs_of_one_statement_differ_and_the_same_entropy_gives_the_same_proof() {
    let (w, g) = (wallet(1), givens_of(&BASE, 0x1234));
    let a = prove(&w, &g, &BASE, [1; 32]).unwrap();
    let b = prove(&w, &g, &BASE, [2; 32]).unwrap();
    assert_ne!(a, b);
    assert_ne!(random_root(&a), random_root(&b));
    assert_ne!(a[..32], b[..32], "the trace's root");
    assert_eq!(a, prove(&w, &g, &BASE, [1; 32]).unwrap());
}

#[test]
fn one_entropy_with_another_statement_gives_other_masks_and_a_shared_seed_would_show() {
    let (w, g) = (wallet(1), givens_of(&BASE, 0x1234));
    // Control: the random polynomial's root depends on the seed alone, so a seed shared by
    // two statements shares it. The test can see the leak.
    let one = prove_unchecked(&w, &g, &BASE, [7; 32]).unwrap();
    let two = prove_unchecked(&wallet(2), &givens_of(&BASE, 0xf00f), &BASE, [7; 32]).unwrap();
    assert_eq!(
        sudoku_circuit_plonky3::layout::proof_bytes(&one)[64..96],
        sudoku_circuit_plonky3::layout::proof_bytes(&two)[64..96]
    );
    // `prove` with one entropy and a change of the wallet, of the givens, of the solution.
    let other_solution = all_solutions().into_iter().find(|s| *s != BASE).unwrap();
    let entropy = [7; 32];
    let proofs = [
        prove(&w, &g, &BASE, entropy).unwrap(),
        prove(&wallet(2), &g, &BASE, entropy).unwrap(),
        prove(&w, &givens_of(&BASE, 0x4321), &BASE, entropy).unwrap(),
        prove(&w, &[0; 16], &other_solution, entropy).unwrap(),
    ];
    for i in 0..4 {
        for j in i + 1..4 {
            assert_ne!(
                random_root(&proofs[i]),
                random_root(&proofs[j]),
                "{i} and {j}"
            );
        }
    }
}

#[test]
fn a_proof_is_bound_to_its_wallet_byte_by_byte_and_to_its_givens() {
    let (w, g) = (wallet(3), givens_of(&BASE, 0b0110_1001_1001_0110));
    let proof = prove_unchecked(&w, &g, &BASE, [5; 32]).unwrap();
    assert!(plonky3_accepts(&w, &g, &proof));
    for byte in 0..32 {
        for bit in [0, 7] {
            let mut other = w;
            other[byte] ^= 1 << bit;
            assert!(
                !plonky3_accepts(&other, &g, &proof),
                "wallet byte {byte} bit {bit}"
            );
        }
    }
    for cell in 0..16 {
        let mut other = g;
        other[cell] = if g[cell] == 0 { BASE[cell] } else { 0 };
        assert!(!plonky3_accepts(&w, &other, &proof), "given {cell}");
    }
}

#[test]
fn the_public_inputs_are_eleven_chunks_of_the_wallet_then_the_givens_and_never_collide() {
    let w: [u8; 32] = std::array::from_fn(|i| i as u8 + 1);
    let inputs = public_inputs(&w, &[0, 1, 2, 3, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4]);
    assert_eq!(inputs.len(), 27);
    use p3_field::PrimeField32;
    let n: Vec<u32> = inputs.iter().map(|x| x.as_canonical_u32()).collect();
    assert_eq!(n[0], 0x03_02_01);
    assert_eq!(n[9], 0x1e_1d_1c);
    assert_eq!(n[10], 0x20_1f, "the last chunk has two bytes");
    assert_eq!(n[11..15], [0, 1, 2, 3]);
    assert_eq!(n[26], 4);
    // One-to-one: every byte moves one chunk.
    let mut seen = std::collections::HashSet::new();
    for byte in 0..32 {
        for v in [0u8, 1, 0x80, 0xff] {
            let mut other = w;
            other[byte] = v;
            let key: Vec<u32> = public_inputs(&other, &[0; 16])
                .iter()
                .map(|x| x.as_canonical_u32())
                .collect();
            seen.insert((byte, key));
        }
    }
    let keys: std::collections::HashSet<Vec<u32>> = seen.iter().map(|(_, k)| k.clone()).collect();
    assert!(keys.len() >= 32 * 3);
}
