//! Spec 7.2 "Priority fee".

use solana_address::Address;
use sudoku_bounty_sdk::*;

use crate::chain::*;
use crate::env::*;
use crate::world::*;

const HUGE: u64 = 1_000_000_000_000;

/// A hundred recent fees whose 75th percentile is 20,000: 70 at 10,000, 10 at 20,000 and 20 at
/// 5,000,000, in a scrambled order. The median is 10,000 and the maximum 5,000,000, so no other
/// percentile gives the same answer, and neighbouring ranks of the 75th agree.
fn mixed_fees() -> Vec<u64> {
    let mut fees = Vec::new();
    fees.extend(std::iter::repeat_n(10_000u64, 70));
    fees.extend(std::iter::repeat_n(20_000u64, 10));
    fees.extend(std::iter::repeat_n(5_000_000u64, 20));
    let mut keyed: Vec<(usize, u64)> = fees
        .into_iter()
        .enumerate()
        .map(|(i, f)| ((i * 37) % 101, f))
        .collect();
    keyed.sort_by_key(|(k, _)| *k);
    keyed.into_iter().map(|(_, f)| f).collect()
}

fn first_price(env: &Env) -> u64 {
    env.world.sent()[0].parsed.price
}

fn set_fees(env: &Env, fees: Vec<u64>) {
    env.world.knobs(|k| k.fees = fees);
}

fn default_sol_cap(prize: u64) -> u64 {
    (prize / 100).clamp(5_000, 10_000_000)
}

/// Whether the price is the highest one whose priority fee stays within `cap` lamports.
fn at_cap(tx: &SentTx, cap: u64) -> bool {
    let limit = u128::from(tx.parsed.limit.unwrap_or(0));
    let price = u128::from(tx.parsed.price);
    let budget = u128::from(cap) * 1_000_000;
    price * limit <= budget && (price + 1) * limit > budget
}

fn claim_env(prize: u64) -> Env {
    Env::with(Opts {
        commit_in: -4_000,
        winners: vec![0],
        submission: Some((0, true)),
        stored: false,
        prize,
        ..Opts::default()
    })
}

fn token_claim_env(prize: u64) -> Env {
    let env = claim_env(prize);
    let mint = Address::new_unique();
    let vault = associated_token_address(&env.bounty, &mint);
    let mut spec = env.spec.clone();
    spec.asset = 1;
    spec.mint = mint;
    spec.vault = vault;
    env.world.put_bounty(&spec);
    env.world
        .set_account(mint, TOKEN_PROGRAM, 1_461_600, mint_bytes());
    env.world.set_account(
        vault,
        TOKEN_PROGRAM,
        2_039_280,
        token_account_bytes(&mint, &env.bounty, prize * 2),
    );
    let ata = associated_token_address(&env.solver.address(), &mint);
    env.world.set_account(
        ata,
        TOKEN_PROGRAM,
        2_039_280,
        token_account_bytes(&mint, &env.solver.address(), 0),
    );
    env
}

// ------------------------------------------------------------------------ the starting price

#[test]
fn the_price_starts_ten_percent_above_the_75th_percentile_of_the_recent_fees() {
    let env = Env::commit_phase();
    set_fees(&env, mixed_fees());
    let client = env.client();
    env.ok(env.commit(&client, &SOLUTION_A));
    assert_eq!(first_price(&env), 22_000);
}

#[test]
fn the_price_is_at_least_one_thousand_micro_lamports() {
    for (fees, expected) in [
        (vec![], 1_000),
        (vec![0; 100], 1_000),
        (vec![100; 100], 1_000),
        (vec![900; 100], 1_000),
        (vec![910; 100], 1_001),
        (vec![1_000; 100], 1_100),
        (vec![5_000; 100], 5_500),
    ] {
        let env = Env::commit_phase();
        set_fees(&env, fees.clone());
        let client = env.client();
        env.ok(env.commit(&client, &SOLUTION_A));
        assert_eq!(first_price(&env), expected, "fees {:?}...", fees.first());
    }
}

#[test]
fn the_fees_asked_for_are_those_of_the_bounty_account() {
    let env = Env::commit_phase();
    let client = env.client();
    env.ok(env.commit(&client, &SOLUTION_A));
    let queries = env.world.fee_queries();
    assert!(!queries.is_empty());
    assert!(
        queries.iter().all(|q| q.contains(&env.bounty)),
        "a query that does not name the Bounty account: {queries:?}"
    );
}

#[test]
fn a_create_asks_for_the_fees_of_the_bounty_it_creates() {
    let run = Limited::Create.setup();
    run.env.ok(run.go(ActionOptions::default()));
    assert!(run
        .env
        .world
        .fee_queries()
        .iter()
        .all(|q| q.contains(&run.env.bounty)));
}

#[test]
fn a_failed_read_of_the_fees_is_repeated() {
    let env = Env::commit_phase();
    env.world
        .fail(&[Method::GetRecentFees], 3, Fail::Error(unavailable()));
    let client = env.client();
    let result = env.commit(&client, &SOLUTION_A);
    assert!(result.is_ok(), "{result:?}");
}

// -------------------------------------------------------------------------------- doubling

#[test]
fn the_price_doubles_with_each_new_signature() {
    let run = Limited::Claim.setup();
    let env = &run.env;
    set_fees(env, vec![5_000; 100]);
    env.world.drop_everything();
    let recorder = Recorder::new();
    let error = env.err(run.go(recorder.options()));
    assert!(matches!(error, Error::TransactionFailed(_)), "{error:?}");
    let prices: Vec<u64> = env
        .world
        .signatures()
        .iter()
        .map(|s| env.world.sends_of(s)[0].parsed.price)
        .collect();
    assert_eq!(prices, vec![5_500, 11_000, 22_000]);
    for p in recorder.all() {
        if let Progress::Signed { capped, .. } = p {
            assert!(!capped, "no cap binds here");
        }
    }
}

#[test]
fn doubling_stops_at_the_cap_and_every_later_version_is_sent_at_the_cap() {
    let run = Limited::Claim.setup();
    let env = &run.env;
    set_fees(env, vec![HUGE; 100]);
    env.world.drop_everything();
    let recorder = Recorder::new();
    let options = ActionOptions {
        max_priority_fee_lamports: Some(777),
        ..recorder.options()
    };
    env.err(run.go(options));
    let sends: Vec<SentTx> = env
        .world
        .signatures()
        .iter()
        .map(|s| env.world.sends_of(s)[0].clone())
        .collect();
    assert_eq!(sends.len(), 3);
    for (i, tx) in sends.iter().enumerate() {
        assert!(
            at_cap(tx, 777),
            "signature {i}: price {} limit {:?}",
            tx.parsed.price,
            tx.parsed.limit
        );
    }
    let capped: Vec<bool> = recorder
        .all()
        .iter()
        .filter_map(|p| match p {
            Progress::Signed { capped, .. } => Some(*capped),
            _ => None,
        })
        .collect();
    assert_eq!(capped, vec![true, true, true]);
}

// ----------------------------------------------------------------------------- the default caps

#[test]
fn the_default_cap_on_a_sol_bounty_follows_the_prize_between_5_000_and_10_000_000() {
    for prize in [
        100,
        499_999,
        500_000,
        500_100,
        1_000_000,
        999_999_999,
        10u64.pow(12),
    ] {
        let env = claim_env(prize);
        set_fees(&env, vec![HUGE; 100]);
        let client = env.client();
        env.ok(env.claim(&client));
        let tx = env.world.sent()[0].clone();
        assert!(
            at_cap(&tx, default_sol_cap(prize)),
            "prize {prize}: expected the cap {}, price {} limit {:?}",
            default_sol_cap(prize),
            tx.parsed.price,
            tx.parsed.limit
        );
    }
}

#[test]
fn the_default_cap_on_a_token_bounty_is_10_000_000_lamports() {
    // A prize of 1,000 base units would give 5,000 by the SOL formula.
    let env = token_claim_env(1_000);
    set_fees(&env, vec![HUGE; 100]);
    let client = env.client();
    env.ok(env.claim(&client));
    let tx = env.world.sent()[0].clone();
    assert_eq!(tx.parsed.discriminators(), vec![5], "a token claim");
    assert!(
        at_cap(&tx, 10_000_000),
        "price {} limit {:?}",
        tx.parsed.price,
        tx.parsed.limit
    );
}

#[test]
fn the_default_cap_of_recover_rent_is_a_tenth_of_the_returned_rent() {
    let env = Env::recover_phase();
    set_fees(&env, vec![HUGE; 100]);
    let client = env.client();
    env.ok(env.recover(&client));
    let tx = env.world.sent()[0].clone();
    // The Submission holds 1,500,000 lamports.
    assert!(
        at_cap(&tx, 150_000),
        "price {} limit {:?}",
        tx.parsed.price,
        tx.parsed.limit
    );
}

#[test]
fn a_caller_can_set_another_cap_above_or_below_the_default() {
    for cap in [777, 50_000_000] {
        let env = claim_env(1_000_000);
        set_fees(&env, vec![HUGE; 100]);
        let client = env.client();
        env.ok(env.claim_with(
            &client,
            ActionOptions {
                max_priority_fee_lamports: Some(cap),
                ..ActionOptions::default()
            },
        ));
        let tx = env.world.sent()[0].clone();
        assert!(
            at_cap(&tx, cap),
            "cap {cap}: price {} limit {:?}",
            tx.parsed.price,
            tx.parsed.limit
        );
    }
}

#[test]
fn a_price_exactly_at_the_cap_is_kept_and_one_a_lamport_above_is_lowered() {
    // Learn the price and the limit of an unconstrained claim.
    let env = claim_env(1_000_000);
    set_fees(&env, vec![100_000; 100]);
    let client = env.client();
    env.ok(env.claim(&client));
    let free = env.world.sent()[0].clone();
    let total = free.parsed.priority_fee();
    assert!(total > 1, "the fee is too small to test the cap: {total}");

    for (cap, kept) in [(total, true), (total - 1, false)] {
        let env = claim_env(1_000_000);
        set_fees(&env, vec![100_000; 100]);
        let client = env.client();
        env.ok(env.claim_with(
            &client,
            ActionOptions {
                max_priority_fee_lamports: Some(cap),
                ..ActionOptions::default()
            },
        ));
        let tx = env.world.sent()[0].clone();
        assert_eq!(tx.parsed.limit, free.parsed.limit);
        if kept {
            assert_eq!(
                tx.parsed.price, free.parsed.price,
                "a price at the cap was lowered"
            );
        } else {
            assert!(
                tx.parsed.price < free.parsed.price,
                "a price above the cap was kept"
            );
            assert!(at_cap(&tx, cap));
        }
    }
}

#[test]
fn the_cap_is_on_the_priority_fee_and_the_reported_fee_is_what_the_transaction_pays() {
    let env = claim_env(1_000_000);
    set_fees(&env, vec![HUGE; 100]);
    let client = env.client();
    let result = env.ok(env.claim(&client));
    let tx = env.world.sent()[0].clone();
    let priority = tx.parsed.priority_fee();
    let reported = result.transaction.fee_lamports;
    // One signature: the base fee is 5,000 lamports. Rounding of the priority fee: one lamport.
    assert!(
        reported >= BASE_FEE + priority.saturating_sub(1) && reported <= BASE_FEE + priority + 1,
        "reported {reported}, base {BASE_FEE} plus priority {priority}"
    );
    assert!(priority <= default_sol_cap(1_000_000));
}

#[test]
fn a_crowded_bounty_account_is_paid_up_to_the_cap_and_no_more_until_the_deadline() {
    // Row 20 of the threat model: fees on the Bounty account are enormous and the node drops every
    // version. The price rises by doubling to the cap and stays there.
    let env = Env::with(Opts {
        commit_in: 400,
        ..Opts::default()
    });
    set_fees(&env, vec![200_000; 100]);
    env.world.drop_everything();
    let client = env.client();
    env.err(env.commit(&client, &SOLUTION_A));
    let sends: Vec<SentTx> = env
        .world
        .signatures()
        .iter()
        .map(|s| env.world.sends_of(s)[0].clone())
        .collect();
    assert!(sends.len() > 3);
    let cap = default_sol_cap(1_000_000);
    for tx in &sends {
        assert!(
            tx.parsed.priority_fee() <= cap,
            "{} over the cap {cap}",
            tx.parsed.priority_fee()
        );
    }
    let prices: Vec<u64> = sends.iter().map(|t| t.parsed.price).collect();
    assert!(prices.windows(2).all(|w| w[1] >= w[0]), "{prices:?}");
    assert!(at_cap(sends.last().expect("a send"), cap), "{prices:?}");
}
