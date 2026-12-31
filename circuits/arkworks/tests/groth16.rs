//! The prover and the keys (spec 15.6, 15.11, 15.12, 15.13): proofs made with the
//! committed proving keys verify under the committed verifying keys, read here
//! from their documented byte form, for the right statement only.

mod common;

use std::{path::PathBuf, sync::OnceLock};

use ark_bls12_381::{Bls12_381, Fq, Fq2, Fr, G1Affine, G2Affine};
use ark_ec::{short_weierstrass::Affine, short_weierstrass::SWCurveConfig, AffineRepr};
use ark_ff::{BigInteger, One, PrimeField};
use ark_groth16::Groth16;
use ark_serialize::CanonicalDeserialize;
use ark_snark::SNARK;
use common::*;
use sudoku_circuit_arkworks::{
    circuit::{StatementError, SudokuCircuit},
    groth16::{
        one_party_setup, proof_bytes, prove, read_proving_key, verifying_key_bytes, InvalidKey,
        Proof, ProveError, ProvingKey, VerifyingKey, PROOF_LEN,
    },
};

const MARKER: &[u8] = b"sudoku-bounty/insecure-test-setup/v1";

fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn name(box_side: u8) -> String {
    let n = side(box_side);
    format!("{n}x{n}")
}

fn proving_key(box_side: u8) -> &'static ProvingKey {
    static KEYS: [OnceLock<ProvingKey>; 3] = [OnceLock::new(), OnceLock::new(), OnceLock::new()];
    KEYS[usize::from(box_side) - 2].get_or_init(|| {
        let path = crate_dir().join(format!("keys/{}.pk", name(box_side)));
        read_proving_key(&std::fs::read(path).unwrap()).unwrap()
    })
}

fn vk_file(box_side: u8) -> &'static Vec<u8> {
    static FILES: [OnceLock<Vec<u8>>; 3] = [OnceLock::new(), OnceLock::new(), OnceLock::new()];
    FILES[usize::from(box_side) - 2].get_or_init(|| {
        let path = crate_dir().join(format!(
            "../../program/src/admission/proof/keys/{}.vk",
            name(box_side)
        ));
        std::fs::read(path).unwrap()
    })
}

// ------------------------------------------------- the byte form of 15.11, read by hand

/// A base-field element from 48 big-endian bytes, which must be below the prime.
fn fq(bytes: &[u8]) -> Fq {
    assert_eq!(bytes.len(), 48);
    let value = Fq::from_be_bytes_mod_order(bytes);
    assert_eq!(
        value.into_bigint().to_bytes_be(),
        bytes,
        "coordinate not canonical"
    );
    value
}

/// A G1 point from 96 uncompressed bytes: x, then y, each big-endian. No flag may
/// be set, since the point is not at infinity.
fn g1(bytes: &[u8]) -> G1Affine {
    assert_eq!(bytes.len(), 96);
    assert_eq!(bytes[0] & 0xE0, 0, "flag bits set");
    G1Affine::new_unchecked(fq(&bytes[..48]), fq(&bytes[48..]))
}

/// A G2 point from 192 uncompressed bytes: x.c1, x.c0, y.c1, y.c0 (Zcash order).
fn g2(bytes: &[u8]) -> G2Affine {
    assert_eq!(bytes.len(), 192);
    assert_eq!(bytes[0] & 0xE0, 0, "flag bits set");
    let x = Fq2::new(fq(&bytes[48..96]), fq(&bytes[..48]));
    let y = Fq2::new(fq(&bytes[144..192]), fq(&bytes[96..144]));
    G2Affine::new_unchecked(x, y)
}

fn valid_point<P: SWCurveConfig>(point: &Affine<P>) -> bool {
    !point.is_zero() && point.is_on_curve() && point.is_in_correct_subgroup_assuming_on_curve()
}

/// The verifying key of a file, with the three negated points negated back.
fn parse_vk(file: &[u8], inputs: usize) -> VerifyingKey {
    assert!(file.starts_with(MARKER));
    let body = &file[MARKER.len()..];
    assert_eq!(body.len(), 96 + 3 * 192 + 96 * (1 + inputs), "key size");
    let (alpha, rest) = body.split_at(96);
    let (beta, rest) = rest.split_at(192);
    let (gamma, rest) = rest.split_at(192);
    let (delta, rest) = rest.split_at(192);
    VerifyingKey {
        alpha_g1: -g1(alpha),
        beta_g2: g2(beta),
        gamma_g2: -g2(gamma),
        delta_g2: -g2(delta),
        gamma_abc_g1: rest.chunks(96).map(g1).collect(),
    }
}

fn inputs_of(box_side: u8) -> usize {
    [3, 5, 11][usize::from(box_side) - 2]
}

fn vk(box_side: u8) -> VerifyingKey {
    parse_vk(vk_file(box_side), inputs_of(box_side))
}

// ---------------------------------------------------------------- statements

struct Statement {
    box_side: u8,
    wallet: [u8; 32],
    givens: Vec<u8>,
    inputs: Vec<Fr>,
}

/// The vector of the shared file with the asymmetric wallet and every cell given.
/// Its solution is its givens. Its expected inputs come from the file.
fn statement(box_side: u8) -> Statement {
    let v = vectors()
        .into_iter()
        .find(|v| v.box_side == box_side && v.name.ends_with("wallet_asymmetric_givens_full"))
        .expect("a vector");
    Statement {
        box_side,
        wallet: v.wallet,
        givens: v.givens,
        inputs: v
            .public_inputs
            .iter()
            .map(|bytes| Fr::from_be_bytes_mod_order(bytes))
            .collect(),
    }
}

fn circuit(s: &Statement) -> SudokuCircuit {
    SudokuCircuit::new(s.box_side, &s.givens, &s.givens, s.wallet).unwrap()
}

/// A proof, made once per board size and entropy.
fn proof(box_side: u8, second: bool) -> &'static [u8; PROOF_LEN] {
    static PROOFS: [[OnceLock<[u8; PROOF_LEN]>; 2]; 3] = [
        [OnceLock::new(), OnceLock::new()],
        [OnceLock::new(), OnceLock::new()],
        [OnceLock::new(), OnceLock::new()],
    ];
    PROOFS[usize::from(box_side) - 2][usize::from(second)].get_or_init(|| {
        let s = statement(box_side);
        let entropy = [if second { 0xB2 } else { 0xA1 }; 32];
        let made = prove(proving_key(box_side), circuit(&s), entropy).unwrap();
        proof_bytes(&made)
    })
}

/// Whether the proof bytes verify for these inputs under this key. An error of
/// the verifier, as for inputs of the wrong length, is a refusal.
fn verifies(key: &VerifyingKey, inputs: &[Fr], bytes: &[u8]) -> bool {
    let Ok(parsed) = Proof::deserialize_compressed(bytes) else {
        return false;
    };
    Groth16::<Bls12_381>::verify(key, inputs, &parsed).unwrap_or(false)
}

// ---------------------------------------------------------------- keys

#[test]
fn every_verifying_key_starts_with_the_marker_and_has_the_size_of_its_board() {
    for box_side in BOX_SIDES {
        let file = vk_file(box_side);
        assert!(file.starts_with(MARKER), "{}", name(box_side));
        assert_eq!(
            file.len(),
            MARKER.len() + 96 + 3 * 192 + 96 * (1 + inputs_of(box_side)),
            "{}",
            name(box_side)
        );
    }
}

#[test]
fn every_point_of_every_verifying_key_is_on_its_curve_in_its_subgroup_and_not_infinity() {
    for box_side in BOX_SIDES {
        let key = vk(box_side);
        assert!(valid_point(&key.alpha_g1), "alpha");
        assert!(valid_point(&key.beta_g2), "beta");
        assert!(valid_point(&key.gamma_g2), "gamma");
        assert!(valid_point(&key.delta_g2), "delta");
        assert_eq!(key.gamma_abc_g1.len(), 1 + inputs_of(box_side));
        for (i, point) in key.gamma_abc_g1.iter().enumerate() {
            assert!(valid_point(point), "{}: point {i}", name(box_side));
        }
    }
}

#[test]
fn each_verifying_key_belongs_to_its_proving_key() {
    for box_side in BOX_SIDES {
        let from_file = vk(box_side);
        let from_proving = &proving_key(box_side).vk;
        assert_eq!(from_file.alpha_g1, from_proving.alpha_g1);
        assert_eq!(from_file.beta_g2, from_proving.beta_g2);
        assert_eq!(from_file.gamma_g2, from_proving.gamma_g2);
        assert_eq!(from_file.delta_g2, from_proving.delta_g2);
        assert_eq!(from_file.gamma_abc_g1, from_proving.gamma_abc_g1);
        // The converter writes the same bytes as the committed file.
        assert_eq!(
            verifying_key_bytes(box_side, from_proving).unwrap(),
            vk_file(box_side)[MARKER.len()..]
        );
    }
}

#[test]
fn the_three_boards_have_three_different_keys() {
    let files: Vec<&Vec<u8>> = BOX_SIDES.iter().map(|b| vk_file(*b)).collect();
    assert_ne!(files[0], files[1]);
    assert_ne!(files[1], files[2]);
    assert_ne!(files[0], files[2]);
}

#[test]
fn the_smallest_proving_key_passes_the_checked_deserialization() {
    // The checks of the points, which `read_proving_key` leaves out. The files
    // are uncompressed (15.12). The other two sizes are in `key_files.rs`.
    let bytes = std::fs::read(crate_dir().join("keys/4x4.pk")).unwrap();
    assert!(ProvingKey::deserialize_uncompressed(&bytes[..]).is_ok());
}

/// A key with one point replaced, from the 4x4 key.
fn with_point(change: impl Fn(&mut VerifyingKey)) -> Result<Vec<u8>, InvalidKey> {
    let mut key = proving_key(2).vk.clone();
    change(&mut key);
    verifying_key_bytes(2, &key)
}

fn off_curve_g1(point: G1Affine) -> G1Affine {
    let bad = G1Affine::new_unchecked(point.x, point.y + Fq::one());
    assert!(!bad.is_on_curve());
    bad
}

fn off_curve_g2(point: G2Affine) -> G2Affine {
    let bad = G2Affine::new_unchecked(point.x, point.y + Fq2::one());
    assert!(!bad.is_on_curve());
    bad
}

/// A point on the curve and outside the subgroup.
fn outside_g1() -> G1Affine {
    (2u64..)
        .filter_map(|x| G1Affine::get_point_from_x_unchecked(Fq::from(x), true))
        .find(|p| !p.is_in_correct_subgroup_assuming_on_curve())
        .unwrap()
}

fn outside_g2() -> G2Affine {
    (2u64..)
        .filter_map(|x| {
            G2Affine::get_point_from_x_unchecked(Fq2::new(Fq::from(x), Fq::one()), true)
        })
        .find(|p| !p.is_in_correct_subgroup_assuming_on_curve())
        .unwrap()
}

#[test]
fn the_converter_accepts_a_good_key() {
    assert_eq!(with_point(|_| {}).unwrap(), vk_file(2)[MARKER.len()..]);
}

#[test]
fn the_converter_refuses_a_point_at_infinity_wherever_it_is() {
    assert_eq!(
        with_point(|k| k.alpha_g1 = G1Affine::zero()),
        Err(InvalidKey)
    );
    assert_eq!(
        with_point(|k| k.beta_g2 = G2Affine::zero()),
        Err(InvalidKey)
    );
    assert_eq!(
        with_point(|k| k.gamma_g2 = G2Affine::zero()),
        Err(InvalidKey)
    );
    assert_eq!(
        with_point(|k| k.delta_g2 = G2Affine::zero()),
        Err(InvalidKey)
    );
    for i in 0..=inputs_of(2) {
        assert_eq!(
            with_point(|k| k.gamma_abc_g1[i] = G1Affine::zero()),
            Err(InvalidKey),
            "point {i}"
        );
    }
}

#[test]
fn the_converter_refuses_a_point_off_its_curve_wherever_it_is() {
    assert_eq!(
        with_point(|k| k.alpha_g1 = off_curve_g1(k.alpha_g1)),
        Err(InvalidKey)
    );
    assert_eq!(
        with_point(|k| k.beta_g2 = off_curve_g2(k.beta_g2)),
        Err(InvalidKey)
    );
    assert_eq!(
        with_point(|k| k.gamma_g2 = off_curve_g2(k.gamma_g2)),
        Err(InvalidKey)
    );
    assert_eq!(
        with_point(|k| k.delta_g2 = off_curve_g2(k.delta_g2)),
        Err(InvalidKey)
    );
    for i in 0..=inputs_of(2) {
        assert_eq!(
            with_point(|k| k.gamma_abc_g1[i] = off_curve_g1(k.gamma_abc_g1[i])),
            Err(InvalidKey),
            "point {i}"
        );
    }
}

#[test]
fn the_converter_refuses_a_point_outside_its_subgroup_wherever_it_is() {
    let (p1, p2) = (outside_g1(), outside_g2());
    assert_eq!(with_point(|k| k.alpha_g1 = p1), Err(InvalidKey));
    assert_eq!(with_point(|k| k.beta_g2 = p2), Err(InvalidKey));
    assert_eq!(with_point(|k| k.gamma_g2 = p2), Err(InvalidKey));
    assert_eq!(with_point(|k| k.delta_g2 = p2), Err(InvalidKey));
    for i in 0..=inputs_of(2) {
        assert_eq!(
            with_point(|k| k.gamma_abc_g1[i] = p1),
            Err(InvalidKey),
            "point {i}"
        );
    }
}

#[test]
fn the_converter_refuses_a_key_with_one_point_too_few_or_too_many() {
    for box_side in BOX_SIDES {
        let key = &proving_key(box_side).vk;
        assert!(verifying_key_bytes(box_side, key).is_ok());
        let mut fewer = key.clone();
        fewer.gamma_abc_g1.pop();
        assert_eq!(verifying_key_bytes(box_side, &fewer), Err(InvalidKey));
        // The extra point is valid, so only the count can refuse it.
        let mut more = key.clone();
        more.gamma_abc_g1.push(key.gamma_abc_g1[1]);
        assert!(valid_point(more.gamma_abc_g1.last().unwrap()));
        assert_eq!(verifying_key_bytes(box_side, &more), Err(InvalidKey));
        let mut none = key.clone();
        none.gamma_abc_g1.clear();
        assert_eq!(verifying_key_bytes(box_side, &none), Err(InvalidKey));
    }
}

#[test]
fn the_converter_refuses_the_key_of_another_board_size() {
    for key_side in BOX_SIDES {
        for board_side in BOX_SIDES {
            let result = verifying_key_bytes(board_side, &proving_key(key_side).vk);
            if key_side == board_side {
                assert!(result.is_ok());
            } else {
                assert_eq!(
                    result,
                    Err(InvalidKey),
                    "key {key_side}, board {board_side}"
                );
            }
        }
    }
}

#[test]
fn the_converter_refuses_an_unknown_board_side() {
    // A key of the right shape for no board: the count of a known size does not
    // rescue a side the circuit does not support.
    for bad in [0u8, 1, 5, 6, 9, 16, 255] {
        for key_side in BOX_SIDES {
            assert_eq!(
                verifying_key_bytes(bad, &proving_key(key_side).vk),
                Err(InvalidKey),
                "board side {bad}, key {key_side}"
            );
        }
    }
}

// ---------------------------------------------------------------- proofs

#[test]
fn a_proof_is_192_bytes_and_verifies_for_the_statement_of_the_shared_vector() {
    assert_eq!(PROOF_LEN, 192);
    for box_side in BOX_SIDES {
        let s = statement(box_side);
        let bytes = proof(box_side, false);
        assert_eq!(bytes.len(), 192);
        // Compressed: the flag of the first byte of each point is set, and none
        // is at infinity.
        for start in [0, 48, 144] {
            assert_eq!(bytes[start] & 0x80, 0x80, "compression flag at {start}");
            assert_eq!(bytes[start] & 0x40, 0, "infinity flag at {start}");
        }
        // The inputs of the file and the inputs of these tests agree, and the
        // verifying key is the one read by hand.
        assert_eq!(s.inputs, encode(&s.wallet, &s.givens));
        assert!(
            verifies(&vk(box_side), &s.inputs, bytes),
            "{}",
            name(box_side)
        );
        // And under the verifying key of the proving key itself.
        let proving = &proving_key(box_side).vk;
        assert!(verifies(proving, &s.inputs, bytes));
    }
}

#[test]
fn two_proofs_with_different_entropy_differ_and_both_verify() {
    for box_side in BOX_SIDES {
        let s = statement(box_side);
        let (first, second) = (proof(box_side, false), proof(box_side, true));
        assert_ne!(first, second, "{}", name(box_side));
        assert!(verifies(&vk(box_side), &s.inputs, first));
        assert!(verifies(&vk(box_side), &s.inputs, second));
    }
}

#[test]
fn a_proof_does_not_verify_for_another_wallet() {
    for box_side in BOX_SIDES {
        let s = statement(box_side);
        let key = vk(box_side);
        let bytes = proof(box_side, false);
        for index in 0..32 {
            let mut other = s.wallet;
            other[index] ^= 0x01;
            assert!(
                !verifies(&key, &encode(&other, &s.givens), bytes),
                "{}: wallet byte {index}",
                name(box_side)
            );
        }
        for i in 0..32 {
            for j in i + 1..32 {
                if s.wallet[i] == s.wallet[j] {
                    continue;
                }
                let mut other = s.wallet;
                other.swap(i, j);
                assert!(
                    !verifies(&key, &encode(&other, &s.givens), bytes),
                    "swap {i} {j}"
                );
            }
        }
        for other in [[0u8; 32], [0xFF; 32]] {
            assert!(!verifies(&key, &encode(&other, &s.givens), bytes));
        }
    }
}

#[test]
fn a_proof_does_not_verify_for_givens_that_differ_in_one_cell() {
    for box_side in BOX_SIDES {
        let s = statement(box_side);
        let key = vk(box_side);
        let bytes = proof(box_side, false);
        let n = side(box_side) as u8;
        for cell in 0..cells(box_side) {
            for new in [0, s.givens[cell] % n + 1, 0xFF] {
                let mut other = s.givens.clone();
                other[cell] = new;
                assert!(
                    !verifies(&key, &encode(&s.wallet, &other), bytes),
                    "{}: cell {cell} = {new}",
                    name(box_side)
                );
            }
        }
    }
}

#[test]
fn a_proof_does_not_verify_for_another_board() {
    for proof_side in BOX_SIDES {
        let bytes = proof(proof_side, false);
        for key_side in BOX_SIDES {
            if key_side == proof_side {
                continue;
            }
            let key = vk(key_side);
            // The statement of the key's own board, and the inputs of the proof's.
            assert!(!verifies(&key, &statement(key_side).inputs, bytes));
            assert!(!verifies(&key, &statement(proof_side).inputs, bytes));
        }
    }
}

#[test]
fn a_proof_with_a_changed_byte_or_the_wrong_length_does_not_verify() {
    let s = statement(2);
    let key = vk(2);
    let bytes = proof(2, false);
    for index in 0..PROOF_LEN {
        let mut other = *bytes;
        other[index] ^= 0x01;
        assert!(!verifies(&key, &s.inputs, &other), "byte {index}");
    }
    assert!(!verifies(&key, &s.inputs, &bytes[..PROOF_LEN - 1]));
    assert!(!verifies(&key, &s.inputs, &[]));
}

// ---------------------------------------------------------------- prover

#[test]
fn the_prover_refuses_a_wrong_solution_with_a_typed_error() {
    for box_side in BOX_SIDES {
        let count = cells(box_side);
        let n = side(box_side) as u8;
        let mut r = rng(3);
        let grid = random_grid(box_side, &mut r);
        let givens = random_givens(&grid, 40, &mut r);
        let key = proving_key(box_side);
        let refuse = |givens: &[u8], solution: &[u8], what: &str| {
            let circuit = SudokuCircuit::new(box_side, givens, solution, wallet()).unwrap();
            let error = prove(key, circuit, [9; 32]).unwrap_err();
            assert!(
                matches!(error, ProveError::InvalidSolution),
                "{what}: {error:?}"
            );
        };
        let mut changed = grid.clone();
        changed[0] = grid[0] % n + 1;
        refuse(&givens, &changed, "one changed cell");
        let mut swapped = grid.clone();
        swapped.swap(0, 1);
        refuse(&vec![0; count], &swapped, "swapped cells");
        for value in [0, n + 1, 255] {
            let mut other = grid.clone();
            other[count - 1] = value;
            refuse(&vec![0; count], &other, "value out of range");
        }
        let mut repeated = grid.clone();
        let side_len = usize::from(n);
        repeated.copy_within(0..side_len, side_len);
        refuse(&vec![0; count], &repeated, "repeated row");
        let mut contradicting = vec![0; count];
        contradicting[5] = grid[5] % n + 1;
        refuse(&contradicting, &grid, "a given the solution contradicts");
        refuse(&vec![0; count], &vec![0; count], "all zero");
    }
}

#[test]
fn the_prover_refuses_wrong_lengths_and_a_bad_box_side_with_typed_errors() {
    let grid = random_grid(2, &mut rng(1));
    for (givens, solution) in [
        (vec![0u8; 15], grid.clone()),
        (vec![0u8; 17], grid.clone()),
        (vec![0u8; 16], grid[..15].to_vec()),
        (vec![0u8; 16], [grid.clone(), vec![1]].concat()),
        (vec![], vec![]),
        (vec![0u8; 81], vec![1u8; 81]),
    ] {
        assert_eq!(
            SudokuCircuit::new(2, &givens, &solution, wallet()).err(),
            Some(StatementError::WrongLength),
            "{} givens, {} cells",
            givens.len(),
            solution.len()
        );
    }
    for bad in [0u8, 1, 5, 9, 16, 255] {
        assert_eq!(
            SudokuCircuit::new(bad, &grid, &grid, wallet()).err(),
            Some(StatementError::UnsupportedBoard),
            "box side {bad}"
        );
        assert_eq!(
            SudokuCircuit::shape(bad).err(),
            Some(StatementError::UnsupportedBoard)
        );
        assert!(matches!(
            one_party_setup(bad, [0; 32]),
            Err(ProveError::Statement(StatementError::UnsupportedBoard))
        ));
    }
}
