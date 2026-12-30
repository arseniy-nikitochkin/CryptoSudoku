//! `Bounded`, the scheduler that lets the waiting of one client add up to a total and no more
//! (spec 7.4, "Creating": `commit` gives the read of the authorities ten seconds in all). The
//! tests look at the limits it hands to the scheduler under it, never at how long they took.

use std::collections::VecDeque;
use std::sync::Mutex;

use super::*;

enum Step {
    /// The request answers after this much real time.
    Answers(Duration),
    TimesOut,
}

/// A scheduler that records the limits it is given and plays the steps it was told to.
#[derive(Default)]
struct Recording {
    waits: Mutex<Vec<Duration>>,
    sleeps: Mutex<Vec<Duration>>,
    script: Mutex<VecDeque<Step>>,
}

impl Recording {
    fn script(steps: Vec<Step>) -> Arc<Self> {
        let rec = Self::default();
        *rec.script.lock().unwrap() = steps.into();
        Arc::new(rec)
    }
    fn waits(&self) -> Vec<Duration> {
        self.waits.lock().unwrap().clone()
    }
    fn sleeps(&self) -> Vec<Duration> {
        self.sleeps.lock().unwrap().clone()
    }
}

impl Scheduler for Recording {
    fn sleep(&self, duration: Duration, _abort: &AbortSignal) -> Result<(), Aborted> {
        self.sleeps.lock().unwrap().push(duration);
        Ok(())
    }
    fn wait(&self, _request: &Request, limit: Duration, _abort: &AbortSignal) -> Waited {
        self.waits.lock().unwrap().push(limit);
        match self.script.lock().unwrap().pop_front() {
            Some(Step::Answers(after)) => {
                std::thread::sleep(after);
                Waited::Answered
            }
            Some(Step::TimesOut) => Waited::TimedOut,
            None => Waited::Answered,
        }
    }
}

/// Takes the requests a client makes, so that a test can hand them to a scheduler.
#[derive(Default)]
struct Capture(Mutex<Vec<Request>>);

impl Scheduler for Capture {
    fn sleep(&self, duration: Duration, abort: &AbortSignal) -> Result<(), Aborted> {
        sudoku_bounty_sdk::RealScheduler.sleep(duration, abort)
    }
    fn wait(&self, request: &Request, limit: Duration, abort: &AbortSignal) -> Waited {
        self.0.lock().unwrap().push(request.clone());
        request.wait(limit, abort)
    }
}

/// A request, as the SDK makes it: from a read on an empty chain, which fails at once.
fn a_request() -> Request {
    let svm = Arc::new(Mutex::new(litesvm::LiteSVM::new()));
    let capture = Arc::new(Capture::default());
    let client = SudokuBountyClient::builder()
        .transport(Arc::new(sudoku_bounty_sdk::litesvm::LiteSvmTransport::new(
            svm,
        )))
        .scheduler(capture.clone())
        .read_timeout(Duration::from_millis(50))
        .build()
        .expect("a client");
    let _ = client.status(&Address::new_from_array([7; 32]));
    let request = capture.0.lock().unwrap().first().cloned();
    request.expect("the read went through the scheduler")
}

const NONE: Duration = Duration::ZERO;

#[test]
fn a_request_that_answers_is_charged_what_it_took_so_slow_answers_add_up() {
    let request = a_request();
    let rec = Recording::script(vec![
        Step::Answers(Duration::from_millis(200)),
        Step::Answers(Duration::from_millis(200)),
    ]);
    let bounded = Bounded::new(rec.clone(), Duration::from_millis(300));
    let abort = AbortSignal::new();
    // The first wait may have all the time there is.
    assert_eq!(
        bounded.wait(&request, Duration::from_secs(10), &abort),
        Waited::Answered
    );
    // 200 ms of the 300 are gone: the second is given at most the 100 that are left.
    assert_eq!(
        bounded.wait(&request, Duration::from_secs(10), &abort),
        Waited::Answered
    );
    // And now nothing is left, however slow the machine was.
    bounded.wait(&request, Duration::from_secs(10), &abort);
    bounded.sleep(Duration::from_secs(10), &abort).unwrap();
    let waits = rec.waits();
    assert_eq!(waits[0], Duration::from_millis(300), "{waits:?}");
    assert!(waits[1] <= Duration::from_millis(100), "{waits:?}");
    assert_eq!(waits[2], NONE, "{waits:?}");
    assert_eq!(rec.sleeps(), vec![NONE]);
}

#[test]
fn a_wait_that_timed_out_is_charged_in_full_and_with_nothing_left_waits_and_sleeps_end_at_once() {
    let request = a_request();
    let rec = Recording::script(vec![Step::TimesOut, Step::TimesOut]);
    let bounded = Bounded::new(rec.clone(), Duration::from_millis(300));
    let abort = AbortSignal::new();
    // A limit under the total is handed down as it is.
    assert_eq!(
        bounded.wait(&request, Duration::from_millis(100), &abort),
        Waited::TimedOut
    );
    // 200 ms are left: a sleep and a wait are cut to that.
    bounded.sleep(Duration::from_millis(150), &abort).unwrap();
    assert_eq!(
        bounded.wait(&request, Duration::from_secs(10), &abort),
        Waited::TimedOut
    );
    // 50 ms were left, and the wait that timed out used them all.
    bounded.sleep(Duration::from_secs(10), &abort).unwrap();
    bounded.wait(&request, Duration::from_secs(10), &abort);
    bounded.sleep(Duration::from_millis(1), &abort).unwrap();
    assert_eq!(
        rec.waits(),
        vec![Duration::from_millis(100), Duration::from_millis(50), NONE]
    );
    assert_eq!(rec.sleeps(), vec![Duration::from_millis(150), NONE, NONE]);
}
