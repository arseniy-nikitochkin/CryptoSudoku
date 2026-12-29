//! The solution store, one per cluster, `commit --replace` and a repeated commit (spec 7.4, 7.2).

use crate::world::*;

fn default_store(fx: &Fx, hash: &str) -> std::path::PathBuf {
    lock(&fx.host.home)
        .clone()
        .unwrap()
        .join(".sudoku-bounty")
        .join(hash)
        .join("solutions")
}

#[test]
fn the_default_store_is_one_directory_per_cluster_under_the_home_directory() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let (b, k, s) = (
        made.bounty.to_string(),
        a.file(),
        path_str(&fx.solution_file("s.txt", &solution_text())),
    );
    fx.cmd("commit", &[&b, "--keypair", &k, "--solution", &s])
        .ok();
    let default = default_store(&fx, &local_hash());
    assert_eq!(
        solution_entries_in(&default).len(),
        1,
        "the solution is in {}",
        default.display()
    );
    assert!(solution_entries_in(&fx.store()).is_empty());
    for e in solution_entries_in(&default) {
        assert_eq!(
            mode_of(&e),
            0o600,
            "a stored solution is readable by its owner only"
        );
    }
    // Reveal finds it there, without being told.
    fx.set_unix(commit_deadline_of(&fx.bounty_data(&made.bounty)) + GAP);
    fx.cmd("reveal", &[&b, "--keypair", &k]).ok();
    assert!(!fx.exists(&submission_pda(&made.bounty, &a.address)));
}

#[test]
fn another_cluster_has_another_store() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let (b, k, s) = (
        made.bounty.to_string(),
        a.file(),
        path_str(&fx.solution_file("s.txt", &solution_text())),
    );
    fx.host.set_genesis(Ok(DEVNET_HASH.into()));
    fx.cmd("commit", &[&b, "--keypair", &k, "--solution", &s])
        .ok();
    assert_eq!(
        solution_entries_in(&default_store(&fx, DEVNET_HASH)).len(),
        1
    );
    assert!(solution_entries_in(&default_store(&fx, &local_hash())).is_empty());
}

#[test]
fn prune_on_one_cluster_leaves_the_default_store_of_another_alone() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let (b, k, s) = (
        made.bounty.to_string(),
        a.file(),
        path_str(&fx.solution_file("s.txt", &solution_text())),
    );
    fx.cmd("commit", &[&b, "--keypair", &k, "--solution", &s])
        .ok();
    // After the reveal deadline the entry is no longer needed, on the cluster it belongs to.
    fx.set_unix(reveal_deadline_of(&fx.bounty_data(&made.bounty)));
    let mine = default_store(&fx, &local_hash());
    fx.host.set_genesis(Ok(DEVNET_HASH.into()));
    fx.cmd("prune", &[]).ok();
    assert_eq!(
        solution_entries_in(&mine).len(),
        1,
        "another cluster's store is not touched"
    );
    fx.host.set_genesis(Ok(local_hash()));
    fx.cmd("prune", &[]).ok();
    assert!(
        solution_entries_in(&mine).is_empty(),
        "its own cluster's prune deletes it"
    );
}

/// A stored solution that `prune` would delete: the reveal deadline has passed.
fn stale_entry(fx: &Fx) -> std::path::PathBuf {
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    fx.set_unix(reveal_deadline_of(&fx.bounty_data(&made.bounty)));
    fx.store()
}

#[test]
fn prune_deletes_nothing_on_mainnet_beta_or_when_the_hash_cannot_be_read() {
    let fx = Fx::new();
    let store = stale_entry(&fx);
    let st = path_str(&store);
    for hash in [
        Ok(MAINNET_HASH.to_string()),
        Err("could not reach the node".to_string()),
    ] {
        fx.host.set_genesis(hash);
        let out = fx.cmd("prune", &["--store", &st]);
        out.failed();
        assert_eq!(solution_entries_in(&store).len(), 1, "{}", out.transcript());
        // Nor in the default store.
        let out = fx.cmd("prune", &[]);
        out.failed();
    }
    fx.host.set_genesis(Ok(local_hash()));
    fx.cmd("prune", &["--store", &st]).ok();
    assert!(
        solution_entries_in(&store).is_empty(),
        "the control: with another hash it deletes"
    );
}

#[test]
fn a_given_store_is_used_as_given_and_the_default_is_not() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let elsewhere = fx.tmp.join("elsewhere");
    let (b, k, s, st) = (
        made.bounty.to_string(),
        a.file(),
        path_str(&fx.solution_file("s.txt", &solution_text())),
        path_str(&elsewhere),
    );
    fx.cmd(
        "commit",
        &[&b, "--keypair", &k, "--solution", &s, "--store", &st],
    )
    .ok();
    assert_eq!(solution_entries_in(&elsewhere).len(), 1);
    assert!(
        !lock(&fx.host.home)
            .clone()
            .unwrap()
            .join(".sudoku-bounty")
            .exists(),
        "nothing in the default place"
    );
}

#[test]
fn without_a_home_directory_and_a_store_a_commit_stops() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    *lock(&fx.host.home) = None;
    let (b, k, s) = (
        made.bounty.to_string(),
        a.file(),
        path_str(&fx.solution_file("s.txt", &solution_text())),
    );
    let sends = fx.chain().sends();
    let out = fx.cmd("commit", &[&b, "--keypair", &k, "--solution", &s]);
    out.refused();
    assert_eq!(
        fx.chain().sends(),
        sends,
        "no place to keep the solution, so no commit\n{}",
        out.transcript()
    );
    assert!(fx.submissions().is_empty());
}

#[test]
fn a_store_that_cannot_be_written_stops_the_commit_before_anything_is_sent() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let s = path_str(&fx.solution_file("s.txt", &solution_text()));
    let file = fx.write("not-a-directory", "x");
    for store in [file.join("inside"), file.clone()] {
        let sends = fx.chain().sends();
        let (b, k, st) = (made.bounty.to_string(), a.file(), path_str(&store));
        let out = fx.cmd(
            "commit",
            &[&b, "--keypair", &k, "--solution", &s, "--store", &st],
        );
        out.failed();
        assert_eq!(
            fx.chain().sends(),
            sends,
            "nothing is sent\n{}",
            out.transcript()
        );
        assert!(fx.submissions().is_empty(), "no Submission was made");
        assert_eq!(commit_count_of(&fx.bounty_data(&made.bounty)), 0);
    }
}

#[test]
fn a_read_only_store_stops_the_commit_too() {
    use std::os::unix::fs::PermissionsExt;
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let s = path_str(&fx.solution_file("s.txt", &solution_text()));
    let ro = fx.tmp.join("readonly");
    std::fs::create_dir_all(&ro).unwrap();
    std::fs::set_permissions(&ro, std::fs::Permissions::from_mode(0o500)).unwrap();
    // A user who may write there anyway (root) cannot make this test's point.
    let writable = std::fs::write(ro.join("probe"), "x").is_ok();
    let sends = fx.chain().sends();
    let (b, k, st) = (made.bounty.to_string(), a.file(), path_str(&ro));
    let out = fx.cmd(
        "commit",
        &[&b, "--keypair", &k, "--solution", &s, "--store", &st],
    );
    if writable {
        out.ok();
    } else {
        out.failed();
        assert_eq!(fx.chain().sends(), sends, "{}", out.transcript());
        assert!(fx.submissions().is_empty());
    }
}

// ---- a repeated commit ----

#[test]
fn a_repeated_commit_sends_nothing_and_says_so() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    let first = fx.commit(&made.bounty, &a, &file, &[]);
    first.ok();
    let sends = fx.chain().sends();
    let balance = fx.balance(&a.address);
    let sub = submission_pda(&made.bounty, &a.address);
    let data = fx.account(&sub).unwrap().data;

    let again = fx.commit(&made.bounty, &a, &file, &[]);
    again.ok();
    assert_eq!(
        fx.chain().sends(),
        sends,
        "nothing was sent\n{}",
        again.transcript()
    );
    assert_eq!(fx.balance(&a.address), balance, "no fee");
    assert_eq!(
        fx.account(&sub).unwrap().data,
        data,
        "the Submission is as it was"
    );
    assert_eq!(commit_count_of(&fx.bounty_data(&made.bounty)), 1);
    assert!(
        again.signatures().is_empty(),
        "no transaction landed, so no signature\n{}",
        again.transcript()
    );
    assert_eq!(again.field("commitment"), first.field("commitment"));
    assert!(
        [
            "already",
            "nothing",
            "not sent",
            "no transaction",
            "unchanged",
            "same"
        ]
        .iter()
        .any(|w| again.says(w)),
        "it says that nothing was sent\n{}",
        again.transcript()
    );
}

#[test]
fn a_repeated_commit_after_a_restart_with_the_same_store_sends_nothing() {
    // Each `run` is a fresh process in the sense that matters: only the store links them.
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    let sends = fx.chain().sends();
    for _ in 0..2 {
        fx.commit(&made.bounty, &a, &file, &[]).ok();
    }
    assert_eq!(fx.chain().sends(), sends);
    assert_eq!(
        solution_entries_in(&fx.store()).len(),
        1,
        "one stored entry"
    );
}

// ---- --replace ----

struct Committed {
    fx: Fx,
    bounty: solana_address::Address,
    alice: Actor,
    first_hex: String,
    second: std::path::PathBuf,
}

/// A bounty without givens, and a solver who committed one solution and holds another.
fn committed_once() -> Committed {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    let made = fx.create_made(fx.create_over(&asset, &[("board", Some(&open_board_text()))]));
    let alice = fx.solver("alice");
    let first = fx.solution_file("first.txt", &solution_text());
    let second = fx.solution_file("second.txt", &other_solution_text());
    let out = fx.commit(&made.bounty, &alice, &first, &[]);
    out.ok();
    let first_hex = out.must_field("commitment").to_lowercase();
    Committed {
        fx,
        bounty: made.bounty,
        alice,
        first_hex,
        second,
    }
}

fn held(c: &Committed) -> ([u8; 32], u32) {
    let d =
        c.fx.account(&submission_pda(&c.bounty, &c.alice.address))
            .unwrap()
            .data;
    (submission_commitment(&d), submission_seq(&d))
}

#[test]
fn a_different_solution_is_refused_unless_it_is_asked_to_replace() {
    let c = committed_once();
    let before = held(&c);
    let sends = c.fx.chain().sends();
    let out = c.fx.commit(&c.bounty, &c.alice, &c.second, &[]);
    out.failed();
    assert_eq!(c.fx.chain().sends(), sends, "{}", out.transcript());
    assert_eq!(held(&c), before);
    assert!(out.signatures().is_empty());
}

#[test]
fn replace_with_the_commitment_held_replaces_it() {
    let c = committed_once();
    let out =
        c.fx.commit(&c.bounty, &c.alice, &c.second, &["--replace", &c.first_hex]);
    out.ok();
    let want = commitment_hex(&c.bounty, &c.alice.address, &other_solution(2));
    assert_eq!(out.must_field("commitment").to_lowercase(), want);
    let (now, seq) = held(&c);
    assert_eq!(hex(&now), want);
    assert_eq!(seq, 1, "a later sequence number");
    assert_eq!(out.signatures().len(), 1);
    assert_eq!(
        solution_entries_in(&c.fx.store()).len(),
        2,
        "the new solution is stored beside the old"
    );
}

#[test]
fn replace_accepts_the_commitment_in_capitals() {
    let c = committed_once();
    let out = c.fx.commit(
        &c.bounty,
        &c.alice,
        &c.second,
        &["--replace", &c.first_hex.to_uppercase()],
    );
    out.ok();
    assert_eq!(held(&c).1, 1);
}

#[test]
fn replace_with_a_commitment_that_is_not_the_one_held_is_refused() {
    let c = committed_once();
    let before = held(&c);
    let sends = c.fx.chain().sends();
    let wrong = hex(&[0xab; 32]);
    let out =
        c.fx.commit(&c.bounty, &c.alice, &c.second, &["--replace", &wrong]);
    out.failed();
    assert_eq!(c.fx.chain().sends(), sends, "{}", out.transcript());
    assert_eq!(held(&c), before, "the Submission is as it was");
    assert!(
        out.says(&c.first_hex),
        "the commitment held is named\n{}",
        out.transcript()
    );
}

#[test]
fn replace_with_a_malformed_commitment_is_refused() {
    let c = committed_once();
    let before = held(&c);
    let sends = c.fx.chain().sends();
    let short = &c.first_hex[..62];
    let long = format!("{}00", c.first_hex);
    let not_hex = "zz".repeat(32);
    let spaced = format!(" {}", c.first_hex);
    let prefixed = format!("0x{}", c.first_hex);
    for bad in [
        "",
        "zz",
        "00",
        short,
        &long,
        &not_hex,
        &spaced,
        &prefixed,
        "not a commitment",
    ] {
        let out =
            c.fx.commit(&c.bounty, &c.alice, &c.second, &["--replace", bad]);
        out.refused();
        assert_eq!(c.fx.chain().sends(), sends, "`{bad}`\n{}", out.transcript());
        assert_eq!(held(&c), before);
    }
}

#[test]
fn replace_with_the_right_commitment_of_the_same_solution_sends_nothing() {
    let c = committed_once();
    let sends = c.fx.chain().sends();
    let first = c.fx.tmp.join("first.txt");
    c.fx.commit(&c.bounty, &c.alice, &first, &["--replace", &c.first_hex])
        .ok();
    assert_eq!(c.fx.chain().sends(), sends);
}

#[test]
fn replace_when_there_is_nothing_to_replace_is_a_plain_commit_or_refused_without_a_send() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    let out = fx.commit(&made.bounty, &a, &file, &["--replace", &hex(&[1; 32])]);
    if out.code == 0 {
        assert_eq!(commit_count_of(&fx.bounty_data(&made.bounty)), 1);
    } else {
        out.refused();
        assert!(fx.submissions().is_empty());
    }
}
