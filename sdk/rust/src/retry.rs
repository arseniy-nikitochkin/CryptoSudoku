//! Requests, repeated reads and old answers (spec 7.2 "Failed reads", "Old answers"). Every read
//! of every action goes through a [`Call`], so both rules live in one place.
//!
//! - A read that fails is repeated with growing pauses (500 ms, doubling, at most 10 s), each
//!   lengthened by a random share and never shorter than the one before, or after the pause the
//!   node asked for (at most 60 s).
//! - An account read whose answer reflects a lower slot than asked for is a failed read too.
//! - Within a call, every account read asks for an answer at or after the highest slot the call has
//!   seen at that commitment or a stronger one ([`Marks`]): a finalized slot binds confirmed
//!   reads, a confirmed one does not bind finalized reads.
//! - The repeating ends when the pauses of the whole call add up to its limit. It is one budget
//!   per call, counted from the pauses asked of the scheduler and the 30 seconds of a request
//!   that got no answer, never from the local clock.
//! - A refusal that a repeat cannot change ends the read at once.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use solana_address::Address;
use solana_signature::Signature;

use crate::abort::{lock, AbortSignal, Request, Waited};
use crate::accounts::{decode_clock, ClockReading};
use crate::error::{Error, Result};
use crate::programs::CLOCK;
use crate::transport::{
    AccountFilter, AccountSnapshot, Commitment, FinalizedBlock, LatestBlockhash, Read, ReadError,
    ReadFailure, ReadOptions, Scheduler, SignatureStatuses, Transport,
};

/// How long a request may go without an answer before it counts as failed.
pub(crate) const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// The accounts one request asks for at most.
const MAX_ACCOUNTS: usize = 100;
pub(crate) const FIRST_PAUSE: Duration = Duration::from_millis(500);
pub(crate) const MAX_PAUSE: Duration = Duration::from_secs(10);
const MAX_ASKED_PAUSE: Duration = Duration::from_secs(60);

/// What a client shares between its calls.
pub(crate) struct Env {
    pub transport: Arc<dyn Transport>,
    pub scheduler: Arc<dyn Scheduler>,
    /// The pause between two looks at a transaction's status.
    pub poll: Duration,
    /// How long failed reads are repeated in all, by default.
    pub read_timeout: Duration,
}

// ------------------------------------------------------------------ requests

/// A request running on a thread of the scheduler, and the slot its answer goes to.
pub(crate) struct Pending<T> {
    request: Request,
    slot: Arc<Mutex<Option<T>>>,
}

/// Marks the request answered when it is dropped: after the answer was stored, or without one
/// when the task panicked or was never run.
struct Marker(Request);

impl Drop for Marker {
    fn drop(&mut self) {
        self.0.answered();
    }
}

/// How waiting for a request ended.
pub(crate) enum Ran<T> {
    Answer(T),
    /// The request's thread ended without an answer.
    Dropped,
    TimedOut,
    Aborted,
}

impl<T: Send + 'static> Pending<T> {
    /// Runs `task` through the scheduler.
    pub fn spawn(
        scheduler: &dyn Scheduler,
        name: &'static str,
        task: impl FnOnce() -> T + Send + 'static,
    ) -> Self {
        let request = Request::new(name);
        let slot = Arc::new(Mutex::new(None));
        let marker = Marker(request.clone());
        let store = Arc::clone(&slot);
        scheduler.spawn(Box::new(move || {
            let answer = task();
            *lock(&store) = Some(answer);
            drop(marker);
        }));
        Self { request, slot }
    }

    /// The answer, when the request has ended: `Some(None)` when it ended without one.
    pub fn try_take(&self) -> Option<Option<T>> {
        self.request.is_answered().then(|| lock(&self.slot).take())
    }

    /// Waits for the answer for at most `limit`.
    pub fn wait(&self, scheduler: &dyn Scheduler, limit: Duration, abort: &AbortSignal) -> Ran<T> {
        match scheduler.wait(&self.request, limit, abort) {
            Waited::Answered => lock(&self.slot).take().map_or(Ran::Dropped, Ran::Answer),
            Waited::TimedOut => Ran::TimedOut,
            Waited::Aborted => Ran::Aborted,
        }
    }
}

// --------------------------------------------------------------------- marks

/// The highest slots a call has seen, by commitment.
#[derive(Default)]
struct Marks {
    confirmed: u64,
    finalized: u64,
}

impl Marks {
    /// The slot an answer at `commitment` must reach.
    fn floor(&self, commitment: Commitment) -> u64 {
        match commitment {
            Commitment::Finalized => self.finalized,
            _ => self.confirmed.max(self.finalized),
        }
    }

    fn note(&mut self, commitment: Commitment, slot: u64) {
        let mark = match commitment {
            Commitment::Finalized => &mut self.finalized,
            _ => &mut self.confirmed,
        };
        *mark = (*mark).max(slot);
    }
}

// ---------------------------------------------------------------------- call

/// One call of the client: its transport, scheduler and abort signal, the slots it has seen and
/// the time it has spent repeating failed reads.
#[derive(Clone)]
pub(crate) struct Call {
    pub env: Arc<Env>,
    pub abort: AbortSignal,
    marks: Arc<Mutex<Marks>>,
    spent: Arc<Mutex<Duration>>,
    /// The total of pauses at which a read gives up.
    limit: Duration,
}

fn failure(failure: ReadFailure, message: &str) -> ReadError {
    ReadError::new(failure, message)
}

enum Fail {
    Read(ReadError),
    Aborted,
}

impl Call {
    pub fn new(env: Arc<Env>, abort: AbortSignal) -> Self {
        let limit = env.read_timeout;
        Self {
            env,
            abort,
            marks: Arc::default(),
            spent: Arc::default(),
            limit,
        }
    }

    /// The same call, with `time` left to repeat failed reads from now.
    pub fn within(&self, time: Duration) -> Self {
        Self {
            limit: self.spent().saturating_add(time),
            ..self.clone()
        }
    }

    /// The slots seen so far, with a budget of their own.
    pub fn with_fresh_budget(&self) -> Self {
        Self {
            spent: Arc::default(),
            limit: self.env.read_timeout,
            ..self.clone()
        }
    }

    /// A call that has seen nothing and has `time` for failed reads, on the same abort signal.
    pub fn new_with_time(&self, time: Duration) -> Self {
        Self {
            marks: Arc::default(),
            spent: Arc::default(),
            limit: time,
            ..self.clone()
        }
    }

    fn spent(&self) -> Duration {
        *lock(&self.spent)
    }

    /// Pauses for `duration`, or until the call is aborted.
    pub fn sleep(&self, duration: Duration) -> Result<()> {
        self.env
            .scheduler
            .sleep(duration, &self.abort)
            .map_err(|_| Error::Aborted)
    }

    /// The highest slot seen at `commitment` or a stronger one.
    pub fn floor(&self, commitment: Commitment) -> u64 {
        lock(&self.marks).floor(commitment)
    }

    fn note(&self, commitment: Commitment, slot: u64) {
        lock(&self.marks).note(commitment, slot);
    }

    /// The slot to ask for: the caller's, raised to what this call has seen.
    fn wanted(&self, commitment: Commitment, asked: Option<u64>) -> Option<u64> {
        let wanted = self.floor(commitment).max(asked.unwrap_or(0));
        (wanted > 0).then_some(wanted)
    }

    /// One request, bounded by 30 seconds. A request without an answer adds those seconds to the
    /// call's budget.
    fn once<T: Send + 'static>(
        &self,
        name: &'static str,
        job: impl FnOnce(&dyn Transport) -> std::result::Result<T, ReadError> + Send + 'static,
    ) -> std::result::Result<T, Fail> {
        if self.abort.is_aborted() {
            return Err(Fail::Aborted);
        }
        let transport = Arc::clone(&self.env.transport);
        let pending = Pending::spawn(&*self.env.scheduler, name, move || job(&*transport));
        match pending.wait(&*self.env.scheduler, REQUEST_TIMEOUT, &self.abort) {
            Ran::Answer(answer) => answer.map_err(Fail::Read),
            Ran::Dropped => Err(Fail::Read(failure(
                ReadFailure::Unavailable,
                "the request ended without an answer",
            ))),
            Ran::TimedOut => {
                let mut spent = lock(&self.spent);
                *spent = spent.saturating_add(REQUEST_TIMEOUT);
                Err(Fail::Read(failure(
                    ReadFailure::Unavailable,
                    "no answer within 30 seconds",
                )))
            }
            Ran::Aborted => Err(Fail::Aborted),
        }
    }

    /// Runs `attempt` until it answers, repeating it while it fails and the budget allows.
    fn retrying<T>(
        &self,
        what: &str,
        mut attempt: impl FnMut() -> std::result::Result<T, Fail>,
    ) -> Result<T> {
        let mut previous = Duration::ZERO;
        let mut failures = 0u32;
        loop {
            let error = match attempt() {
                Ok(answer) => return Ok(answer),
                Err(Fail::Aborted) => return Err(Error::Aborted),
                Err(Fail::Read(_)) if self.abort.is_aborted() => return Err(Error::Aborted),
                Err(Fail::Read(error)) => error,
            };
            let network = |source: ReadError| Error::Network {
                message: what.to_owned(),
                source,
            };
            if error.failure == ReadFailure::Refused {
                return Err(network(error));
            }
            // At least the first pause, so that `Retry-After: 0` cannot repeat without end.
            let asked = error
                .retry_after
                .map(|d| d.min(MAX_ASKED_PAUSE).max(FIRST_PAUSE));
            let pause = pause_for(failures, asked, previous);
            {
                let mut spent = lock(&self.spent);
                if spent.saturating_add(pause) > self.limit {
                    return Err(network(error));
                }
                *spent = spent.saturating_add(pause);
            }
            if asked.is_none() {
                previous = pause;
            }
            self.sleep(pause)?;
            failures = failures.saturating_add(1);
        }
    }

    // ------------------------------------------------------------------ reads

    /// Accounts at one commitment, in the order asked; `None` for one that does not exist. At most
    /// 100 go into one request, so more are split. No accounts: no request, and an empty answer
    /// that is never old.
    pub fn accounts(
        &self,
        addresses: &[Address],
        commitment: Commitment,
        min_slot: Option<u64>,
    ) -> Result<Read<Vec<Option<AccountSnapshot>>>> {
        if addresses.is_empty() {
            return Ok(Read {
                value: Vec::new(),
                context_slot: self.wanted(commitment, min_slot).unwrap_or(0),
            });
        }
        let mut value = Vec::with_capacity(addresses.len());
        let mut context_slot = u64::MAX;
        for chunk in addresses.chunks(MAX_ACCOUNTS) {
            let answer = self.retrying("could not read accounts", || {
                let wanted = self.wanted(commitment, min_slot);
                let asked = chunk.to_vec();
                let count = asked.len();
                let answer = self.once("get_accounts", move |t| {
                    t.get_accounts(
                        &asked,
                        ReadOptions {
                            commitment,
                            min_context_slot: wanted,
                        },
                    )
                })?;
                if answer.value.len() != count {
                    return Err(Fail::Read(failure(
                        ReadFailure::Unavailable,
                        "the node answered for another number of accounts",
                    )));
                }
                self.check_slot(commitment, wanted, answer.context_slot)?;
                Ok(answer)
            })?;
            context_slot = context_slot.min(answer.context_slot);
            value.extend(answer.value);
        }
        Ok(Read {
            value,
            context_slot,
        })
    }

    fn check_slot(
        &self,
        commitment: Commitment,
        wanted: Option<u64>,
        answered: u64,
    ) -> std::result::Result<(), Fail> {
        if wanted.is_some_and(|wanted| answered < wanted) {
            return Err(Fail::Read(failure(
                ReadFailure::Behind,
                "the node answered at a slot before the one the read asked for",
            )));
        }
        self.note(commitment, answered);
        Ok(())
    }

    /// The Clock sysvar, read as an account.
    pub fn clock(&self, commitment: Commitment) -> Result<ClockReading> {
        let read = self.accounts(&[CLOCK], commitment, None)?;
        clock_of(read.value.first().and_then(Option::as_ref))
    }

    /// The accounts of `program` that match every filter.
    pub fn program_accounts(
        &self,
        program: &Address,
        filters: &[AccountFilter],
        commitment: Commitment,
    ) -> Result<Vec<AccountSnapshot>> {
        let answer = self.retrying("could not list the program's accounts", || {
            let wanted = self.wanted(commitment, None);
            let (program, filters) = (*program, filters.to_vec());
            let answer = self.once("get_program_accounts", move |t| {
                t.get_program_accounts(
                    &program,
                    &filters,
                    ReadOptions {
                        commitment,
                        min_context_slot: wanted,
                    },
                )
            })?;
            self.check_slot(commitment, wanted, answer.context_slot)?;
            Ok(answer)
        })?;
        Ok(answer.value)
    }

    pub fn latest_blockhash(&self, commitment: Commitment) -> Result<LatestBlockhash> {
        self.retrying("could not read the latest blockhash", || {
            self.once("get_latest_blockhash", move |t| {
                t.get_latest_blockhash(commitment)
            })
        })
    }

    pub fn finalized_block(&self) -> Result<FinalizedBlock> {
        self.retrying("could not read the finalized block", || {
            self.once("get_finalized_block", |t| t.get_finalized_block())
        })
    }

    /// Recent prioritization fees, in micro-lamports per compute unit.
    pub fn recent_fees(&self, accounts: &[Address]) -> Result<Vec<u64>> {
        self.retrying("could not read the recent prioritization fees", || {
            let accounts = accounts.to_vec();
            self.once("get_recent_prioritization_fees", move |t| {
                t.get_recent_prioritization_fees(&accounts)
            })
        })
    }

    /// Statuses of `signature`, with history searched. With `min_slot`, an answer is kept when it
    /// shows the transaction confirmed or finalized (evidence of its own) or finds nothing at or
    /// after that slot. Any other, an older one or one that shows only `processed`, is a failed
    /// read.
    pub fn statuses(
        &self,
        signature: &Signature,
        min_slot: Option<u64>,
    ) -> Result<SignatureStatuses> {
        self.retrying("could not read the status of the transaction", || {
            let signatures = [*signature];
            let answer = self.once("get_signature_statuses", move |t| {
                t.get_signature_statuses(&signatures)
            })?;
            // One entry for the one signature asked. Any other count is no answer: an empty list
            // would read as "the node knows nothing of it" and prove an expiry.
            if answer.statuses.len() != 1 {
                return Err(Fail::Read(failure(
                    ReadFailure::Unavailable,
                    "the node answered for a different number of signatures",
                )));
            }
            let Some(min) = min_slot else {
                return Ok(answer);
            };
            let landed = answer
                .statuses
                .iter()
                .flatten()
                .any(|s| s.commitment >= Commitment::Confirmed);
            if landed {
                return Ok(answer);
            }
            if answer.statuses.iter().any(Option::is_some) {
                return Err(Fail::Read(failure(
                    ReadFailure::Unavailable,
                    "the node shows the transaction only as processed",
                )));
            }
            self.check_slot_only(min, answer.context_slot)?;
            Ok(answer)
        })
    }

    /// Statuses of several signatures, one entry each in the order asked. An answer that finds
    /// nothing proves an expiry only at or after the slot of a finalized block past it: the caller
    /// compares `context_slot`.
    pub fn statuses_of(&self, signatures: &[Signature]) -> Result<SignatureStatuses> {
        self.retrying("could not read the statuses of the transactions", || {
            let asked = signatures.to_vec();
            let count = asked.len();
            let answer = self.once("get_signature_statuses", move |t| {
                t.get_signature_statuses(&asked)
            })?;
            if answer.statuses.len() != count {
                return Err(Fail::Read(failure(
                    ReadFailure::Unavailable,
                    "the node answered for a different number of signatures",
                )));
            }
            Ok(answer)
        })
    }

    fn check_slot_only(&self, wanted: u64, answered: u64) -> std::result::Result<(), Fail> {
        if answered < wanted {
            return Err(Fail::Read(failure(
                ReadFailure::Behind,
                "the node answered at a slot before the one the read asked for",
            )));
        }
        Ok(())
    }
}

/// The clock in an account answer, or the error of a clock that cannot be read.
pub(crate) fn clock_of(snapshot: Option<&AccountSnapshot>) -> Result<ClockReading> {
    decode_clock(snapshot).ok_or_else(|| Error::Network {
        message: "the chain's clock could not be read".to_owned(),
        source: ReadError::new(ReadFailure::Unavailable, "no Clock account in the answer"),
    })
}

/// A random fraction in `[0, 1)`; zero when the system has no randomness.
pub(crate) fn random_fraction() -> f64 {
    let mut bytes = [0u8; 4];
    if getrandom::fill(&mut bytes).is_err() {
        return 0.0;
    }
    f64::from(u32::from_le_bytes(bytes)) / (f64::from(u32::MAX) + 1.0)
}

/// The pause after the `failures`th failure: growing, never shorter than the one before, at most
/// 10 seconds, with a random share on top. A node's own request wins.
fn pause_for(failures: u32, asked: Option<Duration>, previous: Duration) -> Duration {
    if let Some(asked) = asked {
        return asked;
    }
    let ceiling = FIRST_PAUSE
        .saturating_mul(1u32 << failures.min(10))
        .min(MAX_PAUSE);
    ceiling
        .mul_f64(1.0 + random_fraction() * 0.5)
        .max(previous)
        .min(MAX_PAUSE)
}
