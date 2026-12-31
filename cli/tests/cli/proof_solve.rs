//! `solve`, `commit`, `reveal` and `claim` on a proof-mode bounty, and `close` and `recover-rent`
//! after it (spec 7.4, 7.5 "Solving", 15.12 to 15.15).

use crate::per_kind;
use crate::world::*;
use solana_address::Address;

const SCHEME_1_TEXT: &str =
    "1 (Groth16 over BLS12-381, arkworks; keys from a one-party test setup, not safe for real funds)";

/// A proof bounty of `winners` winners and a solver with the default solution in a file.
struct Setup {
    fx: Fx,
    asset: Asset,
    bounty: Address,
    file: std::path::PathBuf,
}

fn setup(kind: Kind, winners: u32) -> Setup {
    let fx = Fx::devnet();
    let asset = fx.default_asset(kind);
    let made = fx.create_proof(&asset, winners, 1);
    let file = fx.solution_file("solution.txt", &solution_text());
    Setup {
        fx,
        asset,
        bounty: made.bounty,
        file,
    }
}

/// The prize as the CLI shows it.
fn shown(asset: &Asset) -> String {
    if asset.is_token() {
        format!("{} tokens", asset.prize_text())
    } else {
        format!("{} SOL", asset.prize_text())
    }
}

fn assert_no_solution_shown(out: &Out) {
    let text = out.all();
    assert!(
        !text.contains(&solution_text()),
        "the solution is printed\n{}",
        out.transcript()
    );
    // Not as digits with separators either: the rows of the solved board.
    let rows: Vec<String> = solution(2).chunks(4).map(digits).collect();
    for row in &rows {
        assert!(
            !text.contains(row.as_str()),
            "a row of the solution is printed: {row}"
        );
    }
}

// ---------------------------------------------------------------------------------------------
// A win
// ---------------------------------------------------------------------------------------------

fn solve_wins_and_prints_the_result(kind: Kind) {
    let s = setup(kind, 2);
    let fx = &s.fx;
    let solver = fx.solver("solver");
    let mark = fx.mark();
    let before = fx.balance(&solver.address);
    let token_before = s
        .asset
        .is_token()
        .then(|| fx.token_balance(&s.asset.ata(&solver.address)));
    let out = fx.solve(&s.bounty, &solver, &s.file, &[]);
    out.ok();
    assert_eq!(out.must_field("outcome"), "won and paid");
    assert_eq!(out.must_field("solver"), solver.address.to_string());
    assert_eq!(out.must_field("scheme"), SCHEME_1_TEXT);
    assert_eq!(out.must_field("proof_size"), "192 bytes");
    assert!(
        out.must_field("proving_time").ends_with('s'),
        "{}",
        out.transcript()
    );
    let record = fx.record_of(&s.bounty, &solver.address);
    assert_eq!(out.must_field("winner_record"), record.to_string());
    assert_eq!(out.must_field("prize"), shown(&s.asset));
    // The signature printed is the one that landed, and it is the only one.
    fx.assert_printed_landed(&out, mark);
    assert_eq!(
        fx.landed_since(mark).len(),
        1,
        "one transaction paid and recorded the win"
    );
    // On the chain.
    let data = fx.bounty_data(&s.bounty);
    assert_eq!(winners_len_of(&data), 1);
    let rec = fx.account(&record).expect("the winner record exists");
    assert_eq!(rec.data.len(), 75);
    assert_eq!(rec.data[0], 3, "the winner record's discriminator");
    match token_before {
        None => {
            let delta = fx.balance(&solver.address) as i128 - before as i128;
            let fee = fx.fee_of(&out.signatures()[0]);
            let rent = fx.rent(75) as i128;
            assert_eq!(
                delta,
                PRIZE as i128 - fee - rent,
                "prize minus fee minus record rent"
            );
        }
        Some(t) => {
            assert_eq!(fx.token_balance(&s.asset.ata(&solver.address)) - t, PRIZE);
        }
    }
    // Nothing of the solution is shown or kept.
    assert_no_solution_shown(&out);
    assert!(
        solution_entries_in(&fx.store()).is_empty(),
        "proof mode stores no solution"
    );
    assert!(fx.status(&s.bounty, &[]).ok().field("commits").is_none());
}
per_kind!(solve_wins_and_prints_the_result);

#[test]
fn solving_from_standard_input_wins_and_prints_no_solution() {
    let s = setup(Kind::Sol, 1);
    let solver = s.fx.solver("solver");
    let (b, k, st) = (s.bounty.to_string(), solver.file(), path_str(&s.fx.store()));
    let out = s.fx.cmd_stdin(
        "solve",
        &[&b, "--keypair", &k, "--solution", "-", "--store", &st],
        &solution_text(),
    );
    out.ok();
    assert_eq!(out.must_field("outcome"), "won and paid");
    assert_no_solution_shown(&out);
}

#[test]
fn the_winners_share_the_prizes_and_the_next_solver_finds_the_bounty_full() {
    let s = setup(Kind::Sol, 2);
    let fx = &s.fx;
    let (a, b, c) = (fx.solver("a"), fx.solver("b"), fx.solver("c"));
    fx.solve(&s.bounty, &a, &s.file, &[]).ok();
    fx.solve(&s.bounty, &b, &s.file, &[]).ok();
    assert_eq!(winners_len_of(&fx.bounty_data(&s.bounty)), 2);
    let sends = fx.chain().sends();
    let out = fx.solve(&s.bounty, &c, &s.file, &[]);
    out.failed();
    assert!(
        out.says("Every winner slot of this bounty is taken"),
        "{}",
        out.transcript()
    );
    assert_eq!(
        fx.chain().sends(),
        sends,
        "nothing was sent for a full bounty"
    );
    assert!(!fx.exists(&fx.record_of(&s.bounty, &c.address)));
    assert_no_solution_shown(&out);
}

#[test]
fn the_same_wallet_cannot_win_twice() {
    let s = setup(Kind::Sol, 2);
    let fx = &s.fx;
    let a = fx.solver("a");
    fx.solve(&s.bounty, &a, &s.file, &[]).ok();
    let sends = fx.chain().sends();
    let out = fx.solve(&s.bounty, &a, &s.file, &[]);
    out.failed();
    assert!(out.says("already"), "{}", out.transcript());
    assert_eq!(fx.chain().sends(), sends);
    assert_eq!(winners_len_of(&fx.bounty_data(&s.bounty)), 1);
}

/// Exit 1 with the already-won error, and nothing sent: not the full bounty's, not the expiry's,
/// not "not found".
#[track_caller]
fn assert_already_won(s: &Setup, who: &Actor) {
    let fx = &s.fx;
    let sends = fx.chain().sends();
    let out = fx.solve(&s.bounty, who, &s.file, &[]);
    out.failed();
    assert!(
        out.says("has won this bounty already") || out.says("winner record shows that it won"),
        "{}",
        out.transcript()
    );
    for other in ["Every winner slot", "expired", "No bounty", "not found"] {
        assert!(
            !out.says(other),
            "the answer is not already-won: it says {other:?}\n{}",
            out.transcript()
        );
    }
    assert_eq!(fx.chain().sends(), sends, "nothing was sent");
    assert_no_solution_shown(&out);
}

#[test]
fn a_wallet_that_won_the_last_slot_is_told_it_won_not_that_the_bounty_is_full() {
    let s = setup(Kind::Sol, 1);
    let fx = &s.fx;
    let (a, b) = (fx.solver("a"), fx.solver("b"));
    fx.solve(&s.bounty, &a, &s.file, &[]).ok();
    assert_eq!(winners_len_of(&fx.bounty_data(&s.bounty)), 1);
    assert_already_won(&s, &a);
    // Another wallet is told that the bounty is full.
    let other = fx.solve(&s.bounty, &b, &s.file, &[]);
    other.failed();
    assert!(
        other.says("Every winner slot of this bounty is taken"),
        "{}",
        other.transcript()
    );
}

#[test]
fn a_wallet_that_won_is_told_so_after_the_expiry_and_after_the_close() {
    let s = setup(Kind::Sol, 2);
    let fx = &s.fx;
    let (a, b) = (fx.solver("a"), fx.solver("b"));
    fx.solve(&s.bounty, &a, &s.file, &[]).ok();
    fx.set_unix(NOW + 7_200);
    assert_already_won(&s, &a);
    let late = fx.solve(&s.bounty, &b, &s.file, &[]);
    late.failed();
    assert!(
        late.says("expired") || late.says("expiry"),
        "{}",
        late.transcript()
    );
    // The creator refunds the unwon prize and closes; the record outlives the bounty.
    let creator = fx.creator.file();
    fx.cmd("close", &[&s.bounty.to_string(), "--keypair", &creator])
        .ok();
    assert!(!fx.exists(&s.bounty));
    assert!(fx.exists(&fx.record_of(&s.bounty, &a.address)));
    assert_already_won(&s, &a);
    // A wallet with no record there finds no bounty.
    let none = fx.solve(&s.bounty, &b, &s.file, &[]);
    none.failed();
    assert!(
        !none.says("has won this bounty already"),
        "{}",
        none.transcript()
    );
}

#[test]
fn a_transaction_that_fails_with_a_program_error_names_it() {
    // The chain refuses the first send in its simulation, or lets it land and fail; either way the
    // output names the program's error, not only its number.
    for (code, name) in [(6034u32, "BountyFull"), (6038, "InvalidProof")] {
        for landing in [false, true] {
            let s = setup(Kind::Sol, 2);
            let fx = &s.fx;
            let solver = fx.solver("solver");
            let mut failure = real_failures().1.clone();
            fx.chain().set_rule(move |tx| {
                let Some(position) = ixs(tx).iter().position(|i| {
                    i.program == sudoku_bounty_sdk::PROGRAM_ID
                        && matches!(
                            i.data.first(),
                            Some(&(SUBMIT_PROOF_SOL | SUBMIT_PROOF_TOKEN))
                        )
                }) else {
                    return Action::Pass;
                };
                failure.error = Some(
                    serde_json::from_value(serde_json::json!(
                        {"InstructionError": [position, {"Custom": code}]}
                    ))
                    .expect("a transaction error"),
                );
                failure.instruction = Some(u8::try_from(position).unwrap());
                failure.text = format!("custom program error: {code:#x}");
                if landing {
                    Action::LandsAndFails(Box::new(failure.clone()))
                } else {
                    Action::FailWith(Box::new(failure.clone()))
                }
            });
            let out = fx.solve(&s.bounty, &solver, &s.file, &[]);
            out.failed();
            assert!(
                out.all().contains(&format!("program error: {name}")),
                "landing {landing}, {name}: the error is not named\n{}",
                out.transcript()
            );
            assert_eq!(
                winners_len_of(&fx.bounty_data(&s.bounty)),
                0,
                "nothing was won"
            );
        }
    }
}

#[test]
fn a_solution_that_is_wrong_is_refused_before_anything_is_sent() {
    let s = setup(Kind::Sol, 1);
    let fx = &s.fx;
    let solver = fx.solver("solver");
    let sends = fx.chain().sends();
    for (name, text) in [
        ("other.txt", other_solution_text()),
        ("zeros.txt", "0".repeat(16)),
    ] {
        let file = fx.solution_file(name, &text);
        let out = fx.solve(&s.bounty, &solver, &file, &[]);
        out.failed();
        assert_eq!(fx.chain().sends(), sends, "{name}: nothing was sent");
        assert!(!fx.exists(&fx.record_of(&s.bounty, &solver.address)));
        assert_no_solution_shown(&out);
    }
    // A text that is no board at all is wrong usage, as for `commit`.
    let file = fx.solution_file("short.txt", &solution_text()[..15]);
    let out = fx.solve(&s.bounty, &solver, &file, &[]);
    out.code(2);
    assert_eq!(fx.chain().sends(), sends);
    assert_eq!(winners_len_of(&fx.bounty_data(&s.bounty)), 0);
}

#[test]
fn a_solution_that_breaks_a_rule_of_the_board_exits_1() {
    let s = setup(Kind::Sol, 1);
    let fx = &s.fx;
    let solver = fx.solver("solver");
    let mut cells = solution(2);
    cells.swap(0, 1);
    let file = fx.solution_file("bad.txt", &digits(&cells));
    let out = fx.solve(&s.bounty, &solver, &file, &[]);
    out.failed();
    assert!(out.says("solution"), "{}", out.transcript());
}

#[test]
fn a_bounty_that_has_expired_takes_no_proof() {
    let s = setup(Kind::Sol, 1);
    let fx = &s.fx;
    let solver = fx.solver("solver");
    fx.set_unix(NOW + 7_200);
    let sends = fx.chain().sends();
    let out = fx.solve(&s.bounty, &solver, &s.file, &[]);
    out.failed();
    assert!(
        out.says("expired") || out.says("expiry"),
        "{}",
        out.transcript()
    );
    assert_eq!(fx.chain().sends(), sends);
}

#[test]
fn the_last_second_before_the_expiry_still_takes_a_proof() {
    let s = setup(Kind::Sol, 1);
    let fx = &s.fx;
    let solver = fx.solver("solver");
    fx.set_unix(NOW + 7_199);
    fx.solve(&s.bounty, &solver, &s.file, &[]).ok();
}

#[test]
fn a_bounty_that_does_not_exist_is_refused() {
    let fx = Fx::devnet();
    let solver = fx.solver("solver");
    let file = fx.solution_file("solution.txt", &solution_text());
    let nowhere = Address::new_unique();
    let out = fx.solve(&nowhere, &solver, &file, &[]);
    out.failed();
    assert_eq!(fx.chain().sends(), 0);
}

#[test]
fn a_bounty_of_scheme_2_3_or_4_is_refused_with_the_places_that_can_prove_it() {
    for (scheme, name) in [(2u16, "gnark"), (3, "Circom"), (4, "PLONK")] {
        let s = {
            let fx = Fx::devnet();
            let asset = fx.default_asset(Kind::Sol);
            let made = fx.create_proof(&asset, 1, scheme);
            let file = fx.solution_file("solution.txt", &solution_text());
            Setup {
                fx,
                asset,
                bounty: made.bounty,
                file,
            }
        };
        let fx = &s.fx;
        let solver = fx.solver("solver");
        let sends = fx.chain().sends();
        let out = fx.solve(&s.bounty, &solver, &s.file, &[]);
        out.failed();
        assert!(
            out.says("no prover in the Rust SDK"),
            "{}",
            out.transcript()
        );
        assert!(
            out.says("browser") && out.says("TypeScript SDK"),
            "{}",
            out.transcript()
        );
        assert!(out.says(name), "{}", out.transcript());
        assert_eq!(fx.chain().sends(), sends, "nothing was sent");
        assert_no_solution_shown(&out);
    }
}

// ---------------------------------------------------------------------------------------------
// The commands of commit-reveal on a proof bounty, and solve on a commit-reveal bounty
// ---------------------------------------------------------------------------------------------

#[test]
fn commit_reveal_and_claim_refuse_a_proof_bounty_and_point_to_solve() {
    let s = setup(Kind::Sol, 1);
    let fx = &s.fx;
    let solver = fx.solver("solver");
    let sends = fx.chain().sends();
    let outs = [
        fx.commit(&s.bounty, &solver, &s.file, &[]),
        fx.reveal(&s.bounty, &solver, &["--solution", &path_str(&s.file)]),
        fx.simple("claim", &s.bounty, &solver, &[]),
    ];
    for out in &outs {
        out.failed();
        assert!(
            out.says("solve"),
            "the refusal points to `solve`\n{}",
            out.transcript()
        );
        assert!(out.says("proof"), "{}", out.transcript());
    }
    assert_eq!(fx.chain().sends(), sends, "nothing was sent");
    assert!(solution_entries_in(&fx.store()).is_empty());
}

#[test]
fn solve_on_a_commit_reveal_bounty_commits() {
    let fx = Fx::devnet();
    let asset = fx.default_asset(Kind::Sol);
    let made = fx.create(&asset, 1);
    let solver = fx.solver("solver");
    let file = fx.solution_file("solution.txt", &solution_text());
    let out = fx.solve(&made.bounty, &solver, &file, &[]);
    out.ok();
    assert!(out.field("commitment").is_some(), "{}", out.transcript());
    assert!(out.field("outcome").is_none());
    assert_eq!(
        fx.chain().sent_transactions().last().and_then(disc),
        Some(COMMIT)
    );
    assert_eq!(
        out.must_field("commitment"),
        commitment_hex(&made.bounty, &solver.address, &solution(2))
    );
}

// ---------------------------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------------------------

fn status_of_a_proof_bounty(kind: Kind) {
    let s = setup(kind, 2);
    let fx = &s.fx;
    let out = fx.status(&s.bounty, &[]);
    out.ok();
    assert_eq!(out.must_field("mode"), "proof");
    assert_eq!(out.must_field("scheme"), SCHEME_1_TEXT);
    assert_eq!(out.must_field("phase"), "open");
    assert_eq!(out.must_field("winners"), "2");
    assert_eq!(out.must_field("paid_winners"), "0");
    assert_eq!(out.must_field("prize_per_winner"), shown(&s.asset));
    assert!(out.field("expiry").is_some());
    for absent in [
        "commits",
        "commit_deadline",
        "reveal_opens",
        "reveal_deadline",
        "solver",
    ] {
        assert!(
            out.field(absent).is_none(),
            "{absent}\n{}",
            out.transcript()
        );
    }
    // A solver's side before and after.
    let solver = fx.solver("solver");
    let addr = solver.address.to_string();
    let before = fx.status(&s.bounty, &["--solver", &addr]);
    before.ok();
    assert_eq!(before.must_field("solver_outcome"), "not won");
    assert!(
        before.must_field("solver_next").starts_with("solve until "),
        "{}",
        before.transcript()
    );
    assert!(before.field("winner_record").is_none());
    fx.solve(&s.bounty, &solver, &s.file, &[]).ok();
    let after = fx.status(&s.bounty, &["--solver", &addr]);
    after.ok();
    assert_eq!(after.must_field("solver_outcome"), "won and paid");
    assert!(
        after
            .must_field("solver_next")
            .starts_with("nothing: won and paid"),
        "{}",
        after.transcript()
    );
    assert_eq!(
        after.must_field("winner_record"),
        format!("{} (this bounty)", fx.record_of(&s.bounty, &solver.address))
    );
    assert!(after.field("solution_stored").is_none());
    assert!(after.field("commitment").is_none());
    // The keypair form shows the same side.
    let by_key = fx.status(&s.bounty, &["--keypair", &solver.file()]);
    by_key.ok();
    assert_eq!(by_key.must_field("solver_outcome"), "won and paid");
    assert_eq!(after.must_field("phase"), "open");
}
per_kind!(status_of_a_proof_bounty);

#[test]
fn status_after_the_expiry_is_settlement_and_after_the_close_the_bounty_is_gone() {
    let s = setup(Kind::Sol, 2);
    let fx = &s.fx;
    let solver = fx.solver("solver");
    fx.solve(&s.bounty, &solver, &s.file, &[]).ok();
    fx.set_unix(NOW + 7_200);
    let out = fx.status(&s.bounty, &[]);
    out.ok();
    assert_eq!(out.must_field("phase"), "settlement");
    assert_eq!(out.must_field("unpaid_winners"), "0");
    assert!(
        out.must_field("creator_next")
            .starts_with("close the bounty"),
        "{}",
        out.transcript()
    );
    let creator = fx.creator.file();
    let close = fx.cmd("close", &[&s.bounty.to_string(), "--keypair", &creator]);
    close.ok();
    assert_eq!(close.must_field("closed"), "yes");
    assert_eq!(close.must_field("unpaid_winners"), "0");
    let gone = fx.status(&s.bounty, &[]);
    gone.failed();
}

#[test]
fn a_creator_cannot_close_before_the_expiry_unless_every_prize_is_won() {
    let s = setup(Kind::Sol, 2);
    let fx = &s.fx;
    let creator = fx.creator.file();
    let sends = fx.chain().sends();
    let out = fx.cmd("close", &[&s.bounty.to_string(), "--keypair", &creator]);
    out.failed();
    assert_eq!(fx.chain().sends(), sends);
    let (a, b) = (fx.solver("a"), fx.solver("b"));
    fx.solve(&s.bounty, &a, &s.file, &[]).ok();
    fx.solve(&s.bounty, &b, &s.file, &[]).ok();
    let out = fx.cmd("close", &[&s.bounty.to_string(), "--keypair", &creator]);
    out.ok();
    assert_eq!(out.must_field("closed"), "yes");
    assert!(!fx.exists(&s.bounty));
}

// ---------------------------------------------------------------------------------------------
// recover-rent
// ---------------------------------------------------------------------------------------------

fn recover_rent_closes_the_winner_record(kind: Kind) {
    let s = setup(kind, 1);
    let fx = &s.fx;
    let solver = fx.solver("solver");
    fx.solve(&s.bounty, &solver, &s.file, &[]).ok();
    let record = fx.record_of(&s.bounty, &solver.address);
    // The one prize is won: the creator may close at once.
    let creator = fx.creator.file();
    fx.cmd("close", &[&s.bounty.to_string(), "--keypair", &creator])
        .ok();
    assert!(fx.exists(&record), "the winner record outlives the bounty");
    let rent = fx.rent(75);
    let before = fx.balance(&solver.address);
    let out = fx.simple("recover-rent", &s.bounty, &solver, &[]);
    out.ok();
    assert_eq!(out.must_field("closed"), "winner record");
    let fee = fx.fee_of(&out.signatures()[0]);
    assert_eq!(out.must_field("rent_returned"), sol_text(rent));
    assert!(!fx.exists(&record));
    assert_eq!(
        fx.balance(&solver.address) as i128 - before as i128,
        rent as i128 - fee
    );
    // Nothing is left to recover.
    let sends = fx.chain().sends();
    let again = fx.simple("recover-rent", &s.bounty, &solver, &[]);
    again.failed();
    assert_eq!(fx.chain().sends(), sends);
}
per_kind!(recover_rent_closes_the_winner_record);

fn sol_text(lamports: u64) -> String {
    // Nine decimals with the trailing zeros cut, as the CLI shows SOL.
    let whole = lamports / SOL;
    let frac = format!("{:09}", lamports % SOL);
    let frac = frac.trim_end_matches('0');
    if frac.is_empty() {
        format!("{whole} SOL")
    } else {
        format!("{whole}.{frac} SOL")
    }
}

#[test]
fn recover_rent_does_not_close_the_record_of_a_live_bounty() {
    let s = setup(Kind::Sol, 2);
    let fx = &s.fx;
    let solver = fx.solver("solver");
    fx.solve(&s.bounty, &solver, &s.file, &[]).ok();
    let record = fx.record_of(&s.bounty, &solver.address);
    let sends = fx.chain().sends();
    let out = fx.simple("recover-rent", &s.bounty, &solver, &[]);
    out.failed();
    assert_eq!(fx.chain().sends(), sends);
    assert!(fx.exists(&record));
}

// ---------------------------------------------------------------------------------------------
// list
// ---------------------------------------------------------------------------------------------

#[test]
fn list_shows_both_modes_and_filters_by_mode_phase_and_solver() {
    let fx = Fx::devnet();
    let asset = fx.default_asset(Kind::Sol);
    let proof = fx.create_proof(&asset, 2, 1);
    let classic = fx.create(&asset, 1);
    let file = fx.solution_file("solution.txt", &solution_text());
    let solver = fx.solver("solver");
    fx.solve(&proof.bounty, &solver, &file, &[]).ok();

    let all = fx.cmd("list", &[]);
    all.ok();
    let lines: Vec<&str> = all.stdout.lines().collect();
    assert_eq!(lines.len(), 2, "{}", all.transcript());
    let line_of = |b: &Address| {
        lines
            .iter()
            .find(|l| l.starts_with(&b.to_string()))
            .copied()
            .unwrap_or_else(|| panic!("{b}\n{}", all.transcript()))
    };
    let p = line_of(&proof.bounty);
    assert!(p.contains("\tphase=open\t"), "{p}");
    assert!(
        p.contains("\tmode=proof\tscheme=1\texpiry=2023-11-15 00:13:20 UTC"),
        "{p}"
    );
    assert!(
        p.contains("\twinners=1/2\t") || p.contains("\twinners=0/2\t"),
        "{p}"
    );
    assert!(
        !p.contains("commits=") && !p.contains("commit_deadline="),
        "{p}"
    );
    let c = line_of(&classic.bounty);
    assert!(
        c.contains("\tphase=commit\t") && c.contains("\tcommits=0\t"),
        "{c}"
    );
    assert!(!c.contains("mode=proof"), "{c}");

    let only_proof = fx.cmd("list", &["--mode", "proof"]);
    only_proof.ok();
    assert_eq!(only_proof.stdout.lines().count(), 1);
    assert!(only_proof.stdout.starts_with(&proof.bounty.to_string()));
    let only_cr = fx.cmd("list", &["--mode", "commit-reveal"]);
    only_cr.ok();
    assert_eq!(only_cr.stdout.lines().count(), 1);
    assert!(only_cr.stdout.starts_with(&classic.bounty.to_string()));

    let open = fx.cmd("list", &["--phase", "open"]);
    open.ok();
    assert_eq!(open.stdout.lines().count(), 1);
    assert!(open.stdout.starts_with(&proof.bounty.to_string()));
    let mixed = fx.cmd("list", &["--phase", "commit", "--mode", "proof"]);
    mixed.ok();
    assert!(mixed.stdout.is_empty(), "{}", mixed.transcript());

    let addr = solver.address.to_string();
    let by_solver = fx.cmd("list", &["--solver", &addr]);
    by_solver.ok();
    assert_eq!(
        by_solver.stdout.lines().count(),
        1,
        "{}",
        by_solver.transcript()
    );
    assert!(by_solver.stdout.starts_with(&proof.bounty.to_string()));
    let stranger = Address::new_unique().to_string();
    let none = fx.cmd("list", &["--solver", &stranger]);
    none.ok();
    assert!(none.stdout.is_empty());

    fx.set_unix(NOW + 7_200);
    let settled = fx.cmd("list", &["--phase", "settlement", "--mode", "proof"]);
    settled.ok();
    assert_eq!(
        settled.stdout.lines().count(),
        1,
        "{}",
        settled.transcript()
    );
    assert!(settled.stdout.contains("\tphase=settlement\t"));
}

#[test]
fn list_mode_takes_only_its_two_names() {
    let fx = Fx::devnet();
    for bad in ["commit", "proofs", "Proof", "1", ""] {
        let value = format!("--mode={bad}");
        let out = fx.cmd("list", &[&value]);
        out.code(2);
        assert!(out.stdout.is_empty());
    }
}
