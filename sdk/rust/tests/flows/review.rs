//! Cases found by a review: a store that fails on every call, what `Debug` prints for built
//! instructions, and a board that an account holds with values out of range.

use std::sync::Arc;

use solana_address::Address;
use solana_signature::Signature;
use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::scene::*;
use crate::world::*;

/// A store that fails on every call.
struct Failing;

fn fail(operation: StoreOperation) -> StoreError {
    StoreError {
        operation,
        message: "the disk is gone".into(),
    }
}

impl SolutionStore for Failing {
    fn kind(&self) -> StoreKind {
        StoreKind::Custom
    }
    fn put(&self, _: &StoredSolution) -> Result<bool, StoreError> {
        Err(fail(StoreOperation::Write))
    }
    fn get(&self, _: &SolutionId) -> Result<Option<StoredSolution>, StoreError> {
        Err(fail(StoreOperation::Read))
    }
    fn list(&self, _: &SolutionFilter) -> Result<Vec<StoredSolution>, StoreError> {
        Err(fail(StoreOperation::Read))
    }
    fn add_pending(&self, _: &SolutionId, _: &SignedAttempt) -> Result<(), StoreError> {
        Err(fail(StoreOperation::Pending))
    }
    fn clear_pending(
        &self,
        _: &SolutionId,
        _: &[Signature],
        _: Option<u64>,
    ) -> Result<(), StoreError> {
        Err(fail(StoreOperation::Pending))
    }
    fn delete(&self, _: &SolutionId) -> Result<(), StoreError> {
        Err(fail(StoreOperation::Delete))
    }
}

#[test]
fn a_solution_kept_in_memory_is_found_when_the_store_cannot_be_read() {
    let s = Scene::new(Asset::Sol);
    let bounty = s.create(1, 1).bounty;
    let a = s.solver("a");
    let client = s.w.client_with(Some(&a.p), None, Some(Arc::new(Failing)));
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
    assert!(r.transaction.is_some(), "the commit landed");
    // Status finds it in memory, although the store's `list` fails.
    let st = client.status(&bounty).unwrap();
    assert_eq!(
        st.solver.as_ref().unwrap().solution_stored,
        Some(StoreKind::Memory)
    );
    // And the reveal on the same client uses it.
    s.w.warp_to(OPENS);
    let sent = s.sent();
    let r = client.reveal(&bounty).unwrap();
    assert_eq!(r.outcome, RevealOutcome::Revealed);
    assert_eq!(s.sent(), sent + 1);
}

#[test]
fn when_no_store_holds_a_match_the_error_of_the_store_is_returned() {
    let s = Scene::new(Asset::Sol);
    let bounty = s.create(1, 1).bounty;
    let a = s.solver("a");
    a.client.commit(&bounty, &solution(2)).unwrap();
    s.w.warp_to(OPENS);
    // A client of the same wallet whose memory is empty and whose store cannot be read.
    let other = s.w.client_with(Some(&a.p), None, Some(Arc::new(Failing)));
    let sent = s.sent();
    match err_of(other.reveal(&bounty)) {
        Error::SolutionStore(e) => {
            assert_eq!(e.operation, StoreOperation::Read);
            assert_eq!(e.message, "the disk is gone");
        }
        e => panic!("expected the store's error, got {e:?}"),
    }
    assert_eq!(s.sent(), sent, "nothing was sent");
    // Status still answers, and does not claim to hold a solution.
    let st = other.status(&bounty).unwrap();
    assert_eq!(st.solver.as_ref().unwrap().solution_stored, None);
}

fn without_spaces(text: &str) -> String {
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

fn built_reveal_hides_the_solution(asset: Asset) {
    let s = Scene::new(asset);
    let bounty = s.create(1, 1).bounty;
    let a = s.solver("a");
    let right = solution(2);
    a.client.commit(&bounty, &right).unwrap();
    s.w.warp_to(OPENS);
    let built = a
        .client
        .instructions()
        .reveal(&Reveal {
            solution: Some(&right),
            ..Reveal::new(bounty)
        })
        .unwrap();
    // The solution is in the data of the instruction, which is what must not be printed.
    let digits: Vec<String> = right.iter().map(u8::to_string).collect();
    let needle = digits.join(",");
    assert!(
        built
            .instructions
            .iter()
            .any(|i| without_spaces(&format!("{:?}", i.data)).contains(&needle)),
        "the instruction does carry the solution"
    );
    for text in [format!("{built:?}"), format!("{built:#?}")] {
        assert!(
            !without_spaces(&text).contains(&needle),
            "the solution is printed: {text}"
        );
    }
}

#[test]
fn built_reveal_instructions_print_without_the_solution_sol() {
    built_reveal_hides_the_solution(Asset::Sol)
}

#[test]
fn built_reveal_instructions_print_without_the_solution_spl_token() {
    built_reveal_hides_the_solution(Asset::Spl)
}

#[test]
fn a_board_with_values_out_of_range_displays_without_panicking() {
    let s = Scene::new(Asset::Sol);
    let creator = s.creator.address;
    for value in [5u8, 17, 100, 200, 201, 250, 255] {
        let mut cells = givens(2);
        cells[0] = value;
        let spec = BountySpec::sol(creator, u64::from(value) + 100, 2, cells);
        let address: Address = s.w.put_bounty(&spec, spec.prize);
        let st = s.client.status(&address).unwrap();
        let board = &st.account.board;
        let line = format!("{board}");
        assert_eq!(line.chars().count(), 16, "value {value}: {line:?}");
        let grid = format!("{board:#}");
        assert!(grid.lines().count() >= 4, "value {value}: {grid:?}");
    }
}
