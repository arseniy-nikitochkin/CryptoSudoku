//! Proof mode, one instruction at a time, in Mollusk on the build with the
//! devnet test keys (spec 15.10, 15.13 "Instructions" and "Shared scheme
//! tests"): creation with `mode = 1`, `submit_proof_sol`, `submit_proof_token`
//! and `close_winner_record`. Each check of 15.10 has a test that violates only
//! that check, with a valid proof where the proof is not the point, and asserts
//! the specific error. The order of the checks has tests where two fail at
//! once, with a proof that the verifier would refuse, so that a check that ran
//! late would show as the verifier's error.
//!
//! Expectations come from `docs/spec.md` 5.3, 5.7 and 15.10.

mod common;

use common::code::*;
use common::proof::*;
use common::token::codes::*;
use common::token::*;
use common::*;
use solana_account::Account;
use solana_address::Address;

/// A second in the schedule: the clock of every fixture.
const T: i64 = NOW + 10;

fn m() -> mollusk_svm::Mollusk {
    mollusk_tokens_devnet_at(T)
}

fn run_at(case: &Case, t: i64) -> mollusk_svm::result::InstructionResult {
    case.run(&mollusk_tokens_devnet_at(t))
}

fn resized(case: &mut Case, addr: &Address, len: usize) {
    case.account_mut(addr).data.resize(len, 0);
}

// ===========================================================================
// Creation with mode = 1 (15.10 "Creation")
// ===========================================================================

fn create_proof_case(args: &CreateArgs) -> (Case, Address, Address) {
    let creator = unique();
    let case = create_case(&creator, args);
    (case, creator, bounty_pda(&creator, args.id).0)
}

fn create_proof_fails(args: &CreateArgs, expected: u32) {
    let (case, ..) = create_proof_case(args);
    let res = case.run(&mollusk_devnet_at(NOW));
    assert_eq!(
        res.raw_result,
        Err(custom(expected)),
        "mode {} scheme {} deadlines {} and {}",
        args.mode,
        args.scheme,
        args.commit_deadline,
        args.reveal_deadline
    );
}

#[test]
fn create_with_mode_1_writes_the_bounty_and_takes_the_deposit_for_every_board_size() {
    for box_side in [2u8, 3, 4] {
        let args = CreateArgs {
            box_side,
            cells: givens(box_side),
            max_winners: 3,
            ..CreateArgs::proof(1)
        };
        let (case, creator, baddr) = create_proof_case(&args);
        let res = case.run(&mollusk_devnet_at(NOW));
        assert_ok(&res);
        let expected = args.expected(&creator, SLOT);
        assert_eq!(expected.mode, 1);
        assert_eq!(expected.scheme, SCHEME);
        assert_eq!(expected.commit_deadline, 0);
        assert_eq!(data_of(&res, &baddr), expected.bytes().as_slice());
        let parsed = BountyState::parse(data_of(&res, &baddr));
        assert_eq!(parsed.winners, Vec::<u32>::new(), "winners stay empty");
        assert_eq!(parsed.commit_count, 0, "commit_count stays zero");
        assert_eq!(
            lamports_of(&res, &baddr),
            rent(BOUNTY_LEN) + 3 * PRIZE,
            "rent plus the prizes"
        );
        assert_eq!(
            lamports_of(&res, &creator),
            100_000_000_000 - rent(BOUNTY_LEN) - 3 * PRIZE
        );
    }
}

#[test]
fn create_with_mode_1_accepts_the_schedule_at_its_exact_edges() {
    // Expiry from now + MIN_PROOF_WINDOW to now + MAX_SCHEDULE, both included.
    for reveal_deadline in [NOW + MIN_PROOF_WINDOW, NOW + MAX_SCHEDULE, NOW + 100_000] {
        let args = CreateArgs {
            reveal_deadline,
            ..CreateArgs::proof(1)
        };
        let (case, _, baddr) = create_proof_case(&args);
        let res = case.run(&mollusk_devnet_at(NOW));
        assert_ok(&res);
        assert_eq!(
            BountyState::parse(data_of(&res, &baddr)).reveal_deadline,
            reveal_deadline
        );
    }
}

#[test]
fn create_with_mode_1_refuses_an_expiry_one_second_short_or_one_second_long() {
    for reveal_deadline in [
        NOW + MIN_PROOF_WINDOW - 1,
        NOW + MAX_SCHEDULE + 1,
        NOW,
        NOW - 1,
        0,
        i64::MIN,
        i64::MAX,
    ] {
        create_proof_fails(
            &CreateArgs {
                reveal_deadline,
                ..CreateArgs::proof(1)
            },
            INVALID_SCHEDULE,
        );
    }
}

#[test]
fn create_with_mode_1_needs_a_zero_commit_deadline() {
    for commit_deadline in [1i64, -1, CD, NOW, NOW + 60, i64::MAX, i64::MIN] {
        create_proof_fails(
            &CreateArgs {
                commit_deadline,
                ..CreateArgs::proof(1)
            },
            INVALID_SCHEDULE,
        );
    }
}

#[test]
fn create_with_mode_1_does_not_apply_the_commit_reveal_schedule() {
    // The expiry may be closer than commit_deadline + gap + window would allow:
    // those bounds are mode 0's (5.3).
    let args = CreateArgs {
        reveal_deadline: NOW + MIN_PROOF_WINDOW,
        ..CreateArgs::proof(1)
    };
    assert!(args.reveal_deadline < NOW + MIN_COMMIT_WINDOW + REVEAL_GAP + MIN_REVEAL_WINDOW);
    let (case, ..) = create_proof_case(&args);
    assert_ok(&case.run(&mollusk_devnet_at(NOW)));
}

#[test]
fn create_with_scheme_0_fails_with_unsupported_scheme() {
    create_proof_fails(
        &CreateArgs {
            scheme: 0,
            ..CreateArgs::proof(1)
        },
        UNSUPPORTED_SCHEME,
    );
}

#[test]
fn create_with_an_unknown_scheme_fails_with_unsupported_scheme() {
    for scheme in [5u16, 6, 0x0100, 0x8000, u16::MAX] {
        create_proof_fails(
            &CreateArgs {
                scheme,
                ..CreateArgs::proof(1)
            },
            UNSUPPORTED_SCHEME,
        );
    }
}

#[test]
fn create_with_an_unknown_mode_fails_in_the_devnet_build_too() {
    for (mode, scheme) in [(2u8, 0u16), (2, SCHEME), (3, SCHEME), (255, 0xFFFF)] {
        create_proof_fails(
            &CreateArgs {
                mode,
                scheme,
                commit_deadline: 0,
                ..CreateArgs::new(1)
            },
            UNSUPPORTED_MODE,
        );
    }
}

#[test]
fn create_with_mode_0_and_a_scheme_fails_in_the_devnet_build_too() {
    // The scheme the build knows does not make mode 0 accept one.
    create_proof_fails(
        &CreateArgs {
            mode: 0,
            scheme: SCHEME,
            ..CreateArgs::new(1)
        },
        UNSUPPORTED_MODE,
    );
}

#[test]
fn create_with_mode_0_in_the_devnet_build_is_unchanged() {
    let creator = unique();
    let args = CreateArgs::new(1);
    let res = create_case(&creator, &args).run(&mollusk_devnet_at(NOW));
    assert_ok(&res);
    let baddr = bounty_pda(&creator, 1).0;
    assert_eq!(
        data_of(&res, &baddr),
        args.expected(&creator, SLOT).bytes().as_slice()
    );
}

#[test]
fn create_with_mode_1_checks_the_creation_checks_of_5_3_in_order() {
    // Each pair violates two checks; the earlier one in the order of 5.3 and
    // 15.10 decides. The bad scheme stands for "a later check".
    let bad_scheme = 77u16;
    let proof = |f: &dyn Fn(&mut CreateArgs)| {
        let mut a = CreateArgs::proof(1);
        f(&mut a);
        a
    };
    // mode (here: scheme with mode 0, unknown mode) before the board.
    create_proof_fails(
        &proof(&|a| {
            a.mode = 2;
            a.box_side = 7;
        }),
        UNSUPPORTED_MODE,
    );
    // The board before the scheme.
    create_proof_fails(
        &proof(&|a| {
            a.scheme = bad_scheme;
            a.box_side = 5;
        }),
        INVALID_BOARD,
    );
    // The givens before the scheme.
    create_proof_fails(
        &proof(&|a| {
            a.scheme = bad_scheme;
            a.cells[0] = 9;
        }),
        INVALID_GIVENS,
    );
    // The winner count, the prize and the total before the scheme.
    create_proof_fails(
        &proof(&|a| {
            a.scheme = bad_scheme;
            a.max_winners = 0;
        }),
        INVALID_WINNER_COUNT,
    );
    create_proof_fails(
        &proof(&|a| {
            a.scheme = bad_scheme;
            a.prize = 0;
        }),
        INVALID_PRIZE,
    );
    create_proof_fails(
        &proof(&|a| {
            a.scheme = bad_scheme;
            a.prize = u64::MAX;
            a.max_winners = 2;
        }),
        AMOUNT_OVERFLOW,
    );
    // The scheme before the schedule.
    create_proof_fails(
        &proof(&|a| {
            a.scheme = bad_scheme;
            a.commit_deadline = 5;
            a.reveal_deadline = 0;
        }),
        UNSUPPORTED_SCHEME,
    );
}

#[test]
fn create_sol_with_mode_1_orders_the_scheme_and_schedule_between_the_overflow_and_the_address() {
    // 5.3 with 15.10: ... overflow, scheme, schedule, the bounty's address.
    let run = |f: &dyn Fn(&mut CreateArgs), bad_address: bool| {
        let mut args = CreateArgs::proof(1);
        f(&mut args);
        let (mut case, ..) = create_proof_case(&args);
        if bad_address {
            case = case.put(1, unique(), wallet(0));
        }
        case.run(&mollusk_devnet_at(NOW)).raw_result
    };
    // The check after the schedule fires alone: control.
    assert_eq!(run(&|_| {}, true), Err(InstructionError::InvalidSeeds));
    // Bad schedule and bad address: the schedule decides.
    assert_eq!(
        run(&|a| a.commit_deadline = 5, true),
        Err(custom(INVALID_SCHEDULE))
    );
    // Bad scheme, bad schedule and bad address: the scheme decides.
    assert_eq!(
        run(
            &|a| {
                a.scheme = 77;
                a.commit_deadline = 5;
            },
            true
        ),
        Err(custom(UNSUPPORTED_SCHEME))
    );
    // The check before the scheme: the overflow, with a bad scheme and a bad schedule.
    assert_eq!(
        run(
            &|a| {
                a.prize = u64::MAX;
                a.max_winners = 2;
                a.scheme = 77;
                a.commit_deadline = 5;
            },
            true
        ),
        Err(custom(AMOUNT_OVERFLOW))
    );
}

#[test]
fn create_token_with_mode_1_orders_the_scheme_and_schedule_between_the_overflow_and_the_mint() {
    let fx = TokFx::new(MintKind::Token2022);
    let run = |f: &dyn Fn(&mut CreateArgs), bad_mint: bool| {
        let mut args = CreateArgs {
            mode: 1,
            scheme: SCHEME,
            commit_deadline: 0,
            ..fx.create_args(1)
        };
        f(&mut args);
        let (mut case, _) = fx.create_case(&args);
        if bad_mint {
            let bad = mint_account(
                &token_2022_program(),
                &unique(),
                &tlv(ext::TRANSFER_FEE_CONFIG),
            );
            case = case.replace(2, bad);
        }
        case.run(&mollusk_tokens_devnet_at(NOW)).raw_result
    };
    // The check after the schedule fires alone: control.
    assert_eq!(run(&|_| {}, true), Err(custom(UNSUPPORTED_MINT_EXTENSION)));
    assert_eq!(
        run(&|a| a.commit_deadline = 5, true),
        Err(custom(INVALID_SCHEDULE))
    );
    assert_eq!(
        run(
            &|a| {
                a.scheme = 77;
                a.commit_deadline = 5;
            },
            true
        ),
        Err(custom(UNSUPPORTED_SCHEME))
    );
    assert_eq!(
        run(
            &|a| {
                a.prize = u64::MAX;
                a.max_winners = 2;
                a.scheme = 77;
                a.commit_deadline = 5;
            },
            true
        ),
        Err(custom(AMOUNT_OVERFLOW))
    );
}

#[test]
fn create_with_mode_1_still_refuses_the_shared_failures() {
    let mut a = CreateArgs::proof(1);
    a.box_side = 3; // 81 cells expected
    create_proof_fails(&a, INVALID_BOARD);
    let mut a = CreateArgs::proof(1);
    a.cells[0] = 5; // above the board side of 4
    create_proof_fails(&a, INVALID_GIVENS);
    let mut a = CreateArgs::proof(1);
    a.max_winners = 33;
    create_proof_fails(&a, INVALID_WINNER_COUNT);
    let mut a = CreateArgs::proof(1);
    a.prize = 0;
    create_proof_fails(&a, INVALID_PRIZE);
}

#[test]
fn create_with_mode_1_over_a_live_bounty_fails() {
    let creator = unique();
    let args = CreateArgs::proof(1);
    let case = create_case(&creator, &args);
    let live = BountyState::proof(&creator, 1, 1);
    let res = case.replace(1, live.account()).run(&mollusk_devnet_at(NOW));
    assert_err(&res, InstructionError::AccountAlreadyInitialized);
}

#[test]
fn create_with_mode_1_tolerates_lamports_already_at_the_address() {
    let creator = unique();
    let args = CreateArgs::proof(1);
    let case = create_case(&creator, &args);
    let baddr = bounty_pda(&creator, 1).0;
    let res = case
        .replace(1, wallet(123_456))
        .run(&mollusk_devnet_at(NOW));
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &baddr), rent(BOUNTY_LEN) + PRIZE);
}

#[test]
fn create_token_with_mode_1_writes_the_bounty_for_every_accepted_mint() {
    for kind in ACCEPTED {
        let fx = TokFx::new(kind);
        let args = CreateArgs {
            mode: 1,
            scheme: SCHEME,
            commit_deadline: 0,
            ..fx.create_args(2)
        };
        let (case, source) = fx.create_case(&args);
        let res = case.run(&mollusk_tokens_devnet_at(NOW));
        assert_ok(&res);
        let b = BountyState::parse(data_of(&res, &fx.bounty.address()));
        assert_eq!((b.mode, b.scheme, b.commit_deadline), (1, SCHEME, 0));
        assert_eq!(
            (b.asset, b.mint, b.vault),
            (kind.asset(), fx.mint, fx.vault)
        );
        assert_eq!(b.reveal_deadline, RD);
        assert_eq!(data_of(&res, &fx.bounty.address())[6], 0, "winners_len");
        assert_eq!(
            amount_of(res.get_account(&fx.vault).unwrap()),
            2 * TOKEN_PRIZE
        );
        assert_eq!(
            amount_of(res.get_account(&source).unwrap()),
            CREATOR_TOKENS - 2 * TOKEN_PRIZE
        );
    }
}

#[test]
fn create_token_with_mode_1_refuses_a_mint_with_a_rejected_extension() {
    let fx = TokFx::new(MintKind::Token2022);
    let args = CreateArgs {
        mode: 1,
        scheme: SCHEME,
        commit_deadline: 0,
        ..fx.create_args(1)
    };
    let (case, _) = fx.create_case(&args);
    let bad = mint_account(
        &token_2022_program(),
        &unique(),
        &tlv(ext::TRANSFER_FEE_CONFIG),
    );
    let res = case.replace(2, bad).run(&mollusk_tokens_devnet_at(NOW));
    assert_custom(&res, UNSUPPORTED_MINT_EXTENSION);
}

#[test]
fn create_token_with_mode_1_in_the_default_build_fails_with_unsupported_scheme() {
    let fx = TokFx::new(MintKind::Spl);
    let args = CreateArgs {
        mode: 1,
        scheme: SCHEME,
        commit_deadline: 0,
        ..fx.create_args(1)
    };
    let (case, _) = fx.create_case(&args);
    // `mollusk_tokens_at` loads the default build, which verifies no scheme.
    let res = case.run(&mollusk_tokens_at(NOW));
    assert_custom(&res, UNSUPPORTED_SCHEME);
}

// ===========================================================================
// submit_proof_sol: success
// ===========================================================================

fn sol_fx() -> ProofFx {
    ProofFx::new(2)
}

/// The pool of a fresh SOL bounty with `n` slots, `winners` of them paid.
fn pool_acct(fx: &ProofFx, paid: u8) -> Account {
    let b = fx.bounty.clone().with_winners(paid);
    b.account_with(rent(BOUNTY_LEN) + (u64::from(fx.bounty.max_winners) - u64::from(paid)) * PRIZE)
}

#[test]
fn submit_proof_sol_pays_the_prize_writes_the_record_and_counts_the_win() {
    let fx = sol_fx();
    let case = fx.submit_case(&fx.proof());
    let res = case.run(&m());
    assert_ok(&res);
    let baddr = fx.bounty.address();
    let raddr = fx.record_address();

    // The record: every field of spec 15.10.
    assert_eq!(WinnerState::parse(data_of(&res, &raddr)), fx.winner());
    assert_eq!(data_of(&res, &raddr).len(), 75);
    assert_eq!(res.get_account(&raddr).unwrap().owner, program_id());
    assert_eq!(lamports_of(&res, &raddr), rent(WINNER_LEN));

    // The bounty changed in winners_len and claimed, and nowhere else.
    let expected = fx.bounty.clone().with_winners(1);
    assert_eq!(data_of(&res, &baddr), expected.bytes().as_slice());
    assert_eq!(counters(data_of(&res, &baddr)), (1, 1, 0, true));

    // Money: one prize from the bounty to the solver, who pays the record's rent.
    assert_eq!(
        lamports_of(&res, &baddr),
        case.account(&baddr).lamports - PRIZE
    );
    assert_eq!(
        lamports_of(&res, &fx.solver),
        100_000_000 + PRIZE - rent(WINNER_LEN)
    );
}

#[test]
fn submit_proof_sol_works_for_every_board_size() {
    for box_side in [2u8, 3, 4] {
        let fx = sol_fx().with_box(box_side);
        let res = fx.submit_case(&fx.proof()).run(&m());
        assert_ok(&res);
        assert_eq!(
            WinnerState::parse(data_of(&res, &fx.record_address())),
            fx.winner()
        );
        assert_eq!(
            counters(data_of(&res, &fx.bounty.address())),
            (1, 1, 0, true)
        );
    }
}

#[test]
fn submit_proof_sol_takes_the_last_free_slot() {
    let fx = sol_fx();
    let mut case = fx.submit_case(&fx.proof());
    case = case.replace(1, pool_acct(&fx, 1));
    let res = case.run(&m());
    assert_ok(&res);
    assert_eq!(
        counters(data_of(&res, &fx.bounty.address())),
        (2, 2, 0, true)
    );
    assert_eq!(
        lamports_of(&res, &fx.bounty.address()),
        rent(BOUNTY_LEN),
        "the pool is spent, the rent deposit stays"
    );
}

#[test]
fn submit_proof_sol_tolerates_lamports_already_at_the_record_address() {
    // Below the rent deposit, exactly at it, and above it: the address is not
    // an existing record (5.3), and the solver tops it up to the deposit only
    // when it falls short.
    for held in [
        1u64,
        rent(WINNER_LEN) - 1,
        rent(WINNER_LEN),
        rent(WINNER_LEN) + 777,
    ] {
        let fx = sol_fx();
        let res = fx.submit_case_with(&fx.proof(), wallet(held)).run(&m());
        assert_ok(&res);
        let raddr = fx.record_address();
        assert_eq!(WinnerState::parse(data_of(&res, &raddr)), fx.winner());
        assert_eq!(
            lamports_of(&res, &raddr),
            held.max(rent(WINNER_LEN)),
            "held {held}"
        );
        assert_eq!(
            lamports_of(&res, &fx.solver),
            100_000_000 + PRIZE - (rent(WINNER_LEN).saturating_sub(held)),
            "held {held}"
        );
    }
}

#[test]
fn submit_proof_sol_overwrites_the_record_of_an_earlier_instance() {
    // A record of this wallet for another instance of the bounty (another
    // `created_slot`) does not block a win, and is rewritten in place.
    let fx = sol_fx();
    let mut old = fx.winner();
    old.bounty_created_slot = CREATED_SLOT - 1;
    let case = fx.submit_case_with(&fx.proof(), old.account());
    let res = case.run(&m());
    assert_ok(&res);
    let raddr = fx.record_address();
    assert_eq!(WinnerState::parse(data_of(&res, &raddr)), fx.winner());
    assert_eq!(
        lamports_of(&res, &raddr),
        rent(WINNER_LEN),
        "no second deposit"
    );
    assert_eq!(lamports_of(&res, &fx.solver), 100_000_000 + PRIZE);
    // Also when the earlier instance was created later than this one.
    let mut old = fx.winner();
    old.bounty_created_slot = CREATED_SLOT + 1;
    let res = fx.submit_case_with(&fx.proof(), old.account()).run(&m());
    assert_ok(&res);
}

#[test]
fn submit_proof_sol_accepts_proofs_before_the_expiry_and_refuses_them_from_it() {
    let fx = sol_fx();
    let case = fx.submit_case(&fx.proof());
    assert_ok(&run_at(&case, RD - 1));
    for t in [RD, RD + 1, i64::MAX] {
        assert_custom(&run_at(&case, t), BOUNTY_EXPIRED);
    }
}

// ===========================================================================
// submit_proof_sol: each check of 15.10
// ===========================================================================

fn sol_fails(_fx: &ProofFx, case: &Case, t: i64, code: u32) {
    let res = run_at(case, t);
    assert_eq!(res.raw_result, Err(custom(code)));
}

/// A SOL bounty edited by `f`, and `submit_proof_sol` on it with a valid proof.
fn edited(f: impl FnOnce(&mut BountyState)) -> (ProofFx, Case) {
    let mut fx = sol_fx();
    f(&mut fx.bounty);
    let case = fx.submit_case(&fx.proof());
    (fx, case)
}

#[test]
fn submit_proof_sol_on_a_bounty_of_another_asset_fails() {
    for asset in [1u8, 2] {
        let (fx, case) = edited(|b| b.asset = asset);
        sol_fails(&fx, &case, T, WRONG_ASSET);
    }
}

#[test]
fn submit_proof_sol_on_a_commit_reveal_bounty_fails() {
    for mode in [0u8, 2, 255] {
        let (fx, case) = edited(|b| b.mode = mode);
        sol_fails(&fx, &case, T, UNSUPPORTED_MODE);
    }
}

#[test]
fn submit_proof_sol_after_the_refund_fails_even_before_the_expiry() {
    // The refund runs only from the expiry, so this is a clock that went back.
    let (fx, case) = edited(|b| b.refunded = 1);
    sol_fails(&fx, &case, RD - 1, BOUNTY_EXPIRED);
}

#[test]
fn submit_proof_sol_when_every_slot_is_taken_fails() {
    for taken in [2u8, 3] {
        let fx = sol_fx();
        let mut case = fx.submit_case(&fx.proof());
        case = case.replace(1, pool_acct(&fx, 2));
        let mut data = case.account(&fx.bounty.address()).data.clone();
        data[6] = taken; // winners_len at or above max_winners
        case.account_mut(&fx.bounty.address()).data = data;
        sol_fails(&fx, &case, T, BOUNTY_FULL);
    }
}

#[test]
fn submit_proof_sol_for_a_scheme_this_build_lacks_fails() {
    for scheme in [0u16, 5, 0x0100, u16::MAX] {
        let (fx, case) = edited(|b| b.scheme = scheme);
        sol_fails(&fx, &case, T, UNSUPPORTED_SCHEME);
    }
}

#[test]
fn submit_proof_sol_for_a_board_size_with_no_key_fails() {
    for box_side in [0u8, 1, 5, 255] {
        let mut fx = sol_fx();
        fx.bounty.box_side = box_side;
        // No proof exists for such a board: the check runs before the proof.
        let case = fx.submit_case(&junk_proof());
        sol_fails(&fx, &case, T, UNSUPPORTED_SCHEME);
    }
}

#[test]
fn submit_proof_sol_from_a_wallet_that_already_won_fails() {
    let fx = sol_fx();
    let case = fx.submit_case_with(&fx.proof(), fx.winner().account());
    sol_fails(&fx, &case, T, ALREADY_WON);
    // Whatever the proof: a second proof, a re-randomized copy, an invalid one.
    for p in [another_proof(2, &fx.solver).to_vec(), junk_proof().to_vec()] {
        let case = fx.submit_case_with(&p, fx.winner().account());
        sol_fails(&fx, &case, T, ALREADY_WON);
    }
}

#[test]
fn submit_proof_sol_with_the_record_of_another_wallet_or_bounty_fails() {
    let fx = sol_fx();
    let other_wallet = winner_pda(&fx.bounty.address(), &unique()).0;
    let other_bounty = winner_pda(&unique(), &fx.solver).0;
    for addr in [other_wallet, other_bounty, unique()] {
        let case = fx.submit_case(&fx.proof()).put(2, addr, wallet(0));
        assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
    }
}

#[test]
fn submit_proof_sol_takes_the_record_address_from_the_signer() {
    // The record's own `solver` field says nothing: a record at this wallet's
    // address that names someone else still blocks this wallet.
    let fx = sol_fx();
    let mut named = fx.winner();
    named.solver = unique();
    let case = fx.submit_case_with(&fx.proof(), named.account());
    sol_fails(&fx, &case, T, ALREADY_WON);
}

#[test]
fn submit_proof_sol_with_a_record_of_a_wrong_type_version_or_size_fails() {
    let fx = sol_fx();
    let raddr = fx.record_address();
    // Wrong discriminator: a Bounty, a Submission, zero.
    for d in [1u8, 2, 0, 4, 255] {
        let mut rec = fx.winner().account();
        rec.data[0] = d;
        let res = fx.submit_case_with(&fx.proof(), rec).run(&m());
        assert_err(&res, InstructionError::InvalidAccountData);
    }
    // Wrong version.
    for v in [0u8, 2, 255] {
        let mut rec = fx.winner().account();
        rec.data[1] = v;
        let res = fx.submit_case_with(&fx.proof(), rec).run(&m());
        assert_custom(&res, UNSUPPORTED_VERSION);
    }
    // Wrong size, with the right type and version: one byte short, one long.
    for len in [74usize, 76, 0, 1, 112] {
        let mut case = fx.submit_case_with(&fx.proof(), fx.winner().account());
        resized(&mut case, &raddr, len);
        if len == 0 {
            // An empty account of this program holds no discriminator.
            assert_err(&case.run(&m()), InstructionError::InvalidAccountData);
        } else if len == 1 {
            // The version byte is missing.
            assert_custom(&case.run(&m()), UNSUPPORTED_VERSION);
        } else {
            assert_custom(&case.run(&m()), INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn unsafe_winner_record_length_boundary_submit_proof() {
    // 74 and 76 bytes are refused, 75 is read: the cast of the existing record
    // is the unsafe block. A record of another instance is the case that reads it.
    let fx = sol_fx();
    let raddr = fx.record_address();
    let mut old = fx.winner();
    old.bounty_created_slot = CREATED_SLOT - 1;
    for (len, ok) in [(74usize, false), (75, true), (76, false)] {
        let mut case = fx.submit_case_with(&fx.proof(), old.account());
        resized(&mut case, &raddr, len);
        let res = case.run(&m());
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn submit_proof_sol_over_an_address_in_use_fails() {
    // "Nothing is there" means owned by the System Program with no data. An
    // empty account of another program, or a system-owned account holding data,
    // is something.
    let fx = sol_fx();
    for (owner, data) in [
        (unique(), vec![]),
        (system_program(), vec![1u8; 8]),
        (unique(), vec![3u8; 75]),
    ] {
        let rec = Account {
            lamports: 1_000_000,
            data,
            owner,
            executable: false,
            rent_epoch: 0,
        };
        let res = fx.submit_case_with(&fx.proof(), rec).run(&m());
        assert_err(&res, InstructionError::AccountAlreadyInitialized);
    }
}

#[test]
fn submit_proof_sol_with_a_proof_for_another_wallet_fails() {
    let fx = sol_fx();
    let stranger = unique();
    let p = valid_proof(2, &stranger);
    let res = fx.submit_case(&p).run(&m());
    assert_custom(&res, INVALID_PROOF);
}

#[test]
fn submit_proof_sol_with_a_proof_for_other_givens_fails() {
    // A puzzle that differs in one cell, proved by a valid solution.
    let fx = sol_fx();
    for index in [1usize, 5, 14] {
        let g = givens_without(2, index);
        let p = make_proof(2, &g, &solution(2), &fx.solver);
        let res = fx.submit_case(&p).run(&m());
        assert_custom(&res, INVALID_PROOF);
    }
}

#[test]
fn submit_proof_sol_with_a_proof_for_another_wallet_or_other_givens_fails_on_every_board_size() {
    // 9x9 and 16x16 as well; the changed given is the last filled cell, in the
    // last chunk of the givens (the chunks hold 31 cells).
    for box_side in [3u8, 4] {
        let fx = sol_fx().with_box(box_side);
        // The control: this fixture takes a proof of its own wallet and givens.
        assert_ok(&fx.submit_case(&fx.proof()).run(&m()));
        let stranger = unique();
        let res = fx.submit_case(&valid_proof(box_side, &stranger)).run(&m());
        assert_custom(&res, INVALID_PROOF);
        let cells = givens(box_side);
        let last = cells.iter().rposition(|c| *c != 0).expect("a given");
        assert!(
            last >= cells.len() - cells.len() % 31 || cells.len().is_multiple_of(31),
            "cell {last} lies in the last chunk of {} cells",
            cells.len()
        );
        let changed = givens_without(box_side, last);
        let p = make_proof(box_side, &changed, &solution(box_side), &fx.solver);
        let res = fx.submit_case(&p).run(&m());
        assert_custom(&res, INVALID_PROOF);
    }
}

#[test]
fn submit_proof_sol_with_proofs_of_the_wrong_length_fails() {
    let fx = sol_fx();
    let good = fx.proof().to_vec();
    for len in [0usize, 1, 48, 144, 191, 193, 384] {
        let mut p = good.clone();
        p.resize(len, 0);
        let res = fx.submit_case(&p).run(&m());
        assert_custom(&res, INVALID_PROOF_LENGTH);
    }
}

#[test]
fn unsafe_proof_length_boundary_submit_proof() {
    // The syscalls read fixed-size arrays split from the proof: 191 and 193 are
    // refused before any syscall, 192 is read.
    let fx = sol_fx();
    let good = fx.proof().to_vec();
    for (len, ok) in [(191usize, false), (192, true), (193, false)] {
        let mut p = good.clone();
        p.resize(len, 0);
        let res = fx.submit_case(&p).run(&m());
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, INVALID_PROOF_LENGTH);
        }
    }
}

#[test]
fn unsafe_bounty_length_boundary_submit_proof_sol() {
    let fx = sol_fx();
    let addr = fx.bounty.address();
    for (len, ok) in [(535usize, false), (536, true), (537, false)] {
        let mut case = fx.submit_case(&fx.proof());
        resized(&mut case, &addr, len);
        let res = case.run(&m());
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, INVALID_ACCOUNT_SIZE);
        }
    }
}

// --- accounts and data ------------------------------------------------------

#[test]
fn submit_proof_sol_without_the_solver_signature_fails() {
    let fx = sol_fx();
    let case = fx.submit_case(&fx.proof()).signer(0, false);
    assert_err(&case.run(&m()), InstructionError::MissingRequiredSignature);
}

#[test]
fn submit_proof_sol_with_a_read_only_account_fails() {
    let fx = sol_fx();
    for idx in [0usize, 1, 2] {
        let case = fx.submit_case(&fx.proof()).writable(idx, false);
        assert_custom(&case.run(&m()), ACCOUNT_NOT_WRITABLE);
    }
}

#[test]
fn submit_proof_sol_with_a_wrong_system_program_fails() {
    let fx = sol_fx();
    let fake = unique();
    let case = fx.submit_case(&fx.proof()).put(3, fake, wallet(1));
    assert_err(&case.run(&m()), InstructionError::IncorrectProgramId);
}

#[test]
fn submit_proof_sol_with_too_few_accounts_fails() {
    let fx = sol_fx();
    let mut case = fx.submit_case(&fx.proof());
    case.ix.accounts.pop();
    assert_err(&case.run(&m()), not_enough_account_keys());
    case.ix.accounts.truncate(1);
    assert_err(&case.run(&m()), not_enough_account_keys());
    case.ix.accounts.clear();
    assert_err(&case.run(&m()), not_enough_account_keys());
}

#[test]
fn submit_proof_sol_with_malformed_data_fails() {
    let fx = sol_fx();
    let good = fx.submit_case(&fx.proof());
    let mut trailing = good.ix.data.clone();
    trailing.push(0);
    let mut short = good.ix.data.clone();
    short.pop(); // the prefix promises 192 bytes
    let mut long_prefix = good.ix.data.clone();
    long_prefix[1..5].copy_from_slice(&u32::MAX.to_le_bytes());
    for data in [
        trailing,
        short,
        long_prefix,
        vec![9u8],
        vec![9u8, 192, 0, 0],
    ] {
        let case = fx.submit_case(&fx.proof()).data(data);
        assert_err(&case.run(&m()), InstructionError::InvalidInstructionData);
    }
}

#[test]
fn submit_proof_sol_rejects_a_bad_bounty_account() {
    let fx = sol_fx();
    let addr = fx.bounty.address();
    let mk = || fx.submit_case(&fx.proof());
    let mut c = mk();
    c.account_mut(&addr).owner = unique();
    assert_err(&c.run(&m()), InstructionError::InvalidAccountOwner);
    for d in [2u8, 3, 0] {
        let mut c = mk();
        c.account_mut(&addr).data[0] = d;
        assert_err(&c.run(&m()), InstructionError::InvalidAccountData);
    }
    for v in [0u8, 2] {
        let mut c = mk();
        c.account_mut(&addr).data[1] = v;
        assert_custom(&c.run(&m()), UNSUPPORTED_VERSION);
    }
    // Not at its PDA: the creator in the account does not match the address.
    let mut c = mk();
    c.account_mut(&addr).data[12..44].copy_from_slice(unique().as_ref());
    assert_err(&c.run(&m()), InstructionError::InvalidSeeds);
    // A Bounty that does not exist.
    let c = mk().replace(1, wallet(0));
    assert_err(&c.run(&m()), InstructionError::InvalidAccountOwner);
}

// --- order of the checks ----------------------------------------------------

/// A bounty and a record that violate two checks at once, sent with a proof the
/// verifier would refuse: the earlier check's error comes back.
#[test]
fn submit_proof_sol_checks_in_the_order_of_15_10() {
    let junk = junk_proof();
    let order: Vec<(&str, Case, i64, u32)> = {
        let build = |f: &dyn Fn(&mut ProofFx)| {
            let mut fx = sol_fx();
            f(&mut fx);
            fx
        };
        let mut v = vec![];
        // asset before mode
        let fx = build(&|fx| {
            fx.bounty.asset = 1;
            fx.bounty.mode = 0;
        });
        v.push(("asset, mode", fx.submit_case(&junk), T, WRONG_ASSET));
        // mode before expiry
        let fx = build(&|fx| fx.bounty.mode = 0);
        v.push(("mode, expiry", fx.submit_case(&junk), RD, UNSUPPORTED_MODE));
        // expiry before full
        let fx = build(&|fx| fx.bounty = fx.bounty.clone().with_winners(2));
        v.push(("expiry, full", fx.submit_case(&junk), RD, BOUNTY_EXPIRED));
        // refunded before full
        let fx = build(&|fx| {
            fx.bounty = fx.bounty.clone().with_winners(2);
            fx.bounty.refunded = 1;
        });
        v.push(("refund, full", fx.submit_case(&junk), T, BOUNTY_EXPIRED));
        // full before scheme
        let fx = build(&|fx| {
            fx.bounty = fx.bounty.clone().with_winners(2);
            fx.bounty.scheme = 0;
        });
        v.push(("full, scheme", fx.submit_case(&junk), T, BOUNTY_FULL));
        // scheme before the record
        let fx = build(&|fx| fx.bounty.scheme = 0);
        v.push((
            "scheme, record",
            fx.submit_case_with(&junk, fx.winner().account()),
            T,
            UNSUPPORTED_SCHEME,
        ));
        // expiry before anything about the solver (row 41)
        let fx = build(&|_| {});
        v.push((
            "expiry, record",
            fx.submit_case_with(&junk, fx.winner().account()),
            RD,
            BOUNTY_EXPIRED,
        ));
        let fx = build(&|_| {});
        v.push((
            "expiry, record address",
            fx.submit_case(&junk).put(2, unique(), wallet(0)),
            RD,
            BOUNTY_EXPIRED,
        ));
        let fx = build(&|fx| fx.bounty = fx.bounty.clone().with_winners(2));
        v.push((
            "full, record",
            fx.submit_case_with(&junk, fx.winner().account()),
            T,
            BOUNTY_FULL,
        ));
        // the record before the proof
        let fx = build(&|_| {});
        v.push((
            "record, proof",
            fx.submit_case_with(&junk, fx.winner().account()),
            T,
            ALREADY_WON,
        ));
        v
    };
    for (what, case, t, code) in order {
        assert_eq!(run_at(&case, t).raw_result, Err(custom(code)), "{what}");
    }
}

#[test]
fn submit_proof_sol_refuses_a_junk_proof_only_after_every_other_check_passed() {
    // The same proof with nothing else wrong reaches the verifier.
    let fx = sol_fx();
    let res = fx.submit_case(&junk_proof()).run(&m());
    assert_custom(&res, INVALID_PROOF_POINT);
}

#[test]
fn a_refused_submit_proof_sol_changes_nothing() {
    let fx = sol_fx();
    let case = fx.submit_case(&junk_proof());
    let res = case.run(&m());
    assert_custom(&res, INVALID_PROOF_POINT);
    for (addr, before) in &case.accounts {
        assert_eq!(res.get_account(addr).unwrap(), before, "{addr}");
    }
}

// ===========================================================================
// submit_proof_token
// ===========================================================================

fn tok(kind: MintKind) -> ProofTokFx {
    ProofTokFx::new(kind, 2)
}

#[test]
fn submit_proof_token_pays_the_prize_and_writes_the_record_for_every_accepted_mint() {
    for kind in ACCEPTED {
        let fx = tok(kind);
        let case = fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE);
        let res = case.run(&m());
        assert_ok(&res);
        let t = &fx.tok;
        let raddr = fx.record_address();
        assert_eq!(WinnerState::parse(data_of(&res, &raddr)), fx.winner());
        assert_eq!(lamports_of(&res, &raddr), rent(WINNER_LEN));
        assert_eq!(
            amount_of(res.get_account(&t.vault).unwrap()),
            TOKEN_PRIZE,
            "vault, {kind:?}"
        );
        assert_eq!(
            amount_of(res.get_account(&t.solver_ata(0).0).unwrap()),
            5 + TOKEN_PRIZE,
            "destination, {kind:?}"
        );
        assert_eq!(
            data_of(&res, &t.bounty.address()),
            t.bounty.clone().with_winners(1).bytes().as_slice()
        );
        assert_eq!(
            counters(data_of(&res, &t.bounty.address())),
            (1, 1, 0, true)
        );
        // The bounty's lamports do not move: only tokens are paid.
        assert_eq!(lamports_of(&res, &t.bounty.address()), rent(BOUNTY_LEN));
        assert_eq!(lamports_of(&res, &t.solver), 100_000_000 - rent(WINNER_LEN));
    }
}

#[test]
fn submit_proof_token_pays_a_destination_that_is_not_the_associated_account() {
    // The solver signs, so any token account of theirs will do (15.10).
    let fx = tok(MintKind::Spl);
    let dest = (unique(), fx.tok.ta(&fx.tok.solver, 0));
    let case = fx.submit_case_with(&fx.proof(), 2 * TOKEN_PRIZE, dest.clone(), wallet(0));
    let res = case.run(&m());
    assert_ok(&res);
    assert_eq!(amount_of(res.get_account(&dest.0).unwrap()), TOKEN_PRIZE);
}

fn tok_fails(case: &Case, code: u32) {
    assert_eq!(case.run(&m()).raw_result, Err(custom(code)));
}

#[test]
fn submit_proof_token_on_a_sol_bounty_or_the_other_token_program_fails() {
    // Asset 0, then the other token program's asset.
    for kind in [MintKind::Spl, MintKind::Token2022] {
        let mut fx = tok(kind);
        fx.tok.bounty.asset = 0;
        tok_fails(&fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE), WRONG_ASSET);
    }
    let fx = tok(MintKind::Spl);
    let mut b = fx.tok.bounty.clone();
    b.asset = 2; // a Token-2022 bounty, with the SPL Token program passed
    let mut fx2 = tok(MintKind::Spl);
    fx2.tok.bounty = b;
    tok_fails(&fx2.submit_case(&fx2.proof(), 2 * TOKEN_PRIZE), WRONG_ASSET);
}

#[test]
fn submit_proof_token_with_an_unknown_token_program_fails() {
    let fx = tok(MintKind::Spl);
    let case = fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE);
    let fake = unique();
    let case = case.put(6, fake, wallet(1));
    tok_fails(&case, UNSUPPORTED_TOKEN_PROGRAM);
}

#[test]
fn submit_proof_token_on_a_commit_reveal_bounty_fails() {
    let mut fx = tok(MintKind::Spl);
    fx.tok.bounty.mode = 0;
    tok_fails(
        &fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE),
        UNSUPPORTED_MODE,
    );
}

#[test]
fn submit_proof_token_after_the_expiry_when_refunded_or_full_fails() {
    let fx = tok(MintKind::Spl);
    let case = fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE);
    assert_ok(&run_at(&case, RD - 1));
    assert_custom(&run_at(&case, RD), BOUNTY_EXPIRED);
    let mut r = tok(MintKind::Spl);
    r.tok.bounty.refunded = 1;
    assert_custom(
        &run_at(&r.submit_case(&r.proof(), 2 * TOKEN_PRIZE), T),
        BOUNTY_EXPIRED,
    );
    let mut f = tok(MintKind::Spl);
    f.tok.bounty = f.tok.bounty.clone().with_winners(2);
    tok_fails(&f.submit_case(&f.proof(), 0), BOUNTY_FULL);
}

#[test]
fn submit_proof_token_for_a_scheme_this_build_lacks_fails() {
    let mut fx = tok(MintKind::Spl);
    fx.tok.bounty.scheme = 5;
    tok_fails(
        &fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE),
        UNSUPPORTED_SCHEME,
    );
}

#[test]
fn submit_proof_token_from_a_wallet_that_already_won_fails() {
    let fx = tok(MintKind::Token2022);
    let case = fx.submit_case_with(
        &fx.proof(),
        2 * TOKEN_PRIZE,
        fx.tok.solver_ata(0),
        fx.winner().account(),
    );
    tok_fails(&case, ALREADY_WON);
}

#[test]
fn submit_proof_token_with_the_wrong_mint_fails() {
    let fx = tok(MintKind::Spl);
    let case = fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE);
    let other = unique();
    let acct = case.account(&fx.tok.mint).clone();
    let case = case.put(3, other, acct);
    tok_fails(&case, MINT_MISMATCH);
}

#[test]
fn submit_proof_token_with_the_wrong_vault_fails() {
    let fx = tok(MintKind::Spl);
    let case = fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE);
    let other = unique();
    let acct = case.account(&fx.tok.vault).clone();
    let case = case.put(4, other, acct);
    tok_fails(&case, VAULT_MISMATCH);
}

#[test]
fn submit_proof_token_with_a_destination_of_someone_else_fails() {
    let fx = tok(MintKind::Spl);
    let dest = (unique(), fx.tok.ta(&unique(), 0));
    let case = fx.submit_case_with(&fx.proof(), 2 * TOKEN_PRIZE, dest, wallet(0));
    tok_fails(&case, DESTINATION_NOT_OWNED);
}

#[test]
fn submit_proof_token_with_the_vault_as_the_destination_fails() {
    for kind in [MintKind::Spl, MintKind::Token2022] {
        let fx = tok(kind);
        let vault = fx.tok.vault_acct(2 * TOKEN_PRIZE);
        let case = fx.submit_case_with(&fx.proof(), 2 * TOKEN_PRIZE, vault, wallet(0));
        tok_fails(&case, DUPLICATE_ACCOUNTS);
    }
}

#[test]
fn submit_proof_token_with_a_destination_of_another_mint_fails_in_the_token_program() {
    let fx = tok(MintKind::Spl);
    let mut acct = fx.tok.ta(&fx.tok.solver, 0);
    acct.data[0..32].copy_from_slice(unique().as_ref());
    let case = fx.submit_case_with(&fx.proof(), 2 * TOKEN_PRIZE, (unique(), acct), wallet(0));
    tok_fails(&case, TOKEN_MINT_MISMATCH);
}

#[test]
fn submit_proof_token_with_a_destination_not_owned_by_the_token_program_fails() {
    let fx = tok(MintKind::Spl);
    let mut acct = fx.tok.ta(&fx.tok.solver, 0);
    acct.owner = unique();
    let case = fx.submit_case_with(&fx.proof(), 2 * TOKEN_PRIZE, (unique(), acct), wallet(0));
    assert_err(&case.run(&m()), InstructionError::InvalidAccountOwner);
}

#[test]
fn submit_proof_token_with_a_mint_not_owned_by_the_token_program_fails() {
    let fx = tok(MintKind::Spl);
    let mut case = fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE);
    case.account_mut(&fx.tok.mint).owner = unique();
    assert_err(&case.run(&m()), InstructionError::InvalidAccountOwner);
}

#[test]
fn submit_proof_token_with_an_empty_vault_fails_in_the_token_program() {
    let fx = tok(MintKind::Spl);
    let case = fx.submit_case(&fx.proof(), TOKEN_PRIZE - 1);
    tok_fails(&case, TOKEN_INSUFFICIENT_FUNDS);
}

#[test]
fn submit_proof_token_without_the_solver_signature_or_with_read_only_accounts_fails() {
    let fx = tok(MintKind::Spl);
    let unsigned = fx
        .submit_case(&fx.proof(), 2 * TOKEN_PRIZE)
        .signer(0, false);
    assert_err(
        &unsigned.run(&m()),
        InstructionError::MissingRequiredSignature,
    );
    for idx in [0usize, 1, 2, 4, 5] {
        let c = fx
            .submit_case(&fx.proof(), 2 * TOKEN_PRIZE)
            .writable(idx, false);
        assert_custom(&c.run(&m()), ACCOUNT_NOT_WRITABLE);
    }
}

#[test]
fn submit_proof_token_with_a_wrong_system_program_or_too_few_accounts_fails() {
    let fx = tok(MintKind::Spl);
    let c = fx
        .submit_case(&fx.proof(), 2 * TOKEN_PRIZE)
        .put(7, unique(), wallet(1));
    assert_err(&c.run(&m()), InstructionError::IncorrectProgramId);
    for keep in [7usize, 6, 3, 0] {
        let mut c = fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE);
        c.ix.accounts.truncate(keep);
        assert_err(&c.run(&m()), not_enough_account_keys());
    }
}

#[test]
fn submit_proof_token_with_malformed_data_fails() {
    let fx = tok(MintKind::Spl);
    let good = fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE);
    let mut trailing = good.ix.data.clone();
    trailing.push(0);
    let mut short = good.ix.data.clone();
    short.pop();
    for data in [trailing, short, vec![10u8], vec![10u8, 192, 0, 0]] {
        let c = fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE).data(data);
        assert_err(&c.run(&m()), InstructionError::InvalidInstructionData);
    }
}

#[test]
fn unsafe_bounty_length_boundary_submit_proof_token() {
    let fx = tok(MintKind::Spl);
    let addr = fx.tok.bounty.address();
    for (len, ok) in [(535usize, false), (536, true), (537, false)] {
        let mut case = fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE);
        resized(&mut case, &addr, len);
        let res = case.run(&m());
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn submit_proof_token_with_a_proof_for_another_wallet_fails() {
    let fx = tok(MintKind::Spl);
    let p = valid_proof(2, &unique());
    tok_fails(&fx.submit_case(&p, 2 * TOKEN_PRIZE), INVALID_PROOF);
}

#[test]
fn submit_proof_token_checks_in_the_order_of_15_10() {
    let junk = junk_proof();
    // record before mint
    let fx = tok(MintKind::Spl);
    let other = unique();
    let acct = fx
        .submit_case(&junk, 2 * TOKEN_PRIZE)
        .account(&fx.tok.mint)
        .clone();
    let c = fx
        .submit_case_with(
            &junk,
            2 * TOKEN_PRIZE,
            fx.tok.solver_ata(0),
            fx.winner().account(),
        )
        .put(3, other, acct.clone());
    tok_fails(&c, ALREADY_WON);
    // mint before vault
    let c = fx
        .submit_case(&junk, 2 * TOKEN_PRIZE)
        .put(3, other, acct)
        .put(4, unique(), wallet(0));
    tok_fails(&c, MINT_MISMATCH);
    // vault before destination
    let vault = fx.submit_case(&junk, 2 * TOKEN_PRIZE);
    let vacct = vault.account(&fx.tok.vault).clone();
    let c = fx
        .submit_case_with(
            &junk,
            2 * TOKEN_PRIZE,
            (unique(), fx.tok.ta(&unique(), 0)),
            wallet(0),
        )
        .put(4, unique(), vacct);
    tok_fails(&c, VAULT_MISMATCH);
    // destination before proof
    let c = fx.submit_case_with(
        &junk,
        2 * TOKEN_PRIZE,
        (unique(), fx.tok.ta(&unique(), 0)),
        wallet(0),
    );
    tok_fails(&c, DESTINATION_NOT_OWNED);
    // expiry and full before the token checks
    let mut e = tok(MintKind::Spl);
    e.tok.bounty = e.tok.bounty.clone().with_winners(2);
    let c = e.submit_case_with(&junk, 0, (unique(), e.tok.ta(&unique(), 0)), wallet(0));
    assert_eq!(run_at(&c, RD).raw_result, Err(custom(BOUNTY_EXPIRED)));
    tok_fails(&c, BOUNTY_FULL);
    // and the unrefused case reaches the verifier
    tok_fails(&fx.submit_case(&junk, 2 * TOKEN_PRIZE), INVALID_PROOF_POINT);
}

// ===========================================================================
// close_winner_record
// ===========================================================================

/// A record of `fx`'s solver for the bounty of `fx`, and the bounty account
/// that sits at its address.
fn closing(bounty_created_slot: Option<u64>) -> (ProofFx, WinnerState, Case) {
    let fx = sol_fx();
    let record = fx.winner();
    let bounty = match bounty_created_slot {
        None => wallet(0),
        Some(slot) => {
            let mut b = fx.bounty.clone();
            b.created_slot = slot;
            b.account()
        }
    };
    let case = fx.close_record_case(&record, bounty);
    (fx, record, case)
}

#[test]
fn close_winner_record_returns_the_rent_when_the_bounty_is_gone() {
    let (fx, record, case) = closing(None);
    let res = case.run(&m());
    assert_ok(&res);
    assert_closed(&res, &record.address());
    assert_eq!(
        lamports_of(&res, &fx.solver),
        1_000_000 + rent(WINNER_LEN),
        "every lamport of the record goes to the solver"
    );
}

#[test]
fn close_winner_record_returns_everything_the_record_holds() {
    let (fx, record, mut case) = closing(None);
    case.account_mut(&record.address()).lamports += 12_345;
    let res = case.run(&m());
    assert_ok(&res);
    assert_eq!(
        lamports_of(&res, &fx.solver),
        1_000_000 + rent(WINNER_LEN) + 12_345
    );
}

#[test]
fn close_winner_record_works_when_a_bounty_of_another_instance_sits_at_the_address() {
    for slot in [CREATED_SLOT - 1, CREATED_SLOT + 1, 0, u64::MAX] {
        let (fx, record, case) = closing(Some(slot));
        let res = case.run(&m());
        assert_ok(&res);
        assert_closed(&res, &record.address());
        assert_eq!(lamports_of(&res, &fx.solver), 1_000_000 + rent(WINNER_LEN));
    }
}

#[test]
fn close_winner_record_refuses_while_the_bounty_instance_exists() {
    // Whatever the bounty's state: open, expired, fully paid or refunded.
    type Edit = Box<dyn Fn(&mut BountyState)>;
    let variants: Vec<Edit> = vec![
        Box::new(|_| {}),
        Box::new(|b| b.reveal_deadline = NOW - 1),
        Box::new(|b| *b = b.clone().with_winners(2)),
        Box::new(|b| b.refunded = 1),
    ];
    for f in variants {
        let fx = sol_fx();
        let mut b = fx.bounty.clone();
        f(&mut b);
        let case = fx.close_record_case(&fx.winner(), b.account());
        assert_custom(&case.run(&m()), CLOSE_NOT_ALLOWED);
    }
}

#[test]
fn close_winner_record_treats_something_that_is_not_a_bounty_as_absent() {
    // Not owned by this program, or not starting with the Bounty discriminator.
    let fx = sol_fx();
    let mut foreign = fx.bounty.account();
    foreign.owner = unique();
    let mut other_type = fx.bounty.account();
    other_type.data[0] = 2;
    for acct in [foreign, other_type, wallet(5_000)] {
        let case = fx.close_record_case(&fx.winner(), acct);
        assert_ok(&case.run(&m()));
    }
}

#[test]
fn close_winner_record_with_a_bounty_account_at_another_address_fails() {
    let (_, _, case) = closing(None);
    let other = unique();
    let case = case.put(2, other, wallet(0));
    assert_custom(&case.run(&m()), BOUNTY_MISMATCH);
}

#[test]
fn close_winner_record_with_a_bounty_of_another_creator_at_its_own_address_fails() {
    // A live Bounty of another id at its own address is not the record's bounty.
    let fx = sol_fx();
    let mut other = BountyState::proof(&unique(), 9, 1);
    other.created_slot = CREATED_SLOT + 5;
    let (addr, acct) = other.keyed();
    let case = fx
        .close_record_case(&fx.winner(), wallet(0))
        .put(2, addr, acct);
    assert_custom(&case.run(&m()), BOUNTY_MISMATCH);
}

#[test]
fn close_winner_record_takes_the_address_from_the_signer() {
    let (fx, record, _) = closing(None);
    // The record names someone else; the signer's own PDA is what is checked.
    let mut named = record.clone();
    named.solver = unique();
    let raddr = winner_pda(&named.bounty, &fx.solver).0;
    let case = Case::new(
        close_record_ix(&fx.solver, &raddr, &named.bounty),
        vec![
            (fx.solver, wallet(1_000_000)),
            (raddr, named.account()),
            (named.bounty, wallet(0)),
        ],
    );
    assert_ok(&case.run(&m()));
    // Another wallet cannot close this wallet's record.
    let thief = unique();
    let case = Case::new(
        close_record_ix(&thief, &raddr, &named.bounty),
        vec![
            (thief, wallet(1_000_000)),
            (raddr, record.account()),
            (named.bounty, wallet(0)),
        ],
    );
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
}

#[test]
fn close_winner_record_derives_the_address_with_the_bump_stored_in_the_record() {
    // A changed stored bump gives another address, so the record is refused.
    let (_, record, mut case) = closing(None);
    case.account_mut(&record.address()).data[2] ^= 1;
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
}

#[test]
fn close_winner_record_rejects_a_bad_record_account() {
    let (_, record, base) = closing(None);
    let addr = record.address();
    let mk = || Case {
        ix: base.ix.clone(),
        accounts: base.accounts.clone(),
    };
    let mut c = mk();
    c.account_mut(&addr).owner = unique();
    assert_err(&c.run(&m()), InstructionError::InvalidAccountOwner);
    // A record that does not exist.
    let mut c = mk();
    *c.account_mut(&addr) = wallet(0);
    assert_err(&c.run(&m()), InstructionError::InvalidAccountOwner);
    for d in [1u8, 2, 0] {
        let mut c = mk();
        c.account_mut(&addr).data[0] = d;
        assert_err(&c.run(&m()), InstructionError::InvalidAccountData);
    }
    for v in [0u8, 2] {
        let mut c = mk();
        c.account_mut(&addr).data[1] = v;
        assert_custom(&c.run(&m()), UNSUPPORTED_VERSION);
    }
}

#[test]
fn unsafe_winner_record_length_boundary_close_winner_record() {
    for (len, ok) in [(74usize, false), (75, true), (76, false)] {
        let (_, record, mut case) = closing(None);
        resized(&mut case, &record.address(), len);
        let res = case.run(&m());
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn unsafe_bounty_length_boundary_close_winner_record() {
    // A Bounty of another instance is read for its `created_slot`.
    for (len, ok) in [(535usize, false), (536, true), (537, false)] {
        let (fx, _, mut case) = closing(Some(CREATED_SLOT - 1));
        resized(&mut case, &fx.bounty.address(), len);
        let res = case.run(&m());
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn close_winner_record_with_a_bounty_of_another_version_fails() {
    for v in [0u8, 2] {
        let fx = sol_fx();
        let mut b = fx.bounty.account();
        b.data[1] = v;
        let case = fx.close_record_case(&fx.winner(), b);
        assert_custom(&case.run(&m()), UNSUPPORTED_VERSION);
    }
}

#[test]
fn close_winner_record_without_the_solver_signature_or_writable_accounts_fails() {
    let (_, _, case) = closing(None);
    assert_err(
        &case.signer(0, false).run(&m()),
        InstructionError::MissingRequiredSignature,
    );
    for idx in [0usize, 1] {
        let (_, _, case) = closing(None);
        assert_custom(&case.writable(idx, false).run(&m()), ACCOUNT_NOT_WRITABLE);
    }
}

#[test]
fn close_winner_record_with_too_few_accounts_or_data_fails() {
    for keep in [2usize, 1, 0] {
        let (_, _, mut case) = closing(None);
        case.ix.accounts.truncate(keep);
        assert_err(&case.run(&m()), not_enough_account_keys());
    }
    let (_, _, case) = closing(None);
    assert_err(
        &case.data(vec![11u8, 0]).run(&m()),
        InstructionError::InvalidInstructionData,
    );
}

#[test]
fn close_winner_record_checks_the_record_before_the_bounty() {
    // Both wrong: the record is not at its address and the bounty account is not
    // the stored one. The record's own checks run first.
    let (_, record, case) = closing(None);
    let mut case = case.put(2, unique(), wallet(0));
    case.account_mut(&record.address()).owner = unique();
    assert_err(&case.run(&m()), InstructionError::InvalidAccountOwner);
}

// ===========================================================================
// close_bounty_* on a bounty of mode 1 (5.3, 15.10): the winners are final at
// the expiry or when every prize is paid
// ===========================================================================

fn closing_a_proof_bounty(winners: u8, claimed: u8, max: u8) -> (Case, BountyState, Address) {
    let creator = unique();
    let mut b = BountyState::proof(&creator, 1, max).with_winners(winners);
    b.reveal_deadline = RD;
    b.claimed = claimed;
    let mut case = close_bounty_case(&b, &creator);
    case.account_mut(&b.address()).lamports = rent(BOUNTY_LEN) + u64::from(max - claimed) * PRIZE;
    (case, b, creator)
}

#[test]
fn close_bounty_sol_on_a_proof_bounty_is_refused_one_second_before_the_expiry() {
    for (winners, claimed) in [(0u8, 0u8), (2, 0), (2, 2), (3, 2)] {
        let (case, ..) = closing_a_proof_bounty(winners, claimed, 3);
        assert_eq!(
            run_at(&case, RD - 1).raw_result,
            Err(custom(CLOSE_NOT_ALLOWED)),
            "winners {winners}, claimed {claimed}"
        );
    }
}

#[test]
fn close_bounty_sol_on_a_proof_bounty_refunds_at_exactly_the_expiry() {
    // Two of three slots won, one prize paid: the unwon prize goes back, the
    // unpaid winner's stays, and the bounty stays open.
    let (case, b, creator) = closing_a_proof_bounty(2, 1, 3);
    let res = run_at(&case, RD);
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &creator), 1_000_000 + PRIZE);
    assert_eq!(lamports_of(&res, &b.address()), rent(BOUNTY_LEN) + PRIZE);
    let mut expected = b.clone();
    expected.refunded = 1;
    assert_eq!(data_of(&res, &b.address()), &expected.bytes()[..]);
    // And both prizes paid at the expiry closes it.
    let (case, b, creator) = closing_a_proof_bounty(2, 2, 3);
    let res = run_at(&case, RD);
    assert_ok(&res);
    assert_eq!(
        lamports_of(&res, &creator),
        1_000_000 + rent(BOUNTY_LEN) + PRIZE
    );
    assert_closed(&res, &b.address());
}

#[test]
fn close_bounty_sol_on_a_proof_bounty_closes_at_once_when_every_prize_is_paid() {
    let (case, b, creator) = closing_a_proof_bounty(3, 3, 3);
    let res = run_at(&case, NOW + 1);
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &creator), 1_000_000 + rent(BOUNTY_LEN));
    assert_closed(&res, &b.address());
}
