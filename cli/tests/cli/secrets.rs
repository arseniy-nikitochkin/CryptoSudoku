//! No output holds a solution or an endpoint's access key (spec 7.4, "Cluster" and "Solutions").

use std::sync::atomic::Ordering;

use crate::world::*;

/// The parts of an endpoint that may hold a key. The host, `rpc.example.test`, may be shown.
const URL: &str = "https://uSeR1nf0:p4ssW0rd@rpc.example.test:8899/s3cretpath/k3yvalue?api-key=4pikey&x=Tok3n#fr4g";
const SECRETS: [&str; 7] = [
    "uSeR1nf0",
    "p4ssW0rd",
    "s3cretpath",
    "k3yvalue",
    "api-key",
    "4pikey",
    "Tok3n",
];

#[track_caller]
fn assert_no_secrets(out: &Out) {
    for s in SECRETS.iter().chain(["fr4g"].iter()) {
        assert!(
            !out.all().contains(s),
            "`{s}` is in the output\n{}",
            out.transcript()
        );
    }
}

fn with_url(fx: &Fx, sub: &str, rest: &[&str]) -> Out {
    let mut args = vec![sub, "--url", URL];
    args.extend_from_slice(rest);
    fx.run(&args)
}

#[test]
fn the_endpoints_key_is_in_no_output_of_a_run_that_works() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    let k = fx.creator.file();
    let board = board_text();
    let out = with_url(
        &fx,
        "create",
        &[
            "--keypair",
            &k,
            "--board",
            &board,
            "--prize",
            "0.005",
            "--winners",
            "2",
            "--commit-for",
            "30m",
            "--reveal-for",
            "2h",
        ],
    );
    let made = fx.create_made(out.clone());
    assert_no_secrets(&out);
    let _ = asset;
    let b = made.bounty.to_string();
    assert_no_secrets(&with_url(&fx, "status", &[&b]).ok().clone());
    assert_no_secrets(&with_url(&fx, "list", &[]).ok().clone());
    let alice = fx.solver("alice");
    let file = fx.solution_file("s.txt", &solution_text());
    let (ak, sf, st) = (alice.file(), path_str(&file), path_str(&fx.store()));
    let commit = with_url(
        &fx,
        "commit",
        &[&b, "--keypair", &ak, "--solution", &sf, "--store", &st],
    );
    assert_no_secrets(commit.ok());
    let again = with_url(
        &fx,
        "commit",
        &[&b, "--keypair", &ak, "--solution", &sf, "--store", &st],
    );
    assert_no_secrets(again.ok());
    let reveal = with_url(&fx, "reveal", &[&b, "--keypair", &ak, "--store", &st]);
    assert_no_secrets(reveal.ok());
    let prune = with_url(&fx, "prune", &["--store", &st]);
    assert_no_secrets(prune.ok());
    // The host may be shown, so showing it is not what is tested; the endpoint passed on is whole.
    assert!(
        fx.host.endpoints().iter().all(|e| e == URL),
        "the host got the endpoint as given"
    );
}

#[test]
fn the_endpoints_key_is_in_no_output_of_a_run_that_fails() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 1);
    let b = made.bounty.to_string();
    let k = fx.creator.file();
    let alice = fx.solver("alice");
    let (ak, st) = (alice.file(), path_str(&fx.store()));
    let sol = path_str(&fx.solution_file("s.txt", &solution_text()));

    // The hash is mainnet-beta's, or unreadable, or the node is down and its errors repeat the URL.
    fx.host.set_genesis(Ok(MAINNET_HASH.into()));
    assert_no_secrets(&with_url(&fx, "close", &[&b, "--keypair", &k]));
    fx.host
        .set_genesis(Err("could not reach rpc.example.test".into()));
    assert_no_secrets(&with_url(&fx, "close", &[&b, "--keypair", &k]));
    assert_no_secrets(&with_url(&fx, "e2e", &["--asset", "sol", "--keypair", &k]));
    fx.host.set_genesis(Ok(local_hash()));

    *lock(&fx.chain().leak) = format!(" for url ({URL})");
    fx.chain().reads_down.store(true, Ordering::SeqCst);
    for (sub, rest) in [
        ("status", vec![b.as_str()]),
        ("list", vec![]),
        (
            "commit",
            vec![
                b.as_str(),
                "--keypair",
                &ak,
                "--solution",
                &sol,
                "--store",
                &st,
            ],
        ),
        ("close", vec![b.as_str(), "--keypair", &k]),
        ("e2e", vec!["--asset", "sol", "--keypair", &k]),
    ] {
        let out = with_url(&fx, sub, &rest);
        assert_ne!(out.code, 0, "{sub} fails with the node down");
        assert_no_secrets(&out);
    }
    fx.chain().reads_down.store(false, Ordering::SeqCst);

    // A usage error that repeats nothing of the arguments' secrets.
    assert_no_secrets(&with_url(&fx, "status", &[]));
    assert_no_secrets(&with_url(&fx, "status", &["not-an-address"]));
}

#[test]
fn the_endpoints_key_is_in_no_output_of_an_unknown_outcome() {
    let fx = Fx::new();
    fx.chain().set_rule(|tx| {
        if create_args(tx).is_some() {
            Action::Hide { forward: true }
        } else {
            Action::Pass
        }
    });
    *lock(&fx.chain().leak) = format!(" for url ({URL})");
    let k = fx.creator.file();
    let board = board_text();
    let out = with_url(
        &fx,
        "create",
        &[
            "--keypair",
            &k,
            "--board",
            &board,
            "--prize",
            "0.005",
            "--winners",
            "2",
            "--commit-for",
            "30m",
            "--reveal-for",
            "2h",
        ],
    );
    out.code(3);
    assert_no_secrets(&out);
}

#[test]
fn the_endpoints_key_from_the_environment_is_in_no_output_either() {
    let fx = Fx::new();
    *lock(&fx.host.env_url) = Some(URL.to_string());
    let k = fx.creator.file();
    fx.host.set_genesis(Ok(MAINNET_HASH.into()));
    let out = fx.run(&["close", "AddressThatIsNotOne", "--keypair", &k]);
    assert_no_secrets(&out);
    let out = fx.run(&["list"]);
    assert_no_secrets(&out);
    fx.host.set_genesis(Ok(local_hash()));
    *lock(&fx.chain().leak) = format!(" for url ({URL})");
    fx.chain().reads_down.store(true, Ordering::SeqCst);
    let out = fx.run(&["list"]);
    assert_ne!(out.code, 0);
    assert_no_secrets(&out);
}

#[test]
fn a_url_that_is_not_one_is_not_repeated_whole() {
    let fx = Fx::new();
    let out = fx.run(&[
        "list",
        "--url",
        "uSeR1nf0:p4ssW0rd@s3cretpath?api-key=4pikey",
    ]);
    assert_no_secrets(&out);
}

// ---- solutions ----

const SECRET_TEXT: &str = "zzTOPSECRETzz";

/// Every spelling of the solution that must not appear.
fn solutions() -> Vec<String> {
    let s = solution(2);
    let spaced: String = s.iter().map(|c| format!("{c} ")).collect();
    vec![
        digits(&s),
        digits(&other_solution(2)),
        spaced.trim().to_string(),
    ]
}

#[track_caller]
fn assert_no_solution(out: &Out) {
    for s in solutions() {
        assert!(
            !out.all().contains(&s),
            "the solution `{s}` is in the output\n{}",
            out.transcript()
        );
    }
    assert!(!out.all().contains(SECRET_TEXT), "{}", out.transcript());
}

#[test]
fn no_solution_is_printed_by_a_run_that_works() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    assert_no_solution(&made.out);
    let (a, b) = (fx.solver("a"), fx.solver("b"));
    let file = fx.solution_file("s.txt", &solution_text());
    let o = fx.commit(&made.bounty, &a, &file, &[]);
    assert_no_solution(o.ok());
    assert_no_solution(fx.commit(&made.bounty, &a, &file, &[]).ok());
    // From standard input.
    let (bn, bk, st) = (made.bounty.to_string(), b.file(), path_str(&fx.store()));
    let o = fx.cmd_stdin(
        "commit",
        &[&bn, "--keypair", &bk, "--solution", "-", "--store", &st],
        &solution_text(),
    );
    assert_no_solution(o.ok());
    assert_no_solution(&fx.status(&made.bounty, &["--solver", &a.address.to_string()]));
    assert_no_solution(&fx.status(&made.bounty, &["--keypair", &a.file()]));
    assert_no_solution(fx.reveal(&made.bounty, &a, &[]).ok());
    assert_no_solution(fx.reveal(&made.bounty, &b, &["--no-claim"]).ok());
    assert_no_solution(fx.simple("claim", &made.bounty, &b, &[]).ok());
    assert_no_solution(fx.simple("close", &made.bounty, &fx.creator, &[]).ok());
    assert_no_solution(fx.cmd("prune", &["--store", &st]).ok());
}

#[test]
fn no_solution_is_printed_by_a_run_that_fails() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let (bn, ak, st) = (made.bounty.to_string(), a.file(), path_str(&fx.store()));

    // A solution that breaks the board's rules: the first cell changed.
    let mut broken = solution(2);
    broken[1] = broken[1] % 4 + 1;
    let bad = fx.solution_file("bad.txt", &digits(&broken));
    let out = fx.cmd(
        "commit",
        &[
            &bn,
            "--keypair",
            &ak,
            "--solution",
            &path_str(&bad),
            "--store",
            &st,
        ],
    );
    assert_no_secrets(&out);
    assert!(
        !out.all().contains(&digits(&broken)),
        "{}",
        out.transcript()
    );

    // A file that is not a solution at all, one of the wrong length, and an empty one.
    for text in [
        SECRET_TEXT.to_string(),
        "123".to_string(),
        String::new(),
        format!("{}9", solution_text()),
    ] {
        let f = fx.solution_file("junk.txt", &text);
        let out = fx.cmd(
            "commit",
            &[
                &bn,
                "--keypair",
                &ak,
                "--solution",
                &path_str(&f),
                "--store",
                &st,
            ],
        );
        out.refused();
        assert_no_solution(&out);
        assert!(
            !text.len().ge(&3) || !out.all().contains(&text),
            "the file's text is not repeated: {text}\n{}",
            out.transcript()
        );
    }

    // A commit that works, then a reveal that fails for the phase and one for a wrong solution.
    let good = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &good, &[]).ok();
    let early = fx.reveal(&made.bounty, &a, &["--no-wait"]);
    early.failed();
    assert_no_solution(&early);
    fx.set_unix(commit_deadline_of(&fx.bounty_data(&made.bounty)) + GAP);
    let other = fx.solution_file("other.txt", &other_solution_text());
    let empty = path_str(&fx.tmp.join("empty-store"));
    let wrong = fx.cmd(
        "reveal",
        &[
            &bn,
            "--keypair",
            &ak,
            "--store",
            &empty,
            "--solution",
            &path_str(&other),
        ],
    );
    wrong.failed();
    assert_no_solution(&wrong);
    let nothing = fx.cmd("reveal", &[&bn, "--keypair", &ak, "--store", &empty]);
    nothing.failed();
    assert_no_solution(&nothing);
}

#[test]
fn a_solution_given_as_an_argument_is_refused_and_not_repeated() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let (bn, ak, st) = (made.bounty.to_string(), a.file(), path_str(&fx.store()));
    let text = solution_text();
    let sends = fx.chain().sends();
    for args in [
        vec![
            bn.as_str(),
            "--keypair",
            &ak,
            "--solution",
            &text,
            "--store",
            &st,
        ],
        vec![
            bn.as_str(),
            "--keypair",
            &ak,
            "--store",
            &st,
            "--solution",
            &text,
        ],
    ] {
        let out = fx.cmd("commit", &args);
        out.refused();
        assert_no_solution(&out);
        assert_eq!(
            fx.chain().sends(),
            sends,
            "nothing is sent\n{}",
            out.transcript()
        );
    }
    let joined = format!("--solution={text}");
    let out = fx.cmd("commit", &[&bn, "--keypair", &ak, &joined, "--store", &st]);
    out.refused();
    assert_no_solution(&out);
    // A solution as a second positional argument, and as a reveal's option.
    let out = fx.cmd("commit", &[&bn, &text, "--keypair", &ak, "--store", &st]);
    out.refused();
    assert_no_solution(&out);
    fx.set_unix(commit_deadline_of(&fx.bounty_data(&made.bounty)) + GAP);
    let out = fx.cmd(
        "reveal",
        &[&bn, "--keypair", &ak, "--store", &st, "--solution", &text],
    );
    out.refused();
    assert_no_solution(&out);
    assert_eq!(fx.chain().sends(), sends);
    assert!(fx.submissions().is_empty());
}

#[test]
fn a_solution_with_spaces_or_lines_in_a_file_is_read_and_not_echoed() {
    // The forms the SDK's board parser accepts: also with spaces and line breaks.
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let s = solution(2);
    let grid: String = s
        .chunks(4)
        .map(|r| {
            r.iter()
                .map(|c| c.to_string())
                .collect::<Vec<_>>()
                .join(" ")
                + "\n"
        })
        .collect();
    let file = fx.solution_file("grid.txt", &grid);
    let out = fx.commit(&made.bounty, &a, &file, &[]);
    out.ok();
    assert_eq!(
        out.must_field("commitment").to_lowercase(),
        commitment_hex(&made.bounty, &a.address, &s),
        "the grid is the same solution"
    );
    assert!(!out.all().contains(&grid.trim().replace('\n', " ")));
    assert_no_solution(&out);
}
