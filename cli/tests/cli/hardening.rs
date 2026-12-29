//! Cases a review found that the first suite did not cover (spec 7.2, 7.4).

use std::io::Write;
use std::sync::{Arc, Mutex};

use solana_address::Address;
use solana_signature::Signature;
use solana_signer::Signer;
use sudoku_bounty_sdk::{TransactionFailure, PROGRAM_ID};

use crate::e2e::{assert_clean_run, assert_clean_run_with, run_e2e};
use crate::e2e_fail::{break_step, is_mint_work, Step};
use crate::e2e_gate::amounts;
use crate::per_kind;
use crate::unknown::{assert_lists_every_signature, heal};
use crate::world::*;

// ---- 1. sends to a lagging node ----

fn first_send_refused(kind: Kind, refusal: Refusal) {
    let fx = Fx::new();
    fx.chain().refuse_first_sends(refusal);
    let start = fx.balance(&fx.creator.address);
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, kind, &dir, &[]);
    assert_clean_run(&fx, kind, &out, &dir, start);
    // Every transaction was sent at least twice: the refusal said nothing about it.
    let sent = fx.chain().sent_transactions();
    for l in fx.chain().landed() {
        let n = sent
            .iter()
            .filter(|t| t.signatures[0] == l.signature)
            .count();
        assert!(
            n >= 2,
            "{} was sent {n} time(s): the refused first send was repeated",
            l.signature
        );
    }
}

fn min_context_slot(kind: Kind) {
    first_send_refused(kind, Refusal::MinContextSlot)
}
per_kind!(min_context_slot);

fn blockhash_not_found(kind: Kind) {
    first_send_refused(kind, Refusal::BlockhashNotFound)
}
per_kind!(blockhash_not_found);

#[test]
fn single_commands_survive_a_refused_first_send_too() {
    for refusal in [Refusal::MinContextSlot, Refusal::BlockhashNotFound] {
        let fx = Fx::new();
        fx.chain().refuse_first_sends(refusal);
        let made = fx.create(&fx.default_asset(Kind::Sol), 2);
        let a = fx.solver("a");
        let file = fx.solution_file("s.txt", &solution_text());
        fx.commit(&made.bounty, &a, &file, &[]).ok();
        assert_eq!(
            commit_count_of(&fx.bounty_data(&made.bounty)),
            1,
            "one commit, not two"
        );
    }
}

// ---- 2. rent ----

/// What step 1 of `e2e` asks the creator to hold, found from the outside: two runs that are too
/// poor, whose missing amounts differ by what the creators hold.
fn required(kind: Kind, rent: u64) -> u64 {
    let poor = |balance: u64| {
        let fx = Fx::with_creator_balance(balance);
        fx.set_rent_per_byte(rent);
        let out = run_e2e(&fx, kind, &fx.tmp.join("run"), &[]);
        out.failed();
        assert_eq!(fx.chain().sends(), 0, "{}", out.transcript());
        amounts(&out.all())
    };
    let (a, b) = (poor(2_000_000), poor(3_000_000));
    assert_eq!(a.len(), b.len());
    let missing = a
        .iter()
        .zip(&b)
        .find(|(x, y)| *x - *y == 1_000_000)
        .map(|(x, _)| *x)
        .expect("the missing amount is named");
    u64::try_from(2_000_000 + missing).unwrap()
}

fn exactly_what_step_one_asks_for(kind: Kind, rent: u64) {
    let needed = required(kind, rent);
    let fx = Fx::with_creator_balance(needed);
    fx.set_rent_per_byte(rent);
    let dir = fx.tmp.join("run");
    // The runtime refuses any transaction that leaves an account below its rent-exempt minimum,
    // so a run that completes never let one fall.
    let out = run_e2e(&fx, kind, &dir, &[]);
    assert_clean_run(&fx, kind, &out, &dir, needed);
}

fn rent_at_the_old_rate(kind: Kind) {
    exactly_what_step_one_asks_for(kind, 6_960)
}
per_kind!(rent_at_the_old_rate);

fn rent_at_a_much_higher_rate(kind: Kind) {
    exactly_what_step_one_asks_for(kind, 100_000)
}
per_kind!(rent_at_a_much_higher_rate);

#[test]
fn one_lamport_less_than_asked_is_refused_with_nothing_sent() {
    let needed = required(Kind::Sol, 6_960);
    let fx = Fx::with_creator_balance(needed - 1);
    fx.set_rent_per_byte(6_960);
    let out = run_e2e(&fx, Kind::Sol, &fx.tmp.join("run"), &[]);
    out.failed();
    assert_eq!(fx.chain().sends(), 0, "{}", out.transcript());
}

// ---- 3. an e2e create, or a create, with an unknown outcome ----

fn hide_creates(fx: &Fx, forward: bool) {
    fx.chain().set_rule(move |tx| {
        if create_args(tx).is_some() {
            Action::Hide { forward }
        } else {
            Action::Pass
        }
    });
}

fn the_created_bounty(fx: &Fx) -> (CreateArgs, Address) {
    let tx = fx
        .chain()
        .sent_transactions()
        .into_iter()
        .find(|t| create_args(t).is_some())
        .expect("a create was sent");
    let args = create_args(&tx).unwrap();
    (args, bounty_pda(&fx.creator.address, args.id))
}

#[test]
fn an_e2e_create_with_an_unknown_outcome_exits_3_and_never_says_nothing_was_created() {
    for forward in [true, false] {
        let fx = Fx::new();
        hide_creates(&fx, forward);
        let dir = fx.tmp.join("run");
        let out = run_e2e(&fx, Kind::Sol, &dir, &[]);
        out.code(3);
        assert_lists_every_signature(&fx, &out);
        let (args, bounty) = the_created_bounty(&fx);
        assert!(
            out.all().contains(&bounty.to_string()),
            "the address\n{}",
            out.transcript()
        );
        assert!(
            out.all().contains(&args.id.to_string()),
            "the id\n{}",
            out.transcript()
        );
        for claim in [
            "no bounty was created",
            "nothing was created",
            "not created",
            "did not land",
            "no bounty exists",
        ] {
            assert!(
                !out.says(claim),
                "`{claim}` is not known to be true\n{}",
                out.transcript()
            );
        }
        if forward {
            // The create landed: the commands in the output finish the bounty or close it.
            heal(&fx);
            fx.set_unix(args.reveal_deadline);
            let commands = sudoku_commands(&out);
            assert!(!commands.is_empty(), "{}", out.transcript());
            for c in &commands {
                assert_ne!(c[0], "commit", "the commit window has closed: {c:?}");
                let refs: Vec<&str> = c.iter().map(String::as_str).collect();
                fx.run(&refs).ok();
            }
            assert!(
                fx.bounties().is_empty(),
                "the bounty was closed by the commands\n{}",
                out.transcript()
            );
        }
    }
}

#[test]
fn the_bounty_and_its_id_are_printed_before_the_create_is_sent() {
    // In `create`, and in `e2e`.
    let fx = Fx::new();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (log, err, out, creator) = (
        seen.clone(),
        fx.live_stderr.clone(),
        fx.live_stdout.clone(),
        fx.creator.address,
    );
    fx.chain().set_rule(move |tx| {
        if let Some(a) = create_args(tx) {
            lock(&log).push((
                a.id,
                bounty_pda(&creator, a.id),
                format!("{}\n{}", out.text(), err.text()),
            ));
        }
        Action::Pass
    });
    fx.create_with(&fx.default_asset(Kind::Sol), 2, &[]).ok();
    run_e2e(&fx, Kind::Sol, &fx.tmp.join("run"), &[]).ok();
    let seen = lock(&seen).clone();
    assert_eq!(seen.len(), 2);
    for (id, bounty, text) in seen {
        assert!(
            text.contains(&bounty.to_string()),
            "the address is out before the send\n{text}"
        );
        assert!(
            text.contains(&id.to_string()),
            "the id is out before the send\n{text}"
        );
    }
}

// ---- 4. the CLI's own transactions with an unknown outcome ----

fn own_tx_hit(
    step: &str,
    creator: Address,
) -> impl FnMut(&solana_transaction::Transaction) -> bool + Send + 'static {
    let step = step.to_string();
    move |tx| match step.as_str() {
        "fund" => is_system_transfer(tx) && signers(tx) == vec![creator],
        "mint" => is_mint_work(tx),
        _ => is_system_transfer(tx) && signers(tx).iter().any(|k| *k != creator),
    }
}

fn own_unknown(step: &str, kind: Kind, forward: bool) {
    let fx = Fx::new();
    let mut hit = own_tx_hit(step, fx.creator.address);
    fx.chain().set_rule(move |tx| {
        if hit(tx) {
            Action::Hide { forward }
        } else {
            Action::Pass
        }
    });
    let out = run_e2e(&fx, kind, &fx.tmp.join("run"), &[]);
    out.code(3);
    assert_lists_every_signature(&fx, &out);
    assert!(!out.says("did not land"), "{}", out.transcript());
    assert!(!out.says("could not land"), "{}", out.transcript());
}

#[test]
fn funding_with_an_unknown_outcome_exits_3() {
    own_unknown("fund", Kind::Sol, true);
    own_unknown("fund", Kind::Sol, false);
}
#[test]
fn the_mint_with_an_unknown_outcome_exits_3() {
    own_unknown("mint", Kind::Spl, true);
    own_unknown("mint", Kind::T22, false);
}
#[test]
fn the_return_of_the_sol_with_an_unknown_outcome_exits_3() {
    own_unknown("sweep", Kind::Sol, true);
    own_unknown("sweep", Kind::Sol, false);
}

// ---- 5. a node that never gets past processed, or answers from an old slot ----

fn stuck(step: &str, kind: Kind, stale: bool) {
    let fx = Fx::new();
    let mut hit = own_tx_hit(step, fx.creator.address);
    fx.chain().set_rule(move |tx| {
        if !hit(tx) {
            Action::Pass
        } else if stale {
            Action::Stale
        } else {
            Action::Stick
        }
    });
    let out = run_e2e(&fx, kind, &fx.tmp.join("run"), &[]);
    out.code(3);
    assert_lists_every_signature(&fx, &out);
    assert!(
        fx.unix() - NOW < 1_200,
        "bounded in chain time: {} s passed",
        fx.unix() - NOW
    );
    assert!(
        fx.host.sched.sleeps() < 10_000,
        "{} sleeps",
        fx.host.sched.sleeps()
    );
}

#[test]
fn a_node_that_stays_at_processed_ends_the_command_with_exit_3() {
    stuck("fund", Kind::Sol, false);
    stuck("mint", Kind::Spl, false);
    stuck("sweep", Kind::Sol, false);
}

#[test]
fn a_node_that_answers_from_an_old_slot_ends_the_command_with_exit_3() {
    stuck("fund", Kind::Sol, true);
    stuck("mint", Kind::Spl, true);
    stuck("sweep", Kind::Sol, true);
}

// ---- 6. early checks of e2e ----

#[test]
fn e2e_refuses_a_commit_window_that_is_too_short_or_a_schedule_too_long_before_sending() {
    for window in ["60s", "89s", "0s", "365d", "400d"] {
        let fx = Fx::new();
        let (k, d) = (fx.creator.file(), path_str(&fx.tmp.join("run")));
        let out = fx.cmd(
            "e2e",
            &[
                "--asset",
                "sol",
                "--keypair",
                &k,
                "--dir",
                &d,
                "--commit-for",
                window,
            ],
        );
        out.code(2);
        assert_eq!(
            fx.chain().sends(),
            0,
            "`{window}` sent something\n{}",
            out.transcript()
        );
    }
}

// ---- 7. a solution that is not where it belongs ----

#[track_caller]
fn assert_not_repeated(out: &Out, what: &str) {
    for s in [solution_text(), other_solution_text()] {
        assert!(
            !out.all().contains(&s),
            "{what}: the solution is repeated\n{}",
            out.transcript()
        );
    }
}

#[test]
fn a_stray_positional_argument_is_never_repeated() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let (b, k, st, sol) = (
        made.bounty.to_string(),
        fx.creator.file(),
        path_str(&fx.store()),
        solution_text(),
    );
    let sends = fx.chain().sends();
    for sub in [
        "commit",
        "reveal",
        "claim",
        "close",
        "recover-rent",
        "status",
    ] {
        let mut stray = vec![b.as_str(), sol.as_str(), "--store", &st];
        let mut in_place = vec![sol.as_str(), "--store", &st];
        if sub != "status" {
            stray.extend(["--keypair", &k]);
            in_place.extend(["--keypair", &k]);
        }
        for (label, args) in [("stray", stray), ("in place of the bounty", in_place)] {
            let out = fx.cmd(sub, &args);
            out.refused();
            assert_not_repeated(&out, &format!("{sub} {label}"));
        }
    }
    assert_eq!(fx.chain().sends(), sends);
}

#[test]
fn a_solution_as_the_value_of_another_option_is_never_repeated() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    let made = fx.create(&asset, 2);
    let (b, k, st, sol) = (
        made.bounty.to_string(),
        fx.creator.file(),
        path_str(&fx.store()),
        solution_text(),
    );
    let file = path_str(&fx.solution_file("s.txt", &sol));
    let board = board_text();
    let cases: Vec<(&str, Vec<&str>)> = vec![
        ("status", vec![&b, "--solver", &sol]),
        ("status", vec![&b, "--keypair", &sol]),
        ("claim", vec![&b, "--keypair", &k, "--solver", &sol]),
        ("claim", vec![&b, "--keypair", &sol]),
        ("close", vec![&b, "--keypair", &sol]),
        ("list", vec!["--solver", &sol]),
        ("list", vec!["--creator", &sol]),
        ("list", vec!["--phase", &sol]),
        (
            "commit",
            vec![
                &b,
                "--keypair",
                &k,
                "--solution",
                &file,
                "--store",
                &st,
                "--replace",
                &sol,
            ],
        ),
        (
            "create",
            vec![
                "--keypair",
                &k,
                "--board",
                &board,
                "--prize",
                "1",
                "--winners",
                "1",
                "--commit-for",
                "30m",
                "--reveal-for",
                "2h",
                "--mint",
                &sol,
            ],
        ),
        (
            "create",
            vec![
                "--keypair",
                &k,
                "--board",
                &board,
                "--prize",
                "1",
                "--winners",
                &sol,
                "--commit-for",
                "30m",
                "--reveal-for",
                "2h",
            ],
        ),
        (
            "create",
            vec![
                "--keypair",
                &k,
                "--board",
                &board,
                "--prize",
                "1",
                "--winners",
                "1",
                "--commit-for",
                &sol,
                "--reveal-for",
                "2h",
            ],
        ),
        (
            "create",
            vec![
                "--keypair",
                &k,
                "--board",
                &board,
                "--prize",
                "1",
                "--winners",
                "1",
                "--commit-for",
                "30m",
                "--reveal-for",
                &sol,
            ],
        ),
        ("e2e", vec!["--keypair", &k, "--asset", &sol]),
        (
            "e2e",
            vec!["--keypair", &k, "--asset", "sol", "--commit-for", &sol],
        ),
        ("list", vec!["--url", &sol]),
    ];
    let sends = fx.chain().sends();
    for (sub, args) in cases {
        let out = if args.first() == Some(&"--url") {
            fx.run(&[sub, args[0], args[1]])
        } else {
            fx.cmd(sub, &args)
        };
        assert_not_repeated(&out, &format!("{sub} {args:?}"));
        assert!(
            out.code != 0 || sub == "list",
            "{sub} {args:?} was taken\n{}",
            out.transcript()
        );
    }
    assert_eq!(fx.chain().sends(), sends, "nothing was sent");
}

// ---- 8. standard output that cannot be written ----

struct Failing(std::io::ErrorKind, &'static str);
impl Write for Failing {
    fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
        Err(std::io::Error::new(self.0, self.1))
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Err(std::io::Error::new(self.0, self.1))
    }
}

#[test]
fn an_output_that_cannot_be_written_is_a_failure_with_the_reason_on_standard_error() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let b = made.bounty.to_string();
    for args in [
        vec!["status", "--url", "localhost", b.as_str()],
        vec!["list", "--url", "localhost"],
    ] {
        let mut w = Failing(std::io::ErrorKind::Other, "no space left on device");
        let out = fx.run_into(&args, &mut w);
        assert_ne!(out.code, 0, "{args:?}\n{}", out.transcript());
        assert!(
            out.stderr.to_lowercase().contains("no space left"),
            "the reason is on stderr\n{}",
            out.transcript()
        );
    }
}

#[test]
fn a_closed_pipe_is_no_failure() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let b = made.bounty.to_string();
    for args in [
        vec!["status", "--url", "localhost", b.as_str()],
        vec!["list", "--url", "localhost"],
    ] {
        let mut w = Failing(std::io::ErrorKind::BrokenPipe, "Broken pipe");
        let out = fx.run_into(&args, &mut w);
        assert_eq!(out.code, 0, "{args:?}\n{}", out.transcript());
    }
}

// ---- 9. exit codes ----

#[test]
fn values_the_sdk_refuses_before_reading_the_chain_are_usage_errors() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    for (name, value) in [
        ("winners", "0"),
        ("winners", "33"),
        ("commit-for", "10s"),
        ("prize", "0"),
        ("board", "11.............."),
        ("board", "1234"),
    ] {
        let out = fx.create_over(&asset, &[(name, Some(value))]);
        out.code(2);
        assert_eq!(
            fx.chain().sends(),
            0,
            "--{name}={value}\n{}",
            out.transcript()
        );
    }
}

#[test]
fn a_solution_that_does_not_solve_the_board_is_a_failure_not_a_usage_error() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let mut broken = solution(2);
    broken[1] = broken[1] % 4 + 1;
    let file = fx.solution_file("bad.txt", &digits(&broken));
    let sends = fx.chain().sends();
    let out = fx.commit(&made.bounty, &a, &file, &[]);
    out.code(1);
    assert_eq!(fx.chain().sends(), sends);
}

// ---- 10. the commands a failed e2e gives ----

#[test]
fn every_printed_command_carries_the_fee_cap_and_every_solana_command_the_url() {
    for step in [Step::Commit, Step::Reveal, Step::Close] {
        let fx = Fx::new();
        break_step(&fx, step);
        let out = run_e2e(&fx, Kind::Sol, &fx.tmp.join("run"), &[]);
        out.failed();
        let commands = sudoku_commands(&out);
        assert!(!commands.is_empty(), "{}", out.transcript());
        for c in &commands {
            let at = c.iter().position(|w| w == "--max-priority-fee");
            let cap = at
                .and_then(|i| c.get(i + 1))
                .and_then(|v| v.parse::<u64>().ok());
            assert!(
                cap.is_some_and(|v| v <= 50_000),
                "`{}` carries the fee cap",
                c.join(" ")
            );
        }
        let solana = solana_commands(&out);
        assert!(!solana.is_empty());
        for l in solana {
            assert!(l.split_whitespace().any(|w| w == "--url"), "{l}");
        }
    }
}

#[test]
fn no_commit_is_offered_once_the_commit_window_has_closed() {
    let fx = Fx::new();
    let svm = fx.svm.clone();
    let creator = fx.creator.address;
    let mut spared: Option<Address> = None;
    fx.chain().set_rule(move |tx| {
        if disc(tx) != Some(COMMIT) {
            return Action::Pass;
        }
        let who = payer(tx);
        if *spared.get_or_insert(who) == who {
            return Action::Pass;
        }
        // The other solver's commit fails, and the window closes with it.
        let bounty = bounty_ixs(tx)[0].accounts[1];
        let mut svm = lock(&svm);
        let data = svm.get_account(&bounty).unwrap().data;
        let mut clock = svm.get_sysvar::<solana_clock::Clock>();
        clock.unix_timestamp = commit_deadline_of(&data) + 5;
        svm.set_sysvar(&clock);
        let _ = creator;
        Action::Fail
    });
    let out = run_e2e(&fx, Kind::Sol, &fx.tmp.join("run"), &[]);
    out.failed();
    for c in sudoku_commands(&out) {
        assert_ne!(
            c[0],
            "commit",
            "a commit is offered after the window closed: {c:?}\n{}",
            out.transcript()
        );
    }
}

// ---- 11. one solver unknown, the other failed ----

fn one_unknown_one_failed(step: Step, unknown_first: bool) {
    let fx = Fx::new();
    let hidden: Arc<Mutex<Vec<Signature>>> = Arc::default();
    let (log, mut first) = (hidden.clone(), None::<Address>);
    let want = if step == Step::Commit { COMMIT } else { REVEAL };
    fx.chain().set_rule(move |tx| {
        if disc(tx) != Some(want) {
            return Action::Pass;
        }
        let who = payer(tx);
        let is_first = *first.get_or_insert(who) == who;
        if is_first == unknown_first {
            lock(&log).push(tx.signatures[0]);
            Action::Hide { forward: true }
        } else {
            Action::Fail
        }
    });
    let out = run_e2e(&fx, Kind::Sol, &fx.tmp.join("run"), &[]);
    out.code(3);
    let hidden = lock(&hidden).clone();
    assert!(!hidden.is_empty());
    for s in hidden {
        assert!(
            out.all().contains(&s.to_string()),
            "the unknown one's signature {s}\n{}",
            out.transcript()
        );
    }
    let _ = fx.creator.key.pubkey();
}

#[test]
fn one_solver_unknown_and_the_other_failed_at_the_commits_exits_3() {
    one_unknown_one_failed(Step::Commit, true)
}

#[test]
fn one_solver_failed_and_the_other_unknown_at_the_commits_exits_3() {
    one_unknown_one_failed(Step::Commit, false)
}

#[test]
fn one_solver_unknown_and_the_other_failed_at_the_reveals_exits_3() {
    one_unknown_one_failed(Step::Reveal, true)
}

#[test]
fn one_solver_failed_and_the_other_unknown_at_the_reveals_exits_3() {
    one_unknown_one_failed(Step::Reveal, false)
}

#[test]
fn the_injected_failures_are_typed_as_a_real_node_s_are() {
    let (not_found, instruction) = real_failures();
    assert!(
        not_found.error.is_some() && not_found.text == "Blockhash not found",
        "{not_found:?}"
    );
    assert!(
        instruction.error.is_some() && instruction.instruction == Some(0),
        "{instruction:?}"
    );
}

// ---- 11. what is out before the first send, with a slow output ----

const PAUSE: std::time::Duration = std::time::Duration::from_millis(25);

/// The text of both streams at the first send for which `hit` holds.
fn text_at_first(
    fx: &Fx,
    hit: impl Fn(&solana_transaction::Transaction) -> bool + Send + 'static,
) -> Arc<Mutex<Option<String>>> {
    let seen = Arc::new(Mutex::new(None));
    let (log, out, err) = (seen.clone(), fx.live_stdout.clone(), fx.live_stderr.clone());
    fx.chain().set_rule(move |tx| {
        if hit(tx) {
            lock(&log).get_or_insert_with(|| format!("{}\n{}", out.text(), err.text()));
        }
        Action::Pass
    });
    seen
}

fn create_before_it_signs(kind: Kind) {
    let fx = Fx::new();
    let asset = fx.default_asset(kind);
    let seen = text_at_first(&fx, |tx| create_args(tx).is_some());
    let creator = fx.creator.file();
    let board = board_text();
    let mut args = vec![
        "create",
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
        "--url",
        "localhost",
    ];
    let prize = asset.prize_args();
    args.extend(prize.iter().map(String::as_str));
    let out = fx.run_slow(&args, PAUSE);
    out.ok();
    let text = lock(&seen).clone().expect("the create was sent");
    let made = fx.bounties()[0];
    let id = out.must_field("id");
    assert!(
        text.contains(&made.to_string()),
        "the address is written before the create is sent\n{text}"
    );
    assert!(
        text.contains(&id),
        "the id is written before the create is sent\n{text}"
    );
}
per_kind!(create_before_it_signs);

#[test]
fn e2e_writes_the_bounty_the_directory_and_the_key_paths_before_it_sends() {
    let fx = Fx::new();
    let creator = fx.creator.address;
    let funding = text_at_first(&fx, move |tx| {
        is_system_transfer(tx) && signers(tx) == vec![creator]
    });
    let dir = fx.tmp.join("run");
    let (k, d) = (fx.creator.file(), path_str(&dir));
    let out = fx.run_slow(
        &[
            "e2e",
            "--asset",
            "sol",
            "--keypair",
            &k,
            "--dir",
            &d,
            "--url",
            "localhost",
        ],
        PAUSE,
    );
    out.ok();
    let before_funding = lock(&funding).clone().expect("a solver wallet was funded");
    let keys = key_files_in(&dir);
    assert_eq!(keys.len(), 2);
    for (path, _) in &keys {
        assert!(
            before_funding.contains(&path_str(path)),
            "{} is written before the first SOL goes to a solver wallet\n{before_funding}",
            path.display()
        );
    }
    let parent = path_str(keys[0].0.parent().unwrap());
    assert!(
        before_funding.contains(&parent),
        "the directory is written before the first SOL is sent\n{before_funding}"
    );

    // And the bounty, in a second run, before its create.
    let fx = Fx::new();
    let seen = text_at_first(&fx, |tx| create_args(tx).is_some());
    let (k, d) = (fx.creator.file(), path_str(&fx.tmp.join("run")));
    let out = fx.run_slow(
        &[
            "e2e",
            "--asset",
            "sol",
            "--keypair",
            &k,
            "--dir",
            &d,
            "--url",
            "localhost",
        ],
        PAUSE,
    );
    out.ok();
    let text = lock(&seen).clone().expect("a create was sent");
    let args = fx
        .chain()
        .sent_transactions()
        .iter()
        .find_map(create_args)
        .unwrap();
    assert!(
        text.contains(&bounty_pda(&fx.creator.address, args.id).to_string()),
        "{text}"
    );
    assert!(text.contains(&args.id.to_string()), "{text}");
}

// ---- 12. the cap on the priority fee in e2e ----

fn priority_paid(l: &LandedTx) -> i128 {
    l.fee() - 5_000 * i128::from(l.tx.message.header.num_required_signatures)
}

#[test]
fn e2e_caps_the_priority_fee_at_50_000_lamports_whatever_the_flag_and_the_market_say() {
    let mut most = 0;
    for flag in ["10000000", "50000", "1000000000"] {
        let fx = Fx::new();
        *lock(&fx.chain().recent_fees) = vec![1_000_000_000; 20];
        let dir = fx.tmp.join("run");
        let out = run_e2e(&fx, Kind::Sol, &dir, &["--max-priority-fee", flag]);
        out.ok();
        for l in fx.chain().landed() {
            let p = priority_paid(&l);
            assert!(
                p <= 50_000,
                "--max-priority-fee {flag}: {p} lamports of priority fee\n{}",
                out.transcript()
            );
            most = most.max(p);
        }
    }
    assert!(
        most > 0,
        "the market's fees were high enough to be paid at all, or this test shows nothing"
    );
}

#[test]
fn e2e_keeps_a_lower_priority_fee_cap_too() {
    let fx = Fx::new();
    *lock(&fx.chain().recent_fees) = vec![1_000_000_000; 20];
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, Kind::Sol, &dir, &["--max-priority-fee", "1000"]);
    out.ok();
    let mut most = 0;
    for l in fx.chain().landed() {
        let p = priority_paid(&l);
        assert!(
            p <= 1_000,
            "{p} lamports of priority fee\n{}",
            out.transcript()
        );
        most = most.max(p);
    }
    assert!(most > 0, "the cap was reached, so the fee was paid at all");
}

// ---- 13. the CLI's own transaction lands with an error ----

fn lands_with_error(step: &str, kind: Kind) {
    let fx = Fx::new();
    let mut hit = own_tx_hit(step, fx.creator.address);
    fx.chain().set_rule(move |tx| {
        if hit(tx) {
            Action::LandsWithError
        } else {
            Action::Pass
        }
    });
    let out = run_e2e(&fx, kind, &fx.tmp.join("run"), &[]);
    out.failed();
    assert!(
        out.all()
            .lines()
            .any(|l| l.to_lowercase().contains("landed") && l.to_lowercase().contains("error")),
        "the message says it landed with an error\n{}",
        out.transcript()
    );
    assert_lists_every_signature(&fx, &out);
    // Nothing that follows ran: after the first hit only hits were sent (a second solver's
    // return of the SOL is one).
    let mut hit = own_tx_hit(step, fx.creator.address);
    let sent = fx.chain().sent_transactions();
    let first = sent.iter().position(&mut hit).expect("a hit was sent");
    for t in &sent[first..] {
        assert!(
            hit(t),
            "a later step ran: {:?}\n{}",
            disc(t),
            out.transcript()
        );
    }
    if step != "sweep" {
        assert!(sent.iter().all(|t| create_args(t).is_none()), "no create");
    }
}

#[test]
fn a_funding_that_lands_with_an_error_is_a_failure_and_stops_the_run() {
    lands_with_error("fund", Kind::Sol);
}
#[test]
fn a_mint_that_lands_with_an_error_is_a_failure_and_stops_the_run() {
    lands_with_error("mint", Kind::Spl);
    lands_with_error("mint", Kind::T22);
}
#[test]
fn a_return_of_the_sol_that_lands_with_an_error_is_a_failure() {
    lands_with_error("sweep", Kind::Sol);
}

// ---- 14. Retry-After ----

fn retry_after(seconds: u64) {
    let fx = Fx::new();
    *lock(&fx.chain().hints) = Some(Hints {
        after: std::time::Duration::from_secs(seconds),
        blockhash_failures: 1,
        status_failures: 1,
        log: Vec::new(),
    });
    let out = run_e2e(&fx, Kind::Sol, &fx.tmp.join("run"), &[]);
    out.ok();
    let log = lock(&fx.chain().hints).take().unwrap().log;
    let mut failed = 0;
    for (i, (what, at, bad)) in log.iter().enumerate() {
        if !bad {
            continue;
        }
        failed += 1;
        let next = log[i + 1..]
            .iter()
            .find(|(w, _, _)| w == what)
            .unwrap_or_else(|| panic!("a repeat of the {what} read"));
        let waited = next.1 - at;
        let honoured = i64::try_from(seconds.min(60)).unwrap();
        assert!(
            waited >= honoured,
            "the {what} read was repeated after {waited} s, the node asked for {seconds} s"
        );
        assert!(
            waited < i64::try_from(seconds).unwrap().max(61),
            "the {what} read waited {waited} s: no more than a minute is waited"
        );
    }
    assert_eq!(failed, 2, "a blockhash read and a status read failed");
}

#[test]
fn a_pause_the_node_asks_for_is_waited_out() {
    retry_after(40);
}

#[test]
fn a_pause_of_more_than_a_minute_is_cut_to_a_minute() {
    retry_after(600);
}

// ---- 15. a chain that stands still ----

fn standstill(step: &str, kind: Kind) {
    let fx = Fx::new();
    let mut hit = own_tx_hit(step, fx.creator.address);
    fx.chain().set_rule(move |tx| {
        if hit(tx) {
            Action::Standstill
        } else {
            Action::Pass
        }
    });
    let out = run_e2e(&fx, kind, &fx.tmp.join("run"), &[]);
    out.code(3);
    assert_lists_every_signature(&fx, &out);
    assert!(
        fx.unix() - NOW < 1_200,
        "bounded in chain time: {} s passed",
        fx.unix() - NOW
    );
    assert!(
        fx.host.sched.sleeps() < 10_000,
        "{} sleeps",
        fx.host.sched.sleeps()
    );
}

#[test]
fn a_chain_that_stands_still_ends_the_command_with_exit_3() {
    standstill("fund", Kind::Sol);
    standstill("mint", Kind::Spl);
    standstill("sweep", Kind::Sol);
}

// ---- 16. a claim that a reveal leaves due ----

/// The position of the claim instruction in `tx`, if it has one.
fn claim_position(tx: &solana_transaction::Transaction) -> Option<usize> {
    ixs(tx)
        .iter()
        .position(|i| i.program == PROGRAM_ID && matches!(i.data.first(), Some(4 | 5)))
}

/// The failure of a simulation that stops at instruction `at` with the program's `ClaimNotOpen`
/// (6017), typed as the SDK types what a node reports.
fn claim_not_open(at: usize) -> TransactionFailure {
    let mut failure = real_failures().1.clone();
    failure.error = Some(
        serde_json::from_value(serde_json::json!({"InstructionError": [at, {"Custom": 6017}]}))
            .expect("a transaction error"),
    );
    failure.instruction = Some(u8::try_from(at).unwrap());
    failure.text = format!("Error processing Instruction {at}: custom program error: 0x1781");
    failure
}

fn a_claim_left_due_is_made_on_its_own(kind: Kind) {
    let fx = Fx::new();
    let start = fx.balance(&fx.creator.address);
    let mut first: Option<Address> = None;
    let victim: Arc<Mutex<Option<Address>>> = Arc::default();
    let log = victim.clone();
    fx.chain().set_rule(move |tx| {
        let Some(at) = claim_position(tx) else {
            return Action::Pass;
        };
        if disc(tx) != Some(REVEAL) {
            return Action::Pass;
        }
        let who = payer(tx);
        if *first.get_or_insert(who) != who {
            return Action::Pass;
        }
        *lock(&log) = Some(who);
        Action::FailWith(Box::new(claim_not_open(at)))
    });
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, kind, &dir, &[]);
    assert_clean_run(&fx, kind, &out, &dir, start);
    let victim = lock(&victim).expect("a reveal with a claim was refused");
    let landed = fx.chain().landed();
    let own_claims = landed
        .iter()
        .filter(|l| matches!(disc(&l.tx), Some(4 | 5)) && payer(&l.tx) == victim)
        .count();
    assert_eq!(
        own_claims,
        1,
        "a claim of its own was sent\n{}",
        out.transcript()
    );
    let reveal = landed
        .iter()
        .find(|l| disc(&l.tx) == Some(REVEAL) && payer(&l.tx) == victim)
        .expect("the reveal landed");
    assert!(claim_position(&reveal.tx).is_none(), "it was sent alone");
    let claims = landed
        .iter()
        .filter(|l| claim_position(&l.tx).is_some())
        .count();
    assert_eq!(claims, 2, "both solvers were paid, once each");
}
per_kind!(a_claim_left_due_is_made_on_its_own);

// ---- 17. the checks after the close ----

#[derive(Clone, Copy, Debug)]
enum Wrong {
    Bounty,
    Vault,
    SolverPrize,
}

/// What the node leaves out of a solver's SOL wallet: lamports of the run's prize (0.001 SOL,
/// spec 7.4), and the rent per byte the runtime uses, if not its default.
#[derive(Clone, Copy)]
struct Missing {
    lamports: u64,
    rent_per_byte: Option<u64>,
}

const WHOLE_PRIZE: Missing = Missing {
    lamports: 1_000_000,
    rent_per_byte: None,
};

fn the_close_checks(kind: Kind, wrong: Wrong) {
    close_checks_missing(kind, wrong, WHOLE_PRIZE)
}

fn close_checks_missing(kind: Kind, wrong: Wrong, missing: Missing) {
    let fx = Fx::new();
    if let Some(rent) = missing.rent_per_byte {
        fx.set_rent_per_byte(rent);
    }
    let dir = fx.tmp.join("run");
    let chain = fx.host.chain.clone();
    let program = kind.program();
    let dir2 = dir.clone();
    fx.chain().set_rule(move |tx| {
        if !matches!(disc(tx), Some(CLOSE_SOL | CLOSE_TOKEN)) {
            return Action::Pass;
        }
        let (bounty, tokens) = {
            let svm = lock(&chain.svm);
            let bounty = svm
                .get_program_accounts(&PROGRAM_ID)
                .into_iter()
                .find(|(_, a)| a.data.len() == BOUNTY_LEN)
                .map(|(k, _)| k)
                .expect("the bounty");
            let tokens: Vec<(Address, Address)> = program
                .map(|p| {
                    svm.get_program_accounts(&p)
                        .into_iter()
                        .filter(|(_, a)| a.data.len() >= 165)
                        .map(|(k, a)| (k, Address::try_from(&a.data[32..64]).unwrap()))
                        .collect()
                })
                .unwrap_or_default();
            (bounty, tokens)
        };
        let solver = key_files_in(&dir2)[0].1.pubkey();
        match wrong {
            Wrong::Bounty => chain.freeze(&bounty, |_| {}),
            Wrong::Vault => {
                for (k, owner) in &tokens {
                    if *owner == bounty {
                        chain.freeze(k, |_| {});
                    }
                }
            }
            Wrong::SolverPrize => {
                if program.is_some() {
                    for (k, owner) in &tokens {
                        if *owner == solver {
                            chain.freeze(k, |s| s.data[64..72].fill(0));
                        }
                    }
                } else {
                    chain.freeze(&solver, |s| s.lamports -= missing.lamports.min(s.lamports));
                }
            }
        }
        Action::Pass
    });
    let out = run_e2e(&fx, kind, &dir, &[]);
    out.failed();
    assert_ne!(
        out.field("result").as_deref(),
        Some("passed"),
        "a run that has not checked its outcome does not pass\n{}",
        out.transcript()
    );
    assert!(!out.says("result: passed"), "{}", out.transcript());
    // What the line names (the vault may be named as one of the bounty's accounts) and how it
    // says that it is wrong.
    let words: &[&str] = match wrong {
        Wrong::Bounty => &["bounty"],
        Wrong::Vault => &["vault", "accounts"],
        Wrong::SolverPrize => &["prize", "paid"],
    };
    let problems = [
        "still",
        "exist",
        "not closed",
        "gone",
        "missing",
        "expected",
        "hold",
        "not paid",
        "does not",
        "balance",
    ];
    assert!(
        out.stderr.lines().any(|l| {
            let l = l.to_lowercase();
            words.iter().any(|w| l.contains(w)) && problems.iter().any(|p| l.contains(p))
        }),
        "a line on standard error says what is wrong (one of {words:?} and one of {problems:?})\n{}",
        out.transcript()
    );
}

fn the_bounty_still_shown_after_the_close(kind: Kind) {
    the_close_checks(kind, Wrong::Bounty)
}
per_kind!(the_bounty_still_shown_after_the_close);

fn a_solver_without_the_prize_after_the_close(kind: Kind) {
    the_close_checks(kind, Wrong::SolverPrize)
}
per_kind!(a_solver_without_the_prize_after_the_close);

#[test]
fn a_sol_prize_short_by_one_lamport_is_noticed_whatever_the_rent() {
    // The claim returns the Submission's rent with the prize: one lamport short is neither the
    // prize nor the rent, at today's rate or at the old one.
    for rent_per_byte in [None, Some(6_960)] {
        close_checks_missing(
            Kind::Sol,
            Wrong::SolverPrize,
            Missing {
                lamports: 1,
                rent_per_byte,
            },
        );
    }
}

#[test]
fn a_missing_sol_prize_is_noticed_where_the_rent_is_larger_than_the_prize() {
    // At the old rate the Submission's rent (112 + 128 bytes) is more than the prize of 0.001 SOL.
    let fx = Fx::new();
    fx.set_rent_per_byte(6_960);
    assert!(
        fx.rent(SUBMISSION_LEN) > 1_000_000,
        "the premise of the test"
    );
    close_checks_missing(
        Kind::Sol,
        Wrong::SolverPrize,
        Missing {
            lamports: 1_000_000,
            rent_per_byte: Some(6_960),
        },
    );
}

#[test]
fn the_vault_still_shown_after_the_close() {
    the_close_checks(Kind::Spl, Wrong::Vault);
    the_close_checks(Kind::T22, Wrong::Vault);
}

// ---- 18. a first send answered with "already processed" ----

fn already_processed(step: &str, kind: Kind) {
    let fx = Fx::new();
    let start = fx.balance(&fx.creator.address);
    let mut hit = own_tx_hit(step, fx.creator.address);
    fx.chain().set_rule(move |tx| {
        if hit(tx) {
            Action::AlreadyProcessed
        } else {
            Action::Pass
        }
    });
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, kind, &dir, &[]);
    assert_clean_run(&fx, kind, &out, &dir, start);
}

#[test]
fn a_funding_answered_with_already_processed_has_landed_and_the_run_passes() {
    already_processed("fund", Kind::Sol);
}
#[test]
fn a_mint_answered_with_already_processed_has_landed_and_the_run_passes() {
    already_processed("mint", Kind::Spl);
    already_processed("mint", Kind::T22);
}
#[test]
fn a_return_of_the_sol_answered_with_already_processed_has_landed_and_the_run_passes() {
    already_processed("sweep", Kind::Sol);
}

// ---- 19. a reveal with a claim that fails on the chain ----

fn a_reveal_with_a_claim_that_lands_with_an_error(kind: Kind) {
    let fx = Fx::new();
    let start = fx.balance(&fx.creator.address);
    let mut first: Option<Address> = None;
    fx.chain().set_rule(move |tx| {
        let Some(at) = claim_position(tx) else {
            return Action::Pass;
        };
        if disc(tx) != Some(REVEAL) {
            return Action::Pass;
        }
        let who = payer(tx);
        if *first.get_or_insert(who) != who {
            return Action::Pass;
        }
        Action::LandsAndFails(Box::new(claim_not_open(at)))
    });
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, kind, &dir, &[]);
    // The solver is paid by a claim of its own: the run passes, though a fee was paid for a
    // transaction that revealed nothing.
    assert_clean_run_with(&fx, kind, &out, &dir, start, 1);
    let landed = fx.chain().landed();
    let failed = landed.iter().find(|l| l.failed).unwrap();
    assert!(
        out.all().contains(&failed.signature.to_string()),
        "the failed transaction is listed\n{}",
        out.transcript()
    );
}
per_kind!(a_reveal_with_a_claim_that_lands_with_an_error);
