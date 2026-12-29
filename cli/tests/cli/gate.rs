//! What no signing subcommand does on mainnet-beta or without a readable genesis hash, what
//! needs a key file and what does not, and the exit code of wrong usage (spec 7.4).

use crate::world::*;

/// A bounty in a state where every signing subcommand has something to do, and the arguments of
/// each of them.
struct Ready {
    fx: Fx,
    bounty: String,
    alice: Actor,
    bob: Actor,
}

fn ready() -> Ready {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let (alice, bob) = (fx.solver("alice"), fx.solver("bob"));
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &alice, &file, &[]).ok();
    fx.set_unix(commit_deadline_of(&fx.bounty_data(&made.bounty)) + GAP);
    Ready {
        fx,
        bounty: made.bounty.to_string(),
        alice,
        bob,
    }
}

/// Every signing subcommand, with arguments that are valid in `Ready`'s state.
fn signing(r: &Ready) -> Vec<(&'static str, Vec<String>)> {
    let sol = path_str(&r.fx.tmp.join("s.txt"));
    let st = path_str(&r.fx.store());
    let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    vec![
        (
            "create",
            s(&[
                "--keypair",
                &r.fx.creator.file(),
                "--board",
                &board_text(),
                "--prize",
                "0.005",
                "--winners",
                "1",
                "--commit-for",
                "30m",
                "--reveal-for",
                "2h",
            ]),
        ),
        (
            "reveal",
            s(&[
                &r.bounty,
                "--keypair",
                &r.alice.file(),
                "--store",
                &st,
                "--no-wait",
            ]),
        ),
        ("claim", s(&[&r.bounty, "--keypair", &r.alice.file()])),
        ("close", s(&[&r.bounty, "--keypair", &r.fx.creator.file()])),
        (
            "recover-rent",
            s(&[&r.bounty, "--keypair", &r.alice.file()]),
        ),
        // Late for a commit, but the check on the cluster comes first.
        (
            "commit",
            s(&[
                &r.bounty,
                "--keypair",
                &r.bob.file(),
                "--solution",
                &sol,
                "--store",
                &st,
            ]),
        ),
    ]
}

fn run_signing(r: &Ready, sub: &str, args: &[String]) -> Out {
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    r.fx.cmd(sub, &refs)
}

#[test]
fn nothing_is_signed_or_sent_on_mainnet_beta() {
    let r = ready();
    r.fx.host.set_genesis(Ok(MAINNET_HASH.into()));
    for (sub, args) in signing(&r) {
        let before = r.fx.chain().sends();
        let asked = lock(&r.fx.host.genesis_asked).len();
        let out = run_signing(&r, sub, &args);
        out.failed();
        assert_eq!(
            r.fx.chain().sends(),
            before,
            "`{sub}` sent something on mainnet-beta\n{}",
            out.transcript()
        );
        assert!(
            lock(&r.fx.host.genesis_asked).len() > asked,
            "`{sub}` asked for the genesis hash"
        );
        assert!(
            out.says("mainnet"),
            "`{sub}` says why\n{}",
            out.transcript()
        );
        assert!(out.signatures().is_empty());
    }
}

#[test]
fn nothing_is_signed_or_sent_when_the_genesis_hash_cannot_be_read() {
    let r = ready();
    r.fx.host
        .set_genesis(Err("could not reach the node".into()));
    for (sub, args) in signing(&r) {
        let before = r.fx.chain().sends();
        let out = run_signing(&r, sub, &args);
        out.failed();
        assert_eq!(
            r.fx.chain().sends(),
            before,
            "`{sub}` sent something\n{}",
            out.transcript()
        );
        assert!(out.signatures().is_empty());
    }
}

#[test]
fn nothing_is_signed_or_sent_when_the_genesis_hash_is_not_a_hash() {
    let r = ready();
    r.fx.host.set_genesis(Ok("not-a-hash".into()));
    for (sub, args) in signing(&r) {
        let before = r.fx.chain().sends();
        let out = run_signing(&r, sub, &args);
        out.failed();
        assert_eq!(
            r.fx.chain().sends(),
            before,
            "`{sub}` sent something\n{}",
            out.transcript()
        );
    }
}

#[test]
fn the_same_commands_work_on_a_cluster_that_is_not_mainnet_beta() {
    // The control of the tests above: with another hash the refusal is gone, so it was the hash.
    for hash in [local_hash(), DEVNET_HASH.to_string()] {
        let r = ready();
        r.fx.host.set_genesis(Ok(hash));
        let (_, args) = signing(&r).remove(0);
        let out = run_signing(&r, "create", &args);
        out.ok();
        assert!(!out.signatures().is_empty());
    }
}

#[test]
fn mainnet_betas_hash_is_refused_whatever_the_url() {
    let r = ready();
    r.fx.host.set_genesis(Ok(MAINNET_HASH.into()));
    let (k, st, sol) = (
        r.alice.file(),
        path_str(&r.fx.store()),
        path_str(&r.fx.tmp.join("s.txt")),
    );
    for url in [
        "devnet",
        "localhost",
        "https://api.mainnet-beta.solana.com",
        "http://127.0.0.1:8899",
        "http://[::1]:8899",
    ] {
        let before = r.fx.chain().sends();
        let out = r.fx.run(&[
            "commit",
            "--url",
            url,
            &r.bounty,
            "--keypair",
            &k,
            "--solution",
            &sol,
            "--store",
            &st,
        ]);
        out.failed();
        assert_eq!(r.fx.chain().sends(), before, "{url}\n{}", out.transcript());
    }
}

#[test]
fn reading_subcommands_work_on_mainnet_beta_and_need_no_key() {
    let r = ready();
    r.fx.host.set_genesis(Ok(MAINNET_HASH.into()));
    let before = r.fx.chain().sends();
    r.fx.cmd("status", &[&r.bounty]).ok();
    r.fx.cmd("list", &[]).ok();
    assert_eq!(r.fx.chain().sends(), before);
}

#[test]
fn reading_subcommands_need_no_key_file() {
    let r = ready();
    r.fx.cmd("status", &[&r.bounty]).ok();
    r.fx.cmd(
        "status",
        &[&r.bounty, "--solver", &r.alice.address.to_string()],
    )
    .ok();
    r.fx.cmd("list", &[]).ok();
    r.fx.cmd("prune", &["--store", &path_str(&r.fx.store())])
        .ok();
}

// ---- --keypair ----

#[test]
fn every_signing_subcommand_requires_a_keypair() {
    let r = ready();
    let sol = path_str(&r.fx.tmp.join("s.txt"));
    let (st, board) = (path_str(&r.fx.store()), board_text());
    let cases: Vec<(&str, Vec<&str>)> = vec![
        (
            "create",
            vec![
                "--board",
                &board,
                "--prize",
                "0.005",
                "--winners",
                "1",
                "--commit-for",
                "30m",
                "--reveal-for",
                "2h",
            ],
        ),
        (
            "commit",
            vec![&r.bounty, "--solution", &sol, "--store", &st],
        ),
        ("reveal", vec![&r.bounty, "--store", &st]),
        ("claim", vec![&r.bounty]),
        ("close", vec![&r.bounty]),
        ("recover-rent", vec![&r.bounty]),
        ("e2e", vec!["--asset", "sol"]),
    ];
    for (sub, args) in cases {
        let before = r.fx.chain().sends();
        let out = r.fx.cmd(sub, &args);
        out.code(2);
        assert_eq!(
            r.fx.chain().sends(),
            before,
            "`{sub}`\n{}",
            out.transcript()
        );
        assert!(
            out.says("keypair"),
            "`{sub}` names the missing option\n{}",
            out.transcript()
        );
    }
}

#[test]
fn there_is_no_default_key_file() {
    // A default key file in the home directory is never picked up.
    let r = ready();
    let home = lock(&r.fx.host.home).clone().unwrap();
    std::fs::create_dir_all(home.join(".config/solana")).unwrap();
    write_key(&home.join(".config/solana/id.json"), &r.fx.creator.key);
    let out = r.fx.cmd("close", &[&r.bounty]);
    out.code(2);
}

#[test]
fn a_missing_or_broken_key_file_is_refused_before_anything_is_sent() {
    let r = ready();
    let bad = r.fx.write("bad.json", "[1,2,3]");
    let junk = r.fx.write("junk.json", "not json");
    let missing = r.fx.tmp.join("missing.json");
    for file in [bad, junk, missing] {
        let before = r.fx.chain().sends();
        let f = path_str(&file);
        let out = r.fx.cmd("close", &[&r.bounty, "--keypair", &f]);
        out.refused();
        assert_eq!(r.fx.chain().sends(), before, "{}", out.transcript());
        assert!(
            !out.says("[1,2,3]") && !out.says("not json"),
            "{}",
            out.transcript()
        );
    }
}

// ---- usage ----

#[test]
fn no_arguments_is_wrong_usage() {
    let r = ready();
    r.fx.run(&[]).code(2);
}

#[test]
fn an_unknown_subcommand_is_wrong_usage() {
    let r = ready();
    r.fx.run(&["frobnicate"]).code(2);
}

#[test]
fn an_unknown_option_is_wrong_usage() {
    let r = ready();
    r.fx.cmd("status", &[&r.bounty, "--frobnicate"]).code(2);
    r.fx.cmd("list", &["--frobnicate", "1"]).code(2);
}

#[test]
fn a_missing_required_argument_is_wrong_usage() {
    let r = ready();
    let k = r.fx.creator.file();
    let b = board_text();
    for args in [
        vec![
            "--keypair",
            &k,
            "--prize",
            "0.005",
            "--winners",
            "1",
            "--commit-for",
            "30m",
            "--reveal-for",
            "2h",
        ],
        vec![
            "--keypair",
            &k,
            "--board",
            &b,
            "--winners",
            "1",
            "--commit-for",
            "30m",
            "--reveal-for",
            "2h",
        ],
        vec![
            "--keypair",
            &k,
            "--board",
            &b,
            "--prize",
            "0.005",
            "--commit-for",
            "30m",
            "--reveal-for",
            "2h",
        ],
        vec![
            "--keypair",
            &k,
            "--board",
            &b,
            "--prize",
            "0.005",
            "--winners",
            "1",
            "--reveal-for",
            "2h",
        ],
        vec![
            "--keypair",
            &k,
            "--board",
            &b,
            "--prize",
            "0.005",
            "--winners",
            "1",
            "--commit-for",
            "30m",
        ],
    ] {
        let before = r.fx.chain().sends();
        let out = r.fx.cmd("create", &args);
        out.code(2);
        assert_eq!(r.fx.chain().sends(), before);
    }
    // A bounty address is required, and has to be one.
    r.fx.cmd("status", &[]).code(2);
    r.fx.cmd("status", &["not-an-address"]).refused();
    r.fx.cmd("commit", &[&r.bounty, "--keypair", &k]).code(2);
    r.fx.cmd("e2e", &["--keypair", &k]).code(2);
}

#[test]
fn an_unknown_asset_for_e2e_is_wrong_usage() {
    let r = ready();
    let k = r.fx.creator.file();
    let before = r.fx.chain().sends();
    r.fx.cmd("e2e", &["--asset", "dogecoin", "--keypair", &k])
        .code(2);
    assert_eq!(r.fx.chain().sends(), before);
}

#[test]
fn a_winners_count_outside_one_to_thirty_two_sends_nothing() {
    let r = ready();
    let asset = r.fx.default_asset(Kind::Sol);
    for n in ["0", "33", "256", "-1", "x"] {
        let before = r.fx.chain().sends();
        let out = r.fx.create_over(&asset, &[("winners", Some(n))]);
        out.refused();
        assert_eq!(r.fx.chain().sends(), before, "{n}\n{}", out.transcript());
    }
}

#[test]
fn a_board_that_is_not_valid_sends_nothing() {
    let r = ready();
    let asset = r.fx.default_asset(Kind::Sol);
    for board in ["", "123", "11..............", "12345678901234567", "xxxx"] {
        let before = r.fx.chain().sends();
        let out = r.fx.create_over(&asset, &[("board", Some(board))]);
        out.refused();
        assert_eq!(
            r.fx.chain().sends(),
            before,
            "{board:?}\n{}",
            out.transcript()
        );
    }
}

#[test]
fn help_is_not_an_error() {
    let r = ready();
    let out = r.fx.run(&["--help"]);
    out.ok();
    assert!(!out.stdout.is_empty());
}
