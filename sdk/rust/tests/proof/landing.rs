//! A proof that is signed again, hidden versions, wins that come from elsewhere (spec 7.5 `solve`
//! steps 3 and 4, 15.2 "One slot per wallet"). The program is the real one; the network drops,
//! holds or hides what it is sent.

use std::sync::Arc;
use std::time::Duration;

use solana_address::Address;
use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::scene::*;
use crate::support::*;
use crate::world::*;

struct Round {
    s: Scene,
    bounty: Address,
    probe: Arc<Probe>,
    party: Party,
    client: SudokuBountyClient,
    net: Arc<Faulty>,
}

fn round(winners: u8, script: Vec<Plan>) -> Round {
    let s = Scene::devnet(Asset::Sol);
    let bounty = s.create_proof(winners, 1).bounty;
    let probe = Probe::real();
    let party = s.w.party("a", 10 * SOL);
    let (client, net) = s.w.faulty_client(&party, script, &[dynamic(&probe)]);
    Round {
        s,
        bounty,
        probe,
        party,
        client,
        net,
    }
}

impl Round {
    fn paid_to_pot(&self) -> u64 {
        let rent = self.s.w.rent(BOUNTY_LEN);
        let held = self.s.w.balance(&self.bounty);
        let max = u64::from(self.s.w.bounty_view(&self.bounty).max_winners);
        max * SOL_PRIZE + rent - held
    }

    fn solve(&self) -> Result<SolveResult> {
        self.client.solve(&self.bounty, &solution(2))
    }

    fn solve_proved(&self) -> ProofResult {
        match self.solve() {
            Ok(SolveResult::Proved(p)) => p,
            other => panic!("expected a proved solve, got {other:?}"),
        }
    }

    fn solve_with_progress(&self, capture: &Capture) -> Result<SolveResult> {
        self.client
            .solve_with(Solve::new(self.bounty, &solution(2)), &capture.options())
    }

    fn account_requests(&self) -> Vec<Vec<Address>> {
        self.s
            .w
            .recording()
            .account_requests()
            .into_iter()
            .map(|(a, _)| a)
            .collect()
    }
}

// ---------------------------------------------------------------------------------------------
// A version that never lands is signed again with the same proof
// ---------------------------------------------------------------------------------------------

#[test]
fn a_dropped_version_is_signed_again_with_the_same_proof_and_lands_once() {
    let r = round(1, vec![Plan::Drop, Plan::Land]);
    let capture = Capture::default();
    let SolveResult::Proved(won) = r.solve_with_progress(&capture).unwrap() else {
        panic!("proved");
    };
    assert_eq!(won.outcome, ProofOutcome::Won);
    assert_eq!(r.net.signings(), 2, "two versions");
    let versions = r.net.distinct();
    assert_ne!(versions[0].signatures[0], versions[1].signatures[0]);
    assert_eq!(
        proof_in(&versions[0]),
        proof_in(&versions[1]),
        "every version carries one proof"
    );
    assert_eq!(
        won.transaction.as_ref().unwrap().signature,
        versions[1].signatures[0]
    );
    assert_eq!(r.probe.calls(), 1, "the prover ran once");
    assert_eq!(r.paid_to_pot(), SOL_PRIZE, "one prize paid");
    assert_eq!(r.s.w.bounty_view(&r.bounty).winners_len, 1);
    // The second version has a higher price (spec 7.2, as for a reveal).
    let price = |i: usize| crate::world::TxInfo::of(&versions[i]).price.unwrap_or(0);
    assert!(price(1) > price(0), "{} then {}", price(0), price(1));
    // The reports of the call: one proving, two signatures of one transaction.
    let reports = capture.reports();
    let started = reports
        .iter()
        .filter(|p| matches!(p, Progress::ProvingStarted { .. }))
        .count();
    let proved: Vec<_> = reports
        .iter()
        .filter_map(|p| match p {
            Progress::Proved {
                duration,
                proof_len,
                ..
            } => Some((*duration, *proof_len)),
            _ => None,
        })
        .collect();
    assert_eq!(
        (started, proved.len()),
        (1, 1),
        "proved once, however many versions"
    );
    assert_eq!(proved[0].1, 192);
    assert_eq!(proved[0].0, won.proving_time);
    let signings: Vec<(u64, u32)> = reports
        .iter()
        .filter_map(|p| match p {
            Progress::Signed {
                transaction,
                signing,
                ..
            } => Some((*transaction, *signing)),
            _ => None,
        })
        .collect();
    assert_eq!(signings.len(), 2);
    assert_eq!(signings[0].0, signings[1].0, "one transaction number");
    assert_eq!((signings[0].1, signings[1].1), (1, 2));
    assert!(reports
        .iter()
        .any(|p| matches!(p, Progress::Expired { .. })));
    let first_signed = reports
        .iter()
        .position(|p| matches!(p, Progress::Signed { .. }))
        .unwrap();
    let proved_at = reports
        .iter()
        .position(|p| matches!(p, Progress::Proved { .. }))
        .unwrap();
    assert!(proved_at < first_signed);
}

#[test]
fn it_is_signed_again_until_the_expiry_and_not_three_times_at_most() {
    let r = round(1, vec![Plan::Drop; 5]);
    let won = r.solve_proved();
    assert_eq!(won.outcome, ProofOutcome::Won);
    assert_eq!(r.net.signings(), 6, "five dropped, the sixth lands");
    let versions = r.net.distinct();
    let first = proof_in(&versions[0]);
    assert!(versions.iter().all(|v| proof_in(v) == first));
    assert_eq!(r.probe.calls(), 1);
    assert_eq!(r.paid_to_pot(), SOL_PRIZE);
}

#[test]
fn before_each_later_signature_the_bounty_and_the_winner_record_are_read_again() {
    let r = round(2, vec![Plan::Drop, Plan::Drop, Plan::Land]);
    r.solve_proved();
    let record = winner_pda(&r.bounty, &r.party.address).0;
    let requests = r.account_requests();
    let first = requests
        .iter()
        .position(|a| a.len() == 3 && a[1] == r.bounty && a[2] == record)
        .expect("the first read: the clock, the Bounty and the record in one request");
    assert_eq!(requests[first][0].to_string(), CLOCK_SYSVAR);
    let again = requests[first..]
        .iter()
        .filter(|a| **a == vec![r.bounty, record])
        .count();
    assert_eq!(
        again, 2,
        "one read before each signature after the first, none before the first"
    );
}

#[test]
fn a_version_dropped_past_the_expiry_ends_the_call_with_bounty_expired() {
    let r = round(1, vec![Plan::Drop]);
    let world = r.s.w.svm.clone();
    r.net.on_send(move |signing, nth| {
        if signing == 0 && nth == 1 {
            let mut svm = lock(&world);
            let mut clock = svm.get_sysvar::<solana_clock::Clock>();
            clock.unix_timestamp = EXPIRY;
            svm.set_sysvar(&clock);
        }
    });
    let before = r.s.w.snapshot(&[r.bounty, r.party.address]);
    wrong_phase(r.solve(), ProgramError::BountyExpired);
    assert_eq!(r.net.signings(), 1, "nothing is signed after the expiry");
    assert!(r.s.record(&r.bounty, &r.party.address).is_none());
    let after = r.s.w.snapshot(&[r.bounty, r.party.address]);
    assert_eq!(
        before.balances, after.balances,
        "nothing moved: the version never landed"
    );
}

#[test]
fn a_dropped_first_send_is_resent_unchanged() {
    let r = round(1, vec![Plan::DropFirstSend]);
    let won = r.solve_proved();
    assert_eq!(won.outcome, ProofOutcome::Won);
    assert_eq!(r.net.signings(), 1);
    let sent = r.net.sent();
    assert!(sent.len() >= 2);
    assert!(sent
        .iter()
        .all(|(_, tx)| tx.signatures == sent[0].1.signatures));
    assert_eq!(r.paid_to_pot(), SOL_PRIZE);
}

// ---------------------------------------------------------------------------------------------
// A version that landed without being seen
// ---------------------------------------------------------------------------------------------

#[test]
fn a_hidden_win_is_found_by_the_reread_and_the_call_succeeds_naming_no_signature() {
    let r = round(2, vec![Plan::Hide]);
    let capture = Capture::default();
    let result = r.solve_with_progress(&capture).unwrap();
    assert!(
        result.transaction().is_none(),
        "no signature is named for it"
    );
    let SolveResult::Proved(won) = result else {
        panic!("proved")
    };
    assert_eq!(won.outcome, ProofOutcome::WonEarlier);
    assert!(won.transaction.is_none());
    assert_eq!(won.prize, SOL_PRIZE);
    assert_eq!(won.scheme, SCHEME);
    assert_eq!(won.proof_len, 192);
    assert_eq!(won.winner_record, winner_pda(&r.bounty, &r.party.address).0);
    assert_eq!(
        r.net.signings(),
        1,
        "nothing more is signed after the win is found"
    );
    assert_eq!(r.paid_to_pot(), SOL_PRIZE, "paid once");
    assert_eq!(r.probe.calls(), 1);
    assert!(r.s.record(&r.bounty, &r.party.address).is_some());
    // It ended as a success, and said that no transaction of its own landed.
    assert!(
        !capture
            .reports()
            .iter()
            .any(|p| matches!(p, Progress::Reached { .. })),
        "no status was ever seen"
    );
}

#[test]
fn the_wallets_own_win_from_elsewhere_takes_the_slot_while_a_version_is_in_flight() {
    // One winner: the late version of the first signature lands, and the second one fails with
    // BountyFull, because the program looks for a full bounty first. Two winners: AlreadyWon.
    for (winners, error) in [
        (1u8, ProgramError::BountyFull),
        (2, ProgramError::AlreadyWon),
    ] {
        let r = round(winners, vec![Plan::Hold, Plan::Land]);
        let won = r.solve_proved();
        assert_eq!(won.outcome, ProofOutcome::WonEarlier, "{winners} winners");
        assert!(won.transaction.is_none());
        assert_eq!(r.net.signings(), 2, "{winners} winners");
        assert_eq!(r.paid_to_pot(), SOL_PRIZE, "paid once, {winners} winners");
        assert_eq!(r.s.w.bounty_view(&r.bounty).winners_len, 1);
        // The second version really failed on chain with this error.
        let second = &r.net.distinct()[1];
        let statuses = r
            .net
            .get_signature_statuses(&[second.signatures[0]])
            .unwrap()
            .statuses;
        let status = statuses[0].clone().expect("the second version ran");
        assert_eq!(
            status.error.and_then(|e| e.program_error()),
            Some(error),
            "{winners} winners"
        );
    }
}

#[test]
fn a_win_that_fails_with_already_won_or_bounty_full_is_read_back_only_when_the_record_shows_it() {
    // Another wallet's win is not this wallet's: the program's answer stands. The slot is taken
    // by another wallet between the last read and the send.
    let r = round(1, vec![Plan::Land]);
    let other = r.s.prover_solver("other", &[dynamic(&Probe::real())]);
    let bounty = r.bounty;
    let solver_client = other.client.clone();
    let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let flag = done.clone();
    r.net.on_send(move |signing, nth| {
        if signing == 0 && nth == 1 && !flag.swap(true, std::sync::atomic::Ordering::SeqCst) {
            solver_client
                .solve(&bounty, &solution(2))
                .expect("the other wins first");
        }
    });
    let failed = program_error(r.solve(), ProgramError::BountyFull);
    assert_eq!(failed.program_error(), Some(ProgramError::BountyFull));
    assert!(r.s.record(&r.bounty, &r.party.address).is_none());
    assert!(r.s.record(&r.bounty, &other.address()).is_some());
    assert_eq!(r.paid_to_pot(), SOL_PRIZE, "paid once, to the other wallet");
}

// ---------------------------------------------------------------------------------------------
// Another wallet takes the last slot, or the bounty is gone
// ---------------------------------------------------------------------------------------------

fn take_the_last_slot_on_the_first_send(r: &Round) -> Solver {
    let other = r.s.prover_solver("other", &[dynamic(&Probe::real())]);
    let client = other.client.clone();
    let bounty = r.bounty;
    r.net.on_send(move |signing, nth| {
        if signing == 0 && nth == 1 {
            client.solve(&bounty, &solution(2)).expect("the other wins");
        }
    });
    other
}

#[test]
fn another_wallet_takes_the_last_slot_while_a_version_is_dropped() {
    let r = round(1, vec![Plan::Drop, Plan::Land]);
    let other = take_the_last_slot_on_the_first_send(&r);
    invalid_state(r.solve(), StateReason::BountyFull);
    assert_eq!(
        r.net.signings(),
        1,
        "nothing more is sent once the bounty is full"
    );
    assert!(r.s.record(&r.bounty, &r.party.address).is_none());
    assert!(r.s.record(&r.bounty, &other.address()).is_some());
    assert_eq!(r.paid_to_pot(), SOL_PRIZE, "one prize, to the other wallet");
    assert_eq!(r.probe.calls(), 1, "the proof was made once");
}

#[test]
fn the_bounty_closed_and_gone_while_a_version_is_dropped_ends_the_call_with_a_typed_error() {
    let r = round(1, vec![Plan::Drop, Plan::Land]);
    let other = r.s.prover_solver("other", &[dynamic(&Probe::real())]);
    let (client, bounty, creator) = (other.client.clone(), r.bounty, r.s.client.clone());
    r.net.on_send(move |signing, nth| {
        if signing == 0 && nth == 1 {
            client.solve(&bounty, &solution(2)).expect("the other wins");
            creator
                .close_bounty(&bounty)
                .expect("and the creator closes");
        }
    });
    invalid_account(r.solve(), AccountReason::NotFound);
    assert_eq!(r.net.signings(), 1);
    assert!(!r.s.w.exists(&r.bounty));
    assert!(r.s.record(&r.bounty, &r.party.address).is_none());
}

// ---------------------------------------------------------------------------------------------
// An abort after signing
// ---------------------------------------------------------------------------------------------

fn aborting_call(r: &Round) -> Result<SolveResult> {
    let abort = AbortSignal::new();
    let trigger = abort.clone();
    r.net.on_sent(move |signing, nth| {
        if signing == 0 && nth == 1 {
            trigger.abort();
        }
    });
    r.client.solve_with(
        Solve::new(r.bounty, &solution(2)),
        &ActionOptions {
            abort,
            ..ActionOptions::default()
        },
    )
}

#[test]
fn an_abort_after_signing_is_an_unknown_outcome_with_the_signature() {
    let r = round(1, vec![Plan::Drop]);
    match err_of(aborting_call(&r)) {
        Error::OutcomeUnknown(unknown) => {
            assert!(
                matches!(unknown.cause, Error::Aborted),
                "{:?}",
                unknown.cause
            );
            assert_eq!(unknown.attempts.len(), 1);
            assert_eq!(
                unknown.attempts[0].signature,
                r.net.distinct()[0].signatures[0]
            );
            assert!(unknown.created.is_none());
        }
        other => panic!("expected OutcomeUnknown, got {other:?}"),
    }
    assert_eq!(r.paid_to_pot(), 0);
}

#[test]
fn an_abort_after_the_transaction_landed_is_unknown_and_a_second_call_finds_the_win() {
    let r = round(2, vec![Plan::Hide]);
    assert!(matches!(
        err_of(aborting_call(&r)),
        Error::OutcomeUnknown(_)
    ));
    assert_eq!(r.paid_to_pot(), SOL_PRIZE, "it landed, and was paid");
    // A new call by the wallet finds the win and sends nothing.
    let fresh = Probe::never();
    let sent = r.s.sent();
    let client =
        r.s.w
            .builder()
            .wallet(r.party.signer())
            .prover(fresh.clone())
            .build()
            .unwrap();
    invalid_state(
        client.solve(&r.bounty, &solution(2)),
        StateReason::AlreadyWon,
    );
    assert_eq!((fresh.calls(), r.s.sent()), (0, sent));
    assert_eq!(r.paid_to_pot(), SOL_PRIZE, "paid once");
}

#[test]
fn an_unknown_outcome_that_took_the_only_slot_is_followed_by_already_won_not_bounty_full() {
    let r = round(1, vec![Plan::Hide]);
    assert!(matches!(
        err_of(aborting_call(&r)),
        Error::OutcomeUnknown(_)
    ));
    assert_eq!(r.paid_to_pot(), SOL_PRIZE, "it landed, and was paid");
    assert_eq!(
        r.s.w.bounty_view(&r.bounty).winners_len,
        1,
        "the bounty is full"
    );
    let fresh = Probe::never();
    let sent = r.s.sent();
    let client =
        r.s.w
            .builder()
            .wallet(r.party.signer())
            .prover(fresh.clone())
            .build()
            .unwrap();
    invalid_state(
        client.solve(&r.bounty, &solution(2)),
        StateReason::AlreadyWon,
    );
    assert_eq!((fresh.calls(), r.s.sent()), (0, sent));
    assert_eq!(r.paid_to_pot(), SOL_PRIZE, "paid once");
}

// ---------------------------------------------------------------------------------------------
// Time and fees
// ---------------------------------------------------------------------------------------------

#[test]
fn the_proving_time_is_measured_around_the_prover() {
    let s = Scene::devnet(Asset::Sol);
    let bounty = s.create_proof(1, 1).bounty;
    let real = ArkworksGroth16::new();
    let probe = Probe::answering(move |i| {
        std::thread::sleep(Duration::from_millis(300));
        real.prove(i)
    });
    let a = s.prover_solver("a", &[dynamic(&probe)]);
    let won = s.win(&a, &bounty, &solution(2));
    assert!(
        won.proving_time >= Duration::from_millis(300),
        "{:?}",
        won.proving_time
    );
    assert!(won.proving_time < Duration::from_secs(60));
}

#[test]
fn the_priority_fee_of_every_version_stays_under_the_cap() {
    let r = round(1, vec![Plan::Drop, Plan::Drop, Plan::Land]);
    let capture = Capture::default();
    let mut options = capture.options();
    options.max_priority_fee_lamports = Some(1_000);
    r.client
        .solve_with(Solve::new(r.bounty, &solution(2)), &options)
        .unwrap();
    let fees: Vec<(u64, bool)> = capture
        .reports()
        .iter()
        .filter_map(|p| match p {
            Progress::Signed {
                fee_lamports,
                capped,
                ..
            } => Some((*fee_lamports, *capped)),
            _ => None,
        })
        .collect();
    assert_eq!(fees.len(), 3);
    for (fee, _) in &fees {
        assert!(
            *fee <= FEE_PER_SIGNATURE + 1_000,
            "fee {fee} above the base plus the cap"
        );
        assert!(*fee >= FEE_PER_SIGNATURE);
    }
}
