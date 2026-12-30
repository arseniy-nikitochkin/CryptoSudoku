//! Spec 7.4 "Creating": before it signs, `create` prints the whole deposit, the prize times the
//! number of winners, with its unit; the figure is what the creator deposits; a create that is
//! refused prints no figure.

use std::sync::{Arc, Mutex};

use crate::world::*;

/// What standard error held when the create was sent, which is when it was signed.
fn said_when_signed(fx: &Fx) -> Arc<Mutex<Option<String>>> {
    let seen = Arc::new(Mutex::new(None));
    let (log, live) = (seen.clone(), fx.live_stderr.clone());
    fx.chain().set_rule(move |tx| {
        if create_args(tx).is_some() {
            lock(&log).get_or_insert_with(|| live.text());
        }
        Action::Pass
    });
    seen
}

/// The text after `deposit: ` on the line that has it, and that line alone.
fn deposit_line(text: &str) -> Option<String> {
    let lines: Vec<&str> = text
        .lines()
        .filter_map(|l| l.trim().strip_prefix("deposit:"))
        .collect();
    assert!(lines.len() <= 1, "one deposit line\n{text}");
    lines.first().map(|l| l.trim().to_string())
}

/// `4.5 tokens` as (4_500_000, "tokens") with 6 decimals.
fn parse_shown(shown: &str, decimals: u8) -> (u64, String) {
    let (number, unit) = shown.split_once(' ').expect("an amount and its unit");
    let (whole, fraction) = number.split_once('.').unwrap_or((number, ""));
    assert!(fraction.len() <= usize::from(decimals), "{shown}");
    let padded = format!("{fraction:0<width$}", width = usize::from(decimals));
    let base = format!("{whole}{padded}").parse::<u64>().expect("a number");
    (base, unit.to_string())
}

#[test]
fn create_prints_the_whole_deposit_in_sol_before_it_signs_and_it_is_what_leaves_the_creator() {
    for (prize, winners, want) in [
        ("0.0015", 3u32, "0.0045 SOL"),
        ("0.001", 1, "0.001 SOL"),
        ("0.000000001", 32, "0.000000032 SOL"),
        ("2", 5, "10 SOL"),
    ] {
        let fx = Fx::new();
        let asset = fx.default_asset(Kind::Sol);
        let seen = said_when_signed(&fx);
        let before = fx.balance(&fx.creator.address);
        let out = fx.create_over(
            &asset,
            &[
                ("prize", Some(prize)),
                ("winners", Some(&winners.to_string())),
            ],
        );
        out.ok();
        let when_signed = lock(&seen).clone().expect("a create was sent");
        let shown = deposit_line(&when_signed).unwrap_or_else(|| {
            panic!("the deposit is said before the create is signed\n{when_signed}")
        });
        assert_eq!(shown, want, "{prize} x {winners}");
        // It is the whole deposit, with its unit, and not the prize of one winner.
        let (base, unit) = parse_shown(&shown, 9);
        assert_eq!(unit, "SOL");
        // What left the creator: the deposit, the Bounty's rent and the fee.
        let landed = fx.chain().landed();
        let create = landed
            .iter()
            .find(|l| create_args(&l.tx).is_some())
            .expect("the create landed");
        let spent = i128::from(before) - i128::from(fx.balance(&fx.creator.address));
        assert_eq!(
            spent,
            i128::from(base) + i128::from(fx.rent(BOUNTY_LEN)) + create.fee(),
            "the figure is what the creator deposits ({prize} x {winners})"
        );
        let bounty = fx.bounties()[0];
        assert_eq!(
            i128::from(fx.balance(&bounty)),
            i128::from(base) + i128::from(fx.rent(BOUNTY_LEN)),
            "and what the bounty holds on top of its rent"
        );
    }
}

fn token_deposit(kind: Kind, decimals: u8, prize: &str, winners: u32, want: &str) {
    let fx = Fx::new();
    let asset = fx.asset(kind, decimals, 1_000_000_000_000);
    let seen = said_when_signed(&fx);
    let before = fx.token_balance(&asset.ata(&fx.creator.address));
    let out = fx.create_over(
        &asset,
        &[
            ("prize", Some(prize)),
            ("winners", Some(&winners.to_string())),
        ],
    );
    out.ok();
    let when_signed = lock(&seen).clone().expect("a create was sent");
    let shown = deposit_line(&when_signed).unwrap_or_else(|| {
        panic!("the deposit is said before the create is signed\n{when_signed}")
    });
    assert_eq!(shown, want, "{prize} x {winners} with {decimals} decimals");
    let (base, _) = parse_shown(&shown, decimals);
    let after = fx.token_balance(&asset.ata(&fx.creator.address));
    assert_eq!(
        before - after,
        base,
        "the figure is the tokens that left the creator"
    );
    let bounty = fx.bounties()[0];
    assert_eq!(
        fx.token_balance(&asset.vault(&bounty)),
        base,
        "and the vault holds it"
    );
}

#[test]
fn create_prints_the_whole_deposit_of_a_token_with_its_unit_before_it_signs() {
    for kind in [Kind::Spl, Kind::T22] {
        token_deposit(kind, 6, "1.5", 3, "4.5 tokens");
        token_deposit(kind, 6, "1", 1, "1 token");
        token_deposit(kind, 6, "0.000001", 32, "0.000032 tokens");
        token_deposit(kind, 0, "7", 3, "21 tokens");
        token_deposit(kind, 9, "0.25", 4, "1 token");
    }
}

#[test]
fn a_create_that_is_refused_prints_no_deposit() {
    // More than a u64 holds once the prize is counted for every winner: SOL and a token.
    let fx = Fx::new();
    let sol = fx.default_asset(Kind::Sol);
    let token = fx.asset(Kind::Spl, 0, 1_000);
    for (asset, prize) in [
        (&sol, "18446744073.709551615"),
        (&token, "18446744073709551615"),
    ] {
        let sends = fx.chain().sends();
        let out = fx.create_over(asset, &[("prize", Some(prize)), ("winners", Some("2"))]);
        out.refused();
        assert_eq!(
            fx.chain().sends(),
            sends,
            "nothing was sent\n{}",
            out.transcript()
        );
        assert!(
            deposit_line(&out.stderr).is_none() && deposit_line(&out.stdout).is_none(),
            "no figure for a create that is refused\n{}",
            out.transcript()
        );
    }
    // Winners the program does not allow.
    for winners in ["0", "33"] {
        let sends = fx.chain().sends();
        let out = fx.create_over(&sol, &[("winners", Some(winners))]);
        out.refused();
        assert_eq!(
            fx.chain().sends(),
            sends,
            "nothing was sent\n{}",
            out.transcript()
        );
        assert!(
            deposit_line(&out.stderr).is_none() && deposit_line(&out.stdout).is_none(),
            "no figure for {winners} winners\n{}",
            out.transcript()
        );
    }
    // A prize the asset has no unit for, and one of nothing.
    for prize in ["0.0000000001", "0"] {
        let out = fx.create_over(&sol, &[("prize", Some(prize))]);
        out.refused();
        assert!(
            deposit_line(&out.stderr).is_none() && deposit_line(&out.stdout).is_none(),
            "{}",
            out.transcript()
        );
    }
    assert!(fx.bounties().is_empty());
}

#[test]
fn a_create_the_chain_refuses_after_the_figure_was_shown_leaves_the_creator_whole() {
    // The creator holds too little: the figure was right, and nothing leaves the account.
    let fx = Fx::with_creator_balance(1_000_000);
    let asset = fx.default_asset(Kind::Sol);
    let before = fx.balance(&fx.creator.address);
    let out = fx.create_over(&asset, &[("prize", Some("0.5")), ("winners", Some("2"))]);
    out.refused();
    // The figure was printed before anything was signed, and it was the right one.
    let shown = deposit_line(&out.stderr)
        .unwrap_or_else(|| panic!("a deposit line is printed\n{}", out.transcript()));
    assert_eq!(shown, "1 SOL", "{}", out.transcript());
    assert!(
        out.stderr.find("deposit:").expect("the line")
            < out.stderr.find("signed ").expect("signed"),
        "{}",
        out.transcript()
    );
    // Nothing was deposited: at most a fee left the account.
    assert!(before - fx.balance(&fx.creator.address) < 100_000);
    assert!(fx.bounties().is_empty());
}
