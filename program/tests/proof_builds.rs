//! The two builds of spec 10 and the keys in them (spec 15.6, threat model row
//! 38): the build without `devnet-test-keys` contains neither the marker nor any
//! point of a test key and verifies no scheme; the build with it contains the
//! marker and every key. A missing binary fails the test with the command that
//! builds it; no test skips.

mod common;

use common::code::*;
use common::proof::*;
use common::token::*;
use common::*;

/// The directories of the three schemes' verifying keys under
/// `program/src/admission/proof/keys/`: schemes 1, 2 and 3 of spec 15.2.
const SCHEMES: [(u16, &str); 3] = [(1, ""), (2, "gnark"), (3, "circom")];

/// The bytes of a verifying key file of a scheme, marker included.
fn scheme_vk_file(dir: &str, box_side: u8) -> Vec<u8> {
    let path = if dir.is_empty() {
        format!("{}/{}.vk", vk_dir(), key_name(box_side))
    } else {
        format!("{}/{dir}/{}.vk", vk_dir(), key_name(box_side))
    };
    std::fs::read(&path).unwrap_or_else(|e| panic!("cannot read {path}: {e}"))
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    assert!(!needle.is_empty());
    haystack.windows(needle.len()).any(|w| w == needle)
}

/// The points of a verifying key file (without its marker): `-alpha` and then
/// `beta`, `-gamma`, `-delta` in G2, then G1 points.
fn points(dir: &str, box_side: u8) -> Vec<Vec<u8>> {
    let file = scheme_vk_file(dir, box_side);
    let key = &file[MARKER.len()..];
    let mut out = vec![key[..96].to_vec()];
    for i in 0..3 {
        out.push(key[96 + 192 * i..96 + 192 * (i + 1)].to_vec());
    }
    let mut offset = 96 + 3 * 192;
    while offset < key.len() {
        out.push(key[offset..offset + 96].to_vec());
        offset += 96;
    }
    out
}

#[test]
fn the_default_build_has_neither_the_marker_nor_any_point_of_a_test_key() {
    let elf = elf();
    assert!(
        !contains(&elf, MARKER),
        "the marker of the one-party setup is in the default build"
    );
    // A shorter prefix of the marker too: the text must not be there in pieces
    // that name it.
    assert!(!contains(&elf, b"insecure-test-setup"));
    for (scheme, dir) in SCHEMES {
        for box_side in [2u8, 3, 4] {
            let file = scheme_vk_file(dir, box_side);
            assert!(
                !contains(&elf, &file),
                "scheme {scheme}: the whole {} key is in the default build",
                key_name(box_side)
            );
            for (i, point) in points(dir, box_side).iter().enumerate() {
                // The standard generators are in every build: the PLONK verifier
                // (spec 15.16) takes them from the program, so their x
                // coordinate is there. The whole point is checked all the same:
                // a key that has the generator's negation, or any other point,
                // must not be in the default build as a whole.
                let generator_x = is_standard_generator(point);
                assert!(
                    !contains(&elf, point) || is_exactly_a_generator(point),
                    "scheme {scheme}: point {i} of the {} key is in the default build",
                    key_name(box_side)
                );
                // The first coordinate alone, in case a point were stored split.
                assert!(
                    generator_x || !contains(&elf, &point[..48]),
                    "scheme {scheme}: the x coordinate of point {i} of the {} key is in the default build",
                    key_name(box_side)
                );
            }
        }
    }
}

/// Whether the point, 96 bytes in G1 or 192 in G2, is exactly the generator.
fn is_exactly_a_generator(point: &[u8]) -> bool {
    use ark_ec::AffineRepr;
    match point.len() {
        96 => point == common::plonk::g1_raw(&ark_bls12_381::G1Affine::generator()),
        192 => point == common::plonk::g2_raw(&ark_bls12_381::G2Affine::generator()),
        other => panic!("a point of {other} bytes"),
    }
}

/// Whether the point, 96 bytes in G1 or 192 in G2, is the generator or its
/// negation: the same `x`, the other `y`.
fn is_standard_generator(point: &[u8]) -> bool {
    use ark_ec::AffineRepr;
    let generator: Vec<u8> = match point.len() {
        96 => common::plonk::g1_raw(&ark_bls12_381::G1Affine::generator()).to_vec(),
        192 => common::plonk::g2_raw(&ark_bls12_381::G2Affine::generator()).to_vec(),
        other => panic!("a point of {other} bytes"),
    };
    let half = point.len() / 2;
    point[..half] == generator[..half]
}

#[test]
fn the_devnet_build_has_the_marker_and_every_key_of_every_scheme() {
    let elf = elf_devnet();
    assert!(contains(&elf, MARKER), "the marker is missing");
    for (scheme, dir) in SCHEMES {
        for box_side in [2u8, 3, 4] {
            let file = scheme_vk_file(dir, box_side);
            assert!(file.starts_with(MARKER), "scheme {scheme}: no marker");
            assert!(
                contains(&elf, &file),
                "scheme {scheme}: the {} key file, marker included, is not in the devnet build",
                key_name(box_side)
            );
            for (i, point) in points(dir, box_side).iter().enumerate() {
                assert!(
                    contains(&elf, point),
                    "scheme {scheme}: point {i} of the {} key is missing from the devnet build",
                    key_name(box_side)
                );
            }
        }
    }
}

#[test]
fn the_two_builds_are_two_files_and_the_devnet_one_is_larger() {
    let default = elf();
    let devnet = elf_devnet();
    assert_ne!(default, devnet);
    assert!(devnet.len() > default.len());
}

#[test]
fn the_default_build_verifies_no_scheme_for_submit_proof_sol() {
    // A bounty that names the first scheme: this build has no key for it, so
    // nothing can be won, with a valid proof too (spec 15.6, row 38).
    let fx = ProofFx::new(2);
    let case = fx.submit_case(&fx.proof());
    let res = case.run(&mollusk_at(NOW + 10));
    assert_custom(&res, UNSUPPORTED_SCHEME);
}

#[test]
fn the_default_build_verifies_no_scheme_for_submit_proof_token() {
    for kind in ACCEPTED {
        let fx = ProofTokFx::new(kind, 2);
        let case = fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE);
        let res = case.run(&mollusk_tokens_at(NOW + 10));
        assert_custom(&res, UNSUPPORTED_SCHEME);
    }
}

#[test]
fn the_default_build_refuses_to_create_a_proof_bounty_for_every_scheme_and_board() {
    for box_side in [2u8, 3, 4] {
        for scheme in [0u16, 1, 2, 3, 4, u16::MAX] {
            let creator = unique();
            let args = CreateArgs {
                box_side,
                cells: givens(box_side),
                scheme,
                ..CreateArgs::proof(1)
            };
            let res = create_case(&creator, &args).run(&mollusk_at(NOW));
            assert_custom(&res, UNSUPPORTED_SCHEME);
        }
    }
}

#[test]
fn the_default_build_still_closes_a_proof_bounty_that_exists() {
    // A bounty of mode 1
    // that exists (made by the devnet build) can still be closed by it: the
    // refund and the close do not need a key.
    let creator = unique();
    let mut b = BountyState::proof(&creator, 1, 2).with_winners(0);
    b.reveal_deadline = RD;
    let mut case = close_bounty_case(&b, &creator);
    case.account_mut(&b.address()).lamports = rent(BOUNTY_LEN) + 2 * PRIZE;
    let res = case.run(&mollusk_at(RD));
    assert_ok(&res);
    assert_closed(&res, &b.address());
}

// ---------------------------------------------------------------------------
// Keys of every scheme (spec 15.11, 15.13 "Keys")
// ---------------------------------------------------------------------------

use ark_bls12_381::{G1Affine, G2Affine};
use ark_ec::AffineRepr;
use ark_serialize::CanonicalDeserialize;

const G1_LEN: usize = 96;
const G2_LEN: usize = 192;
const INPUTS: [(u8, usize); 3] = [(2, 3), (3, 5), (4, 11)];

#[test]
fn every_key_file_of_every_scheme_is_the_marker_and_the_points_of_its_board_size() {
    for (scheme, dir) in SCHEMES {
        for (box_side, inputs) in INPUTS {
            let file = scheme_vk_file(dir, box_side);
            assert!(
                file.starts_with(MARKER),
                "scheme {scheme}, {}",
                key_name(box_side)
            );
            // Spec 15.11: -alpha, beta, -gamma, -delta, then the constant and one
            // point per public input.
            assert_eq!(
                file.len(),
                MARKER.len() + G1_LEN + 3 * G2_LEN + G1_LEN * (1 + inputs),
                "scheme {scheme}, {}: the length of the key",
                key_name(box_side)
            );
        }
    }
}

#[test]
fn every_compiled_in_point_of_every_scheme_is_on_its_curve_in_its_subgroup_and_not_at_infinity() {
    for (scheme, dir) in SCHEMES {
        for (box_side, _) in INPUTS {
            let file = scheme_vk_file(dir, box_side);
            let key = &file[MARKER.len()..];
            let mut offset = 0;
            while offset < key.len() {
                // -alpha and the points after the header are in G1, the three
                // points between them in G2.
                let g2 = (G1_LEN..G1_LEN + 3 * G2_LEN).contains(&offset);
                let len = if g2 { G2_LEN } else { G1_LEN };
                let at = format!("scheme {scheme}, {}, offset {offset}", key_name(box_side));
                // Checked deserialization: on the curve and in the subgroup.
                if g2 {
                    let p = G2Affine::deserialize_uncompressed(&key[offset..offset + len])
                        .unwrap_or_else(|e| panic!("{at}: {e:?}"));
                    assert!(!p.is_zero(), "{at}: at infinity");
                    assert!(p.is_on_curve() && p.is_in_correct_subgroup_assuming_on_curve());
                } else {
                    let p = G1Affine::deserialize_uncompressed(&key[offset..offset + len])
                        .unwrap_or_else(|e| panic!("{at}: {e:?}"));
                    assert!(!p.is_zero(), "{at}: at infinity");
                    assert!(p.is_on_curve() && p.is_in_correct_subgroup_assuming_on_curve());
                }
                offset += len;
            }
            assert_eq!(offset, key.len());
        }
    }
}

#[test]
fn the_keys_of_the_three_schemes_come_from_three_setups() {
    // Each scheme has a setup of its own (spec 15.2): no key, and no alpha, beta
    // or delta, is shared between two schemes or two board sizes.
    let mut keys: Vec<(String, Vec<u8>)> = Vec::new();
    for (scheme, dir) in SCHEMES {
        for (box_side, _) in INPUTS {
            keys.push((
                format!("scheme {scheme}, {}", key_name(box_side)),
                scheme_vk_file(dir, box_side)[MARKER.len()..].to_vec(),
            ));
        }
    }
    for i in 0..keys.len() {
        for j in i + 1..keys.len() {
            assert_ne!(keys[i].1, keys[j].1, "{} and {}", keys[i].0, keys[j].0);
            // -alpha, beta and -delta, which every setup draws for itself. -gamma
            // is not compared: snarkjs fixes gamma at the generator, so the keys
            // of the third scheme share it by construction.
            for (name, range) in [
                ("alpha", 0..G1_LEN),
                ("beta", G1_LEN..G1_LEN + G2_LEN),
                ("delta", G1_LEN + 2 * G2_LEN..G1_LEN + 3 * G2_LEN),
            ] {
                assert_ne!(
                    keys[i].1[range.clone()],
                    keys[j].1[range],
                    "{name} of {} and of {}",
                    keys[i].0,
                    keys[j].0
                );
            }
        }
    }
}

#[test]
fn gamma_and_delta_of_every_key_differ_and_alpha_and_beta_are_not_the_generators() {
    // A key whose delta equals gamma, or whose alpha or beta is a generator, comes
    // from a setup that nobody contributed to (spec 15.15).
    let generator1 = G1Affine::generator();
    let generator2 = G2Affine::generator();
    for (scheme, dir) in SCHEMES {
        for (box_side, _) in INPUTS {
            let file = scheme_vk_file(dir, box_side);
            let key = &file[MARKER.len()..];
            let at = format!("scheme {scheme}, {}", key_name(box_side));
            let alpha = G1Affine::deserialize_uncompressed(&key[..G1_LEN]).unwrap();
            let [beta, gamma, delta] = [0, 1, 2].map(|i| {
                let start = G1_LEN + i * G2_LEN;
                G2Affine::deserialize_uncompressed(&key[start..start + G2_LEN]).unwrap()
            });
            assert_ne!(gamma, delta, "{at}: delta equals gamma");
            assert_ne!(gamma, -delta, "{at}: delta is the negation of gamma");
            assert!(alpha != generator1 && alpha != -generator1, "{at}: alpha");
            assert!(beta != generator2 && beta != -generator2, "{at}: beta");
        }
    }
}
