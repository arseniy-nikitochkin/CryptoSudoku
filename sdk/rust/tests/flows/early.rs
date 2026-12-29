//! Mistakes that cost no fee: the SDK refuses before it signs, and the tests count the
//! transactions that were sent.

use std::fmt::Debug;
use std::time::Duration;

use solana_account::Account;
use solana_address::Address;
use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::per_asset;
use crate::scene::*;
use crate::world::*;

/// Runs `f` and asserts that it sent nothing.
#[track_caller]
fn quiet<T: Debug>(s: &Scene, f: impl FnOnce() -> Result<T>) -> Result<T> {
    let before = s.sent();
    let result = f();
    assert_eq!(s.sent(), before, "nothing may be sent: {result:?}");
    result
}

// ---------------------------------------------------------------------------------------------
// Boards
// ---------------------------------------------------------------------------------------------

fn bounty_with_board(s: &Scene, board: Board, id: u64) -> CreateBounty {
    CreateBounty {
        board,
        ..s.input(1, id)
    }
}

#[test]
fn givens_that_repeat_a_value_are_refused_before_anything_is_sent() {
    let s = Scene::new(Asset::Sol);
    // 4x4 boards with a repeat in a row, in a column and in a box.
    let boards = [
        ("a row", "1100000000000000"),
        ("a column", "1000000010000000"),
        ("a box", "1000010000000000"),
    ];
    for (what, text) in boards {
        let board = Board::parse(text).unwrap();
        let r = quiet(&s, || {
            s.client.create_bounty(bounty_with_board(&s, board, 1))
        });
        match err_of(r) {
            Error::InvalidBoard { reason, .. } => {
                assert_eq!(reason, BoardError::InvalidGivens, "{what}")
            }
            other => panic!("{what}: expected InvalidBoard, got {other:?}"),
        }
    }
}

#[test]
fn boards_of_every_size_are_accepted() {
    for box_side in [2u8, 3, 4] {
        let s = Scene::new(Asset::Sol);
        let input = CreateBounty {
            board: puzzle(box_side),
            ..s.input(1, 1)
        };
        let created = s.client.create_bounty(input).unwrap();
        assert_eq!(
            s.client.status(&created.bounty).unwrap().account.board,
            puzzle(box_side)
        );
    }
}

// ---------------------------------------------------------------------------------------------
// Schedules, at each limit and one second beyond
// ---------------------------------------------------------------------------------------------

fn create_with(s: &Scene, schedule: Schedule, id: u64) -> Result<CreatedBounty> {
    s.client.create_bounty(CreateBounty {
        schedule,
        ..s.input(1, id)
    })
}

fn relative(commit_for: u64, reveal_for: u64) -> Schedule {
    Schedule::Relative {
        commit_for: Duration::from_secs(commit_for),
        reveal_for: Duration::from_secs(reveal_for),
    }
}

fn absolute(commit_deadline: i64, reveal_deadline: i64) -> Schedule {
    Schedule::Absolute {
        commit_deadline,
        reveal_deadline,
    }
}

#[test]
fn relative_schedules_at_their_limits() {
    let s = Scene::new(Asset::Sol);
    for (id, (commit_for, reveal_for)) in [(89, 3_600), (90, 3_599), (0, 3_600), (90, 0)]
        .into_iter()
        .enumerate()
    {
        let r = quiet(&s, || {
            create_with(&s, relative(commit_for, reveal_for), id as u64 + 1)
        });
        invalid_schedule(r);
    }
    // Exactly the limits are accepted.
    let created = create_with(&s, relative(90, 3_600), 10).unwrap();
    assert_eq!(created.deadlines.commit_deadline, NOW + 90);
    assert_eq!(created.deadlines.reveal_opens, NOW + 90 + GAP);
    assert_eq!(created.deadlines.reveal_deadline, NOW + 90 + GAP + 3_600);
}

#[test]
fn relative_schedule_reveal_deadline_is_at_most_a_year_from_now() {
    let s = Scene::new(Asset::Sol);
    let year = MAX_SCHEDULE as u64;
    // reveal_deadline = now + commit_for + 60 + reveal_for.
    let r = quiet(&s, || create_with(&s, relative(90, year - 150 + 1), 1));
    invalid_schedule(r);
    let created = create_with(&s, relative(90, year - 150), 2).unwrap();
    assert_eq!(created.deadlines.reveal_deadline, NOW + MAX_SCHEDULE);
}

#[test]
fn a_relative_schedule_is_whole_seconds() {
    let s = Scene::new(Asset::Sol);
    let r = quiet(&s, || {
        create_with(
            &s,
            Schedule::Relative {
                commit_for: Duration::from_millis(90_500),
                reveal_for: Duration::from_secs(3_600),
            },
            1,
        )
    });
    invalid_schedule(r);
}

#[test]
fn absolute_schedules_at_their_limits() {
    let s = Scene::new(Asset::Sol);
    let cd = NOW + 1_000;
    let min_reveal = cd + GAP + MIN_REVEAL_WINDOW;
    let refused = [
        (
            NOW + MIN_COMMIT_WINDOW - 1,
            NOW + MIN_COMMIT_WINDOW - 1 + GAP + MIN_REVEAL_WINDOW,
        ),
        (NOW, NOW + GAP + MIN_REVEAL_WINDOW),
        (cd, min_reveal - 1),
        (cd, cd),
        (cd, NOW + MAX_SCHEDULE + 1),
        (NOW + MAX_SCHEDULE, NOW + MAX_SCHEDULE),
        (NOW - 1, NOW + 100_000),
    ];
    for (i, (c, r)) in refused.into_iter().enumerate() {
        let result = quiet(&s, || create_with(&s, absolute(c, r), i as u64 + 1));
        invalid_schedule(result);
    }
    let accepted = [
        (
            NOW + MIN_COMMIT_WINDOW,
            NOW + MIN_COMMIT_WINDOW + GAP + MIN_REVEAL_WINDOW,
        ),
        (cd, min_reveal),
        (cd, NOW + MAX_SCHEDULE),
    ];
    for (i, (c, r)) in accepted.into_iter().enumerate() {
        let created = create_with(&s, absolute(c, r), 100 + i as u64)
            .unwrap_or_else(|e| panic!("({c}, {r}) is within the limits: {e:?}"));
        assert_eq!(created.deadlines.commit_deadline, c);
        assert_eq!(created.deadlines.reveal_deadline, r);
        assert_eq!(created.deadlines.reveal_opens, c + GAP);
    }
}

// ---------------------------------------------------------------------------------------------
// Winners and prizes
// ---------------------------------------------------------------------------------------------

#[test]
fn the_number_of_winners_is_one_to_thirty_two() {
    let s = Scene::new(Asset::Sol);
    for winners in [0u8, 33, 255] {
        let r = quiet(&s, || {
            s.client.create_bounty(CreateBounty {
                winners,
                ..s.input(1, 1)
            })
        });
        invalid_input(r, "winners");
    }
    for (id, winners) in [(2u64, 1u8), (3, 32)] {
        let created = s
            .client
            .create_bounty(CreateBounty {
                winners,
                ..s.input(1, id)
            })
            .unwrap();
        assert_eq!(
            s.client
                .status(&created.bounty)
                .unwrap()
                .account
                .max_winners,
            winners
        );
    }
}

#[test]
fn a_prize_of_nothing_or_one_that_overflows_is_refused() {
    let s = Scene::new(Asset::Sol);
    let r = quiet(&s, || {
        s.client.create_bounty(CreateBounty {
            prize: Prize::Sol { per_winner: 0 },
            ..s.input(1, 1)
        })
    });
    invalid_input(r, "prize");
    // per_winner times winners does not fit a u64.
    let r = quiet(&s, || {
        s.client.create_bounty(CreateBounty {
            prize: Prize::Sol {
                per_winner: u64::MAX / 2 + 1,
            },
            winners: 2,
            ..s.input(1, 2)
        })
    });
    invalid_input(r, "prize");
}

#[test]
fn a_token_prize_of_nothing_or_one_that_overflows_is_refused() {
    let s = Scene::new(Asset::Spl);
    let mint = s.mint.unwrap();
    let r = quiet(&s, || {
        s.client.create_bounty(CreateBounty {
            prize: Prize::Token {
                mint,
                per_winner: 0,
            },
            ..s.input(1, 1)
        })
    });
    invalid_input(r, "prize");
    let r = quiet(&s, || {
        s.client.create_bounty(CreateBounty {
            prize: Prize::Token {
                mint,
                per_winner: u64::MAX / 2 + 1,
            },
            winners: 2,
            ..s.input(1, 2)
        })
    });
    invalid_input(r, "prize");
}

// ---------------------------------------------------------------------------------------------
// Mints
// ---------------------------------------------------------------------------------------------

fn create_with_mint(s: &Scene, mint: Address) -> Result<CreatedBounty> {
    s.client.create_bounty(CreateBounty {
        prize: Prize::Token {
            mint,
            per_winner: TOKEN_PRIZE,
        },
        ..s.input(1, 1)
    })
}

fn put_raw_mint(s: &Scene, owner: Address, data: Vec<u8>) -> Address {
    let address = s.w.party("raw mint", 0).address;
    s.w.put(
        &address,
        Account {
            lamports: s.w.rent(data.len()),
            data,
            owner,
            executable: false,
            rent_epoch: 0,
        },
    );
    address
}

#[test]
fn a_mint_that_cannot_be_used_is_refused_with_its_reason() {
    let s = Scene::new(Asset::Spl);
    let spl_bytes = MintSpec::new(token_program()).bytes();
    let missing = s.w.party("missing mint", 0).address;
    let cases: Vec<(&str, Address, MintReason)> = vec![
        ("no account", missing, MintReason::NotFound),
        (
            "owned by the system program",
            put_raw_mint(&s, system_program(), spl_bytes.clone()),
            MintReason::WrongOwner,
        ),
        (
            "owned by the program of the bounties",
            put_raw_mint(&s, program_id(), spl_bytes.clone()),
            MintReason::WrongOwner,
        ),
        (
            "too short",
            put_raw_mint(&s, token_program(), spl_bytes[..40].to_vec()),
            MintReason::Malformed,
        ),
        (
            "a token account",
            put_raw_mint(
                &s,
                token_program(),
                TokenAccountSpec::new(token_program(), missing, missing, 0).bytes(),
            ),
            MintReason::Malformed,
        ),
        (
            "never initialized",
            put_raw_mint(&s, token_program(), {
                let mut spec = MintSpec::new(token_program());
                spec.initialized = false;
                spec.bytes()
            }),
            MintReason::Uninitialized,
        ),
    ];
    for (what, mint, reason) in cases {
        let r = quiet(&s, || create_with_mint(&s, mint));
        match err_of(r) {
            Error::UnsupportedMint(e) => {
                assert_eq!((e.mint, &e.reason), (mint, &reason), "{what}: {e:?}")
            }
            other => panic!("{what}: expected UnsupportedMint({reason:?}), got {other:?}"),
        }
    }
}

fn names(mut v: Vec<String>) -> Vec<String> {
    v.sort();
    v
}

#[test]
fn every_rejected_extension_is_refused_by_name() {
    for (name, ty) in ext::REJECTED {
        let s = Scene::new(Asset::Token2022);
        let mint =
            s.w.add_mint(&MintSpec::new(token_2022_program()).with_extension(ty));
        let r = quiet(&s, || create_with_mint(&s, mint));
        match err_of(r) {
            Error::UnsupportedMint(e) => {
                assert_eq!(e.mint, mint);
                assert_eq!(
                    e.reason,
                    MintReason::Extensions(vec![name.to_string()]),
                    "{name}"
                );
            }
            other => panic!("{name}: expected UnsupportedMint, got {other:?}"),
        }
    }
}

#[test]
fn an_unknown_extension_is_refused_as_unknown() {
    let s = Scene::new(Asset::Token2022);
    let mint =
        s.w.add_mint(&MintSpec::new(token_2022_program()).with_extension_value(99, &[1, 2]));
    let r = quiet(&s, || create_with_mint(&s, mint));
    unsupported_mint(r, MintReason::Extensions(vec!["unknown:99".to_string()]));
}

#[test]
fn only_the_rejected_extensions_of_a_mixed_mint_are_named() {
    let s = Scene::new(Asset::Token2022);
    let spec = MintSpec::new(token_2022_program())
        .with_extension(ext::METADATA_POINTER)
        .with_extension(ext::TRANSFER_HOOK)
        .with_extension(ext::INTEREST_BEARING_CONFIG)
        .with_extension(ext::PERMANENT_DELEGATE);
    let mint = s.w.add_mint(&spec);
    match err_of(quiet(&s, || create_with_mint(&s, mint))) {
        Error::UnsupportedMint(e) => match e.reason {
            MintReason::Extensions(found) => {
                assert_eq!(
                    names(found),
                    vec!["PermanentDelegate".to_string(), "TransferHook".to_string()]
                )
            }
            other => panic!("expected Extensions, got {other:?}"),
        },
        other => panic!("expected UnsupportedMint, got {other:?}"),
    }
}

#[test]
fn a_token_2022_mint_without_extensions_and_one_with_every_allowed_extension_are_accepted() {
    for asset in [Asset::Token2022, Asset::Token2022Extensions, Asset::Spl] {
        let s = Scene::new(asset);
        let created = s.create(1, 1);
        assert_eq!(
            created.mint.as_ref().unwrap().rejected_extensions,
            Vec::<String>::new()
        );
    }
}

// ---------------------------------------------------------------------------------------------
// The creator's token account
// ---------------------------------------------------------------------------------------------

fn token_scene(asset: Asset) -> (Scene, Address) {
    let s = Scene::new(asset);
    let source = s.ata_of(&s.creator.address);
    (s, source)
}

fn set_source(s: &Scene, source: &Address, spec: TokenAccountSpec) {
    s.w.put_token_account(source, &spec);
}

fn source_spec(s: &Scene, amount: u64) -> TokenAccountSpec {
    TokenAccountSpec::associated(
        s.program().unwrap(),
        s.mint.unwrap(),
        s.creator.address,
        amount,
    )
}

fn source_checks(asset: Asset) {
    let winners = 3u8;
    let total = TOKEN_PRIZE * u64::from(winners);
    // Missing.
    let (s, source) = token_scene(asset);
    s.w.put(
        &source,
        Account {
            lamports: 0,
            data: vec![],
            owner: system_program(),
            executable: false,
            rent_epoch: 0,
        },
    );
    let e = token_account(
        quiet(&s, || s.client.create_bounty(s.input(winners, 1))),
        TokenAccountRole::Source,
        TokenAccountReason::Missing,
    );
    assert_eq!(e.account, source);
    // Frozen.
    let (s, source) = token_scene(asset);
    set_source(&s, &source, source_spec(&s, total).frozen());
    token_account(
        quiet(&s, || s.client.create_bounty(s.input(winners, 1))),
        TokenAccountRole::Source,
        TokenAccountReason::Frozen,
    );
    // One unit short, then exactly enough.
    let (s, source) = token_scene(asset);
    set_source(&s, &source, source_spec(&s, total - 1));
    token_account(
        quiet(&s, || s.client.create_bounty(s.input(winners, 1))),
        TokenAccountRole::Source,
        TokenAccountReason::InsufficientBalance,
    );
    set_source(&s, &source, source_spec(&s, total));
    s.client.create_bounty(s.input(winners, 1)).unwrap();
    assert_eq!(s.w.token_balance(&source), 0);
}
#[test]
fn the_source_account_is_checked_spl_token() {
    source_checks(Asset::Spl)
}
#[test]
fn the_source_account_is_checked_token_2022() {
    source_checks(Asset::Token2022)
}
#[test]
fn the_source_account_is_checked_token_2022_with_extensions() {
    source_checks(Asset::Token2022Extensions)
}

fn cpi_guard_checks(asset: Asset) {
    let (s, source) = token_scene(asset);
    let total = TOKEN_PRIZE * 2;
    let guarded = |on: u8| source_spec(&s, total).with_extension_value(ext::CPI_GUARD, &[on]);
    set_source(&s, &source, guarded(1));
    token_account(
        quiet(&s, || s.client.create_bounty(s.input(2, 1))),
        TokenAccountRole::Source,
        TokenAccountReason::CpiGuard,
    );
    // The extension switched off is no obstacle.
    set_source(&s, &source, guarded(0));
    s.client.create_bounty(s.input(2, 1)).unwrap();
}
#[test]
fn a_source_with_cpi_guard_is_refused_token_2022() {
    cpi_guard_checks(Asset::Token2022)
}
#[test]
fn a_source_with_cpi_guard_is_refused_token_2022_with_extensions() {
    cpi_guard_checks(Asset::Token2022Extensions)
}

// ---------------------------------------------------------------------------------------------
// Destinations of a claim and of a refund
// ---------------------------------------------------------------------------------------------

/// A bounty of one prize whose only winner (`a`, sequence 0) has revealed without claiming.
fn winner_waiting(s: &Scene, id: u64) -> (Address, Solver) {
    let created = s.create(1, id);
    let a = s.solver("a");
    a.client.commit(&created.bounty, &solution(2)).unwrap();
    s.w.warp_to(OPENS);
    let r = a
        .client
        .reveal_with(
            Reveal {
                claim: false,
                ..Reveal::new(created.bounty)
            },
            &ActionOptions::default(),
        )
        .unwrap();
    assert_eq!(r.claim_skipped, Some(ClaimSkipped::NotRequested));
    assert!(r.claim_due);
    (created.bounty, a)
}

/// The ways a destination cannot take the prize, as the account is written at the address of the
/// associated token account.
fn bad_destinations(s: &Scene, owner: &Address) -> Vec<(TokenAccountReason, TokenAccountSpec)> {
    let program = s.program().unwrap();
    let mint = s.mint.unwrap();
    let base = || TokenAccountSpec::associated(program, mint, *owner, 0);
    let stranger = Address::new_from_array([9; 32]);
    let mut out = vec![
        (TokenAccountReason::Frozen, base().frozen()),
        (
            TokenAccountReason::WrongOwner,
            TokenAccountSpec::associated(program, mint, stranger, 0),
        ),
    ];
    if program == token_2022_program() {
        out.push((
            TokenAccountReason::MemoRequired,
            base().with_extension_value(ext::MEMO_TRANSFER, &[1]),
        ));
    }
    out
}

fn claim_destination_checks(asset: Asset) {
    let s = Scene::new(asset);
    let (bounty, a) = winner_waiting(&s, 1);
    let destination = s.ata_of(&a.address());
    for (reason, spec) in bad_destinations(&s, &a.address()) {
        s.w.put_token_account(&destination, &spec);
        // By the winner and by somebody else, with and without a separate fee payer.
        let other = s.solver("other");
        let payer = s.w.party("payer", SOL);
        let helper = s.w.client_with(Some(&other.p), Some(&payer), None);
        let claim = Claim {
            bounty,
            solver: Some(a.address()),
        };
        let e = token_account(
            quiet(&s, || a.client.claim(&bounty)),
            TokenAccountRole::Destination,
            reason,
        );
        assert_eq!(e.account, destination, "{reason:?}");
        token_account(
            quiet(&s, || {
                other.client.claim_with(claim, &ActionOptions::default())
            }),
            TokenAccountRole::Destination,
            reason,
        );
        token_account(
            quiet(&s, || helper.claim_with(claim, &ActionOptions::default())),
            TokenAccountRole::Destination,
            reason,
        );
    }
}
#[test]
fn an_unusable_destination_stops_a_claim_spl_token() {
    claim_destination_checks(Asset::Spl)
}
#[test]
fn an_unusable_destination_stops_a_claim_token_2022() {
    claim_destination_checks(Asset::Token2022)
}
#[test]
fn an_unusable_destination_stops_a_claim_token_2022_with_extensions() {
    claim_destination_checks(Asset::Token2022Extensions)
}

fn refund_destination_checks(asset: Asset) {
    let s = Scene::new(asset);
    let created = s.create(2, 1);
    let creator = s.creator.address;
    s.w.warp_to(RD);
    let destination = s.ata_of(&creator);
    for (reason, spec) in bad_destinations(&s, &creator) {
        s.w.put_token_account(&destination, &spec);
        token_account(
            quiet(&s, || s.client.close_bounty(&created.bounty)),
            TokenAccountRole::Destination,
            reason,
        );
    }
}
#[test]
fn an_unusable_destination_stops_a_refund_spl_token() {
    refund_destination_checks(Asset::Spl)
}
#[test]
fn an_unusable_destination_stops_a_refund_token_2022() {
    refund_destination_checks(Asset::Token2022)
}

// ---------------------------------------------------------------------------------------------
// No wallet
// ---------------------------------------------------------------------------------------------

fn no_wallet_checks(asset: Asset) {
    let s = Scene::new(asset);
    let created = s.create(2, 1);
    let bounty = created.bounty;
    let payer = s.w.party("payer", SOL);
    let a = s.solver("a");
    a.client.commit(&bounty, &solution(2)).unwrap();
    let nobody = s.w.client_with(None, None, None);
    let only_payer = s.w.client_with(None, Some(&payer), None);
    for (what, client) in [("no signer", &nobody), ("only a fee payer", &only_payer)] {
        let claim = Claim {
            bounty,
            solver: Some(a.address()),
        };
        wallet_required(quiet(&s, || client.create_bounty(s.input(1, 2))));
        wallet_required(quiet(&s, || client.commit(&bounty, &solution(2))));
        wallet_required(quiet(&s, || {
            client.reveal_with(
                Reveal {
                    wait_for_opening: false,
                    ..Reveal::new(bounty)
                },
                &ActionOptions::default(),
            )
        }));
        wallet_required(quiet(&s, || {
            client.claim_with(claim, &ActionOptions::default())
        }));
        wallet_required(quiet(&s, || client.close_bounty(&bounty)));
        wallet_required(quiet(&s, || client.recover_rent(&bounty)));
        // Reads need no wallet, and a fee payer alone does not make a solver.
        let st = client
            .status(&bounty)
            .unwrap_or_else(|e| panic!("{what}: {e:?}"));
        assert!(st.solver.is_none(), "{what}");
        assert_eq!(
            client
                .list_bounties(&BountyFilter::default())
                .unwrap()
                .len(),
            1
        );
        assert_eq!(client.list_submissions(&bounty).unwrap().len(), 1);
    }
}
per_asset!(no_wallet, no_wallet_checks);

// ---------------------------------------------------------------------------------------------
// The solution of a commit
// ---------------------------------------------------------------------------------------------

#[test]
fn a_solution_that_breaks_a_rule_is_refused_before_it_is_stored_or_signed() {
    let s = Scene::new(Asset::Sol);
    let created = s.create(1, 1);
    let a = s.solver("a");
    let mut wrong_given = solution(2);
    // The puzzle has givens: change one of them.
    let given = givens(2).iter().position(|c| *c != 0).unwrap();
    wrong_given[given] = wrong_given[given] % 4 + 1;
    let mut zero = solution(2);
    zero[1] = 0;
    let mut high = solution(2);
    high[1] = 5;
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("a repeat", broken_solution(2)),
        ("a changed given", wrong_given),
        ("an empty cell", zero),
        ("a value above the side", high),
        ("too short", solution(2)[..15].to_vec()),
        ("too long", [solution(2), vec![1]].concat()),
        ("nothing", vec![]),
        ("a larger board", solution(3)),
    ];
    for (what, bad) in cases {
        let r = quiet(&s, || a.client.commit(&created.bounty, &bad));
        match err_of(r) {
            Error::InvalidBoard { reason, .. } => {
                assert_eq!(reason, BoardError::InvalidSolution, "{what}")
            }
            other => panic!("{what}: expected InvalidBoard, got {other:?}"),
        }
        assert_eq!(
            a.client
                .store()
                .list(&SolutionFilter::default())
                .unwrap()
                .len(),
            0,
            "{what}: nothing is stored"
        );
    }
}

#[test]
fn a_commit_needs_a_bounty() {
    let s = Scene::new(Asset::Sol);
    let a = s.solver("a");
    let nowhere = Address::new_from_array([3; 32]);
    let r = quiet(&s, || a.client.commit(&nowhere, &solution(2)));
    invalid_account(r, AccountReason::NotFound);
    // Lamports sent to an address do not make a bounty.
    s.w.put_lamports(&nowhere, SOL);
    let r = quiet(&s, || a.client.commit(&nowhere, &solution(2)));
    invalid_account(r, AccountReason::NotFound);
}

#[test]
fn a_commit_at_the_deadline_is_refused_one_second_before_it_is_accepted() {
    let s = Scene::new(Asset::Sol);
    let created = s.create(1, 1);
    let (a, b) = (s.solver("a"), s.solver("b"));
    s.w.warp_to(CD - 1);
    a.client.commit(&created.bounty, &solution(2)).unwrap();
    s.w.warp_to(CD);
    let phase = wrong_phase(
        quiet(&s, || b.client.commit(&created.bounty, &solution(2))),
        ProgramError::CommitClosed,
    );
    assert_eq!(phase.now, CD);
    assert_eq!(phase.closed_at, Some(CD));
}

#[test]
fn a_reveal_names_what_is_missing() {
    let s = Scene::new(Asset::Sol);
    // A board without givens, so that two different solutions are both valid for it.
    let created = s
        .client
        .create_bounty(CreateBounty {
            board: open_puzzle(2),
            ..s.input(1, 1)
        })
        .unwrap();
    let bounty = created.bounty;
    let (a, b) = (s.solver("a"), s.solver("b"));
    a.client.commit(&bounty, &solution(2)).unwrap();
    // Before reveals open, when the call may not wait.
    let early = Reveal {
        wait_for_opening: false,
        ..Reveal::new(bounty)
    };
    s.w.warp_to(OPENS - 1);
    let w = wrong_phase(
        quiet(&s, || {
            a.client.reveal_with(early, &ActionOptions::default())
        }),
        ProgramError::RevealNotOpen,
    );
    assert_eq!((w.now, w.opens_at), (OPENS - 1, Some(OPENS)));
    s.w.warp_to(OPENS);
    // B never committed.
    invalid_state(
        quiet(&s, || b.client.reveal(&bounty)),
        StateReason::NoSubmission,
    );
    // A has no stored solution in this client, and gives a wrong one.
    let other = s.w.client(&a.p);
    match err_of(quiet(&s, || other.reveal(&bounty))) {
        Error::SolutionNotFound { commitment: found } => {
            assert_eq!(found, commitment(&bounty, &a.address(), &solution(2)))
        }
        e => panic!("expected SolutionNotFound, got {e:?}"),
    }
    let wrong = other_solution(2);
    let r = quiet(&s, || {
        other.reveal_with(
            Reveal {
                solution: Some(&wrong),
                ..Reveal::new(bounty)
            },
            &ActionOptions::default(),
        )
    });
    match err_of(r) {
        Error::SolutionMismatch => {}
        e => panic!("expected SolutionMismatch, got {e:?}"),
    }
    // With the right solution the other client reveals.
    let right = solution(2);
    let r = other
        .reveal_with(
            Reveal {
                solution: Some(&right),
                ..Reveal::new(bounty)
            },
            &ActionOptions::default(),
        )
        .unwrap();
    assert_eq!(r.outcome, RevealOutcome::Revealed);
    // At the deadline.
    s.w.warp_to(RD);
    let w = wrong_phase(
        quiet(&s, || a.client.reveal(&bounty)),
        ProgramError::RevealClosed,
    );
    assert_eq!(w.closed_at, Some(RD));
}

// ---------------------------------------------------------------------------------------------
// Creating twice with one id
// ---------------------------------------------------------------------------------------------

fn create_twice_checks(asset: Asset) {
    let s = Scene::new(asset);
    let first = s.create(2, 42);
    let before = s.w.snapshot(&s.track(&first.bounty, &[&s.creator.address]));
    let r = quiet(&s, || s.client.create_bounty(s.input(2, 42)));
    match err_of(r) {
        Error::BountyExists(e) => {
            assert_eq!((e.bounty, e.id), (first.bounty, 42));
            assert!(e.failed.is_none(), "nothing was signed");
        }
        other => panic!("expected BountyExists, got {other:?}"),
    }
    s.w.assert_changes("the second create", &before, &[]);
}
per_asset!(create_twice, create_twice_checks);

#[test]
fn another_id_makes_another_bounty() {
    let s = Scene::new(Asset::Sol);
    let a = s.create(1, 1);
    let b = s.create(1, 2);
    assert_ne!(a.bounty, b.bounty);
}
