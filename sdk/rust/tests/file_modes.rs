//! Spec 7.2 "Solution storage": the file store creates its directories and files readable and
//! writable by their owner only, whatever the umask is, and changes no directory that exists.
//!
//! The umask belongs to the process, so this is a test target of its own, and the store is
//! driven by a child process that the shell starts under the umask the test wants: the child is
//! this same binary, running `child_writes_the_store`, which does nothing unless a directory is
//! given in the environment.

#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use solana_address::Address;
use solana_signature::Signature;
use sudoku_bounty_sdk::*;

const DIRECTORY: &str = "SUDOKU_STORE_MODES_DIRECTORY";

fn identity() -> SolutionId {
    SolutionId {
        bounty: Address::new_from_array([1; 32]),
        solver: Address::new_from_array([2; 32]),
        created_slot: 10,
        commitment: [7; 32],
    }
}

/// Run by the parent tests below, under their umask. Saves an entry, records a commit on it and
/// settles it, so that every write of the store has run.
#[test]
fn child_writes_the_store() {
    let Ok(directory) = std::env::var(DIRECTORY) else {
        return;
    };
    let store = FileSolutionStore::new(PathBuf::from(directory));
    let id = identity();
    let entry = StoredSolution {
        id,
        solution: vec![1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1],
        pending: Vec::new(),
        landed_slot: None,
    };
    assert_eq!(store.put(&entry), Ok(true));
    let attempt = SignedAttempt {
        signature: Signature::from([3; 64]),
        last_valid_block_height: 9,
    };
    store.add_pending(&id, &attempt).unwrap();
    store
        .clear_pending(&id, &[attempt.signature], Some(11))
        .unwrap();
}

struct Scratch(PathBuf);

impl Scratch {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let path = std::env::temp_dir().join(format!(
            "sudoku-store-modes-{tag}-{}-{nanos:x}",
            std::process::id()
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn mode_of(path: &Path) -> u32 {
    fs::metadata(path).unwrap().permissions().mode() & 0o777
}

/// Runs the store's child process under `umask` (octal) with the store in `directory`.
fn run_child(umask: &str, directory: &Path) {
    let me = std::env::current_exe().unwrap();
    let output = Command::new("sh")
        .arg("-c")
        .arg(format!(
            "umask {umask} && exec \"$0\" --exact child_writes_the_store --test-threads=1"
        ))
        .arg(me)
        .env(DIRECTORY, directory)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "the child failed:\n{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        String::from_utf8_lossy(&output.stdout).contains("1 passed"),
        "the child did not run its test:\n{}",
        String::from_utf8_lossy(&output.stdout)
    );
}

#[test]
fn every_missing_directory_is_0700_and_every_file_is_the_owners_under_a_permissive_umask() {
    let root = Scratch::new("new");
    let store = root.0.join("a/b/c/solutions");
    run_child("000", &store);
    for dir in ["a", "a/b", "a/b/c", "a/b/c/solutions"] {
        assert_eq!(
            format!("{:o}", mode_of(&root.0.join(dir))),
            "700",
            "the mode of {dir}"
        );
    }
    let names: Vec<_> = fs::read_dir(&store)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    assert_eq!(names.iter().filter(|n| n.ends_with(".json")).count(), 1);
    for name in &names {
        let mode = mode_of(&store.join(name));
        assert_eq!(mode & 0o077, 0, "{name} is open to others: {mode:o}");
        assert_eq!(mode & 0o600, 0o600, "{name} is the owner's: {mode:o}");
    }
    assert!(
        names.iter().all(|n| n.ends_with(".json")),
        "a temporary file is left: {names:?}"
    );
}

#[test]
fn a_directory_that_exists_keeps_its_mode() {
    let root = Scratch::new("kept");
    let keep = root.0.join("keep");
    let solutions = keep.join("solutions");
    fs::create_dir_all(&solutions).unwrap();
    fs::set_permissions(&keep, fs::Permissions::from_mode(0o755)).unwrap();
    fs::set_permissions(&solutions, fs::Permissions::from_mode(0o750)).unwrap();
    run_child("000", &solutions);
    assert_eq!(format!("{:o}", mode_of(&keep)), "755");
    assert_eq!(format!("{:o}", mode_of(&solutions)), "750");
    // A missing directory below an existing one is private; the existing one is left alone.
    let more = keep.join("more/solutions");
    run_child("000", &more);
    assert_eq!(format!("{:o}", mode_of(&keep)), "755");
    assert_eq!(format!("{:o}", mode_of(&keep.join("more"))), "700");
    assert_eq!(format!("{:o}", mode_of(&more)), "700");
}

#[test]
fn under_an_umask_that_takes_the_owners_bits_away_a_directory_is_still_0700() {
    let root = Scratch::new("strict");
    run_child("277", &root.0.join("x/solutions"));
    assert_eq!(format!("{:o}", mode_of(&root.0.join("x"))), "700");
    assert_eq!(format!("{:o}", mode_of(&root.0.join("x/solutions"))), "700");
}

#[test]
fn also_under_the_usual_umask() {
    let root = Scratch::new("usual");
    run_child("022", &root.0.join("x/solutions"));
    assert_eq!(format!("{:o}", mode_of(&root.0.join("x"))), "700");
    assert_eq!(format!("{:o}", mode_of(&root.0.join("x/solutions"))), "700");
}
