//! Amounts and durations at their limits (spec 7.4, 7.2).

use crate::world::*;

const U64_MAX: u64 = u64::MAX;

fn prize_created(fx: &Fx, asset: &Asset, text: &str, winners: &str) -> u64 {
    let out = fx.create_over(asset, &[("prize", Some(text)), ("winners", Some(winners))]);
    out.ok();
    let made = fx.create_made(out);
    prize_of(&fx.bounty_data(&made.bounty))
}

#[track_caller]
fn assert_prize_refused(fx: &Fx, asset: &Asset, text: &str, winners: &str) {
    let before = fx.chain().sends();
    let out = fx.create_over(asset, &[("prize", Some(text)), ("winners", Some(winners))]);
    out.refused();
    assert_eq!(
        fx.chain().sends(),
        before,
        "`{text}` sent something\n{}",
        out.transcript()
    );
    assert!(fx.bounties().is_empty(), "`{text}` made a bounty");
}

// ---- SOL: nine decimals ----

#[test]
fn sol_amounts_are_converted_exactly() {
    for (text, lamports) in [
        ("1", 1_000_000_000),
        ("0.000000001", 1),
        ("0.5", 500_000_000),
        ("1.5", 1_500_000_000),
        ("0.123456789", 123_456_789),
        ("2.000000001", 2_000_000_001),
        ("0.1", 100_000_000),
        ("0.3", 300_000_000),
        ("12", 12_000_000_000),
    ] {
        let fx = Fx::new();
        let asset = fx.default_asset(Kind::Sol);
        assert_eq!(
            prize_created(&fx, &asset, text, "1"),
            lamports,
            "`{text}` SOL"
        );
    }
}

#[test]
fn a_sol_amount_with_more_than_nine_decimals_is_refused() {
    for text in ["0.0000000001", "1.0000000001", "0.1234567891"] {
        let fx = Fx::new();
        assert_prize_refused(&fx, &fx.default_asset(Kind::Sol), text, "1");
    }
}

#[test]
fn a_sol_amount_of_zero_is_refused() {
    for text in ["0", "0.0", "0.000000000", "00"] {
        let fx = Fx::new();
        assert_prize_refused(&fx, &fx.default_asset(Kind::Sol), text, "1");
    }
}

#[test]
fn signs_exponents_separators_and_spaces_are_refused() {
    for text in [
        "-1", "+1", "-0", "-0.5", "+0.5", "1e3", "1E3", "1e-3", "1e0", "1,000", "1,5", "1_000",
        "1 000", " 1", "1 ", "\t1", "1\n", "0x10", "", " ", "abc", "1.2.3", "..", "NaN", "inf",
        "1/2", "$1", "1sol", "１", "1.５",
    ] {
        let fx = Fx::new();
        assert_prize_refused(&fx, &fx.default_asset(Kind::Sol), text, "1");
    }
}

#[test]
fn a_sol_amount_too_large_for_u64_lamports_is_refused() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    // 2^64 lamports, one more than fits, and a number of digits that no integer holds.
    for text in [
        "18446744073.709551616",
        "18446744074",
        "99999999999999999999999999",
    ] {
        assert_prize_refused(&fx, &asset, text, "1");
    }
}

#[test]
fn a_total_prize_that_overflows_is_refused() {
    let fx = Fx::new();
    let asset = fx.asset(Kind::Spl, 0, U64_MAX);
    // 2^63 times 2 is 2^64.
    assert_prize_refused(&fx, &asset, "9223372036854775808", "2");
}

#[test]
fn a_total_prize_that_is_more_than_the_creator_holds_sends_nothing() {
    let fx = Fx::new();
    let asset = fx.asset(Kind::Spl, 0, 1_000);
    assert_prize_refused(&fx, &asset, "501", "2");
    let ok = fx.create_over(&asset, &[("prize", Some("500")), ("winners", Some("2"))]);
    ok.ok();
}

// ---- tokens: the mint's decimals ----

#[test]
fn a_mint_with_zero_decimals_takes_whole_tokens_only() {
    for kind in [Kind::Spl, Kind::T22] {
        let fx = Fx::new();
        let asset = fx.asset(kind, 0, U64_MAX);
        assert_eq!(prize_created(&fx, &asset, "5", "1"), 5);
        let fx = Fx::new();
        let asset = fx.asset(kind, 0, U64_MAX);
        assert_prize_refused(&fx, &asset, "0.1", "1");
        assert_prize_refused(&fx, &asset, "1.5", "1");
        assert_prize_refused(&fx, &asset, "0", "1");
    }
}

#[test]
fn a_mint_with_nine_decimals_takes_nine_places() {
    for kind in [Kind::Spl, Kind::T22] {
        let fx = Fx::new();
        let asset = fx.asset(kind, 9, U64_MAX);
        assert_eq!(prize_created(&fx, &asset, "0.000000001", "1"), 1);
        let fx = Fx::new();
        let asset = fx.asset(kind, 9, U64_MAX);
        assert_eq!(
            prize_created(&fx, &asset, "1.123456789", "1"),
            1_123_456_789
        );
        let fx = Fx::new();
        let asset = fx.asset(kind, 9, U64_MAX);
        assert_prize_refused(&fx, &asset, "1.0000000001", "1");
    }
}

#[test]
fn a_mint_with_six_decimals_takes_six_places() {
    let fx = Fx::new();
    let asset = fx.asset(Kind::Spl, 6, U64_MAX);
    assert_eq!(prize_created(&fx, &asset, "1.123456", "1"), 1_123_456);
    let fx = Fx::new();
    let asset = fx.asset(Kind::Spl, 6, U64_MAX);
    assert_prize_refused(&fx, &asset, "1.1234567", "1");
}

#[test]
fn the_largest_amount_that_fits_is_exact_and_one_more_is_refused() {
    // 0 decimals: 2^64 - 1 whole tokens.
    let fx = Fx::new();
    let asset = fx.asset(Kind::Spl, 0, U64_MAX);
    assert_eq!(
        prize_created(&fx, &asset, "18446744073709551615", "1"),
        U64_MAX
    );
    assert_eq!(fx.token_balance(&asset.vault(&fx.bounties()[0])), U64_MAX);
    let fx = Fx::new();
    let asset = fx.asset(Kind::Spl, 0, U64_MAX);
    assert_prize_refused(&fx, &asset, "18446744073709551616", "1");

    // 9 decimals: the same number of base units.
    let fx = Fx::new();
    let asset = fx.asset(Kind::T22, 9, U64_MAX);
    assert_eq!(
        prize_created(&fx, &asset, "18446744073.709551615", "1"),
        U64_MAX
    );
    let fx = Fx::new();
    let asset = fx.asset(Kind::T22, 9, U64_MAX);
    assert_prize_refused(&fx, &asset, "18446744073.709551616", "1");
    assert_prize_refused(&fx, &asset, "18446744074", "1");
}

#[test]
fn two_winners_may_take_exactly_u64_max_between_them() {
    let fx = Fx::new();
    let asset = fx.asset(Kind::Spl, 0, U64_MAX - 1);
    assert_eq!(
        prize_created(&fx, &asset, "9223372036854775807", "2"),
        i64::MAX as u64
    );
}

#[test]
fn a_mint_that_is_not_a_mint_is_refused() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Spl);
    for mint in [
        fx.creator.address.to_string(),
        "not-an-address".to_string(),
        Address::new_from_array([3; 32]).to_string(),
    ] {
        let before = fx.chain().sends();
        let out = fx.create_over(&asset, &[("mint", Some(&mint))]);
        out.refused();
        assert_eq!(fx.chain().sends(), before, "{mint}\n{}", out.transcript());
    }
}

use solana_address::Address;

// ---- durations ----

/// The schedule of the bounty a `create` with these durations made, as (commit_for, reveal_for).
fn schedule_of(fx: &Fx, commit_for: &str, reveal_for: &str) -> Option<(i64, i64)> {
    let asset = fx.default_asset(Kind::Sol);
    let out = fx.create_over(
        &asset,
        &[
            ("commit-for", Some(commit_for)),
            ("reveal-for", Some(reveal_for)),
        ],
    );
    if out.code != 0 {
        return None;
    }
    let made = fx.create_made(out);
    let data = fx.bounty_data(&made.bounty);
    let (cd, rd) = (commit_deadline_of(&data), reveal_deadline_of(&data));
    Some((cd - NOW, rd - cd - GAP))
}

#[test]
fn each_unit_means_what_it_says() {
    for (text, seconds) in [
        ("90s", 90),
        ("30m", 1_800),
        ("2h", 7_200),
        ("7d", 604_800),
        ("90m", 5_400),
        ("1d", 86_400),
    ] {
        let fx = Fx::new();
        let (commit_for, _) =
            schedule_of(&fx, text, "2h").unwrap_or_else(|| panic!("`{text}` was refused"));
        assert!(
            (seconds..seconds + 60).contains(&commit_for),
            "commit-for {text}: {commit_for}"
        );
    }
    for (text, seconds) in [
        ("1h", 3_600),
        ("60m", 3_600),
        ("3600s", 3_600),
        ("2h", 7_200),
        ("7d", 604_800),
        ("30d", 2_592_000),
    ] {
        let fx = Fx::new();
        let (_, reveal_for) =
            schedule_of(&fx, "30m", text).unwrap_or_else(|| panic!("`{text}` was refused"));
        assert_eq!(reveal_for, seconds, "reveal-for {text}");
    }
}

#[test]
fn a_commit_window_of_89_seconds_is_refused_and_90_is_accepted() {
    let fx = Fx::new();
    let out = fx.create_over(&fx.default_asset(Kind::Sol), &[("commit-for", Some("89s"))]);
    out.refused();
    assert!(fx.bounties().is_empty());
    assert_eq!(fx.chain().sends(), 0, "{}", out.transcript());
    assert!(schedule_of(&fx, "90s", "2h").is_some());
}

#[test]
fn a_reveal_window_under_an_hour_is_refused() {
    let fx = Fx::new();
    for text in ["59m", "3599s", "1s", "0s"] {
        let out = fx.create_over(&fx.default_asset(Kind::Sol), &[("reveal-for", Some(text))]);
        out.refused();
        assert_eq!(fx.chain().sends(), 0, "`{text}`\n{}", out.transcript());
    }
    assert!(schedule_of(&fx, "30m", "3600s").is_some());
}

#[test]
fn a_schedule_longer_than_a_year_is_refused() {
    let fx = Fx::new();
    for (c, r) in [("400d", "2h"), ("30m", "400d"), ("200d", "200d")] {
        let out = fx.create_over(
            &fx.default_asset(Kind::Sol),
            &[("commit-for", Some(c)), ("reveal-for", Some(r))],
        );
        out.refused();
        assert_eq!(fx.chain().sends(), 0, "{c} {r}\n{}", out.transcript());
    }
}

#[test]
fn durations_without_a_unit_or_with_a_bad_one_are_refused() {
    for text in [
        "90", "s", "m", "h", "d", "", " ", "-90s", "+90s", "90 s", " 90s", "90s ", "90x", "90ms",
        "1.5h", "0.5m", "1e3s", "1,5h", "0x5ah", "ninety", "90ss", "1h30m", "１h",
    ] {
        let fx = Fx::new();
        let out = fx.create_over(&fx.default_asset(Kind::Sol), &[("commit-for", Some(text))]);
        out.refused();
        assert_eq!(fx.chain().sends(), 0, "`{text}`\n{}", out.transcript());
        let out = fx.create_over(&fx.default_asset(Kind::Sol), &[("reveal-for", Some(text))]);
        out.refused();
        assert_eq!(fx.chain().sends(), 0, "`{text}`\n{}", out.transcript());
    }
}

#[test]
fn a_duration_that_overflows_is_refused_and_does_not_wrap() {
    for text in [
        "18446744073709551615s",
        "18446744073709551616s",
        "18446744073709551615d",
        "9223372036854775807s",
        "9223372036854775807d",
        "99999999999999999999999d",
        "106751991167301d",
    ] {
        for opt in ["commit-for", "reveal-for"] {
            let fx = Fx::new();
            let out = fx.create_over(&fx.default_asset(Kind::Sol), &[(opt, Some(text))]);
            out.refused();
            assert_eq!(fx.chain().sends(), 0, "{opt}={text}\n{}", out.transcript());
        }
    }
}
