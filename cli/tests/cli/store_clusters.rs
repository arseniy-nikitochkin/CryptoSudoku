//! `--store DIR` holds one directory per cluster: `<genesis hash>/solutions` under DIR (spec 7.4
//! "Store", 7.2 "Solution storage"), and the commands that `e2e` prints name the directory in the
//! same way.

use std::path::{Path, PathBuf};

use crate::e2e::run_e2e;
use crate::e2e_fail::{break_step, Step};
use crate::world::*;

fn cluster_dir(base: &Path, hash: &str) -> PathBuf {
    base.join(hash).join("solutions")
}

/// The `solver` field of each entry under `dir`.
fn solvers_in(dir: &Path) -> Vec<String> {
    let mut found: Vec<String> = solution_entries_in(dir)
        .iter()
        .map(|p| {
            let text = std::fs::read_to_string(p).unwrap();
            let value: serde_json::Value = serde_json::from_str(&text).unwrap();
            value["solver"].as_str().unwrap().to_string()
        })
        .collect();
    found.sort();
    found
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

/// Two solvers commit on two clusters (the genesis hash is what tells them apart) into one DIR.
struct Two {
    fx: Fx,
    base: PathBuf,
    bounty: solana_address::Address,
    a: Actor,
    b: Actor,
}

fn two_clusters() -> Two {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let base = fx.tmp.join("shared");
    let file = fx.solution_file("s.txt", &solution_text());
    let (a, b) = (fx.solver("a"), fx.solver("b"));
    let (bounty, s, st) = (made.bounty.to_string(), path_str(&file), path_str(&base));
    fx.cmd(
        "commit",
        &[
            &bounty,
            "--keypair",
            &a.file(),
            "--solution",
            &s,
            "--store",
            &st,
        ],
    )
    .ok();
    fx.host.set_genesis(Ok(DEVNET_HASH.into()));
    fx.cmd(
        "commit",
        &[
            &bounty,
            "--keypair",
            &b.file(),
            "--solution",
            &s,
            "--store",
            &st,
        ],
    )
    .ok();
    fx.host.set_genesis(Ok(local_hash()));
    Two {
        fx,
        base,
        bounty: made.bounty,
        a,
        b,
    }
}

#[test]
fn two_clusters_under_one_directory_keep_separate_directories() {
    let t = two_clusters();
    let local = cluster_dir(&t.base, &local_hash());
    let devnet = cluster_dir(&t.base, DEVNET_HASH);
    assert_eq!(solvers_in(&local), vec![t.a.address.to_string()]);
    assert_eq!(solvers_in(&devnet), vec![t.b.address.to_string()]);
    // DIR itself holds only the two clusters' directories, and each holds only `solutions`.
    let mut want = vec![local_hash(), DEVNET_HASH.to_string()];
    want.sort();
    assert_eq!(names_in(&t.base), want);
    for hash in &want {
        assert_eq!(names_in(&t.base.join(hash)), vec!["solutions".to_string()]);
    }
    assert_eq!(solution_entries_in(&t.base).len(), 2);
}

#[test]
fn prune_on_one_cluster_leaves_the_solution_of_the_other_under_the_same_directory() {
    let t = two_clusters();
    let st = path_str(&t.base);
    let local = cluster_dir(&t.base, &local_hash());
    let devnet = cluster_dir(&t.base, DEVNET_HASH);
    // Both entries are no longer needed on the cluster each belongs to.
    t.fx.set_unix(reveal_deadline_of(&t.fx.bounty_data(&t.bounty)));
    t.fx.host.set_genesis(Ok(DEVNET_HASH.into()));
    t.fx.cmd("prune", &["--store", &st]).ok();
    assert!(
        solution_entries_in(&devnet).is_empty(),
        "the control: prune on its own cluster deletes"
    );
    assert_eq!(
        solvers_in(&local),
        vec![t.a.address.to_string()],
        "the other cluster's solution is not touched"
    );
    t.fx.host.set_genesis(Ok(local_hash()));
    t.fx.cmd("prune", &["--store", &st]).ok();
    assert!(solution_entries_in(&local).is_empty());
}

#[test]
fn prune_on_the_first_cluster_leaves_the_second_one_alone_too() {
    let t = two_clusters();
    let st = path_str(&t.base);
    t.fx.set_unix(reveal_deadline_of(&t.fx.bounty_data(&t.bounty)));
    t.fx.cmd("prune", &["--store", &st]).ok();
    assert!(solution_entries_in(&cluster_dir(&t.base, &local_hash())).is_empty());
    assert_eq!(
        solvers_in(&cluster_dir(&t.base, DEVNET_HASH)),
        vec![t.b.address.to_string()]
    );
}

#[test]
fn a_commit_and_then_a_reveal_with_the_same_directory_work() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let base = fx.tmp.join("shared");
    let st = path_str(&base);
    let file = fx.solution_file("s.txt", &solution_text());
    let (b, k, s) = (made.bounty.to_string(), a.file(), path_str(&file));
    fx.cmd(
        "commit",
        &[&b, "--keypair", &k, "--solution", &s, "--store", &st],
    )
    .ok();
    let entries = solution_entries_in(&cluster_dir(&base, &local_hash()));
    assert_eq!(
        entries.len(),
        1,
        "the entry is in <hash>/solutions under DIR"
    );
    assert_eq!(mode_of(&entries[0]), 0o600);
    fx.set_unix(commit_deadline_of(&fx.bounty_data(&made.bounty)) + GAP);
    // Without the solution on the command line: the reveal finds it in the same directory.
    let before = fx.balance(&a.address);
    fx.cmd("reveal", &[&b, "--keypair", &k, "--store", &st])
        .ok();
    assert!(
        fx.balance(&a.address) > before,
        "the solver was paid by the reveal"
    );
    assert!(!fx.exists(&submission_pda(&made.bounty, &a.address)));
}

#[test]
fn a_reveal_with_another_directory_does_not_find_the_solution() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    let (b, k, s) = (made.bounty.to_string(), a.file(), path_str(&file));
    let st = path_str(&fx.tmp.join("one"));
    fx.cmd(
        "commit",
        &[&b, "--keypair", &k, "--solution", &s, "--store", &st],
    )
    .ok();
    fx.set_unix(commit_deadline_of(&fx.bounty_data(&made.bounty)) + GAP);
    let sends = fx.chain().sends();
    let other = path_str(&fx.tmp.join("two"));
    fx.cmd("reveal", &[&b, "--keypair", &k, "--store", &other])
        .failed();
    assert_eq!(fx.chain().sends(), sends, "nothing was sent");
    // The directory the entry is in is the one under `--store`, not DIR itself.
    let nested = path_str(&cluster_dir(&fx.tmp.join("one"), &local_hash()));
    fx.cmd("reveal", &[&b, "--keypair", &k, "--store", &nested])
        .failed();
    assert_eq!(fx.chain().sends(), sends, "nothing was sent");
    fx.cmd("reveal", &[&b, "--keypair", &k, "--store", &st])
        .ok();
}

#[test]
fn the_finishing_commands_of_a_failed_e2e_find_the_runs_stored_solutions() {
    for kind in [Kind::Sol, Kind::Spl] {
        let fx = Fx::new();
        let dir = fx.tmp.join("run");
        break_step(&fx, Step::Reveal);
        let out = run_e2e(&fx, kind, &dir, &[]);
        out.failed();
        let commands = sudoku_commands(&out);
        let reveals: Vec<&Vec<String>> = commands
            .iter()
            .filter(|c| c.first().is_some_and(|w| w == "reveal"))
            .collect();
        assert!(
            !reveals.is_empty(),
            "the output gives a reveal\n{}",
            out.transcript()
        );
        // `--store` names the run's own directory (under `--dir`), which holds the cluster's.
        let mut run_dir: Option<PathBuf> = None;
        for command in &commands {
            if let Some(at) = command.iter().position(|w| w == "--store") {
                let named = PathBuf::from(&command[at + 1]);
                assert_eq!(named.parent(), Some(dir.as_path()), "{command:?}");
                assert_eq!(*run_dir.get_or_insert(named.clone()), named, "{command:?}");
            }
        }
        let run_dir = run_dir.expect("a command names the store");
        // The solution of each solver whose reveal is still to do is stored in
        // `<hash>/solutions` under it.
        let stored = solvers_in(&cluster_dir(&run_dir, &local_hash()));
        for command in &reveals {
            let at = command.iter().position(|w| w == "--keypair").unwrap();
            let key = read_key(Path::new(&command[at + 1])).expect("the solver's key");
            assert!(
                stored.contains(&solana_signer::Signer::pubkey(&key).to_string()),
                "{command:?} finds its solution in {stored:?}\n{}",
                out.transcript()
            );
        }
        for command in &reveals {
            assert!(
                command.iter().any(|w| w == "--store"),
                "a reveal names the store: {command:?}"
            );
        }
        fx.chain().clear_rule();
        // The commands find the solutions, and finish the run.
        for command in &commands {
            let refs: Vec<&str> = command.iter().map(String::as_str).collect();
            fx.run(&refs).ok();
        }
        assert!(fx.bounties().is_empty(), "the run is finished");
    }
}

#[test]
fn a_finishing_reveal_given_the_nested_directory_would_not_find_the_solution() {
    let fx = Fx::new();
    let dir = fx.tmp.join("run");
    break_step(&fx, Step::Reveal);
    let out = run_e2e(&fx, Kind::Sol, &dir, &[]);
    out.failed();
    fx.chain().clear_rule();
    let run_dir = sudoku_commands(&out)
        .iter()
        .find_map(|c| {
            c.iter()
                .position(|w| w == "--store")
                .map(|at| c[at + 1].clone())
        })
        .expect("a command names the store");
    let nested = path_str(&cluster_dir(Path::new(&run_dir), &local_hash()));
    let sends = fx.chain().sends();
    let mut tried = 0;
    for command in sudoku_commands(&out) {
        if command.first().is_some_and(|w| w == "reveal") {
            let mut changed = command.clone();
            let at = changed.iter().position(|w| w == "--store").unwrap();
            changed[at + 1] = nested.clone();
            let refs: Vec<&str> = changed.iter().map(String::as_str).collect();
            fx.run(&refs).failed();
            tried += 1;
        }
    }
    assert!(tried > 0);
    assert_eq!(fx.chain().sends(), sends, "nothing was sent");
}
