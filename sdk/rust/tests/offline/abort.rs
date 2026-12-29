//! `AbortSignal` and `Request`, and the real scheduler's waiting.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use solana_address::Address;
use solana_hash::Hash;
use solana_signature::Signature;
use solana_transaction::Transaction;
use sudoku_bounty_sdk::*;

#[test]
fn a_new_signal_is_not_aborted_and_a_clone_shares_the_state() {
    let a = AbortSignal::new();
    assert!(!a.is_aborted());
    assert!(!AbortSignal::default().is_aborted());
    let b = a.clone();
    a.abort();
    assert!(a.is_aborted());
    assert!(b.is_aborted(), "the clone sees it");
    // It stays aborted, and aborting again changes nothing.
    a.abort();
    assert!(b.is_aborted());
    // Another signal is not touched.
    assert!(!AbortSignal::new().is_aborted());
}

#[test]
fn the_debug_text_says_whether_it_is_aborted() {
    let a = AbortSignal::new();
    let before = format!("{a:?}");
    a.abort();
    let after = format!("{a:?}");
    assert!(before.contains("false"), "{before}");
    assert!(after.contains("true"), "{after}");
}

#[test]
fn a_signal_aborted_from_another_thread_ends_a_sleep_at_once() {
    let abort = AbortSignal::new();
    let other = abort.clone();
    let started = Instant::now();
    let handle = thread::spawn(move || {
        thread::sleep(Duration::from_millis(50));
        other.abort();
    });
    let r = RealScheduler.sleep(Duration::from_secs(30), &abort);
    handle.join().unwrap();
    assert_eq!(r, Err(Aborted));
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "ended after {:?}",
        started.elapsed()
    );
}

#[test]
fn a_sleep_that_is_not_aborted_lasts_its_time() {
    let started = Instant::now();
    assert_eq!(
        RealScheduler.sleep(Duration::from_millis(80), &AbortSignal::new()),
        Ok(())
    );
    assert!(started.elapsed() >= Duration::from_millis(80));
}

#[test]
fn a_signal_already_aborted_ends_a_sleep_without_waiting() {
    let abort = AbortSignal::new();
    abort.abort();
    let started = Instant::now();
    assert_eq!(
        RealScheduler.sleep(Duration::from_secs(30), &abort),
        Err(Aborted)
    );
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[test]
fn many_sleeps_on_one_signal_are_all_woken_by_one_abort() {
    let abort = AbortSignal::new();
    let woken = Arc::new(AtomicUsize::new(0));
    let handles: Vec<_> = (0..8)
        .map(|_| {
            let (abort, woken) = (abort.clone(), woken.clone());
            thread::spawn(move || {
                if RealScheduler.sleep(Duration::from_secs(30), &abort) == Err(Aborted) {
                    woken.fetch_add(1, Ordering::SeqCst);
                }
            })
        })
        .collect();
    thread::sleep(Duration::from_millis(50));
    abort.abort();
    for h in handles {
        h.join().unwrap();
    }
    assert_eq!(woken.load(Ordering::SeqCst), 8);
}

#[test]
fn a_task_runs_on_a_thread_of_its_own_named_for_the_sdk() {
    let (tx, rx) = std::sync::mpsc::channel();
    RealScheduler.spawn(Box::new(move || {
        let t = thread::current();
        tx.send((t.name().map(str::to_string), t.id())).unwrap();
    }));
    let (name, id) = rx
        .recv_timeout(Duration::from_secs(5))
        .expect("the task ran");
    assert_eq!(name.as_deref(), Some("sudoku-bounty"));
    assert_ne!(id, thread::current().id());
}

// ---- a Request, as a scheduler gets it from the client ----

/// A transport that answers every read with the clock and no accounts, once `gate` is open.
struct Gated {
    gate: Arc<AtomicBool>,
}

fn clock_account(unix: i64) -> AccountSnapshot {
    let mut data = vec![0u8; 40];
    data[0..8].copy_from_slice(&10u64.to_le_bytes());
    data[32..40].copy_from_slice(&unix.to_le_bytes());
    AccountSnapshot {
        address: "SysvarC1ock11111111111111111111111111111111"
            .parse()
            .unwrap(),
        owner: "Sysvar1111111111111111111111111111111111111"
            .parse()
            .unwrap(),
        lamports: 1,
        data,
    }
}

impl Transport for Gated {
    fn get_accounts(
        &self,
        addresses: &[Address],
        _: ReadOptions,
    ) -> Result<Read<Vec<Option<AccountSnapshot>>>, ReadError> {
        while !self.gate.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(5));
        }
        let clock: Address = "SysvarC1ock11111111111111111111111111111111"
            .parse()
            .unwrap();
        let value: Vec<Option<AccountSnapshot>> = addresses
            .iter()
            .map(|a| (*a == clock).then(|| clock_account(1_700_000_000)))
            .collect();
        Ok(Read {
            value,
            context_slot: 10,
        })
    }
    fn get_program_accounts(
        &self,
        _: &Address,
        _: &[AccountFilter],
        _: ReadOptions,
    ) -> Result<Read<Vec<AccountSnapshot>>, ReadError> {
        Err(ReadError::new(ReadFailure::Refused, "not here"))
    }
    fn get_latest_blockhash(&self, _: Commitment) -> Result<LatestBlockhash, ReadError> {
        Ok(LatestBlockhash {
            blockhash: Hash::default(),
            last_valid_block_height: 150,
        })
    }
    fn get_finalized_block(&self) -> Result<FinalizedBlock, ReadError> {
        Ok(FinalizedBlock {
            block_height: 1,
            slot: 1,
        })
    }
    fn send_transaction(&self, _: &Transaction, _: SendOptions) -> Result<(), SendError> {
        Err(SendError::Rejected("not here".into()))
    }
    fn get_signature_statuses(&self, _: &[Signature]) -> Result<SignatureStatuses, ReadError> {
        Err(ReadError::new(ReadFailure::Refused, "not here"))
    }
    fn get_recent_prioritization_fees(&self, _: &[Address]) -> Result<Vec<u64>, ReadError> {
        Ok(vec![])
    }
}

/// What the scheduler saw of the first request it was asked to wait for.
#[derive(Debug, Default, Clone, PartialEq)]
struct Seen {
    name: &'static str,
    waits: Vec<Waited>,
    answered_at_first_look: Option<bool>,
    answered_at_end: Option<bool>,
}

struct Probe {
    gate: Arc<AtomicBool>,
    seen: Mutex<Seen>,
    /// Looks at the request itself with these limits before the real wait.
    abort_during: Option<AbortSignal>,
}

impl Scheduler for Probe {
    fn sleep(&self, _: Duration, abort: &AbortSignal) -> Result<(), Aborted> {
        if abort.is_aborted() {
            Err(Aborted)
        } else {
            Ok(())
        }
    }

    fn wait(&self, request: &Request, limit: Duration, abort: &AbortSignal) -> Waited {
        let mut seen = self.seen.lock().unwrap();
        if seen.name.is_empty() {
            seen.name = request.name();
            seen.answered_at_first_look = Some(request.is_answered());
            // The gate is closed: the request cannot have answered in 30 ms.
            let timed = request.wait(Duration::from_millis(30), &AbortSignal::new());
            seen.waits.push(timed);
            // An abort from another thread ends the wait.
            if let Some(a) = &self.abort_during {
                let a = a.clone();
                let t = thread::spawn(move || {
                    thread::sleep(Duration::from_millis(30));
                    a.abort();
                });
                let started = Instant::now();
                let r = request.wait(Duration::from_secs(30), a_signal(&self.abort_during));
                t.join().unwrap();
                assert!(started.elapsed() < Duration::from_secs(5));
                seen.waits.push(r);
                seen.answered_at_end = Some(request.is_answered());
                self.gate.store(true, Ordering::SeqCst);
                return Waited::Aborted;
            }
            self.gate.store(true, Ordering::SeqCst);
        }
        let r = request.wait(limit, abort);
        seen.waits.push(r);
        seen.answered_at_end = Some(request.is_answered());
        r
    }
}

fn a_signal(s: &Option<AbortSignal>) -> &AbortSignal {
    s.as_ref().unwrap()
}

#[test]
fn a_request_is_named_for_the_transport_method_and_answers_once_it_has() {
    let gate = Arc::new(AtomicBool::new(false));
    let probe = Arc::new(Probe {
        gate: gate.clone(),
        seen: Mutex::new(Seen::default()),
        abort_during: None,
    });
    let client = SudokuBountyClient::builder()
        .transport(Arc::new(Gated { gate }))
        .scheduler(probe.clone())
        .build()
        .unwrap();
    // The clock is readable and there is no Bounty: the call ends with that.
    let r = client.status(&Address::new_from_array([1; 32]));
    assert!(matches!(r, Err(Error::InvalidAccount(_))), "{r:?}");
    let seen = probe.seen.lock().unwrap().clone();
    assert_eq!(seen.name, "get_accounts");
    assert_eq!(
        seen.answered_at_first_look,
        Some(false),
        "no answer while the gate is closed"
    );
    assert_eq!(seen.waits[0], Waited::TimedOut, "30 ms with no answer");
    assert_eq!(seen.waits[1], Waited::Answered);
    assert_eq!(seen.answered_at_end, Some(true));
}

#[test]
fn an_abort_ends_the_wait_for_a_request_that_does_not_answer() {
    let gate = Arc::new(AtomicBool::new(false));
    let abort = AbortSignal::new();
    let probe = Arc::new(Probe {
        gate: gate.clone(),
        seen: Mutex::new(Seen::default()),
        abort_during: Some(abort.clone()),
    });
    let client = SudokuBountyClient::builder()
        .transport(Arc::new(Gated { gate }))
        .scheduler(probe.clone())
        .build()
        .unwrap();
    let r = client.status_with(
        &Address::new_from_array([1; 32]),
        &StatusOptions {
            abort: abort.clone(),
            ..StatusOptions::default()
        },
    );
    assert!(matches!(r, Err(Error::Aborted)), "{r:?}");
    let seen = probe.seen.lock().unwrap().clone();
    assert_eq!(seen.waits, vec![Waited::TimedOut, Waited::Aborted]);
    assert_eq!(
        seen.answered_at_end,
        Some(false),
        "it was never answered while waited for"
    );
}

#[test]
fn a_waited_value_compares_and_prints() {
    assert_ne!(Waited::Answered, Waited::TimedOut);
    assert_ne!(Waited::TimedOut, Waited::Aborted);
    assert!(format!("{:?}", Waited::Aborted).contains("Aborted"));
    assert_eq!(Aborted, Aborted);
}
