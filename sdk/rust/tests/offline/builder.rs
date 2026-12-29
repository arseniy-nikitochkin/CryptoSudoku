//! The shape of the client: what its builder demands, and the plain defaults of the inputs.

use std::sync::Arc;

use solana_keypair::Keypair;
use sudoku_bounty_sdk::*;

fn is_invalid_input<T: std::fmt::Debug>(r: Result<T>) -> bool {
    matches!(r, Err(Error::InvalidInput { .. }))
}

#[test]
fn a_client_needs_a_transport_or_a_node_but_not_both() {
    assert!(
        is_invalid_input(SudokuBountyClient::builder().build()),
        "neither"
    );
    let transport: Arc<dyn Transport> = Arc::new(RpcTransport::new("http://127.0.0.1:9"));
    assert!(
        is_invalid_input(
            SudokuBountyClient::builder()
                .rpc_url("http://127.0.0.1:9")
                .transport(transport.clone())
                .build()
        ),
        "both"
    );
    // Neither of the valid forms connects to anything while it is built.
    assert!(SudokuBountyClient::builder()
        .rpc_url("http://127.0.0.1:9")
        .build()
        .is_ok());
    assert!(SudokuBountyClient::builder()
        .transport(transport)
        .build()
        .is_ok());
}

#[test]
fn the_shortcut_builds_without_a_connection() {
    let client = SudokuBountyClient::new("http://127.0.0.1:9", Keypair::new());
    assert_eq!(
        client.store().kind(),
        StoreKind::Memory,
        "the default store is in memory"
    );
    let shown = format!("{client:?}");
    assert!(shown.contains("SudokuBountyClient"));
}

#[test]
fn a_store_given_to_the_builder_is_the_one_the_client_has() {
    let store = Arc::new(MemorySolutionStore::new());
    let client = SudokuBountyClient::builder()
        .rpc_url("http://127.0.0.1:9")
        .store(store.clone())
        .build()
        .unwrap();
    let entry = StoredSolution {
        id: SolutionId {
            bounty: solana_address::Address::new_from_array([1; 32]),
            solver: solana_address::Address::new_from_array([2; 32]),
            created_slot: 5,
            commitment: [3; 32],
        },
        solution: vec![1, 2, 3, 4],
        pending: vec![],
        landed_slot: None,
    };
    store.put(&entry).unwrap();
    let listed = client.store().list(&SolutionFilter::default()).unwrap();
    assert_eq!(listed, vec![entry]);
}

#[test]
fn the_inputs_have_the_defaults_the_short_forms_use() {
    let bounty = solana_address::Address::new_from_array([9; 32]);
    let solution = [1u8, 2, 3];
    let c = Commit::new(bounty, &solution);
    assert_eq!(
        (c.bounty, c.solution, c.replace, c.allow_memory_only),
        (bounty, &solution[..], Replace::No, false)
    );
    let r = Reveal::new(bounty);
    assert_eq!(
        (r.bounty, r.solution, r.claim, r.wait_for_opening),
        (bounty, None, true, true)
    );
    assert_eq!(Replace::default(), Replace::No);
    let o = ActionOptions::default();
    assert!(o.on_progress.is_none());
    assert!(!o.abort.is_aborted());
    assert_eq!(
        (o.max_priority_fee_lamports, o.wait_for_finalization),
        (None, false)
    );
    let s = StatusOptions::default();
    assert_eq!(
        (s.solver, s.commitment, s.min_context_slot),
        (None, Commitment::Confirmed, None)
    );
    let f = BountyFilter::default();
    assert!(f.phases.is_empty());
    assert_eq!(
        (f.box_side, f.asset, f.mint, f.creator, f.solver),
        (None, None, None, None, None)
    );
    let f = SolutionFilter::default();
    assert_eq!((f.bounty, f.solver), (None, None));
}

#[test]
fn commitments_are_ordered_from_processed_to_finalized() {
    assert!(Commitment::Processed < Commitment::Confirmed);
    assert!(Commitment::Confirmed < Commitment::Finalized);
}
