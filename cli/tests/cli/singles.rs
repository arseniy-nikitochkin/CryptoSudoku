//! Each subcommand end to end, for SOL, SPL Token and Token-2022 (spec 7.4, 5.4).

use crate::per_kind;
use crate::world::*;

fn phase(fx: &Fx, bounty: &Address) -> String {
    let out = fx.status(bounty, &[]);
    out.ok();
    out.must_field("phase").to_lowercase()
}

use solana_address::Address;

// ---- create ----

fn create(kind: Kind) {
    let fx = Fx::new();
    let asset = fx.default_asset(kind);
    let before_ata = asset
        .is_token()
        .then(|| fx.token_balance(&asset.ata(&fx.creator.address)));
    let mark = fx.mark();
    let made = fx.create(&asset, 2);

    assert_eq!(made.bounty, bounty_pda(&fx.creator.address, made.id));
    assert_eq!(fx.bounties(), vec![made.bounty]);
    let data = fx.bounty_data(&made.bounty);
    assert_eq!(creator_of(&data), fx.creator.address);
    assert_eq!(max_winners_of(&data), 2);
    assert_eq!(prize_of(&data), PRIZE);
    assert_eq!(
        data[3],
        match kind {
            Kind::Sol => 0,
            Kind::Spl => 1,
            Kind::T22 => 2,
        }
    );
    let cd = commit_deadline_of(&data);
    assert!(
        (NOW + 1_800..NOW + 1_800 + 60).contains(&cd),
        "commit deadline {cd}"
    );
    assert_eq!(reveal_deadline_of(&data) - cd, 60 + 7_200);
    // The cells are the board's givens.
    let want: Vec<u8> = solution(2)
        .iter()
        .enumerate()
        .map(|(i, v)| if i % 3 == 0 { 0 } else { *v })
        .collect();
    assert_eq!(&data[280..296], &want[..]);

    match &asset.mint {
        None => assert_eq!(fx.balance(&made.bounty), fx.rent(BOUNTY_LEN) + 2 * PRIZE),
        Some(_) => {
            assert_eq!(fx.token_balance(&asset.vault(&made.bounty)), 2 * PRIZE);
            assert_eq!(
                fx.token_balance(&asset.ata(&fx.creator.address)),
                before_ata.unwrap() - 2 * PRIZE
            );
        }
    }
    fx.assert_printed_landed(&made.out, mark);
    assert_eq!(
        made.out.signatures().len(),
        1,
        "one transaction landed\n{}",
        made.out.transcript()
    );
}
per_kind!(create);

fn create_with_a_given_id(kind: Kind) {
    let fx = Fx::new();
    let asset = fx.default_asset(kind);
    let made = fx.create_made(fx.create_with(&asset, 1, &["--id", "424242"]));
    assert_eq!(made.id, 424_242);
    assert_eq!(made.bounty, bounty_pda(&fx.creator.address, 424_242));
    assert!(fx.exists(&made.bounty));
}
per_kind!(create_with_a_given_id);

#[test]
fn create_without_an_id_picks_a_new_one_each_time() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    let a = fx.create(&asset, 1);
    let b = fx.create(&asset, 1);
    assert_ne!(a.id, b.id);
    assert_eq!(fx.bounties().len(), 2);
}

// ---- commit ----

fn commit(kind: Kind) {
    let fx = Fx::new();
    let asset = fx.default_asset(kind);
    let made = fx.create(&asset, 2);
    let alice = fx.solver("alice");
    let file = fx.solution_file("s.txt", &solution_text());
    let before = fx.balance(&alice.address);
    let mark = fx.mark();
    let out = fx.commit(&made.bounty, &alice, &file, &[]);
    out.ok();

    let want = commitment_hex(&made.bounty, &alice.address, &solution(2));
    assert_eq!(out.must_field("commitment").to_lowercase(), want);
    let sub = submission_pda(&made.bounty, &alice.address);
    let data = fx.account(&sub).expect("the Submission exists").data;
    assert_eq!(hex(&submission_commitment(&data)), want);
    assert_eq!(submission_state(&data), 1, "Committed");
    assert_eq!(submission_seq(&data), 0);
    assert_eq!(commit_count_of(&fx.bounty_data(&made.bounty)), 1);
    fx.assert_printed_landed(&out, mark);
    let fee = fx.fee_of(&out.signatures()[0]);
    assert_eq!(
        i128::from(before) - i128::from(fx.balance(&alice.address)),
        i128::from(fx.rent(SUBMISSION_LEN)) + fee,
        "the solver paid the rent of the Submission and the fee"
    );
    assert_eq!(
        solution_entries_in(&fx.store()).len(),
        1,
        "the solution is stored"
    );
}
per_kind!(commit);

#[test]
fn commit_reads_the_solution_from_standard_input() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    let made = fx.create(&asset, 2);
    let alice = fx.solver("alice");
    let (b, k, st) = (made.bounty.to_string(), alice.file(), path_str(&fx.store()));
    let out = fx.cmd_stdin(
        "commit",
        &[&b, "--keypair", &k, "--solution", "-", "--store", &st],
        &format!("{}\n", solution_text()),
    );
    out.ok();
    assert_eq!(
        out.must_field("commitment").to_lowercase(),
        commitment_hex(&made.bounty, &alice.address, &solution(2))
    );
}

#[test]
fn commit_numbers_solvers_in_the_order_they_landed() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let (a, b, c) = (fx.solver("a"), fx.solver("b"), fx.solver("c"));
    let file = fx.solution_file("s.txt", &solution_text());
    for who in [&b, &c, &a] {
        fx.commit(&made.bounty, who, &file, &[]).ok();
    }
    for (seq, who) in [(0, &b), (1, &c), (2, &a)] {
        let d = fx
            .account(&submission_pda(&made.bounty, &who.address))
            .unwrap()
            .data;
        assert_eq!(submission_seq(&d), seq);
    }
}

// ---- reveal ----

fn reveal_waits_then_pays(kind: Kind) {
    let fx = Fx::new();
    let asset = fx.default_asset(kind);
    let made = fx.create(&asset, 2);
    let (a, b) = (fx.solver("a"), fx.solver("b"));
    fx.commit_both(&made.bounty, &a, &b);
    let data = fx.bounty_data(&made.bounty);
    let opens = commit_deadline_of(&data) + GAP;
    assert!(fx.unix() < opens);

    let mark = fx.mark();
    let out = fx.reveal(&made.bounty, &a, &[]);
    out.ok();
    assert!(fx.unix() >= opens, "reveal waited for the chain's clock");
    assert!(fx.host.sched.sleeps() > 0);
    fx.assert_printed_landed(&out, mark);
    assert_eq!(
        out.signatures().len(),
        1,
        "reveal and claim in one transaction\n{}",
        out.transcript()
    );

    // Paid: the Submission is gone, the prize moved.
    assert!(!fx.exists(&submission_pda(&made.bounty, &a.address)));
    assert!(
        fx.exists(&submission_pda(&made.bounty, &b.address)),
        "the other solver's is untouched"
    );
    let data = fx.bounty_data(&made.bounty);
    assert_eq!((winners_len_of(&data), claimed_of(&data)), (1, 1));
    match asset.mint {
        None => assert_eq!(fx.balance(&made.bounty), fx.rent(BOUNTY_LEN) + PRIZE),
        Some(_) => {
            assert_eq!(fx.token_balance(&asset.ata(&a.address)), PRIZE);
            assert_eq!(fx.token_balance(&asset.vault(&made.bounty)), PRIZE);
        }
    }
}
per_kind!(reveal_waits_then_pays);

#[test]
fn reveal_pays_the_winner_the_prize_and_the_rent_of_the_submission() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let (a, b) = (fx.solver("a"), fx.solver("b"));
    fx.commit_both(&made.bounty, &a, &b);
    let before = fx.balance(&a.address);
    let out = fx.reveal(&made.bounty, &a, &[]);
    out.ok();
    let fee = fx.fee_of(&out.signatures()[0]);
    assert_eq!(
        i128::from(fx.balance(&a.address)) - i128::from(before),
        i128::from(PRIZE) + i128::from(fx.rent(SUBMISSION_LEN)) - fee
    );
}

#[test]
fn reveal_no_wait_sends_nothing_before_reveals_open() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    let sends = fx.chain().sends();
    let out = fx.reveal(&made.bounty, &a, &["--no-wait"]);
    out.failed();
    assert_eq!(
        fx.chain().sends(),
        sends,
        "nothing was sent\n{}",
        out.transcript()
    );
    assert!(fx.exists(&submission_pda(&made.bounty, &a.address)));
    // The same command, once reveals are open, lands.
    fx.set_unix(commit_deadline_of(&fx.bounty_data(&made.bounty)) + GAP);
    fx.reveal(&made.bounty, &a, &["--no-wait"]).ok();
    assert!(!fx.exists(&submission_pda(&made.bounty, &a.address)));
}

#[test]
fn reveal_in_the_gap_waits_and_then_lands() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    let cd = commit_deadline_of(&fx.bounty_data(&made.bounty));
    fx.set_unix(cd + 1);
    assert_eq!(phase(&fx, &made.bounty), "gap");
    fx.reveal(&made.bounty, &a, &[]).ok();
    assert!(fx.unix() >= cd + GAP);
    assert!(!fx.exists(&submission_pda(&made.bounty, &a.address)));
}

#[test]
fn reveal_after_the_deadline_fails_and_sends_nothing() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    fx.set_unix(reveal_deadline_of(&fx.bounty_data(&made.bounty)));
    let sends = fx.chain().sends();
    let out = fx.reveal(&made.bounty, &a, &[]);
    out.failed();
    assert_eq!(fx.chain().sends(), sends, "{}", out.transcript());
    assert!(fx.exists(&submission_pda(&made.bounty, &a.address)));
}

#[test]
fn reveal_without_a_stored_solution_needs_one_and_takes_one() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    fx.set_unix(commit_deadline_of(&fx.bounty_data(&made.bounty)) + GAP);

    // Another, empty store: the solution is not there.
    let empty = fx.tmp.join("empty-store");
    let (b, k, st) = (made.bounty.to_string(), a.file(), path_str(&empty));
    let sends = fx.chain().sends();
    let out = fx.cmd("reveal", &[&b, "--keypair", &k, "--store", &st]);
    out.failed();
    assert_eq!(fx.chain().sends(), sends, "{}", out.transcript());
    assert!(fx.exists(&submission_pda(&made.bounty, &a.address)));

    // Given as a file it works, and from standard input too.
    let f = path_str(&file);
    fx.cmd(
        "reveal",
        &[&b, "--keypair", &k, "--store", &st, "--solution", &f],
    )
    .ok();
    assert!(!fx.exists(&submission_pda(&made.bounty, &a.address)));
}

#[test]
fn reveal_takes_the_solution_from_standard_input() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    fx.set_unix(commit_deadline_of(&fx.bounty_data(&made.bounty)) + GAP);
    let empty = fx.tmp.join("empty-store");
    let (b, k, st) = (made.bounty.to_string(), a.file(), path_str(&empty));
    fx.cmd_stdin(
        "reveal",
        &[&b, "--keypair", &k, "--store", &st, "--solution", "-"],
        &solution_text(),
    )
    .ok();
    assert!(!fx.exists(&submission_pda(&made.bounty, &a.address)));
}

// ---- claim ----

fn no_claim_then_claim(kind: Kind) {
    let fx = Fx::new();
    let asset = fx.default_asset(kind);
    let made = fx.create(&asset, 2);
    let (a, b) = (fx.solver("a"), fx.solver("b"));
    fx.commit_both(&made.bounty, &a, &b);
    let out = fx.reveal(&made.bounty, &a, &["--no-claim"]);
    out.ok();
    let sub = submission_pda(&made.bounty, &a.address);
    let data = fx.account(&sub).expect("not paid yet").data;
    assert_eq!(submission_state(&data), 2, "Verified");
    assert_eq!(claimed_of(&fx.bounty_data(&made.bounty)), 0);
    if asset.is_token() {
        assert_eq!(fx.token_balance(&asset.ata(&a.address)), 0);
    }

    let mark = fx.mark();
    let out = fx.simple("claim", &made.bounty, &a, &[]);
    out.ok();
    fx.assert_printed_landed(&out, mark);
    assert_eq!(out.signatures().len(), 1);
    assert!(!fx.exists(&sub));
    assert_eq!(claimed_of(&fx.bounty_data(&made.bounty)), 1);
    if asset.is_token() {
        assert_eq!(fx.token_balance(&asset.ata(&a.address)), PRIZE);
    }
}
per_kind!(no_claim_then_claim);

fn claim_for_another_winner(kind: Kind) {
    let fx = Fx::new();
    let asset = fx.default_asset(kind);
    let made = fx.create(&asset, 2);
    let (a, b) = (fx.solver("a"), fx.solver("b"));
    fx.commit_both(&made.bounty, &a, &b);
    fx.reveal(&made.bounty, &a, &["--no-claim"]).ok();
    let a_before = fx.balance(&a.address);
    let creator_before = fx.balance(&fx.creator.address);

    let (bn, ck, who) = (
        made.bounty.to_string(),
        fx.creator.file(),
        a.address.to_string(),
    );
    let out = fx.cmd("claim", &[&bn, "--keypair", &ck, "--solver", &who]);
    out.ok();
    let landed = fx.chain().landed();
    let tx = &landed.last().unwrap().tx;
    assert_eq!(
        payer(tx),
        fx.creator.address,
        "the key file pays the fee, the winner signs nothing"
    );
    assert_eq!(signers(tx), vec![fx.creator.address]);
    assert!(
        fx.balance(&fx.creator.address) < creator_before,
        "the payer paid the fee"
    );
    assert!(!fx.exists(&submission_pda(&made.bounty, &a.address)));
    match asset.mint {
        None => assert_eq!(
            fx.balance(&a.address) - a_before,
            PRIZE + fx.rent(SUBMISSION_LEN),
            "the winner got the prize and the rent"
        ),
        Some(_) => assert_eq!(fx.token_balance(&asset.ata(&a.address)), PRIZE),
    }
}
per_kind!(claim_for_another_winner);

fn a_later_winner_is_paid_from_the_reveal_deadline(kind: Kind) {
    let fx = Fx::new();
    let asset = fx.default_asset(kind);
    let made = fx.create(&asset, 2);
    let (x, y, z) = (fx.solver("x"), fx.solver("y"), fx.solver("z"));
    let file = fx.solution_file("s.txt", &solution_text());
    for who in [&x, &y, &z] {
        fx.commit(&made.bounty, who, &file, &[]).ok();
    }
    fx.set_unix(commit_deadline_of(&fx.bounty_data(&made.bounty)) + GAP);
    // x never reveals. y (seq 1) is paid at once; z (seq 2) has to wait for the deadline.
    fx.reveal(&made.bounty, &y, &[]).ok();
    let out = fx.reveal(&made.bounty, &z, &[]);
    out.ok();
    let zsub = submission_pda(&made.bounty, &z.address);
    assert!(fx.exists(&zsub), "z is not paid before the reveal deadline");

    let sends = fx.chain().sends();
    let early = fx.simple("claim", &made.bounty, &z, &[]);
    early.failed();
    assert_eq!(
        fx.chain().sends(),
        sends,
        "an early claim sends nothing\n{}",
        early.transcript()
    );

    fx.set_unix(reveal_deadline_of(&fx.bounty_data(&made.bounty)));
    fx.simple("claim", &made.bounty, &z, &[]).ok();
    assert!(!fx.exists(&zsub));
    if asset.is_token() {
        assert_eq!(fx.token_balance(&asset.ata(&z.address)), PRIZE);
    }
    assert_eq!(claimed_of(&fx.bounty_data(&made.bounty)), 2);
}
per_kind!(a_later_winner_is_paid_from_the_reveal_deadline);

// ---- close and recover-rent ----

fn close_after_everybody_is_paid(kind: Kind) {
    let fx = Fx::new();
    let asset = fx.default_asset(kind);
    let made = fx.create(&asset, 2);
    let (a, b) = (fx.solver("a"), fx.solver("b"));
    fx.commit_both(&made.bounty, &a, &b);
    fx.reveal(&made.bounty, &a, &[]).ok();
    fx.reveal(&made.bounty, &b, &[]).ok();
    // Before the reveal deadline, which is allowed because every prize is paid.
    assert!(fx.unix() < reveal_deadline_of(&fx.bounty_data(&made.bounty)));
    let mark = fx.mark();
    let out = fx.simple("close", &made.bounty, &fx.creator, &[]);
    out.ok();
    fx.assert_printed_landed(&out, mark);
    assert!(!fx.exists(&made.bounty), "the Bounty is closed");
    if asset.is_token() {
        assert!(
            !fx.exists(&asset.vault(&made.bounty)),
            "the vault is closed"
        );
        assert_eq!(fx.token_balance(&asset.ata(&a.address)), PRIZE);
        assert_eq!(fx.token_balance(&asset.ata(&b.address)), PRIZE);
    }
}
per_kind!(close_after_everybody_is_paid);

fn close_refunds_the_unwon_prize(kind: Kind) {
    let fx = Fx::new();
    let asset = fx.default_asset(kind);
    let made = fx.create(&asset, 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    fx.reveal(&made.bounty, &a, &[]).ok();
    let creator_ata = asset
        .is_token()
        .then(|| fx.token_balance(&asset.ata(&fx.creator.address)));
    let creator_sol = fx.balance(&fx.creator.address);

    // Too early: one prize is unwon and the reveal deadline has not come.
    let sends = fx.chain().sends();
    let early = fx.simple("close", &made.bounty, &fx.creator, &[]);
    early.failed();
    assert_eq!(fx.chain().sends(), sends, "{}", early.transcript());
    assert!(fx.exists(&made.bounty));

    fx.set_unix(reveal_deadline_of(&fx.bounty_data(&made.bounty)));
    let held = fx.balance(&made.bounty);
    let out = fx.simple("close", &made.bounty, &fx.creator, &[]);
    out.ok();
    let fee = fx.fee_of(&out.signatures()[0]);
    assert!(!fx.exists(&made.bounty));
    match asset.mint {
        None => assert_eq!(
            i128::from(fx.balance(&fx.creator.address)) - i128::from(creator_sol),
            i128::from(held) - fee,
            "the creator got the refund and the rent back"
        ),
        Some(_) => assert_eq!(
            fx.token_balance(&asset.ata(&fx.creator.address)),
            creator_ata.unwrap() + PRIZE,
            "the unwon prize came back"
        ),
    }
}
per_kind!(close_refunds_the_unwon_prize);

#[test]
fn close_by_somebody_else_than_the_creator_fails() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 1);
    fx.set_unix(reveal_deadline_of(&fx.bounty_data(&made.bounty)));
    let other = fx.solver("other");
    let out = fx.simple("close", &made.bounty, &other, &[]);
    out.failed();
    assert!(fx.exists(&made.bounty));
}

#[test]
fn recover_rent_closes_a_submission_that_can_no_longer_be_revealed_and_returns_its_rent() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    let sub = submission_pda(&made.bounty, &a.address);
    fx.set_unix(reveal_deadline_of(&fx.bounty_data(&made.bounty)));
    let before = fx.balance(&a.address);
    let mark = fx.mark();
    let out = fx.simple("recover-rent", &made.bounty, &a, &[]);
    out.ok();
    fx.assert_printed_landed(&out, mark);
    assert!(!fx.exists(&sub));
    let fee = fx.fee_of(&out.signatures()[0]);
    assert_eq!(
        i128::from(fx.balance(&a.address)) - i128::from(before),
        i128::from(fx.rent(SUBMISSION_LEN)) - fee
    );
}

#[test]
fn recover_rent_of_a_submission_that_can_still_be_revealed_is_refused_and_sends_nothing() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    let sends = fx.chain().sends();
    let out = fx.simple("recover-rent", &made.bounty, &a, &[]);
    out.failed();
    assert_eq!(fx.chain().sends(), sends, "{}", out.transcript());
    assert!(fx.exists(&submission_pda(&made.bounty, &a.address)));
}

#[test]
fn recover_rent_of_a_submission_that_can_still_be_paid_fails() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    fx.reveal(&made.bounty, &a, &["--no-claim"]).ok();
    // Verified and among the winners: it leaves only through `claim`.
    let out = fx.simple("recover-rent", &made.bounty, &a, &[]);
    out.failed();
    assert!(fx.exists(&submission_pda(&made.bounty, &a.address)));
}

// ---- status and list ----

#[test]
fn status_names_the_phase_as_the_clock_moves() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let data = fx.bounty_data(&made.bounty);
    let (cd, rd) = (commit_deadline_of(&data), reveal_deadline_of(&data));
    assert_eq!(phase(&fx, &made.bounty), "commit");
    fx.set_unix(cd - 1);
    assert_eq!(phase(&fx, &made.bounty), "commit");
    fx.set_unix(cd);
    assert_eq!(phase(&fx, &made.bounty), "gap");
    fx.set_unix(cd + GAP - 1);
    assert_eq!(phase(&fx, &made.bounty), "gap");
    fx.set_unix(cd + GAP);
    assert_eq!(phase(&fx, &made.bounty), "reveal");
    fx.set_unix(rd - 1);
    assert_eq!(phase(&fx, &made.bounty), "reveal");
    fx.set_unix(rd);
    assert_eq!(phase(&fx, &made.bounty), "settlement");
}

#[test]
fn status_shows_the_solvers_side_only_when_asked() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&made.bounty, &a, &file, &[]).ok();
    let want = commitment_hex(&made.bounty, &a.address, &solution(2));

    let plain = fx.status(&made.bounty, &[]);
    plain.ok();
    assert!(
        !plain.says(&want),
        "without a solver the status has none of theirs\n{}",
        plain.transcript()
    );

    let sends = fx.chain().sends();
    let by_address = fx.status(&made.bounty, &["--solver", &a.address.to_string()]);
    by_address.ok();
    assert!(by_address.says(&want), "{}", by_address.transcript());
    let by_key = fx.status(&made.bounty, &["--keypair", &a.file()]);
    by_key.ok();
    assert!(by_key.says(&want), "{}", by_key.transcript());
    assert_eq!(fx.chain().sends(), sends, "a read sends nothing");
}

#[test]
fn status_takes_a_solver_or_a_key_file_not_both() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let a = fx.solver("a");
    fx.status(
        &made.bounty,
        &["--solver", &a.address.to_string(), "--keypair", &a.file()],
    )
    .code(2);
}

#[test]
fn list_prints_a_line_per_bounty_starting_with_its_address() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    let one = fx.create(&asset, 1);
    let two = fx.create(&asset, 2);
    let out = fx.cmd("list", &[]);
    out.ok();
    let lines: Vec<&str> = out
        .stdout
        .lines()
        .filter(|l| !l.trim().is_empty())
        .collect();
    assert_eq!(lines.len(), 2, "{}", out.transcript());
    for made in [&one, &two] {
        let want = made.bounty.to_string();
        assert_eq!(
            lines
                .iter()
                .filter(|l| l
                    .split_whitespace()
                    .next()
                    .is_some_and(|w| w.trim_end_matches(':') == want))
                .count(),
            1,
            "one line starts with {want}\n{}",
            out.transcript()
        );
    }
}

#[test]
fn list_filters_by_creator() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    let mine = fx.create(&asset, 1);
    // A bounty of another creator.
    let other = fx.actor("other", 10 * SOL);
    let (board, k) = (board_text(), other.file());
    let out = fx.cmd(
        "create",
        &[
            "--keypair",
            &k,
            "--board",
            &board,
            "--winners",
            "1",
            "--commit-for",
            "30m",
            "--reveal-for",
            "2h",
            "--prize",
            "0.005",
        ],
    );
    let theirs = fx.create_made(out);
    let out = fx.cmd("list", &["--creator", &other.address.to_string()]);
    out.ok();
    assert!(out.says(&theirs.bounty.to_string()));
    assert!(!out.says(&mine.bounty.to_string()), "{}", out.transcript());
    let out = fx.cmd("list", &["--creator", &fx.creator.address.to_string()]);
    out.ok();
    assert!(out.says(&mine.bounty.to_string()));
    assert!(!out.says(&theirs.bounty.to_string()));
}

#[test]
fn list_filters_by_phase() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    let old = fx.create(&asset, 1);
    let cd = commit_deadline_of(&fx.bounty_data(&old.bounty));
    // In the gap of `old`, when `young` is made.
    fx.set_unix(cd + 30);
    let young = fx.create(&asset, 1);
    let (o, y) = (old.bounty.to_string(), young.bounty.to_string());
    let commit = fx.cmd("list", &["--phase", "commit"]);
    commit.ok();
    assert!(
        commit.says(&y) && !commit.says(&o),
        "{}",
        commit.transcript()
    );
    let gap = fx.cmd("list", &["--phase", "gap"]);
    gap.ok();
    assert!(gap.says(&o) && !gap.says(&y), "{}", gap.transcript());
    fx.set_unix(cd + GAP);
    let reveal = fx.cmd("list", &["--phase", "reveal"]);
    reveal.ok();
    assert!(
        reveal.says(&o) && !reveal.says(&y),
        "{}",
        reveal.transcript()
    );
    fx.set_unix(reveal_deadline_of(&fx.bounty_data(&old.bounty)));
    let settle = fx.cmd("list", &["--phase", "settlement"]);
    settle.ok();
    assert!(
        settle.says(&o) && !settle.says(&y),
        "{}",
        settle.transcript()
    );
}

#[test]
fn list_with_an_unknown_phase_is_a_usage_error() {
    let fx = Fx::new();
    fx.cmd("list", &["--phase", "midnight"]).code(2);
}

#[test]
fn list_and_status_need_no_key_file() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 1);
    let sends = fx.chain().sends();
    fx.cmd("list", &[]).ok();
    fx.status(&made.bounty, &[]).ok();
    assert_eq!(fx.chain().sends(), sends);
}

// ---- prune ----

#[test]
fn prune_keeps_a_solution_that_is_still_needed_and_drops_one_that_is_not() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let (a, b) = (fx.solver("a"), fx.solver("b"));
    fx.commit_both(&made.bounty, &a, &b);
    assert_eq!(solution_entries_in(&fx.store()).len(), 2);
    let st = path_str(&fx.store());
    // Both Submissions are open: their solutions are needed for the reveal.
    fx.cmd("prune", &["--store", &st]).ok();
    assert_eq!(
        solution_entries_in(&fx.store()).len(),
        2,
        "nothing is deleted while it is needed"
    );

    // Once both are paid and the bounty is closed, nothing is needed.
    fx.reveal(&made.bounty, &a, &[]).ok();
    fx.reveal(&made.bounty, &b, &[]).ok();
    fx.simple("close", &made.bounty, &fx.creator, &[]).ok();
    fx.cmd("prune", &["--store", &st]).ok();
    assert!(
        solution_entries_in(&fx.store()).is_empty(),
        "paid and closed: nothing to keep"
    );
}

// ---- the whole bounty by single subcommands ----

fn the_whole_bounty_by_single_commands(kind: Kind) {
    let fx = Fx::new();
    let asset = fx.default_asset(kind);
    let (a, b, late) = (fx.solver("a"), fx.solver("b"), fx.solver("late"));
    let file = fx.solution_file("s.txt", &solution_text());

    let made = fx.create(&asset, 2);
    assert_eq!(phase(&fx, &made.bounty), "commit");
    for who in [&a, &b, &late] {
        fx.commit(&made.bounty, who, &file, &[]).ok();
    }
    assert_eq!(commit_count_of(&fx.bounty_data(&made.bounty)), 3);
    // Every command above was a separate `run`: only the store directory links them.
    assert_eq!(solution_entries_in(&fx.store()).len(), 3);

    fx.reveal(&made.bounty, &a, &[]).ok();
    assert_eq!(phase(&fx, &made.bounty), "reveal");
    fx.reveal(&made.bounty, &b, &["--no-claim"]).ok();
    fx.simple("claim", &made.bounty, &b, &[]).ok();
    assert_eq!(claimed_of(&fx.bounty_data(&made.bounty)), 2);

    // The third solver was too late; its rent comes back.
    fx.simple("recover-rent", &made.bounty, &late, &[]).ok();
    assert!(!fx.exists(&submission_pda(&made.bounty, &late.address)));

    fx.simple("close", &made.bounty, &fx.creator, &[]).ok();
    assert!(!fx.exists(&made.bounty));
    assert!(fx.submissions().is_empty(), "no Submission is left");
    match asset.mint {
        None => {
            // Prize, rent and fee: each winner ends above the 10 SOL they started with.
            for w in [&a, &b] {
                assert!(
                    fx.balance(&w.address) > 10 * SOL - SOL / 100,
                    "{}",
                    fx.balance(&w.address)
                );
            }
        }
        Some(_) => {
            for w in [&a, &b] {
                assert_eq!(fx.token_balance(&asset.ata(&w.address)), PRIZE);
            }
            assert_eq!(fx.token_balance(&asset.ata(&late.address)), 0);
        }
    }
}
per_kind!(the_whole_bounty_by_single_commands);

// ---- create: what it says before it signs ----

#[test]
fn create_prints_its_id_to_standard_error_before_the_first_transaction_is_sent() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    let seen = std::sync::Arc::new(std::sync::Mutex::new(None));
    let (log, live) = (seen.clone(), fx.live_stderr.clone());
    fx.chain().set_rule(move |tx| {
        if let Some(args) = create_args(tx) {
            let mut slot = lock(&log);
            if slot.is_none() {
                *slot = Some((args.id, live.text()));
            }
        }
        Action::Pass
    });
    let made = fx.create_made(fx.create_with(&asset, 2, &[]));
    let (id, stderr_then) = lock(&seen).clone().expect("a create was sent");
    assert_eq!(id, made.id);
    assert!(
        stderr_then.contains(&id.to_string()),
        "the id is on standard error when the first transaction is sent\n--- stderr then\n{stderr_then}"
    );
    assert!(!made.out.stderr.is_empty());
}

#[test]
fn create_says_what_cannot_be_checked_or_undone_before_it_signs() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    let seen = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let (log, live) = (seen.clone(), fx.live_stderr.clone());
    fx.chain().set_rule(move |tx| {
        if create_args(tx).is_some() {
            *lock(&log) = live.text().to_lowercase();
        }
        Action::Pass
    });
    fx.create_with(&asset, 2, &[]).ok();
    let said = lock(&seen).clone();
    assert!(
        said.contains("solv"),
        "that solvability is not checked\n{said}"
    );
    assert!(
        said.contains("cancel"),
        "that a bounty cannot be cancelled\n{said}"
    );
    assert!(
        said.contains("refund") || said.contains("return") || said.contains("reveal deadline"),
        "when unwon prizes can be returned\n{said}"
    );
}

#[test]
fn create_names_a_mints_freeze_and_close_authority_before_it_signs() {
    let fx = Fx::new();
    let freeze = solana_address::Address::new_from_array([0x51; 32]);
    let close = solana_address::Address::new_from_array([0x52; 32]);
    let asset = fx.asset_with_authorities(Kind::T22, Some(freeze), Some(close));
    let seen = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let (log, live) = (seen.clone(), fx.live_stderr.clone());
    fx.chain().set_rule(move |tx| {
        if create_args(tx).is_some() {
            *lock(&log) = live.text();
        }
        Action::Pass
    });
    fx.create_with(&asset, 2, &[]).ok();
    let said = lock(&seen).clone();
    assert!(
        said.contains(&freeze.to_string()),
        "the freeze authority\n{said}"
    );
    assert!(
        said.contains(&close.to_string()),
        "the close authority\n{said}"
    );

    // A mint without them does not name any.
    let fx = Fx::new();
    let plain = fx.default_asset(Kind::Spl);
    let out = fx.create_with(&plain, 2, &[]);
    out.ok();
    assert!(!out.all().contains(&freeze.to_string()));
}

#[test]
fn create_with_the_id_of_a_bounty_that_exists_sends_nothing_and_says_it_landed() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    let made = fx.create(&asset, 2);
    let sends = fx.chain().sends();
    let balance = fx.balance(&fx.creator.address);
    let out = fx.create_with(&asset, 2, &["--id", &made.id.to_string()]);
    out.failed();
    assert_eq!(fx.chain().sends(), sends, "{}", out.transcript());
    assert_eq!(fx.balance(&fx.creator.address), balance);
    assert!(out.says("landed"), "{}", out.transcript());
    assert!(out.all().contains(&made.bounty.to_string()));
    assert_eq!(fx.bounties().len(), 1);
}

// ---- status and list, the new parts ----

#[test]
fn status_lists_the_winners_not_paid_yet_by_address() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let (a, b) = (fx.solver("a"), fx.solver("b"));
    fx.commit_both(&made.bounty, &a, &b);
    let none = fx.status(&made.bounty, &[]);
    none.ok();
    assert!(
        !none.says(&a.address.to_string()) && !none.says(&b.address.to_string()),
        "{}",
        none.transcript()
    );

    fx.reveal(&made.bounty, &a, &["--no-claim"]).ok();
    let one = fx.status(&made.bounty, &[]);
    one.ok();
    assert!(
        one.says(&a.address.to_string()),
        "a won and is not paid\n{}",
        one.transcript()
    );
    assert!(!one.says(&b.address.to_string()));

    fx.simple("claim", &made.bounty, &a, &[]).ok();
    let paid = fx.status(&made.bounty, &[]);
    paid.ok();
    assert!(
        !paid.says(&a.address.to_string()),
        "paid winners are not listed\n{}",
        paid.transcript()
    );
}

#[test]
fn list_filters_by_solver() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    let one = fx.create(&asset, 1);
    let two = fx.create(&asset, 1);
    let a = fx.solver("a");
    let file = fx.solution_file("s.txt", &solution_text());
    fx.commit(&one.bounty, &a, &file, &[]).ok();
    let out = fx.cmd("list", &["--solver", &a.address.to_string()]);
    out.ok();
    assert!(out.says(&one.bounty.to_string()));
    assert!(!out.says(&two.bounty.to_string()), "{}", out.transcript());
    let nobody = fx.cmd("list", &["--solver", &fx.creator.address.to_string()]);
    nobody.ok();
    assert!(!nobody.says(&one.bounty.to_string()) && !nobody.says(&two.bounty.to_string()));
}
