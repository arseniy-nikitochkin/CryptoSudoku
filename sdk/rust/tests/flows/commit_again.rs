//! Committing again (spec 7.2 "Committing again"): the same solution, a different one, and the two
//! ways to ask for a replacement.

use std::sync::Arc;

use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::per_asset;
use crate::scene::*;
use crate::world::*;

/// A bounty of two prizes on a board without givens, so that three different solutions are valid.
fn open_bounty(s: &Scene, id: u64) -> CreatedBounty {
    let created = s
        .client
        .create_bounty(CreateBounty {
            board: open_puzzle(2),
            ..s.input(2, id)
        })
        .unwrap();
    s.label_bounty(&created.bounty);
    created
}

fn store_len(c: &SudokuBountyClient) -> usize {
    c.store().list(&SolutionFilter::default()).unwrap().len()
}

fn same_solution_again(asset: Asset) {
    let s = Scene::new(asset);
    let created = open_bounty(&s, 1);
    let bounty = created.bounty;
    let a = s.solver("a");
    let first = a.client.commit(&bounty, &solution(2)).unwrap();
    assert_eq!(first.seq, Some(0));
    let tracked = s.track(&bounty, &[&a.address()]);
    let before = s.w.snapshot(&tracked);
    let sent = s.sent();
    let again = a.client.commit(&bounty, &solution(2)).unwrap();
    assert!(
        again.transaction.is_none(),
        "nothing is sent for a solution already committed"
    );
    assert_eq!(s.sent(), sent);
    assert_eq!(
        (again.seq, again.commitment, again.storage),
        (Some(0), first.commitment, StoreKind::Memory)
    );
    s.w.assert_changes("the repeated commit", &before, &[]);
    assert_eq!(store_len(&a.client), 1);
    assert_eq!(s.w.bounty_view(&bounty).commit_count, 1);

    // A client that never saw the first commit stores the solution and sends nothing.
    let fresh = s.w.client(&a.p);
    assert_eq!(store_len(&fresh), 0);
    let r = fresh.commit(&bounty, &solution(2)).unwrap();
    assert!(r.transaction.is_none());
    assert_eq!(s.sent(), sent);
    assert_eq!(store_len(&fresh), 1, "the solution is stored");
    let st = fresh.status(&bounty).unwrap();
    assert_eq!(st.solver.unwrap().solution_stored, Some(StoreKind::Memory));
}
per_asset!(same_again, same_solution_again);

#[test]
fn a_different_solution_is_refused_unless_replacing_is_asked_for() {
    let s = Scene::new(Asset::Sol);
    let bounty = open_bounty(&s, 1).bounty;
    let a = s.solver("a");
    let held = commitment(&bounty, &a.address(), &solution(2));
    a.client.commit(&bounty, &solution(2)).unwrap();
    let sent = s.sent();
    match err_of(a.client.commit(&bounty, &other_solution(2))) {
        Error::ReplaceRequired {
            existing_commitment,
            seq,
        } => {
            assert_eq!((existing_commitment, seq), (held, 0))
        }
        e => panic!("expected ReplaceRequired, got {e:?}"),
    }
    assert_eq!(s.sent(), sent, "nothing is sent");
    assert_eq!(s.w.submission_view(&bounty, &a.address()).commitment, held);
    // The first solution is still stored.
    let entries = a.client.store().list(&SolutionFilter::default()).unwrap();
    assert!(entries.iter().any(|e| e.solution == solution(2)));
}

#[test]
fn replace_any_commits_again_with_a_later_sequence_number() {
    let s = Scene::new(Asset::Sol);
    let bounty = open_bounty(&s, 1).bounty;
    let (a, b) = (s.solver("a"), s.solver("b"));
    a.client.commit(&bounty, &solution(2)).unwrap();
    b.client.commit(&bounty, &solution(2)).unwrap();
    let before = s.w.snapshot(&s.track(&bounty, &[&a.address()]));
    let r = a
        .client
        .commit_with(
            Commit {
                replace: Replace::Any,
                ..Commit::new(bounty, &other_solution(2))
            },
            &ActionOptions::default(),
        )
        .unwrap();
    assert_eq!(r.seq, Some(2));
    assert_eq!(
        r.commitment,
        commitment(&bounty, &a.address(), &other_solution(2))
    );
    let fee = s.fee(r.transaction.as_ref().unwrap());
    // The Submission exists, so the fee is all it costs.
    s.w.assert_changes("replacing", &before, &[(a.address(), sol(-fee))]);
    let sub = s.w.submission_view(&bounty, &a.address());
    assert_eq!(
        (sub.seq, sub.commitment, sub.state),
        (2, r.commitment, COMMITTED)
    );
    assert_eq!(s.w.bounty_view(&bounty).commit_count, 3);
    // Both solutions are kept: an entry is never overwritten by another one.
    assert_eq!(store_len(&a.client), 2);
    // The solver reveals the new one.
    s.w.warp_to(OPENS);
    let r = a.client.reveal(&bounty).unwrap();
    assert_eq!(r.outcome, RevealOutcome::Revealed);
    assert_eq!(r.seq, Some(2));
}

#[test]
fn replace_commitment_needs_the_commitment_that_is_held() {
    let s = Scene::new(Asset::Sol);
    let bounty = open_bounty(&s, 1).bounty;
    let a = s.solver("a");
    a.client.commit(&bounty, &solution(2)).unwrap();
    let held = commitment(&bounty, &a.address(), &solution(2));
    let wrong = commitment(&bounty, &a.address(), &third_solution(2));
    let sent = s.sent();
    // Another commitment than the one held.
    match err_of(a.client.commit_with(
        Commit {
            replace: Replace::Commitment(wrong),
            ..Commit::new(bounty, &other_solution(2))
        },
        &ActionOptions::default(),
    )) {
        Error::ReplaceRequired {
            existing_commitment,
            seq,
        } => {
            assert_eq!((existing_commitment, seq), (held, 0))
        }
        e => panic!("expected ReplaceRequired, got {e:?}"),
    }
    assert_eq!(s.sent(), sent);
    // The one held.
    let r = a
        .client
        .commit_with(
            Commit {
                replace: Replace::Commitment(held),
                ..Commit::new(bounty, &other_solution(2))
            },
            &ActionOptions::default(),
        )
        .unwrap();
    assert_eq!(r.seq, Some(1));
    assert_eq!(s.sent(), sent + 1);
    // The commitment held is now the new one, so naming the old one is refused again.
    match err_of(a.client.commit_with(
        Commit {
            replace: Replace::Commitment(held),
            ..Commit::new(bounty, &third_solution(2))
        },
        &ActionOptions::default(),
    )) {
        Error::ReplaceRequired {
            existing_commitment,
            ..
        } => {
            assert_eq!(existing_commitment, r.commitment)
        }
        e => panic!("expected ReplaceRequired, got {e:?}"),
    }
}

#[test]
fn a_replacement_that_names_the_same_solution_sends_nothing() {
    let s = Scene::new(Asset::Sol);
    let bounty = open_bounty(&s, 1).bounty;
    let a = s.solver("a");
    a.client.commit(&bounty, &solution(2)).unwrap();
    let sent = s.sent();
    for replace in [Replace::Any, Replace::No] {
        let r = a
            .client
            .commit_with(
                Commit {
                    replace,
                    ..Commit::new(bounty, &solution(2))
                },
                &ActionOptions::default(),
            )
            .unwrap();
        assert!(r.transaction.is_none(), "{replace:?}");
    }
    assert_eq!(s.sent(), sent);
}

#[test]
fn a_verified_submission_blocks_a_commit_while_commits_are_open() {
    // Forged: a Verified Submission on a bounty whose commits are still open.
    let s = Scene::new(Asset::Sol);
    let c = s.creator.address;
    let mut spec = BountySpec::sol(c, 1, 2, empty_givens(2));
    spec.winners = vec![0];
    spec.commit_count = 1;
    let bounty = s.w.put_bounty(&spec, spec.prize * 2);
    let a = s.solver("a");
    s.w.put_submission(&SubmissionSpec {
        bounty,
        solver: a.address(),
        state: VERIFIED,
        commitment: commitment(&bounty, &a.address(), &solution(2)),
        seq: 0,
        bounty_created_slot: SLOT,
    });
    let sent = s.sent();
    for replace in [Replace::No, Replace::Any] {
        let r = a.client.commit_with(
            Commit {
                replace,
                ..Commit::new(bounty, &other_solution(2))
            },
            &ActionOptions::default(),
        );
        invalid_state(r, StateReason::AlreadyVerified);
    }
    assert_eq!(s.sent(), sent);
}

fn commit_on_a_made_again_bounty(asset: Asset) {
    let s = Scene::new(asset);
    let first = open_bounty(&s, 1);
    let bounty = first.bounty;
    let a = s.solver("a");
    a.client.commit(&bounty, &solution(2)).unwrap();
    s.w.warp_to(RD);
    s.client.close_bounty(&bounty).unwrap();
    assert!(!s.w.exists(&bounty));
    // The same creator and id, in a later slot. A's Submission is left from the earlier one.
    let again = open_bounty(&s, 1);
    assert_eq!(again.bounty, bounty);
    let new_slot = s.w.bounty_view(&bounty).created_slot;
    assert!(new_slot > SLOT);
    assert!(s.w.has_submission(&bounty, &a.address()));
    // The same solution is committed anew, because the earlier Submission counts as none.
    let sent = s.sent();
    let r = a.client.commit(&bounty, &solution(2)).unwrap();
    assert!(
        r.transaction.is_some(),
        "the earlier Submission does not count"
    );
    assert_eq!(s.sent(), sent + 1);
    assert_eq!(r.seq, Some(0));
    let sub = s.w.submission_view(&bounty, &a.address());
    assert_eq!(
        (sub.state, sub.seq, sub.bounty_created_slot),
        (COMMITTED, 0, new_slot)
    );
    // The stored solution of the earlier bounty is another entry: both are there.
    assert_eq!(store_len(&a.client), 2);
}
per_asset!(made_again, commit_on_a_made_again_bounty);

#[test]
fn a_different_solution_on_a_made_again_bounty_needs_no_replace() {
    let s = Scene::new(Asset::Sol);
    let bounty = open_bounty(&s, 1).bounty;
    let a = s.solver("a");
    a.client.commit(&bounty, &solution(2)).unwrap();
    s.w.warp_to(RD);
    s.client.close_bounty(&bounty).unwrap();
    open_bounty(&s, 1);
    let r = a.client.commit(&bounty, &other_solution(2)).unwrap();
    assert!(r.transaction.is_some());
    assert_eq!(r.seq, Some(0));
}

/// A store that refuses every write.
struct Refusing;

impl SolutionStore for Refusing {
    fn kind(&self) -> StoreKind {
        StoreKind::Custom
    }
    fn put(&self, _: &StoredSolution) -> Result<bool, StoreError> {
        Err(StoreError {
            operation: StoreOperation::Write,
            message: "disk full".into(),
        })
    }
    fn get(&self, _: &SolutionId) -> Result<Option<StoredSolution>, StoreError> {
        Ok(None)
    }
    fn list(&self, _: &SolutionFilter) -> Result<Vec<StoredSolution>, StoreError> {
        Ok(vec![])
    }
    fn add_pending(&self, _: &SolutionId, _: &SignedAttempt) -> Result<(), StoreError> {
        Err(StoreError {
            operation: StoreOperation::Pending,
            message: "disk full".into(),
        })
    }
    fn clear_pending(
        &self,
        _: &SolutionId,
        _: &[solana_signature::Signature],
        _: Option<u64>,
    ) -> Result<(), StoreError> {
        Ok(())
    }
    fn delete(&self, _: &SolutionId) -> Result<(), StoreError> {
        Ok(())
    }
}

#[test]
fn a_store_that_refuses_stops_the_commit_unless_memory_only_is_allowed() {
    let s = Scene::new(Asset::Sol);
    let bounty = open_bounty(&s, 1).bounty;
    let a = s.solver("a");
    let client = s.w.client_with(Some(&a.p), None, Some(Arc::new(Refusing)));
    let sent = s.sent();
    match err_of(client.commit(&bounty, &solution(2))) {
        Error::SolutionStore(e) => assert_eq!(e.operation, StoreOperation::Write),
        e => panic!("expected SolutionStore, got {e:?}"),
    }
    assert_eq!(
        s.sent(),
        sent,
        "a commit that could not be stored is not sent"
    );
    let r = client
        .commit_with(
            Commit {
                allow_memory_only: true,
                ..Commit::new(bounty, &solution(2))
            },
            &ActionOptions::default(),
        )
        .unwrap();
    assert_eq!(r.storage, StoreKind::Memory);
    assert!(r.transaction.is_some());
    // The solution is kept in memory, so the same client reveals it.
    s.w.warp_to(OPENS);
    assert_eq!(
        client.reveal(&bounty).unwrap().outcome,
        RevealOutcome::Revealed
    );
}
