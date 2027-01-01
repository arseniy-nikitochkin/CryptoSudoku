//! `create` in proof mode: what `--scheme` and `--expires-in` do, what conflicts with them, and
//! what is refused before anything is read or sent (spec 7.4, 7.5 "Creating", 15.10).

use crate::per_kind;
use crate::world::*;

const SCHEME_1_TEXT: &str =
    "1 (Groth16 over BLS12-381, arkworks; keys from a one-party test setup, not safe for real funds)";

fn expiry(unix: i64) -> String {
    // 2023-11-14 22:13:20 UTC is 1,700,000,000, the tests' clock; 2023-11-14 is day 19,675.
    let days = unix.div_euclid(86_400);
    let secs = unix.rem_euclid(86_400);
    let date = match days {
        19_675 => "2023-11-14",
        19_676 => "2023-11-15",
        other => panic!("day {other} is outside the dates the tests know"),
    };
    format!(
        "{date} {:02}:{:02}:{:02} UTC",
        secs / 3600,
        secs % 3600 / 60,
        secs % 60
    )
}

fn arguments(fx: &Fx, rest: &[&str]) -> Out {
    let creator = fx.creator.file();
    let board = board_text();
    let mut args = vec![
        "--keypair",
        &creator,
        "--board",
        &board,
        "--winners",
        "2",
        "--prize",
        "0.005",
    ];
    args.extend_from_slice(rest);
    fx.cmd("create", &args)
}

// ---------------------------------------------------------------------------------------------
// A proof-mode create
// ---------------------------------------------------------------------------------------------

fn create_proof_mode(kind: Kind) {
    let fx = Fx::devnet();
    let asset = fx.default_asset(kind);
    let mark = fx.mark();
    let made = fx.create_proof(&asset, 2, 1);
    let data = fx.bounty_data(&made.bounty);
    assert_eq!(data[9], 1, "mode 1");
    assert_eq!(u16::from_le_bytes([data[10], data[11]]), 1, "scheme 1");
    assert_eq!(commit_deadline_of(&data), 0);
    assert_eq!(
        reveal_deadline_of(&data),
        NOW + 7_200,
        "the expiry is two hours on"
    );
    assert_eq!(max_winners_of(&data), 2);
    assert_eq!(prize_of(&data), PRIZE);
    assert_eq!(winners_len_of(&data), 0);
    // The arguments the transaction carried.
    let args = create_args(&fx.chain().sent_transactions()[0]).unwrap();
    assert_eq!((args.mode, args.scheme, args.commit_deadline), (1, 1, 0));
    assert_eq!(args.reveal_deadline, NOW + 7_200);
    // What was printed.
    let out = &made.out;
    assert_eq!(out.must_field("mode"), "proof");
    assert_eq!(out.must_field("scheme"), SCHEME_1_TEXT);
    assert_eq!(out.must_field("expiry"), expiry(NOW + 7_200));
    assert_eq!(out.must_field("winners"), "2");
    for absent in ["commit_deadline", "reveal_opens", "reveal_deadline"] {
        assert!(
            out.field(absent).is_none(),
            "{absent} has no place in proof mode\n{}",
            out.transcript()
        );
    }
    fx.assert_printed_landed(out, mark);
    // Said before it signed.
    assert!(out.says(&format!("id: {}", made.id)));
    assert!(out.says("deposit:"));
    assert!(out.says("A bounty cannot be cancelled."));
    assert!(out.says("Whether the board can be solved, or has one solution, is not checked."));
    assert!(
        out.says("Prizes nobody wins can be returned to you after the expiry: 2h after this create lands."),
        "{}",
        out.transcript()
    );
    assert!(out.says(&format!("Proofs of scheme {SCHEME_1_TEXT}.")));
    assert!(
        !out.says("no prover"),
        "this CLI proves scheme 1, so there is nothing to warn about\n{}",
        out.transcript()
    );
    assert!(!out.says("after the reveal deadline"));
}
per_kind!(create_proof_mode);

#[test]
fn schemes_2_and_3_are_created_and_the_create_says_this_cli_cannot_prove_them() {
    for (scheme, name) in [(2u16, "gnark"), (3, "Circom")] {
        let fx = Fx::devnet();
        let asset = fx.default_asset(Kind::Sol);
        let made = fx.create_proof(&asset, 1, scheme);
        let data = fx.bounty_data(&made.bounty);
        assert_eq!(
            (data[9], u16::from_le_bytes([data[10], data[11]])),
            (1, scheme)
        );
        let shown = made.out.must_field("scheme");
        assert!(
            shown.starts_with(&format!("{scheme} (Groth16 over BLS12-381, {name}")),
            "{shown}"
        );
        assert!(shown.contains("not safe for real funds"), "{shown}");
        assert!(
            made.out.says(&format!(
                "This CLI has no prover for scheme {scheme}: solvers prove it in a browser or with the TypeScript SDK."
            )),
            "{}",
            made.out.transcript()
        );
        assert_eq!(made.out.must_field("mode"), "proof");
    }
}

#[test]
fn scheme_4_is_created_and_the_create_says_its_verifier_is_unaudited_and_for_devnet_only() {
    let fx = Fx::devnet();
    let asset = fx.default_asset(Kind::Sol);
    let made = fx.create_proof(&asset, 1, 4);
    let data = fx.bounty_data(&made.bounty);
    assert_eq!((data[9], u16::from_le_bytes([data[10], data[11]])), (1, 4));
    let shown = made.out.must_field("scheme");
    assert!(
        shown.starts_with("4 (PLONK over BLS12-381, gnark"),
        "{shown}"
    );
    // Spec 15.16 "What clients say": not the warning about one party, but that the verifier is
    // unaudited and that the scheme is for devnet only.
    let said = made.out.transcript();
    assert!(shown.contains("unaudited"), "{shown}");
    assert!(
        said.to_lowercase().contains("devnet only") || shown.to_lowercase().contains("devnet only"),
        "{said}"
    );
    assert!(!shown.contains("one-party"), "{shown}");
    assert!(!said.contains("one-party"), "{said}");
    assert!(
        made.out.says(
            "This CLI has no prover for scheme 4: solvers prove it in a browser or with the TypeScript SDK."
        ),
        "{said}"
    );
}

#[test]
fn scheme_4_on_a_16x16_board_is_wrong_usage_before_the_chain_is_read() {
    let fx = Fx::devnet();
    let creator = fx.creator.file();
    let board = ".".repeat(256);
    let out = fx.cmd(
        "create",
        &[
            "--keypair",
            &creator,
            "--board",
            &board,
            "--winners",
            "1",
            "--prize",
            "0.005",
            "--scheme",
            "4",
            "--expires-in",
            "2h",
        ],
    );
    out.code(2);
    assert!(out.says("scheme 4"), "{}", out.transcript());
    assert!(
        out.says("no key for a board of box side 4"),
        "{}",
        out.transcript()
    );
    assert_eq!(fx.chain().sends(), 0);
}

#[test]
fn a_proof_mode_create_on_a_big_board_and_with_a_given_id() {
    let fx = Fx::devnet();
    let asset = fx.default_asset(Kind::Sol);
    let made = fx.create_made(fx.create_proof_with(&asset, 1, 1, &["--id", "777"]));
    assert_eq!(
        (made.id, made.bounty),
        (777, bounty_pda(&fx.creator.address, 777))
    );
    // The same id again: the bounty exists, so nothing is sent and it is a failure.
    let sends = fx.chain().sends();
    let again = fx.create_proof_with(&asset, 1, 1, &["--id", "777"]);
    again.failed();
    assert!(
        again.says("a bounty with id 777 exists already"),
        "{}",
        again.transcript()
    );
    assert_eq!(again.must_field("bounty"), made.bounty.to_string());
    assert_eq!(fx.chain().sends(), sends, "nothing was sent");
    assert_eq!(fx.bounties().len(), 1);
}

#[test]
fn a_proof_mode_create_with_an_unknown_outcome_exits_3_and_names_the_bounty_and_its_id() {
    let fx = Fx::devnet();
    let asset = fx.default_asset(Kind::Sol);
    fx.chain().set_rule(|tx| {
        if create_args(tx).is_some() {
            Action::Hide { forward: true }
        } else {
            Action::Pass
        }
    });
    let out = fx.create_proof_with(&asset, 2, 1, &[]);
    out.code(3);
    let args = create_args(&fx.chain().sent_transactions()[0]).unwrap();
    assert_eq!((args.mode, args.scheme), (1, 1));
    let bounty = bounty_pda(&fx.creator.address, args.id);
    assert!(out.says(&bounty.to_string()), "{}", out.transcript());
    assert!(out.says(&format!("id: {}", args.id)));
    assert!(out.says(&format!("--id {}", args.id)));
    for signature in fx.chain().attempted_signatures() {
        assert!(
            out.says(&signature.to_string()),
            "every signature is listed"
        );
    }
}

// ---------------------------------------------------------------------------------------------
// What conflicts or is missing: wrong usage, nothing read, nothing sent
// ---------------------------------------------------------------------------------------------

#[track_caller]
fn usage(fx: &Fx, rest: &[&str], mentions: &[&str]) {
    let out = arguments(fx, rest);
    out.code(2);
    for word in mentions {
        assert!(
            out.says(word),
            "the error names {word}\n{}",
            out.transcript()
        );
    }
    assert!(
        out.stdout.is_empty(),
        "nothing on standard output\n{}",
        out.transcript()
    );
    assert_eq!(fx.chain().sends(), 0, "{rest:?}: nothing was sent");
    assert!(
        lock(&fx.host.genesis_asked).is_empty(),
        "{rest:?}: the chain was not asked anything"
    );
    assert!(fx.bounties().is_empty());
}

#[test]
fn scheme_conflicts_with_commit_for_and_reveal_for() {
    let fx = Fx::devnet();
    usage(
        &fx,
        &[
            "--scheme",
            "1",
            "--expires-in",
            "2h",
            "--commit-for",
            "30m",
            "--reveal-for",
            "2h",
        ],
        &["--scheme", "--commit-for"],
    );
    usage(
        &fx,
        &["--scheme", "1", "--expires-in", "2h", "--commit-for", "30m"],
        &["--scheme", "--commit-for"],
    );
    usage(
        &fx,
        &["--scheme", "1", "--expires-in", "2h", "--reveal-for", "2h"],
        &["--scheme", "--reveal-for"],
    );
}

#[test]
fn scheme_and_expires_in_need_each_other() {
    let fx = Fx::devnet();
    usage(&fx, &["--scheme", "1"], &["--expires-in"]);
    usage(&fx, &["--expires-in", "2h"], &["--scheme"]);
    usage(
        &fx,
        &[
            "--expires-in",
            "2h",
            "--commit-for",
            "30m",
            "--reveal-for",
            "2h",
        ],
        &["--scheme"],
    );
}

#[test]
fn a_create_needs_one_form_of_the_schedule() {
    let fx = Fx::devnet();
    usage(&fx, &[], &["--commit-for"]);
    usage(&fx, &["--commit-for", "30m"], &["--reveal-for"]);
    usage(&fx, &["--reveal-for", "2h"], &["--commit-for"]);
}

#[test]
fn a_scheme_that_is_no_number_of_two_bytes_is_wrong_usage() {
    let fx = Fx::devnet();
    for bad in ["abc", "-1", "65536", "1.5", "", "0x1"] {
        let scheme = format!("--scheme={bad}");
        usage(&fx, &[&scheme, "--expires-in", "2h"], &["--scheme"]);
    }
}

#[test]
fn a_scheme_the_cli_does_not_know_is_wrong_usage_before_the_chain_is_read() {
    let fx = Fx::devnet();
    for scheme in ["0", "6", "7", "255", "65002", "65003", "65535"] {
        usage(
            &fx,
            &["--scheme", scheme, "--expires-in", "2h"],
            &[&format!(
                "scheme {scheme} is not a proof scheme this CLI knows"
            )],
        );
    }
}

#[test]
fn expires_in_is_at_least_an_hour_and_thirty_seconds() {
    let fx = Fx::devnet();
    for short in ["3629s", "3600s", "1h", "59m", "30s", "0s"] {
        usage(&fx, &["--scheme", "1", "--expires-in", short], &["3630"]);
    }
    let out = arguments(&fx, &["--scheme", "1", "--expires-in", "3630s"]);
    out.ok();
    let id = out.must_field("id");
    let data = fx.bounty_data(&bounty_pda(&fx.creator.address, id.parse().unwrap()));
    assert_eq!(reveal_deadline_of(&data), NOW + 3_630);
}

#[test]
fn expires_in_is_at_most_a_year() {
    let fx = Fx::devnet();
    usage(
        &fx,
        &["--scheme", "1", "--expires-in", "31536001s"],
        &["365 days"],
    );
    usage(
        &fx,
        &["--scheme", "1", "--expires-in", "366d"],
        &["365 days"],
    );
    let out = arguments(&fx, &["--scheme", "1", "--expires-in", "365d"]);
    out.ok();
    let id: u64 = out.must_field("id").parse().unwrap();
    let data = fx.bounty_data(&bounty_pda(&fx.creator.address, id));
    assert_eq!(reveal_deadline_of(&data), NOW + 365 * 86_400);
}

#[test]
fn expires_in_is_a_whole_number_with_a_unit() {
    let fx = Fx::devnet();
    for bad in ["7200", "2", "1.5h", "2 h", "h", "2x", "-2h", "2hh", "abc"] {
        let expires = format!("--expires-in={bad}");
        let out = arguments(&fx, &["--scheme", "1", &expires]);
        out.code(2);
        assert!(
            out.says("--expires-in") || out.says("expires-in"),
            "{bad}\n{}",
            out.transcript()
        );
        assert_eq!(fx.chain().sends(), 0, "{bad}");
    }
    // The units of 7.4.
    for good in ["7200s", "120m", "2h", "1d"] {
        arguments(&fx, &["--scheme", "1", "--expires-in", good]).ok();
    }
}

#[test]
fn the_board_the_winners_and_the_prize_are_checked_as_in_commit_reveal() {
    let fx = Fx::devnet();
    let creator = fx.creator.file();
    let run = |board: &str, winners: &str, prize: &str| {
        fx.cmd(
            "create",
            &[
                "--keypair",
                &creator,
                "--board",
                board,
                "--winners",
                winners,
                "--prize",
                prize,
                "--scheme",
                "1",
                "--expires-in",
                "2h",
            ],
        )
    };
    run("12", "1", "0.01").code(2);
    run(&"1".repeat(16), "1", "0.01").code(2);
    run(&board_text(), "0", "0.01").code(2);
    run(&board_text(), "33", "0.01").code(2);
    run(&board_text(), "1", "0.0000000001").code(2);
    run(&board_text(), "1", "abc").code(2);
    assert_eq!(fx.chain().sends(), 0);
    run(&board_text(), "32", "0.001").ok();
}

#[test]
fn a_create_without_the_scheme_of_the_build_is_the_programs_answer_and_exits_1() {
    // The default build has no key for any scheme: the CLI knows scheme 1, the program refuses it.
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    let out = fx.create_proof_with(&asset, 1, 1, &[]);
    out.failed();
    assert!(out.says("0x1790"), "{}", out.transcript());
    assert!(fx.bounties().is_empty());
}

#[test]
fn a_proof_mode_create_signs_nothing_on_mainnet() {
    let fx = Fx::devnet();
    fx.host.set_genesis(Ok(MAINNET_HASH.to_string()));
    let asset = fx.default_asset(Kind::Sol);
    let out = fx.create_proof_with(&asset, 1, 1, &[]);
    out.failed();
    assert_eq!(fx.chain().sends(), 0);
}
