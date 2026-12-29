//! Aborting calls, and waiting for requests that run on their own threads.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant};

/// The call was aborted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Aborted;

/// Aborts calls from another thread. Give a clone to
/// [`ActionOptions::abort`](crate::ActionOptions::abort) and call
/// [`abort`](Self::abort) on the original. The default signal is never aborted.
///
/// A signal stays aborted: it cannot be reset. Each call that should be abortable on its own gets
/// a new one, because every call that holds a clone of an aborted signal ends at once.
#[derive(Clone, Default)]
pub struct AbortSignal {
    state: Arc<AbortState>,
}

#[derive(Default)]
struct AbortState {
    aborted: AtomicBool,
    waiting: Mutex<Vec<Weak<Latch>>>,
}

impl AbortSignal {
    /// A signal that nobody has aborted yet.
    pub fn new() -> Self {
        Self::default()
    }

    /// Aborts every call that holds a clone of this signal. A wait ends at once.
    pub fn abort(&self) {
        self.state.aborted.store(true, Ordering::SeqCst);
        for latch in lock(&self.state.waiting).drain(..) {
            if let Some(latch) = latch.upgrade() {
                latch.wake();
            }
        }
    }

    /// Whether [`abort`](Self::abort) was called.
    pub fn is_aborted(&self) -> bool {
        self.state.aborted.load(Ordering::SeqCst)
    }

    fn register(&self, latch: &Arc<Latch>) {
        let mut waiting = lock(&self.state.waiting);
        waiting.retain(|known| known.strong_count() > 0);
        waiting.push(Arc::downgrade(latch));
    }
}

impl std::fmt::Debug for AbortSignal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AbortSignal")
            .field("aborted", &self.is_aborted())
            .finish()
    }
}

/// How a wait for a request ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Waited {
    /// The request has answered, or its thread has ended.
    Answered,
    /// The time was over first.
    TimedOut,
    /// The call was aborted first.
    Aborted,
}

/// A request that runs on its own thread, as a [`Scheduler`](crate::Scheduler) sees it.
#[derive(Clone)]
pub struct Request {
    name: &'static str,
    latch: Arc<Latch>,
}

impl Request {
    pub(crate) fn new(name: &'static str) -> Self {
        Self {
            name,
            latch: Arc::default(),
        }
    }

    /// The name of the [`Transport`](crate::Transport) method it calls.
    pub fn name(&self) -> &'static str {
        self.name
    }

    /// Whether it has answered, or its thread has ended.
    pub fn is_answered(&self) -> bool {
        *lock(&self.latch.open)
    }

    /// Waits in real time until it has answered, `limit` has passed or `abort` is aborted.
    pub fn wait(&self, limit: Duration, abort: &AbortSignal) -> Waited {
        self.latch.wait(limit, abort)
    }

    pub(crate) fn answered(&self) {
        *lock(&self.latch.open) = true;
        self.latch.changed.notify_all();
    }
}

/// Pauses in real time for `pause`, or until `abort` is aborted.
pub(crate) fn pause(pause: Duration, abort: &AbortSignal) -> Result<(), Aborted> {
    match Arc::<Latch>::default().wait(pause, abort) {
        Waited::Aborted => Err(Aborted),
        Waited::Answered | Waited::TimedOut => Ok(()),
    }
}

#[derive(Default)]
struct Latch {
    open: Mutex<bool>,
    changed: Condvar,
}

impl Latch {
    /// Makes a waiting thread look again. Taking the lock first means that it either has not
    /// checked the abort yet or is already waiting, so the wake is never lost.
    fn wake(&self) {
        drop(lock(&self.open));
        self.changed.notify_all();
    }

    fn wait(self: &Arc<Self>, limit: Duration, abort: &AbortSignal) -> Waited {
        abort.register(self);
        let start = Instant::now();
        let mut open = lock(&self.open);
        loop {
            if *open {
                return Waited::Answered;
            }
            if abort.is_aborted() {
                return Waited::Aborted;
            }
            let Some(left) = limit.checked_sub(start.elapsed()).filter(|t| !t.is_zero()) else {
                return Waited::TimedOut;
            };
            open = self
                .changed
                .wait_timeout(open, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }
}

/// Locks a mutex, also after a thread panicked while it held it: the values kept behind the
/// SDK's locks are whole at every step.
pub(crate) fn lock<T: ?Sized>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
