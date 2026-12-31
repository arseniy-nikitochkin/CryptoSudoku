//! Everything `solve` refuses before it proves (spec 7.5, step 1), and what the commit-reveal
//! actions refuse on a proof-mode bounty (spec 7.2 "Mode-aware"). In every case the prover is not
//! called and nothing is sent.

use std::sync::Arc;

use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::per_asset;
use crate::scene::*;
use crate::support::*;
use crate::world::*;

struct Ready {
    s: Scene,
    bounty: solana_address::Address,
    a: Solver,
    probe: Arc<Probe>,
}

fn ready(asset: Asset, winners: u8) -> Ready {
    let s = Scene::devnet(asset);
    let bounty = s.create_proof(winners, 1).bounty;
    let probe = Probe::never();
    let a = s.prover_solver("a", &[dynamic(&probe)]);
    Ready {
        s,
        bounty,
        a,
        probe,
    }
}

impl Ready {
    /// The solve is refused as `check` says, the prover is not called and the chain is as it was.
    #[track_caller]
    fn refused(&self, solution: &[u8], check: impl FnOnce(Result<SolveResult>)) {
        let sent = self.s.sent();
        let tracked = self
            .s
            .track_proof(&self.bounty, &[&self.a.address(), &self.s.creator.address]);
        let before = self.s.w.snapshot(&tracked);
        check(self.a.client.solve(&self.bounty, solution));
        assert_eq!(self.probe.calls(), 0, "the prover was not called");
        assert_eq!(self.s.sent(), sent, "nothing was sent");
        self.s.w.assert_changes("a refused solve", &before, &[]);
    }
}

// ---------------------------------------------------------------------------------------------
// The state of the bounty
// ---------------------------------------------------------------------------------------------

#[test]
fn an_expired_bounty_is_refused_with_bounty_expired() {
    let r = ready(Asset::Sol, 2);
    r.s.w.warp_to(EXPIRY);
    r.refused(&solution(2), |result| {
        let phase = wrong_phase(result, ProgramError::BountyExpired);
        assert_eq!(phase.closed_at, Some(EXPIRY));
        assert_eq!(phase.now, EXPIRY);
    });
    // Long after it too.
    r.s.w.warp_to(EXPIRY + 99_999);
    r.refused(&solution(2), |result| {
        wrong_phase(result, ProgramError::BountyExpired);
    });
}

#[test]
fn a_bounty_whose_unwon_prizes_went_back_is_refused_as_expired_whatever_the_clock_says() {
    let s = Scene::devnet(Asset::Sol);
    let mut spec = BountySpec::sol(s.creator.address, 5, 2, givens(2));
    spec.mode = 1;
    spec.scheme = SCHEME;
    spec.commit_deadline = 0;
    spec.reveal_deadline = EXPIRY;
    spec.refunded = 1;
    let bounty = s.w.put_bounty(&spec, 0);
    let probe = Probe::never();
    let a = s.prover_solver("a", &[dynamic(&probe)]);
    let sent = s.sent();
    wrong_phase(
        a.client.solve(&bounty, &solution(2)),
        ProgramError::BountyExpired,
    );
    assert_eq!((probe.calls(), s.sent()), (0, sent));
}

fn a_full_bounty_is_refused_with_bounty_full(asset: Asset) {
    let r = ready(asset, 1);
    let (b, _) = r.s.real_solver("b");
    r.s.win(&b, &r.bounty, &solution(2));
    r.refused(&solution(2), |result| {
        invalid_state(result, StateReason::BountyFull)
    });
}
per_asset!(
    full_bounty_refused,
    a_full_bounty_is_refused_with_bounty_full
);

#[test]
fn a_wallet_that_has_won_this_instance_is_refused_with_already_won() {
    let r = ready(Asset::Sol, 2);
    let (b, _) = r.s.real_solver("b");
    // The wallet `a` wins through a counting prover that proves for real.
    let real = Probe::real();
    let winner = r.s.prover_solver("winner", &[dynamic(&real)]);
    r.s.win(&winner, &r.bounty, &solution(2));
    let _ = b;
    let sent = r.s.sent();
    invalid_state(
        winner.client.solve(&r.bounty, &solution(2)),
        StateReason::AlreadyWon,
    );
    assert_eq!(real.calls(), 1, "only the first call proved");
    assert_eq!(r.s.sent(), sent);
}

/// A scene in which wallet `a` has won, through a counting prover that proves for real.
struct Won {
    s: Scene,
    bounty: solana_address::Address,
    a: Solver,
    proved: Arc<Probe>,
}

fn won(winners: u8) -> Won {
    let s = Scene::devnet(Asset::Sol);
    let bounty = s.create_proof(winners, 1).bounty;
    let (a, proved) = s.real_solver("a");
    s.win(&a, &bounty, &solution(2));
    assert_eq!(proved.calls(), 1);
    Won {
        s,
        bounty,
        a,
        proved,
    }
}

impl Won {
    /// The wallet that won is refused as `AlreadyWon`: nothing is proved, nothing is sent.
    #[track_caller]
    fn already_won(&self) {
        let sent = self.s.sent();
        invalid_state(
            self.a.client.solve(&self.bounty, &solution(2)),
            StateReason::AlreadyWon,
        );
        assert_eq!(self.proved.calls(), 1, "nothing was proved again");
        assert_eq!(self.s.sent(), sent, "nothing was sent");
        let sent = self.s.sent();
        invalid_state(
            self.a
                .client
                .instructions()
                .solve(&self.bounty, &solution(2)),
            StateReason::AlreadyWon,
        );
        assert_eq!(
            self.proved.calls(),
            1,
            "the instruction form proved nothing"
        );
        assert_eq!(self.s.sent(), sent);
    }

    /// A wallet that has not won is told `check`, and its prover is not called.
    #[track_caller]
    fn other_is_refused(&self, check: impl FnOnce(Result<SolveResult>)) {
        let probe = Probe::never();
        let other = self.s.prover_solver("other", &[dynamic(&probe)]);
        check(other.client.solve(&self.bounty, &solution(2)));
        assert_eq!(probe.calls(), 0);
    }
}

#[test]
fn a_wallet_that_won_the_only_slot_is_refused_with_already_won_not_bounty_full() {
    let w = won(1);
    w.already_won();
    w.other_is_refused(|result| invalid_state(result, StateReason::BountyFull));
}

#[test]
fn a_wallet_that_won_is_refused_with_already_won_after_the_expiry() {
    for winners in [1, 2] {
        let w = won(winners);
        w.s.w.warp_to(EXPIRY);
        w.already_won();
        w.s.w.warp_to(EXPIRY + 99_999);
        w.already_won();
        // Another wallet: the expiry comes before the full slots (7.5 step 1).
        w.other_is_refused(|result| {
            wrong_phase(result, ProgramError::BountyExpired);
        });
    }
}

#[test]
fn a_wallet_that_won_is_refused_with_already_won_after_the_bounty_is_closed() {
    // All slots taken, closed at once; and an unfilled one, refunded and closed after the expiry.
    for (winners, expired) in [(1, false), (2, true)] {
        let w = won(winners);
        if expired {
            w.s.w.warp_to(EXPIRY);
        }
        w.s.client.close_bounty(&w.bounty).unwrap();
        assert!(!w.s.w.exists(&w.bounty), "the bounty is gone");
        assert!(w.s.record(&w.bounty, &w.a.address()).is_some());
        w.already_won();
        // A wallet without a record there finds nothing.
        let probe = Probe::never();
        let other = w.s.prover_solver("other", &[dynamic(&probe)]);
        let sent = w.s.sent();
        invalid_account(
            other.client.solve(&w.bounty, &solution(2)),
            AccountReason::NotFound,
        );
        invalid_account(
            other.client.instructions().solve(&w.bounty, &solution(2)),
            AccountReason::NotFound,
        );
        assert_eq!((probe.calls(), w.s.sent()), (0, sent));
    }
}

#[test]
fn a_bounty_that_is_gone_is_refused_as_not_found() {
    let s = Scene::devnet(Asset::Sol);
    let probe = Probe::never();
    let a = s.prover_solver("a", &[dynamic(&probe)]);
    let nowhere = bounty_pda(&s.creator.address, 404).0;
    let sent = s.sent();
    invalid_account(
        a.client.solve(&nowhere, &solution(2)),
        AccountReason::NotFound,
    );
    assert_eq!((probe.calls(), s.sent()), (0, sent));
}

// ---------------------------------------------------------------------------------------------
// The solution
// ---------------------------------------------------------------------------------------------

#[test]
fn a_wrong_solution_is_refused_before_proving() {
    let r = ready(Asset::Sol, 1);
    let good = solution(2);
    let mut repeated = good.clone();
    repeated[0] = repeated[1];
    let mut zero = good.clone();
    zero[2] = 0;
    let mut high = good.clone();
    high[2] = 5;
    let mut own_given = good.clone();
    // Cell 1 is a given (only every third cell is empty): a valid grid that changes it.
    own_given.swap(1, 2);
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("a rule broken", broken_solution(2)),
        ("a repeated value", repeated),
        ("a zero", zero),
        ("a value above the side", high),
        ("too short", good[..15].to_vec()),
        ("too long", [good.clone(), vec![1]].concat()),
        ("empty", vec![]),
        ("another given", own_given),
        (
            "the other grid, which disagrees with the givens",
            other_solution(2),
        ),
    ];
    for (what, bad) in cases {
        r.refused(&bad, |result| {
            invalid_board(result, BoardError::InvalidSolution);
        });
        let _ = what;
    }
    // The right solution is accepted by the same checks: a prover that must not be called is called.
    let result = r.a.client.solve(&r.bounty, &good);
    assert!(matches!(err_of(result), Error::Prover { .. }));
    assert_eq!(r.probe.calls(), 1);
}

// ---------------------------------------------------------------------------------------------
// The prover
// ---------------------------------------------------------------------------------------------

#[test]
fn without_a_prover_the_call_ends_with_prover_required_naming_the_scheme_and_size() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let a = s.solver("a");
    let sent = s.sent();
    match err_of(a.client.solve(&created.bounty, &solution(2))) {
        Error::ProverRequired { scheme, box_side } => {
            assert_eq!((scheme, box_side), (SCHEME, 2));
        }
        other => panic!("expected ProverRequired, got {other:?}"),
    }
    let text = a
        .client
        .solve(&created.bounty, &solution(2))
        .unwrap_err()
        .to_string();
    assert!(
        text.contains("scheme 1") && text.contains("box side 2"),
        "{text}"
    );
    assert!(
        !text.contains("browser"),
        "scheme 1 has a native prover, so the message asks for one to be registered: {text}"
    );
    assert!(text.contains("registered"), "{text}");
    assert_eq!(s.sent(), sent);
    assert!(s.record(&created.bounty, &a.address()).is_none());
}

#[test]
fn a_prover_of_another_scheme_or_another_size_does_not_count() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let other_scheme = Probe::new(2, &[2, 3, 4], |_| Ok(vec![0; 192]));
    let other_size = Probe::new(SCHEME, &[3, 4], |_| Ok(vec![0; 192]));
    let a = s.prover_solver("a", &[dynamic(&other_scheme), dynamic(&other_size)]);
    let sent = s.sent();
    assert!(matches!(
        err_of(a.client.solve(&created.bounty, &solution(2))),
        Error::ProverRequired {
            scheme: 1,
            box_side: 2
        }
    ));
    assert_eq!(
        (other_scheme.calls(), other_size.calls(), s.sent()),
        (0, 0, sent)
    );
}

#[test]
fn the_first_prover_that_proves_the_scheme_for_the_size_is_used() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let skipped = Probe::new(2, &[2], |_| Err(ProverError::Failed("not me".into())));
    let first = Probe::real();
    let second = Probe::never();
    let a = s.prover_solver("a", &[dynamic(&skipped), dynamic(&first), dynamic(&second)]);
    s.win(&a, &created.bounty, &solution(2));
    assert_eq!((skipped.calls(), first.calls(), second.calls()), (0, 1, 0));
}

fn schemes_2_and_3_have_no_prover_here(scheme: u16, name: &str) {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof_with(scheme, 1, 1);
    // The real prover of scheme 1 is registered: it does not prove this scheme.
    let (a, probe) = s.real_solver("a");
    let sent = s.sent();
    let error = a
        .client
        .solve(&created.bounty, &solution(2))
        .expect_err("scheme without a native prover");
    match &error {
        Error::ProverRequired {
            scheme: got,
            box_side,
        } => assert_eq!((*got, *box_side), (scheme, 2)),
        other => panic!("expected ProverRequired, got {other:?}"),
    }
    let text = error.to_string();
    assert!(text.contains(&format!("scheme {scheme}")), "{text}");
    assert!(text.contains(name), "{text}");
    assert!(text.contains("no prover in the Rust SDK"), "{text}");
    assert!(text.contains("browser"), "{text}");
    assert!(text.contains("TypeScript SDK"), "{text}");
    assert_eq!((probe.calls(), s.sent()), (0, sent));
    // Without any prover registered the message is the same: this SDK has none for it.
    let plain = s.solver("plain");
    let text = plain
        .client
        .solve(&created.bounty, &solution(2))
        .unwrap_err()
        .to_string();
    assert!(
        text.contains("TypeScript SDK") && text.contains("browser"),
        "{text}"
    );
}

#[test]
fn scheme_2_gnark_is_proved_only_in_a_browser_or_with_the_typescript_sdk() {
    schemes_2_and_3_have_no_prover_here(2, "gnark");
}

#[test]
fn scheme_3_circom_is_proved_only_in_a_browser_or_with_the_typescript_sdk() {
    schemes_2_and_3_have_no_prover_here(3, "Circom");
}

#[test]
fn a_bounty_of_a_scheme_the_sdk_does_not_know_is_refused_without_proving() {
    let s = Scene::devnet(Asset::Sol);
    let bounty = s.forge_proof(8, 9_999, 1, 0, EXPIRY);
    let (a, probe) = s.real_solver("a");
    let sent = s.sent();
    match err_of(a.client.solve(&bounty, &solution(2))) {
        Error::ProverRequired { scheme, box_side } => assert_eq!((scheme, box_side), (9_999, 2)),
        other => panic!("expected ProverRequired, got {other:?}"),
    }
    assert_eq!((probe.calls(), s.sent()), (0, sent));
}

// ---------------------------------------------------------------------------------------------
// The solver's token account, as a claim checks it
// ---------------------------------------------------------------------------------------------

fn put_account(r: &Ready, spec: TokenAccountSpec) {
    let address = ata(&r.a.address(), &spec.program, &spec.mint);
    r.s.w.put_token_account(&address, &spec);
}

#[test]
fn a_frozen_token_account_of_the_solver_is_refused_before_proving() {
    for asset in [Asset::Spl, Asset::Token2022, Asset::Token2022Extensions] {
        let r = ready(asset, 1);
        let program = r.s.program().unwrap();
        put_account(
            &r,
            TokenAccountSpec::associated(program, r.s.mint.unwrap(), r.a.address(), 0).frozen(),
        );
        r.refused(&solution(2), |result| {
            token_account(
                result,
                TokenAccountRole::Destination,
                TokenAccountReason::Frozen,
            );
        });
    }
}

#[test]
fn a_token_account_that_requires_a_memo_is_refused_before_proving() {
    let r = ready(Asset::Token2022, 1);
    put_account(
        &r,
        TokenAccountSpec::associated(r.s.program().unwrap(), r.s.mint.unwrap(), r.a.address(), 0)
            .with_extension_value(ext::MEMO_TRANSFER, &[1]),
    );
    r.refused(&solution(2), |result| {
        token_account(
            result,
            TokenAccountRole::Destination,
            TokenAccountReason::MemoRequired,
        );
    });
}

// ---------------------------------------------------------------------------------------------
// No wallet
// ---------------------------------------------------------------------------------------------

#[test]
fn without_a_wallet_solve_needs_one() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let probe = Probe::never();
    let client = s.w.builder().prover(probe.clone()).build().unwrap();
    wallet_required(client.solve(&created.bounty, &solution(2)));
    assert_eq!(probe.calls(), 0);
}

// ---------------------------------------------------------------------------------------------
// The commit-reveal actions on a proof-mode bounty
// ---------------------------------------------------------------------------------------------

#[test]
fn commit_reveal_and_claim_refuse_a_proof_mode_bounty_before_anything_is_sent() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(2, 1);
    let bounty = created.bounty;
    let a = s.solver("a");
    let (winner, _) = s.real_solver("winner");
    s.win(&winner, &bounty, &solution(2));
    let unsupported = |result: Result<()>, what: &str| match err_of(result) {
        Error::InvalidAccount(e) => {
            assert_eq!(e.reason, AccountReason::UnsupportedMode(1), "{what}");
            assert_eq!(e.address, bounty, "{what}");
        }
        other => panic!("{what}: expected InvalidAccount(UnsupportedMode(1)), got {other:?}"),
    };
    let sent = s.sent();
    unsupported(a.client.commit(&bounty, &solution(2)).map(|_| ()), "commit");
    unsupported(
        a.client
            .commit_with(
                Commit {
                    replace: Replace::Any,
                    allow_memory_only: true,
                    ..Commit::new(bounty, &solution(2))
                },
                &ActionOptions::default(),
            )
            .map(|_| ()),
        "commit_with",
    );
    unsupported(a.client.reveal(&bounty).map(|_| ()), "reveal");
    unsupported(
        a.client
            .reveal_with(
                Reveal {
                    solution: Some(&solution(2)),
                    wait_for_opening: false,
                    ..Reveal::new(bounty)
                },
                &ActionOptions::default(),
            )
            .map(|_| ()),
        "reveal_with",
    );
    unsupported(a.client.claim(&bounty).map(|_| ()), "claim");
    unsupported(
        a.client
            .claim_with(
                Claim {
                    bounty,
                    solver: Some(winner.address()),
                },
                &ActionOptions::default(),
            )
            .map(|_| ()),
        "claim for another solver",
    );
    let forms = a.client.instructions();
    unsupported(
        forms.commit(&bounty, &solution(2)).map(|_| ()),
        "instructions().commit",
    );
    unsupported(
        forms.reveal(&Reveal::new(bounty)).map(|_| ()),
        "instructions().reveal",
    );
    unsupported(
        forms
            .claim(&Claim {
                bounty,
                solver: None,
            })
            .map(|_| ()),
        "instructions().claim",
    );
    assert_eq!(s.sent(), sent, "nothing was sent");
}

#[test]
fn commit_refuses_a_bounty_of_a_scheme_the_sdk_does_not_know_as_one_in_proof_mode() {
    let s = Scene::devnet(Asset::Sol);
    let bounty = s.forge_proof(8, 9_999, 1, 0, EXPIRY);
    let a = s.solver("a");
    invalid_account(
        a.client.commit(&bounty, &solution(2)),
        AccountReason::UnsupportedMode(1),
    );
}
