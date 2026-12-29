//! The file store: the files of the TypeScript store, damaged files, permissions.
//!
//! The expected text is built by hand from `serializeEntry` in `sdk/ts/src/stores.ts` and the
//! names and modes of `sdk/ts/src/node.ts`: compact JSON, keys in this order, numbers above
//! 2^53 as decimal strings, `landedSlot` last and only when known, the file named
//! `<bounty>.<solver>.<createdSlot>.<hex commitment>.json`, mode 0600.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use super::store_contract::{addr, attempt, entry, id, sig, TempDir};
use sudoku_bounty_sdk::*;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn name_of(id: &SolutionId) -> String {
    format!(
        "{}.{}.{}.{}.json",
        id.bounty,
        id.solver,
        id.created_slot,
        hex(&id.commitment)
    )
}

/// What the TypeScript store writes for `e`, written out by hand.
fn ts_text(e: &StoredSolution) -> String {
    let pending: Vec<String> = e
        .pending
        .iter()
        .map(|p| {
            format!(
                "{{\"signature\":\"{}\",\"lastValidBlockHeight\":\"{}\"}}",
                p.signature, p.last_valid_block_height
            )
        })
        .collect();
    let landed = match e.landed_slot {
        Some(s) => format!(",\"landedSlot\":\"{s}\""),
        None => String::new(),
    };
    format!(
        "{{\"version\":1,\"bounty\":\"{}\",\"solver\":\"{}\",\"createdSlot\":\"{}\",\"commitment\":\"{}\",\"solution\":\"{}\",\"pending\":[{}]{}}}",
        e.id.bounty,
        e.id.solver,
        e.id.created_slot,
        hex(&e.id.commitment),
        hex(&e.solution),
        pending.join(","),
        landed
    )
}

fn store(dir: &Path) -> FileSolutionStore {
    FileSolutionStore::new(dir)
}

fn files(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    v.sort();
    v
}

fn path_of(dir: &Path, e: &StoredSolution) -> PathBuf {
    dir.join(name_of(&e.id))
}

fn one() -> StoredSolution {
    let mut e = entry(id(1, 2, 77, 3));
    e.solution = (1..=16).collect();
    e
}

#[test]
fn a_new_entry_is_written_as_the_typescript_store_writes_it() {
    let t = TempDir::new();
    let e = one();
    assert!(store(&t.0).put(&e).unwrap());
    assert_eq!(files(&t.0), vec![name_of(&e.id)], "one file, no leftovers");
    assert_eq!(fs::read_to_string(path_of(&t.0, &e)).unwrap(), ts_text(&e));
    // The text itself, to catch the helper drifting from the format.
    let text = fs::read_to_string(path_of(&t.0, &e)).unwrap();
    assert!(text.starts_with("{\"version\":1,\"bounty\":\""), "{text}");
    assert!(text.ends_with("\"pending\":[]}"), "{text}");
}

#[test]
fn updates_are_written_as_the_typescript_store_writes_them() {
    let t = TempDir::new();
    let s = store(&t.0);
    let mut e = one();
    s.put(&e).unwrap();
    s.add_pending(&e.id, &attempt(5, (1u64 << 53) + 1)).unwrap();
    e.pending.push(attempt(5, (1u64 << 53) + 1));
    assert_eq!(fs::read_to_string(path_of(&t.0, &e)).unwrap(), ts_text(&e));
    s.add_pending(&e.id, &attempt(6, 20)).unwrap();
    e.pending.push(attempt(6, 20));
    assert_eq!(fs::read_to_string(path_of(&t.0, &e)).unwrap(), ts_text(&e));
    s.clear_pending(&e.id, &[sig(5)], Some(u64::MAX)).unwrap();
    e.pending.remove(0);
    e.landed_slot = Some(u64::MAX);
    let text = fs::read_to_string(path_of(&t.0, &e)).unwrap();
    assert_eq!(text, ts_text(&e));
    assert!(
        text.ends_with(&format!("\"landedSlot\":\"{}\"}}", u64::MAX)),
        "{text}"
    );
    assert_eq!(
        files(&t.0),
        vec![name_of(&e.id)],
        "no temporary file is left"
    );
}

#[test]
fn a_file_written_by_the_typescript_store_is_read() {
    let t = TempDir::new();
    let mut e = entry(id(4, 5, 1_234_567_890_123, 0xab));
    e.solution = vec![1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1];
    e.pending = vec![attempt(1, 99), attempt(2, 100)];
    e.landed_slot = Some(555);
    fs::write(path_of(&t.0, &e), ts_text(&e)).unwrap();
    let s = store(&t.0);
    assert_eq!(s.get(&e.id).unwrap(), Some(e.clone()));
    assert_eq!(s.list(&SolutionFilter::default()).unwrap(), vec![e.clone()]);
    // And it can be updated from here.
    s.add_pending(&e.id, &attempt(3, 101)).unwrap();
    assert_eq!(s.get(&e.id).unwrap().unwrap().pending.len(), 3);
}

#[test]
fn a_file_that_names_its_numbers_as_the_typescript_store_does() {
    // A literal, to read what `JSON.stringify` of bigint strings looks like.
    let t = TempDir::new();
    let (b, s) = (addr(7), addr(8));
    let sg = sig(9);
    let text = format!(
        "{{\"version\":1,\"bounty\":\"{b}\",\"solver\":\"{s}\",\"createdSlot\":\"18446744073709551615\",\"commitment\":\"{c}\",\"solution\":\"0102030401020304\",\"pending\":[{{\"signature\":\"{sg}\",\"lastValidBlockHeight\":\"9007199254740993\"}}],\"landedSlot\":\"18446744073709551614\"}}",
        c = "0f".repeat(32)
    );
    let identity = SolutionId {
        bounty: b,
        solver: s,
        created_slot: u64::MAX,
        commitment: [0x0f; 32],
    };
    fs::write(t.0.join(name_of(&identity)), &text).unwrap();
    let got = store(&t.0).get(&identity).unwrap().unwrap();
    assert_eq!(got.solution, vec![1, 2, 3, 4, 1, 2, 3, 4]);
    assert_eq!(
        got.pending,
        vec![SignedAttempt {
            signature: sg,
            last_valid_block_height: 9_007_199_254_740_993
        }]
    );
    assert_eq!(got.landed_slot, Some(u64::MAX - 1));
}

#[test]
fn an_entry_without_pending_commits_reads_as_having_none() {
    let t = TempDir::new();
    let e = one();
    let text = ts_text(&e).replace(",\"pending\":[]", "");
    assert!(!text.contains("pending"));
    fs::write(path_of(&t.0, &e), text).unwrap();
    assert_eq!(store(&t.0).get(&e.id).unwrap(), Some(e));
}

#[test]
fn the_file_is_readable_by_its_owner_only() {
    let t = TempDir::new();
    let s = store(&t.0);
    let e = one();
    s.put(&e).unwrap();
    let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&path_of(&t.0, &e)), 0o600, "a new entry");
    s.add_pending(&e.id, &attempt(1, 1)).unwrap();
    assert_eq!(mode(&path_of(&t.0, &e)), 0o600, "after an update");
    s.clear_pending(&e.id, &[sig(1)], Some(1)).unwrap();
    assert_eq!(mode(&path_of(&t.0, &e)), 0o600, "after another");
}

#[test]
fn a_second_put_does_not_touch_the_file() {
    let t = TempDir::new();
    let s = store(&t.0);
    let e = one();
    s.put(&e).unwrap();
    let before = fs::read(path_of(&t.0, &e)).unwrap();
    let mut other = e.clone();
    other.solution = vec![4; 16];
    assert!(!s.put(&other).unwrap());
    assert_eq!(fs::read(path_of(&t.0, &e)).unwrap(), before);
    assert_eq!(files(&t.0), vec![name_of(&e.id)]);
}

#[test]
fn the_directory_is_created_with_its_parents() {
    let t = TempDir::new();
    let nested = t.0.join("a").join("b").join("c");
    let s = store(&nested);
    let e = one();
    assert!(s.put(&e).unwrap());
    assert!(nested.is_dir());
    assert_eq!(s.get(&e.id).unwrap(), Some(e));
}

#[test]
fn a_directory_that_does_not_exist_holds_nothing() {
    let t = TempDir::new();
    let s = store(&t.0.join("missing"));
    assert_eq!(s.list(&SolutionFilter::default()).unwrap(), vec![]);
    assert_eq!(s.get(&id(1, 2, 3, 4)).unwrap(), None);
    s.delete(&id(1, 2, 3, 4)).unwrap();
    s.clear_pending(&id(1, 2, 3, 4), &[], None).unwrap();
    assert!(
        !t.0.join("missing").exists(),
        "reading creates no directory"
    );
}

#[test]
fn files_that_are_not_entries_are_ignored_by_a_listing() {
    let t = TempDir::new();
    let e = one();
    store(&t.0).put(&e).unwrap();
    fs::write(t.0.join("notes.txt"), "hello").unwrap();
    fs::write(t.0.join("other.json"), "{\"version\":1}").unwrap();
    fs::write(t.0.join("array.json"), "[]").unwrap();
    assert_eq!(
        store(&t.0).list(&SolutionFilter::default()).unwrap(),
        vec![e]
    );
    assert!(t.0.join("notes.txt").exists(), "and left where they are");
}

#[test]
fn an_entry_of_another_version_is_not_read() {
    let t = TempDir::new();
    let e = one();
    for version in ["2", "0", "\"1\"", "null"] {
        let text = ts_text(&e).replace("\"version\":1", &format!("\"version\":{version}"));
        fs::write(path_of(&t.0, &e), text).unwrap();
        assert_eq!(store(&t.0).get(&e.id).unwrap(), None, "version {version}");
        assert_eq!(
            store(&t.0).list(&SolutionFilter::default()).unwrap(),
            vec![],
            "version {version}"
        );
    }
}

#[test]
fn a_truncated_file_is_not_an_entry() {
    let t = TempDir::new();
    let e = one();
    let text = ts_text(&e);
    let s = store(&t.0);
    for cut in (0..text.len()).step_by(7).chain([0, text.len() - 1]) {
        fs::write(path_of(&t.0, &e), &text.as_bytes()[..cut]).unwrap();
        assert_eq!(s.get(&e.id).unwrap(), None, "cut at {cut}");
        assert_eq!(
            s.list(&SolutionFilter::default()).unwrap(),
            vec![],
            "cut at {cut}"
        );
    }
    // Bytes that are not text.
    fs::write(path_of(&t.0, &e), [0xffu8, 0xfe, 0x00, 0x80]).unwrap();
    assert_eq!(s.get(&e.id).unwrap(), None);
    assert_eq!(s.list(&SolutionFilter::default()).unwrap(), vec![]);
}

#[test]
fn a_truncated_file_does_not_hide_the_others_in_a_listing() {
    let t = TempDir::new();
    let (good, bad) = (one(), entry(id(9, 9, 9, 9)));
    let s = store(&t.0);
    s.put(&good).unwrap();
    fs::write(path_of(&t.0, &bad), &ts_text(&bad).as_bytes()[..30]).unwrap();
    assert_eq!(s.list(&SolutionFilter::default()).unwrap(), vec![good]);
}

#[test]
fn a_put_over_a_truncated_file_keeps_its_bytes_and_writes_the_entry() {
    let t = TempDir::new();
    let e = one();
    let cut = ts_text(&e).as_bytes()[..40].to_vec();
    fs::write(path_of(&t.0, &e), &cut).unwrap();
    let s = store(&t.0);
    assert!(
        s.put(&e).unwrap(),
        "the damaged file does not block the entry"
    );
    assert_eq!(s.get(&e.id).unwrap(), Some(e.clone()));
    let aside: Vec<String> = files(&t.0)
        .into_iter()
        .filter(|n| *n != name_of(&e.id))
        .collect();
    assert_eq!(
        aside.len(),
        1,
        "the old bytes are kept in one file: {aside:?}"
    );
    assert!(
        aside[0].starts_with(&format!("{}.unreadable-", name_of(&e.id))),
        "{aside:?}"
    );
    assert_eq!(fs::read(t.0.join(&aside[0])).unwrap(), cut, "never deleted");
    // Not an entry, so it is not listed.
    assert_eq!(s.list(&SolutionFilter::default()).unwrap(), vec![e]);
}

#[test]
fn an_empty_file_is_set_aside_like_a_truncated_one() {
    let t = TempDir::new();
    let e = one();
    fs::write(path_of(&t.0, &e), b"").unwrap();
    assert!(store(&t.0).put(&e).unwrap());
    assert_eq!(files(&t.0).len(), 2);
    assert_eq!(store(&t.0).get(&e.id).unwrap(), Some(e));
}

#[test]
fn two_damaged_files_in_a_row_are_both_kept() {
    let t = TempDir::new();
    let e = one();
    let s = store(&t.0);
    fs::write(path_of(&t.0, &e), b"{\"vers").unwrap();
    assert!(s.put(&e).unwrap());
    s.delete(&e.id).unwrap();
    fs::write(path_of(&t.0, &e), b"{\"version\"").unwrap();
    assert!(s.put(&e).unwrap());
    let aside = files(&t.0)
        .into_iter()
        .filter(|n| n.contains(".unreadable-"))
        .count();
    assert_eq!(aside, 2);
}

#[test]
fn a_directory_that_cannot_be_written_fails_a_put_with_write_if_permissions_are_enforced() {
    let t = TempDir::new();
    let dir = t.0.join("ro");
    fs::create_dir(&dir).unwrap();
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o555)).unwrap();
    if fs::write(dir.join("probe"), b"x").is_ok() {
        // Running with rights that ignore permissions (root): the case cannot be made. The test
        // then returns without asserting, and says so on stderr with a line that starts with
        // `NOT RUN:`. `cargo test -- --show-output` prints it for a passing test too; the name
        // of the test also says that it depends on the rights of the process.
        let _ = fs::remove_file(dir.join("probe"));
        eprintln!(
            "NOT RUN: a_directory_that_cannot_be_written_fails_a_put_with_write: \
             this process can write to a read-only directory"
        );
        return;
    }
    let e = one();
    let s = store(&dir);
    match s.put(&e) {
        Err(err) => assert_eq!(err.operation, StoreOperation::Write, "{err:?}"),
        Ok(w) => panic!("a read-only directory accepted a write: {w}"),
    }
    assert_eq!(
        fs::read_dir(&dir).unwrap().count(),
        0,
        "nothing was left behind"
    );
    // Reading from it still works.
    assert_eq!(s.list(&SolutionFilter::default()).unwrap(), vec![]);
}

#[test]
fn an_entry_in_a_read_only_directory_can_be_read_but_not_updated_if_permissions_are_enforced() {
    let t = TempDir::new();
    let e = one();
    let s = store(&t.0);
    s.put(&e).unwrap();
    fs::set_permissions(&t.0, fs::Permissions::from_mode(0o555)).unwrap();
    if fs::write(t.0.join("probe"), b"x").is_ok() {
        // As above: a line starting `NOT RUN:` on stderr marks the early return.
        let _ = fs::remove_file(t.0.join("probe"));
        eprintln!(
            "NOT RUN: an_entry_in_a_read_only_directory_can_be_read_but_not_updated: \
             this process can write to a read-only directory"
        );
        return;
    }
    assert_eq!(s.get(&e.id).unwrap(), Some(e.clone()));
    match s.add_pending(&e.id, &attempt(1, 1)) {
        Err(err) => assert_eq!(err.operation, StoreOperation::Pending, "{err:?}"),
        Ok(()) => panic!("an update in a read-only directory"),
    }
    match s.delete(&e.id) {
        Err(err) => assert_eq!(err.operation, StoreOperation::Delete, "{err:?}"),
        Ok(()) => panic!("a delete in a read-only directory"),
    }
    assert_eq!(s.get(&e.id).unwrap(), Some(e), "the entry is as it was");
}

#[test]
fn a_file_in_place_of_the_directory_is_an_error_of_the_right_operation() {
    let t = TempDir::new();
    let blocker = t.0.join("file");
    fs::write(&blocker, b"x").unwrap();
    let s = store(&blocker);
    match s.put(&one()) {
        Err(err) => assert_eq!(err.operation, StoreOperation::Write, "{err:?}"),
        Ok(w) => panic!("put into a file: {w}"),
    }
    match s.list(&SolutionFilter::default()) {
        Err(err) => assert_eq!(err.operation, StoreOperation::Read, "{err:?}"),
        Ok(v) => panic!("list of a file: {v:?}"),
    }
    assert_eq!(fs::read(&blocker).unwrap(), b"x", "the file is untouched");
}

#[test]
fn the_name_of_the_file_follows_the_identity() {
    let t = TempDir::new();
    let s = store(&t.0);
    let a = entry(id(1, 2, 3, 4));
    let b = entry(id(1, 2, 4, 4));
    let c = entry(id(1, 2, 3, 5));
    for e in [&a, &b, &c] {
        s.put(e).unwrap();
    }
    let mut want = vec![name_of(&a.id), name_of(&b.id), name_of(&c.id)];
    want.sort();
    assert_eq!(files(&t.0), want);
    assert!(name_of(&a.id).ends_with(&format!(".3.{}.json", "04".repeat(32))));
}

#[test]
fn a_store_over_the_same_directory_sees_what_another_wrote() {
    let t = TempDir::new();
    let e = one();
    store(&t.0).put(&e).unwrap();
    assert_eq!(store(&t.0).get(&e.id).unwrap(), Some(e));
}

// ---- leftovers of a crash, and several writers ----

/// The names a write leaves behind when the process dies half way: the temporary file of an
/// update and the temporary file of a new entry, of this SDK and of the TypeScript one.
fn leftovers(e: &StoredSolution) -> Vec<String> {
    let name = name_of(&e.id);
    vec![
        format!("{name}.tmp"),
        format!("{name}.new-4242-0-deadbeef"),
        format!("{name}.new-1700000000000-1"),
    ]
}

#[test]
fn a_leftover_temporary_file_is_never_read_as_an_entry() {
    let t = TempDir::new();
    let e = one();
    let mut other = e.clone();
    other.solution = vec![4; 16];
    for name in leftovers(&e) {
        // A complete entry that was never put in place, and a cut one.
        fs::write(t.0.join(&name), ts_text(&other)).unwrap();
        fs::write(
            t.0.join(format!("{name}.cut")),
            &ts_text(&other).as_bytes()[..50],
        )
        .unwrap();
    }
    let s = store(&t.0);
    assert_eq!(s.get(&e.id).unwrap(), None);
    assert_eq!(s.list(&SolutionFilter::default()).unwrap(), vec![]);
    assert_eq!(
        s.list(&SolutionFilter {
            bounty: Some(e.id.bounty),
            solver: None
        })
        .unwrap(),
        vec![]
    );
}

#[test]
fn a_leftover_temporary_file_does_not_block_a_write() {
    let t = TempDir::new();
    let e = one();
    let mut other = e.clone();
    other.solution = vec![4; 16];
    for name in leftovers(&e) {
        fs::write(t.0.join(name), ts_text(&other)).unwrap();
    }
    let s = store(&t.0);
    assert!(s.put(&e).unwrap(), "the entry is new");
    assert_eq!(
        s.get(&e.id).unwrap(),
        Some(e.clone()),
        "not the solution of the leftover"
    );
    // An update goes through the same temporary name as the leftover.
    s.add_pending(&e.id, &attempt(1, 5)).unwrap();
    s.clear_pending(&e.id, &[sig(1)], Some(9)).unwrap();
    let got = s.get(&e.id).unwrap().unwrap();
    assert_eq!(
        (got.solution, got.pending.len(), got.landed_slot),
        (e.solution.clone(), 0, Some(9))
    );
    assert_eq!(s.list(&SolutionFilter::default()).unwrap().len(), 1);
}

#[test]
fn a_cut_leftover_does_not_block_an_update() {
    let t = TempDir::new();
    let e = one();
    let s = store(&t.0);
    s.put(&e).unwrap();
    fs::write(t.0.join(format!("{}.tmp", name_of(&e.id))), b"{\"vers").unwrap();
    s.add_pending(&e.id, &attempt(1, 5)).unwrap();
    assert_eq!(s.get(&e.id).unwrap().unwrap().pending, vec![attempt(1, 5)]);
}

/// Every `.json` file in `dir` is a whole entry, and nothing else is there.
#[track_caller]
fn only_whole_files(dir: &Path, expected: usize) {
    let names = files(dir);
    assert_eq!(names.len(), expected, "files: {names:?}");
    for name in names {
        assert!(name.ends_with(".json"), "a leftover: {name}");
        let text = fs::read_to_string(dir.join(&name)).unwrap();
        let ok = serde_json_like_whole(&text);
        assert!(ok, "{name} is not whole: {text:?}");
    }
}

/// A whole entry starts with the version and ends with its closing brace, and the store reads it.
fn serde_json_like_whole(text: &str) -> bool {
    text.starts_with('{') && text.ends_with('}') && text.contains("\"solution\"")
}

#[test]
fn two_stores_on_one_directory_write_the_same_and_different_entries_from_threads() {
    let t = TempDir::new();
    let dir = t.0.clone();
    let shared = id(1, 2, 3, 4);
    let wins = std::sync::atomic::AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for thread in 0..8u8 {
            let dir = dir.clone();
            let wins = &wins;
            scope.spawn(move || {
                // Two store objects, as two processes would have.
                let s = FileSolutionStore::new(&dir);
                for round in 0..20u8 {
                    let mut same = entry(shared);
                    same.solution = vec![thread % 4 + 1; 16 + usize::from(thread)];
                    if s.put(&same).unwrap() {
                        wins.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    }
                    // A distinct entry for each (thread, round).
                    let own = entry(id(10 + thread, 2, u64::from(round), 5));
                    assert!(s.put(&own).unwrap());
                    // Readers meanwhile see whole entries or nothing, never an error.
                    s.list(&SolutionFilter::default()).unwrap();
                    s.get(&shared).unwrap();
                }
            });
        }
    });
    assert_eq!(
        wins.load(std::sync::atomic::Ordering::SeqCst),
        1,
        "one writer of the shared entry"
    );
    only_whole_files(&dir, 1 + 8 * 20);
    let s = store(&dir);
    assert_eq!(
        s.list(&SolutionFilter::default()).unwrap().len(),
        1 + 8 * 20
    );
    let got = s
        .get(&shared)
        .unwrap()
        .expect("the shared entry is readable");
    assert!(
        got.solution.iter().all(|v| *v == got.solution[0]),
        "one writer's solution, whole"
    );
}

#[test]
fn several_threads_updating_entries_leave_whole_files() {
    let t = TempDir::new();
    let dir = t.0.clone();
    let shared = entry(id(1, 2, 3, 4));
    let s = store(&dir);
    s.put(&shared).unwrap();
    let own: Vec<StoredSolution> = (0..8u8).map(|i| entry(id(20 + i, 2, 3, 4))).collect();
    for e in &own {
        s.put(e).unwrap();
    }
    std::thread::scope(|scope| {
        for (n, mine) in own.iter().enumerate() {
            let dir = dir.clone();
            let (shared, mine) = (shared.id, mine.id);
            scope.spawn(move || {
                let s = FileSolutionStore::new(&dir);
                for round in 0..30u8 {
                    let n = u8::try_from(n).unwrap();
                    // Updates of one's own entry are all kept; those of the shared one are not
                    // coordinated, but must not break the file.
                    s.add_pending(&mine, &attempt(n * 30 + round, 1)).unwrap();
                    let _ = s.add_pending(&shared, &attempt(n, u64::from(round)));
                    let _ = s.clear_pending(&shared, &[sig(n)], Some(u64::from(round)));
                }
            });
        }
    });
    only_whole_files(&dir, 9);
    let s = store(&dir);
    for e in &own {
        assert_eq!(
            s.get(&e.id).unwrap().unwrap().pending.len(),
            30,
            "{:?}",
            e.id
        );
    }
    let got = s
        .get(&shared.id)
        .unwrap()
        .expect("the shared entry is still an entry");
    assert_eq!(got.solution, shared.solution);
}
