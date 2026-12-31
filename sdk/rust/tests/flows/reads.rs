//! Status and listings, on accounts forged byte by byte and on bounties made through the client.

use solana_account::Account;
use solana_address::Address;
use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::per_asset;
use crate::scene::*;
use crate::world::*;

fn sorted(mut v: Vec<Address>) -> Vec<Address> {
    v.sort();
    v
}

fn addresses(list: &[BountyStatus]) -> Vec<Address> {
    sorted(list.iter().map(|s| s.account.address).collect())
}

// ---------------------------------------------------------------------------------------------
// Status at the edge of each phase
// ---------------------------------------------------------------------------------------------

fn phases_change_on_the_exact_second(asset: Asset) {
    let s = Scene::new(asset);
    let created = s.create(2, 1);
    let bounty = created.bounty;
    let a = s.solver("a");
    let total = asset.prize() * 2;
    let steps = [
        (CD - 1, BountyPhase::Commit),
        (CD, BountyPhase::Gap),
        (OPENS - 1, BountyPhase::Gap),
        (OPENS, BountyPhase::Reveal),
        (RD - 1, BountyPhase::Reveal),
        (RD, BountyPhase::Settlement),
    ];
    for (t, phase) in steps {
        s.w.warp_to(t);
        let st = a.client.status(&bounty).unwrap();
        assert_eq!(st.phase, phase, "at {t}");
        assert_eq!(st.now, t);
        assert_eq!(st.deadlines, default_deadlines());
        let side = st.solver.as_ref().unwrap();
        assert_eq!(side.outcome, SolverOutcome::None);
        assert!(side.submission.is_none());
        assert_eq!(
            side.next_action,
            if phase == BountyPhase::Commit {
                SolverAction::Commit { closes_at: CD }
            } else {
                SolverAction::Nothing
            },
            "at {t}"
        );
        if phase == BountyPhase::Settlement {
            assert!(st.winners_final);
            assert_eq!(st.refundable, total);
            assert_eq!(
                st.creator_action,
                CreatorAction::Close {
                    refund: total,
                    closes_accounts: true
                }
            );
        } else {
            assert!(!st.winners_final, "at {t}");
            assert_eq!(
                st.creator_action,
                CreatorAction::Wait { until: RD },
                "at {t}"
            );
        }
    }
}
per_asset!(phase_boundaries, phases_change_on_the_exact_second);

#[test]
fn a_status_at_a_later_slot_waits_for_it() {
    let s = Scene::new(Asset::Sol);
    let created = s.create(1, 1);
    let slot = s.w.slot();
    let st = s
        .client
        .status_with(
            &created.bounty,
            &StatusOptions {
                min_context_slot: Some(slot + 3),
                ..StatusOptions::default()
            },
        )
        .unwrap();
    assert!(
        st.context_slot >= slot + 3,
        "answered at {}",
        st.context_slot
    );
    assert_eq!(st.now, NOW);
}

#[test]
fn a_status_at_every_commitment_reads_the_same_bounty() {
    let s = Scene::new(Asset::Sol);
    let created = s.create(1, 1);
    for commitment in [
        Commitment::Processed,
        Commitment::Confirmed,
        Commitment::Finalized,
    ] {
        let st = s
            .client
            .status_with(
                &created.bounty,
                &StatusOptions {
                    commitment,
                    ..StatusOptions::default()
                },
            )
            .unwrap();
        assert_eq!(st.account.address, created.bounty);
        assert_eq!(st.phase, BountyPhase::Commit);
    }
}

// ---------------------------------------------------------------------------------------------
// Accounts the SDK cannot handle
// ---------------------------------------------------------------------------------------------

fn forge(s: &Scene, creator: &Address, id: u64, f: impl FnOnce(&mut BountySpec)) -> Address {
    let mut spec = BountySpec::sol(*creator, id, 2, givens(2));
    f(&mut spec);
    s.w.put_bounty(&spec, spec.prize * u64::from(spec.max_winners))
}

fn put_program_account(s: &Scene, address: &Address, data: Vec<u8>) {
    s.w.put(
        address,
        Account {
            lamports: s.w.rent(data.len()),
            data,
            owner: program_id(),
            executable: false,
            rent_epoch: 0,
        },
    );
}

#[test]
fn an_account_the_sdk_cannot_read_is_named_in_the_error() {
    let s = Scene::new(Asset::Sol);
    let creator = s.creator.address;
    let good = BountySpec::sol(creator, 1, 2, givens(2));
    let at = |id: u64| bounty_pda(&creator, id).0;

    // Lamports at an address do not make a bounty.
    let lamports_only = at(10);
    s.w.put_lamports(&lamports_only, SOL);
    invalid_account(s.client.status(&lamports_only), AccountReason::NotFound);
    invalid_account(s.client.status(&at(11)), AccountReason::NotFound);

    // An account of another program, with the bytes of a bounty.
    let foreign = at(12);
    s.w.put(
        &foreign,
        Account {
            lamports: s.w.rent(BOUNTY_LEN),
            data: BountySpec::sol(creator, 12, 2, givens(2)).to_bytes(),
            owner: token_program(),
            executable: false,
            rent_epoch: 0,
        },
    );
    invalid_account(s.client.status(&foreign), AccountReason::NotFound);

    let mut cases: Vec<(&str, u64, Vec<u8>, AccountReason)> = Vec::new();
    let mut b = good.clone();
    b.id = 20;
    let mut data = b.to_bytes();
    data[0] = 2;
    cases.push((
        "a Submission's discriminator",
        20,
        data,
        AccountReason::WrongDiscriminator,
    ));
    let mut b = good.clone();
    b.id = 21;
    let mut data = b.to_bytes();
    data.push(0);
    cases.push(("one byte too long", 21, data, AccountReason::WrongSize));
    let mut b = good.clone();
    b.id = 22;
    let mut data = b.to_bytes();
    data.pop();
    cases.push(("one byte too short", 22, data, AccountReason::WrongSize));
    let mut b = good.clone();
    b.id = 23;
    let mut data = b.to_bytes();
    data[4] = 5;
    cases.push((
        "a box side no board has",
        23,
        data,
        AccountReason::WrongSize,
    ));
    let mut b = good.clone();
    b.id = 24;
    b.version = 2;
    cases.push((
        "layout version 2",
        24,
        b.to_bytes(),
        AccountReason::UnsupportedVersion(2),
    ));
    // Mode 1 is proof mode, which the SDK reads (spec 7.2 "Mode-aware"); the modes that no one
    // knows are 2 and above.
    let mut b = good.clone();
    b.id = 25;
    b.mode = 3;
    cases.push((
        "admission mode 3",
        25,
        b.to_bytes(),
        AccountReason::UnsupportedMode(3),
    ));
    let mut b = good.clone();
    b.id = 28;
    b.mode = 255;
    cases.push((
        "admission mode 255",
        28,
        b.to_bytes(),
        AccountReason::UnsupportedMode(255),
    ));
    let mut b = good.clone();
    b.id = 27;
    b.mode = 2;
    cases.push((
        "admission mode 2",
        27,
        b.to_bytes(),
        AccountReason::UnsupportedMode(2),
    ));
    let mut b = good.clone();
    b.id = 26;
    b.asset = 9;
    cases.push((
        "asset 9",
        26,
        b.to_bytes(),
        AccountReason::UnsupportedAsset(9),
    ));
    for (what, id, data, reason) in cases {
        let address = at(id);
        put_program_account(&s, &address, data);
        match err_of(s.client.status(&address)) {
            Error::InvalidAccount(e) => {
                assert_eq!((e.address, e.reason), (address, reason), "{what}")
            }
            other => panic!("{what}: expected InvalidAccount({reason:?}), got {other:?}"),
        }
        // Nothing acts on such a bounty either.
        let before = s.sent();
        let a = s.solver("a");
        let r = a.client.commit(&address, &solution(2));
        match err_of(r) {
            Error::InvalidAccount(e) => assert_eq!(e.reason, reason, "{what}: commit"),
            other => panic!("{what}: commit expected InvalidAccount, got {other:?}"),
        }
        assert_eq!(s.sent(), before, "{what}: nothing was sent");
    }
}

#[test]
fn a_bounty_of_another_mode_is_refused_by_every_action() {
    for mode in [2u8, 3, 255] {
        a_bounty_of_mode_is_refused_by_every_action(mode);
    }
}

#[test]
fn a_proof_mode_bounty_is_read_and_refused_by_commit_reveal_and_claim() {
    // A mode the SDK knows, with the scheme the program always writes with it (spec 15.10): the
    // status reads it, and the three actions of the other mode refuse it before anything is sent.
    let s = Scene::new(Asset::Sol);
    let creator = s.creator.address;
    let bounty = forge(&s, &creator, 1, |b| {
        b.mode = 1;
        b.scheme = 1;
        b.commit_deadline = 0;
    });
    let status = s.client.status(&bounty).unwrap();
    assert_eq!(status.account.mode, AdmissionMode::Proof);
    assert_eq!(status.account.scheme, Some(1));
    let a = s.solver("a");
    let sent = s.sent();
    for (what, result) in [
        ("commit", a.client.commit(&bounty, &solution(2)).map(|_| ())),
        ("reveal", a.client.reveal(&bounty).map(|_| ())),
        ("claim", a.client.claim(&bounty).map(|_| ())),
    ] {
        match err_of(result) {
            Error::InvalidAccount(e) => {
                assert_eq!(e.reason, AccountReason::UnsupportedMode(1), "{what}")
            }
            other => panic!("{what}: expected InvalidAccount(UnsupportedMode(1)), got {other:?}"),
        }
    }
    assert_eq!(s.sent(), sent);
}

fn a_bounty_of_mode_is_refused_by_every_action(mode: u8) {
    let s = Scene::new(Asset::Sol);
    let creator = s.creator.address;
    let bounty = forge(&s, &creator, 1, |b| b.mode = mode);
    let a = s.solver("a");
    // A Submission exists, so the mode is the only thing wrong.
    let view = s.w.bounty_view(&bounty);
    s.w.put_submission(&SubmissionSpec {
        bounty,
        solver: a.address(),
        state: COMMITTED,
        commitment: commitment(&bounty, &a.address(), &solution(2)),
        seq: 0,
        bounty_created_slot: view.created_slot,
    });
    let sent = s.sent();
    for (what, result) in [
        ("commit", a.client.commit(&bounty, &solution(2)).map(|_| ())),
        ("reveal", a.client.reveal(&bounty).map(|_| ())),
        ("claim", a.client.claim(&bounty).map(|_| ())),
        ("close_bounty", s.client.close_bounty(&bounty).map(|_| ())),
        ("recover_rent", a.client.recover_rent(&bounty).map(|_| ())),
    ] {
        match err_of(result) {
            Error::InvalidAccount(e) => {
                assert_eq!(e.reason, AccountReason::UnsupportedMode(mode), "{what}")
            }
            other => {
                panic!("{what}: expected InvalidAccount(UnsupportedMode({mode})), got {other:?}")
            }
        }
    }
    assert_eq!(s.sent(), sent);
}

#[test]
fn a_malformed_submission_of_the_solver_is_an_error_of_the_status() {
    let s = Scene::new(Asset::Sol);
    let created = s.create(1, 1);
    let a = s.solver("a");
    let address = submission_pda(&created.bounty, &a.address()).0;
    let spec = SubmissionSpec {
        bounty: created.bounty,
        solver: a.address(),
        state: COMMITTED,
        commitment: [1; 32],
        seq: 0,
        bounty_created_slot: SLOT,
    };
    let mut bad_state = spec.to_bytes();
    bad_state[3] = 9;
    put_program_account(&s, &address, bad_state);
    match err_of(a.client.status(&created.bounty)) {
        Error::InvalidAccount(e) => {
            assert_eq!(
                (e.address, e.reason),
                (address, AccountReason::UnsupportedState(9))
            )
        }
        other => panic!("expected InvalidAccount(UnsupportedState(9)), got {other:?}"),
    }
    let mut wrong_type = spec.to_bytes();
    wrong_type[0] = 1;
    put_program_account(&s, &address, wrong_type);
    invalid_account(
        a.client.status(&created.bounty),
        AccountReason::WrongDiscriminator,
    );
    let mut long = spec.to_bytes();
    long.push(0);
    put_program_account(&s, &address, long);
    invalid_account(a.client.status(&created.bounty), AccountReason::WrongSize);
    let mut old = spec.to_bytes();
    old[1] = 2;
    put_program_account(&s, &address, old);
    invalid_account(
        a.client.status(&created.bounty),
        AccountReason::UnsupportedVersion(2),
    );
}

// ---------------------------------------------------------------------------------------------
// Listings
// ---------------------------------------------------------------------------------------------

struct Shelf {
    s: Scene,
    creator2: Party,
    solver: Party,
    mint_spl: Address,
    mint_t22: Address,
    b1: Address,
    b2: Address,
    b3: Address,
    b4: Address,
}

fn shelf() -> Shelf {
    let s = Scene::new(Asset::Sol);
    let c1 = s.creator.address;
    let creator2 = s.w.party("creator2", SOL);
    let solver = s.w.party("solver", SOL);
    let mint_spl = Address::new_from_array([0x51; 32]);
    let mint_t22 = Address::new_from_array([0x52; 32]);
    // B1: SOL, 4x4, commit phase. B2: SOL, 9x9, reveal phase. B3: SPL Token, 4x4, settlement.
    // B4: Token-2022, 16x16, commit phase.
    let b1 = forge(&s, &c1, 1, |_| {});
    let b2 = forge(&s, &c1, 2, |b| {
        b.box_side = 3;
        b.cells = givens(3);
        b.commit_deadline = NOW - 2_000;
        b.reveal_deadline = NOW + 5_000;
    });
    let b3 = forge(&s, &creator2.address, 3, |b| {
        b.asset = 1;
        b.mint = mint_spl;
        b.vault = Address::new_from_array([0x61; 32]);
        b.prize = TOKEN_PRIZE;
        b.commit_deadline = NOW - 9_000;
        b.reveal_deadline = NOW - 100;
    });
    let b4 = forge(&s, &creator2.address, 4, |b| {
        b.asset = 2;
        b.box_side = 4;
        b.cells = givens(4);
        b.mint = mint_t22;
        b.vault = Address::new_from_array([0x62; 32]);
        b.prize = TOKEN_PRIZE;
    });
    for b in [&b1, &b3] {
        s.w.put_submission(&SubmissionSpec {
            bounty: *b,
            solver: solver.address,
            state: COMMITTED,
            commitment: [7; 32],
            seq: 0,
            bounty_created_slot: SLOT,
        });
    }
    Shelf {
        s,
        creator2,
        solver,
        mint_spl,
        mint_t22,
        b1,
        b2,
        b3,
        b4,
    }
}

fn list(sh: &Shelf, filter: BountyFilter) -> Vec<Address> {
    addresses(&sh.s.client.list_bounties(&filter).expect("a listing"))
}

#[test]
fn each_filter_picks_its_bounties() {
    let sh = shelf();
    let (b1, b2, b3, b4) = (sh.b1, sh.b2, sh.b3, sh.b4);
    let c1 = sh.s.creator.address;
    let c2 = sh.creator2.address;
    let all = sorted(vec![b1, b2, b3, b4]);
    assert_eq!(list(&sh, BountyFilter::default()), all);
    let cases: Vec<(&str, BountyFilter, Vec<Address>)> = vec![
        (
            "commit phase",
            BountyFilter {
                phases: vec![BountyPhase::Commit],
                ..Default::default()
            },
            vec![b1, b4],
        ),
        (
            "reveal phase",
            BountyFilter {
                phases: vec![BountyPhase::Reveal],
                ..Default::default()
            },
            vec![b2],
        ),
        (
            "settlement",
            BountyFilter {
                phases: vec![BountyPhase::Settlement],
                ..Default::default()
            },
            vec![b3],
        ),
        (
            "two phases",
            BountyFilter {
                phases: vec![BountyPhase::Reveal, BountyPhase::Settlement],
                ..Default::default()
            },
            vec![b2, b3],
        ),
        (
            "gap, which none is in",
            BountyFilter {
                phases: vec![BountyPhase::Gap],
                ..Default::default()
            },
            vec![],
        ),
        (
            "box side 2",
            BountyFilter {
                box_side: Some(2),
                ..Default::default()
            },
            vec![b1, b3],
        ),
        (
            "box side 3",
            BountyFilter {
                box_side: Some(3),
                ..Default::default()
            },
            vec![b2],
        ),
        (
            "box side 4",
            BountyFilter {
                box_side: Some(4),
                ..Default::default()
            },
            vec![b4],
        ),
        (
            "SOL",
            BountyFilter {
                asset: Some(AssetKind::Sol),
                ..Default::default()
            },
            vec![b1, b2],
        ),
        (
            "SPL Token",
            BountyFilter {
                asset: Some(AssetKind::SplToken),
                ..Default::default()
            },
            vec![b3],
        ),
        (
            "Token-2022",
            BountyFilter {
                asset: Some(AssetKind::Token2022),
                ..Default::default()
            },
            vec![b4],
        ),
        (
            "one mint",
            BountyFilter {
                mint: Some(sh.mint_spl),
                ..Default::default()
            },
            vec![b3],
        ),
        (
            "another mint",
            BountyFilter {
                mint: Some(sh.mint_t22),
                ..Default::default()
            },
            vec![b4],
        ),
        (
            "a mint nobody uses",
            BountyFilter {
                mint: Some(Address::new_from_array([1; 32])),
                ..Default::default()
            },
            vec![],
        ),
        (
            "the first creator",
            BountyFilter {
                creator: Some(c1),
                ..Default::default()
            },
            vec![b1, b2],
        ),
        (
            "the second creator",
            BountyFilter {
                creator: Some(c2),
                ..Default::default()
            },
            vec![b3, b4],
        ),
        (
            "a creator of none",
            BountyFilter {
                creator: Some(sh.solver.address),
                ..Default::default()
            },
            vec![],
        ),
        (
            "a solver",
            BountyFilter {
                solver: Some(sh.solver.address),
                ..Default::default()
            },
            vec![b1, b3],
        ),
        (
            "creator and asset",
            BountyFilter {
                creator: Some(c2),
                asset: Some(AssetKind::Token2022),
                ..Default::default()
            },
            vec![b4],
        ),
        (
            "phase and solver",
            BountyFilter {
                phases: vec![BountyPhase::Settlement],
                solver: Some(sh.solver.address),
                ..Default::default()
            },
            vec![b3],
        ),
        (
            "filters that exclude each other",
            BountyFilter {
                box_side: Some(4),
                asset: Some(AssetKind::Sol),
                ..Default::default()
            },
            vec![],
        ),
    ];
    for (what, filter, expected) in cases {
        assert_eq!(list(&sh, filter), sorted(expected), "{what}");
    }
}

#[test]
fn a_solver_without_a_submission_has_an_empty_list() {
    let sh = shelf();
    let nobody = sh.s.w.party("nobody", 0).address;
    assert_eq!(
        list(
            &sh,
            BountyFilter {
                solver: Some(nobody),
                ..Default::default()
            }
        ),
        vec![]
    );
}

#[test]
fn a_listing_leaves_out_what_the_sdk_cannot_handle() {
    let sh = shelf();
    let s = &sh.s;
    let c = s.creator.address;
    // Modes nobody knows, another version, another asset, another type, other sizes, another owner.
    forge(s, &c, 90, |b| b.mode = 2);
    forge(s, &c, 98, |b| b.mode = 3);
    forge(s, &c, 99, |b| b.mode = 255);
    forge(s, &c, 91, |b| b.version = 2);
    forge(s, &c, 92, |b| b.asset = 9);
    let good = BountySpec::sol(c, 93, 2, givens(2));
    let at = |id: u64| bounty_pda(&c, id).0;
    let mut data = good.to_bytes();
    data[0] = 2;
    put_program_account(s, &at(93), data);
    let mut data = BountySpec::sol(c, 94, 2, givens(2)).to_bytes();
    data.push(0);
    put_program_account(s, &at(94), data);
    let mut data = BountySpec::sol(c, 95, 2, givens(2)).to_bytes();
    data[4] = 7;
    put_program_account(s, &at(95), data);
    s.w.put(
        &at(96),
        Account {
            lamports: s.w.rent(BOUNTY_LEN),
            data: BountySpec::sol(c, 96, 2, givens(2)).to_bytes(),
            owner: token_program(),
            executable: false,
            rent_epoch: 0,
        },
    );
    // Lamports sent to the address of a bounty that does not exist.
    s.w.put_lamports(&at(97), SOL);
    // A Submission's bytes, and a Bounty's bytes shortened to a Submission's size.
    put_program_account(
        s,
        &Address::new_from_array([0x77; 32]),
        SubmissionSpec {
            bounty: sh.b1,
            solver: sh.solver.address,
            state: COMMITTED,
            commitment: [0; 32],
            seq: 0,
            bounty_created_slot: SLOT,
        }
        .to_bytes(),
    );
    assert_eq!(
        list(&sh, BountyFilter::default()),
        sorted(vec![sh.b1, sh.b2, sh.b3, sh.b4]),
        "only the four bounties of the shelf"
    );
    assert_eq!(
        list(
            &sh,
            BountyFilter {
                solver: Some(sh.solver.address),
                ..Default::default()
            }
        ),
        sorted(vec![sh.b1, sh.b3])
    );
}

#[test]
fn a_listing_carries_no_solver_side_and_no_mint() {
    let sh = shelf();
    let list = sh.s.client.list_bounties(&BountyFilter::default()).unwrap();
    for st in list {
        assert!(st.solver.is_none(), "{}", st.account.address);
        assert!(st.mint.is_none());
    }
}

#[test]
fn a_solver_with_more_than_a_hundred_bounties_gets_them_all() {
    let s = Scene::new(Asset::Sol);
    let c = s.creator.address;
    let solver = s.w.party("solver", SOL);
    let mut expected = Vec::new();
    for id in 1..=105u64 {
        let b = forge(&s, &c, id, |_| {});
        s.w.put_submission(&SubmissionSpec {
            bounty: b,
            solver: solver.address,
            state: COMMITTED,
            commitment: [id as u8; 32],
            seq: 0,
            bounty_created_slot: SLOT,
        });
        expected.push(b);
    }
    // And one bounty the solver has nothing on.
    forge(&s, &c, 200, |_| {});
    let got = s
        .client
        .list_bounties(&BountyFilter {
            solver: Some(solver.address),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(addresses(&got), sorted(expected));
    assert_eq!(
        s.client
            .list_bounties(&BountyFilter::default())
            .unwrap()
            .len(),
        106
    );
}

#[test]
fn a_bounty_made_again_at_an_address_keeps_only_its_own_submissions() {
    let s = Scene::new(Asset::Sol);
    let created = s.create(2, 1);
    let bounty = created.bounty;
    let old = s.solver("old");
    old.client.commit(&bounty, &solution(2)).unwrap();
    s.w.warp_to(RD);
    s.client.close_bounty(&bounty).unwrap();
    let again = s.create(2, 1);
    assert_eq!(again.bounty, bounty);
    let new = s.solver("new");
    new.client.commit(&bounty, &solution(2)).unwrap();
    // The account of the earlier instance is still there, and is not listed.
    assert!(s.w.has_submission(&bounty, &old.address()));
    let listed = s.client.list_submissions(&bounty).unwrap();
    assert_eq!(
        listed
            .iter()
            .map(|l| l.submission.solver)
            .collect::<Vec<_>>(),
        vec![new.address()]
    );
    assert_eq!(listed[0].submission.seq, 0);
    let st = old.client.status(&bounty).unwrap();
    assert!(!st.solver.as_ref().unwrap().belongs_to_this_bounty);
}

#[test]
fn submissions_are_listed_by_sequence_number_with_their_standing() {
    let s = Scene::new(Asset::Sol);
    let c = s.creator.address;
    // Two prizes; winners are 0 and 3; 2 is verified but displaced; 1 is committed; 4 is stale.
    let bounty = forge(&s, &c, 1, |b| {
        b.winners = vec![0, 3];
        b.commit_count = 5;
        b.commit_deadline = NOW - 2_000;
        b.reveal_deadline = NOW + 5_000;
    });
    let solvers: Vec<Party> = (0..5).map(|i| s.w.party(&format!("s{i}"), SOL)).collect();
    let rows = [
        (3u32, VERIFIED, SLOT),
        (0, VERIFIED, SLOT),
        (2, VERIFIED, SLOT),
        (1, COMMITTED, SLOT),
        (4, COMMITTED, SLOT - 1),
    ];
    for (solver, (seq, state, slot)) in solvers.iter().zip(rows) {
        s.w.put_submission(&SubmissionSpec {
            bounty,
            solver: solver.address,
            state,
            commitment: [seq as u8; 32],
            seq,
            bounty_created_slot: slot,
        });
    }
    let listed = s.client.list_submissions(&bounty).unwrap();
    let got: Vec<(u32, bool, bool)> = listed
        .iter()
        .map(|l| (l.submission.seq, l.is_winner, l.claimable))
        .collect();
    // Seq 0 is below N and can be paid at once; seq 3 waits for the reveal deadline.
    assert_eq!(
        got,
        vec![
            (0, true, true),
            (1, false, false),
            (2, false, false),
            (3, true, false)
        ]
    );
    s.w.warp_to(RD);
    let got: Vec<(u32, bool, bool)> = s
        .client
        .list_submissions(&bounty)
        .unwrap()
        .iter()
        .map(|l| (l.submission.seq, l.is_winner, l.claimable))
        .collect();
    assert_eq!(
        got,
        vec![
            (0, true, true),
            (1, false, false),
            (2, false, false),
            (3, true, true)
        ]
    );
}

#[test]
fn more_than_a_hundred_submissions_are_listed() {
    let s = Scene::new(Asset::Sol);
    let c = s.creator.address;
    let bounty = forge(&s, &c, 1, |b| b.commit_count = 130);
    let mut expected = Vec::new();
    for seq in (0..130u32).rev() {
        let solver = Address::new_from_array({
            let mut bytes = [0u8; 32];
            bytes[..4].copy_from_slice(&seq.to_le_bytes());
            bytes[4] = 0xAB;
            bytes
        });
        s.w.put_submission(&SubmissionSpec {
            bounty,
            solver,
            state: COMMITTED,
            commitment: [0; 32],
            seq,
            bounty_created_slot: SLOT,
        });
        expected.push(seq);
    }
    let listed = s.client.list_submissions(&bounty).unwrap();
    let seqs: Vec<u32> = listed.iter().map(|l| l.submission.seq).collect();
    expected.sort();
    assert_eq!(seqs, expected);
}
