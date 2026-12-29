//! Spec 7.2 "Solution storage" and "Saving at the same time": several saves of one entry at once
//! create it once, and updates of one entry at once lose no record.
//!
//! The tests of a file that is read again for up to half a second before it is set aside are in
//! `tests/store_waiting.rs`, a target of its own: the saves of one process run one after another,
//! so timed tests of a save need a binary in which no other test saves.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Barrier};
use std::thread;

use super::store_contract::{entry, id, TempDir};
use sudoku_bounty_sdk::*;

fn name_of(id: &SolutionId) -> String {
    let hex: String = id.commitment.iter().map(|b| format!("{b:02x}")).collect();
    format!("{}.{}.{}.{hex}.json", id.bounty, id.solver, id.created_slot)
}

fn files(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    v.sort();
    v
}

fn with_solution(id: SolutionId, cell: u8) -> StoredSolution {
    let mut e = entry(id);
    e.solution = vec![cell; 16];
    e
}

#[test]
fn saves_of_one_identity_at_once_create_one_entry_from_one_store_and_from_two() {
    for shared in [true, false] {
        let t = TempDir::new();
        let one = Arc::new(FileSolutionStore::new(&t.0));
        let identity = id(1, 2, 77, 3);
        let threads = 8u8;
        let barrier = Arc::new(Barrier::new(usize::from(threads)));
        let handles: Vec<_> = (0..threads)
            .map(|n| {
                let store = if shared {
                    one.clone()
                } else {
                    Arc::new(FileSolutionStore::new(&t.0))
                };
                let barrier = barrier.clone();
                thread::spawn(move || {
                    barrier.wait();
                    let e = with_solution(identity, n + 1);
                    (store.put(&e).unwrap(), e)
                })
            })
            .collect();
        let results: Vec<(bool, StoredSolution)> =
            handles.into_iter().map(|h| h.join().unwrap()).collect();
        let winners: Vec<&StoredSolution> =
            results.iter().filter(|(c, _)| *c).map(|(_, e)| e).collect();
        assert_eq!(winners.len(), 1, "shared store: {shared}");
        assert_eq!(
            files(&t.0),
            vec![name_of(&identity)],
            "shared store: {shared}"
        );
        let stored = one.get(&identity).unwrap().expect("an entry");
        assert_eq!(&stored, winners[0], "shared store: {shared}");
    }
}

// ---- spec 7.2 "Saving at the same time": records survive a later save and parallel updates ----

use super::store_contract::{attempt, sig};

#[test]
fn a_later_save_of_an_existing_entry_keeps_its_pending_records_and_landed_slot() {
    let t = TempDir::new();
    let stores: [Box<dyn SolutionStore>; 2] = [
        Box::new(FileSolutionStore::new(&t.0)),
        Box::new(MemorySolutionStore::new()),
    ];
    for store in stores {
        let first = with_solution(id(1, 2, 77, 3), 1);
        assert!(store.put(&first).unwrap());
        store.add_pending(&first.id, &attempt(1, 500)).unwrap();
        store.add_pending(&first.id, &attempt(2, 600)).unwrap();
        store
            .clear_pending(&first.id, &[sig(1)], Some(4242))
            .unwrap();
        let before = store.get(&first.id).unwrap().unwrap();
        assert_eq!(before.pending, vec![attempt(2, 600)]);
        assert_eq!(before.landed_slot, Some(4242));

        let other = with_solution(first.id, 4);
        assert!(!store.put(&other).unwrap(), "{:?}", store.kind());
        assert_eq!(store.get(&first.id).unwrap(), Some(before.clone()));
        assert_eq!(
            store.list(&SolutionFilter::default()).unwrap(),
            vec![before]
        );
    }
}

/// The directory written in a way that is not the way another store writes it.
fn spelled(dir: &Path, how: &str) -> PathBuf {
    match how {
        "dot" => PathBuf::from(format!("{}/./", dir.display())),
        "dotdot" => dir.join("x").join(".."),
        _ => {
            let depth = std::env::current_dir().unwrap().components().count() - 1;
            let mut path = PathBuf::new();
            for _ in 0..depth {
                path.push("..");
            }
            path.join(dir.strip_prefix("/").unwrap())
        }
    }
}

#[test]
fn many_updates_of_one_entry_at_once_from_stores_with_differently_written_paths_lose_nothing() {
    for how in ["dot", "dotdot", "relative"] {
        let t = TempDir::new();
        fs::create_dir(t.0.join("x")).unwrap();
        let e = with_solution(id(1, 2, 77, 3), 1);
        assert!(FileSolutionStore::new(&t.0).put(&e).unwrap());
        let count = 40u8;
        let barrier = Arc::new(Barrier::new(usize::from(count)));
        thread::scope(|scope| {
            for n in 0..count {
                let path = if n % 2 == 0 {
                    t.0.clone()
                } else {
                    spelled(&t.0, how)
                };
                let barrier = barrier.clone();
                let id = e.id;
                scope.spawn(move || {
                    let store = FileSolutionStore::new(path);
                    barrier.wait();
                    store
                        .add_pending(&id, &attempt(n, 1_000 + u64::from(n)))
                        .unwrap();
                });
            }
        });
        let store = FileSolutionStore::new(&t.0);
        let got = store.get(&e.id).unwrap().expect("a whole entry");
        let mut have: Vec<u8> = got
            .pending
            .iter()
            .map(|p| p.signature.as_ref()[0])
            .collect();
        have.sort_unstable();
        assert_eq!(
            have,
            (0..count).collect::<Vec<u8>>(),
            "{how}: a record was lost"
        );
        assert_eq!(got.solution, e.solution, "{how}");

        // Half of them cleared at once, each with a landed slot.
        thread::scope(|scope| {
            for n in (0..count).step_by(2) {
                let path = if n % 4 == 0 {
                    t.0.clone()
                } else {
                    spelled(&t.0, how)
                };
                let id = e.id;
                scope.spawn(move || {
                    FileSolutionStore::new(path)
                        .clear_pending(&id, &[sig(n)], Some(50 + u64::from(n)))
                        .unwrap();
                });
            }
        });
        let got = store.get(&e.id).unwrap().expect("a whole entry");
        let mut have: Vec<u8> = got
            .pending
            .iter()
            .map(|p| p.signature.as_ref()[0])
            .collect();
        have.sort_unstable();
        assert_eq!(have, (1..count).step_by(2).collect::<Vec<u8>>(), "{how}");
        assert_eq!(got.landed_slot, Some(50 + u64::from(count - 2)), "{how}");
        let mut want = vec!["x".to_string(), name_of(&e.id)];
        want.sort();
        assert_eq!(files(&t.0), want, "{how}");
    }
}
