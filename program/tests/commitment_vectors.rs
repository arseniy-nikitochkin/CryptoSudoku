//! The commitment vectors of `crates/sudoku-core/tests/vectors.json` (spec 5.5)
//! against the deployed program. The digests in the file come from Python's
//! `hashlib`. Each vector is stored as a Submission's commitment, then `reveal`
//! is sent with its solution: the program accepts it only if its own hash of
//! (domain, bounty address, solver address, solution) equals the digest. A digest
//! with one bit flipped is refused with `CommitmentMismatch`.

mod common;

use common::*;
use serde_json::Value;
use solana_address::Address;
use std::str::FromStr;

fn vectors() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../crates/sudoku-core/tests/vectors.json"
    );
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("cannot read {path}: {e}"));
    serde_json::from_str(&text).expect("vectors.json is valid JSON")
}

struct Vector {
    name: String,
    box_side: u8,
    /// (creator, id) when `bounty` is the Bounty PDA of that pair.
    bounty_key: Option<(Address, u64)>,
    /// The program id the bounty PDA was derived under, if it is a PDA.
    program_id: Option<Address>,
    bounty: Address,
    solver: Address,
    solution: Vec<u8>,
    digest: [u8; 32],
}

fn hex(s: &str) -> [u8; 32] {
    assert_eq!(s.len(), 64, "digest is 64 hex digits");
    let mut out = [0u8; 32];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).expect("hex digit");
    }
    out
}

fn commitments() -> Vec<Vector> {
    let root = vectors();
    root["commitments"]
        .as_array()
        .expect("commitments is an array")
        .iter()
        .map(|v| Vector {
            name: v["name"].as_str().unwrap().to_string(),
            box_side: u8::try_from(v["box_side"].as_u64().unwrap()).unwrap(),
            program_id: v
                .get("program_id")
                .map(|p| Address::from_str(p.as_str().unwrap()).expect("base58 program id")),
            bounty_key: v.get("bounty_creator").map(|creator| {
                (
                    Address::from_str(creator.as_str().unwrap()).expect("base58 creator"),
                    v["bounty_id"]
                        .as_str()
                        .unwrap()
                        .parse()
                        .expect("decimal id"),
                )
            }),
            bounty: Address::from_str(v["bounty"].as_str().unwrap()).expect("base58 bounty"),
            solver: Address::from_str(v["solver"].as_str().unwrap()).expect("base58 solver"),
            solution: v["solution"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| u8::try_from(x.as_u64().unwrap()).unwrap())
                .collect(),
            digest: hex(v["digest"].as_str().unwrap()),
        })
        .collect()
}

/// The vectors whose bounty address is a Bounty PDA, which the program accepts.
fn on_chain_vectors() -> Vec<Vector> {
    commitments()
        .into_iter()
        .filter(|v| v.program_id.as_ref() == Some(&program_id()))
        .collect()
}

/// A Bounty at the PDA of the vector's (creator, id), with no givens, and a
/// Committed Submission at the PDA of (bounty, solver) that stores `digest`.
/// Returns the `reveal` case.
fn reveal_case(v: &Vector, digest: [u8; 32]) -> Case {
    let (creator, id) = v.bounty_key.expect("a vector with a bounty PDA");
    let mut bounty = BountyState::new(&creator, id).with_box(v.box_side);
    bounty.cells = vec![0; v.solution.len()];
    // The file's address must be the runtime's own derivation of (creator, id).
    assert_eq!(bounty.address(), v.bounty, "{}: bounty address", v.name);
    let mut sub = SubState::new(&bounty, &v.solver, 0, &v.solution);
    sub.commitment = digest;
    let sub_addr = sub.address();
    Case::new(
        reveal_ix(&v.solver, &v.bounty, &sub_addr, &v.solution),
        vec![
            (v.solver, wallet(1_000_000_000)),
            bounty.keyed(),
            (sub_addr, sub.account()),
        ],
    )
}

#[test]
fn the_file_has_every_size_two_bounties_and_two_solvers() {
    let all = commitments();
    for box_side in [2u8, 3, 4] {
        let of_size: Vec<&Vector> = all.iter().filter(|v| v.box_side == box_side).collect();
        let mut bounties: Vec<_> = of_size.iter().map(|v| v.bounty).collect();
        let mut solvers: Vec<_> = of_size.iter().map(|v| v.solver).collect();
        bounties.sort();
        bounties.dedup();
        solvers.sort();
        solvers.dedup();
        assert!(bounties.len() >= 2, "box side {box_side}: bounties");
        assert!(solvers.len() >= 2, "box side {box_side}: solvers");
        assert!(of_size.len() >= 4, "box side {box_side}: vectors");
    }
}

/// The program's own commitment function, for every vector including the ones
/// whose addresses are not PDAs (all zeros, leading zeros).
#[test]
fn the_programs_commitment_function_matches_every_digest() {
    for v in commitments() {
        let bounty = pinocchio::Address::new_from_array(v.bounty.to_bytes());
        let solver = pinocchio::Address::new_from_array(v.solver.to_bytes());
        assert_eq!(
            sudoku_bounty::admission::commit_reveal::commitment(&bounty, &solver, &v.solution),
            v.digest,
            "{}",
            v.name
        );
    }
}

#[test]
fn the_program_accepts_every_vector_digest_as_the_commitment() {
    let m = mollusk_at(REVEAL_OPENS);
    let vectors = on_chain_vectors();
    assert!(
        vectors.len() >= 12,
        "vectors with a bounty PDA: {}",
        vectors.len()
    );
    for v in vectors {
        let res = reveal_case(&v, v.digest).run(&m);
        assert_eq!(res.raw_result, Ok(()), "{}", v.name);
        let sub_addr = submission_pda(&v.bounty, &v.solver).0;
        assert_eq!(
            SubState::parse(data_of(&res, &sub_addr)).state,
            VERIFIED,
            "{}",
            v.name
        );
    }
}

#[test]
fn the_program_refuses_a_digest_with_one_bit_flipped() {
    let m = mollusk_at(REVEAL_OPENS);
    for v in on_chain_vectors() {
        for byte in [0usize, 31] {
            let mut wrong = v.digest;
            wrong[byte] ^= 1;
            let res = reveal_case(&v, wrong).run(&m);
            assert_custom(&res, code::COMMITMENT_MISMATCH);
        }
    }
}

/// The digest binds the solver: another solver's address with the same bounty and
/// solution must not match (spec 6, row 4). The Submission sits at the PDA of the
/// other solver, so only the hash can tell the two apart.
#[test]
fn a_digest_does_not_match_another_solver_or_another_bounty() {
    let m = mollusk_at(REVEAL_OPENS);
    let all = on_chain_vectors();
    for v in &all {
        let Some(other) = all.iter().find(|o| {
            o.box_side == v.box_side
                && o.solution == v.solution
                && o.solver != v.solver
                && o.bounty == v.bounty
        }) else {
            continue;
        };
        // `other`'s Submission stores `v`'s digest.
        let res = reveal_case(other, v.digest).run(&m);
        assert_custom(&res, code::COMMITMENT_MISMATCH);
    }
    for v in &all {
        let Some(other) = all.iter().find(|o| {
            o.box_side == v.box_side
                && o.solution == v.solution
                && o.bounty != v.bounty
                && o.solver == v.solver
        }) else {
            continue;
        };
        let res = reveal_case(other, v.digest).run(&m);
        assert_custom(&res, code::COMMITMENT_MISMATCH);
    }
}
