//! Spec 7.3 "Wallet": a `Signer` returns only a signature, so the SDK checks every signature
//! against the message it built; with a separate fee payer the wallet signs first and alone.

use sudoku_bounty_sdk::*;

use crate::chain::*;
use crate::env::*;

fn signing_failed(env: &Env, error: Error) -> String {
    match error {
        Error::SigningFailed(message) => message,
        other => env.fail(format!("expected SigningFailed, got {other:?}")),
    }
}

fn asked(env: &Env, who: &str) -> usize {
    env.world
        .log()
        .iter()
        .filter(|l| l.contains(&format!("{who} signs")) || l.contains(&format!("{who} refuses")))
        .count()
}

#[test]
fn a_wallet_that_refuses_ends_the_call_and_nothing_is_sent() {
    let env = Env::commit_phase();
    env.solver.set_mode(SignMode::Refuse);
    let client = env.client();
    let message = signing_failed(&env, env.err(env.commit(&client, &SOLUTION_A)));
    assert!(!message.is_empty());
    assert!(env.world.sent().is_empty());
}

#[test]
fn a_wallet_that_signs_other_bytes_is_caught_before_anything_is_sent() {
    for action in [
        Limited::Claim,
        Limited::Close,
        Limited::RecoverRent,
        Limited::Create,
    ] {
        let run = action.setup();
        let env = &run.env;
        env.solver.set_mode(SignMode::WrongBytes);
        env.creator.set_mode(SignMode::WrongBytes);
        let error = env.err(run.go(ActionOptions::default()));
        signing_failed(env, error);
        assert!(
            env.world.sent().is_empty(),
            "{action:?} sent a transaction with a bad signature"
        );
    }
}

#[test]
fn a_separate_fee_payer_pays_and_is_asked_only_after_the_wallet_signed() {
    let env = Env::commit_phase();
    let client = env
        .builder()
        .fee_payer(env.payer.clone())
        .build()
        .expect("client");
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    let sent = env.world.sent()[0].clone();
    assert_eq!(sent.parsed.fee_payer, env.payer.address());
    assert_eq!(
        sent.parsed.signers,
        vec![env.payer.address(), env.solver.address()],
        "the payer first, then the wallet"
    );
    let log = env.world.log();
    let wallet = log
        .iter()
        .position(|l| l.contains("solver signs"))
        .expect("wallet signed");
    let payer = log
        .iter()
        .position(|l| l.contains("payer signs"))
        .expect("payer signed");
    assert!(
        wallet < payer,
        "the fee payer was asked before the wallet had signed"
    );
    assert_eq!(asked(&env, "solver"), 1);
    assert_eq!(asked(&env, "payer"), 1);
    // Two signatures, two base fees.
    let priority = sent.parsed.priority_fee();
    let fee = result.transaction.expect("landed").fee_lamports;
    assert!(
        (2 * BASE_FEE + priority.saturating_sub(1)..=2 * BASE_FEE + priority + 1).contains(&fee),
        "fee {fee}, priority {priority}"
    );
}

#[test]
fn a_wrong_wallet_signature_means_the_fee_payer_is_never_asked() {
    for mode in [SignMode::WrongBytes, SignMode::Refuse] {
        let env = Env::commit_phase();
        env.solver.set_mode(mode);
        let client = env
            .builder()
            .fee_payer(env.payer.clone())
            .build()
            .expect("client");
        signing_failed(&env, env.err(env.commit(&client, &SOLUTION_A)));
        assert_eq!(asked(&env, "payer"), 0, "{mode:?}: the fee payer was asked");
        assert!(env.world.sent().is_empty());
    }
}

#[test]
fn a_wrong_fee_payer_signature_sends_nothing() {
    for mode in [SignMode::WrongBytes, SignMode::Refuse] {
        let env = Env::commit_phase();
        env.payer.set_mode(mode);
        let client = env
            .builder()
            .fee_payer(env.payer.clone())
            .build()
            .expect("client");
        signing_failed(&env, env.err(env.commit(&client, &SOLUTION_A)));
        assert_eq!(asked(&env, "solver"), 1, "{mode:?}: the wallet signs first");
        assert!(env.world.sent().is_empty());
    }
}

#[test]
fn with_both_failing_the_wallet_fails_first_and_the_fee_payer_is_not_asked() {
    let env = Env::commit_phase();
    env.solver.set_mode(SignMode::Refuse);
    env.payer.set_mode(SignMode::Refuse);
    let client = env
        .builder()
        .fee_payer(env.payer.clone())
        .build()
        .expect("client");
    signing_failed(&env, env.err(env.commit(&client, &SOLUTION_A)));
    assert_eq!(asked(&env, "solver"), 1);
    assert_eq!(asked(&env, "payer"), 0);
    assert!(env.world.sent().is_empty());
}

#[test]
fn a_wallet_with_no_address_ends_the_call_and_nothing_is_signed_or_sent() {
    let env = Env::commit_phase();
    env.solver.set_mode(SignMode::NoAddress);
    match env.builder().build() {
        // Refusing at once is as good.
        Err(_) => {}
        Ok(client) => {
            let error = env.err(env.commit(&client, &SOLUTION_A));
            assert!(
                matches!(error, Error::SigningFailed(_) | Error::WalletRequired),
                "{error:?}"
            );
        }
    }
    assert_eq!(
        asked(&env, "solver"),
        0,
        "a wallet without an address was asked to sign"
    );
    assert!(env.world.sent().is_empty());
}

#[test]
fn a_client_without_a_wallet_reads_but_does_not_act_and_a_fee_payer_does_not_stand_in() {
    let env = Env::commit_phase();
    let bare = SudokuBountyClient::builder()
        .transport(env.world.transport())
        .scheduler(env.world.scheduler())
        .build()
        .expect("a client with no wallet");
    let bounty = env.bounty;
    let status = env.run(&bare, move |c| c.status(&bounty));
    let status = env.ok(status);
    assert_eq!(status.account.address, env.bounty);
    assert!(status.solver.is_none());

    let error = env.err(env.commit(&bare, &SOLUTION_A));
    assert!(matches!(error, Error::WalletRequired), "{error:?}");

    let paid = SudokuBountyClient::builder()
        .transport(env.world.transport())
        .scheduler(env.world.scheduler())
        .fee_payer(env.payer.clone())
        .build()
        .expect("a client with a fee payer only");
    let error = env.err(env.commit(&paid, &SOLUTION_A));
    assert!(matches!(error, Error::WalletRequired), "{error:?}");
    assert!(env.world.sent().is_empty());
}

#[test]
fn a_claim_for_another_solver_is_signed_by_the_wallet_as_payer() {
    let env = Env::claim_phase();
    // The wallet is not the winner. The winner signs nothing.
    let client = env
        .builder()
        .wallet(env.payer.clone())
        .build()
        .expect("client");
    let (bounty, solver) = (env.bounty, env.solver.address());
    let result = env.run(&client, move |c| {
        c.claim_with(
            Claim {
                bounty,
                solver: Some(solver),
            },
            &ActionOptions::default(),
        )
    });
    let result = env.ok(result);
    assert_eq!(result.solver, env.solver.address());
    let sent = env.world.sent()[0].clone();
    assert_eq!(sent.parsed.fee_payer, env.payer.address());
    assert_eq!(sent.parsed.signers, vec![env.payer.address()]);
    assert_eq!(asked(&env, "solver"), 0);
}

#[test]
fn a_refusal_on_a_later_signature_ends_the_call_once_the_earlier_one_has_expired() {
    let run = Limited::Claim.setup();
    let env = &run.env;
    env.world.drop_everything();
    let solver = env.solver.clone();
    env.world
        .after_ms(30_000, move |_| solver.set_mode(SignMode::Refuse));
    let error = env.err(run.go(ActionOptions::default()));
    signing_failed(env, error);
    assert_eq!(env.world.signatures().len(), 1);
}

#[test]
fn the_wallet_is_the_actor_in_the_transaction() {
    let env = Env::commit_phase();
    let client = env.client();
    env.ok(env.commit(&client, &SOLUTION_A));
    let sent = env.world.sent()[0].clone();
    let commit = sent.parsed.program_ixs()[0].clone();
    assert_eq!(commit.accounts[0], env.solver.address());
    assert_eq!(commit.accounts[1], env.bounty);
    assert_eq!(commit.accounts[2], env.submission);
    assert_eq!(&commit.data[1..33], &env.commit_a_for_tests());
}

impl Env {
    fn commit_a_for_tests(&self) -> [u8; 32] {
        self.commitment_of(&SOLUTION_A)
    }
}
