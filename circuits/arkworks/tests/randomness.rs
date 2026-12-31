//! The prover's randomness and its key check (spec 15.12, row 33 of section 6).
//!
//! `r` and `s` of a Groth16 proof must not repeat across statements. With equal
//! `r` and `s`, the proofs of one solution for different wallets differ by a
//! known combination of the proving key's points, so from a few of them anyone
//! can compute a proof for a further wallet. The tests see `r` and `s` through
//! the proofs: `A - alpha - sum(a_query[i] * z[i])` is `r * delta_g1`, and the
//! same in G2 for `s`. The control makes the proofs with arkworks' own prover
//! and a seeded generator, which does repeat them, so the tests are known to be
//! able to see a repeat.

mod common;

use std::sync::OnceLock;

use ark_bls12_381::{Bls12_381, Fr, G1Affine, G1Projective, G2Affine};
use ark_ec::AffineRepr;
use ark_groth16::Groth16;
use ark_snark::SNARK;
use ark_std::rand::{rngs::StdRng, SeedableRng};
use common::*;
use sudoku_circuit_arkworks::{
    circuit::{public_inputs, SudokuCircuit},
    groth16::{
        one_party_setup, proof_bytes, prove, read_proving_key, Proof, ProveError, ProvingKey,
    },
};

fn key(box_side: u8) -> &'static ProvingKey {
    static KEYS: [OnceLock<ProvingKey>; 3] = [OnceLock::new(), OnceLock::new(), OnceLock::new()];
    KEYS[usize::from(box_side) - 2].get_or_init(|| {
        let path = format!(
            "{}/keys/{}x{}.pk",
            env!("CARGO_MANIFEST_DIR"),
            side(box_side),
            side(box_side)
        );
        read_proving_key(&std::fs::read(path).unwrap()).unwrap()
    })
}

/// A statement of the 4x4 board.
#[derive(Clone)]
struct Statement {
    wallet: [u8; 32],
    givens: Vec<u8>,
    solution: Vec<u8>,
}

impl Statement {
    fn circuit(&self) -> SudokuCircuit {
        SudokuCircuit::new(2, &self.givens, &self.solution, self.wallet).unwrap()
    }
    /// The full assignment: the constant, the public inputs, the witness.
    fn assignment(&self) -> Vec<Fr> {
        assignment(2, &self.givens, &self.solution, self.wallet)
    }
}

fn two_grids() -> (Vec<u8>, Vec<u8>) {
    let grids = all_4x4_grids();
    (grids[0].clone(), grids[1].clone())
}

/// The base statement: some givens of a grid, and a wallet.
fn base() -> Statement {
    let (grid, _) = two_grids();
    let givens = random_givens(&grid, 50, &mut rng(5));
    assert!(givens.iter().any(|g| *g != 0) && givens.contains(&0));
    Statement {
        wallet: wallet(),
        givens,
        solution: grid,
    }
}

fn with_wallet(mut s: Statement, byte: usize, xor: u8) -> Statement {
    s.wallet[byte] ^= xor;
    s
}

/// Same wallet and solution, other givens (both consistent with the solution).
fn with_other_givens(mut s: Statement) -> Statement {
    let other: Vec<u8> = s
        .givens
        .iter()
        .zip(&s.solution)
        .map(|(g, v)| if *g == 0 { *v } else { 0 })
        .collect();
    assert_ne!(other, s.givens);
    s.givens = other;
    s
}

/// Same wallet and givens, another solution of them: the givens are empty.
fn two_solutions_of_empty_givens() -> (Statement, Statement) {
    let (a, b) = two_grids();
    let first = Statement {
        wallet: wallet(),
        givens: vec![0; 16],
        solution: a,
    };
    let second = Statement {
        solution: b,
        ..first.clone()
    };
    (first, second)
}

const ENTROPY: [u8; 32] = [0x5A; 32];

type Prover = fn(&Statement, [u8; 32]) -> Proof;

fn ours(s: &Statement, entropy: [u8; 32]) -> Proof {
    prove(key(2), s.circuit(), entropy).unwrap()
}

/// arkworks' prover with the entropy as the seed of its generator: what ours
/// would be if the seed were the entropy alone.
fn control(s: &Statement, entropy: [u8; 32]) -> Proof {
    Groth16::<Bls12_381>::prove(key(2), s.circuit(), &mut StdRng::from_seed(entropy)).unwrap()
}

/// `r * delta_g1` of a proof, which is the same point for equal `r`.
fn r_delta(s: &Statement, proof: &Proof) -> G1Affine {
    let pk = key(2);
    let z = s.assignment();
    assert_eq!(pk.a_query.len(), z.len());
    let mut point = proof.a.into_group() - pk.vk.alpha_g1;
    for (query, value) in pk.a_query.iter().zip(&z) {
        point -= *query * value;
    }
    point.into()
}

/// `s * delta_g2` of a proof.
fn s_delta(s: &Statement, proof: &Proof) -> G2Affine {
    let pk = key(2);
    let z = s.assignment();
    assert_eq!(pk.b_g2_query.len(), z.len());
    let mut point = proof.b.into_group() - pk.vk.beta_g2;
    for (query, value) in pk.b_g2_query.iter().zip(&z) {
        point -= *query * value;
    }
    point.into()
}

/// Whether the two statements' proofs, made by `prover` with one entropy value,
/// share `r`, and whether they share `s`.
fn shares(prover: Prover, a: &Statement, b: &Statement) -> (bool, bool) {
    let (pa, pb) = (prover(a, ENTROPY), prover(b, ENTROPY));
    (
        r_delta(a, &pa) == r_delta(b, &pb),
        s_delta(a, &pa) == s_delta(b, &pb),
    )
}

// ------------------------------------------------------------ the wallet

/// `sum over the wallet's inputs of (w1_i - w2_i) * a_query[1 + i]`.
fn wallet_combination(a: &Statement, b: &Statement) -> G1Projective {
    let (wa, wb) = (
        public_inputs(&a.wallet, &a.givens),
        public_inputs(&b.wallet, &b.givens),
    );
    (0..2).fold(G1Projective::default(), |acc, i| {
        acc + key(2).a_query[1 + i] * (wa[i] - wb[i])
    })
}

fn wallet_relation_holds(prover: Prover, a: &Statement, b: &Statement) -> bool {
    let (pa, pb) = (prover(a, ENTROPY), prover(b, ENTROPY));
    pa.a.into_group() - pb.a == wallet_combination(a, b)
}

#[test]
fn control_one_entropy_for_two_wallets_gives_a_and_a_known_combination_of_the_key() {
    let first = base();
    for (byte, xor) in [(0, 0x01), (31, 0x80), (7, 0xFF)] {
        let second = with_wallet(first.clone(), byte, xor);
        assert_ne!(first.wallet, second.wallet);
        assert!(
            wallet_relation_holds(control, &first, &second),
            "the control must show the leak (byte {byte})"
        );
        assert_eq!(shares(control, &first, &second), (true, true));
    }
}

#[test]
fn one_entropy_for_two_wallets_does_not_give_the_combination() {
    let first = base();
    for (byte, xor) in [(0, 0x01), (31, 0x80), (7, 0xFF)] {
        let second = with_wallet(first.clone(), byte, xor);
        assert!(
            !wallet_relation_holds(ours, &first, &second),
            "the wallets' proofs share r (byte {byte})"
        );
        assert_eq!(shares(ours, &first, &second), (false, false), "byte {byte}");
    }
}

// ---------------------------------------------------- the givens and the solution

#[test]
fn control_one_entropy_for_other_givens_or_another_solution_shares_r_and_s() {
    let first = base();
    assert_eq!(
        shares(control, &first, &with_other_givens(first.clone())),
        (true, true)
    );
    let (a, b) = two_solutions_of_empty_givens();
    assert_eq!(shares(control, &a, &b), (true, true));
}

#[test]
fn one_entropy_for_other_givens_does_not_share_r_or_s() {
    let first = base();
    assert_eq!(
        shares(ours, &first, &with_other_givens(first.clone())),
        (false, false)
    );
}

#[test]
fn one_entropy_for_another_solution_does_not_share_r_or_s() {
    let (a, b) = two_solutions_of_empty_givens();
    assert_ne!(a.solution, b.solution);
    assert_eq!(shares(ours, &a, &b), (false, false));
}

#[test]
fn one_entropy_for_one_change_in_every_part_of_the_statement_gives_distinct_randomness() {
    // Every pair among the statements shares nothing, whichever part differs.
    let first = base();
    let (e1, e2) = two_solutions_of_empty_givens();
    let statements = [
        first.clone(),
        with_wallet(first.clone(), 0, 1),
        with_wallet(first.clone(), 31, 1),
        with_other_givens(first),
        e1,
        e2,
    ];
    for i in 0..statements.len() {
        for j in i + 1..statements.len() {
            assert_eq!(
                shares(ours, &statements[i], &statements[j]),
                (false, false),
                "statements {i} and {j}"
            );
        }
    }
}

// ---------------------------------------------------------- the same inputs

#[test]
fn the_same_entropy_and_statement_give_the_same_proof() {
    let s = base();
    let first = proof_bytes(&ours(&s, ENTROPY));
    assert_eq!(first, proof_bytes(&ours(&s, ENTROPY)));
}

#[test]
fn the_same_statement_with_other_entropy_gives_other_randomness() {
    let s = base();
    let a = ours(&s, ENTROPY);
    for byte in [0usize, 31] {
        let mut entropy = ENTROPY;
        entropy[byte] ^= 1;
        let b = ours(&s, entropy);
        assert_ne!(proof_bytes(&a), proof_bytes(&b));
        assert_ne!(r_delta(&s, &a), r_delta(&s, &b), "r, entropy byte {byte}");
        assert_ne!(s_delta(&s, &a), s_delta(&s, &b), "s, entropy byte {byte}");
    }
}

// ------------------------------------------------------------ the key's size

#[test]
fn the_prover_refuses_a_proving_key_of_another_board_size() {
    for circuit_side in BOX_SIDES {
        let grid = random_grid(circuit_side, &mut rng(4));
        let givens = random_givens(&grid, 40, &mut rng(4));
        for key_side in BOX_SIDES {
            let circuit = SudokuCircuit::new(circuit_side, &givens, &grid, wallet()).unwrap();
            let result = prove(key(key_side), circuit, [7; 32]);
            if circuit_side == key_side {
                assert!(result.is_ok(), "board {circuit_side}");
            } else {
                assert!(
                    matches!(result, Err(ProveError::WrongKey)),
                    "board {circuit_side}, key {key_side}: {:?}",
                    result.map(|_| ())
                );
            }
        }
    }
}

#[test]
fn the_prover_refuses_a_key_with_one_point_too_few_or_too_many() {
    let s = base();
    let mut fewer = key(2).clone();
    fewer.vk.gamma_abc_g1.pop();
    let mut more = key(2).clone();
    more.vk.gamma_abc_g1.push(key(2).vk.gamma_abc_g1[1]);
    for (what, bad) in [("fewer", fewer), ("more", more)] {
        assert!(
            matches!(prove(&bad, s.circuit(), ENTROPY), Err(ProveError::WrongKey)),
            "{what}"
        );
    }
}

#[test]
fn a_key_from_the_setup_of_the_right_size_is_accepted() {
    // The count is what decides, not the committed file.
    let own = one_party_setup(2, [3; 32]).unwrap();
    assert!(prove(&own, base().circuit(), ENTROPY).is_ok());
}
