//! What `e2e` checks before it sends anything: the SOL it needs and where it may run (spec 7.4).

use crate::e2e::run_e2e;
use crate::world::*;

/// Runs `e2e` against `url`, whose genesis hash is `hash`.
fn on(url: &str, hash: Result<String, String>) -> (Fx, Out) {
    let fx = Fx::new();
    fx.host.set_genesis(hash);
    let (k, d) = (fx.creator.file(), path_str(&fx.tmp.join("run")));
    let out = fx.run(&[
        "e2e",
        "--url",
        url,
        "--asset",
        "sol",
        "--keypair",
        &k,
        "--dir",
        &d,
    ]);
    (fx, out)
}

#[track_caller]
fn assert_refused(fx: &Fx, out: &Out) {
    out.failed();
    assert_eq!(
        fx.chain().sends(),
        0,
        "nothing was sent\n{}",
        out.transcript()
    );
    assert!(fx.host.chain.landed().is_empty());
    assert!(
        key_files_in(&fx.tmp.join("run")).is_empty(),
        "no wallet was made"
    );
}

#[track_caller]
fn assert_accepted(fx: &Fx, out: &Out) {
    out.ok();
    assert!(!fx.chain().landed().is_empty(), "{}", out.transcript());
}

#[test]
fn devnets_genesis_hash_is_accepted() {
    let (fx, out) = on("devnet", Ok(DEVNET_HASH.into()));
    assert_accepted(&fx, &out);
}

#[test]
fn a_devnet_hash_is_accepted_on_any_host() {
    let (fx, out) = on("https://rpc.example.test", Ok(DEVNET_HASH.into()));
    assert_accepted(&fx, &out);
}

#[test]
fn mainnet_betas_genesis_hash_is_refused_on_devnets_address() {
    let (fx, out) = on("devnet", Ok(MAINNET_HASH.into()));
    assert_refused(&fx, &out);
    assert!(out.says("mainnet"), "{}", out.transcript());
}

#[test]
fn mainnet_betas_genesis_hash_is_refused_on_every_host() {
    for url in [
        "https://rpc.example.test",
        "localhost",
        "http://127.0.0.1:8899",
        "http://[::1]:8899",
    ] {
        let (fx, out) = on(url, Ok(MAINNET_HASH.into()));
        assert_refused(&fx, &out);
    }
}

#[test]
fn an_unknown_genesis_hash_on_another_host_is_refused() {
    let (fx, out) = on("https://rpc.example.test", Ok(local_hash()));
    assert_refused(&fx, &out);
}

#[test]
fn a_genesis_hash_that_cannot_be_read_is_refused() {
    for url in ["devnet", "localhost", "https://rpc.example.test"] {
        let (fx, out) = on(url, Err("could not reach the node".into()));
        assert_refused(&fx, &out);
    }
}

#[test]
fn a_genesis_hash_that_is_not_a_hash_is_refused() {
    for junk in ["", "not a hash", "0OIl", "<html>502</html>"] {
        let (fx, out) = on("https://rpc.example.test", Ok(junk.into()));
        assert_refused(&fx, &out);
    }
}

#[test]
fn the_same_computer_runs_with_any_hash_but_mainnet_betas() {
    for url in [
        "localhost",
        "http://localhost:8899",
        "http://localhost",
        "http://127.0.0.1:8899",
        "http://127.0.0.1",
        "http://[::1]:8899",
        "http://LOCALHOST:8899",
    ] {
        let (fx, out) = on(url, Ok(local_hash()));
        assert_accepted(&fx, &out);
    }
}

#[test]
fn an_address_that_only_looks_like_the_same_computer_is_not_one() {
    for url in [
        "http://localhost.example.com",
        "http://127.0.0.1.example.com",
        "http://127.0.0.1@example.com",
        "http://localhost@example.com:8899",
        "http://example.com/?localhost",
        "http://example.com/localhost",
        "http://example.com/?127.0.0.1",
        "http://example.com#localhost",
        "http://example.com:8899/127.0.0.1",
        "http://notlocalhost:8899",
        "http://128.0.0.1:8899",
    ] {
        let (fx, out) = on(url, Ok(local_hash()));
        assert!(
            out.code == 1,
            "{url} was taken for the same computer\n{}",
            out.transcript()
        );
        assert_refused(&fx, &out);
    }
}

// ---- the creator's SOL ----

/// Numbers of SOL or lamports in a message, in lamports, in the order they appear.
pub(crate) fn amounts(text: &str) -> Vec<i128> {
    let words: Vec<&str> = text.split_whitespace().collect();
    let mut out = Vec::new();
    for (i, w) in words.iter().enumerate() {
        let w = w.trim_matches(|c: char| !c.is_ascii_digit() && c != '.');
        if w.is_empty() || !w.chars().all(|c| c.is_ascii_digit() || c == '.') || w == "." {
            continue;
        }
        let unit = words
            .get(i + 1)
            .map(|u| u.to_lowercase())
            .unwrap_or_default();
        let lamports = if unit.starts_with("lamport") {
            w.parse::<i128>().ok()
        } else if w.contains('.') || unit.starts_with("sol") {
            let (whole, frac) = w.split_once('.').unwrap_or((w, ""));
            if frac.len() > 9 {
                continue;
            }
            let frac = format!("{frac:0<9}");
            whole
                .parse::<i128>()
                .ok()
                .map(|n| n * 1_000_000_000 + frac.parse::<i128>().unwrap_or(0))
        } else {
            None
        };
        out.extend(lamports);
    }
    out
}

fn poor_run(balance: u64) -> (Fx, Out) {
    let fx = Fx::with_creator_balance(balance);
    let out = run_e2e(&fx, Kind::Sol, &fx.tmp.join("run"), &[]);
    (fx, out)
}

#[test]
fn too_little_sol_sends_nothing_and_names_the_missing_amount() {
    let (fx, out) = poor_run(2_000_000);
    assert_refused(&fx, &out);
    assert!(out.says("sol"), "{}", out.transcript());
    assert!(
        !amounts(&out.all()).is_empty(),
        "an amount is named\n{}",
        out.transcript()
    );
}

#[test]
fn the_missing_amount_falls_by_what_the_creator_holds() {
    let (_, poor) = poor_run(2_000_000);
    let (_, less_poor) = poor_run(3_000_000);
    let (a, b) = (amounts(&poor.all()), amounts(&less_poor.all()));
    let step = 1_000_000;
    assert_eq!(
        a.len(),
        b.len(),
        "the same message\n{}\n{}",
        poor.transcript(),
        less_poor.transcript()
    );
    assert!(
        a.iter().zip(&b).any(|(x, y)| x - y == step),
        "one of the amounts in the message is the missing one: {a:?} against {b:?}\n{}\n{}",
        poor.transcript(),
        less_poor.transcript()
    );
}

#[test]
fn holding_what_was_missing_is_enough() {
    let (_, poor) = poor_run(2_000_000);
    let (_, less_poor) = poor_run(3_000_000);
    let (a, b) = (amounts(&poor.all()), amounts(&less_poor.all()));
    let missing = a
        .iter()
        .zip(&b)
        .find(|(x, y)| *x - *y == 1_000_000)
        .map(|(x, _)| *x)
        .expect("the missing amount is named");
    let funded = u64::try_from(2_000_000 + missing).unwrap();
    let (fx, out) = poor_run(funded);
    assert_accepted(&fx, &out);
}

#[test]
fn an_empty_creator_is_refused_too() {
    let (fx, out) = poor_run(0);
    assert_refused(&fx, &out);
}
