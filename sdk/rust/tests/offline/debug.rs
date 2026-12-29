//! The text `Debug` prints for a stored solution, or for an input that holds one, leaves the
//! solution out (spec 7.3).

use solana_address::Address;
use solana_signature::Signature;
use std::sync::Arc;
use sudoku_bounty_sdk::*;

/// A solution that no other number in the output can be mistaken for.
fn distinctive() -> Vec<u8> {
    (211..=226u8).collect()
}

#[track_caller]
fn assert_hidden(what: &str, value: &dyn std::fmt::Debug) {
    for text in [format!("{value:?}"), format!("{value:#?}")] {
        assert!(!text.is_empty(), "{what}: no text");
        for needle in ["211, 212", "211,\n", "[211", "d3d4d5", "211,212"] {
            assert!(
                !text.contains(needle),
                "{what}: the solution ({needle}) is in {text}"
            );
        }
    }
}

fn entry(tag: u8) -> StoredSolution {
    StoredSolution {
        id: SolutionId {
            bounty: Address::new_from_array([1; 32]),
            solver: Address::new_from_array([2; 32]),
            created_slot: 77,
            commitment: [tag; 32],
        },
        solution: distinctive(),
        pending: vec![SignedAttempt {
            signature: Signature::from([5u8; 64]),
            last_valid_block_height: 9,
        }],
        landed_slot: Some(88),
    }
}

#[test]
fn a_stored_solution_prints_without_its_solution() {
    let e = entry(3);
    assert_hidden("StoredSolution", &e);
    let text = format!("{e:?}");
    assert!(text.contains("77"), "what identifies it is printed: {text}");
    assert!(text.contains("88"), "{text}");
    assert_hidden("Vec", &vec![entry(1), entry(2)]);
    assert_hidden("Option", &Some(entry(1)));
    assert_hidden("Result", &Ok::<_, ()>(entry(1)));
}

#[test]
fn commit_and_reveal_print_without_their_solution() {
    let bounty = Address::new_from_array([4; 32]);
    let s = distinctive();
    let commit = Commit {
        replace: Replace::Any,
        allow_memory_only: true,
        ..Commit::new(bounty, &s)
    };
    assert_hidden("Commit", &commit);
    let text = format!("{commit:?}");
    assert!(text.contains("Any"), "the rest is printed: {text}");
    assert_hidden(
        "Commit, replace by commitment",
        &Commit {
            replace: Replace::Commitment([9; 32]),
            ..Commit::new(bounty, &s)
        },
    );
    let reveal = Reveal {
        solution: Some(&s),
        claim: false,
        ..Reveal::new(bounty)
    };
    assert_hidden("Reveal", &reveal);
    assert!(
        format!("{reveal:?}").contains("claim"),
        "the rest is printed"
    );
}

#[test]
fn a_store_prints_without_the_solutions_it_holds() {
    let store = MemorySolutionStore::new();
    store.put(&entry(1)).unwrap();
    store.put(&entry(2)).unwrap();
    assert_hidden("MemorySolutionStore", &store);
    let dir = std::env::temp_dir().join(format!("sudoku-sdk-debug-{}", std::process::id()));
    let file = FileSolutionStore::new(&dir);
    file.put(&entry(1)).unwrap();
    assert_hidden("FileSolutionStore", &file);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_client_prints_without_the_solutions_of_its_store() {
    let store: Arc<dyn SolutionStore> = Arc::new(MemorySolutionStore::new());
    store.put(&entry(1)).unwrap();
    let client = SudokuBountyClient::builder()
        .rpc_url("http://127.0.0.1:9")
        .store(store)
        .build()
        .unwrap();
    assert_hidden("SudokuBountyClient", &client);
    let listed = client.store().list(&SolutionFilter::default()).unwrap();
    assert_hidden("what the store lists", &listed);
    assert_eq!(
        listed[0].solution,
        distinctive(),
        "the solution itself is intact"
    );
}

#[test]
fn errors_about_solutions_do_not_carry_one() {
    for e in [
        Error::SolutionNotFound {
            commitment: [1; 32],
        },
        Error::SolutionMismatch,
        Error::SolutionStore(StoreError {
            operation: StoreOperation::Write,
            message: "full".into(),
        }),
        Error::ReplaceRequired {
            existing_commitment: [2; 32],
            seq: 3,
        },
    ] {
        assert_hidden("Error", &e);
        assert!(!e.to_string().contains("211"));
    }
}
