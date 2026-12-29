//! What the output must hold (spec 7.4): results that cannot be written, amounts in the asset's
//! unit, a node that answers wrongly, and the lines a failed `e2e` prints to finish the run.

use std::io::{ErrorKind, Write};

use solana_address::Address;

use crate::e2e::{run_e2e, utc};
use crate::e2e_fail::{break_step, Step};
use crate::per_kind;
use crate::world::*;

// ---- 1. standard output that cannot be written ----

/// When a write fails.
#[derive(Clone, Copy)]
enum When {
    /// After this many bytes were accepted (0: from the first write).
    AfterBytes(usize),
    /// At the write that would bring the named word into the text.
    AtWord(&'static str),
}

struct Breaking {
    kind: ErrorKind,
    when: When,
    text: String,
    broken: bool,
}

fn breaking(kind: ErrorKind, when: When) -> Breaking {
    Breaking {
        kind,
        when,
        text: String::new(),
        broken: false,
    }
}

impl Breaking {
    fn error(&mut self) -> std::io::Error {
        self.broken = true;
        std::io::Error::new(self.kind, "the disk is full")
    }
}

impl Write for Breaking {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match self.when {
            When::AfterBytes(limit) => {
                let room = limit.saturating_sub(self.text.len());
                if room == 0 {
                    return Err(self.error());
                }
                let n = room.min(buf.len());
                self.text.push_str(&String::from_utf8_lossy(&buf[..n]));
                Ok(n)
            }
            When::AtWord(word) => {
                let candidate = format!("{}{}", self.text, String::from_utf8_lossy(buf));
                if candidate.contains(word) {
                    return Err(self.error());
                }
                self.text = candidate;
                Ok(buf.len())
            }
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        if self.broken || matches!(self.when, When::AfterBytes(0)) {
            return Err(std::io::Error::new(self.kind, "the disk is full"));
        }
        Ok(())
    }
}

/// The errors that are no closed pipe, and the closed pipe.
const FAILS: [ErrorKind; 2] = [ErrorKind::StorageFull, ErrorKind::Other];

/// The ways the first and a later write can fail.
fn whens() -> [When; 3] {
    [
        When::AfterBytes(0),
        When::AfterBytes(9),
        When::AtWord("signature"),
    ]
}

fn args_of(sub: &str, rest: &[&str]) -> Vec<String> {
    let mut v = vec![sub.to_string()];
    v.extend(rest.iter().map(ToString::to_string));
    v.extend(["--url".to_string(), "localhost".to_string()]);
    v
}

fn go(fx: &Fx, args: &[String], stdout: &mut Breaking) -> Out {
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    fx.run_into(&refs, stdout)
}

/// A bounty with one winner of two revealed and the reveal deadline reached, so that `close`
/// refunds an unwon prize. Returns the bounty and the creator's `close` arguments.
fn ready_to_close(fx: &Fx, asset: &Asset) -> Address {
    let made = fx.create(asset, 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    fx.reveal(&made.bounty, &a, &[]).ok();
    fx.set_unix(reveal_deadline_of(&fx.bounty_data(&made.bounty)));
    made.bounty
}

#[track_caller]
fn assert_signatures_on_stderr(fx: &Fx, out: &Out, mark: usize) {
    let landed = fx.chain().landed();
    assert!(
        landed.len() > mark,
        "something landed\n{}",
        out.transcript()
    );
    for l in &landed[mark..] {
        assert!(
            out.stderr.contains(&l.signature.to_string()),
            "{} is on standard error\n{}",
            l.signature,
            out.transcript()
        );
    }
}

#[test]
fn a_create_that_landed_and_whose_results_cannot_be_written_exits_3_with_the_signature() {
    for kind in FAILS {
        let fx = Fx::new();
        let asset = fx.default_asset(Kind::Sol);
        let mut w = breaking(kind, When::AtWord("signature"));
        let creator = fx.creator.file();
        let board = board_text();
        let out = go(
            &fx,
            &args_of(
                "create",
                &[
                    "--keypair",
                    &creator,
                    "--board",
                    &board,
                    "--winners",
                    "2",
                    "--commit-for",
                    "30m",
                    "--reveal-for",
                    "2h",
                    "--prize",
                    &asset.prize_text(),
                ],
            ),
            &mut w,
        );
        assert_eq!(out.code, 3, "{kind:?}\n{}", out.transcript());
        assert_signatures_on_stderr(&fx, &out, 0);
        assert_eq!(fx.bounties().len(), 1, "the bounty landed");
        // What a script that repeats the create would be told to do is code 3, not 1: nothing here
        // says that no bounty was funded.
        assert!(!out.says("no bounty was created"));
    }
}

#[test]
fn a_create_whose_first_write_fails_signed_nothing_with_code_1_or_exits_3_with_the_signature() {
    for kind in FAILS {
        let fx = Fx::new();
        let asset = fx.default_asset(Kind::Sol);
        let mut w = breaking(kind, When::AfterBytes(0));
        let creator = fx.creator.file();
        let board = board_text();
        let out = go(
            &fx,
            &args_of(
                "create",
                &[
                    "--keypair",
                    &creator,
                    "--board",
                    &board,
                    "--winners",
                    "2",
                    "--commit-for",
                    "30m",
                    "--reveal-for",
                    "2h",
                    "--prize",
                    &asset.prize_text(),
                ],
            ),
            &mut w,
        );
        if fx.chain().landed().is_empty() {
            assert_eq!(
                out.code,
                1,
                "nothing was signed that can land\n{}",
                out.transcript()
            );
            assert!(fx.bounties().is_empty());
        } else {
            assert_eq!(out.code, 3, "{}", out.transcript());
            assert_signatures_on_stderr(&fx, &out, 0);
        }
    }
}

#[test]
fn a_commit_that_landed_and_whose_results_cannot_be_written_exits_3_with_the_signature() {
    for kind in FAILS {
        for when in whens() {
            let fx = Fx::new();
            let made = fx.create(&fx.default_asset(Kind::Sol), 2);
            let a = fx.solver("a");
            let file = fx.solution_file("s.txt", &solution_text());
            let mark = fx.mark();
            let (b, k, s, st) = (
                made.bounty.to_string(),
                a.file(),
                path_str(&file),
                path_str(&fx.store()),
            );
            let mut w = breaking(kind, when);
            let out = go(
                &fx,
                &args_of(
                    "commit",
                    &[&b, "--keypair", &k, "--solution", &s, "--store", &st],
                ),
                &mut w,
            );
            if matches!(when, When::AtWord(_)) || !fx.chain().landed()[mark..].is_empty() {
                assert_eq!(out.code, 3, "{kind:?}\n{}", out.transcript());
                assert_signatures_on_stderr(&fx, &out, mark);
                assert_eq!(fx.submissions().len(), 1);
            } else {
                assert_eq!(out.code, 1, "{kind:?}\n{}", out.transcript());
                assert!(fx.submissions().is_empty());
            }
        }
    }
}

#[test]
fn a_close_that_landed_and_whose_results_cannot_be_written_exits_3_with_the_signature() {
    for kind in FAILS {
        for when in whens() {
            let fx = Fx::new();
            let bounty = ready_to_close(&fx, &fx.default_asset(Kind::Sol));
            let mark = fx.mark();
            let (b, k) = (bounty.to_string(), fx.creator.file());
            let mut w = breaking(kind, when);
            let out = go(&fx, &args_of("close", &[&b, "--keypair", &k]), &mut w);
            assert_eq!(out.code, 3, "{kind:?}\n{}", out.transcript());
            assert_signatures_on_stderr(&fx, &out, mark);
            assert!(!fx.exists(&bounty), "the close landed");
        }
    }
}

#[test]
fn a_status_whose_results_cannot_be_written_exits_1() {
    for kind in FAILS {
        for when in [When::AfterBytes(0), When::AfterBytes(5)] {
            let fx = Fx::new();
            let made = fx.create(&fx.default_asset(Kind::Sol), 2);
            let b = made.bounty.to_string();
            let sends = fx.chain().sends();
            let mut w = breaking(kind, when);
            let out = go(&fx, &args_of("status", &[&b]), &mut w);
            assert_eq!(out.code, 1, "{kind:?}\n{}", out.transcript());
            assert_eq!(fx.chain().sends(), sends);
            assert!(
                !out.stderr.is_empty(),
                "the reason is on standard error\n{}",
                out.transcript()
            );
        }
    }
}

#[test]
fn a_repeated_commit_whose_results_cannot_be_written_exits_1_and_sends_nothing() {
    for kind in FAILS {
        for when in [When::AfterBytes(0), When::AfterBytes(5)] {
            let fx = Fx::new();
            let made = fx.create(&fx.default_asset(Kind::Sol), 2);
            let a = fx.solver("a");
            let file = fx.solution_file("s.txt", &solution_text());
            fx.commit(&made.bounty, &a, &file, &[]).ok();
            let sends = fx.chain().sends();
            let (b, k, s, st) = (
                made.bounty.to_string(),
                a.file(),
                path_str(&file),
                path_str(&fx.store()),
            );
            let mut w = breaking(kind, when);
            let out = go(
                &fx,
                &args_of(
                    "commit",
                    &[&b, "--keypair", &k, "--solution", &s, "--store", &st],
                ),
                &mut w,
            );
            assert_eq!(out.code, 1, "{kind:?}\n{}", out.transcript());
            assert_eq!(fx.chain().sends(), sends, "nothing is sent");
        }
    }
}

#[test]
fn a_closed_pipe_leaves_the_code_the_command_would_have_had() {
    for when in whens() {
        // create
        let fx = Fx::new();
        let asset = fx.default_asset(Kind::Sol);
        let (creator, board) = (fx.creator.file(), board_text());
        let mut w = breaking(ErrorKind::BrokenPipe, when);
        let out = go(
            &fx,
            &args_of(
                "create",
                &[
                    "--keypair",
                    &creator,
                    "--board",
                    &board,
                    "--winners",
                    "2",
                    "--commit-for",
                    "30m",
                    "--reveal-for",
                    "2h",
                    "--prize",
                    &asset.prize_text(),
                ],
            ),
            &mut w,
        );
        assert_eq!(out.code, 0, "create\n{}", out.transcript());

        // commit, then the same commit again, then status
        let made = fx.create(&asset, 2);
        let a = fx.solver("a");
        let file = fx.solution_file("s.txt", &solution_text());
        let (b, k, s, st) = (
            made.bounty.to_string(),
            a.file(),
            path_str(&file),
            path_str(&fx.store()),
        );
        let commit = args_of(
            "commit",
            &[&b, "--keypair", &k, "--solution", &s, "--store", &st],
        );
        let mut w = breaking(ErrorKind::BrokenPipe, when);
        let out = go(&fx, &commit, &mut w);
        assert_eq!(out.code, 0, "commit\n{}", out.transcript());
        assert_eq!(fx.submissions().len(), 1);
        let sends = fx.chain().sends();
        let mut w = breaking(ErrorKind::BrokenPipe, when);
        let out = go(&fx, &commit, &mut w);
        assert_eq!(out.code, 0, "a repeated commit\n{}", out.transcript());
        assert_eq!(fx.chain().sends(), sends);
        let mut w = breaking(ErrorKind::BrokenPipe, when);
        assert_eq!(go(&fx, &args_of("status", &[&b]), &mut w).code, 0, "status");

        // close
        let fx = Fx::new();
        let bounty = ready_to_close(&fx, &asset);
        let (b, k) = (bounty.to_string(), fx.creator.file());
        let mut w = breaking(ErrorKind::BrokenPipe, when);
        let out = go(&fx, &args_of("close", &[&b, "--keypair", &k]), &mut w);
        assert_eq!(out.code, 0, "close\n{}", out.transcript());
        assert!(!fx.exists(&bounty));
    }
}

#[test]
fn a_command_that_fails_anyway_keeps_its_own_code() {
    for kind in [ErrorKind::StorageFull, ErrorKind::BrokenPipe] {
        let fx = Fx::new();
        let made = fx.create(&fx.default_asset(Kind::Sol), 2);
        let a = fx.solver("a");
        let file = fx.solution_file("s.txt", &solution_text());
        fx.commit(&made.bounty, &a, &file, &[]).ok();
        let (b, k) = (made.bounty.to_string(), fx.creator.file());

        // 1: a close that the program refuses (too early, a prize is unwon).
        for when in whens() {
            let mut w = breaking(kind, when);
            let out = go(&fx, &args_of("close", &[&b, "--keypair", &k]), &mut w);
            assert_eq!(out.code, 1, "{kind:?} {}", out.transcript());
        }
        // 2: usage.
        for when in whens() {
            let mut w = breaking(kind, when);
            let out = go(&fx, &args_of("status", &["not-an-address"]), &mut w);
            assert_eq!(out.code, 2, "{kind:?} {}", out.transcript());
            let mut w = breaking(kind, when);
            let out = go(&fx, &args_of("frobnicate", &[]), &mut w);
            assert_eq!(out.code, 2, "{kind:?} {}", out.transcript());
        }
    }
}

#[test]
fn an_unknown_outcome_keeps_code_3_when_the_output_cannot_be_written_either() {
    for kind in [ErrorKind::StorageFull, ErrorKind::BrokenPipe] {
        let fx = Fx::new();
        fx.chain().set_rule(|tx| {
            if create_args(tx).is_some() {
                Action::Hide { forward: true }
            } else {
                Action::Pass
            }
        });
        let asset = fx.default_asset(Kind::Sol);
        let (creator, board) = (fx.creator.file(), board_text());
        let mut w = breaking(kind, When::AfterBytes(0));
        let out = go(
            &fx,
            &args_of(
                "create",
                &[
                    "--keypair",
                    &creator,
                    "--board",
                    &board,
                    "--winners",
                    "2",
                    "--commit-for",
                    "30m",
                    "--reveal-for",
                    "2h",
                    "--prize",
                    &asset.prize_text(),
                ],
            ),
            &mut w,
        );
        assert_eq!(out.code, 3, "{kind:?}\n{}", out.transcript());
        assert!(
            out.stderr
                .contains(&fx.chain().attempted_signatures()[0].to_string()),
            "the signature is on standard error\n{}",
            out.transcript()
        );
    }
}

// ---- 2. amounts in the asset's unit ----

/// Whether `text` holds a number equal to `want` (a decimal such as `1.5`), however many zeros
/// follow it.
fn has_amount(text: &str, want: &str) -> bool {
    fn norm(s: &str) -> Option<String> {
        if s.is_empty() || !s.chars().all(|c| c.is_ascii_digit() || c == '.') {
            return None;
        }
        let s = if s.contains('.') {
            s.trim_end_matches('0').trim_end_matches('.')
        } else {
            s
        };
        let s = s.trim_start_matches('0');
        Some(if s.is_empty() || s.starts_with('.') {
            format!("0{s}")
        } else {
            s.to_string()
        })
    }
    let want = norm(want).unwrap();
    text.split(|c: char| c.is_whitespace() || "(),;:=".contains(c))
        .filter_map(|w| norm(w.trim_end_matches('.')))
        .any(|w| w == want)
}

#[track_caller]
fn assert_in_the_assets_unit(out: &Out, shown: &str, base_units: u64, decimals: u8) {
    assert!(
        !out.says("base unit"),
        "no base units\n{}",
        out.transcript()
    );
    assert!(
        has_amount(&out.all(), shown),
        "{shown} is shown\n{}",
        out.transcript()
    );
    if decimals > 0 && base_units > 0 {
        for form in [base_units.to_string(), group(base_units)] {
            assert!(
                !out.all()
                    .split(|c: char| c.is_whitespace() || "(),;:=".contains(c))
                    .any(|w| w == form),
                "{form} base units are not shown\n{}",
                out.transcript()
            );
        }
    }
}

fn group(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// One unwon prize and one paid, with `shown` per winner: the outputs of `reveal`, `claim`,
/// `close`.
fn amounts_in_unit(kind: Kind, decimals: u8, shown: &str, base: u64) {
    let fx = Fx::new();
    let asset = fx.asset(kind, decimals, base * 10);
    let prize = [("prize", Some(shown))];
    let made = fx.create_made(fx.create_over(&asset, &prize));
    assert_eq!(prize_of(&fx.bounty_data(&made.bounty)), base);
    let (a, b) = (fx.solver("a"), fx.solver("b"));
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    fx.commit(&made.bounty, &b, &file, &[]).ok();
    fx.set_unix(commit_deadline_of(&fx.bounty_data(&made.bounty)) + GAP);

    // A reveal that pays.
    let out = fx.reveal(&made.bounty, &a, &[]);
    out.ok();
    assert_in_the_assets_unit(&out, shown, base, decimals);
    // A reveal that does not claim, and the claim.
    let out = fx.reveal(&made.bounty, &b, &["--no-claim"]);
    out.ok();
    assert!(!out.says("base unit"), "{}", out.transcript());
    let out = fx.simple("claim", &made.bounty, &b, &[]);
    out.ok();
    assert_in_the_assets_unit(&out, shown, base, decimals);

    // Both won: nothing is refunded, the close removes the bounty.
    let out = fx.simple("close", &made.bounty, &fx.creator, &[]);
    out.ok();
    assert!(!out.says("base unit"), "{}", out.transcript());
    assert!(!fx.exists(&made.bounty));

    // A bounty with one prize unwon: the close refunds it and removes the bounty.
    let made = fx.create_made(fx.create_over(&asset, &prize));
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    fx.set_unix(commit_deadline_of(&fx.bounty_data(&made.bounty)) + GAP);
    fx.reveal(&made.bounty, &a, &[]).ok();
    fx.set_unix(reveal_deadline_of(&fx.bounty_data(&made.bounty)));
    let out = fx.simple("close", &made.bounty, &fx.creator, &[]);
    out.ok();
    assert!(!fx.exists(&made.bounty), "the close removed the bounty");
    assert_in_the_assets_unit(&out, shown, base, decimals);
}

fn amounts_with_six_decimals(kind: Kind) {
    match kind {
        Kind::Sol => amounts_in_unit(kind, 9, "0.0015", 1_500_000),
        _ => amounts_in_unit(kind, 6, "1.5", 1_500_000),
    }
}
per_kind!(amounts_with_six_decimals);

#[test]
fn amounts_follow_the_mints_decimals() {
    for kind in [Kind::Spl, Kind::T22] {
        amounts_in_unit(kind, 0, "7", 7);
        amounts_in_unit(kind, 9, "0.25", 250_000_000);
    }
}

// ---- 3. a node that answers wrongly ----

#[test]
fn a_node_that_answers_with_other_accounts_than_asked_is_a_failure_and_signs_nothing() {
    for kind in [Kind::Sol, Kind::Spl] {
        let fx = Fx::new();
        let asset = fx.default_asset(kind);
        let made = fx.create(&asset, 2);
        let (a, b) = (fx.solver("a"), fx.solver("b"));
        let file = fx.solution_file("s.txt", &solution_text());
        fx.commit(&made.bounty, &a, &file, &[]).ok();
        fx.set_unix(commit_deadline_of(&fx.bounty_data(&made.bounty)) + GAP);
        fx.reveal(&made.bounty, &a, &["--no-claim"]).ok();
        let bounty = made.bounty.to_string();

        fx.chain()
            .wrong_accounts
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let sends = fx.chain().sends();
        let mut cases: Vec<Out> = vec![
            fx.status(&made.bounty, &[]),
            fx.commit(&made.bounty, &b, &file, &[]),
            fx.reveal(&made.bounty, &a, &[]),
            fx.simple("claim", &made.bounty, &a, &[]),
            fx.simple("close", &made.bounty, &fx.creator, &[]),
            fx.simple("recover-rent", &made.bounty, &a, &[]),
        ];
        if asset.is_token() {
            cases.push(fx.create_with(&asset, 2, &[]));
        }
        for out in &cases {
            assert_eq!(out.code, 1, "{kind:?} {bounty}\n{}", out.transcript());
        }
        assert_eq!(
            fx.chain().sends(),
            sends,
            "{kind:?}: nothing was signed on the strength of a wrong answer"
        );
    }
}

// ---- 4 and 5. the lines a failed e2e prints to finish the run ----

/// A POSIX shell's words of `line`, or why a shell would do something else with it.
fn posix_words(line: &str) -> Result<Vec<String>, String> {
    let mut words = Vec::new();
    let mut cur: Option<String> = None;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            c if c.is_whitespace() => words.extend(cur.take()),
            '\'' => {
                let w = cur.get_or_insert_with(String::new);
                loop {
                    match chars.next() {
                        Some('\'') => break,
                        Some(c) => w.push(c),
                        None => return Err("an open single quote".into()),
                    }
                }
            }
            '"' => {
                let w = cur.get_or_insert_with(String::new);
                loop {
                    match chars.next() {
                        Some('"') => break,
                        Some('\\') => match chars.next() {
                            Some(c @ ('$' | '`' | '"' | '\\')) => w.push(c),
                            Some(c) => {
                                w.push('\\');
                                w.push(c)
                            }
                            None => return Err("an open double quote".into()),
                        },
                        Some(c @ ('$' | '`')) => {
                            return Err(format!("`{c}` acts inside double quotes"))
                        }
                        Some(c) => w.push(c),
                        None => return Err("an open double quote".into()),
                    }
                }
            }
            '\\' => match chars.next() {
                Some(c) => cur.get_or_insert_with(String::new).push(c),
                None => return Err("a trailing backslash".into()),
            },
            ';' | '&' | '|' | '<' | '>' | '(' | ')' | '$' | '`' | '*' | '?' | '[' | ']' | '{'
            | '}' | '!' => return Err(format!("`{c}` outside quotes")),
            '~' | '#' | '=' if cur.is_none() => {
                return Err(format!("`{c}` at the start of a word"))
            }
            c => cur.get_or_insert_with(String::new).push(c),
        }
    }
    words.extend(cur);
    Ok(words)
}

fn is_command(line: &str) -> bool {
    line.starts_with("sudoku-bounty ") || line.starts_with("solana ")
}

/// The finish block of a failed `e2e`: from its first command to its last, with the comments
/// above the first. Every line of it has to be a command or a comment.
fn finish_block(out: &Out) -> Vec<String> {
    let text = if out.stderr.lines().any(|l| is_command(l.trim_start())) {
        &out.stderr
    } else {
        &out.stdout
    };
    let lines: Vec<String> = text.lines().map(|l| l.trim_start().to_string()).collect();
    let first = lines
        .iter()
        .position(|l| is_command(l))
        .unwrap_or_else(|| panic!("the output gives commands\n{}", out.transcript()));
    let last = lines.iter().rposition(|l| is_command(l)).unwrap();
    let mut start = first;
    while start > 0 && lines[start - 1].starts_with('#') {
        start -= 1;
    }
    lines[start..=last]
        .iter()
        .filter(|l| !l.trim().is_empty())
        .cloned()
        .collect()
}

#[track_caller]
fn assert_pasteable(block: &[String], out: &Out) {
    for line in block {
        if let Some(comment) = line.strip_prefix('#') {
            for c in comment.chars() {
                assert!(
                    !"`$\\\"';&|<>(){}[]*?~!".contains(c),
                    "`{c}` in the comment `{line}` acts in a shell\n{}",
                    out.transcript()
                );
            }
        } else if is_command(line) {
            let words =
                posix_words(line).unwrap_or_else(|e| panic!("`{line}`: {e}\n{}", out.transcript()));
            assert!(words.len() >= 2, "{line}");
        } else {
            panic!(
                "`{line}` is neither a command nor a comment\n{}",
                out.transcript()
            );
        }
    }
}

/// The key files of a run, each as one word of some command, however the path is quoted.
#[track_caller]
fn assert_paths_survive_the_shell(block: &[String], dir: &std::path::Path, out: &Out) {
    let words: Vec<String> = block
        .iter()
        .filter(|l| is_command(l))
        .flat_map(|l| posix_words(l).unwrap())
        .collect();
    for (path, _) in key_files_in(dir) {
        let p = path_str(&path);
        assert!(
            words.contains(&p),
            "{p} is one word of a command\n{}",
            out.transcript()
        );
    }
}

/// The comment lines just above the `close` command, if there is one.
fn above_close(block: &[String]) -> Option<String> {
    let at = block
        .iter()
        .position(|l| l.starts_with("sudoku-bounty close"))?;
    let mut text = String::new();
    for l in block[..at].iter().rev() {
        if !l.starts_with('#') {
            break;
        }
        text.push_str(l);
        text.push('\n');
    }
    Some(text)
}

#[derive(Clone, Copy, Debug)]
enum Stop {
    Step(Step),
    CreateUnknown { forward: bool },
}

fn stop_e2e(kind: Kind, stop: Stop, dir_name: &str) {
    let fx = Fx::new();
    let dir = fx.tmp.join(dir_name);
    match stop {
        Stop::Step(step) => break_step(&fx, step),
        Stop::CreateUnknown { forward } => fx.chain().set_rule(move |tx| {
            if create_args(tx).is_some() {
                Action::Hide { forward }
            } else {
                Action::Pass
            }
        }),
    }
    let out = run_e2e(&fx, kind, &dir, &[]);
    match stop {
        Stop::Step(_) => {
            out.failed();
        }
        Stop::CreateUnknown { .. } => {
            out.code(3);
        }
    }
    let block = finish_block(&out);
    assert_pasteable(&block, &out);
    assert_paths_survive_the_shell(&block, &dir, &out);

    // The close opens at the reveal deadline, which is known once a create was sent.
    let deadline = fx
        .chain()
        .sent_transactions()
        .iter()
        .find_map(create_args)
        .map(|a| a.reveal_deadline);
    let exists = !fx.bounties().is_empty();
    let above = above_close(&block);
    let names_the_deadline_itself =
        |above: &str, d: i64| above.contains(&d.to_string()) || above.contains(&utc(d));
    if let Stop::CreateUnknown { .. } = stop {
        // The deadline is not known after a create with an unknown outcome: the lines say when
        // the close opens and where to read it.
        let above =
            above.unwrap_or_else(|| panic!("a `close` command is given\n{}", out.transcript()));
        // The first command checks that the bounty exists: the others make sense only if it does.
        let first = block
            .iter()
            .find(|l| is_command(l))
            .expect("a command is given");
        let words = posix_words(first).unwrap();
        let args = fx
            .chain()
            .sent_transactions()
            .iter()
            .find_map(create_args)
            .expect("a create was sent");
        assert_eq!(
            words.get(..3),
            Some(
                &[
                    "sudoku-bounty".to_string(),
                    "status".to_string(),
                    bounty_pda(&fx.creator.address, args.id).to_string()
                ][..]
            ),
            "the first command of the finish block is `status <bounty>`\n{}",
            out.transcript()
        );
        let low = above.to_lowercase();
        assert!(
            low.contains("reveal deadline") || low.contains("reveal_deadline"),
            "the lines before `close` say it opens at the reveal deadline\n{above}"
        );
        assert!(
            low.contains("status"),
            "and that `status` shows it\n{above}"
        );
        return;
    }
    match (exists, deadline) {
        (true, Some(d)) => {
            let above =
                above.unwrap_or_else(|| panic!("a `close` command is given\n{}", out.transcript()));
            assert!(
                names_the_deadline_itself(&above, d),
                "the lines before `close` name {d} ({})\n{above}\n{}",
                utc(d),
                out.transcript()
            );
        }
        (false, Some(d)) => {
            if let Some(above) = above {
                assert!(
                    names_the_deadline_itself(&above, d),
                    "{above}\n{}",
                    out.transcript()
                );
            }
        }
        (_, None) => {}
    }
}

const AWKWARD: &str = "it's a dir";

fn stops(kind: Kind) -> Vec<Stop> {
    let mut v = vec![
        Stop::Step(Step::Fund),
        Stop::Step(Step::Create),
        Stop::Step(Step::Commit),
        Stop::Step(Step::Reveal),
        Stop::Step(Step::Close),
        Stop::Step(Step::Sweep),
        Stop::CreateUnknown { forward: true },
        Stop::CreateUnknown { forward: false },
    ];
    if kind != Kind::Sol {
        v.push(Stop::Step(Step::Mint));
    }
    v
}

fn finish_lines_after_each_stop(kind: Kind) {
    for stop in stops(kind) {
        for dir in ["run", AWKWARD] {
            eprintln!("{kind:?} {stop:?} {dir}");
            stop_e2e(kind, stop, dir);
        }
    }
}
per_kind!(finish_lines_after_each_stop);

#[test]
fn the_finish_lines_name_the_time_the_close_opens() {
    // The deadline is named, not only present: a commit that stops the run leaves a bounty whose
    // close waits for it.
    let fx = Fx::new();
    break_step(&fx, Step::Commit);
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, Kind::Sol, &dir, &[]);
    out.failed();
    let data = fx.bounty_data(&fx.bounties()[0]);
    let d = reveal_deadline_of(&data);
    let block = finish_block(&out);
    let above = above_close(&block).expect("a close command");
    assert!(
        above.contains(&d.to_string()) || above.contains(&utc(d)),
        "{above}"
    );
    assert!(
        !above.contains(&utc(commit_deadline_of(&data)))
            || utc(commit_deadline_of(&data)) == utc(d),
        "it is the reveal deadline, not the commit deadline: {above}"
    );
}

#[test]
fn creators_key_is_never_part_of_a_comment() {
    // A comment holds no path: a path may hold what a shell acts on.
    let fx = Fx::new();
    break_step(&fx, Step::Reveal);
    let dir = fx.tmp.join(AWKWARD);
    let out = run_e2e(&fx, Kind::Sol, &dir, &[]);
    out.failed();
    for line in finish_block(&out).iter().filter(|l| l.starts_with('#')) {
        assert!(!line.contains("it's"), "{line}");
        assert!(!line.contains(&path_str(&dir)), "{line}");
    }
}
