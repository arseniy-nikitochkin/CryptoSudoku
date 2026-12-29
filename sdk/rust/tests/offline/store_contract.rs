//! One contract for the memory store and the file store.

use std::sync::atomic::{AtomicU64, Ordering};

use solana_address::Address;
use solana_signature::Signature;
use sudoku_bounty_sdk::*;

pub fn addr(n: u8) -> Address {
    Address::new_from_array([n; 32])
}

pub fn sig(n: u8) -> Signature {
    Signature::from([n; 64])
}

pub fn id(bounty: u8, solver: u8, slot: u64, tag: u8) -> SolutionId {
    SolutionId {
        bounty: addr(bounty),
        solver: addr(solver),
        created_slot: slot,
        commitment: [tag; 32],
    }
}

pub fn entry(id: SolutionId) -> StoredSolution {
    StoredSolution {
        solution: (0..16u8).map(|i| (i + id.commitment[0]) % 4 + 1).collect(),
        id,
        pending: vec![],
        landed_slot: None,
    }
}

pub fn attempt(n: u8, height: u64) -> SignedAttempt {
    SignedAttempt {
        signature: sig(n),
        last_valid_block_height: height,
    }
}

/// A directory of its own under the system's, removed when it goes out of scope.
pub struct TempDir(pub std::path::PathBuf);

static COUNTER: AtomicU64 = AtomicU64::new(0);

impl TempDir {
    pub fn new() -> Self {
        let p = std::env::temp_dir().join(format!(
            "sudoku-sdk-store-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        std::fs::create_dir_all(&p).unwrap();
        Self(p)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755));
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn memory(_: &TempDir) -> Box<dyn SolutionStore> {
    Box::new(MemorySolutionStore::new())
}

fn file(dir: &TempDir) -> Box<dyn SolutionStore> {
    // A directory that does not exist yet: the store creates it.
    Box::new(FileSolutionStore::new(dir.0.join("solutions")))
}

macro_rules! contract {
    ($($name:ident => $body:path;)*) => {$(
        mod $name {
            use super::*;
            #[test]
            fn memory_store() {
                let dir = TempDir::new();
                $body(memory(&dir).as_ref(), StoreKind::Memory);
            }
            #[test]
            fn file_store() {
                let dir = TempDir::new();
                $body(file(&dir).as_ref(), StoreKind::File);
            }
        }
    )*};
}

fn sorted(mut v: Vec<StoredSolution>) -> Vec<StoredSolution> {
    v.sort_by_key(|e| (e.id.bounty, e.id.solver, e.id.created_slot, e.id.commitment));
    v
}

fn kind_and_empty(store: &dyn SolutionStore, kind: StoreKind) {
    assert_eq!(store.kind(), kind);
    assert_eq!(store.list(&SolutionFilter::default()).unwrap(), vec![]);
    assert_eq!(store.get(&id(1, 2, 3, 4)).unwrap(), None);
}

fn put_and_get(store: &dyn SolutionStore, _: StoreKind) {
    let mut e = entry(id(1, 2, 3, 4));
    e.pending = vec![attempt(7, 1_000), attempt(8, u64::MAX)];
    e.landed_slot = Some(u64::MAX - 1);
    assert!(store.put(&e).unwrap(), "this call wrote it");
    assert_eq!(
        store.get(&e.id).unwrap(),
        Some(e.clone()),
        "every field reads back"
    );
    assert_eq!(store.list(&SolutionFilter::default()).unwrap(), vec![e]);
}

fn big_numbers(store: &dyn SolutionStore, _: StoreKind) {
    // Slots and heights above 2^53, which a float cannot hold.
    let big = (1u64 << 53) + 1;
    let mut e = entry(id(1, 2, big, 4));
    e.pending = vec![attempt(1, big + 2)];
    e.landed_slot = Some(u64::MAX);
    store.put(&e).unwrap();
    assert_eq!(store.get(&e.id).unwrap(), Some(e));
}

fn put_never_overwrites(store: &dyn SolutionStore, _: StoreKind) {
    let first = entry(id(1, 2, 3, 4));
    assert!(store.put(&first).unwrap());
    let mut again = first.clone();
    again.solution = vec![4; 16];
    again.pending = vec![attempt(1, 1)];
    again.landed_slot = Some(5);
    assert!(
        !store.put(&again).unwrap(),
        "an entry with this identity exists"
    );
    assert_eq!(
        store.get(&first.id).unwrap(),
        Some(first),
        "it stays as it was"
    );
}

fn another_identity_is_another_entry(store: &dyn SolutionStore, _: StoreKind) {
    let ids = [
        id(1, 2, 3, 4),
        id(9, 2, 3, 4),
        id(1, 9, 3, 4),
        id(1, 2, 9, 4),
        id(1, 2, 3, 9),
    ];
    for i in ids {
        assert!(store.put(&entry(i)).unwrap(), "{i:?}");
    }
    for i in ids {
        assert_eq!(store.get(&i).unwrap(), Some(entry(i)), "{i:?}");
    }
    assert_eq!(store.list(&SolutionFilter::default()).unwrap().len(), 5);
}

fn list_filters(store: &dyn SolutionStore, _: StoreKind) {
    let all = [
        entry(id(1, 1, 5, 1)),
        entry(id(1, 2, 5, 2)),
        entry(id(2, 1, 5, 3)),
        entry(id(2, 2, 6, 4)),
        entry(id(2, 2, 7, 5)),
    ];
    for e in &all {
        store.put(e).unwrap();
    }
    let pick = |f: SolutionFilter| sorted(store.list(&f).unwrap());
    let want = |idx: &[usize]| sorted(idx.iter().map(|i| all[*i].clone()).collect());
    let by = |bounty: Option<u8>, solver: Option<u8>| SolutionFilter {
        bounty: bounty.map(addr),
        solver: solver.map(addr),
    };
    assert_eq!(pick(SolutionFilter::default()), want(&[0, 1, 2, 3, 4]));
    assert_eq!(pick(by(Some(1), None)), want(&[0, 1]));
    assert_eq!(pick(by(Some(2), None)), want(&[2, 3, 4]));
    assert_eq!(pick(by(None, Some(1))), want(&[0, 2]));
    assert_eq!(pick(by(Some(2), Some(2))), want(&[3, 4]));
    assert_eq!(pick(by(Some(1), Some(1))), want(&[0]));
    assert_eq!(pick(by(Some(3), None)), vec![]);
    assert_eq!(pick(by(Some(1), Some(3))), vec![]);
}

fn pending_commits(store: &dyn SolutionStore, _: StoreKind) {
    let e = entry(id(1, 2, 3, 4));
    store.put(&e).unwrap();
    store.add_pending(&e.id, &attempt(1, 10)).unwrap();
    store.add_pending(&e.id, &attempt(2, 20)).unwrap();
    store.add_pending(&e.id, &attempt(3, 30)).unwrap();
    let got = store.get(&e.id).unwrap().unwrap();
    assert_eq!(
        got.pending,
        vec![attempt(1, 10), attempt(2, 20), attempt(3, 30)],
        "in the order added"
    );
    assert_eq!(got.landed_slot, None);
    assert_eq!(got.solution, e.solution);

    store.clear_pending(&e.id, &[sig(1), sig(3)], None).unwrap();
    let got = store.get(&e.id).unwrap().unwrap();
    assert_eq!(got.pending, vec![attempt(2, 20)], "the others stay");
    assert_eq!(got.landed_slot, None, "no slot was given");
    store.clear_pending(&e.id, &[sig(9)], None).unwrap();
    assert_eq!(
        store.get(&e.id).unwrap().unwrap().pending,
        vec![attempt(2, 20)]
    );
}

fn landed_slot_only_moves_forward(store: &dyn SolutionStore, _: StoreKind) {
    let e = entry(id(1, 2, 3, 4));
    store.put(&e).unwrap();
    store.add_pending(&e.id, &attempt(1, 10)).unwrap();
    store.clear_pending(&e.id, &[sig(1)], Some(50)).unwrap();
    let got = store.get(&e.id).unwrap().unwrap();
    assert_eq!((got.pending.len(), got.landed_slot), (0, Some(50)));
    let slot = || store.get(&e.id).unwrap().unwrap().landed_slot;
    store.clear_pending(&e.id, &[], Some(40)).unwrap();
    assert_eq!(slot(), Some(50), "an earlier slot is not recorded");
    store.clear_pending(&e.id, &[], Some(60)).unwrap();
    assert_eq!(slot(), Some(60), "a later one is");
    store.clear_pending(&e.id, &[], None).unwrap();
    assert_eq!(slot(), Some(60), "none keeps the one held");
}

fn pending_on_an_entry_that_does_not_exist(store: &dyn SolutionStore, _: StoreKind) {
    let missing = id(1, 2, 3, 4);
    match store.add_pending(&missing, &attempt(1, 1)) {
        Err(e) => assert_eq!(e.operation, StoreOperation::Pending, "{e:?}"),
        Ok(()) => panic!("a commit cannot be recorded on an entry that does not exist"),
    }
    store.clear_pending(&missing, &[sig(1)], Some(5)).unwrap();
    assert_eq!(
        store.get(&missing).unwrap(),
        None,
        "clearing creates nothing"
    );
    assert_eq!(store.list(&SolutionFilter::default()).unwrap(), vec![]);
}

fn delete(store: &dyn SolutionStore, _: StoreKind) {
    let (a, b) = (entry(id(1, 2, 3, 4)), entry(id(1, 2, 3, 5)));
    store.put(&a).unwrap();
    store.put(&b).unwrap();
    store.delete(&a.id).unwrap();
    assert_eq!(store.get(&a.id).unwrap(), None);
    assert_eq!(
        store.get(&b.id).unwrap(),
        Some(b.clone()),
        "another identity is untouched"
    );
    store.delete(&a.id).unwrap();
    store.delete(&id(8, 8, 8, 8)).unwrap();
    assert_eq!(store.list(&SolutionFilter::default()).unwrap(), vec![b]);
    assert!(
        store.put(&a).unwrap(),
        "after a delete the identity can be written again"
    );
    assert_eq!(store.get(&a.id).unwrap(), Some(a));
}

fn updates_leave_other_entries_alone(store: &dyn SolutionStore, _: StoreKind) {
    let (a, b) = (entry(id(1, 2, 3, 4)), entry(id(1, 2, 3, 5)));
    store.put(&a).unwrap();
    store.put(&b).unwrap();
    store.add_pending(&a.id, &attempt(1, 10)).unwrap();
    store.clear_pending(&a.id, &[sig(1)], Some(9)).unwrap();
    assert_eq!(store.get(&b.id).unwrap(), Some(b));
}

fn the_solution_is_stored_as_given(store: &dyn SolutionStore, _: StoreKind) {
    for len in [0usize, 1, 16, 81, 256, 300] {
        let mut e = entry(id(1, 2, len as u64, 4));
        e.solution = (0..len).map(|i| (i % 251) as u8).collect();
        store.put(&e).unwrap();
        assert_eq!(
            store.get(&e.id).unwrap().unwrap().solution,
            e.solution,
            "{len} bytes"
        );
    }
}

contract! {
    kind_and_empty_store => kind_and_empty;
    put_and_get_every_field => put_and_get;
    numbers_above_two_to_the_fifty_third => big_numbers;
    put_never_overwrites_an_entry => put_never_overwrites;
    another_identity_is_kept_apart => another_identity_is_another_entry;
    listing_with_filters => list_filters;
    pending_commits_are_recorded_and_cleared => pending_commits;
    the_landed_slot_only_moves_forward => landed_slot_only_moves_forward;
    pending_on_a_missing_entry => pending_on_an_entry_that_does_not_exist;
    delete_an_entry => delete;
    updates_touch_one_entry => updates_leave_other_entries_alone;
    the_solution_bytes_are_kept => the_solution_is_stored_as_given;
}
