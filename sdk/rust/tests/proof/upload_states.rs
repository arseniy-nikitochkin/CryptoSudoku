//! What happens to an upload when the bounty changes under a `solve`, when the call is stopped, and
//! what `recover_rent`, the listings and the reports say about it (spec 7.5 "Proofs that are
//! uploaded" and "Winner records", 15.10).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};

use solana_account::Account;
use solana_address::Address;
use solana_signature::Signature;
use solana_signer::Signer;
use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::scene::*;
use crate::support::*;
use crate::upload_landing::*;
use crate::upload_support::*;
use crate::world::*;

fn nothing_left(r: &Rig) {
    assert!(
        !upload_exists(&r.s, &r.bounty, &r.me.address),
        "the upload is closed"
    );
}

/// No `close_proof_upload` of its own was sent: another client may still be writing the upload.
#[track_caller]
fn no_close_sent(r: &Rig) {
    let alone = r
        .txs()
        .iter()
        .filter(|tx| discriminators(tx) == vec![CLOSE_UPLOAD])
        .count();
    assert_eq!(alone, 0, "the call did not close the upload");
}

fn no_write_after(r: &Rig, count: usize) {
    assert!(r.writes().len() <= count, "{:?}", r.writes());
}

/// Runs `change` on the chain when the `n`th send goes out, once.
fn at_send(r: &Rig, n: usize, change: impl Fn(&Hand) + Send + Sync + 'static) {
    let hand = r.hand.clone();
    r.net.tap.before_send(move |i, _| {
        if i == n {
            change(&hand);
        }
    });
}

// ---------------------------------------------------------------------------------------------
// The bounty changes while the proof is written
// ---------------------------------------------------------------------------------------------

#[test]
fn a_bounty_that_fills_while_the_upload_opens_gets_a_typed_answer_no_writes_and_a_closed_upload() {
    let r = Rig::short(4, vec![]);
    let bounty = r.bounty;
    at_send(&r, 0, move |h| h.fill(&bounty));
    invalid_state(r.solve(), StateReason::BountyFull);
    assert_eq!(r.writes().len(), 0, "no more writes");
    assert_eq!(r.count(SUBMIT_UPLOADED_SOL), 0);
    nothing_left(&r);
}

#[test]
fn a_bounty_that_expires_while_the_upload_opens_gets_a_typed_answer_and_a_closed_upload() {
    let r = Rig::short(4, vec![]);
    at_send(&r, 0, |h| h.warp_to(EXPIRY));
    wrong_phase(r.solve(), ProgramError::BountyExpired);
    assert_eq!(r.writes().len(), 0);
    nothing_left(&r);
}

#[test]
fn a_bounty_that_is_gone_while_the_upload_opens_gets_a_typed_answer_and_a_closed_upload() {
    let r = Rig::short(4, vec![]);
    let bounty = r.bounty;
    at_send(&r, 0, move |h| h.remove(&bounty));
    invalid_account(r.solve(), AccountReason::NotFound);
    assert_eq!(r.writes().len(), 0);
    nothing_left(&r);
}

#[test]
fn a_bounty_made_again_at_its_address_is_not_the_one_the_proof_was_made_for() {
    let r = Rig::short(4, vec![]);
    let bounty = r.bounty;
    at_send(&r, 0, move |h| {
        // Another instance: the creation slot differs.
        h.patch(&bounty, |d| {
            d[124..132].copy_from_slice(&7u64.to_le_bytes())
        });
    });
    invalid_account(r.solve(), AccountReason::NotFound);
    assert_eq!(r.writes().len(), 0);
    nothing_left(&r);
}

#[test]
fn a_bounty_that_fills_between_two_rounds_stops_the_writes() {
    // Ten parts, the first version of the first four lost: the second look is after them.
    let mut script = vec![Plan::Land];
    script.extend(std::iter::repeat_n(Plan::Drop, 4));
    let r = Rig::short(10, script);
    let bounty = r.bounty;
    // The fifth send of a write: after the first four are out.
    at_send(&r, 5, move |h| h.fill(&bounty));
    invalid_state(r.solve(), StateReason::BountyFull);
    // Each of the ten parts was signed once and none again: the look saw the full bounty.
    let mut offsets = r.writes();
    offsets.sort_unstable();
    assert_eq!(offsets, (0..10).map(|i| i * CHUNK).collect::<Vec<_>>());
    assert_eq!(r.count(SUBMIT_UPLOADED_SOL), 0);
    nothing_left(&r);
}

#[test]
fn a_win_of_this_wallet_while_the_upload_is_written_ends_the_call_as_an_earlier_win() {
    let r = Rig::short(4, vec![]);
    let (bounty, me) = (r.bounty, r.me.address);
    at_send(&r, 0, move |h| {
        let slot = u64::from_le_bytes(
            h.account(&bounty).unwrap().data[124..132]
                .try_into()
                .unwrap(),
        );
        let record = WinnerRecordSpec {
            bounty,
            solver: me,
            bounty_created_slot: slot,
        };
        h.put(
            &record.address(),
            Account {
                lamports: 10_000_000,
                data: record.to_bytes(),
                owner: program_id(),
                executable: false,
                rent_epoch: 0,
            },
        );
    });
    let capture = Capture::default();
    let won = proved(r.solve_with(&capture));
    assert_eq!(won.outcome, ProofOutcome::WonEarlier);
    assert!(
        won.transaction.is_none(),
        "it names no signature for a win it did not land"
    );
    assert_eq!(r.writes().len(), 0, "no more writes");
    assert_eq!(r.count(SUBMIT_UPLOADED_SOL), 0);
    nothing_left(&r);
    assert_eq!(capture.ended(), vec![(Action::Solve, Outcome::NotSent)]);
}

// ---------------------------------------------------------------------------------------------
// Another client changes the upload
// ---------------------------------------------------------------------------------------------

#[test]
fn an_upload_closed_by_another_client_ends_the_call_with_upload_changed() {
    let r = Rig::short(4, vec![]);
    let (bounty, me) = (r.bounty, r.me.address);
    // The open is send 0; the first write goes out as send 1.
    at_send(&r, 1, move |h| h.remove(&upload_pda(&bounty, &me).0));
    invalid_state(r.solve(), StateReason::UploadChanged);
    assert_eq!(r.count(SUBMIT_UPLOADED_SOL), 0);
    no_close_sent(&r);
}

#[test]
fn an_upload_resized_by_another_client_ends_the_call_with_upload_changed() {
    for delta in [-500i64, 500] {
        let r = Rig::short(4, vec![]);
        let (bounty, me) = (r.bounty, r.me.address);
        at_send(&r, 1, move |h| {
            h.patch(&upload_pda(&bounty, &me).0, |d| {
                let len = (d.len() as i64 + delta) as usize;
                d.resize(len, 0);
            });
        });
        invalid_state(r.solve(), StateReason::UploadChanged);
        assert_eq!(r.count(SUBMIT_UPLOADED_SOL), 0, "delta {delta}");
        no_close_sent(&r);
        assert!(
            upload_exists(&r.s, &r.bounty, &r.me.address),
            "the upload stays: another client may be writing it"
        );
    }
}

/// Runs `change` on the chain just before the first submission goes out.
fn at_submission(r: &Rig, change: impl Fn(&Hand) + Send + Sync + 'static) {
    let hand = r.hand.clone();
    let once = AtomicBool::new(false);
    r.net.tap.before_send(move |_, tx| {
        if discriminators(tx).contains(&SUBMIT_UPLOADED_SOL) && !once.swap(true, Ordering::SeqCst) {
            change(&hand);
        }
    });
}

#[test]
fn an_upload_closed_between_the_last_look_and_the_submission_is_upload_changed_and_nothing_is_closed(
) {
    // Spec 7.5: the submission fails because the upload is gone (its owner is not the program's);
    // the call looks at the upload again and reports the change instead of the program's error.
    let r = Rig::short(4, vec![]);
    let (bounty, me) = (r.bounty, r.me.address);
    at_submission(&r, move |h| h.remove(&upload_pda(&bounty, &me).0));
    invalid_state(r.solve(), StateReason::UploadChanged);
    assert_eq!(r.count(SUBMIT_UPLOADED_SOL), 1, "one submission, refused");
    no_close_sent(&r);
    assert_eq!(r.writes().len(), 4, "the parts were written once each");
}

#[test]
fn an_upload_closed_and_opened_again_by_another_client_is_upload_changed_and_is_not_closed() {
    // The same, and by the look the other client has opened the upload again, of another size:
    // the call ends with `UploadChanged` and leaves it, because that client is writing it.
    let r = Rig::short(4, vec![]);
    let (bounty, me) = (r.bounty, r.me.address);
    let upload = upload_pda(&bounty, &me).0;
    let saved: Arc<Mutex<Option<Account>>> = Arc::new(Mutex::new(None));
    let keep = saved.clone();
    at_submission(&r, move |h| {
        *keep.lock().unwrap() = h.account(&upload);
        h.remove(&upload);
    });
    let (hand, reopen) = (r.hand.clone(), saved.clone());
    let done = AtomicBool::new(false);
    r.net.tap.fail_reads(move |_, addresses| {
        // The first look after the submission went out: the other client has opened it by now.
        let gone = hand.account(&upload).is_none_or(|a| a.data.is_empty());
        let closed = reopen.lock().unwrap().clone();
        if let (true, true, Some(mut account)) = (addresses.contains(&upload), gone, closed) {
            if !done.swap(true, Ordering::SeqCst) {
                let len = account.data.len() + 500;
                account.data.resize(len, 0);
                hand.put(&upload, account);
            }
        }
        None
    });
    invalid_state(r.solve(), StateReason::UploadChanged);
    assert_eq!(r.count(SUBMIT_UPLOADED_SOL), 1);
    no_close_sent(&r);
    assert!(
        upload_exists(&r.s, &r.bounty, &r.me.address),
        "the upload of the other client stays"
    );
}

// ---------------------------------------------------------------------------------------------
// Abort, unknown outcomes and refused signatures
// ---------------------------------------------------------------------------------------------

#[test]
fn an_abort_while_proving_sends_nothing_and_opens_nothing() {
    let s = Scene::devnet(Asset::Sol);
    let bounty = create_stark(&s, 1, 1);
    let options = ActionOptions::default();
    let abort = options.abort.clone();
    let probe = Probe::new(STARK, &[2], move |_| {
        abort.abort();
        Ok(short_proof(2))
    });
    let me = s.prover_solver("b", &[dynamic(&probe)]);
    let sent = s.sent();
    let result = me
        .client
        .solve_with(Solve::new(bounty, &solution(2)), &options);
    assert!(matches!(result, Err(Error::Aborted)), "{result:?}");
    assert_eq!(
        s.sent(),
        sent,
        "no transaction exists yet, so nothing is unknown"
    );
    assert!(!upload_exists(&s, &bounty, &me.address()));
}

#[test]
fn an_abort_at_each_stage_ends_with_an_unknown_outcome_and_leaves_the_upload_to_recover_rent() {
    // Stage by the kind of the send that triggers it: the opening, a write, the submission.
    for (stage, pick) in [("open", 0usize), ("write", 2), ("submit", 4)] {
        let r = Rig::short(3, vec![]);
        let options = ActionOptions::default();
        let abort = options.abort.clone();
        r.net.tap.before_send(move |i, _| {
            if i == pick {
                abort.abort();
            }
        });
        let result = r
            .net
            .client
            .solve_with(Solve::new(r.bounty, &solution(2)), &options);
        match result {
            Err(Error::OutcomeUnknown(unknown)) => {
                assert!(!unknown.attempts.is_empty(), "{stage}");
                assert!(matches!(unknown.cause, Error::Aborted), "{stage}");
            }
            other => panic!("{stage}: expected OutcomeUnknown, got {other:?}"),
        }
        // The call did not close the upload: a signature may still land.
        let alone = r
            .txs()
            .iter()
            .filter(|tx| discriminators(tx) == vec![CLOSE_UPLOAD])
            .count();
        assert_eq!(alone, 0, "{stage}: no close of its own");
        if upload_exists(&r.s, &r.bounty, &r.me.address) {
            // `recover_rent` closes it, from a client that does not abort.
            let client = r.s.w.client(&r.me);
            let got = client.recover_rent(&r.bounty).unwrap();
            assert_eq!(got.account, RentAccount::ProofUpload, "{stage}");
            nothing_left(&r);
        }
    }
}

struct Refusing {
    inner: solana_keypair::Keypair,
    signs: std::sync::atomic::AtomicUsize,
    refuse_from: usize,
}

impl Signer for Refusing {
    fn try_pubkey(&self) -> std::result::Result<Address, solana_signer::SignerError> {
        Ok(self.inner.pubkey())
    }

    fn try_sign_message(
        &self,
        message: &[u8],
    ) -> std::result::Result<solana_signature::Signature, solana_signer::SignerError> {
        if self.signs.fetch_add(1, Ordering::SeqCst) >= self.refuse_from {
            return Err(solana_signer::SignerError::UserCancel("no".to_owned()));
        }
        Ok(self.inner.sign_message(message))
    }

    fn is_interactive(&self) -> bool {
        false
    }
}

#[test]
fn a_refused_signature_ends_the_call_and_leaves_the_upload_for_recover_rent() {
    // The wallet signs the opening and the writes, and refuses the submission.
    let s = Scene::devnet(Asset::Sol);
    let bounty = create_stark(&s, 1, 1);
    let me = s.w.party("a", 10 * SOL);
    let probe = fake_prover(short_proof(2));
    let signer = Refusing {
        inner: me.keypair.insecure_clone(),
        signs: Default::default(),
        refuse_from: 3,
    };
    let client =
        s.w.builder()
            .wallet(Arc::new(signer))
            .prover(dynamic(&probe))
            .build()
            .unwrap();
    match err_of(solve_it(&client, &bounty)) {
        Error::SigningFailed(_) => {}
        other => panic!("expected SigningFailed, got {other:?}"),
    }
    assert!(
        upload_exists(&s, &bounty, &me.address),
        "the signer is not asked again to close it"
    );
    let got = s.w.client(&me).recover_rent(&bounty).unwrap();
    assert_eq!(got.account, RentAccount::ProofUpload);
}

#[test]
fn a_signature_refused_in_the_middle_of_a_write_round_lands_the_earlier_writes_and_signs_nothing_after(
) {
    // Spec 7.5 step 2. Six parts. The wallet signs the opening and two writes, and refuses the third.
    let r = Rig::short(6, vec![]);
    let proof = short_proof(6);
    let signer = Arc::new(Refusing {
        inner: r.me.keypair.insecure_clone(),
        signs: Default::default(),
        refuse_from: 3,
    });
    let client =
        r.s.w
            .builder()
            .transport(r.net.tap.clone())
            .wallet(signer.clone())
            .prover(dynamic(&r.probe))
            .build()
            .unwrap();
    match err_of(solve_it(&client, &r.bounty)) {
        Error::SigningFailed(_) => {}
        other => panic!("expected SigningFailed, got {other:?}"),
    }
    // The opening, two writes and the refused attempt: nothing was asked of the signer after it.
    assert_eq!(signer.signs.load(Ordering::SeqCst), 4);
    let mut offsets = r.writes();
    offsets.sort_unstable();
    assert_eq!(offsets, vec![0, CHUNK]);
    // Both writes had landed when the call returned, and nothing else is in the upload.
    let held = r.upload().expect("the upload is kept");
    assert_eq!(held[..2 * CHUNK], proof[..2 * CHUNK]);
    assert!(held[2 * CHUNK..].iter().all(|b| *b == 0));
    assert_eq!(r.count(SUBMIT_UPLOADED_SOL), 0);
    no_close_sent(&r);
    let got = r.s.w.client(&r.me).recover_rent(&r.bounty).unwrap();
    assert_eq!(got.account, RentAccount::ProofUpload);
}

#[test]
fn a_close_that_fails_leaves_the_calls_own_result_and_the_upload() {
    let r = Rig::short(2, vec![]);
    r.net.tap.fail_sends(|_, tx| {
        (discriminators(tx) == vec![CLOSE_UPLOAD])
            .then(|| SendError::Rejected("the node is down".into()))
    });
    let failed = program_error(r.solve(), ProgramError::InvalidProofLength);
    assert!(failed.failure.is_some());
    assert!(
        upload_exists(&r.s, &r.bounty, &r.me.address),
        "closing is an attempt"
    );
    // And it can be closed later.
    let got = r.s.w.client(&r.me).recover_rent(&r.bounty).unwrap();
    assert_eq!(got.account, RentAccount::ProofUpload);
}

// ---------------------------------------------------------------------------------------------
// One solve at a time
// ---------------------------------------------------------------------------------------------

/// A prover that says when it has started and waits to be let go.
fn blocking_prover(proof: Vec<u8>) -> (Arc<Probe>, mpsc::Receiver<()>, mpsc::Sender<()>) {
    let (started_tx, started_rx) = mpsc::channel();
    let (go_tx, go_rx) = mpsc::channel::<()>();
    let go_rx = Mutex::new(go_rx);
    let started_tx = Mutex::new(started_tx);
    let probe = Probe::new(STARK, &[2], move |_| {
        let _ = lock(&started_tx).send(());
        let _ = lock(&go_rx).recv();
        Ok(proof.clone())
    });
    (probe, started_rx, go_tx)
}

#[test]
fn a_second_solve_of_the_same_client_or_a_clone_is_refused_before_it_proves() {
    let s = Scene::devnet(Asset::Sol);
    let bounty = create_stark(&s, 1, 1);
    let me = s.w.party("a", 10 * SOL);
    let (probe, started, go) = blocking_prover(short_proof(2));
    let client =
        s.w.builder()
            .wallet(me.signer())
            .prover(dynamic(&probe))
            .build()
            .unwrap();
    let clone = client.clone();
    let sent_before = s.sent();
    let first = {
        let client = client.clone();
        std::thread::spawn(move || solve_it(&client, &bounty))
    };
    started.recv().unwrap();
    assert_eq!(probe.calls(), 1);
    for who in [&client, &clone] {
        match err_of(solve_it(who, &bounty)) {
            Error::UploadInUse { bounty: b, solver } => {
                assert_eq!((b, solver), (bounty, me.address));
            }
            other => panic!("expected UploadInUse, got {other:?}"),
        }
    }
    assert_eq!(probe.calls(), 1, "refused before proving");
    // Nothing was sent by the refused calls.
    assert_eq!(s.w.recording().count(), sent_before);
    go.send(()).unwrap();
    go.send(()).unwrap(); // and one more, for the call that follows
                          // The short proof is refused by the verifier, not by anything else.
    program_error(first.join().unwrap(), ProgramError::InvalidProofLength);
    // Released once the call ended: the same client can solve again and is not refused as in use.
    let again = solve_it(&client, &bounty);
    assert!(
        !matches!(again, Err(Error::UploadInUse { .. })),
        "{again:?}"
    );
}

#[test]
fn recover_rent_is_refused_while_a_solve_of_the_client_uses_the_upload_in_both_forms() {
    let s = Scene::devnet(Asset::Sol);
    let bounty = create_stark(&s, 1, 1);
    let me = s.w.party("a", 10 * SOL);
    put_upload(&s, &bounty, &me.address, &short_proof(2));
    let (probe, started, go) = blocking_prover(short_proof(2));
    let client =
        s.w.builder()
            .wallet(me.signer())
            .prover(dynamic(&probe))
            .build()
            .unwrap();
    let first = {
        let client = client.clone();
        std::thread::spawn(move || solve_it(&client, &bounty))
    };
    started.recv().unwrap();
    let sent = s.sent();
    assert!(matches!(
        err_of(client.recover_rent(&bounty)),
        Error::UploadInUse { .. }
    ));
    assert!(matches!(
        err_of(client.instructions().recover_rent(&bounty)),
        Error::UploadInUse { .. }
    ));
    assert_eq!(s.sent(), sent);
    assert!(
        upload_exists(&s, &bounty, &me.address),
        "nothing was closed"
    );
    go.send(()).unwrap();
    let _ = first.join().unwrap();
}

#[test]
fn recover_rent_of_a_winner_record_is_not_refused_while_a_solve_of_the_client_is_proving() {
    // Only an upload is claimed (spec 7.5): the leftover record of an earlier instance at the
    // address, found while the solve of the new instance is still proving, closes.
    let s = Scene::devnet(Asset::Sol);
    let first = create_stark(&s, 1, 1);
    let (a, _) = stark_solver(&s, "a");
    proved(solve_it(&a.client, &first));
    s.client.close_bounty(&first).unwrap();
    s.w.warp_to(NOW + 50);
    let bounty = create_stark(&s, 1, 1);
    assert_eq!(bounty, first, "the same address, a new instance");
    let (probe, started, go) = blocking_prover(short_proof(2));
    let client =
        s.w.builder()
            .wallet(a.p.signer())
            .prover(dynamic(&probe))
            .build()
            .unwrap();
    let solving = {
        let client = client.clone();
        std::thread::spawn(move || solve_it(&client, &bounty))
    };
    started.recv().unwrap();
    let built = client.instructions().recover_rent(&bounty);
    assert!(built.is_ok(), "{built:?}");
    let got = client.recover_rent(&bounty).unwrap();
    assert_eq!(got.account, RentAccount::WinnerRecord);
    go.send(()).unwrap();
    program_error(solving.join().unwrap(), ProgramError::InvalidProofLength);
}

#[test]
fn recover_rent_of_a_submission_is_not_refused_while_a_solve_of_the_client_is_proving() {
    // A Submission of a commit-reveal instance at the address is left; the new instance is a
    // proof bounty that this wallet is proving for.
    let s = Scene::devnet(Asset::Sol);
    let first = s.create(1, 1);
    let (a, _) = stark_solver(&s, "a");
    a.client.commit(&first.bounty, &solution(2)).unwrap();
    s.w.warp_to(RD + 100);
    s.client.close_bounty(&first.bounty).unwrap();
    s.w.warp_to(RD + 200);
    let bounty = create_stark(&s, 1, 1);
    assert_eq!(bounty, first.bounty, "the same address, a new instance");
    let (probe, started, go) = blocking_prover(short_proof(2));
    let client =
        s.w.builder()
            .wallet(a.p.signer())
            .prover(dynamic(&probe))
            .build()
            .unwrap();
    let solving = {
        let client = client.clone();
        std::thread::spawn(move || solve_it(&client, &bounty))
    };
    started.recv().unwrap();
    let built = client.instructions().recover_rent(&bounty);
    assert!(built.is_ok(), "{built:?}");
    let got = client.recover_rent(&bounty).unwrap();
    assert_eq!(got.account, RentAccount::Submission);
    go.send(()).unwrap();
    program_error(solving.join().unwrap(), ProgramError::InvalidProofLength);
}

#[test]
fn the_upload_is_released_after_a_failure_and_after_a_prover_that_panics() {
    let s = Scene::devnet(Asset::Sol);
    let bounty = create_stark(&s, 1, 1);
    let me = s.w.party("a", 10 * SOL);
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let c = calls.clone();
    let probe = Probe::new(STARK, &[2], move |_| {
        match c.fetch_add(1, Ordering::SeqCst) {
            0 => Err(ProverError::Failed("no".into())),
            1 => panic!("a prover that panics"),
            _ => Ok(short_proof(1)),
        }
    });
    let client =
        s.w.builder()
            .wallet(me.signer())
            .prover(dynamic(&probe))
            .build()
            .unwrap();
    assert!(matches!(
        err_of(solve_it(&client, &bounty)),
        Error::Prover { .. }
    ));
    let second = solve_it(&client, &bounty);
    assert!(
        !matches!(second, Err(Error::UploadInUse { .. })),
        "{second:?}"
    );
    // A third call proves again and runs to the verifier's answer.
    program_error(solve_it(&client, &bounty), ProgramError::InvalidProofLength);
    assert_eq!(calls.load(Ordering::SeqCst), 3);
}

#[test]
fn a_prover_that_returns_more_than_the_largest_proof_is_a_prover_error_and_nothing_is_sent() {
    let s = Scene::devnet(Asset::Sol);
    let bounty = create_stark(&s, 1, 1);
    for len in [48_661usize, 60_000] {
        let me = s.prover_solver("a", &[dynamic(&fake_prover(pattern(len, 1)))]);
        let sent = s.sent();
        match err_of(solve_it(&me.client, &bounty)) {
            Error::Prover { .. } => {}
            other => panic!("{len}: expected a prover error, got {other:?}"),
        }
        assert_eq!(s.sent(), sent, "{len}: nothing was sent");
        assert!(!upload_exists(&s, &bounty, &me.address()));
    }
}

#[test]
fn the_instruction_form_of_solve_refuses_the_stark_scheme_before_proving() {
    let s = Scene::devnet(Asset::Sol);
    let bounty = create_stark(&s, 1, 1);
    let probe = Probe::never();
    let real = Probe::new(STARK, &[2], |_| {
        Err(ProverError::Failed("must not run".into()))
    });
    let me = s.prover_solver("a", &[dynamic(&real), dynamic(&probe)]);
    let sent = s.sent();
    invalid_state(
        me.client.instructions().solve(&bounty, &solution(2)),
        StateReason::UploadRequired,
    );
    assert_eq!(real.calls(), 0, "refused before proving");
    assert_eq!(s.sent(), sent);
}

// ---------------------------------------------------------------------------------------------
// recover_rent and the listings
// ---------------------------------------------------------------------------------------------

#[test]
fn recover_rent_closes_a_proof_upload_at_any_time_and_returns_its_rent() {
    let s = Scene::devnet(Asset::Sol);
    let bounty = create_stark(&s, 2, 1);
    let me = s.w.party("a", 10 * SOL);
    let client = s.w.client(&me);
    for when in [NOW, EXPIRY - 1, EXPIRY + 100] {
        s.w.warp_to(when.max(s.w.unix()));
        let upload = put_upload(&s, &bounty, &me.address, &pattern(3_000, 1));
        let rent = s.w.balance(&upload);
        let before = s.w.snapshot(&[me.address, upload]);
        let got = client.recover_rent(&bounty).unwrap();
        assert_eq!(got.account, RentAccount::ProofUpload);
        assert_eq!(got.rent_returned, rent);
        let fee = s.fee(&got.transaction);
        s.w.assert_changes(
            "recover_rent of an upload",
            &before,
            &[
                (me.address, sol(i128::from(rent) - fee)),
                (upload, sol(-i128::from(rent))),
            ],
        );
        assert!(!s.w.exists(&upload));
    }
    // The instruction form builds the same close.
    put_upload(&s, &bounty, &me.address, &pattern(100, 1));
    let built = client.instructions().recover_rent(&bounty).unwrap();
    let ixs = built.instructions;
    assert_eq!(ixs.len(), 1);
    assert_eq!(ixs[0].data, vec![CLOSE_UPLOAD]);
}

#[test]
fn recover_rent_closes_the_upload_before_the_submission_before_the_record() {
    let s = Scene::devnet(Asset::Sol);
    // A bounty address where no bounty exists, with all three of the solver's accounts on it.
    let bounty = Address::new_unique();
    let me = s.w.party("a", 10 * SOL);
    let upload = put_upload(&s, &bounty, &me.address, &pattern(500, 2));
    let submission = s.w.put_submission(&SubmissionSpec {
        bounty,
        solver: me.address,
        state: COMMITTED,
        commitment: [7; 32],
        seq: 1,
        bounty_created_slot: 5,
    });
    let record = s.w.put_winner_record(&WinnerRecordSpec {
        bounty,
        solver: me.address,
        bounty_created_slot: 5,
    });
    let client = s.w.client(&me);
    let mut order = Vec::new();
    for _ in 0..3 {
        let got = client.recover_rent(&bounty).unwrap();
        order.push(got.account);
    }
    assert_eq!(
        order,
        vec![
            RentAccount::ProofUpload,
            RentAccount::Submission,
            RentAccount::WinnerRecord
        ]
    );
    for a in [upload, submission, record] {
        assert!(!s.w.exists(&a));
    }
}

#[test]
fn list_proof_uploads_finds_a_solvers_uploads_on_every_bounty_and_skips_malformed_ones() {
    let s = Scene::devnet(Asset::Sol);
    let a = s.w.party("a", SOL);
    let b = s.w.party("b", SOL);
    let (x, y, z) = (
        Address::new_unique(),
        Address::new_unique(),
        Address::new_unique(),
    );
    let ua = put_upload(&s, &x, &a.address, &pattern(1_000, 1));
    let ub = put_upload(&s, &y, &a.address, &pattern(2_000, 2));
    let _other = put_upload(&s, &z, &b.address, &pattern(300, 3));
    // Malformed: a version the SDK does not read, and a header cut short.
    let bad_version = put_upload(&s, &Address::new_unique(), &a.address, &pattern(10, 4));
    Hand(s.w.svm.clone()).patch(&bad_version, |d| d[1] = 9);
    let short = put_upload(&s, &Address::new_unique(), &a.address, &pattern(10, 5));
    Hand(s.w.svm.clone()).patch(&short, |d| d.truncate(60));
    let client = s.w.client(&a);
    let mut found = client.list_proof_uploads(&a.address).unwrap();
    found.sort_by_key(|u| u.proof_len);
    assert_eq!(found.len(), 2, "{found:?}");
    assert_eq!(
        (
            found[0].address,
            found[0].bounty,
            found[0].solver,
            found[0].proof_len
        ),
        (ua, x, a.address, 1_000)
    );
    assert_eq!(found[0].lamports, s.w.rent(HEADER + 1_000));
    assert_eq!(
        (found[1].address, found[1].bounty, found[1].proof_len),
        (ub, y, 2_000)
    );
    let theirs = client.list_proof_uploads(&b.address).unwrap();
    assert_eq!(theirs.len(), 1);
    assert_eq!(theirs[0].bounty, z);
    assert!(client
        .list_proof_uploads(&Address::new_unique())
        .unwrap()
        .is_empty());
}

// ---------------------------------------------------------------------------------------------
// Reports, and what never appears
// ---------------------------------------------------------------------------------------------

#[test]
fn the_reports_of_a_win_name_each_kind_of_transaction_the_parts_and_the_end() {
    let s = Scene::devnet(Asset::Sol);
    let bounty = create_stark(&s, 1, 1);
    let (a, _) = stark_solver(&s, "a");
    let capture = Capture::default();
    let won = match a
        .client
        .solve_with(Solve::new(bounty, &solution(2)), &capture.options())
        .unwrap()
    {
        SolveResult::Proved(p) => p,
        other => panic!("{other:?}"),
    };
    let parts = parts_of(won.proof_len, CHUNK);
    let reports = capture.reports();
    let uploaded: Vec<(u32, u32)> = reports
        .iter()
        .filter_map(|p| match p {
            Progress::Uploaded { written, parts } => Some((*written, *parts)),
            _ => None,
        })
        .collect();
    assert_eq!(uploaded.first(), Some(&(0, parts as u32)));
    assert_eq!(uploaded.last(), Some(&(parts as u32, parts as u32)));
    // Proving comes before the first signature; the end is the last report but finalization.
    let first_signed = reports
        .iter()
        .position(|p| matches!(p, Progress::Signed { .. }))
        .unwrap();
    let proved_at = reports
        .iter()
        .position(|p| matches!(p, Progress::Proved { .. }))
        .unwrap();
    assert!(proved_at < first_signed);
    let ended: Vec<_> = reports
        .iter()
        .filter(|p| matches!(p, Progress::Ended { .. }))
        .collect();
    assert_eq!(ended.len(), 1);
    // Every write has its own transaction number, and each landed.
    let mut writes = std::collections::HashSet::new();
    for p in &reports {
        if let Progress::Signed {
            transaction, label, ..
        } = p
        {
            if *label == TransactionLabel::WriteProofUpload {
                writes.insert(*transaction);
            }
        }
    }
    assert_eq!(writes.len(), parts);
}

#[test]
fn neither_the_solution_nor_the_proof_appears_in_a_debug_text_an_error_or_a_report() {
    let proof = pattern(24_212 + 32 * 4, 42);
    let r = Rig::with(|_| proof.clone(), vec![]);
    let capture = Capture::default();
    let result = r.solve_with(&capture);
    let mut texts = vec![format!("{result:?}")];
    if let Err(e) = &result {
        texts.push(e.to_string());
    }
    texts.extend(capture.reports().iter().map(|p| format!("{p:?}")));
    texts.push(format!("{:?}", r.net.client));
    let secret_solution = [format!("{:?}", solution(2)), digits_of(&solution(2))];
    let secret_proof = [
        format!("{:?}", &proof[..32]),
        format!("{:?}", &proof[proof.len() - 32..]),
    ];
    for text in &texts {
        for needle in secret_solution.iter().chain(secret_proof.iter()) {
            assert!(!text.contains(needle.as_str()), "{needle} is in {text}");
        }
    }
    // The prover's input, printed, leaves the solution out too.
    let abort = AbortSignal::new();
    let input = ProveInput {
        box_side: 2,
        givens: &givens(2),
        solution: &solution(2),
        wallet: r.me.address,
        abort: &abort,
    };
    let text = format!("{input:?}");
    for needle in &secret_solution {
        assert!(!text.contains(needle.as_str()), "{text}");
    }
}

fn digits_of(cells: &[u8]) -> String {
    cells.iter().map(|c| char::from(b'0' + c)).collect()
}

#[allow(dead_code)]
fn unused(_: &AtomicBool) {}

#[test]
fn a_bounty_that_is_full_before_the_upload_is_opened_sends_nothing_at_all() {
    let r = Rig::short(4, vec![]);
    let (hand, bounty) = (r.hand.clone(), r.bounty);
    let sent = r.s.sent();
    // The first look at the chain is the first read that names the upload.
    let upload = upload_pda(&bounty, &r.me.address).0;
    r.net.tap.fail_reads(move |_, addresses| {
        if addresses.contains(&upload) {
            hand.fill(&bounty);
        }
        None
    });
    invalid_state(r.solve(), StateReason::BountyFull);
    assert_eq!(
        r.s.sent(),
        sent,
        "no opening, no write, and no close of an upload that is not there"
    );
}

#[test]
fn each_look_is_at_or_after_the_slot_of_the_last_transaction_that_landed() {
    let r = Rig::short(5, vec![]);
    let capture = Capture::default();
    let _ = r.solve_with(&capture);
    let slots = |label: TransactionLabel| -> Vec<u64> {
        let signed: Vec<(u64, Signature)> = capture
            .reports()
            .iter()
            .filter_map(|p| match p {
                Progress::Signed {
                    label: l,
                    signature,
                    transaction,
                    ..
                } if *l == label => Some((*transaction, *signature)),
                _ => None,
            })
            .collect();
        capture
            .reports()
            .iter()
            .filter_map(|p| match p {
                Progress::Reached {
                    signature, slot, ..
                } if signed.iter().any(|(_, s)| s == signature) => Some(*slot),
                _ => None,
            })
            .collect()
    };
    let opened = slots(TransactionLabel::OpenProofUpload)
        .into_iter()
        .max()
        .unwrap();
    let written = slots(TransactionLabel::WriteProofUpload)
        .into_iter()
        .max()
        .unwrap();
    let upload = upload_pda(&r.bounty, &r.me.address).0;
    let looks: Vec<Option<u64>> =
        r.s.w
            .recording()
            .account_requests()
            .into_iter()
            .filter(|(addresses, _)| addresses.len() == 4 && addresses[3] == upload)
            .map(|(_, options)| options.min_context_slot)
            .collect();
    assert!(looks.len() >= 3, "{looks:?}");
    assert!(
        looks[1].is_some_and(|m| m >= opened),
        "after the opening: {looks:?} vs {opened}"
    );
    assert!(
        looks.last().unwrap().is_some_and(|m| m >= written),
        "after the last write: {looks:?} vs {written}"
    );
}

#[test]
fn an_abort_between_two_looks_leaves_the_upload_open_and_does_not_close_it() {
    let r = Rig::short(3, vec![]);
    let options = ActionOptions::default();
    let abort = options.abort.clone();
    let upload = upload_pda(&r.bounty, &r.me.address).0;
    let looks = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    // The second look, after the opening has landed, is the one that is aborted.
    r.net.tap.fail_reads(move |_, addresses| {
        if addresses.contains(&upload) && looks.fetch_add(1, Ordering::SeqCst) == 1 {
            abort.abort();
        }
        None
    });
    let result = r
        .net
        .client
        .solve_with(Solve::new(r.bounty, &solution(2)), &options);
    assert!(matches!(result, Err(Error::Aborted)), "{result:?}");
    assert!(
        upload_exists(&r.s, &r.bounty, &r.me.address),
        "an abort leaves the upload"
    );
    let alone = r
        .txs()
        .iter()
        .filter(|tx| discriminators(tx) == vec![CLOSE_UPLOAD])
        .count();
    assert_eq!(alone, 0);
    assert_eq!(r.writes().len(), 0);
}

#[test]
fn a_submission_refused_for_its_length_is_followed_by_a_second_look_at_the_upload() {
    // The submission is refused with `InvalidProofLength` (the proof is too short). Between the
    // last look and the send, an upload of another length took the place of the proof's: the
    // second look finds it changed (spec 7.5, step 3).
    let r = Rig::short(2, vec![]);
    let (hand, bounty, me) = (r.hand.clone(), r.bounty, r.me.address);
    let once = Arc::new(AtomicBool::new(false));
    r.net.tap.before_send(move |_, tx| {
        if discriminators(tx).contains(&SUBMIT_UPLOADED_SOL) && !once.swap(true, Ordering::SeqCst) {
            hand.patch(&upload_pda(&bounty, &me).0, |d| d.truncate(d.len() - 40));
        }
    });
    invalid_state(r.solve(), StateReason::UploadChanged);
    no_close_sent(&r);
    assert!(upload_exists(&r.s, &r.bounty, &r.me.address));
}

#[test]
fn the_look_after_the_open_demands_the_slot_the_open_landed_in() {
    // Spec 7.5 step 2: a look is at or after the last landed transaction. The open lands 25 slots
    // after the first look, and a node that lags answers a look that does not demand that slot
    // with an upload that is not there yet; that must not end the call as `UploadChanged`.
    let r = Rig::short(4, vec![]);
    let upload = upload_pda(&r.bounty, &r.me.address).0;
    let (hand, tap) = (r.hand.clone(), r.net.tap.clone());
    r.net.tap.before_send(move |i, _| {
        if i == 0 {
            hand.advance(25);
            tap.lag(upload, hand.slot());
        }
    });
    let capture = Capture::default();
    // The short proof is refused by the verifier: the call got as far as the submission.
    program_error(r.solve_with(&capture), ProgramError::InvalidProofLength);
    let looks: Vec<Option<u64>> = r
        .net
        .tap
        .account_reads()
        .into_iter()
        .filter(|(addresses, _)| addresses.contains(&upload))
        .map(|(_, min)| min)
        .collect();
    let signed = signed_reports(&capture);
    let open = signed
        .iter()
        .find(|s| s.1 == TransactionLabel::OpenProofUpload)
        .expect("the upload was opened")
        .0;
    let landed = capture
        .reports()
        .into_iter()
        .find_map(|p| match p {
            Progress::Reached {
                transaction, slot, ..
            } if transaction == open => Some(slot),
            _ => None,
        })
        .expect("the open landed");
    assert!(
        looks[1].is_some_and(|min| min >= landed),
        "the look after the open asks for slot {landed} or later: {looks:?}"
    );
}
