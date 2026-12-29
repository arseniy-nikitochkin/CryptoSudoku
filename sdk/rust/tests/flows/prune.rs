//! Pruning stored solutions (spec 8, "Stored solutions"): each condition that deletes an entry, and
//! the entries that must stay.

use solana_address::Address;
use sudoku_bounty_sdk::*;

use crate::scene::*;
use crate::world::*;

struct Case {
    s: Scene,
    a: Solver,
    bounty: Address,
}

/// A bounty forged at the default deadlines, created in `SLOT`, and a solver with a client.
fn case() -> Case {
    let s = Scene::new(Asset::Sol);
    let a = s.solver("a");
    let spec = BountySpec::sol(s.creator.address, 1, 2, givens(2));
    let bounty = s.w.put_bounty(&spec, spec.prize * 2);
    Case { s, a, bounty }
}

fn entry(bounty: Address, solver: Address, created_slot: u64, tag: u8) -> StoredSolution {
    StoredSolution {
        id: SolutionId {
            bounty,
            solver,
            created_slot,
            commitment: [tag; 32],
        },
        solution: solution(2),
        pending: vec![],
        landed_slot: None,
    }
}

impl Case {
    fn submission(&self, solver: &Address, state: u8, tag: u8, slot: u64) {
        self.s.w.put_submission(&SubmissionSpec {
            bounty: self.bounty,
            solver: *solver,
            state,
            commitment: [tag; 32],
            seq: 0,
            bounty_created_slot: slot,
        });
    }

    fn put(&self, e: &StoredSolution) {
        assert!(self.a.client.store().put(e).unwrap());
    }

    fn at(&self, unix: i64) {
        self.s.w.warp_to(unix);
    }

    /// Prunes and returns the ids that were deleted, checking that the store holds the rest.
    #[track_caller]
    fn prune(&self, filter: &SolutionFilter) -> Vec<SolutionId> {
        let before = self
            .a
            .client
            .store()
            .list(&SolutionFilter::default())
            .unwrap();
        let deleted = self.a.client.prune_solutions(filter).unwrap();
        let after = self
            .a
            .client
            .store()
            .list(&SolutionFilter::default())
            .unwrap();
        let mut ids: Vec<SolutionId> = deleted.iter().map(|e| e.id).collect();
        for d in &ids {
            assert!(
                !after.iter().any(|e| e.id == *d),
                "{d:?} was returned but is still stored"
            );
        }
        assert_eq!(
            before.len(),
            after.len() + ids.len(),
            "the store lost exactly the entries returned"
        );
        ids.sort_by_key(|i| i.commitment);
        ids
    }

    fn stays(&self, e: &StoredSolution, why: &str) {
        let deleted = self.prune(&SolutionFilter::default());
        assert!(deleted.is_empty(), "{why}: deleted {deleted:?}");
        assert!(
            self.a.client.store().get(&e.id).unwrap().is_some(),
            "{why}: gone"
        );
    }

    fn goes(&self, e: &StoredSolution, why: &str) {
        let deleted = self.prune(&SolutionFilter::default());
        assert_eq!(deleted, vec![e.id], "{why}");
        assert!(
            self.a.client.store().get(&e.id).unwrap().is_none(),
            "{why}: still there"
        );
    }
}

#[test]
fn an_entry_whose_bounty_does_not_exist_is_deleted_at_any_time() {
    let c = case();
    let nowhere = Address::new_from_array([5; 32]);
    let e = entry(nowhere, c.a.address(), SLOT, 1);
    c.put(&e);
    c.goes(&e, "no Bounty at its address, in the commit phase");
    // Lamports at the address make no Bounty.
    c.s.w.put_lamports(&nowhere, SOL);
    c.put(&e);
    c.goes(&e, "only lamports at its address");
}

#[test]
fn an_entry_of_an_earlier_bounty_instance_is_deleted() {
    let c = case();
    let e = entry(c.bounty, c.a.address(), SLOT - 5, 1);
    c.put(&e);
    c.submission(&c.a.address(), COMMITTED, 1, SLOT - 5);
    c.goes(&e, "the Bounty's created_slot differs from the entry's");
    // The same entry made for this instance stays, in the commit phase.
    let e2 = entry(c.bounty, c.a.address(), SLOT, 2);
    c.put(&e2);
    c.stays(&e2, "this instance, commits open");
}

#[test]
fn an_entry_of_a_refunded_bounty_is_deleted_before_the_deadline() {
    let c = case();
    let mut spec = BountySpec::sol(c.s.creator.address, 1, 2, givens(2));
    spec.refunded = 1;
    c.s.w.put_bounty(&spec, 0);
    let e = entry(c.bounty, c.a.address(), SLOT, 1);
    c.put(&e);
    c.submission(&c.a.address(), COMMITTED, 1, SLOT);
    assert!(c.s.w.unix() < RD);
    c.goes(&e, "the unwon prizes went back");
}

#[test]
fn an_entry_waits_in_the_commit_phase_whatever_the_submission_is() {
    let c = case();
    let a = c.a.address();
    let e = entry(c.bounty, a, SLOT, 1);
    c.put(&e);
    c.at(CD - 1);
    c.stays(&e, "no Submission yet, commits open");
    c.submission(&a, COMMITTED, 9, SLOT);
    c.stays(&e, "a Submission with another commitment, commits open");
    c.submission(&a, VERIFIED, 1, SLOT);
    c.stays(&e, "a verified Submission, commits open");
}

#[test]
fn after_the_commit_deadline_an_entry_stays_only_while_its_submission_holds_it() {
    let c = case();
    let a = c.a.address();
    let e = entry(c.bounty, a, SLOT, 1);
    c.put(&e);
    c.submission(&a, COMMITTED, 1, SLOT);
    c.at(CD);
    c.stays(
        &e,
        "committed with its commitment and slot, from the commit deadline",
    );
    c.at(RD - 1);
    c.stays(&e, "committed, one second before the reveal deadline");
    // Each way the Submission stops holding it.
    for (what, state, tag, slot) in [
        ("another commitment", COMMITTED, 2u8, SLOT),
        ("verified", VERIFIED, 1, SLOT),
        ("an earlier bounty instance", COMMITTED, 1, SLOT - 5),
    ] {
        c.submission(&a, state, tag, slot);
        c.goes(&e, what);
        c.put(&e);
    }
    // No Submission at all.
    c.s.w.put_lamports(&submission_pda(&c.bounty, &a).0, 0);
    c.goes(&e, "no Submission");
}

#[test]
fn the_commit_deadline_is_the_second_the_rule_starts() {
    let c = case();
    let a = c.a.address();
    let e = entry(c.bounty, a, SLOT, 1);
    c.put(&e);
    c.at(CD - 1);
    c.stays(&e, "one second before");
    c.at(CD);
    c.goes(&e, "at the commit deadline, without a Submission");
}

#[test]
fn from_the_reveal_deadline_every_entry_of_the_instance_is_deleted() {
    let c = case();
    let a = c.a.address();
    let e = entry(c.bounty, a, SLOT, 1);
    c.put(&e);
    c.submission(&a, COMMITTED, 1, SLOT);
    c.at(RD - 1);
    c.stays(&e, "one second before the reveal deadline");
    c.at(RD);
    c.goes(
        &e,
        "at the reveal deadline, though the Submission still holds it",
    );
}

#[test]
fn of_two_entries_the_one_the_submission_holds_stays() {
    let c = case();
    let a = c.a.address();
    let old = entry(c.bounty, a, SLOT, 1);
    let new = entry(c.bounty, a, SLOT, 2);
    c.put(&old);
    c.put(&new);
    c.submission(&a, COMMITTED, 2, SLOT);
    c.at(CD + 10);
    assert_eq!(c.prune(&SolutionFilter::default()), vec![old.id]);
    assert!(c.a.client.store().get(&new.id).unwrap().is_some());
}

#[test]
fn an_entry_is_judged_by_its_own_solvers_submission() {
    let c = case();
    let b = c.s.w.party("b", SOL);
    let e = entry(c.bounty, b.address, SLOT, 1);
    c.put(&e);
    c.submission(&b.address, COMMITTED, 1, SLOT);
    // The client's own wallet has no Submission, which does not matter for this entry.
    c.at(CD + 10);
    c.stays(&e, "another solver's committed entry");
}

#[test]
fn a_filter_limits_what_is_pruned() {
    let c = case();
    let a = c.a.address();
    let b = c.s.w.party("b", SOL).address;
    let nowhere = Address::new_from_array([5; 32]);
    let mine = entry(nowhere, a, SLOT, 1);
    let theirs = entry(nowhere, b, SLOT, 2);
    let elsewhere = entry(Address::new_from_array([6; 32]), a, SLOT, 3);
    for e in [&mine, &theirs, &elsewhere] {
        c.put(e);
    }
    // All three could go; only those that match the filter do.
    assert_eq!(
        c.prune(&SolutionFilter {
            solver: Some(a),
            bounty: Some(nowhere)
        }),
        vec![mine.id]
    );
    assert_eq!(
        c.prune(&SolutionFilter {
            bounty: Some(nowhere),
            solver: None
        }),
        vec![theirs.id]
    );
    assert_eq!(c.prune(&SolutionFilter::default()), vec![elsewhere.id]);
}

#[test]
fn pruning_waits_for_an_answer_at_or_after_the_entrys_slot() {
    let c = case();
    let nowhere = Address::new_from_array([5; 32]);
    let e = entry(nowhere, c.a.address(), c.s.w.slot() + 3, 1);
    c.put(&e);
    c.goes(&e, "no Bounty, and an answer from the entry's slot");
    assert!(c.s.w.slot() >= e.id.created_slot);
}

#[test]
fn the_solution_is_not_in_the_debug_text_of_what_pruning_returns() {
    let c = case();
    let nowhere = Address::new_from_array([5; 32]);
    let mut e = entry(nowhere, c.a.address(), SLOT, 1);
    e.solution = vec![1, 2, 3, 4, 1, 2, 3, 4, 3, 4, 1, 2, 3, 4, 1, 2];
    c.put(&e);
    let deleted =
        c.a.client
            .prune_solutions(&SolutionFilter::default())
            .unwrap();
    assert_eq!(deleted.len(), 1);
    assert_eq!(
        deleted[0].solution, e.solution,
        "the caller gets the solution back"
    );
    assert!(!format!("{deleted:?}").contains("1, 2, 3, 4, 1, 2"));
}

/// The three reads of a decision go in one request, at finalized commitment, answered at or after
/// the entry's slot (spec 8, "Stored solutions").
#[test]
fn the_decision_reads_clock_bounty_and_submission_in_one_finalized_request() {
    let c = case();
    let a = c.a.address();
    let e = entry(c.bounty, a, SLOT, 1);
    c.put(&e);
    c.submission(&a, COMMITTED, 1, SLOT);
    c.at(CD + 10);
    let before = c.s.w.recording().account_requests().len();
    c.stays(&e, "held by its Submission");
    let requests = c.s.w.recording().account_requests();
    let own: Vec<_> = requests[before..]
        .iter()
        .filter(|(addresses, _)| addresses.contains(&c.bounty))
        .collect();
    assert_eq!(own.len(), 1, "one request names the Bounty: {own:?}");
    let (addresses, options) = own[0];
    let clock: Address = CLOCK_SYSVAR.parse().unwrap();
    let mut want = vec![clock, c.bounty, submission_pda(&c.bounty, &a).0];
    let mut got = addresses.clone();
    want.sort();
    got.sort();
    assert_eq!(
        got, want,
        "the clock, the Bounty and the Submission, together"
    );
    assert_eq!(
        options.commitment,
        Commitment::Finalized,
        "a deletion is decided on a finalized answer"
    );
    match options.min_context_slot {
        Some(slot) => assert!(
            slot >= e.id.created_slot,
            "the answer must be from the entry's slot ({}) or later, asked from {slot}",
            e.id.created_slot
        ),
        None => panic!("no minimum slot: the answer may be older than the entry"),
    }
    // Every request of the prune is of this kind: none at a lower commitment.
    for (_, options) in &requests[before..] {
        assert_eq!(options.commitment, Commitment::Finalized);
    }
}

/// An entry with a recorded commit whose outcome is not known is kept, whatever else would delete
/// it (spec 7.2, stored solutions), and goes once the record is removed.
#[test]
fn an_entry_with_a_commit_of_unknown_outcome_is_kept_until_the_record_is_removed() {
    type Setup = fn(&Case, &Address);
    let conditions: [(&str, Setup); 6] = [
        ("no Bounty", |c, _| {
            c.s.w.put_lamports(&c.bounty, 0);
            c.s.w.put(
                &c.bounty,
                solana_account::Account {
                    lamports: 0,
                    data: vec![],
                    owner: system_program(),
                    executable: false,
                    rent_epoch: 0,
                },
            );
        }),
        ("an earlier bounty instance", |c, a| {
            c.submission(a, COMMITTED, 1, SLOT - 5);
            let spec = BountySpec::sol(c.s.creator.address, 1, 2, givens(2));
            let mut spec = spec;
            spec.created_slot = SLOT + 7;
            c.s.w.put_bounty(&spec, spec.prize * 2);
        }),
        ("refunded", |c, a| {
            let mut spec = BountySpec::sol(c.s.creator.address, 1, 2, givens(2));
            spec.refunded = 1;
            c.s.w.put_bounty(&spec, 0);
            c.submission(a, COMMITTED, 1, SLOT);
        }),
        ("the reveal deadline passed", |c, a| {
            c.submission(a, COMMITTED, 1, SLOT);
            c.at(RD);
        }),
        ("no Submission after the commit deadline", |c, _| c.at(CD)),
        ("verified Submission after the commit deadline", |c, a| {
            c.submission(a, VERIFIED, 1, SLOT);
            c.at(CD + 5);
        }),
    ];
    for (what, setup) in conditions {
        let c = case();
        let a = c.a.address();
        let mut e = entry(c.bounty, a, SLOT, 1);
        let attempt = SignedAttempt {
            signature: solana_signature::Signature::from([7u8; 64]),
            last_valid_block_height: 99,
        };
        e.pending = vec![attempt];
        c.put(&e);
        setup(&c, &a);
        c.stays(
            &e,
            &format!("{what}, with a commit whose outcome is not known"),
        );
        c.a.client
            .store()
            .clear_pending(&e.id, &[attempt.signature], None)
            .unwrap();
        c.goes(&e, &format!("{what}, once the record is removed"));
    }
}
