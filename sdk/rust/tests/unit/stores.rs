//! Spec 7.2 "Solution storage": the file store creates a temporary file exclusively and under a
//! name with a random part, so that a link placed there by another user is not followed.
//!
//! Compiled into `stores.rs`, to reach the functions that take the temporary name as a
//! parameter (`create_via`, `replace_via`) and the one that makes it (`unique`).

use super::*;

use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "sudoku-stores-unit-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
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

fn entry() -> StoredSolution {
    StoredSolution {
        id: SolutionId {
            bounty: Address::new_from_array([1; 32]),
            solver: Address::new_from_array([2; 32]),
            created_slot: 10,
            commitment: [7; 32],
        },
        solution: vec![1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1],
        pending: Vec::new(),
        landed_slot: None,
    }
}

#[cfg(unix)]
mod links {
    use super::*;
    use std::os::unix::fs::symlink;

    /// A link at the temporary name, to a file that exists (`Some`) or does not (`None`).
    fn plant(dir: &Path, victim: Option<&str>) -> (PathBuf, PathBuf) {
        let target = dir.join("entry.json");
        let temporary = dir.join("entry.json.new-1-guessed");
        let victim_path = dir.join("victim.txt");
        if let Some(text) = victim {
            fs::write(&victim_path, text).unwrap();
        }
        symlink(&victim_path, &temporary).unwrap();
        (target, victim_path)
    }

    #[test]
    fn a_create_does_not_follow_a_link_at_its_temporary_name() {
        for existing in [Some("precious"), None] {
            let scratch = Scratch::new();
            let (target, victim) = plant(&scratch.0, existing);
            let temporary = scratch.0.join("entry.json.new-1-guessed");
            let result = FileSolutionStore::create_via(&target, &serialize(&entry()), &temporary);
            assert!(
                result.is_err(),
                "a name that is taken is not used: {result:?}"
            );
            match existing {
                Some(text) => assert_eq!(fs::read_to_string(&victim).unwrap(), text),
                None => assert!(!victim.exists(), "the link's target was created"),
            }
            assert!(!target.exists(), "no entry was made through the link");
        }
    }

    #[test]
    fn an_update_does_not_follow_a_link_at_its_temporary_name() {
        for existing in [Some("precious"), None] {
            let scratch = Scratch::new();
            let store = FileSolutionStore::new(scratch.0.clone());
            let (target, victim) = plant(&scratch.0, existing);
            fs::write(&target, "the old entry").unwrap();
            let temporary = scratch.0.join("entry.json.new-1-guessed");
            let result = store.replace_via(&target, &temporary, &entry());
            assert!(
                result.is_err(),
                "a name that is taken is not used: {result:?}"
            );
            match existing {
                Some(text) => assert_eq!(fs::read_to_string(&victim).unwrap(), text),
                None => assert!(!victim.exists(), "the link's target was created"),
            }
            assert_eq!(
                fs::read_to_string(&target).unwrap(),
                "the old entry",
                "the entry is as it was"
            );
        }
    }

    #[test]
    fn without_a_link_the_same_names_work() {
        // The control: the two functions do what they are for when the name is free.
        let scratch = Scratch::new();
        let store = FileSolutionStore::new(scratch.0.clone());
        let target = store.path(&entry().id);
        let created = FileSolutionStore::create_via(
            &target,
            &serialize(&entry()),
            &scratch.0.join("entry.json.new-1-free"),
        );
        assert!(matches!(created, Ok(true)), "{created:?}");
        let mut changed = entry();
        changed.landed_slot = Some(5);
        store
            .replace_via(&target, &scratch.0.join("entry.json.tmp-1-free"), &changed)
            .unwrap();
        assert_eq!(
            store.get(&entry().id).unwrap().unwrap().landed_slot,
            Some(5)
        );
    }
}

#[test]
fn temporary_names_hold_at_least_64_bits_of_randomness_and_no_counter_or_time() {
    let target = Path::new("/somewhere/entry.json");
    let mut names = HashSet::new();
    let mut beginnings = HashSet::new();
    for i in 0..400 {
        let tag = if i % 2 == 0 { "new" } else { "tmp" };
        let name = unique(target, tag).unwrap().to_string_lossy().into_owned();
        let rest = name
            .strip_prefix(&format!("/somewhere/entry.json.{tag}-"))
            .unwrap_or_else(|| panic!("a name of the store: {name}"));
        let (pid, random) = rest.split_once('-').expect("the process id, then the rest");
        assert_eq!(pid, std::process::id().to_string());
        assert!(
            random.len() >= 16 && random.bytes().all(|b| b.is_ascii_hexdigit()),
            "at least 64 bits in hexadecimal: {random}"
        );
        assert!(
            !random.contains('-'),
            "no counter or time after it: {random}"
        );
        beginnings.insert(random[..8].to_string());
        assert!(names.insert(name), "a name was given twice");
    }
    // No counter or clock in the high digits either.
    assert!(
        beginnings.len() > 380,
        "{} distinct beginnings",
        beginnings.len()
    );
}
