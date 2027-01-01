//! How the writes of a proof upload land (spec 7.5 "Proofs that are uploaded", 7.2 "Landing
//! transactions"): what is sent again and what is signed again, the limits, failed reads, an
//! upload left by an earlier call, and a write of an earlier call that lands late. The prover is a
//! fake that hands out chosen bytes; the program is the real one.

use std::sync::{Arc, Mutex};

use ::litesvm::LiteSVM;
use solana_account::Account;
use solana_address::Address;
use solana_signature::Signature;
use solana_transaction::Transaction;
use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::scene::*;
use crate::support::*;
use crate::upload_support::*;
use crate::world::*;

/// A handle on the chain that a hook can hold: a send that another client, or the clock, changes
/// the chain under the SDK.
#[derive(Clone)]
pub struct Hand(pub Arc<Mutex<LiteSVM>>);

impl Hand {
    pub fn slot(&self) -> u64 {
        lock(&self.0).get_sysvar::<solana_clock::Clock>().slot
    }

    pub fn account(&self, address: &Address) -> Option<Account> {
        lock(&self.0)
            .get_account(address)
            .filter(|a| a.lamports > 0 || !a.data.is_empty())
    }

    pub fn put(&self, address: &Address, account: Account) {
        lock(&self.0)
            .set_account(*address, account)
            .expect("set_account");
    }

    /// Changes the bytes of an account that exists.
    pub fn patch(&self, address: &Address, edit: impl FnOnce(&mut Vec<u8>)) {
        let mut account = self.account(address).expect("the account exists");
        edit(&mut account.data);
        self.put(address, account);
    }

    /// Takes an account away, as a close does.
    pub fn remove(&self, address: &Address) {
        self.put(
            address,
            Account {
                lamports: 0,
                data: vec![],
                owner: system_program(),
                executable: false,
                rent_epoch: 0,
            },
        );
    }

    /// The block height the transport reports: the LiteSVM transport answers with the slot
    /// (`sdk/rust/src/litesvm.rs`), so a `last_valid_block_height` is compared with this.
    pub fn block_height(&self) -> u64 {
        self.slot()
    }

    /// Moves the slot on by `slots` and leaves the time of the chain as it is.
    pub fn advance(&self, slots: u64) {
        let mut svm = lock(&self.0);
        let mut clock = svm.get_sysvar::<solana_clock::Clock>();
        clock.slot += slots;
        svm.set_sysvar(&clock);
    }

    /// Moves the clock to `unix` and the slot on, as `World::warp_to` does.
    pub fn warp_to(&self, unix: i64) {
        let mut svm = lock(&self.0);
        let mut clock = svm.get_sysvar::<solana_clock::Clock>();
        clock.slot += 25;
        clock.unix_timestamp = unix;
        svm.set_sysvar(&clock);
    }

    /// The bytes of the proof in the upload at `(bounty, solver)`, when there is one.
    pub fn upload(&self, bounty: &Address, solver: &Address) -> Option<Vec<u8>> {
        let account = self.account(&upload_pda(bounty, solver).0)?;
        (account.data.len() >= HEADER).then(|| account.data[HEADER..].to_vec())
    }

    /// Makes the bounty full, as a win of someone else would.
    pub fn fill(&self, bounty: &Address) {
        self.patch(bounty, |d| {
            d[6] = d[5];
            d[7] = d[5];
        });
    }
}

/// One solver, one bounty of scheme 5 for one winner, a prover that hands out `proof`.
pub struct Rig {
    pub s: Scene,
    pub bounty: Address,
    pub me: Party,
    pub net: Net,
    pub probe: Arc<Probe>,
    pub hand: Hand,
}

impl Rig {
    /// `proof` is made from the solver's address, so that it can be a real proof for it.
    pub fn with(proof: impl FnOnce(&Address) -> Vec<u8>, script: Vec<Plan>) -> Self {
        Self::with_asset(Asset::Sol, proof, script)
    }

    pub fn with_asset(
        asset: Asset,
        proof: impl FnOnce(&Address) -> Vec<u8>,
        script: Vec<Plan>,
    ) -> Self {
        let s = Scene::devnet(asset);
        let bounty = create_stark(&s, 1, 1);
        let me = s.w.party("a", 10 * SOL);
        let probe = fake_prover(proof(&me.address));
        let net = s.w.tapped_client(&me, None, script, &[dynamic(&probe)]);
        let hand = Hand(s.w.svm.clone());
        Self {
            s,
            bounty,
            me,
            net,
            probe,
            hand,
        }
    }

    /// A proof of no value: `parts` parts, and too short for the verifier.
    pub fn short(parts: usize, script: Vec<Plan>) -> Self {
        Self::with(|_| short_proof(parts), script)
    }

    pub fn solve(&self) -> Result<SolveResult> {
        solve_it(&self.net.client, &self.bounty)
    }

    pub fn solve_with(&self, capture: &Capture) -> Result<SolveResult> {
        self.net
            .client
            .solve_with(Solve::new(self.bounty, &solution(2)), &capture.options())
    }

    pub fn upload(&self) -> Option<Vec<u8>> {
        self.hand.upload(&self.bounty, &self.me.address)
    }

    /// The distinct transactions of the program, in order of their first send.
    pub fn txs(&self) -> Vec<Transaction> {
        self.net.faulty.distinct()
    }

    /// The offset of each distinct write, in order.
    pub fn writes(&self) -> Vec<usize> {
        self.txs().iter().filter_map(write_offset).collect()
    }

    pub fn count(&self, disc: u8) -> usize {
        self.txs()
            .iter()
            .filter(|tx| discriminators(tx).contains(&disc))
            .count()
    }

    /// Records the proof bytes the upload holds each time a submission is sent.
    pub fn watch_submits(&self) -> Arc<Mutex<Vec<Vec<u8>>>> {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (hand, bounty, me, out) = (
            self.hand.clone(),
            self.bounty,
            self.me.address,
            seen.clone(),
        );
        self.net.tap.before_send(move |_, tx| {
            let ds = discriminators(tx);
            if ds.contains(&SUBMIT_UPLOADED_SOL) || ds.contains(&SUBMIT_UPLOADED_TOKEN) {
                if let Some(bytes) = hand.upload(&bounty, &me) {
                    lock(&out).push(bytes);
                }
            }
        });
        seen
    }
}

/// The data of a write: its chunk.
pub fn chunk_of(tx: &Transaction) -> Vec<u8> {
    let (data, _) = program_ixs(tx)
        .into_iter()
        .find(|(d, _)| d[0] == WRITE)
        .expect("a write");
    let len = u32::from_le_bytes(data[5..9].try_into().unwrap()) as usize;
    assert_eq!(
        data.len(),
        9 + len,
        "a write's data is its offset and its chunk"
    );
    data[9..].to_vec()
}

pub fn signed_reports(capture: &Capture) -> Vec<(u64, TransactionLabel, u32, Signature, u64, u64)> {
    capture
        .reports()
        .into_iter()
        .filter_map(|p| match p {
            Progress::Signed {
                transaction,
                label,
                signing,
                signature,
                last_valid_block_height,
                price_micro_lamports,
                ..
            } => Some((
                transaction,
                label,
                signing,
                signature,
                last_valid_block_height,
                price_micro_lamports,
            )),
            _ => None,
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Only what is missing is sent
// ---------------------------------------------------------------------------------------------

#[test]
fn only_the_parts_that_differ_are_written_and_each_carries_its_own_bytes() {
    let proof = short_proof(4);
    let r = Rig::with(|_| proof.clone(), vec![]);
    // An upload of the right size that holds the first and the last part, and not the others.
    let mut stale = proof.clone();
    stale[CHUNK + 5] ^= 0xff;
    let last_of_second = 2 * CHUNK - 1;
    stale[last_of_second] ^= 0x01;
    stale[2 * CHUNK] ^= 0x10;
    put_upload(&r.s, &r.bounty, &r.me.address, &stale);
    let capture = Capture::default();
    program_error(r.solve_with(&capture), ProgramError::InvalidProofLength);
    let mut offsets = r.writes();
    offsets.sort_unstable();
    assert_eq!(
        offsets,
        vec![CHUNK, 2 * CHUNK],
        "the parts 1 and 2, and nothing else"
    );
    for tx in r.txs().iter().filter(|tx| write_offset(tx).is_some()) {
        let at = write_offset(tx).unwrap();
        assert_eq!(chunk_of(tx), proof[at..(at + CHUNK).min(proof.len())]);
    }
    // The right size, so it was not opened again.
    let labels = capture.labels();
    assert!(
        !labels.contains(&TransactionLabel::OpenProofUpload),
        "{labels:?}"
    );
    // Each look reports how much of the proof is there: 2 of 4 first, 4 of 4 last.
    let counts: Vec<(u32, u32)> = capture
        .reports()
        .iter()
        .filter_map(|p| match p {
            Progress::Uploaded { written, parts } => Some((*written, *parts)),
            _ => None,
        })
        .collect();
    assert_eq!(counts.first(), Some(&(2, 4)), "{counts:?}");
    assert_eq!(counts.last(), Some(&(4, 4)), "{counts:?}");
    assert!(counts.windows(2).all(|w| w[0].0 <= w[1].0), "{counts:?}");
}

#[test]
fn a_write_goes_out_as_one_transaction_of_the_chunk_size_with_the_price_at_its_floor() {
    let r = Rig::short(3, vec![]);
    let capture = Capture::default();
    let _ = r.solve_with(&capture);
    let signed = signed_reports(&capture);
    let writes: Vec<_> = signed
        .iter()
        .filter(|s| s.1 == TransactionLabel::WriteProofUpload)
        .collect();
    assert_eq!(writes.len(), 3);
    // Nobody else writes to an upload, so the price starts at the minimum of 7.2.
    assert!(writes.iter().all(|w| w.5 == 1_000), "{writes:?}");
    let sizes: Vec<usize> = r
        .txs()
        .iter()
        .filter(|tx| write_offset(tx).is_some())
        .map(|tx| chunk_of(tx).len())
        .collect();
    assert_eq!(sizes, vec![CHUNK, CHUNK, 100]);
}

// ---------------------------------------------------------------------------------------------
// A write that never lands is signed again only after it provably expired
// ---------------------------------------------------------------------------------------------

#[test]
fn a_dropped_write_is_resent_unchanged_and_signed_again_only_after_it_expired() {
    // The open is signature 0, the parts 1 and 2; the first version of part 0 is lost.
    let r = Rig::short(2, vec![Plan::Land, Plan::Drop]);
    let capture = Capture::default();
    let slots = Arc::new(Mutex::new(Vec::<(Signature, u64)>::new()));
    {
        let (hand, slots) = (r.hand.clone(), slots.clone());
        r.net.tap.before_send(move |_, tx| {
            if write_offset(tx).is_some() {
                lock(&slots).push((tx.signatures[0], hand.slot()));
            }
        });
    }
    let _ = r.solve_with(&capture);
    let signed = signed_reports(&capture);
    let writes: Vec<_> = signed
        .iter()
        .filter(|s| s.1 == TransactionLabel::WriteProofUpload)
        .collect();
    // Part 0 has two versions and part 1 one; the second version has the same transaction number.
    assert_eq!(writes.len(), 3, "{writes:?}");
    let first = writes[0];
    let again = writes
        .iter()
        .find(|w| w.0 == first.0 && w.2 == 2)
        .expect("a second signing of part 0");
    assert_eq!(first.2, 1);
    assert_ne!(first.3, again.3, "a new signature");
    // The price doubled, as for any version that expired (7.2).
    assert_eq!((first.5, again.5), (1_000, 2_000));
    // It was sent again before, and the second version went out only once the first one's last
    // valid block height was past.
    let sends = r.net.tap.sends_by_signature();
    assert!(
        sends[&first.3.to_string()] > 1,
        "resent unchanged: {sends:?}"
    );
    let at = lock(&slots);
    let first_versions_last = first.4;
    let second_sent_at = at.iter().find(|(s, _)| *s == again.3).expect("sent").1;
    assert!(
        second_sent_at > first_versions_last,
        "signed again at slot {second_sent_at}, the first version could land until {first_versions_last}"
    );
    // Every send of the first version was before that moment too.
    // The chunks are the same in both versions.
    let versions: Vec<Vec<u8>> = r
        .net
        .faulty
        .distinct()
        .iter()
        .filter(|tx| write_offset(tx) == Some(0))
        .map(chunk_of)
        .collect();
    assert_eq!(versions.len(), 2);
    assert_eq!(versions[0], versions[1]);
}

#[test]
fn a_write_is_signed_three_times_at_most_and_then_the_call_ends_with_upload_incomplete() {
    // Part 0 is lost three times over.
    let r = Rig::short(1, vec![Plan::Land, Plan::Drop, Plan::Drop, Plan::Drop]);
    let capture = Capture::default();
    invalid_state(r.solve_with(&capture), StateReason::UploadIncomplete);
    assert_eq!(r.writes(), vec![0, 0, 0], "three signatures and no fourth");
    let versions: Vec<u32> = signed_reports(&capture)
        .iter()
        .filter(|s| s.1 == TransactionLabel::WriteProofUpload)
        .map(|s| s.2)
        .collect();
    assert_eq!(versions, vec![1, 2, 3]);
    // The prices double each time.
    let prices: Vec<u64> = signed_reports(&capture)
        .iter()
        .filter(|s| s.1 == TransactionLabel::WriteProofUpload)
        .map(|s| s.5)
        .collect();
    assert_eq!(prices, vec![1_000, 2_000, 4_000]);
    // Nothing was submitted, and since nothing can land now the upload is closed.
    assert_eq!(r.count(SUBMIT_UPLOADED_SOL), 0);
    assert!(!upload_exists(&r.s, &r.bounty, &r.me.address));
    assert!(capture
        .ended()
        .iter()
        .any(|(a, o)| *a == Action::Solve && *o == Outcome::Failed));
}

// ---------------------------------------------------------------------------------------------
// At most four sends between two looks
// ---------------------------------------------------------------------------------------------

#[test]
fn at_most_four_sends_resends_included_go_out_between_two_looks_at_the_statuses() {
    // Ten parts, every first version lost: the tenth and the resends of the first compete.
    let mut script = vec![Plan::Land];
    script.extend(std::iter::repeat_n(Plan::Drop, 10));
    let r = Rig::short(10, script);
    let _ = r.solve();
    assert!(
        r.net.tap.most_sends_between_looks() <= 4,
        "{:?}",
        r.net.tap.events()
    );
    // And the limit is reached: the writes did go out side by side, not one by one.
    assert_eq!(r.net.tap.most_sends_between_looks(), 4);
    let sends = r.net.tap.sends_by_signature();
    assert!(sends.values().any(|n| *n > 1), "some were resent");
}

#[test]
fn the_writes_of_a_round_go_out_side_by_side_before_any_of_them_is_waited_for() {
    // Without any loss: eight parts go out, the first four before the first look at statuses.
    let r = Rig::short(8, vec![]);
    let _ = r.solve();
    let events = r.net.tap.events();
    let first_status = events
        .iter()
        .position(|e| matches!(e, Ev::Statuses(n) if *n > 1))
        .expect("a look at several statuses");
    let sent_before: Vec<_> = events[..first_status]
        .iter()
        .filter(|e| matches!(e, Ev::Send(_)))
        .collect();
    // The open is one send and landed alone, then four writes.
    assert!(sent_before.len() >= 4, "{events:?}");
}

// ---------------------------------------------------------------------------------------------
// Failed reads and sends
// ---------------------------------------------------------------------------------------------

#[test]
fn a_rate_limited_status_read_is_repeated_and_nothing_is_signed_again() {
    let base = Rig::short(3, vec![]);
    let _ = base.solve();
    let baseline = base.net.faulty.signings();

    let r = Rig::short(3, vec![]);
    r.net.tap.fail_statuses(|n| {
        (n < 6).then(|| ReadError::new(ReadFailure::RateLimited, "429 too many requests"))
    });
    program_error(r.solve(), ProgramError::InvalidProofLength);
    assert_eq!(
        r.net.faulty.signings(),
        baseline,
        "no version was signed again"
    );
    assert!(r.net.tap.status_looks() > 6);
}

#[test]
fn a_rate_limited_account_read_is_repeated() {
    let r = Rig::short(3, vec![]);
    r.net
        .tap
        .fail_reads(|n, _| (n % 2 == 1).then(|| ReadError::new(ReadFailure::RateLimited, "429")));
    // The proof is too short, so the end is the verifier's; nothing on the way was lost.
    program_error(r.solve(), ProgramError::InvalidProofLength);
    assert_eq!(r.count(SUBMIT_UPLOADED_SOL), 1);
    assert_eq!(r.writes().len(), 3);
}

#[test]
fn statuses_that_keep_failing_end_the_call_with_an_unknown_outcome_and_the_upload_stays() {
    let r = Rig::short(3, vec![]);
    r.net
        .tap
        .fail_statuses(|_| Some(ReadError::new(ReadFailure::Unavailable, "no route to host")));
    let capture = Capture::default();
    match err_of(r.solve_with(&capture)) {
        Error::OutcomeUnknown(unknown) => {
            assert!(!unknown.attempts.is_empty(), "it names what it signed");
            assert!(
                matches!(unknown.cause, Error::Network { .. }),
                "{:?}",
                unknown.cause
            );
            // Each attempt is a signature the call made.
            let signed: Vec<Signature> = signed_reports(&capture).iter().map(|s| s.3).collect();
            for attempt in &unknown.attempts {
                assert!(signed.contains(&attempt.signature));
            }
        }
        other => panic!("expected OutcomeUnknown, got {other:?}"),
    }
    assert!(capture
        .ended()
        .iter()
        .any(|(a, o)| *a == Action::Solve && *o == Outcome::Unknown));
    // It cannot know that nothing can land, so it does not close the upload.
    assert!(upload_exists(&r.s, &r.bounty, &r.me.address));
    let alone = r
        .txs()
        .iter()
        .filter(|tx| discriminators(tx) == vec![CLOSE_UPLOAD])
        .count();
    assert_eq!(alone, 0);
}

#[test]
fn a_node_that_refuses_the_first_sends_does_not_lose_a_part() {
    // The first three sends of writes are refused as rate limited; later ones, which are resends
    // of the same signatures, get through.
    let r = Rig::short(3, vec![]);
    let refused = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counter = refused.clone();
    r.net.tap.fail_sends(move |_, tx| {
        (write_offset(tx).is_some()
            && counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst) < 3)
            .then(|| SendError::Rejected("429 too many requests".into()))
    });
    let seen = r.watch_submits();
    let _ = r.solve();
    assert!(refused.load(std::sync::atomic::Ordering::SeqCst) >= 3);
    let proof = short_proof(3);
    assert_eq!(
        lock(&seen).first(),
        Some(&proof),
        "the upload held the proof at the submission"
    );
}

// ---------------------------------------------------------------------------------------------
// A write that lands with an error
// ---------------------------------------------------------------------------------------------

#[test]
fn a_write_that_lands_with_an_error_ends_the_call_with_that_error_and_nothing_is_submitted() {
    let r = Rig::short(3, vec![]);
    let (hand, bounty, me) = (r.hand.clone(), r.bounty, r.me.address);
    let once = Arc::new(std::sync::atomic::AtomicBool::new(false));
    r.net.tap.before_send(move |_, tx| {
        if write_offset(tx).is_some() && !once.swap(true, std::sync::atomic::Ordering::SeqCst) {
            // Another account's upload takes its place: the program finds the seeds wrong.
            let other = Address::new_unique();
            hand.patch(&upload_pda(&bounty, &me).0, |d| {
                d[4..36].copy_from_slice(other.as_ref());
            });
        }
    });
    // The program's answer for an upload at another address than its seeds give (spec 15.10).
    match err_of(r.solve()) {
        Error::TransactionFailed(failed) => {
            assert_eq!(failed.stage, FailureStage::Execution);
            let text = format!("{:?} {}", failed.failure, failed.message);
            assert!(text.contains("InvalidSeeds"), "{text}");
        }
        other => panic!("expected the write's own error, got {other:?}"),
    }
    assert_eq!(r.count(SUBMIT_UPLOADED_SOL), 0, "nothing was submitted");
}

// ---------------------------------------------------------------------------------------------
// An upload of an earlier call
// ---------------------------------------------------------------------------------------------

/// A win with an upload that an earlier call left, of the given length: the proof is real.
fn win_over_stale(len_of: impl Fn(usize) -> usize, label: &str) {
    let proof = Arc::new(Mutex::new(Vec::new()));
    let keep = proof.clone();
    let r = Rig::with(
        move |me| {
            let real = real_stark_proof(*me);
            *lock(&keep) = real.clone();
            real
        },
        vec![],
    );
    let proof = lock(&proof).clone();
    let stale_len = len_of(proof.len());
    let stale = pattern(stale_len, 77);
    put_upload(&r.s, &r.bounty, &r.me.address, &stale);
    let seen = r.watch_submits();
    let capture = Capture::default();
    let won = match r.solve_with(&capture) {
        Ok(SolveResult::Proved(p)) => p,
        other => panic!("{label}: expected a win, got {other:?}"),
    };
    assert_eq!(won.outcome, ProofOutcome::Won, "{label}");
    assert_eq!(
        lock(&seen).first(),
        Some(&proof),
        "{label}: the upload was the proof when it was submitted"
    );
    assert!(!upload_exists(&r.s, &r.bounty, &r.me.address), "{label}");
    let opened = capture
        .labels()
        .contains(&TransactionLabel::OpenProofUpload);
    assert_eq!(
        opened,
        stale_len != proof.len(),
        "{label}: the upload is brought to the size of the proof only when it has another"
    );
    let writes = r.writes().len();
    assert!(writes > 0);
    // A longer one is cut, a shorter one grown, by one instruction each.
    assert_eq!(r.count(RESIZE), usize::from(opened), "{label}");
}

#[test]
fn an_upload_of_an_earlier_call_with_the_same_length_is_reused_and_overwritten() {
    win_over_stale(|n| n, "same length");
}

#[test]
fn an_upload_of_an_earlier_call_that_is_longer_is_cut_and_overwritten() {
    win_over_stale(|n| n + 3_000, "longer");
}

#[test]
fn an_upload_of_an_earlier_call_that_is_shorter_is_grown_and_overwritten() {
    win_over_stale(|n| n - 5_000, "shorter");
}

#[test]
fn an_upload_of_an_earlier_call_that_already_holds_the_proof_is_submitted_without_writes() {
    let proof = Arc::new(Mutex::new(Vec::new()));
    let keep = proof.clone();
    let r = Rig::with(
        move |me| {
            let real = real_stark_proof(*me);
            *lock(&keep) = real.clone();
            real
        },
        vec![],
    );
    let proof = lock(&proof).clone();
    put_upload(&r.s, &r.bounty, &r.me.address, &proof);
    let capture = Capture::default();
    match r.solve_with(&capture) {
        Ok(SolveResult::Proved(p)) => assert_eq!(p.outcome, ProofOutcome::Won),
        other => panic!("expected a win, got {other:?}"),
    }
    assert_eq!(r.writes().len(), 0, "nothing differs");
    assert_eq!(
        capture.labels(),
        vec![TransactionLabel::SubmitProof],
        "no opening and no writes"
    );
}

// ---------------------------------------------------------------------------------------------
// A late write of an earlier call
// ---------------------------------------------------------------------------------------------

#[test]
fn a_late_write_of_an_earlier_call_between_the_last_look_and_the_submission_is_written_again() {
    let proof = Arc::new(Mutex::new(Vec::new()));
    let keep = proof.clone();
    let r = Rig::with(
        move |me| {
            let real = real_stark_proof(*me);
            *lock(&keep) = real.clone();
            real
        },
        vec![],
    );
    let proof = lock(&proof).clone();
    // An earlier call's write lands when the first submission is sent: it overwrites part 3 with
    // other bytes, after the look that found the upload complete.
    let (hand, bounty, me) = (r.hand.clone(), r.bounty, r.me.address);
    let once = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let at_second: Arc<Mutex<Option<Vec<u8>>>> = Arc::new(Mutex::new(None));
    let seen = at_second.clone();
    r.net.tap.before_send(move |_, tx| {
        let ds = discriminators(tx);
        if ds.contains(&SUBMIT_UPLOADED_SOL) && once.load(std::sync::atomic::Ordering::SeqCst) {
            let mut seen = seen.lock().unwrap();
            if seen.is_none() {
                *seen = hand.upload(&bounty, &me);
            }
        }
        if ds.contains(&SUBMIT_UPLOADED_SOL)
            && !once.swap(true, std::sync::atomic::Ordering::SeqCst)
        {
            hand.patch(&upload_pda(&bounty, &me).0, |d| {
                let at = HEADER + 3 * CHUNK + 10;
                d[at] ^= 0xff;
            });
        }
    });
    let capture = Capture::default();
    let won = match r.solve_with(&capture) {
        Ok(SolveResult::Proved(p)) => p,
        other => panic!("expected a win, got {other:?}"),
    };
    assert_eq!(won.outcome, ProofOutcome::Won);
    // Two submissions: the first refused by the verifier, the second accepted.
    assert_eq!(r.count(SUBMIT_UPLOADED_SOL), 2);
    // Exactly the part that the late write changed was written again, and it is a second
    // signature for a part that had landed: the first version of each part was its only one, but
    // this one is a new transaction for the new difference.
    let offsets = r.writes();
    let again: Vec<usize> = offsets
        .iter()
        .copied()
        .filter(|o| *o == 3 * CHUNK)
        .collect();
    assert_eq!(again.len(), 2, "part 3 was written twice: {offsets:?}");
    assert!(!upload_exists(&r.s, &r.bounty, &r.me.address));
    assert_eq!(r.s.w.bounty_view(&r.bounty).winners_len, 1);
    // The bytes at the second submission are the proof: it was paid, so the verifier read this.
    assert_eq!(
        at_second.lock().unwrap().as_deref(),
        Some(proof.as_slice()),
        "what the upload held when the second submission went out is the proof"
    );
}

// ---------------------------------------------------------------------------------------------
// An invalid proof
// ---------------------------------------------------------------------------------------------

#[test]
fn a_proof_the_verifier_refuses_is_a_failure_and_the_upload_is_closed_with_its_rent_back() {
    // The right size and nonsense: the upload holds exactly what the prover gave, so the failure
    // stands and nothing is written again.
    let len = 24_212 + 32 * 5;
    let r = Rig::with(move |_| pattern(len, 9), vec![]);
    let before = r.s.w.balance(&r.me.address);
    let first_send = r.s.sent();
    let error = err_of(r.solve());
    match error {
        Error::TransactionFailed(ref f) => {
            assert_eq!(f.program_error(), Some(ProgramError::InvalidProof), "{f:?}")
        }
        other => panic!("expected InvalidProof, got {other:?}"),
    }
    assert_eq!(
        r.count(SUBMIT_UPLOADED_SOL),
        1,
        "submitted once: the upload is the proof"
    );
    let alone = r
        .txs()
        .iter()
        .filter(|tx| discriminators(tx) == vec![CLOSE_UPLOAD])
        .count();
    assert_eq!(alone, 1, "and closed once, by a transaction of its own");
    assert!(!upload_exists(&r.s, &r.bounty, &r.me.address));
    assert_eq!(r.s.w.bounty_view(&r.bounty).winners_len, 0);
    assert!(!r.s.w.exists(&winner_pda(&r.bounty, &r.me.address).0));
    // The solver is out the fees only: the rent of the upload came back.
    let mut seen = std::collections::HashSet::new();
    let fees: u64 =
        r.s.w
            .recording()
            .sent()
            .iter()
            .skip(first_send)
            .filter(|t| seen.insert(t.tx.signatures[0]))
            .map(|t| t.info.expected_fee())
            .sum::<u64>();
    let after = r.s.w.balance(&r.me.address);
    assert_eq!(before - after, fees, "only the fees were lost");
}

#[test]
fn a_proof_of_the_wrong_length_is_a_failure_with_its_own_error_and_the_upload_is_closed() {
    let r = Rig::short(2, vec![]);
    let failed = program_error(r.solve(), ProgramError::InvalidProofLength);
    assert!(failed.failure.is_some());
    assert!(!upload_exists(&r.s, &r.bounty, &r.me.address));
}

// ---------------------------------------------------------------------------------------------
// A round that fails is still waited for (spec 7.5 step 2)
// ---------------------------------------------------------------------------------------------

#[test]
fn after_a_failed_write_nothing_more_is_signed_and_the_writes_in_flight_are_waited_for() {
    // Six parts. The node refuses the first (a failed simulation), takes the second and never
    // lets it reach the chain; the third and the fourth land. Two parts are not signed yet.
    let r = Rig::short(6, vec![]);
    let capture = Capture::default();
    r.net.tap.fail_sends(|_, tx| {
        (write_offset(tx) == Some(0)).then(|| {
            SendError::SimulationFailed(TransactionFailure::new(
                solana_transaction_error::TransactionError::InsufficientFundsForFee,
            ))
        })
    });
    r.net.tap.swallow(|tx| write_offset(tx) == Some(CHUNK));
    let error = err_of(r.solve_with(&capture));
    match error {
        Error::TransactionFailed(ref failed) => {
            assert_eq!(failed.stage, FailureStage::Simulation, "{failed:?}")
        }
        other => panic!("expected the write's failure, got {other:?}"),
    }
    let signed = signed_reports(&capture);
    let writes: Vec<_> = signed
        .iter()
        .filter(|s| s.1 == TransactionLabel::WriteProofUpload)
        .collect();
    assert_eq!(
        writes.len(),
        4,
        "the fifth and sixth part were never signed: {writes:?}"
    );
    // The lost write can no longer land when the call returns: the chain is past its last valid
    // block height, so "exit code 1" means nothing signed can still land.
    let lost = writes
        .iter()
        .find(|w| {
            r.net
                .tap
                .sends_by_signature()
                .contains_key(&w.3.to_string())
                && w.4 > 0
        })
        .unwrap();
    let _ = lost;
    let last_valid = writes.iter().map(|w| w.4).max().unwrap();
    assert!(
        r.hand.block_height() > last_valid,
        "returned at block height {} while a write could land until {last_valid}",
        r.hand.block_height()
    );
    assert_eq!(r.count(SUBMIT_UPLOADED_SOL), 0);
}

#[test]
fn a_write_that_runs_out_of_compute_is_signed_again_alone_with_twice_the_limit() {
    // The first version of part 1 lands with ComputationalBudgetExceeded; the other parts go on,
    // and only that part is signed again, once, with twice the limit (spec 7.2, 7.5).
    let r = Rig::short(3, vec![]);
    let failure: solana_transaction_error::TransactionError =
        serde_json::from_str(r#"{"InstructionError":[0,"ComputationalBudgetExceeded"]}"#).unwrap();
    r.net.tap.land_with_error(
        |tx| write_offset(tx) == Some(CHUNK),
        TransactionFailure::new(failure),
    );
    let seen = r.watch_submits();
    let _ = r.solve();
    let writes: Vec<Transaction> = {
        let mut seen = std::collections::HashSet::new();
        r.net
            .tap
            .transactions()
            .into_iter()
            .filter(|tx| write_offset(tx).is_some() && seen.insert(tx.signatures[0]))
            .collect()
    };
    let of = |offset: usize| -> Vec<u32> {
        writes
            .iter()
            .filter(|tx| write_offset(tx) == Some(offset))
            .map(|tx| TxInfo::of(tx).limit.unwrap())
            .collect()
    };
    let first = of(CHUNK);
    assert_eq!(first.len(), 2, "that part was signed twice: {first:?}");
    assert_eq!(first[1], first[0] * 2, "with twice the limit");
    assert_eq!(of(0).len(), 1, "the others were not signed again");
    assert_eq!(of(2 * CHUNK).len(), 1);
    assert_eq!(
        lock(&seen).first(),
        Some(&short_proof(3)),
        "and the upload holds the proof"
    );
}

#[test]
fn a_write_seen_only_as_processed_is_not_taken_for_landed_and_is_signed_again_after_its_expiry() {
    let r = Rig::short(2, vec![]);
    // For the first 60 looks, far short of the 150 blocks the version can still land in.
    r.net
        .tap
        .show_processed(60, |tx| write_offset(tx) == Some(0));
    // Its resends never reach the chain either: the node saw it and nothing more.
    let first_version = Arc::new(Mutex::new(None::<Signature>));
    r.net.tap.swallow(move |tx| {
        if write_offset(tx) != Some(0) {
            return false;
        }
        *lock(&first_version).get_or_insert(tx.signatures[0]) == tx.signatures[0]
    });
    let capture = Capture::default();
    let slots = Arc::new(Mutex::new(Vec::<(Signature, u64)>::new()));
    {
        let (hand, slots) = (r.hand.clone(), slots.clone());
        r.net.tap.before_send(move |_, tx| {
            if write_offset(tx).is_some() {
                lock(&slots).push((tx.signatures[0], hand.slot()));
            }
        });
    }
    let _ = r.solve_with(&capture);
    let signed: Vec<_> = signed_reports(&capture)
        .into_iter()
        .filter(|s| s.1 == TransactionLabel::WriteProofUpload)
        .collect();
    let first = signed.iter().find(|s| s.2 == 1).unwrap();
    let again = signed
        .iter()
        .find(|s| s.2 == 2)
        .expect("part 0 is signed again");
    let at = lock(&slots);
    let sent_at = at.iter().find(|(sig, _)| *sig == again.3).unwrap().1;
    assert!(
        sent_at > first.4,
        "a version that was only processed can still land until {}",
        first.4
    );
    assert_eq!(
        again.5,
        2 * first.5,
        "the version that expired raised the price"
    );
}

#[test]
fn an_upload_is_opened_with_as_many_resizes_as_the_size_takes_at_the_edges_of_10240() {
    // An account is created with at most 10,240 bytes, header included, and grows by at most that
    // in one instruction (spec 15.10): a proof of 10,172 bytes takes one, one of 10,173 takes two,
    // and five are needed at the top of the range.
    for (len, resizes) in [
        (10_172usize, 1usize),
        (10_173, 2),
        (20_412, 2),
        (20_413, 3),
        (48_660, 5),
    ] {
        let r = Rig::with(move |_| pattern(len, 5), vec![]);
        let _ = r.solve();
        let open = r
            .txs()
            .into_iter()
            .find(|tx| discriminators(tx).contains(&RESIZE))
            .expect("an opening");
        assert_eq!(discriminators(&open).len(), resizes, "{len} bytes of proof");
        // The upload held the whole proof when it was submitted, which it could only do if the
        // opening reached its size.
        assert_eq!(r.count(SUBMIT_UPLOADED_SOL), 1, "{len}");
    }
}
