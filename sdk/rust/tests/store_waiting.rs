//! Spec 7.2 "Solution storage": a file that is not an entry is read again for up to half a second
//! before it is taken for a damaged one and set aside. Another thread that uses `std::fs`
//! directly plays the other process that is still writing the file.
//!
//! A test target of its own, on purpose. The saves of all stores of one process run one after
//! another, so in a binary where other tests also save, the save under test may not have started
//! when these tests look at it, and broken code (one that never reads the file again) would pass
//! because the file is still in place for the wrong reason. Here nothing else saves, and the
//! three tests take a lock so that they run one after another too.
//!
//! Not reachable from here: a file system without hard links, and a save held back while it
//! writes the entry's own file. The TypeScript tests (`sdk/ts/tests/landing/store-races.test.ts`)
//! cover those with a mocked `link`.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use solana_address::Address;
use sudoku_bounty_sdk::*;

static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

/// Held for a whole test. A test that failed poisons it, which the next one ignores.
fn one_at_a_time() -> MutexGuard<'static, ()> {
    ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner)
}

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        static N: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "sudoku-sdk-waiting-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn entry_with(cell: u8) -> StoredSolution {
    StoredSolution {
        id: SolutionId {
            bounty: Address::new_from_array([1; 32]),
            solver: Address::new_from_array([2; 32]),
            created_slot: 77,
            commitment: [3; 32],
        },
        solution: vec![cell; 16],
        pending: vec![],
        landed_slot: None,
    }
}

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

struct Case {
    dir: TempDir,
    theirs: StoredSolution,
    target: PathBuf,
}

fn case() -> Case {
    let dir = TempDir::new();
    let theirs = entry_with(1);
    let target = dir.0.join(name_of(&theirs.id));
    Case {
        dir,
        theirs,
        target,
    }
}

/// The text another writer would put in the entry's file: what the store itself writes.
fn whole_text(e: &StoredSolution) -> Vec<u8> {
    let scratch = TempDir::new();
    assert!(FileSolutionStore::new(&scratch.0).put(e).unwrap());
    fs::read(scratch.0.join(name_of(&e.id))).unwrap()
}

/// Runs `put` on a thread and returns a flag that says whether it has finished.
fn put_in_background(
    dir: &Path,
    e: StoredSolution,
) -> (
    Arc<AtomicBool>,
    thread::JoinHandle<Result<bool, StoreError>>,
) {
    let done = Arc::new(AtomicBool::new(false));
    let flag = done.clone();
    let dir = dir.to_path_buf();
    let handle = thread::spawn(move || {
        let r = FileSolutionStore::new(&dir).put(&e);
        flag.store(true, Ordering::SeqCst);
        r
    });
    (done, handle)
}

/// How long the tests look away from the save before they look at it. Half a second is what the
/// save waits, so a look at a quarter of a second tells waiting code from code that gives up
/// early, with room on both sides.
const LOOK_AT: Duration = Duration::from_millis(250);

/// The save under test gives up on a file that is not an entry after half a second. A check or
/// a write that comes later than this after the save started proves nothing about correct code
/// (the test's own thread was woken late).
const ON_TIME: Duration = Duration::from_millis(400);

/// The most a save may take to end, after the check, when nothing else saves: half a second
/// plus room for a very busy machine.
const AT_MOST: Duration = Duration::from_secs(10);

/// Runs a case until it was on time. `case` returns false when it noticed it was late, after
/// cleaning up its thread; the next try starts from a fresh directory.
fn until_on_time(what: &str, mut case: impl FnMut() -> bool) {
    for _ in 0..8 {
        if case() {
            return;
        }
    }
    panic!("{what}: the machine was too slow to observe this case in time, 8 attempts in a row");
}

/// Ends a case that came late: waits for the save to end and reports it as not observed.
macro_rules! late {
    ($start:expr, $handle:expr) => {
        if $start.elapsed() > ON_TIME {
            let _ = $handle.join();
            return false;
        }
    };
}

#[test]
fn a_file_that_is_empty_or_cut_at_first_and_whole_a_moment_later_is_that_entry() {
    let _turn = one_at_a_time();
    for (name, keep) in [("empty", 0usize), ("cut", 40)] {
        until_on_time(name, || {
            let c = case();
            let whole = whole_text(&c.theirs);
            fs::write(&c.target, &whole[..keep]).unwrap();
            let start = Instant::now();
            let mut mine = entry_with(2);
            mine.id = c.theirs.id;
            let (done, handle) = put_in_background(&c.dir.0, mine);
            thread::sleep(LOOK_AT);
            let in_place = fs::read(&c.target).ok();
            let finished = done.load(Ordering::SeqCst);
            late!(start, handle);
            assert_eq!(
                in_place.as_deref(),
                Some(&whole[..keep]),
                "{name}: the file was set aside or replaced while it was still being written"
            );
            assert!(
                !finished,
                "{name}: the save gave up on a file that was still being written"
            );
            fs::write(&c.target, &whole).unwrap();
            late!(start, handle);
            assert!(
                !handle.join().unwrap().unwrap(),
                "{name}: reported created over another writer's entry"
            );
            assert!(start.elapsed() < AT_MOST, "{name}: the save took too long");
            assert_eq!(
                files(&c.dir.0),
                vec![name_of(&c.theirs.id)],
                "{name}: set aside"
            );
            assert_eq!(fs::read(&c.target).unwrap(), whole, "{name}");
            let got = FileSolutionStore::new(&c.dir.0).get(&c.theirs.id).unwrap();
            assert_eq!(
                got,
                Some(c.theirs.clone()),
                "{name}: the entry that is stored"
            );
            true
        });
    }
}

#[test]
fn a_file_that_stays_damaged_is_set_aside_with_its_bytes_after_waiting_and_the_entry_is_written() {
    let _turn = one_at_a_time();
    until_on_time("stays damaged", || {
        let c = case();
        let damaged = b"{\"version\":1,\"boun".to_vec();
        fs::write(&c.target, &damaged).unwrap();
        let mut mine = entry_with(2);
        mine.id = c.theirs.id;
        let start = Instant::now();
        let (done, handle) = put_in_background(&c.dir.0, mine.clone());
        thread::sleep(LOOK_AT);
        let in_place = fs::read(&c.target).ok();
        let finished = done.load(Ordering::SeqCst);
        late!(start, handle);
        assert_eq!(
            in_place.as_deref(),
            Some(&damaged[..]),
            "set aside before the file was read again"
        );
        assert!(!finished, "the save ended before the file was read again");
        assert!(handle.join().unwrap().unwrap(), "the entry is written");
        assert!(
            start.elapsed() < AT_MOST,
            "the save waited too long for a damaged file"
        );
        let names = files(&c.dir.0);
        let aside: Vec<&String> = names
            .iter()
            .filter(|n| n.contains(".unreadable-"))
            .collect();
        assert_eq!(names.len(), 2, "{names:?}");
        assert_eq!(aside.len(), 1, "{names:?}");
        assert!(aside[0].starts_with(&format!("{}.unreadable-", name_of(&mine.id))));
        assert_eq!(
            fs::read(c.dir.0.join(aside[0])).unwrap(),
            damaged,
            "never deleted"
        );
        assert_eq!(
            FileSolutionStore::new(&c.dir.0).get(&mine.id).unwrap(),
            Some(mine)
        );
        true
    });
}

#[test]
fn a_damaged_file_that_disappears_meanwhile_leaves_room_for_the_entry() {
    let _turn = one_at_a_time();
    until_on_time("disappears", || {
        let c = case();
        fs::write(&c.target, b"").unwrap();
        let mut mine = entry_with(2);
        mine.id = c.theirs.id;
        let start = Instant::now();
        let (done, handle) = put_in_background(&c.dir.0, mine.clone());
        thread::sleep(LOOK_AT);
        let there = c.target.exists();
        let finished = done.load(Ordering::SeqCst);
        late!(start, handle);
        assert!(
            there && !finished,
            "set aside before the file was read again"
        );
        fs::remove_file(&c.target).unwrap();
        late!(start, handle);
        assert!(handle.join().unwrap().unwrap(), "the entry is written");
        assert!(start.elapsed() < AT_MOST, "the save took too long");
        assert_eq!(
            files(&c.dir.0),
            vec![name_of(&mine.id)],
            "nothing set aside"
        );
        assert_eq!(
            FileSolutionStore::new(&c.dir.0).get(&mine.id).unwrap(),
            Some(mine)
        );
        true
    });
}
