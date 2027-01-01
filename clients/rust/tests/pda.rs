//! PDA helpers of the generated accounts against addresses derived here from the
//! seeds of spec 5.1 with the runtime's own routine.

mod support;

use solana_address::Address;
use sudoku_bounty_client::accounts::{Bounty, ProofUpload, Submission, WinnerRecord};
use sudoku_bounty_client::SUDOKU_BOUNTY_ID;
use support::*;

const IDS: [u64; 8] = [
    0,
    1,
    2,
    255,
    1 << 53,
    (1 << 53) + 1,
    0x0123_4567_89ab_cdef,
    u64::MAX,
];

fn creators() -> Vec<Address> {
    (1..=6).map(distinct).collect()
}

#[test]
fn the_program_id_is_the_deployed_address() {
    assert_eq!(SUDOKU_BOUNTY_ID, program_id());
    assert_eq!(SUDOKU_BOUNTY_ID.to_string(), PROGRAM_ID);
}

#[test]
fn bounty_find_pda_matches_the_spec_seeds() {
    for creator in creators() {
        for id in IDS {
            let expected = Address::find_program_address(
                &[b"bounty", creator.as_ref(), &id.to_le_bytes()],
                &program_id(),
            );
            assert_eq!(Bounty::find_pda(&creator, id), expected, "id {id}");
        }
    }
}

#[test]
fn bounty_create_pda_equals_the_runtimes_result_for_every_bump() {
    // Every bump, canonical or not: the client's Result is the runtime's Result
    // for the spec's seeds, whether it is an address or an error.
    let mut non_canonical_ok = 0;
    for creator in creators() {
        for id in IDS {
            let canonical = bounty_pda(&creator, id).1;
            for bump in 0..=255u8 {
                let expected = Address::create_program_address(
                    &[b"bounty", creator.as_ref(), &id.to_le_bytes(), &[bump]],
                    &program_id(),
                );
                assert_eq!(
                    Bounty::create_pda(creator, id, bump),
                    expected,
                    "id {id} bump {bump}"
                );
                if bump != canonical && expected.is_ok() {
                    non_canonical_ok += 1;
                }
            }
        }
    }
    assert!(
        non_canonical_ok > 0,
        "the inputs include a non-canonical Ok bump"
    );
}

#[test]
fn the_id_is_little_endian_and_part_of_the_address() {
    let creator = distinct(1);
    // The same eight bytes in the other order are another id, and a seed in
    // big-endian order would give another address.
    let id: u64 = 0x0102_0304_0506_0708;
    let big_endian = Address::find_program_address(
        &[b"bounty", creator.as_ref(), &id.to_be_bytes()],
        &program_id(),
    )
    .0;
    assert_ne!(Bounty::find_pda(&creator, id).0, big_endian);
    assert_eq!(
        Bounty::find_pda(&creator, id.swap_bytes()).0,
        big_endian,
        "the byte-swapped id has the big-endian seed of the original"
    );
    let mut seen = std::collections::HashSet::new();
    for id in IDS {
        assert!(seen.insert(Bounty::find_pda(&creator, id).0), "id {id}");
    }
}

#[test]
fn bounty_find_pda_is_not_the_swapped_seed_address_and_follows_the_creator() {
    let id = 77u64;
    for creator in [distinct(1), distinct(2)] {
        let spec = Address::find_program_address(
            &[b"bounty", creator.as_ref(), &id.to_le_bytes()],
            &program_id(),
        );
        assert_eq!(Bounty::find_pda(&creator, id), spec);
    }
}

#[test]
fn submission_find_pda_matches_the_spec_seeds() {
    for (bounty, solver) in [(1u8, 2u8), (3, 4), (5, 6), (7, 8), (2, 1), (4, 3)] {
        let (bounty, solver) = (distinct(bounty), distinct(solver));
        let expected = Address::find_program_address(
            &[b"submission", bounty.as_ref(), solver.as_ref()],
            &program_id(),
        );
        assert_eq!(Submission::find_pda(&bounty, &solver), expected);
    }
}

#[test]
fn submission_create_pda_equals_the_runtimes_result_for_every_bump() {
    let mut non_canonical_ok = 0;
    for (bounty, solver) in [(1u8, 2u8), (3, 4), (5, 6), (7, 8), (2, 1), (4, 3)] {
        let (bounty, solver) = (distinct(bounty), distinct(solver));
        let canonical = submission_pda(&bounty, &solver).1;
        for bump in 0..=255u8 {
            let expected = Address::create_program_address(
                &[b"submission", bounty.as_ref(), solver.as_ref(), &[bump]],
                &program_id(),
            );
            assert_eq!(
                Submission::create_pda(bounty, solver, bump),
                expected,
                "bump {bump}"
            );
            if bump != canonical && expected.is_ok() {
                non_canonical_ok += 1;
            }
        }
    }
    assert!(
        non_canonical_ok > 0,
        "the inputs include a non-canonical Ok bump"
    );
}

#[test]
fn the_prefixes_are_the_seed_names() {
    assert_eq!(Bounty::PREFIX, b"bounty");
    assert_eq!(Submission::PREFIX, b"submission");
}

#[test]
fn winner_record_find_pda_matches_the_spec_seeds() {
    for (bounty, solver) in [(1u8, 2u8), (3, 4), (5, 6), (7, 8), (2, 1), (4, 3)] {
        let (bounty, solver) = (distinct(bounty), distinct(solver));
        let expected = Address::find_program_address(
            &[b"winner", bounty.as_ref(), solver.as_ref()],
            &program_id(),
        );
        assert_eq!(WinnerRecord::find_pda(&bounty, &solver), expected);
        // Not the Submission's address: the seeds differ in their prefix.
        assert_ne!(
            WinnerRecord::find_pda(&bounty, &solver).0,
            Submission::find_pda(&bounty, &solver).0
        );
    }
    // The order of the two keys matters.
    assert_ne!(
        WinnerRecord::find_pda(&distinct(1), &distinct(2)).0,
        WinnerRecord::find_pda(&distinct(2), &distinct(1)).0
    );
}

#[test]
fn winner_record_create_pda_equals_the_runtimes_result_for_every_bump() {
    let (bounty, solver) = (distinct(3), distinct(4));
    let canonical = WinnerRecord::find_pda(&bounty, &solver).1;
    let mut non_canonical_ok = 0;
    for bump in 0..=255u8 {
        let expected = Address::create_program_address(
            &[b"winner", bounty.as_ref(), solver.as_ref(), &[bump]],
            &program_id(),
        );
        assert_eq!(
            WinnerRecord::create_pda(bounty, solver, bump),
            expected,
            "bump {bump}"
        );
        if bump != canonical && expected.is_ok() {
            non_canonical_ok += 1;
        }
    }
    assert!(non_canonical_ok > 0 || canonical == 255);
}

#[test]
fn proof_upload_find_pda_matches_the_spec_seeds() {
    for (bounty, solver) in [(1u8, 2u8), (3, 4), (5, 6), (7, 8), (2, 1), (4, 3)] {
        let (bounty, solver) = (distinct(bounty), distinct(solver));
        let expected = Address::find_program_address(
            &[b"proof", bounty.as_ref(), solver.as_ref()],
            &program_id(),
        );
        assert_eq!(ProofUpload::find_pda(&bounty, &solver), expected);
        // Neither the Submission's nor the WinnerRecord's address: the prefixes differ.
        assert_ne!(
            ProofUpload::find_pda(&bounty, &solver).0,
            Submission::find_pda(&bounty, &solver).0
        );
        assert_ne!(
            ProofUpload::find_pda(&bounty, &solver).0,
            WinnerRecord::find_pda(&bounty, &solver).0
        );
    }
    // The order of the two keys matters.
    assert_ne!(
        ProofUpload::find_pda(&distinct(1), &distinct(2)).0,
        ProofUpload::find_pda(&distinct(2), &distinct(1)).0
    );
    assert_eq!(ProofUpload::PREFIX, b"proof");
}

#[test]
fn proof_upload_create_pda_equals_the_runtimes_result_for_every_bump() {
    let (bounty, solver) = (distinct(3), distinct(4));
    let canonical = ProofUpload::find_pda(&bounty, &solver).1;
    let mut non_canonical_ok = 0;
    for bump in 0..=255u8 {
        let expected = Address::create_program_address(
            &[b"proof", bounty.as_ref(), solver.as_ref(), &[bump]],
            &program_id(),
        );
        assert_eq!(
            ProofUpload::create_pda(bounty, solver, bump),
            expected,
            "bump {bump}"
        );
        if bump != canonical && expected.is_ok() {
            non_canonical_ok += 1;
        }
    }
    assert!(non_canonical_ok > 0 || canonical == 255);
}
