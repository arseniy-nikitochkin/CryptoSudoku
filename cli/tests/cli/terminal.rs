//! Spec 7.4 "Output": control characters in a text that comes from outside, such as a node's
//! error message, are replaced, so that it cannot move the cursor, change what is on the screen
//! or reach the clipboard. A value with a line break stays on one line, and normal text,
//! non-ASCII letters included, is unchanged.

use std::sync::atomic::Ordering;

use crate::world::*;

/// Every C0 character but the line feed and the tab, DEL, the C1 characters, the characters that
/// set the direction of text, and the Unicode line and paragraph separators.
fn forbidden(c: char) -> bool {
    (c < ' ' && c != '\n' && c != '\t')
        || c == '\u{7f}'
        || ('\u{80}'..='\u{9f}').contains(&c)
        || matches!(
            c,
            '\u{61c}'
                | '\u{200e}'
                | '\u{200f}'
                | '\u{2028}'..='\u{202e}'
                | '\u{2066}'..='\u{2069}'
        )
}

#[track_caller]
fn assert_clean(out: &Out) {
    for (stream, text) in [
        ("standard output", &out.stdout),
        ("standard error", &out.stderr),
    ] {
        if let Some(c) = text.chars().find(|c| forbidden(*c)) {
            panic!(
                "U+{:04X} reached {stream}\n{}",
                u32::from(c),
                out.transcript().escape_debug()
            );
        }
    }
}

/// Text that moves the cursor, clears the screen, sets the window title, writes to the
/// clipboard, and every control character that exists.
fn hostile() -> String {
    let mut text = String::from("start ");
    text.push_str("\u{1b}[2J\u{1b}[1;1H\u{1b}[31m");
    text.push_str("\u{1b}]52;c;SGVsbG8=\u{7}");
    text.push_str("\u{1b}]0;owned\u{1b}\\");
    text.push_str("\u{9b}2J\u{9d}0;owned\u{9c}\u{90}x\u{9c}");
    for c in (0u8..0x20).filter(|c| *c != b'\n' && *c != b'\t') {
        text.push(char::from(c));
    }
    text.push('\u{7f}');
    for c in '\u{80}'..='\u{9f}' {
        text.push(c);
    }
    text.push_str("\u{202e}\u{202d}\u{202a}\u{202b}\u{202c}\u{2066}\u{2067}\u{2068}\u{2069}");
    text.push_str("\u{200e}\u{200f}\u{61c}\u{2028}\u{2029}");
    text.push_str(" end");
    text
}

const PLAIN: &str = "Ünïcödé 日本語 Ωmega ✓ 😀";

/// A node that is down and whose error message carries `text`.
fn node_down_with(fx: &Fx, text: &str) {
    *lock(&fx.chain().leak) = format!(" [{text}]");
    fx.chain().reads_down.store(true, Ordering::SeqCst);
}

#[test]
fn control_characters_of_a_nodes_error_text_reach_neither_stream() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 1);
    let (b, k) = (made.bounty.to_string(), fx.creator.file());
    let a = fx.solver("a");
    let (ak, st) = (a.file(), path_str(&fx.store()));
    let sol = path_str(&fx.solution_file("s.txt", &solution_text()));
    node_down_with(&fx, &format!("{} {PLAIN} {}", hostile(), hostile()));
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
        ("reveal", vec![b.as_str(), "--keypair", &ak, "--store", &st]),
        ("claim", vec![b.as_str(), "--keypair", &ak]),
        ("close", vec![b.as_str(), "--keypair", &k]),
        ("recover-rent", vec![b.as_str(), "--keypair", &ak]),
        ("e2e", vec!["--asset", "sol", "--keypair", &k]),
    ] {
        let out = fx.cmd(sub, &rest);
        assert_ne!(out.code, 0, "{sub} fails with the node down");
        assert_clean(&out);
        // The error still says what went wrong: the text around the control characters stays.
        assert!(
            out.stderr.contains("start ") && out.stderr.contains(" end"),
            "{sub}: the node's text is shown, cleaned\n{}",
            out.transcript().escape_debug()
        );
    }
}

#[test]
fn normal_text_of_a_nodes_error_is_unchanged_non_ascii_letters_included() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 1);
    let b = made.bounty.to_string();
    node_down_with(
        &fx,
        &format!("{PLAIN}, code -32005: \"too busy\" (retry 5s); tab\there"),
    );
    let out = fx.cmd("status", &[&b]);
    assert_ne!(out.code, 0);
    assert_clean(&out);
    assert!(
        out.stderr.contains(&format!(
            "{PLAIN}, code -32005: \"too busy\" (retry 5s); tab\there"
        )),
        "{}",
        out.transcript().escape_debug()
    );
}

#[test]
fn a_line_break_in_a_nodes_error_text_does_not_forge_a_line() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 1);
    let b = made.bounty.to_string();
    node_down_with(
        &fx,
        "first\nFORGED: second\r\nFORGED: third\u{2028}FORGED: fourth",
    );
    for sub in ["status", "list"] {
        let rest: Vec<&str> = if sub == "status" { vec![&b] } else { vec![] };
        let out = fx.cmd(sub, &rest);
        assert_ne!(out.code, 0);
        assert_clean(&out);
        for line in out.stderr.lines().chain(out.stdout.lines()) {
            assert!(
                !line.starts_with("FORGED"),
                "{sub}: a line of the node's text stands on its own\n{}",
                out.transcript().escape_debug()
            );
        }
        assert!(out.stderr.contains("first"), "{sub}");
    }
}

#[test]
fn control_characters_of_a_hosts_error_text_reach_neither_stream() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 1);
    let b = made.bounty.to_string();
    let a = fx.solver("a");
    // The genesis hash cannot be read: the host says why, in text of its own.
    fx.host
        .set_genesis(Err(format!("{} {PLAIN} {}", hostile(), hostile())));
    let st = path_str(&fx.store());
    let sol = path_str(&fx.solution_file("s.txt", &solution_text()));
    for (sub, rest) in [
        ("status", vec![b.as_str()]),
        ("prune", vec!["--store", st.as_str()]),
        (
            "commit",
            vec![
                &b,
                "--keypair",
                &a.file(),
                "--solution",
                &sol,
                "--store",
                &st,
            ],
        ),
        ("close", vec![&b, "--keypair", &fx.creator.file()]),
    ] {
        let rest: Vec<&str> = rest.iter().map(|s| &**s).collect();
        let out = fx.cmd(sub, &rest);
        assert_ne!(out.code, 0, "{sub}");
        assert_clean(&out);
    }
}

#[test]
fn control_characters_in_a_refused_argument_reach_neither_stream() {
    let fx = Fx::new();
    // Short values are repeated by the argument parser's error: three characters are not left out.
    for value in ["\u{1b}[J", "\u{1b}]0", "\u{9b}2J", "\u{202e}ab"] {
        let out = fx.cmd("list", &["--phase", value]);
        out.code(2);
        assert_clean(&out);
    }
    let out = fx.run(&["list", "--url", "\u{1b}[2J\u{1b}]52;c;AAAA\u{7}"]);
    assert_ne!(out.code, 0);
    assert_clean(&out);
    // The endpoint of the environment is outside text too.
    *lock(&fx.host.env_url) = Some("\u{1b}]52;c;AAAA\u{7}\u{202e}".into());
    let out = fx.run(&["list"]);
    assert_ne!(out.code, 0);
    assert_clean(&out);
}

#[test]
fn a_value_with_a_line_break_stays_on_one_line_in_the_results() {
    // The directory of an `e2e` is printed as a result line, and is text the shell gave.
    let fx = Fx::new();
    let dir = fx.tmp.join("run\nFORGED: yes\u{1b}[2J\u{202e}end");
    let (k, d) = (fx.creator.file(), path_str(&dir));
    let out = fx.cmd("e2e", &["--asset", "sol", "--keypair", &k, "--dir", &d]);
    assert_clean(&out);
    for line in out.stdout.lines().chain(out.stderr.lines()) {
        assert!(
            !line.starts_with("FORGED"),
            "a line of the value stands on its own\n{}",
            out.transcript().escape_debug()
        );
    }
    assert!(
        out.stdout
            .lines()
            .any(|l| l.starts_with("directory: ") && l.contains("run")),
        "the value is on its result line\n{}",
        out.transcript().escape_debug()
    );
}
