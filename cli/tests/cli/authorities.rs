//! Spec 7.4 "Creating": `status` prints a mint's freeze and close authority when it has them, and
//! `commit` names them on standard error before it signs, because they concern the solver's prize
//! as well. A bounty paid in SOL, and a mint without them, get no such text. A mint that cannot be
//! read is said so, and the commit goes on.

use std::sync::{Arc, Mutex};

use solana_account::Account;
use solana_address::Address;

use crate::world::*;

fn freeze() -> Address {
    Address::new_from_array([0x51; 32])
}
fn close() -> Address {
    Address::new_from_array([0x52; 32])
}

/// What standard error held when the first commit was sent, which is when it was signed.
fn said_when_signed(fx: &Fx) -> Arc<Mutex<Option<String>>> {
    let seen = Arc::new(Mutex::new(None));
    let (log, live) = (seen.clone(), fx.live_stderr.clone());
    fx.chain().set_rule(move |tx| {
        if disc(tx) == Some(COMMIT) {
            lock(&log).get_or_insert_with(|| live.text());
        }
        Action::Pass
    });
    seen
}

/// The lines of `text` that talk about an authority.
fn authority_lines(text: &str) -> Vec<&str> {
    text.lines()
        .filter(|l| l.to_lowercase().contains("authorit"))
        .collect()
}

fn line_for<'a>(text: &'a str, word: &str, address: &Address) -> Option<&'a str> {
    authority_lines(text)
        .into_iter()
        .find(|l| l.to_lowercase().contains(word) && l.contains(&address.to_string()))
}

// ---- status ----

#[test]
fn status_prints_the_freeze_and_close_authority_of_a_mint_that_has_them() {
    let fx = Fx::new();
    let asset = fx.asset_with_authorities(Kind::T22, Some(freeze()), Some(close()));
    let made = fx.create(&asset, 2);
    let out = fx.status(&made.bounty, &[]);
    out.ok();
    assert!(
        line_for(&out.stdout, "freeze", &freeze()).is_some(),
        "the freeze authority is on a line that says so\n{}",
        out.transcript()
    );
    assert!(
        line_for(&out.stdout, "close", &close()).is_some(),
        "the close authority is on a line that says so\n{}",
        out.transcript()
    );
}

#[test]
fn status_prints_only_the_authority_the_mint_has() {
    let fx = Fx::new();
    let asset = fx.asset_with_authorities(Kind::Spl, Some(freeze()), None);
    let made = fx.create(&asset, 2);
    let out = fx.status(&made.bounty, &[]);
    out.ok();
    assert!(
        line_for(&out.stdout, "freeze", &freeze()).is_some(),
        "{}",
        out.transcript()
    );
    assert!(
        authority_lines(&out.stdout)
            .iter()
            .all(|l| !l.to_lowercase().contains("close")),
        "a mint with no close authority names none\n{}",
        out.transcript()
    );

    let fx = Fx::new();
    let asset = fx.asset_with_authorities(Kind::T22, None, Some(close()));
    let made = fx.create(&asset, 2);
    let out = fx.status(&made.bounty, &[]);
    out.ok();
    assert!(
        line_for(&out.stdout, "close", &close()).is_some(),
        "{}",
        out.transcript()
    );
    assert!(
        authority_lines(&out.stdout)
            .iter()
            .all(|l| !l.to_lowercase().contains("freeze")),
        "a mint with no freeze authority names none\n{}",
        out.transcript()
    );
}

#[test]
fn status_says_nothing_of_authorities_for_a_mint_without_them_and_for_sol() {
    for kind in [Kind::Sol, Kind::Spl, Kind::T22] {
        let fx = Fx::new();
        let asset = fx.default_asset(kind);
        let made = fx.create(&asset, 2);
        let out = fx.status(&made.bounty, &[]);
        out.ok();
        assert!(
            authority_lines(&out.all()).is_empty(),
            "{kind:?}: no authority to name\n{}",
            out.transcript()
        );
    }
}

// ---- commit ----

#[test]
fn commit_on_a_token_bounty_names_the_authorities_on_standard_error_before_it_signs() {
    let fx = Fx::new();
    let asset = fx.asset_with_authorities(Kind::T22, Some(freeze()), Some(close()));
    let made = fx.create(&asset, 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    let seen = said_when_signed(&fx);
    let out = fx.commit(&made.bounty, &a, &file, &[]);
    out.ok();
    let when_signed = lock(&seen).clone().expect("a commit was sent");
    assert!(
        line_for(&when_signed, "freeze", &freeze()).is_some(),
        "the freeze authority is named before the commit is signed\n{when_signed}"
    );
    assert!(
        line_for(&when_signed, "close", &close()).is_some(),
        "the close authority is named before the commit is signed\n{when_signed}"
    );
    assert!(
        !out.stdout.contains(&freeze().to_string()),
        "it is a warning, not a result\n{}",
        out.transcript()
    );
}

#[test]
fn commit_names_only_the_authority_that_the_mint_has() {
    let fx = Fx::new();
    let asset = fx.asset_with_authorities(Kind::Spl, Some(freeze()), None);
    let made = fx.create(&asset, 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    let out = fx.commit(&made.bounty, &a, &file, &[]);
    out.ok();
    assert!(
        line_for(&out.stderr, "freeze", &freeze()).is_some(),
        "{}",
        out.transcript()
    );
    assert!(
        authority_lines(&out.stderr)
            .iter()
            .all(|l| !l.to_lowercase().contains("close")),
        "{}",
        out.transcript()
    );
}

#[test]
fn commit_says_nothing_of_authorities_on_a_sol_bounty_or_a_mint_without_them() {
    for kind in [Kind::Sol, Kind::Spl, Kind::T22] {
        let fx = Fx::new();
        let asset = fx.default_asset(kind);
        let made = fx.create(&asset, 2);
        let a = fx.solver("a");
        let file = fx.solution_file("s.txt", &solution_text());
        let out = fx.commit(&made.bounty, &a, &file, &[]);
        out.ok();
        assert!(
            authority_lines(&out.all()).is_empty(),
            "{kind:?}: nothing to warn about\n{}",
            out.transcript()
        );
        assert!(
            !out.says("mint could not"),
            "{kind:?}: the mint is fine\n{}",
            out.transcript()
        );
    }
}

/// Removes the mint's account, or fills it with bytes that are no mint.
fn break_mint(fx: &Fx, asset: &Asset, how: &str) {
    let mint = asset.mint.expect("a token");
    let owner = asset.kind.program().expect("a token program");
    let broken = match how {
        "gone" => Account {
            lamports: 0,
            data: Vec::new(),
            owner: solana_address::Address::default(),
            executable: false,
            rent_epoch: 0,
        },
        _ => Account {
            lamports: fx.rent(10),
            data: vec![0xff; 10],
            owner,
            executable: false,
            rent_epoch: 0,
        },
    };
    fx.put(&mint, broken);
}

#[test]
fn commit_goes_on_with_a_message_when_the_mint_cannot_be_read() {
    for how in ["gone", "garbage"] {
        let fx = Fx::new();
        let asset = fx.asset_with_authorities(Kind::T22, Some(freeze()), Some(close()));
        let made = fx.create(&asset, 2);
        break_mint(&fx, &asset, how);
        let a = fx.solver("a");
        let file = fx.solution_file("s.txt", &solution_text());
        let seen = said_when_signed(&fx);
        let out = fx.commit(&made.bounty, &a, &file, &[]);
        out.ok();
        assert!(
            fx.exists(&submission_pda(&made.bounty, &a.address)),
            "{how}: the commit went on"
        );
        let when_signed = lock(&seen).clone().expect("a commit was sent");
        let said = when_signed.to_lowercase();
        assert!(
            said.contains("mint") && (said.contains("could not") || said.contains("cannot")),
            "{how}: the message that the mint could not be read comes before the signing\n{when_signed}"
        );
    }
}

// ---- authorities that cannot be read ----

const UNREADABLE: &str = "could not be read";

#[test]
fn commit_says_so_before_it_signs_when_the_status_read_fails_but_the_commits_reads_work() {
    let fx = Fx::new();
    let asset = fx.asset_with_authorities(Kind::T22, Some(freeze()), Some(close()));
    let made = fx.create(&asset, 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    let seen = said_when_signed(&fx);
    // Reads fail for thirty seconds of the chain's clock: the read for the warning is given up
    // after ten, and the commit's own reads, which wait longer, get through.
    let start = fx.unix();
    fx.chain()
        .reads_down_until
        .store(start + 30, std::sync::atomic::Ordering::SeqCst);
    let out = fx.commit(&made.bounty, &a, &file, &[]);
    out.ok();
    assert!(
        fx.exists(&submission_pda(&made.bounty, &a.address)),
        "the commit went on\n{}",
        out.transcript()
    );
    let when_signed = lock(&seen).clone().expect("a commit was sent");
    assert!(
        when_signed.contains(UNREADABLE) && when_signed.to_lowercase().contains("authorit"),
        "the authorities that could not be read are said before the commit is signed\n{when_signed}"
    );
    assert!(
        line_for(&when_signed, "freeze", &freeze()).is_none(),
        "nothing is named that was not read\n{when_signed}"
    );
}

#[test]
fn commit_repeats_failed_reads_of_the_authorities_for_ten_seconds_not_two_minutes() {
    let fx = Fx::new();
    let asset = fx.asset_with_authorities(Kind::T22, Some(freeze()), Some(close()));
    let made = fx.create(&asset, 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    // A node that refuses every read at once: the commit fails after the SDK's own two minutes of
    // failed reads. The read for the warning adds at most ten seconds to that (plus one pause).
    let start = fx.unix();
    fx.chain()
        .reads_down
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let out = fx.commit(&made.bounty, &a, &file, &[]);
    let took = fx.unix() - start;
    out.failed();
    assert!(
        out.stderr.contains(UNREADABLE),
        "the warning is said even then\n{}",
        out.transcript()
    );
    assert!(
        (100..150).contains(&took),
        "two minutes of the commit's own reads and ten seconds of the warning's: {took} s\n{}",
        out.transcript()
    );
}

#[test]
fn commit_on_a_sol_bounty_whose_read_works_says_nothing_about_authorities_or_unreadable_reads() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    let out = fx.commit(&made.bounty, &a, &file, &[]);
    out.ok();
    assert!(
        !out.all().contains(UNREADABLE) && authority_lines(&out.all()).is_empty(),
        "{}",
        out.transcript()
    );
}

#[test]
fn status_of_a_token_bounty_whose_mint_cannot_be_read_says_so_and_prints_the_rest() {
    for how in ["gone", "garbage"] {
        let fx = Fx::new();
        let asset = fx.asset_with_authorities(Kind::T22, Some(freeze()), Some(close()));
        let made = fx.create(&asset, 2);
        break_mint(&fx, &asset, how);
        let out = fx.status(&made.bounty, &[]);
        out.ok();
        assert!(
            out.stderr.contains(UNREADABLE) && out.stderr.to_lowercase().contains("authorit"),
            "{how}: the authorities are said not to be known\n{}",
            out.transcript()
        );
        assert_eq!(
            out.field("bounty").as_deref(),
            Some(made.bounty.to_string().as_str()),
            "{how}\n{}",
            out.transcript()
        );
        for name in ["phase", "winners", "creator", "board"] {
            assert!(
                out.field(name).is_some(),
                "{how}: `{name}` is still printed\n{}",
                out.transcript()
            );
        }
        assert!(
            out.field("freeze_authority").is_none() && out.field("close_authority").is_none(),
            "{how}: no authority is made up\n{}",
            out.transcript()
        );
    }
}

// ---- a node that never answers ----

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

/// A commit on a token bounty while the node never answers the next read that asks for
/// `hang_for` (`None`: the first read, which is the bounty's). Returns the output, the seconds of
/// the simulated clock it took, and the bounty and solver.
fn commit_with_a_hanging_read(
    fx: &Fx,
    asset: &Asset,
    hang_for: Option<Address>,
) -> (Out, i64, Address, Actor) {
    let made = fx.create(asset, 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    *lock(&fx.chain().hang_for) = hang_for;
    fx.chain().hang_next.store(1, Ordering::SeqCst);
    let start = fx.unix();
    let out = fx.commit(&made.bounty, &a, &file, &[]);
    (out, fx.unix() - start, made.bounty, a)
}

/// The simulated seconds the same commit takes when every read answers.
fn seconds_without_a_hang(asset_kind: Kind) -> i64 {
    let fx = Fx::new();
    let asset = fx.asset_with_authorities(asset_kind, Some(freeze()), Some(close()));
    let made = fx.create(&asset, 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    let start = fx.unix();
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    fx.unix() - start
}

fn release(fx: &Fx) {
    fx.chain().release_hung.store(true, Ordering::SeqCst);
    let end = Instant::now() + Duration::from_secs(5);
    while fx.chain().hung_now.load(Ordering::SeqCst) > 0 && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        fx.chain().hung_now.load(Ordering::SeqCst),
        0,
        "nothing is left waiting"
    );
}

fn goes_on_and_says_unknown(fx: &Fx, out: &Out, took: i64, bounty: &Address, a: &Actor) {
    out.ok();
    let lost = took - seconds_without_a_hang(Kind::T22);
    assert!(
        (1..=10).contains(&lost),
        "the read was given at most ten seconds of the simulated clock, and it did wait: {lost} s\n{}",
        out.transcript()
    );
    assert!(
        fx.exists(&submission_pda(bounty, &a.address)),
        "the commit was signed and landed\n{}",
        out.transcript()
    );
    let said = out.stderr.to_lowercase();
    assert!(
        said.contains("could not be read")
            && said.contains("not known")
            && said.contains("authorit"),
        "it says the authorities are not known\n{}",
        out.transcript()
    );
}

#[test]
fn commit_goes_on_after_ten_seconds_when_the_node_never_answers_the_bounty_read() {
    let fx = Fx::new();
    let asset = fx.asset_with_authorities(Kind::T22, Some(freeze()), Some(close()));
    let (out, took, bounty, a) = commit_with_a_hanging_read(&fx, &asset, None);
    goes_on_and_says_unknown(&fx, &out, took, &bounty, &a);
    assert!(
        said_bounty_unreadable(&out.stderr),
        "the text is about the bounty, not a mint that may not exist\n{}",
        out.transcript()
    );
    release(&fx);
}

#[test]
fn commit_goes_on_after_ten_seconds_when_the_node_answers_the_bounty_and_never_the_mint() {
    let fx = Fx::new();
    let asset = fx.asset_with_authorities(Kind::T22, Some(freeze()), Some(close()));
    let mint = asset.mint.expect("a token");
    let (out, took, bounty, a) = commit_with_a_hanging_read(&fx, &asset, Some(mint));
    goes_on_and_says_unknown(&fx, &out, took, &bounty, &a);
    assert!(
        line_for(&out.stderr, "freeze", &freeze()).is_none(),
        "nothing is named that was not read\n{}",
        out.transcript()
    );
    release(&fx);
}

#[test]
fn a_read_that_answers_at_once_costs_no_waiting() {
    for kind in [Kind::Sol, Kind::T22] {
        let fx = Fx::new();
        let made = fx.create(&fx.default_asset(kind), 2);
        let a = fx.solver("a");
        let file = fx.solution_file("s.txt", &solution_text());
        // The chain's own clock when the commit is signed: a read that waited would have moved it.
        let signed_at = Arc::new(Mutex::new(None));
        let (log, svm) = (signed_at.clone(), fx.chain().svm.clone());
        fx.chain().set_rule(move |tx| {
            if disc(tx) == Some(COMMIT) {
                let now = lock(&svm)
                    .get_sysvar::<solana_clock::Clock>()
                    .unix_timestamp;
                lock(&log).get_or_insert(now);
            }
            Action::Pass
        });
        let start = fx.unix();
        let out = fx.commit(&made.bounty, &a, &file, &[]);
        out.ok();
        let at_signing = lock(&signed_at).expect("a commit was sent");
        assert_eq!(
            at_signing,
            start,
            "{kind:?}: the clock stood still until the commit was signed\n{}",
            out.transcript()
        );
        assert_eq!(fx.chain().hung_now.load(Ordering::SeqCst), 0);
    }
}

/// What is said when the whole read failed: that the bounty could not be read and that the
/// authorities are not known. It does not speak of a mint as if there were one.
fn said_bounty_unreadable(text: &str) -> bool {
    let said = text.to_lowercase();
    said.contains("bounty could not be read") && said.contains("not known")
}

/// The text that names a mint's authorities: nowhere in `stderr` when no mint is known.
fn speaks_of_a_mint(stderr: &str) -> bool {
    stderr.to_lowercase().contains("warning: the mint")
}

#[test]
fn the_text_for_a_failed_read_is_about_the_bounty_and_not_a_mint_that_may_not_exist() {
    // A SOL bounty on a node that refuses reads for a while.
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    let start = fx.unix();
    fx.chain()
        .reads_down_until
        .store(start + 30, Ordering::SeqCst);
    let out = fx.commit(&made.bounty, &a, &file, &[]);
    out.ok();
    assert!(said_bounty_unreadable(&out.stderr), "{}", out.transcript());
    assert!(!speaks_of_a_mint(&out.stderr), "{}", out.transcript());
}

#[test]
fn a_commit_on_a_bounty_that_does_not_exist_ends_with_its_own_error_and_claims_no_mint() {
    let fx = Fx::new();
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    let nowhere = Address::new_from_array([0x77; 32]);
    let out = fx.commit(&nowhere, &a, &file, &[]);
    out.failed();
    assert!(said_bounty_unreadable(&out.stderr), "{}", out.transcript());
    assert!(!speaks_of_a_mint(&out.stderr), "{}", out.transcript());
    assert!(
        !fx.exists(&submission_pda(&nowhere, &a.address)),
        "nothing was committed\n{}",
        out.transcript()
    );
}

#[test]
fn for_a_sol_bounty_that_was_read_nothing_is_said_about_a_mint() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    let out = fx.commit(&made.bounty, &a, &file, &[]);
    out.ok();
    assert!(
        !out.all().to_lowercase().contains("mint"),
        "{}",
        out.transcript()
    );
}
