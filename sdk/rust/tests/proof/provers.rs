//! The prover interface and the native prover of scheme 1 (spec 7.5 "Provers", 15.12).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::time::{Duration, Instant};

use solana_address::Address;
use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::scene::*;
use crate::support::*;
use crate::world::*;

fn input<'a>(
    box_side: u8,
    givens: &'a [u8],
    solution: &'a [u8],
    wallet: Address,
    abort: &'a AbortSignal,
) -> ProveInput<'a> {
    ProveInput {
        box_side,
        givens,
        solution,
        wallet,
        abort,
    }
}

// ---------------------------------------------------------------------------------------------
// What the prover is given
// ---------------------------------------------------------------------------------------------

#[test]
fn the_prover_is_given_the_givens_the_solution_and_the_wallet() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let seen_abort = Arc::new(AtomicBool::new(false));
    let flag = seen_abort.clone();
    let real = ArkworksGroth16::new();
    let probe = Probe::answering(move |i| {
        // The call's own abort signal, not aborted.
        flag.store(!i.abort.is_aborted(), Ordering::SeqCst);
        real.prove(i)
    });
    let a = s.prover_solver("a", &[dynamic(&probe)]);
    s.win(&a, &created.bounty, &solution(2));
    let seen = probe.seen();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].box_side, 2);
    assert_eq!(
        seen[0].givens,
        givens(2),
        "the bounty's givens, not the caller's"
    );
    assert_eq!(seen[0].solution, solution(2));
    assert_eq!(seen[0].wallet, a.address(), "the wallet that signs");
    assert!(seen_abort.load(Ordering::SeqCst));
}

#[test]
fn the_wallet_is_the_actor_and_not_the_fee_payer() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let wallet = s.w.party("wallet", 10 * SOL);
    let payer = s.w.party("payer", 10 * SOL);
    let probe = Probe::real();
    let client =
        s.w.builder()
            .wallet(wallet.signer())
            .fee_payer(payer.signer())
            .prover(probe.clone())
            .build()
            .unwrap();
    client.solve(&created.bounty, &solution(2)).unwrap();
    assert_eq!(probe.seen()[0].wallet, wallet.address);
    assert!(s.record(&created.bounty, &wallet.address).is_some());
    assert!(s.record(&created.bounty, &payer.address).is_none());
}

// ---------------------------------------------------------------------------------------------
// A prover that fails
// ---------------------------------------------------------------------------------------------

fn assert_untouched(s: &Scene, created: &CreatedBounty, who: &Solver, sent: usize) {
    assert_eq!(s.sent(), sent, "nothing was sent");
    assert!(s.record(&created.bounty, &who.address()).is_none());
    let view = s.w.bounty_view(&created.bounty);
    assert_eq!((view.winners_len, view.claimed), (0, 0));
}

#[test]
fn a_prover_that_fails_ends_the_call_with_its_reason_and_sends_nothing() {
    let reasons = vec![
        ProverError::Failed("the key file is damaged".to_owned()),
        ProverError::KeyMismatch { box_side: 2 },
        ProverError::KeyUnreadable {
            box_side: 2,
            message: "short".to_owned(),
        },
        ProverError::UnsupportedBoard { box_side: 2 },
        ProverError::InvalidSolution,
    ];
    for reason in reasons {
        let s = Scene::devnet(Asset::Sol);
        let created = s.create_proof(1, 1);
        let given = reason.clone();
        let probe = Probe::answering(move |_| Err(given.clone()));
        let a = s.prover_solver("a", &[dynamic(&probe)]);
        let sent = s.sent();
        match err_of(a.client.solve(&created.bounty, &solution(2))) {
            Error::Prover {
                scheme,
                box_side,
                source,
            } => {
                assert_eq!((scheme, box_side), (SCHEME, 2));
                assert_eq!(source, reason);
            }
            other => panic!("{reason:?}: expected Error::Prover, got {other:?}"),
        }
        let text = a
            .client
            .solve(&created.bounty, &solution(2))
            .unwrap_err()
            .to_string();
        assert!(text.contains(&reason.to_string()), "{text}");
        assert_eq!(probe.calls(), 2);
        assert_untouched(&s, &created, &a, sent);
    }
}

#[test]
fn a_prover_that_panics_is_a_failed_prover_and_the_client_goes_on() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let probe = Probe::answering(|_| panic!("the prover broke"));
    let a = s.prover_solver("a", &[dynamic(&probe)]);
    let sent = s.sent();
    match err_of(a.client.solve(&created.bounty, &solution(2))) {
        Error::Prover { source, .. } => {
            assert!(matches!(source, ProverError::Failed(_)), "{source:?}")
        }
        other => panic!("expected Error::Prover, got {other:?}"),
    }
    assert_untouched(&s, &created, &a, sent);
    // The same bounty is won by a client with a working prover.
    let (b, _) = s.real_solver("b");
    s.win(&b, &created.bounty, &solution(2));
}

#[test]
fn a_prover_that_reports_an_abort_ends_the_call_as_aborted() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let probe = Probe::answering(|_| Err(ProverError::Aborted));
    let a = s.prover_solver("a", &[dynamic(&probe)]);
    let sent = s.sent();
    assert!(matches!(
        err_of(a.client.solve(&created.bounty, &solution(2))),
        Error::Aborted
    ));
    assert_untouched(&s, &created, &a, sent);
}

// ---------------------------------------------------------------------------------------------
// A prover that returns a wrong proof: the program decides
// ---------------------------------------------------------------------------------------------

fn wrong_proof_is_refused(
    proof: impl Fn(&Scene) -> Vec<u8> + Send + Sync + 'static,
    want: &[ProgramError],
) {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(2, 1);
    let bytes = proof(&s);
    let probe = Probe::answering(move |_| Ok(bytes.clone()));
    let a = s.prover_solver("a", &[dynamic(&probe)]);
    let before =
        s.w.snapshot(&s.track_proof(&created.bounty, &[&a.address()]));
    let sent = s.sent();
    let failed = match err_of(a.client.solve(&created.bounty, &solution(2))) {
        Error::TransactionFailed(f) => f,
        other => panic!("expected TransactionFailed, got {other:?}"),
    };
    let got = failed.program_error().expect("the program's error");
    assert!(want.contains(&got), "got {got:?}, wanted one of {want:?}");
    assert_eq!(
        s.sent(),
        sent + 1,
        "one transaction, no new version after a program error"
    );
    assert!(
        s.record(&created.bounty, &a.address()).is_none(),
        "no winner record"
    );
    let view = s.w.bounty_view(&created.bounty);
    assert_eq!((view.winners_len, view.claimed), (0, 0));
    // No prize moved: the solver at most lost a fee.
    let after =
        s.w.snapshot(&s.track_proof(&created.bounty, &[&a.address()]));
    let pot = s.pot(&created.bounty);
    assert_eq!(before.balances[&pot], after.balances[&pot]);
    assert!(after.balances[&a.address()].0 <= before.balances[&a.address()].0);
}

#[test]
fn a_proof_for_another_wallet_is_refused_with_invalid_proof() {
    wrong_proof_is_refused(
        |_| {
            Probe::real_proof(
                2,
                &givens(2),
                &solution(2),
                Address::new_from_array([9; 32]),
            )
        },
        &[ProgramError::InvalidProof],
    );
}

#[test]
fn proofs_of_a_wrong_length_are_refused_with_invalid_proof_length() {
    for length in [0usize, 1, 191, 193, 400] {
        wrong_proof_is_refused(
            move |_| vec![7; length],
            &[ProgramError::InvalidProofLength],
        );
    }
}

#[test]
fn bytes_that_are_no_points_are_refused_with_invalid_proof_point() {
    wrong_proof_is_refused(|_| vec![0; 192], &[ProgramError::InvalidProofPoint]);
    wrong_proof_is_refused(|_| vec![0xFF; 192], &[ProgramError::InvalidProofPoint]);
}

#[test]
fn a_proof_with_one_byte_changed_is_refused() {
    wrong_proof_is_refused(
        |_| {
            let mut proof = Probe::real_proof(
                2,
                &givens(2),
                &solution(2),
                Address::new_from_array([9; 32]),
            );
            proof[191] ^= 1;
            proof
        },
        &[ProgramError::InvalidProofPoint, ProgramError::InvalidProof],
    );
}

#[test]
fn a_proof_made_for_the_wallet_but_for_other_givens_is_refused() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let a_wallet = s.w.party("a", 10 * SOL);
    // The proof is for this wallet and a puzzle with other givens, which this solution solves too.
    let proof = Probe::real_proof(2, &empty_givens(2), &solution(2), a_wallet.address);
    let probe = Probe::answering(move |_| Ok(proof.clone()));
    let client =
        s.w.builder()
            .wallet(a_wallet.signer())
            .prover(probe.clone())
            .build()
            .unwrap();
    program_error(
        client.solve(&created.bounty, &solution(2)),
        ProgramError::InvalidProof,
    );
    assert!(s.record(&created.bounty, &a_wallet.address).is_none());
}

// ---------------------------------------------------------------------------------------------
// Aborting
// ---------------------------------------------------------------------------------------------

#[test]
fn an_abort_while_proving_ends_the_call_at_once_with_nothing_signed() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let (started_tx, started_rx) = mpsc::channel::<()>();
    let started_tx = std::sync::Mutex::new(started_tx);
    let probe = Probe::answering(move |i| {
        let _ = lock(&started_tx).send(());
        let limit = Instant::now() + Duration::from_secs(20);
        while !i.abort.is_aborted() && Instant::now() < limit {
            std::thread::sleep(Duration::from_millis(1));
        }
        Err(ProverError::Aborted)
    });
    let a = s.prover_solver("a", &[dynamic(&probe)]);
    let abort = AbortSignal::new();
    let trigger = abort.clone();
    let watcher = std::thread::spawn(move || {
        started_rx
            .recv_timeout(Duration::from_secs(20))
            .expect("the prover started");
        trigger.abort();
    });
    let capture = Capture::default();
    let mut options = capture.options();
    options.abort = abort;
    let sent = s.sent();
    let result = a
        .client
        .solve_with(Solve::new(created.bounty, &solution(2)), &options);
    watcher.join().unwrap();
    assert!(matches!(err_of(result), Error::Aborted));
    assert_untouched(&s, &created, &a, sent);
    assert!(capture
        .reports()
        .iter()
        .any(|p| matches!(p, Progress::ProvingStarted { .. })));
    assert!(!capture
        .reports()
        .iter()
        .any(|p| matches!(p, Progress::Signed { .. } | Progress::Proved { .. })));
}

#[test]
fn an_abort_ends_the_call_at_once_even_when_the_prover_ignores_it_and_its_late_proof_is_not_used() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let (started_tx, started_rx) = mpsc::channel::<()>();
    let release_rx = std::sync::Mutex::new(release_rx);
    let started_tx = std::sync::Mutex::new(started_tx);
    let finished = Arc::new(AtomicBool::new(false));
    let done = finished.clone();
    let real = ArkworksGroth16::new();
    let probe = Probe::answering(move |i| {
        let _ = lock(&started_tx).send(());
        // Ignores the abort signal: waits to be released, then proves for real.
        let _ = lock(&release_rx).recv_timeout(Duration::from_secs(30));
        let proof = real.prove(i);
        done.store(true, Ordering::SeqCst);
        proof
    });
    let a = s.prover_solver("a", &[dynamic(&probe)]);
    let abort = AbortSignal::new();
    let trigger = abort.clone();
    let watcher = std::thread::spawn(move || {
        started_rx
            .recv_timeout(Duration::from_secs(20))
            .expect("the prover started");
        trigger.abort();
    });
    let options = ActionOptions {
        abort,
        ..ActionOptions::default()
    };
    let sent = s.sent();
    let result = a
        .client
        .solve_with(Solve::new(created.bounty, &solution(2)), &options);
    watcher.join().unwrap();
    assert!(
        !finished.load(Ordering::SeqCst),
        "the call ended while the prover was still running"
    );
    assert!(matches!(err_of(result), Error::Aborted));
    release_tx.send(()).unwrap();
    let limit = Instant::now() + Duration::from_secs(60);
    while !finished.load(Ordering::SeqCst) && Instant::now() < limit {
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(finished.load(Ordering::SeqCst), "the prover finished");
    std::thread::sleep(Duration::from_millis(100));
    assert_untouched(&s, &created, &a, sent);
}

#[test]
fn a_signal_that_is_already_aborted_ends_the_call_and_sends_nothing() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let probe = Probe::never();
    let a = s.prover_solver("a", &[dynamic(&probe)]);
    let abort = AbortSignal::new();
    abort.abort();
    let options = ActionOptions {
        abort,
        ..ActionOptions::default()
    };
    let sent = s.sent();
    assert!(matches!(
        err_of(
            a.client
                .solve_with(Solve::new(created.bounty, &solution(2)), &options)
        ),
        Error::Aborted
    ));
    assert_eq!(probe.calls(), 0);
    assert_untouched(&s, &created, &a, sent);
}

// ---------------------------------------------------------------------------------------------
// The native prover, on its own
// ---------------------------------------------------------------------------------------------

#[test]
fn the_native_prover_proves_scheme_1_for_the_three_board_sizes_only() {
    let prover = ArkworksGroth16::new();
    assert_eq!(prover.scheme(), 1);
    for side in [2u8, 3, 4] {
        assert!(prover.supports(side), "box side {side}");
    }
    for side in [0u8, 1, 5, 6, 16, 255] {
        assert!(!prover.supports(side), "box side {side}");
    }
}

#[test]
fn the_native_prover_makes_a_192_byte_proof_and_a_fresh_one_each_time() {
    let prover = ArkworksGroth16::new();
    let abort = AbortSignal::new();
    let wallet = Address::new_from_array([3; 32]);
    let (g, s) = (givens(2), solution(2));
    let first = prover.prove(input(2, &g, &s, wallet, &abort)).unwrap();
    let second = prover.prove(input(2, &g, &s, wallet, &abort)).unwrap();
    assert_eq!((first.len(), second.len()), (192, 192));
    assert_ne!(
        first, second,
        "fresh randomness for every proof (spec 15.12)"
    );
}

#[test]
fn the_native_prover_refuses_a_solution_that_does_not_solve_the_puzzle() {
    let prover = ArkworksGroth16::new();
    let abort = AbortSignal::new();
    let wallet = Address::new_from_array([3; 32]);
    let g = givens(2);
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("a rule broken", broken_solution(2)),
        ("another given", other_solution(2)),
        ("a zero", {
            let mut z = solution(2);
            z[2] = 0;
            z
        }),
    ];
    for (what, bad) in cases {
        let got = prover.prove(input(2, &g, &bad, wallet, &abort));
        assert_eq!(got, Err(ProverError::InvalidSolution), "{what}");
    }
}

#[test]
fn the_native_prover_refuses_a_solution_of_the_wrong_length() {
    let prover = ArkworksGroth16::new();
    let abort = AbortSignal::new();
    let g = givens(2);
    for bad in [
        solution(2)[..15].to_vec(),
        [solution(2), vec![1]].concat(),
        vec![],
    ] {
        let got = prover.prove(input(2, &g, &bad, Address::new_from_array([3; 32]), &abort));
        assert!(
            matches!(
                got,
                Err(ProverError::InvalidSolution | ProverError::Failed(_))
            ),
            "{} cells: {got:?}",
            bad.len()
        );
    }
}

#[test]
fn the_native_prover_refuses_a_board_size_it_has_no_key_for() {
    let prover = ArkworksGroth16::new();
    let abort = AbortSignal::new();
    let wallet = Address::new_from_array([3; 32]);
    for side in [0u8, 1, 5, 9] {
        assert_eq!(
            prover.prove(input(side, &[0; 16], &[1; 16], wallet, &abort)),
            Err(ProverError::UnsupportedBoard { box_side: side })
        );
    }
}

#[test]
fn the_native_prover_stops_at_an_abort_before_it_starts() {
    let prover = ArkworksGroth16::new();
    let abort = AbortSignal::new();
    abort.abort();
    let (g, s) = (givens(2), solution(2));
    assert_eq!(
        prover.prove(input(2, &g, &s, Address::default(), &abort)),
        Err(ProverError::Aborted)
    );
}

#[test]
fn the_native_prover_proves_a_board_of_every_size() {
    let prover = ArkworksGroth16::new();
    let abort = AbortSignal::new();
    for side in [2u8, 3, 4] {
        let (g, s) = (givens(side), solution(side));
        let proof = prover
            .prove(input(
                side,
                &g,
                &s,
                Address::new_from_array([1; 32]),
                &abort,
            ))
            .unwrap_or_else(|e| panic!("box side {side}: {e:?}"));
        assert_eq!(proof.len(), 192, "box side {side}");
    }
}

// ---------------------------------------------------------------------------------------------
// Debug leaves out the solution
// ---------------------------------------------------------------------------------------------

#[test]
fn the_debug_text_of_a_prove_input_leaves_the_solution_out() {
    let abort = AbortSignal::new();
    let g = empty_givens(2);
    let s = solution(2);
    let text = format!(
        "{:?}",
        input(2, &g, &s, Address::new_from_array([5; 32]), &abort)
    );
    assert!(text.contains("ProveInput"), "{text}");
    assert!(
        text.contains("box_side") && text.contains("givens") && text.contains("wallet"),
        "{text}"
    );
    assert!(!text.contains("solution"), "{text}");
    assert!(
        !text.contains("1, 2, 3, 4"),
        "the digits of the solution: {text}"
    );
    let pretty = format!(
        "{:#?}",
        input(2, &g, &s, Address::new_from_array([5; 32]), &abort)
    );
    assert!(!pretty.contains("solution"), "{pretty}");
}

#[test]
fn the_debug_text_of_the_inputs_and_results_of_solve_leaves_the_solution_out() {
    let s = solution(2);
    let marker = "1, 2, 3, 4, 3, 4";
    let bounty = Address::new_from_array([1; 32]);
    let texts = [
        format!("{:?}", Solve::new(bounty, &s)),
        format!("{:?}", Commit::new(bounty, &s)),
        format!("{:?}", Reveal::new(bounty)),
    ];
    for text in texts {
        assert!(
            !text.contains(marker) && !text.contains("solution"),
            "{text}"
        );
    }
    // The text of an error of the prover names the reason and no cell.
    let error = Error::Prover {
        scheme: 1,
        box_side: 2,
        source: ProverError::InvalidSolution,
    };
    assert!(!format!("{error:?}{error}").contains(marker));
}

#[test]
fn a_solve_leaves_no_solution_in_the_progress_reports_errors_or_the_transaction() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(1, 1);
    let (a, _) = s.real_solver("a");
    let capture = Capture::default();
    let count = s.sent();
    let solved = a
        .client
        .solve_with(Solve::new(created.bounty, &solution(2)), &capture.options())
        .unwrap();
    let marker = solution(2);
    let text = format!("{solved:?} {:?}", capture.reports());
    assert!(!text.contains("1, 2, 3, 4, 3, 4"), "{text}");
    for sent in &s.w.recording().sent()[count..] {
        assert!(
            !sent
                .tx
                .message_data()
                .windows(16)
                .any(|w| w == marker.as_slice()),
            "the transaction does not hold the solution"
        );
    }
}
