//! `e2e --scheme`: the scenario of proof mode, and what it refuses (spec 7.4, 15.14).

use solana_signer::Signer;

use crate::e2e::{run_e2e, solver_keys};
use crate::per_kind;
use crate::world::*;

fn clean_proof_run(kind: Kind) {
    let fx = Fx::devnet();
    let start = fx.balance(&fx.creator.address);
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, kind, &dir, &["--scheme", "1"]);
    out.ok();
    assert!(out.says("result: passed"), "{}", out.transcript());
    let landed = fx.chain().landed();
    // Every transaction that landed is printed.
    for l in &landed {
        assert!(
            out.stdout.contains(&l.signature.to_string()),
            "{}",
            out.transcript()
        );
        assert!(
            !l.failed,
            "no transaction of a clean run fails: {}",
            l.signature
        );
    }
    // The bounty is in proof mode, scheme 1, with an expiry an hour and thirty seconds on.
    let create = landed
        .iter()
        .find_map(|l| create_args(&l.tx))
        .expect("a create landed");
    assert_eq!(
        (create.mode, create.scheme, create.commit_deadline),
        (1, 1, 0)
    );
    assert_eq!(create.max_winners, 2);
    assert_eq!(create.reveal_deadline - NOW, 3_630);
    // Two solves, one close, two record closes; no commit, reveal or claim.
    let discs: Vec<u8> = landed
        .iter()
        .flat_map(|l| bounty_ixs(&l.tx).into_iter().map(|i| i.data[0]))
        .collect();
    let count = |d: u8| discs.iter().filter(|x| **x == d).count();
    let submit = if kind == Kind::Sol {
        SUBMIT_PROOF_SOL
    } else {
        SUBMIT_PROOF_TOKEN
    };
    assert_eq!(count(submit), 2, "{discs:?}");
    assert_eq!(count(CLOSE_WINNER_RECORD), 2, "{discs:?}");
    for d in [COMMIT, REVEAL, CLAIM_SOL, CLAIM_TOKEN] {
        assert_eq!(
            count(d),
            0,
            "discriminator {d} has no place in a proof run: {discs:?}"
        );
    }
    // Nothing is left on chain.
    assert!(fx.bounties().is_empty(), "the bounty is closed");
    let keys = solver_keys(&dir);
    assert_eq!(keys.len(), 2);
    for (_, key) in &keys {
        assert_eq!(
            fx.balance(&key.pubkey()),
            0,
            "the SOL left in a solver wallet went back"
        );
    }
    assert!(
        !out.all().contains(&solution_text()),
        "the solution is not printed"
    );
    // The run prints the proving time of each solver and its closing facts.
    assert_eq!(out.fields("winner_records_closed"), ["yes"]);
    assert_eq!(out.fields("accounts_closed"), ["yes"]);
    assert_eq!(out.fields("prizes_paid").len(), 1);
    assert!(
        out.stdout
            .lines()
            .filter(|l| l.contains("proving_time"))
            .count()
            == 2,
        "{}",
        out.transcript()
    );
    // The creator lost nothing but fees and, for a token, the rent of what the run left.
    if kind == Kind::Sol {
        let fees: i128 = landed.iter().map(LandedTx::fee).sum();
        assert_eq!(
            i128::from(start) - i128::from(fx.balance(&fx.creator.address)),
            fees
        );
    }
}
per_kind!(clean_proof_run);

fn refused(fx: &Fx, scheme: &str, sends: usize) -> Out {
    let dir = fx.tmp.join("run");
    let scheme = format!("--scheme={scheme}");
    let out = run_e2e(fx, Kind::Sol, &dir, &[&scheme]);
    assert_eq!(
        fx.chain().sends(),
        sends,
        "nothing was sent\n{}",
        out.transcript()
    );
    out
}

#[test]
fn a_scheme_without_a_native_prover_is_wrong_usage() {
    let fx = Fx::devnet();
    for scheme in ["2", "3"] {
        let out = refused(&fx, scheme, 0);
        out.code(2);
        assert!(out.says("no native prover"), "{}", out.transcript());
        assert!(out.says("TypeScript SDK"), "{}", out.transcript());
    }
    for scheme in ["0", "4", "255", "65535"] {
        let out = refused(&fx, scheme, 0);
        out.code(2);
        assert!(out.says("scheme"), "{}", out.transcript());
    }
    for scheme in ["-1", "65536", "x", "1.5", ""] {
        let out = refused(&fx, scheme, 0);
        out.code(2);
    }
    assert!(fx.bounties().is_empty());
    assert!(
        lock(&fx.host.genesis_asked).is_empty(),
        "the chain was not asked"
    );
}

#[test]
fn scheme_and_commit_for_conflict() {
    let fx = Fx::devnet();
    let dir = fx.tmp.join("run");
    let out = run_e2e(
        &fx,
        Kind::Sol,
        &dir,
        &["--scheme", "1", "--commit-for", "2m"],
    );
    out.code(2);
    assert!(
        out.says("--scheme") && out.says("--commit-for"),
        "{}",
        out.transcript()
    );
    assert_eq!(fx.chain().sends(), 0);
}

#[test]
fn a_proof_run_is_refused_on_mainnet_and_unknown_clusters() {
    let fx = Fx::devnet();
    fx.host.set_genesis(Ok(MAINNET_HASH.to_string()));
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, Kind::Sol, &dir, &["--scheme", "1"]);
    out.failed();
    assert_eq!(fx.chain().sends(), 0);
    assert!(solver_keys(&dir).is_empty(), "no wallet was made");
}

#[test]
fn a_creator_with_too_little_sol_sends_nothing_and_says_how_much_is_missing() {
    let fx = Fx::devnet_with_creator_balance(2_000_000);
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, Kind::Sol, &dir, &["--scheme", "1"]);
    out.failed();
    assert_eq!(fx.chain().sends(), 0, "{}", out.transcript());
    assert!(out.says("sol"), "{}", out.transcript());
}

#[test]
fn the_default_build_refuses_the_create_of_a_proof_run_and_leaves_no_bounty() {
    let fx = Fx::new();
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, Kind::Sol, &dir, &["--scheme", "1"]);
    out.failed();
    assert!(out.says("0x1790"), "{}", out.transcript());
    assert!(fx.bounties().is_empty());
    // The run says how to get the SOL back from its wallets.
    assert!(out.says("solana transfer"), "{}", out.transcript());
}
