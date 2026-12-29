//! Spec 7.2 "Solution storage" and "Pending commits": a commit that fails leaves its entry in
//! place, because the same solution may have been committed through another client that shares
//! the store. What that client recorded (its pending commit, or the slot of its landed one) is
//! still on the entry afterwards. The failures without effect, one by one, are asserted in
//! `commit.rs`.

use std::sync::{Arc, Mutex, PoisonError};

use solana_address::Address;
use solana_signature::Signature;
use solana_signer::{Signer, SignerError};
use sudoku_bounty_sdk::*;

use crate::chain::*;
use crate::env::*;
use crate::world::*;

type Hook = Box<dyn FnOnce() + Send>;

/// The solver's wallet that, when first asked to sign, lets a hook run (another client's commit of
/// the same solution) and then refuses.
struct RefusesAfter {
    inner: Arc<TestSigner>,
    hook: Mutex<Option<Hook>>,
}

impl Signer for RefusesAfter {
    fn try_pubkey(&self) -> Result<Address, SignerError> {
        Ok(self.inner.address())
    }

    fn try_sign_message(&self, _message: &[u8]) -> Result<Signature, SignerError> {
        let hook = self
            .hook
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(hook) = hook {
            hook();
        }
        Err(SignerError::UserCancel("declined".into()))
    }

    fn is_interactive(&self) -> bool {
        false
    }
}

/// The solver's wallet that, when first asked to sign, lets a hook run (another client's commit of
/// the same solution) and then signs as usual: its own commit goes on to be sent.
struct SignsAfter {
    inner: Arc<TestSigner>,
    hook: Mutex<Option<Hook>>,
}

impl Signer for SignsAfter {
    fn try_pubkey(&self) -> Result<Address, SignerError> {
        Ok(self.inner.address())
    }

    fn try_sign_message(&self, message: &[u8]) -> Result<Signature, SignerError> {
        let hook = self
            .hook
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(hook) = hook {
            hook();
        }
        self.inner.try_sign_message(message)
    }

    fn is_interactive(&self) -> bool {
        false
    }
}

/// The failing client of `env`, to be called directly (`Env::commit` checks the reads of one call,
/// and the other client's commit runs inside this one), and what the other client left behind when its commit ran.
fn failing_client<T: Send + 'static>(
    env: &Env,
    other: impl FnOnce() -> T + Send + 'static,
) -> (SudokuBountyClient, Arc<Mutex<Option<T>>>) {
    let left = Arc::new(Mutex::new(None));
    let slot = left.clone();
    let entry_before = env.store.inner.clone();
    let id = env.solution_id(&SOLUTION_A);
    let hook: Hook = Box::new(move || {
        // The entry the failing commit wrote is there when the other client commits.
        let written = entry_before.get(&id).expect("read").expect("the entry");
        assert_eq!(written.solution, SOLUTION_A);
        assert!(written.pending.is_empty() && written.landed_slot.is_none());
        let result = other();
        *slot.lock().unwrap_or_else(PoisonError::into_inner) = Some(result);
    });
    let wallet = Arc::new(RefusesAfter {
        inner: env.solver.clone(),
        hook: Mutex::new(Some(hook)),
    });
    (
        env.builder()
            .wallet(wallet)
            .build()
            .expect("the client builds"),
        left,
    )
}

#[test]
fn the_same_solution_landed_through_another_client_keeps_the_entry_with_its_landed_slot() {
    let env = Env::commit_phase();
    let (other, bounty) = (env.client(), env.bounty);
    let (client, left) = failing_client(&env, move || other.commit(&bounty, &SOLUTION_A));
    let error = env.err(client.commit(&env.bounty, &SOLUTION_A));
    assert!(matches!(error, Error::SigningFailed(_)), "{error:?}");
    let other = left
        .lock()
        .expect("lock")
        .take()
        .expect("the other client's commit ran");
    let landed = env.ok(other).transaction.expect("it landed").slot;
    let entry = env
        .entry(&SOLUTION_A)
        .unwrap_or_else(|| env.fail("the entry of a commit that landed was removed"));
    assert_eq!(entry.solution, SOLUTION_A);
    assert_eq!(entry.landed_slot, Some(landed));
    assert!(entry.pending.is_empty(), "{:?}", entry.pending);
    assert_eq!(
        env.world.signatures().len(),
        1,
        "only the other client sent"
    );
}

#[test]
fn the_same_solution_pending_through_another_client_keeps_the_entry_with_its_record() {
    let env = Env::commit_phase();
    env.world.drop_everything();
    let (other, bounty, world) = (env.client(), env.bounty, env.world.clone());
    let (client, left) = failing_client(&env, move || {
        let abort = AbortSignal::new();
        let trigger = abort.clone();
        world.after_ms(100_000, move |_| trigger.abort());
        other.commit_with(
            Commit::new(bounty, &SOLUTION_A),
            &ActionOptions {
                abort,
                ..ActionOptions::default()
            },
        )
    });
    let error = env.err(client.commit(&env.bounty, &SOLUTION_A));
    assert!(matches!(error, Error::SigningFailed(_)), "{error:?}");
    let other = left
        .lock()
        .expect("lock")
        .take()
        .expect("the other client's commit ran");
    let unknown = match env.err(other) {
        Error::OutcomeUnknown(u) => *u,
        other => env.fail(format!("expected OutcomeUnknown, got {other:?}")),
    };
    assert!(!unknown.attempts.is_empty());
    let entry = env
        .entry(&SOLUTION_A)
        .unwrap_or_else(|| env.fail("the entry of a commit that is still pending was removed"));
    assert_eq!(entry.solution, SOLUTION_A);
    assert_eq!(entry.pending, unknown.attempts);
    assert_eq!(entry.landed_slot, None);
}

#[test]
fn a_failed_commit_that_signed_removes_only_its_own_record_not_the_other_clients() {
    let env = Env::commit_phase();
    // The world checks, for the whole chain, that nothing is signed while an earlier signature can
    // still land. Here two clients sign on purpose, the second while the first one's is unknown.
    env.world.allow_violations();
    let (other, bounty, world) = (env.client(), env.bounty, env.world.clone());
    let left: Arc<Mutex<Option<Result<CommitResult>>>> = Arc::default();
    let slot = left.clone();
    let hook: Hook = Box::new(move || {
        // Move the chain on, so that the other client's transaction has another blockhash.
        world.advance_ms(2_000);
        // The other client sends a commit of the same solution whose outcome stays unknown.
        world.drop_everything();
        let abort = AbortSignal::new();
        let trigger = abort.clone();
        world.after_ms(3_000, move |_| trigger.abort());
        let result = other.commit_with(
            Commit::new(bounty, &SOLUTION_A),
            &ActionOptions {
                abort,
                ..ActionOptions::default()
            },
        );
        // This client's own transaction is included with an error.
        world.policy(Box::new(|tx, _| {
            Fate::Land(Land::default().err(custom(
                code::COMMIT_CLOSED,
                tx.parsed.program_ixs()[0].position,
            )))
        }));
        *slot.lock().unwrap_or_else(PoisonError::into_inner) = Some(result);
    });
    let wallet = Arc::new(SignsAfter {
        inner: env.solver.clone(),
        hook: Mutex::new(Some(hook)),
    });
    let client = env
        .builder()
        .wallet(wallet)
        .build()
        .expect("the client builds");
    let error = env.err(client.commit(&env.bounty, &SOLUTION_A));
    assert!(matches!(error, Error::TransactionFailed(_)), "{error:?}");
    let other = left
        .lock()
        .expect("lock")
        .take()
        .expect("the other client's commit ran");
    let unknown = match env.err(other) {
        Error::OutcomeUnknown(u) => *u,
        other => env.fail(format!("expected OutcomeUnknown, got {other:?}")),
    };
    assert!(!unknown.attempts.is_empty());
    // The failing client signed too, never the other client's transaction.
    let signatures = env.world.signatures();
    let mine: Vec<_> = signatures
        .iter()
        .filter(|s| !unknown.attempts.iter().any(|a| a.signature == **s))
        .collect();
    assert!(!mine.is_empty(), "{signatures:?}");
    assert_eq!(signatures.len(), unknown.attempts.len() + mine.len());
    let entry = env
        .entry(&SOLUTION_A)
        .unwrap_or_else(|| env.fail("the entry was removed"));
    assert_eq!(entry.pending, unknown.attempts, "only its own records go");
    assert_eq!(entry.landed_slot, None);
    assert_eq!(entry.solution, SOLUTION_A);
}
