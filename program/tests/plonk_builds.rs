//! The two builds of spec 10 and the keys of the PLONK scheme in them (spec
//! 15.6 and 15.16, threat model row 38): the default build contains neither
//! marker nor any point of a PLONK key and verifies no scheme; the build with
//! `devnet-test-keys` contains the marker of an unaudited verifier and both
//! keys. The keys are checked as the spec says: every point on its curve and in
//! its subgroup, none at infinity except a `Q` point, the scalars of the domain
//! consistent with each other.

mod common;

use ark_bls12_381::Fr;
use ark_ff::{Field, One, Zero};
use common::code::*;
use common::plonk::*;
use common::proof::*;
use common::token::*;
use common::*;

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    assert!(!needle.is_empty());
    haystack.windows(needle.len()).any(|w| w == needle)
}

/// The eight G1 points and the secret of a key, as the file has them.
fn key_points(box_side: u8) -> Vec<Vec<u8>> {
    let key = key_bytes(box_side);
    let mut out: Vec<Vec<u8>> = (0..8).map(|i| key[96 * i..96 * (i + 1)].to_vec()).collect();
    out.push(key[8 * 96..8 * 96 + 192].to_vec());
    out
}

fn is_infinity(point: &[u8]) -> bool {
    point[0] & 0x40 != 0
}

#[test]
fn the_key_files_are_the_unaudited_marker_and_the_bytes_of_the_key() {
    for box_side in [2u8, 3] {
        let file = key_file(box_side);
        assert!(file.starts_with(UNAUDITED_MARKER), "{box_side}");
        assert_eq!(file.len(), UNAUDITED_MARKER.len() + KEY_LEN, "{box_side}");
        assert!(
            !file.starts_with(MARKER),
            "the marker of a one-party setup is not the one of this scheme"
        );
    }
}

#[test]
fn the_default_build_has_neither_marker_nor_any_point_of_a_plonk_key() {
    let elf = elf();
    assert!(
        !contains(&elf, UNAUDITED_MARKER),
        "the unaudited marker is in the default build"
    );
    assert!(!contains(&elf, b"unaudited-verifier"));
    assert!(
        !contains(&elf, MARKER),
        "the one-party marker is in the default build"
    );
    for box_side in [2u8, 3] {
        assert!(
            !contains(&elf, &key_file(box_side)),
            "the whole {box_side} key is in the default build"
        );
        for (i, point) in key_points(box_side).iter().enumerate() {
            if is_infinity(point) {
                continue;
            }
            assert!(
                !contains(&elf, point),
                "point {i} of the box side {box_side} key is in the default build"
            );
            assert!(
                !contains(&elf, &point[..48]),
                "the x of point {i} of the box side {box_side} key is in the default build"
            );
        }
    }
}

#[test]
fn the_devnet_build_has_the_unaudited_marker_and_both_keys() {
    let elf = elf_devnet();
    assert!(contains(&elf, UNAUDITED_MARKER), "the marker is missing");
    for box_side in [2u8, 3] {
        assert!(
            contains(&elf, &key_file(box_side)),
            "the box side {box_side} key file, marker included, is not in the devnet build"
        );
        for (i, point) in key_points(box_side).iter().enumerate() {
            if is_infinity(point) {
                continue;
            }
            assert!(
                contains(&elf, point),
                "point {i} of the box side {box_side} key"
            );
        }
    }
}

#[test]
fn the_default_build_verifies_no_plonk_proof_for_submit_proof_sol_or_token() {
    for box_side in [2u8, 3] {
        let v = vector("valid", box_side);
        let mut fx = ProofFx::new(2).with_box(box_side);
        fx.solver = v.wallet.into();
        fx.bounty.scheme = PLONK_SCHEME;
        let res = fx.submit_case(&v.proof).run(&mollusk_at(NOW + 10));
        assert_custom(&res, UNSUPPORTED_SCHEME);
    }
    for kind in ACCEPTED {
        let v = vector("valid", 2);
        let mut fx = ProofTokFx::new(kind, 2);
        fx.tok.solver = v.wallet.into();
        fx.tok.bounty.scheme = PLONK_SCHEME;
        let res = fx
            .submit_case(&v.proof, 2 * TOKEN_PRIZE)
            .run(&mollusk_tokens_at(NOW + 10));
        assert_custom(&res, UNSUPPORTED_SCHEME);
    }
}

#[test]
fn the_default_build_refuses_to_create_a_plonk_bounty_for_every_board() {
    for box_side in [2u8, 3, 4] {
        let creator = unique();
        let args = CreateArgs {
            box_side,
            cells: givens(box_side),
            scheme: PLONK_SCHEME,
            ..CreateArgs::proof(1)
        };
        let res = create_case(&creator, &args).run(&mollusk_at(NOW));
        assert_custom(&res, UNSUPPORTED_SCHEME);
    }
}

#[test]
fn every_compiled_in_point_is_on_its_curve_in_its_subgroup_and_only_a_selector_may_be_at_infinity()
{
    use ark_bls12_381::G2Affine;
    use ark_ec::AffineRepr;
    for box_side in [2u8, 3] {
        let key = key_bytes(box_side);
        for i in 0..8 {
            let bytes = &key[96 * i..96 * (i + 1)];
            let at = format!("box side {box_side}, point {i}");
            if is_infinity(bytes) {
                assert!(i >= 3, "{at}: S1, S2 and S3 are not at infinity");
                assert_eq!(bytes[0], 0x40, "{at}");
                assert!(bytes[1..].iter().all(|b| *b == 0), "{at}");
                continue;
            }
            // `g1_of_raw` asserts on the curve and in the subgroup.
            let p = g1_of_raw(bytes);
            assert!(!p.is_zero(), "{at}");
            assert_eq!(g1_raw(&p), bytes, "{at}: written one way only");
        }
        let secret = g2_of_raw(&key[8 * 96..8 * 96 + 192]);
        assert!(!secret.is_zero(), "box side {box_side}: the secret");
        assert_eq!(g2_raw(&secret), &key[8 * 96..8 * 96 + 192]);
        assert_ne!(
            secret,
            G2Affine::generator(),
            "the secret is not the generator itself"
        );
    }
}

#[test]
fn the_scalars_of_each_key_are_those_of_its_domain() {
    for box_side in [2u8, 3] {
        let key = KeyRef::parse(&key_bytes(box_side), log_size(box_side));
        let n = Fr::from(1u64 << log_size(box_side));
        assert_eq!(key.size_inverse * n, Fr::one(), "1/n, box side {box_side}");
        // omega generates the domain: omega^n = 1 and omega^(n/2) = -1.
        let power = |e: u64| key.omega.pow([e]);
        assert_eq!(power(1 << log_size(box_side)), Fr::one(), "omega^n");
        assert_eq!(
            power(1 << (log_size(box_side) - 1)),
            -Fr::one(),
            "omega^(n/2)"
        );
        // The coset shift is outside the domain, and so is its square, so the
        // three cosets of the permutation are apart.
        let shift = key.coset_shift;
        assert!(!shift.is_zero());
        assert_ne!(
            shift.pow([1 << log_size(box_side)]),
            Fr::one(),
            "u is in the domain"
        );
        assert_ne!(
            (shift * shift).pow([1 << log_size(box_side)]),
            Fr::one(),
            "u^2 is in the domain"
        );
        assert_ne!(shift, Fr::one());
    }
}

#[test]
fn the_two_keys_come_from_two_sets_of_the_ceremony() {
    // 15.16: four independent sets, one per power of two. The secrets differ, and
    // so do the points of the two keys.
    let (a, b) = (key_bytes(2), key_bytes(3));
    assert_ne!(
        a[8 * 96..8 * 96 + 192],
        b[8 * 96..8 * 96 + 192],
        "the secrets"
    );
    for i in 0..8 {
        assert_ne!(
            a[96 * i..96 * (i + 1)],
            b[96 * i..96 * (i + 1)],
            "point {i}"
        );
    }
}

#[test]
fn the_plonk_keys_are_not_the_points_of_any_groth16_test_key() {
    // 15.6: a key from a one-party setup, a key from this scheme's ceremony. No
    // point is shared with a file of another scheme.
    let others = [("", ""), ("gnark", "gnark/"), ("circom", "circom/")];
    for box_side in [2u8, 3, 4] {
        for (_, dir) in others {
            let path = format!("{}/{dir}{}.vk", vk_dir(), key_name(box_side));
            let file = std::fs::read(&path).unwrap();
            for (i, point) in key_points(2).iter().chain(&key_points(3)).enumerate() {
                if is_infinity(point) {
                    continue;
                }
                assert!(!contains(&file, point), "point {i} is in {path}");
            }
        }
    }
}

#[test]
fn the_log_sizes_of_the_scheme_table_are_those_of_the_committed_keys() {
    // Spec 15.16: n = 2^9 for 4x4 and 2^12 for 9x9. The table is read from the
    // source; each key's own 1/n and omega must be those of that size, and no
    // other power of two.
    let source = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/admission/proof/schemes.rs"
    ))
    .unwrap();
    for (box_side, file) in [(2u8, "4x4.vk"), (3, "9x9.vk")] {
        let at = source
            .find(&format!("keys/plonk/{file}"))
            .unwrap_or_else(|| panic!("{file} is not in the table"));
        let row = &source[at..at + 60];
        let after = row.split_once("\"),").expect("a row").1;
        let log: u32 = after.split(',').next().unwrap().trim().parse().unwrap();
        assert_eq!(log, log_size(box_side), "{file}: the table's log size");
        let key = KeyRef::parse(&key_bytes(box_side), log);
        let n = 1u64 << log;
        assert_eq!(key.size_inverse * Fr::from(n), Fr::one(), "{file}: 1/n");
        assert_eq!(key.omega.pow([n]), Fr::one(), "{file}: omega^n");
        assert_ne!(
            key.omega.pow([n / 2]),
            Fr::one(),
            "{file}: omega has order n"
        );
        for other in 1..16u32 {
            if other != log {
                assert_ne!(
                    key.size_inverse * Fr::from(1u64 << other),
                    Fr::one(),
                    "{file}: 1/n is also 1/2^{other}"
                );
            }
        }
    }
}
