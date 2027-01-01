//! Mollusk tests, one instruction at a time, written from `docs/spec.md` 5.1 to
//! 5.5 and `REVIEW.md` section 2. Every test violates one check and asserts the
//! specific error code of `program/src/error.rs` (spec 5.7) or the standard
//! `ProgramError` that the program documents for that check.

mod common;

use common::*;
use solana_account::Account;
use solana_address::Address;

/// A time inside the reveal window of the default schedule.
const T_REVEAL: i64 = REVEAL_OPENS + 10;
/// A time inside the commit window of the default schedule.
const T_COMMIT: i64 = NOW + 10;

fn lamports_of_case(case: &Case, addr: &Address) -> u64 {
    case.account(addr).lamports
}

// ===========================================================================
// create_bounty_sol
// ===========================================================================

fn create_ok(args: &CreateArgs) -> (Case, mollusk_svm::result::InstructionResult, Address) {
    let m = mollusk();
    let creator = unique();
    let case = create_case(&creator, args);
    let res = case.run(&m);
    let bounty = bounty_pda(&creator, args.id).0;
    (case, res, bounty)
}

fn create_fails(args: &CreateArgs, code: u32) {
    let m = mollusk();
    let creator = unique();
    let res = create_case(&creator, args).run(&m);
    assert_custom(&res, code);
}

#[test]
fn create_success_writes_the_exact_bounty_and_moves_the_exact_amounts() {
    let m = mollusk();
    let creator = unique();
    let args = CreateArgs {
        max_winners: 3,
        prize: 5_000_000,
        ..CreateArgs::new(42)
    };
    let case = create_case(&creator, &args);
    let res = case.run(&m);
    assert_ok(&res);

    let bounty = bounty_pda(&creator, 42).0;
    let account = res.get_account(&bounty).unwrap();
    assert_eq!(account.owner, program_id());
    assert_eq!(account.data.len(), BOUNTY_LEN);
    assert_eq!(account.data, args.expected(&creator, SLOT).bytes());
    // The rent deposit plus the prize pool.
    let expected = rent(BOUNTY_LEN) + 3 * 5_000_000;
    assert_eq!(account.lamports, expected);
    assert_eq!(
        lamports_of(&res, &creator),
        lamports_of_case(&case, &creator) - expected
    );
    // Stored bump is the canonical one.
    assert_eq!(account.data[2], bounty_pda(&creator, 42).1);
    // `created_slot` is the current slot.
    assert_eq!(
        u64::from_le_bytes(account.data[124..132].try_into().unwrap()),
        SLOT
    );
}

#[test]
fn create_success_for_each_board_size() {
    for box_side in [2u8, 3, 4] {
        let args = CreateArgs {
            box_side,
            cells: givens(box_side),
            ..CreateArgs::new(1)
        };
        let (_, res, bounty) = create_ok(&args);
        assert_ok(&res);
        let data = data_of(&res, &bounty);
        assert_eq!(data[4], box_side);
        let n2 = board_side(box_side).pow(2);
        assert_eq!(&data[280..280 + n2], &givens(box_side)[..]);
        assert!(data[280 + n2..].iter().all(|b| *b == 0), "tail is zero");
    }
}

#[test]
fn create_success_with_the_largest_winner_count() {
    let args = CreateArgs {
        max_winners: 32,
        ..CreateArgs::new(1)
    };
    let (_, res, bounty) = create_ok(&args);
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &bounty), rent(BOUNTY_LEN) + 32 * PRIZE);
}

#[test]
fn create_tolerates_lamports_already_at_the_address_below_the_rent_deposit() {
    // Threat row 16. A transfer to an empty address must leave it rent exempt
    // for zero bytes, so the smallest possible pre-fund is rent(0).
    let m = mollusk();
    let creator = unique();
    let args = CreateArgs::new(5);
    let mut case = create_case(&creator, &args);
    let bounty = bounty_pda(&creator, 5).0;
    case.account_mut(&bounty).lamports = rent(0);
    let res = case.run(&m);
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &bounty), rent(BOUNTY_LEN) + PRIZE);
    assert_eq!(
        lamports_of(&res, &creator),
        100_000_000_000 - (rent(BOUNTY_LEN) - rent(0)) - PRIZE
    );
    let account = res.get_account(&bounty).unwrap();
    assert_eq!(account.owner, program_id());
    assert_eq!(account.data, args.expected(&creator, SLOT).bytes());
}

#[test]
fn create_tolerates_lamports_already_at_the_address_above_the_rent_deposit() {
    let m = mollusk();
    let creator = unique();
    let args = CreateArgs::new(5);
    let mut case = create_case(&creator, &args);
    let bounty = bounty_pda(&creator, 5).0;
    let prefund = rent(BOUNTY_LEN) + 777;
    case.account_mut(&bounty).lamports = prefund;
    let res = case.run(&m);
    assert_ok(&res);
    // The creator pays only the prize; the extra lamports stay in the account.
    assert_eq!(lamports_of(&res, &bounty), prefund + PRIZE);
    assert_eq!(
        lamports_of(&res, &creator),
        100_000_000_000 - PRIZE,
        "creator pays no rent when the address already holds the deposit"
    );
    assert_eq!(
        data_of(&res, &bounty),
        &args.expected(&creator, SLOT).bytes()[..]
    );
}

#[test]
fn create_without_the_creator_signature_fails() {
    let m = mollusk();
    let creator = unique();
    let res = create_case(&creator, &CreateArgs::new(1))
        .signer(0, false)
        .run(&m);
    assert_err(&res, InstructionError::MissingRequiredSignature);
}

#[test]
fn create_with_a_read_only_creator_fails() {
    let m = mollusk();
    let creator = unique();
    let res = create_case(&creator, &CreateArgs::new(1))
        .writable(0, false)
        .run(&m);
    assert_custom(&res, code::ACCOUNT_NOT_WRITABLE);
}

#[test]
fn create_with_a_read_only_bounty_fails() {
    let m = mollusk();
    let creator = unique();
    let res = create_case(&creator, &CreateArgs::new(1))
        .writable(1, false)
        .run(&m);
    assert_custom(&res, code::ACCOUNT_NOT_WRITABLE);
}

#[test]
fn create_with_a_wrong_system_program_fails() {
    let m = mollusk();
    let creator = unique();
    let fake = unique();
    let res = create_case(&creator, &CreateArgs::new(1))
        .put(2, fake, wallet(1))
        .run(&m);
    assert_err(&res, InstructionError::IncorrectProgramId);
}

#[test]
fn create_with_an_unknown_mode_fails() {
    // Modes 0 and 1 exist (spec 5.1); the next is the first unknown one.
    for mode in [2u8, 3, 255] {
        create_fails(
            &CreateArgs {
                mode,
                ..CreateArgs::new(1)
            },
            code::UNSUPPORTED_MODE,
        );
    }
}

#[test]
fn create_with_nonzero_scheme_in_mode_0_fails() {
    for scheme in [1u16, 0x0100, 0x8000, u16::MAX] {
        create_fails(
            &CreateArgs {
                scheme,
                ..CreateArgs::new(1)
            },
            code::UNSUPPORTED_MODE,
        );
    }
}

#[test]
fn create_with_an_unknown_mode_and_a_scheme_fails() {
    create_fails(
        &CreateArgs {
            mode: 2,
            scheme: 1,
            ..CreateArgs::new(1)
        },
        code::UNSUPPORTED_MODE,
    );
}

#[test]
fn create_with_mode_1_in_the_default_build_fails_with_unsupported_scheme() {
    // The build without `devnet-test-keys` verifies no scheme (spec 15.6), so a
    // proof-mode bounty cannot be created: for any scheme, `0` included.
    for scheme in [0u16, 1, 2, u16::MAX] {
        create_fails(
            &CreateArgs {
                mode: 1,
                scheme,
                commit_deadline: 0,
                ..CreateArgs::new(1)
            },
            code::UNSUPPORTED_SCHEME,
        );
    }
}

#[test]
fn create_with_an_unsupported_box_side_fails() {
    for box_side in [0u8, 1, 5, 255] {
        create_fails(
            &CreateArgs {
                box_side,
                ..CreateArgs::new(1)
            },
            code::INVALID_BOARD,
        );
    }
}

#[test]
fn create_with_the_wrong_number_of_cells_fails() {
    // box_side 2 needs exactly 16 cells; the boundary is 15, 16 and 17.
    for len in [0usize, 15, 17, 81] {
        create_fails(
            &CreateArgs {
                cells: vec![0; len],
                ..CreateArgs::new(1)
            },
            code::INVALID_BOARD,
        );
    }
    // box_side 3 with the 4x4 cell count.
    create_fails(
        &CreateArgs {
            box_side: 3,
            cells: givens(2),
            ..CreateArgs::new(1)
        },
        code::INVALID_BOARD,
    );
    // box_side 4 needs 256: 255 fails.
    create_fails(
        &CreateArgs {
            box_side: 4,
            cells: vec![0; 255],
            ..CreateArgs::new(1)
        },
        code::INVALID_BOARD,
    );
}

fn cells_with(entries: &[(usize, u8)]) -> Vec<u8> {
    let mut cells = vec![0u8; 16];
    for (i, v) in entries {
        cells[*i] = *v;
    }
    cells
}

#[test]
fn create_with_a_given_above_the_board_side_fails() {
    create_fails(
        &CreateArgs {
            cells: cells_with(&[(0, 5)]),
            ..CreateArgs::new(1)
        },
        code::INVALID_GIVENS,
    );
    create_fails(
        &CreateArgs {
            cells: cells_with(&[(7, 255)]),
            ..CreateArgs::new(1)
        },
        code::INVALID_GIVENS,
    );
}

#[test]
fn create_accepts_the_largest_allowed_given() {
    let (_, res, _) = create_ok(&CreateArgs {
        cells: cells_with(&[(0, 4)]),
        ..CreateArgs::new(1)
    });
    assert_ok(&res);
}

#[test]
fn create_with_a_repeated_given_in_a_row_fails() {
    create_fails(
        &CreateArgs {
            cells: cells_with(&[(0, 1), (3, 1)]),
            ..CreateArgs::new(1)
        },
        code::INVALID_GIVENS,
    );
}

#[test]
fn create_with_a_repeated_given_in_a_column_fails() {
    create_fails(
        &CreateArgs {
            cells: cells_with(&[(1, 2), (13, 2)]),
            ..CreateArgs::new(1)
        },
        code::INVALID_GIVENS,
    );
}

#[test]
fn create_with_a_repeated_given_in_a_box_fails() {
    // Cells 0 and 5 share the top-left box but no row or column.
    create_fails(
        &CreateArgs {
            cells: cells_with(&[(0, 3), (5, 3)]),
            ..CreateArgs::new(1)
        },
        code::INVALID_GIVENS,
    );
}

#[test]
fn create_with_no_winners_fails() {
    create_fails(
        &CreateArgs {
            max_winners: 0,
            ..CreateArgs::new(1)
        },
        code::INVALID_WINNER_COUNT,
    );
}

#[test]
fn create_with_more_than_32_winners_fails() {
    for max_winners in [33u8, 64, 255] {
        create_fails(
            &CreateArgs {
                max_winners,
                ..CreateArgs::new(1)
            },
            code::INVALID_WINNER_COUNT,
        );
    }
}

#[test]
fn create_with_a_zero_prize_fails() {
    create_fails(
        &CreateArgs {
            prize: 0,
            ..CreateArgs::new(1)
        },
        code::INVALID_PRIZE,
    );
}

#[test]
fn create_with_an_overflowing_total_fails() {
    // 2^63 * 2 = 2^64 does not fit in a u64.
    create_fails(
        &CreateArgs {
            prize: 1 << 63,
            max_winners: 2,
            ..CreateArgs::new(1)
        },
        code::AMOUNT_OVERFLOW,
    );
    // 2^59 * 32 = 2^64.
    create_fails(
        &CreateArgs {
            prize: 1 << 59,
            max_winners: 32,
            ..CreateArgs::new(1)
        },
        code::AMOUNT_OVERFLOW,
    );
    create_fails(
        &CreateArgs {
            prize: u64::MAX,
            max_winners: 2,
            ..CreateArgs::new(1)
        },
        code::AMOUNT_OVERFLOW,
    );
}

#[test]
fn create_commit_deadline_boundary() {
    // At least now + MIN_COMMIT_WINDOW.
    let ok = CreateArgs {
        commit_deadline: NOW + MIN_COMMIT_WINDOW,
        ..CreateArgs::new(1)
    };
    assert_ok(&create_ok(&ok).1);
    for offset in [MIN_COMMIT_WINDOW - 1, 0, -1] {
        create_fails(
            &CreateArgs {
                commit_deadline: NOW + offset,
                ..CreateArgs::new(1)
            },
            code::INVALID_SCHEDULE,
        );
    }
}

#[test]
fn create_reveal_deadline_lower_boundary() {
    // At least commit_deadline + REVEAL_GAP + MIN_REVEAL_WINDOW.
    let min = CD + REVEAL_GAP + MIN_REVEAL_WINDOW;
    let ok = CreateArgs {
        reveal_deadline: min,
        ..CreateArgs::new(1)
    };
    assert_ok(&create_ok(&ok).1);
    create_fails(
        &CreateArgs {
            reveal_deadline: min - 1,
            ..CreateArgs::new(1)
        },
        code::INVALID_SCHEDULE,
    );
    // Reveal before commit.
    create_fails(
        &CreateArgs {
            reveal_deadline: CD - 1,
            ..CreateArgs::new(1)
        },
        code::INVALID_SCHEDULE,
    );
}

#[test]
fn create_reveal_deadline_upper_boundary() {
    // At most now + MAX_SCHEDULE.
    let ok = CreateArgs {
        reveal_deadline: NOW + MAX_SCHEDULE,
        ..CreateArgs::new(1)
    };
    assert_ok(&create_ok(&ok).1);
    create_fails(
        &CreateArgs {
            reveal_deadline: NOW + MAX_SCHEDULE + 1,
            ..CreateArgs::new(1)
        },
        code::INVALID_SCHEDULE,
    );
}

#[test]
fn create_with_deadlines_at_the_end_of_time_fails() {
    // The arithmetic on the deadlines must not wrap into an accepted schedule.
    create_fails(
        &CreateArgs {
            commit_deadline: i64::MAX,
            reveal_deadline: i64::MAX,
            ..CreateArgs::new(1)
        },
        code::INVALID_SCHEDULE,
    );
    create_fails(
        &CreateArgs {
            commit_deadline: i64::MAX - 100,
            reveal_deadline: i64::MIN,
            ..CreateArgs::new(1)
        },
        code::INVALID_SCHEDULE,
    );
}

#[test]
fn create_at_a_pda_for_another_id_fails() {
    let m = mollusk();
    let creator = unique();
    let other = bounty_pda(&creator, 999).0;
    let res = create_case(&creator, &CreateArgs::new(1))
        .put(1, other, wallet(0))
        .run(&m);
    assert_err(&res, InstructionError::InvalidSeeds);
}

#[test]
fn create_at_a_pda_for_another_creator_fails() {
    let m = mollusk();
    let creator = unique();
    let other = bounty_pda(&unique(), 1).0;
    let res = create_case(&creator, &CreateArgs::new(1))
        .put(1, other, wallet(0))
        .run(&m);
    assert_err(&res, InstructionError::InvalidSeeds);
}

#[test]
fn create_at_an_arbitrary_address_fails() {
    let m = mollusk();
    let creator = unique();
    let res = create_case(&creator, &CreateArgs::new(1))
        .put(1, unique(), wallet(0))
        .run(&m);
    assert_err(&res, InstructionError::InvalidSeeds);
}

#[test]
fn create_over_a_live_bounty_fails() {
    // Re-initialization (threat row 14). The existing bounty is left as is.
    let m = mollusk();
    let creator = unique();
    let args = CreateArgs::new(3);
    let mut live = BountyState::new(&creator, 3);
    live.winners = vec![0];
    live.commit_count = 4;
    let case = create_case(&creator, &args).replace(1, live.account());
    let res = case.run(&m);
    assert_err(&res, InstructionError::AccountAlreadyInitialized);
}

#[test]
fn create_over_an_empty_account_of_another_owner_or_a_system_account_with_data_fails() {
    let m = mollusk();
    for (owner, data) in [(unique(), vec![]), (system_program(), vec![1u8; 8])] {
        let creator = unique();
        let existing = Account {
            lamports: 1_000_000,
            data,
            owner,
            executable: false,
            rent_epoch: 0,
        };
        let res = create_case(&creator, &CreateArgs::new(3))
            .replace(1, existing)
            .run(&m);
        assert_err(&res, InstructionError::AccountAlreadyInitialized);
    }
}

#[test]
fn create_over_a_bounty_of_another_version_fails() {
    // An existing account with a wrong version is an error, never absent.
    let m = mollusk();
    let creator = unique();
    for version in [0u8, 2] {
        let mut live = BountyState::new(&creator, 3);
        live.version = version;
        let res = create_case(&creator, &CreateArgs::new(3))
            .replace(1, live.account())
            .run(&m);
        assert_err(&res, InstructionError::AccountAlreadyInitialized);
    }
}

#[test]
fn create_with_trailing_instruction_bytes_fails() {
    let m = mollusk();
    let creator = unique();
    let mut data = CreateArgs::new(1).data();
    data.push(0);
    let res = create_case(&creator, &CreateArgs::new(1))
        .data(data)
        .run(&m);
    assert_err(&res, InstructionError::InvalidInstructionData);
}

#[test]
fn create_with_truncated_instruction_data_fails() {
    let m = mollusk();
    let creator = unique();
    let full = CreateArgs::new(1).data();
    for len in [1, 9, full.len() - 1] {
        let res = create_case(&creator, &CreateArgs::new(1))
            .data(full[..len].to_vec())
            .run(&m);
        assert_err(&res, InstructionError::InvalidInstructionData);
    }
}

#[test]
fn create_with_a_cells_length_prefix_longer_than_the_data_fails() {
    let m = mollusk();
    let creator = unique();
    let mut data = CreateArgs::new(1).data();
    let at = data.len() - 16 - 4;
    data[at..at + 4].copy_from_slice(&17u32.to_le_bytes());
    let res = create_case(&creator, &CreateArgs::new(1))
        .data(data)
        .run(&m);
    assert_err(&res, InstructionError::InvalidInstructionData);
}

#[test]
fn create_with_too_few_accounts_fails() {
    let m = mollusk();
    let creator = unique();
    let mut case = create_case(&creator, &CreateArgs::new(1));
    case.ix.accounts.pop();
    assert_err(&case.run(&m), not_enough_account_keys());
}

#[test]
fn an_unknown_discriminator_and_empty_data_fail() {
    let m = mollusk();
    let creator = unique();
    // 0 to 16 are instructions (spec 5.3); 17 is the first unknown byte.
    for data in [vec![], vec![17u8], vec![255u8]] {
        let res = create_case(&creator, &CreateArgs::new(1))
            .data(data)
            .run(&m);
        assert_err(&res, InstructionError::InvalidInstructionData);
    }
}

// ===========================================================================
// Shared fixtures for the other instructions
// ===========================================================================

struct Fx {
    creator: Address,
    solver: Address,
    bounty: BountyState,
    solution: Vec<u8>,
}

impl Fx {
    fn new() -> Self {
        let creator = unique();
        let solver = unique();
        let mut bounty = BountyState::new(&creator, 1);
        bounty.commit_count = 1;
        Fx {
            creator,
            solver,
            bounty,
            solution: solution(2),
        }
    }

    fn committed(&self, seq: u32) -> SubState {
        SubState::new(&self.bounty, &self.solver, seq, &self.solution)
    }
}

/// The checks every instruction runs on the Bounty it loads, except the mode
/// and asset checks: owner, type, version, address, bump.
fn bounty_rejections(m: &mollusk_svm::Mollusk, mk: &dyn Fn(&BountyState) -> Case, b: &BountyState) {
    let idx = mk(b)
        .ix
        .accounts
        .iter()
        .position(|a| a.pubkey == b.address())
        .unwrap();
    let addr = b.address();

    // Owner.
    let mut case = mk(b);
    case.account_mut(&addr).owner = unique();
    assert_err(&case.run(m), InstructionError::InvalidAccountOwner);
    let mut case = mk(b);
    case.account_mut(&addr).owner = system_program();
    assert_err(&case.run(m), InstructionError::InvalidAccountOwner);

    // Account type: a Submission discriminator and an unknown one.
    for disc in [2u8, 0, 3] {
        let mut case = mk(b);
        case.account_mut(&addr).data[0] = disc;
        assert_err(&case.run(m), InstructionError::InvalidAccountData);
    }
    // A Submission-sized account with a Submission layout.
    let case = mk(b).replace(idx, SubState::new(b, &unique(), 0, &[]).account());
    assert_err(&case.run(m), InstructionError::InvalidAccountData);

    // Version.
    for version in [0u8, 2, 255] {
        let mut case = mk(b);
        case.account_mut(&addr).data[1] = version;
        assert_custom(&case.run(m), code::UNSUPPORTED_VERSION);
    }

    // Address: the account is not the PDA of its own (creator, id).
    let case = mk(b).put(idx, unique(), b.account());
    assert_err(&case.run(m), InstructionError::InvalidSeeds);

    // Stored bump that is not the canonical one.
    let mut case = mk(b);
    case.account_mut(&addr).data[2] = b.bump.wrapping_sub(1);
    assert_err(&case.run(m), InstructionError::InvalidSeeds);
}

/// Same for a Submission that must exist and whose address the caller derives.
fn submission_rejections(
    m: &mollusk_svm::Mollusk,
    mk: &dyn Fn() -> Case,
    sub_addr: &Address,
    b: &BountyState,
) {
    let idx = mk()
        .ix
        .accounts
        .iter()
        .position(|a| a.pubkey == *sub_addr)
        .unwrap();

    let mut case = mk();
    case.account_mut(sub_addr).owner = unique();
    assert_err(&case.run(m), InstructionError::InvalidAccountOwner);
    let mut case = mk();
    case.account_mut(sub_addr).owner = system_program();
    assert_err(&case.run(m), InstructionError::InvalidAccountOwner);

    for disc in [1u8, 0, 3] {
        let mut case = mk();
        case.account_mut(sub_addr).data[0] = disc;
        assert_err(&case.run(m), InstructionError::InvalidAccountData);
    }
    // A Bounty where a Submission is expected.
    let case = mk().replace(idx, b.account());
    assert_err(&case.run(m), InstructionError::InvalidAccountData);

    for version in [0u8, 2, 255] {
        let mut case = mk();
        case.account_mut(sub_addr).data[1] = version;
        assert_custom(&case.run(m), code::UNSUPPORTED_VERSION);
    }

    let mut case = mk();
    let bump = case.account(sub_addr).data[2];
    case.account_mut(sub_addr).data[2] = bump.wrapping_sub(1);
    assert_err(&case.run(m), InstructionError::InvalidSeeds);
}

// ===========================================================================
// commit
// ===========================================================================

fn commit_fixture() -> (Fx, [u8; 32]) {
    let mut fx = Fx::new();
    fx.bounty.commit_count = 3;
    let c = commitment(&fx.bounty.address(), &fx.solver, &fx.solution);
    (fx, c)
}

#[test]
fn commit_success_creates_the_submission_and_counts_it() {
    let (fx, c) = commit_fixture();
    let m = mollusk_at(T_COMMIT);
    let case = commit_case(&fx.bounty, &fx.solver, &c, None);
    let res = case.run(&m);
    assert_ok(&res);

    let sub_addr = submission_pda(&fx.bounty.address(), &fx.solver).0;
    let account = res.get_account(&sub_addr).unwrap();
    assert_eq!(account.owner, program_id());
    assert_eq!(account.lamports, rent(SUBMISSION_LEN));
    let expected = SubState {
        commitment: c,
        seq: 3,
        ..fx.committed(3)
    };
    assert_eq!(account.data, expected.bytes());
    assert_eq!(
        account.data[2],
        submission_pda(&fx.bounty.address(), &fx.solver).1
    );

    // The bounty's counter moved; nothing else changed, funds included.
    let mut b = fx.bounty.clone();
    b.commit_count = 4;
    assert_eq!(data_of(&res, &fx.bounty.address()), &b.bytes()[..]);
    assert_eq!(
        lamports_of(&res, &fx.bounty.address()),
        lamports_of_case(&case, &fx.bounty.address())
    );
    // The solver paid the rent and nothing else.
    assert_eq!(
        lamports_of(&res, &fx.solver),
        100_000_000_000 - rent(SUBMISSION_LEN)
    );
}

#[test]
fn commit_takes_the_next_sequence_number_each_time() {
    let (mut fx, c) = commit_fixture();
    let m = mollusk_at(T_COMMIT);
    for count in [0u32, 1, 31, 1_000_000] {
        fx.bounty.commit_count = count;
        let res = commit_case(&fx.bounty, &fx.solver, &c, None).run(&m);
        assert_ok(&res);
        let sub_addr = submission_pda(&fx.bounty.address(), &fx.solver).0;
        assert_eq!(SubState::parse(data_of(&res, &sub_addr)).seq, count);
        assert_eq!(
            BountyState::parse(data_of(&res, &fx.bounty.address())).commit_count,
            count + 1
        );
    }
}

#[test]
fn commit_again_replaces_the_commitment_and_takes_a_later_sequence_number() {
    let (fx, _) = commit_fixture();
    let m = mollusk_at(T_COMMIT);
    let old = fx.committed(1);
    let new_commitment = commitment(&fx.bounty.address(), &fx.solver, &other_solution(2));
    let case = commit_case(&fx.bounty, &fx.solver, &new_commitment, Some(&old));
    let res = case.run(&m);
    assert_ok(&res);
    let sub_addr = old.address();
    let got = SubState::parse(data_of(&res, &sub_addr));
    assert_eq!(got.commitment, new_commitment);
    assert_eq!(
        got.seq, 3,
        "new sequence number is the bounty's commit_count"
    );
    assert_eq!(got.state, COMMITTED);
    assert_eq!(got.bounty_created_slot, fx.bounty.created_slot);
    // No second rent deposit.
    assert_eq!(lamports_of(&res, &sub_addr), rent(SUBMISSION_LEN));
    assert_eq!(
        lamports_of(&res, &fx.solver),
        lamports_of_case(&case, &fx.solver)
    );
    assert_eq!(
        BountyState::parse(data_of(&res, &fx.bounty.address())).commit_count,
        4
    );
}

#[test]
fn commit_tolerates_lamports_already_at_the_submission_address() {
    // Threat row 16, in both amounts.
    let (fx, c) = commit_fixture();
    let m = mollusk_at(T_COMMIT);
    let sub_addr = submission_pda(&fx.bounty.address(), &fx.solver).0;

    let mut case = commit_case(&fx.bounty, &fx.solver, &c, None);
    case.account_mut(&sub_addr).lamports = rent(0);
    let res = case.run(&m);
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &sub_addr), rent(SUBMISSION_LEN));
    assert_eq!(
        lamports_of(&res, &fx.solver),
        100_000_000_000 - (rent(SUBMISSION_LEN) - rent(0))
    );
    assert_eq!(SubState::parse(data_of(&res, &sub_addr)).seq, 3);

    let mut case = commit_case(&fx.bounty, &fx.solver, &c, None);
    case.account_mut(&sub_addr).lamports = rent(SUBMISSION_LEN) + 5;
    let res = case.run(&m);
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &sub_addr), rent(SUBMISSION_LEN) + 5);
    assert_eq!(lamports_of(&res, &fx.solver), 100_000_000_000);
}

#[test]
fn commit_is_open_up_to_the_commit_deadline_and_closed_from_it() {
    let (fx, c) = commit_fixture();
    let case = commit_case(&fx.bounty, &fx.solver, &c, None);
    assert_ok(&case.run(&mollusk_at(CD - 1)));
    assert_custom(&case.run(&mollusk_at(CD)), code::COMMIT_CLOSED);
    assert_custom(&case.run(&mollusk_at(CD + 1)), code::COMMIT_CLOSED);
    assert_custom(&case.run(&mollusk_at(RD + 1)), code::COMMIT_CLOSED);
}

#[test]
fn commit_without_the_solver_signature_fails() {
    let (fx, c) = commit_fixture();
    let res = commit_case(&fx.bounty, &fx.solver, &c, None)
        .signer(0, false)
        .run(&mollusk_at(T_COMMIT));
    assert_err(&res, InstructionError::MissingRequiredSignature);
}

#[test]
fn commit_with_a_read_only_account_fails() {
    let (fx, c) = commit_fixture();
    for idx in [0usize, 1, 2] {
        let res = commit_case(&fx.bounty, &fx.solver, &c, None)
            .writable(idx, false)
            .run(&mollusk_at(T_COMMIT));
        assert_custom(&res, code::ACCOUNT_NOT_WRITABLE);
    }
}

#[test]
fn commit_with_a_wrong_system_program_fails() {
    let (fx, c) = commit_fixture();
    let res = commit_case(&fx.bounty, &fx.solver, &c, None)
        .put(3, unique(), wallet(1))
        .run(&mollusk_at(T_COMMIT));
    assert_err(&res, InstructionError::IncorrectProgramId);
}

#[test]
fn commit_rejects_a_bad_bounty_account() {
    let (fx, c) = commit_fixture();
    let m = mollusk_at(T_COMMIT);
    bounty_rejections(&m, &|b| commit_case(b, &fx.solver, &c, None), &fx.bounty);
}

#[test]
fn commit_on_a_bounty_in_another_mode_fails() {
    // Mode 1 is known (proof mode) and 2 and 255 are not: `commit` accepts mode 0 only.
    for mode in [1u8, 2, 255] {
        let (mut fx, c) = commit_fixture();
        fx.bounty.mode = mode;
        let res = commit_case(&fx.bounty, &fx.solver, &c, None).run(&mollusk_at(T_COMMIT));
        assert_custom(&res, code::UNSUPPORTED_MODE);
    }
}

#[test]
fn commit_at_a_submission_address_of_another_solver_fails() {
    let (fx, c) = commit_fixture();
    let other = submission_pda(&fx.bounty.address(), &unique()).0;
    let res = commit_case(&fx.bounty, &fx.solver, &c, None)
        .put(2, other, wallet(0))
        .run(&mollusk_at(T_COMMIT));
    assert_err(&res, InstructionError::InvalidSeeds);
}

#[test]
fn commit_at_a_submission_address_of_another_bounty_fails() {
    let (fx, c) = commit_fixture();
    let other_bounty = BountyState::new(&fx.creator, 2).address();
    let other = submission_pda(&other_bounty, &fx.solver).0;
    let res = commit_case(&fx.bounty, &fx.solver, &c, None)
        .put(2, other, wallet(0))
        .run(&mollusk_at(T_COMMIT));
    assert_err(&res, InstructionError::InvalidSeeds);
}

#[test]
fn commit_with_the_bounty_passed_as_the_submission_fails() {
    // Duplicate accounts: the same account in two roles.
    let (fx, c) = commit_fixture();
    let (baddr, bacct) = fx.bounty.keyed();
    let res = commit_case(&fx.bounty, &fx.solver, &c, None)
        .put(2, baddr, bacct)
        .run(&mollusk_at(T_COMMIT));
    assert_err(&res, InstructionError::InvalidSeeds);
}

#[test]
fn commit_with_the_solver_passed_as_the_submission_fails() {
    let (fx, c) = commit_fixture();
    let res = commit_case(&fx.bounty, &fx.solver, &c, None)
        .put(2, fx.solver, wallet(100_000_000_000))
        .run(&mollusk_at(T_COMMIT));
    assert_err(&res, InstructionError::InvalidSeeds);
}

#[test]
fn commit_over_an_existing_account_of_the_wrong_type_fails() {
    // A Bounty-typed account of this program at the submission address.
    let (fx, c) = commit_fixture();
    let case = commit_case(&fx.bounty, &fx.solver, &c, None);
    let sub_addr = submission_pda(&fx.bounty.address(), &fx.solver).0;
    let res = case
        .replace(2, fx.bounty.account())
        .run(&mollusk_at(T_COMMIT));
    let _ = sub_addr;
    assert_err(&res, InstructionError::InvalidAccountData);
}

#[test]
fn commit_over_an_existing_submission_of_another_version_fails() {
    let (fx, c) = commit_fixture();
    for version in [0u8, 2] {
        let mut old = fx.committed(1);
        old.version = version;
        let res = commit_case(&fx.bounty, &fx.solver, &c, Some(&old)).run(&mollusk_at(T_COMMIT));
        assert_custom(&res, code::UNSUPPORTED_VERSION);
    }
}

#[test]
fn commit_over_an_address_with_data_not_owned_by_the_program_fails() {
    // A non-empty account of another owner is not "absent" and not a Submission.
    let (fx, c) = commit_fixture();
    let mut case = commit_case(&fx.bounty, &fx.solver, &c, None);
    let sub_addr = submission_pda(&fx.bounty.address(), &fx.solver).0;
    {
        let a = case.account_mut(&sub_addr);
        a.owner = unique();
        a.data = vec![1; 8];
        a.lamports = 1_000_000;
    }
    assert_err(
        &case.run(&mollusk_at(T_COMMIT)),
        InstructionError::AccountAlreadyInitialized,
    );
}

#[test]
fn commit_over_an_empty_account_of_another_owner_or_a_system_account_with_data_fails() {
    // "Nothing is there" means owned by the System Program and empty. An empty
    // account of another program, or a System-owned account holding data, is
    // something: the instruction fails before any cross-program call.
    for (owner, data) in [(unique(), vec![]), (system_program(), vec![1u8; 8])] {
        let (fx, c) = commit_fixture();
        let mut case = commit_case(&fx.bounty, &fx.solver, &c, None);
        let sub_addr = submission_pda(&fx.bounty.address(), &fx.solver).0;
        {
            let a = case.account_mut(&sub_addr);
            a.owner = owner;
            a.data = data;
            a.lamports = 1_000_000;
        }
        assert_err(
            &case.run(&mollusk_at(T_COMMIT)),
            InstructionError::AccountAlreadyInitialized,
        );
    }
}

#[test]
fn commit_counter_overflow_fails() {
    // Threat row 18: the counter is checked, never wrapped.
    let (mut fx, c) = commit_fixture();
    fx.bounty.commit_count = u32::MAX;
    let res = commit_case(&fx.bounty, &fx.solver, &c, None).run(&mollusk_at(T_COMMIT));
    assert_err(&res, InstructionError::ArithmeticOverflow);
}

#[test]
fn commit_accepts_the_last_counter_value() {
    let (mut fx, c) = commit_fixture();
    fx.bounty.commit_count = u32::MAX - 1;
    let res = commit_case(&fx.bounty, &fx.solver, &c, None).run(&mollusk_at(T_COMMIT));
    assert_ok(&res);
    assert_eq!(
        BountyState::parse(data_of(&res, &fx.bounty.address())).commit_count,
        u32::MAX
    );
}

#[test]
fn commit_with_a_commitment_of_the_wrong_length_fails() {
    let (fx, c) = commit_fixture();
    let m = mollusk_at(T_COMMIT);
    for len in [0usize, 31, 33] {
        let mut data = vec![2u8];
        data.extend(std::iter::repeat_n(7u8, len));
        let res = commit_case(&fx.bounty, &fx.solver, &c, None)
            .data(data)
            .run(&m);
        assert_err(&res, InstructionError::InvalidInstructionData);
    }
}

#[test]
fn commit_with_too_few_accounts_fails() {
    let (fx, c) = commit_fixture();
    let mut case = commit_case(&fx.bounty, &fx.solver, &c, None);
    case.ix.accounts.pop();
    assert_err(&case.run(&mollusk_at(T_COMMIT)), not_enough_account_keys());
}

// ===========================================================================
// reveal
// ===========================================================================

fn reveal_fixture() -> (Fx, SubState) {
    let fx = Fx::new();
    let sub = fx.committed(0);
    (fx, sub)
}

#[test]
fn reveal_success_verifies_the_submission_and_enters_the_winners_list() {
    let (fx, sub) = reveal_fixture();
    let case = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution);
    let res = case.run(&mollusk_at(T_REVEAL));
    assert_ok(&res);

    let mut expected_sub = sub.clone();
    expected_sub.state = VERIFIED;
    assert_eq!(data_of(&res, &sub.address()), &expected_sub.bytes()[..]);
    let mut expected_bounty = fx.bounty.clone();
    expected_bounty.winners = vec![0];
    assert_eq!(
        data_of(&res, &fx.bounty.address()),
        &expected_bounty.bytes()[..]
    );
    // Reveal moves no funds.
    assert_eq!(
        lamports_of(&res, &fx.bounty.address()),
        lamports_of_case(&case, &fx.bounty.address())
    );
    assert_eq!(
        lamports_of(&res, &sub.address()),
        lamports_of_case(&case, &sub.address())
    );
    assert_eq!(
        lamports_of(&res, &fx.solver),
        lamports_of_case(&case, &fx.solver)
    );
}

#[test]
fn reveal_success_for_each_board_size() {
    for box_side in [2u8, 3, 4] {
        let creator = unique();
        let solver = unique();
        let mut bounty = BountyState::new(&creator, 1).with_box(box_side);
        bounty.commit_count = 1;
        let sol = solution(box_side);
        let sub = SubState::new(&bounty, &solver, 0, &sol);
        let res = reveal_case(&bounty, &sub, &solver, &sol).run(&mollusk_at(T_REVEAL));
        assert_ok(&res);
        assert_eq!(
            SubState::parse(data_of(&res, &sub.address())).state,
            VERIFIED
        );
    }
}

fn reveal_with_list(max: u8, winners: Vec<u32>, seq: u32) -> Vec<u32> {
    let mut fx = Fx::new();
    fx.bounty.max_winners = max;
    fx.bounty.winners = winners;
    fx.bounty.commit_count = 100;
    let sub = fx.committed(seq);
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution).run(&mollusk_at(T_REVEAL));
    assert_ok(&res);
    BountyState::parse(data_of(&res, &fx.bounty.address())).winners
}

#[test]
fn reveal_keeps_the_winners_list_sorted() {
    assert_eq!(reveal_with_list(4, vec![3, 7], 5), vec![3, 5, 7]);
    assert_eq!(reveal_with_list(4, vec![3, 7], 1), vec![1, 3, 7]);
    assert_eq!(reveal_with_list(4, vec![3, 7], 9), vec![3, 7, 9]);
    assert_eq!(reveal_with_list(2, vec![0], 1), vec![0, 1]);
}

#[test]
fn reveal_drops_the_highest_entry_when_the_list_overflows() {
    assert_eq!(reveal_with_list(2, vec![1, 2], 0), vec![0, 1]);
    assert_eq!(reveal_with_list(2, vec![1, 5], 3), vec![1, 3]);
    assert_eq!(reveal_with_list(3, vec![2, 4, 9], 6), vec![2, 4, 6]);
}

#[test]
fn reveal_into_a_full_list_of_32_keeps_32_entries() {
    // Threat row 18: the list is bounded.
    let full: Vec<u32> = (1..=32).collect();
    let got = reveal_with_list(32, full, 0);
    assert_eq!(got, (0..32).collect::<Vec<u32>>());
}

#[test]
fn reveal_opens_after_the_gap_and_closes_at_the_reveal_deadline() {
    let (fx, sub) = reveal_fixture();
    let case = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution);
    assert_custom(&case.run(&mollusk_at(NOW)), code::REVEAL_NOT_OPEN);
    assert_custom(&case.run(&mollusk_at(CD)), code::REVEAL_NOT_OPEN);
    assert_custom(
        &case.run(&mollusk_at(CD + REVEAL_GAP - 1)),
        code::REVEAL_NOT_OPEN,
    );
    assert_ok(&case.run(&mollusk_at(CD + REVEAL_GAP)));
    assert_ok(&case.run(&mollusk_at(RD - 1)));
    assert_custom(&case.run(&mollusk_at(RD)), code::REVEAL_CLOSED);
    assert_custom(&case.run(&mollusk_at(RD + 1)), code::REVEAL_CLOSED);
}

#[test]
fn reveal_on_a_refunded_bounty_fails_with_reveal_closed_inside_the_window() {
    let (mut fx, sub) = reveal_fixture();
    // The clock is inside the reveal window, where reveal would succeed.
    let ok = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution);
    assert_ok(&ok.run(&mollusk_at(RD - 1)));
    // Only the refunded flag differs.
    fx.bounty.refunded = 1;
    let case = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution);
    assert_custom(&case.run(&mollusk_at(CD + REVEAL_GAP)), code::REVEAL_CLOSED);
    assert_custom(&case.run(&mollusk_at(RD - 1)), code::REVEAL_CLOSED);
}

#[test]
fn reveal_on_a_bounty_with_an_impossible_winners_list_fails() {
    // The list never holds more than max_winners entries, and max_winners is at
    // most 32 (spec 5.1). A Bounty that breaks either is corrupt: the insert
    // refuses it rather than write past the list.
    let mollusk = mollusk_at(T_REVEAL);
    let (mut fx, sub) = reveal_fixture();
    fx.bounty.max_winners = 33;
    let case = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution);
    assert_err(&case.run(&mollusk), InstructionError::InvalidAccountData);

    let (mut fx, sub) = reveal_fixture();
    fx.bounty.max_winners = 2;
    fx.bounty.winners = vec![10, 11, 12];
    let case = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution);
    assert_err(&case.run(&mollusk), InstructionError::InvalidAccountData);
}

#[test]
fn reveal_without_the_solver_signature_fails() {
    let (fx, sub) = reveal_fixture();
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution)
        .signer(0, false)
        .run(&mollusk_at(T_REVEAL));
    assert_err(&res, InstructionError::MissingRequiredSignature);
}

#[test]
fn reveal_with_a_read_only_bounty_or_submission_fails() {
    let (fx, sub) = reveal_fixture();
    for idx in [1usize, 2] {
        let res = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution)
            .writable(idx, false)
            .run(&mollusk_at(T_REVEAL));
        assert_custom(&res, code::ACCOUNT_NOT_WRITABLE);
    }
}

#[test]
fn reveal_succeeds_with_a_read_only_solver() {
    // Spec 5.3: the solver is a signer only; it need not be writable.
    let (fx, sub) = reveal_fixture();
    let case = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution);
    assert!(!case.ix.accounts[0].is_writable);
    assert_ok(&case.run(&mollusk_at(T_REVEAL)));
}

#[test]
fn reveal_rejects_a_bad_bounty_account() {
    let (fx, sub) = reveal_fixture();
    bounty_rejections(
        &mollusk_at(T_REVEAL),
        &|b| reveal_case(b, &sub, &fx.solver, &fx.solution),
        &fx.bounty,
    );
}

#[test]
fn reveal_rejects_a_bad_submission_account() {
    let (fx, sub) = reveal_fixture();
    submission_rejections(
        &mollusk_at(T_REVEAL),
        &|| reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution),
        &sub.address(),
        &fx.bounty,
    );
}

#[test]
fn reveal_on_a_bounty_in_another_mode_fails() {
    for mode in [1u8, 2, 255] {
        let (mut fx, sub) = reveal_fixture();
        fx.bounty.mode = mode;
        let res =
            reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution).run(&mollusk_at(T_REVEAL));
        assert_custom(&res, code::UNSUPPORTED_MODE);
    }
}

#[test]
fn reveal_with_a_submission_of_another_solver_fails() {
    // The submission PDA comes from the signer.
    let (fx, sub) = reveal_fixture();
    let attacker = unique();
    let case =
        reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution).put(0, attacker, wallet(1_000_000));
    assert_err(
        &case.run(&mollusk_at(T_REVEAL)),
        InstructionError::InvalidSeeds,
    );
}

#[test]
fn reveal_takes_the_solver_seed_from_the_signer_not_from_the_stored_field() {
    // The victim's submission claims, in its own data, that the attacker is the
    // solver. The address still decides.
    let (fx, mut sub) = reveal_fixture();
    let attacker = unique();
    sub.solver = attacker;
    sub.commitment = commitment(&fx.bounty.address(), &attacker, &fx.solution);
    let victim_addr = submission_pda(&fx.bounty.address(), &fx.solver).0;
    let case =
        reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution).put(0, attacker, wallet(1_000_000));
    assert_eq!(case.ix.accounts[2].pubkey, victim_addr);
    assert_err(
        &case.run(&mollusk_at(T_REVEAL)),
        InstructionError::InvalidSeeds,
    );
}

#[test]
fn reveal_with_the_bounty_passed_as_the_submission_fails() {
    let (fx, sub) = reveal_fixture();
    let (baddr, bacct) = fx.bounty.keyed();
    let case = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution).put(2, baddr, bacct);
    assert_err(
        &case.run(&mollusk_at(T_REVEAL)),
        InstructionError::InvalidAccountData,
    );
}

#[test]
fn reveal_of_a_verified_submission_fails() {
    let (fx, sub) = reveal_fixture();
    let sub = sub.verified();
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::ALREADY_VERIFIED);
}

#[test]
fn reveal_of_a_submission_from_an_earlier_bounty_instance_fails() {
    let (fx, mut sub) = reveal_fixture();
    sub.bounty_created_slot = fx.bounty.created_slot - 1;
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::STALE_SUBMISSION);
    sub.bounty_created_slot = fx.bounty.created_slot + 1;
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::STALE_SUBMISSION);
}

#[test]
fn reveal_that_cannot_win_fails() {
    // The list is full and every entry is below this sequence number.
    let mut fx = Fx::new();
    fx.bounty.max_winners = 2;
    fx.bounty.winners = vec![0, 1];
    fx.bounty.commit_count = 10;
    for seq in [2u32, 3, 9] {
        let sub = fx.committed(seq);
        let res =
            reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution).run(&mollusk_at(T_REVEAL));
        assert_custom(&res, code::NOT_A_WINNER);
    }
    // One below the highest entry does win.
    fx.bounty.winners = vec![0, 5];
    let sub = fx.committed(4);
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution).run(&mollusk_at(T_REVEAL));
    assert_ok(&res);
    // Equal to the highest cannot happen for a Committed submission, and a
    // higher one cannot win.
    let sub = fx.committed(6);
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::NOT_A_WINNER);
}

#[test]
fn reveal_with_a_solution_of_the_wrong_length_fails() {
    let (fx, sub) = reveal_fixture();
    for len in [0usize, 1, 15, 17, 81, 256] {
        let sol = vec![1u8; len];
        let res = reveal_case(&fx.bounty, &sub, &fx.solver, &sol).run(&mollusk_at(T_REVEAL));
        assert_custom(&res, code::INVALID_SOLUTION_LENGTH);
    }
}

#[test]
fn reveal_with_a_commitment_over_another_solver_fails() {
    // Threat row 4: a commitment copied from another solver.
    let (fx, mut sub) = reveal_fixture();
    sub.commitment = commitment(&fx.bounty.address(), &unique(), &fx.solution);
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::COMMITMENT_MISMATCH);
}

#[test]
fn reveal_with_a_commitment_over_another_bounty_fails() {
    // Threat row 5.
    let (fx, mut sub) = reveal_fixture();
    sub.commitment = commitment(&unique(), &fx.solver, &fx.solution);
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::COMMITMENT_MISMATCH);
}

#[test]
fn reveal_with_a_solution_other_than_the_committed_one_fails() {
    let (fx, sub) = reveal_fixture();
    // A valid solution that was not committed to.
    let res =
        reveal_case(&fx.bounty, &sub, &fx.solver, &other_solution(2)).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::COMMITMENT_MISMATCH);
    // One byte off.
    let mut off = fx.solution.clone();
    off[15] ^= 1;
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &off).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::COMMITMENT_MISMATCH);
}

#[test]
fn reveal_with_a_commitment_that_omits_a_part_fails() {
    // Each of the three parts is bound: a hash without the domain prefix fails.
    let (fx, mut sub) = reveal_fixture();
    sub.commitment = solana_sha256_hasher::hashv(&[
        fx.bounty.address().as_ref(),
        fx.solver.as_ref(),
        &fx.solution,
    ])
    .to_bytes();
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::COMMITMENT_MISMATCH);
}

fn reveal_committed_to(sol: &[u8]) -> mollusk_svm::result::InstructionResult {
    let fx = Fx::new();
    let sub = SubState::new(&fx.bounty, &fx.solver, 0, sol);
    reveal_case(&fx.bounty, &sub, &fx.solver, sol).run(&mollusk_at(T_REVEAL))
}

#[test]
fn reveal_of_a_committed_solution_that_breaks_the_rules_fails() {
    // Row repeat.
    let mut s = solution(2);
    s[1] = s[0];
    assert_custom(&reveal_committed_to(&s), code::INVALID_SOLUTION);
    // Column repeat.
    let mut s = solution(2);
    s[4] = s[0];
    assert_custom(&reveal_committed_to(&s), code::INVALID_SOLUTION);
    // Box repeat: cells 0 and 5.
    let mut s = solution(2);
    s[5] = s[0];
    assert_custom(&reveal_committed_to(&s), code::INVALID_SOLUTION);
    // Value zero and above the board side.
    let mut s = solution(2);
    s[3] = 0;
    assert_custom(&reveal_committed_to(&s), code::INVALID_SOLUTION);
    let mut s = solution(2);
    s[3] = 5;
    assert_custom(&reveal_committed_to(&s), code::INVALID_SOLUTION);
    // All ones.
    assert_custom(&reveal_committed_to(&[1u8; 16]), code::INVALID_SOLUTION);
}

#[test]
fn reveal_of_a_valid_grid_that_differs_from_a_given_fails() {
    let fx = Fx::new();
    let other = other_solution(2);
    assert!(
        fx.bounty
            .cells
            .iter()
            .zip(&other)
            .any(|(g, s)| *g != 0 && g != s),
        "the fixture grid must conflict with a given"
    );
    assert_custom(&reveal_committed_to(&other), code::INVALID_SOLUTION);
}

#[test]
fn reveal_checks_run_cheapest_first() {
    let fx = Fx::new();
    let garbage = vec![9u8; 5];

    // Time before everything.
    let sub = fx.committed(0).verified();
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &garbage).run(&mollusk_at(NOW));
    assert_custom(&res, code::REVEAL_NOT_OPEN);
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &garbage).run(&mollusk_at(RD));
    assert_custom(&res, code::REVEAL_CLOSED);

    // Submission state before "can still win".
    let mut full = fx.bounty.clone();
    full.winners = vec![0];
    let sub = fx.committed(5).verified();
    let res = reveal_case(&full, &sub, &fx.solver, &garbage).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::ALREADY_VERIFIED);

    // "Can still win" before the solution length.
    let sub = fx.committed(5);
    let res = reveal_case(&full, &sub, &fx.solver, &garbage).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::NOT_A_WINNER);

    // Length before the hash; hash before the board rules.
    let sub = fx.committed(0);
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &garbage).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::INVALID_SOLUTION_LENGTH);
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &[1u8; 16]).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::COMMITMENT_MISMATCH);
}

#[test]
fn reveal_with_instruction_data_of_the_wrong_shape_fails() {
    let (fx, sub) = reveal_fixture();
    let m = mollusk_at(T_REVEAL);
    let mut trailing = vec![3u8];
    trailing.extend_from_slice(&16u32.to_le_bytes());
    trailing.extend_from_slice(&fx.solution);
    trailing.push(0);
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution)
        .data(trailing)
        .run(&m);
    assert_err(&res, InstructionError::InvalidInstructionData);
    let mut short = vec![3u8];
    short.extend_from_slice(&17u32.to_le_bytes());
    short.extend_from_slice(&fx.solution);
    let res = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution)
        .data(short)
        .run(&m);
    assert_err(&res, InstructionError::InvalidInstructionData);
}

// ===========================================================================
// claim_sol
// ===========================================================================

/// A bounty with `max_winners = 2`, one winner (seq 0) and a Verified
/// submission for that winner.
fn claim_fixture() -> (Fx, SubState) {
    let mut fx = Fx::new();
    fx.bounty.max_winners = 2;
    fx.bounty.winners = vec![0];
    fx.bounty.commit_count = 1;
    let sub = fx.committed(0).verified();
    (fx, sub)
}

#[test]
fn claim_success_pays_the_prize_and_closes_the_submission() {
    let (fx, sub) = claim_fixture();
    let case = claim_case(&fx.bounty, &sub, &fx.solver);
    let res = case.run(&mollusk_at(T_REVEAL));
    assert_ok(&res);

    // The prize, plus the submission's rent, to the solver.
    assert_eq!(
        lamports_of(&res, &fx.solver),
        1_000_000 + PRIZE + rent(SUBMISSION_LEN)
    );
    assert_eq!(
        lamports_of(&res, &fx.bounty.address()),
        lamports_of_case(&case, &fx.bounty.address()) - PRIZE
    );
    assert_closed(&res, &sub.address());
    let mut expected = fx.bounty.clone();
    expected.claimed = 1;
    assert_eq!(data_of(&res, &fx.bounty.address()), &expected.bytes()[..]);
}

#[test]
fn claim_needs_no_signature_and_any_fee_payer_may_send_it() {
    let (fx, sub) = claim_fixture();
    let case = claim_case(&fx.bounty, &sub, &fx.solver);
    assert!(case.ix.accounts.iter().all(|a| !a.is_signer));
    assert_ok(&case.run(&mollusk_at(T_REVEAL)));
}

#[test]
fn claim_early_boundary_is_the_sequence_number_below_max_winners() {
    // N = 2: seq 1 is paid at once, seq 2 waits for the reveal deadline.
    let mut fx = Fx::new();
    fx.bounty.max_winners = 2;
    fx.bounty.winners = vec![1, 2];
    fx.bounty.commit_count = 3;
    let early = fx.committed(1).verified();
    let res = claim_case(&fx.bounty, &early, &fx.solver).run(&mollusk_at(T_REVEAL));
    assert_ok(&res);
    let late = fx.committed(2).verified();
    let res = claim_case(&fx.bounty, &late, &fx.solver).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::CLAIM_NOT_OPEN);
}

#[test]
fn claim_of_a_late_winner_opens_at_the_reveal_deadline() {
    let mut fx = Fx::new();
    fx.bounty.max_winners = 1;
    fx.bounty.winners = vec![5];
    fx.bounty.commit_count = 6;
    let sub = fx.committed(5).verified();
    let case = claim_case(&fx.bounty, &sub, &fx.solver);
    assert_custom(&case.run(&mollusk_at(REVEAL_OPENS)), code::CLAIM_NOT_OPEN);
    assert_custom(&case.run(&mollusk_at(RD - 1)), code::CLAIM_NOT_OPEN);
    assert_ok(&case.run(&mollusk_at(RD)));
    assert_ok(&case.run(&mollusk_at(RD + 1_000_000)));
}

#[test]
fn claim_of_the_last_early_sequence_number_is_paid_at_once() {
    let mut fx = Fx::new();
    fx.bounty.max_winners = 3;
    fx.bounty.winners = vec![2];
    fx.bounty.commit_count = 3;
    let sub = fx.committed(2).verified();
    assert_ok(&claim_case(&fx.bounty, &sub, &fx.solver).run(&mollusk_at(T_REVEAL)));
}

#[test]
fn claim_with_a_read_only_account_fails() {
    let (fx, sub) = claim_fixture();
    for idx in [0usize, 1, 2] {
        let res = claim_case(&fx.bounty, &sub, &fx.solver)
            .writable(idx, false)
            .run(&mollusk_at(T_REVEAL));
        assert_custom(&res, code::ACCOUNT_NOT_WRITABLE);
    }
}

#[test]
fn claim_rejects_a_bad_bounty_account() {
    let (fx, sub) = claim_fixture();
    bounty_rejections(
        &mollusk_at(T_REVEAL),
        &|b| claim_case(b, &sub, &fx.solver),
        &fx.bounty,
    );
}

#[test]
fn claim_rejects_a_bad_submission_account() {
    let (fx, sub) = claim_fixture();
    submission_rejections(
        &mollusk_at(T_REVEAL),
        &|| claim_case(&fx.bounty, &sub, &fx.solver),
        &sub.address(),
        &fx.bounty,
    );
}

#[test]
fn claim_on_a_bounty_in_another_mode_fails() {
    for mode in [1u8, 2, 255] {
        let (mut fx, sub) = claim_fixture();
        fx.bounty.mode = mode;
        let res = claim_case(&fx.bounty, &sub, &fx.solver).run(&mollusk_at(T_REVEAL));
        assert_custom(&res, code::UNSUPPORTED_MODE);
    }
}

#[test]
fn claim_on_a_bounty_of_another_asset_fails() {
    for asset in [1u8, 2] {
        let (mut fx, sub) = claim_fixture();
        fx.bounty.asset = asset;
        let res = claim_case(&fx.bounty, &sub, &fx.solver).run(&mollusk_at(T_REVEAL));
        assert_custom(&res, code::WRONG_ASSET);
    }
}

#[test]
fn claim_with_a_payee_other_than_the_submissions_solver_fails() {
    // The seed comes from the payee account, so someone else's address gives a
    // different PDA.
    let (fx, sub) = claim_fixture();
    let thief = unique();
    let case = claim_case(&fx.bounty, &sub, &fx.solver).put(0, thief, wallet(1_000_000));
    assert_err(
        &case.run(&mollusk_at(T_REVEAL)),
        InstructionError::InvalidSeeds,
    );
}

#[test]
fn claim_takes_the_solver_seed_from_the_payee_not_from_the_stored_field() {
    let (fx, mut sub) = claim_fixture();
    let thief = unique();
    sub.solver = thief;
    let case = claim_case(&fx.bounty, &sub, &fx.solver).put(0, thief, wallet(1_000_000));
    assert_err(
        &case.run(&mollusk_at(T_REVEAL)),
        InstructionError::InvalidSeeds,
    );
}

#[test]
fn claim_with_the_payee_passed_as_the_bounty_or_submission_fails() {
    // Duplicate accounts.
    let (fx, sub) = claim_fixture();
    let (baddr, bacct) = fx.bounty.keyed();
    let case = claim_case(&fx.bounty, &sub, &fx.solver).put(0, baddr, bacct);
    assert_err(
        &case.run(&mollusk_at(T_REVEAL)),
        InstructionError::InvalidSeeds,
    );
    let (saddr, sacct) = sub.keyed();
    let case = claim_case(&fx.bounty, &sub, &fx.solver).put(0, saddr, sacct);
    assert_err(
        &case.run(&mollusk_at(T_REVEAL)),
        InstructionError::InvalidSeeds,
    );
}

#[test]
fn claim_of_an_unrevealed_submission_fails() {
    let (fx, _) = claim_fixture();
    let sub = fx.committed(0);
    let res = claim_case(&fx.bounty, &sub, &fx.solver).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::NOT_VERIFIED);
}

#[test]
fn claim_of_a_submission_from_an_earlier_bounty_instance_fails() {
    let (fx, mut sub) = claim_fixture();
    sub.bounty_created_slot = fx.bounty.created_slot - 1;
    let res = claim_case(&fx.bounty, &sub, &fx.solver).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::STALE_SUBMISSION);
}

#[test]
fn claim_of_a_sequence_number_outside_the_winners_list_fails() {
    let (fx, _) = claim_fixture();
    // Verified, but displaced or never in the list.
    for seq in [1u32, 2, 40] {
        let sub = fx.committed(seq).verified();
        let res = claim_case(&fx.bounty, &sub, &fx.solver).run(&mollusk_at(RD));
        assert_custom(&res, code::NOT_A_WINNER);
    }
}

#[test]
fn claim_when_every_listed_prize_is_already_paid_fails_with_not_a_winner() {
    // The winners list has one entry and its prize is counted as paid. A
    // Verified submission listed in it cannot be paid again: the pool never
    // pays more prizes than the list holds.
    let (mut fx, sub) = claim_fixture();
    fx.bounty.claimed = 1;
    let res = claim_case(&fx.bounty, &sub, &fx.solver).run(&mollusk_at(T_REVEAL));
    assert_custom(&res, code::NOT_A_WINNER);
    // With one prize still unpaid the same claim succeeds.
    fx.bounty.claimed = 0;
    assert_ok(&claim_case(&fx.bounty, &sub, &fx.solver).run(&mollusk_at(T_REVEAL)));
}

#[test]
fn claim_with_a_closed_submission_account_fails() {
    // The state after a first claim: the account is gone.
    let (fx, sub) = claim_fixture();
    let case = claim_case(&fx.bounty, &sub, &fx.solver).replace(2, wallet(0));
    assert_err(
        &case.run(&mollusk_at(T_REVEAL)),
        InstructionError::InvalidAccountOwner,
    );
}

#[test]
fn claim_with_instruction_data_fails() {
    let (fx, sub) = claim_fixture();
    let res = claim_case(&fx.bounty, &sub, &fx.solver)
        .data(vec![4u8, 0])
        .run(&mollusk_at(T_REVEAL));
    assert_err(&res, InstructionError::InvalidInstructionData);
}

#[test]
fn claim_with_a_solver_balance_that_would_overflow_fails() {
    // Threat row 18: checked arithmetic on the credit.
    let (fx, sub) = claim_fixture();
    let mut case = claim_case(&fx.bounty, &sub, &fx.solver);
    case.account_mut(&fx.solver).lamports = u64::MAX - PRIZE + 1;
    let res = case.run(&mollusk_at(T_REVEAL));
    assert!(res.raw_result.is_err(), "balance overflow must not succeed");
    assert_err(&res, InstructionError::ArithmeticOverflow);
}

// ===========================================================================
// close_bounty_sol
// ===========================================================================

/// Bounty with N = 3, at rest after `claimed` prizes paid out of `winners`.
fn close_fixture(winners: Vec<u32>, claimed: u8, refunded: bool) -> (Fx, BountyState, u64) {
    let mut fx = Fx::new();
    fx.bounty.max_winners = 3;
    fx.bounty.winners = winners;
    fx.bounty.claimed = claimed;
    fx.bounty.refunded = u8::from(refunded);
    fx.bounty.commit_count = 10;
    let unpaid_won = fx.bounty.winners.len() as u64 - u64::from(claimed);
    let unwon = if refunded {
        0
    } else {
        3 - fx.bounty.winners.len() as u64
    };
    let lamports = rent(BOUNTY_LEN) + PRIZE * (unpaid_won + unwon);
    let b = fx.bounty.clone();
    (fx, b, lamports)
}

fn close_case_with(fx: &Fx, b: &BountyState, lamports: u64) -> Case {
    let mut case = close_bounty_case(b, &fx.creator);
    case.account_mut(&b.address()).lamports = lamports;
    case
}

#[test]
fn close_after_the_reveal_deadline_with_no_winners_returns_everything() {
    let (fx, b, lamports) = close_fixture(vec![], 0, false);
    assert_eq!(lamports, rent(BOUNTY_LEN) + 3 * PRIZE);
    let case = close_case_with(&fx, &b, lamports);
    let res = case.run(&mollusk_at(RD));
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &fx.creator), 1_000_000 + lamports);
    assert_closed(&res, &b.address());
}

#[test]
fn close_refunds_only_unwon_prizes_and_keeps_the_bounty_open_for_unpaid_winners() {
    // Two winners, none paid: refund 1 prize, keep rent + 2 prizes.
    let (fx, b, lamports) = close_fixture(vec![4, 6], 0, false);
    let case = close_case_with(&fx, &b, lamports);
    let res = case.run(&mollusk_at(RD));
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &fx.creator), 1_000_000 + PRIZE);
    assert_eq!(
        lamports_of(&res, &b.address()),
        rent(BOUNTY_LEN) + 2 * PRIZE
    );
    let mut expected = b.clone();
    expected.refunded = 1;
    assert_eq!(data_of(&res, &b.address()), &expected.bytes()[..]);
}

#[test]
fn close_with_all_winners_paid_after_the_deadline_closes_and_returns_the_rest() {
    // Two winners, both paid, one unwon prize refunded now.
    let (fx, b, _) = close_fixture(vec![4, 6], 2, false);
    let lamports = rent(BOUNTY_LEN) + PRIZE;
    let case = close_case_with(&fx, &b, lamports);
    let res = case.run(&mollusk_at(RD));
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &fx.creator), 1_000_000 + lamports);
    assert_closed(&res, &b.address());
}

#[test]
fn close_before_the_deadline_once_every_prize_is_paid_succeeds() {
    // claimed == max_winners: no refund (nothing unwon), close at once.
    let (fx, b, _) = close_fixture(vec![0, 1, 2], 3, false);
    let lamports = rent(BOUNTY_LEN);
    let case = close_case_with(&fx, &b, lamports);
    let res = case.run(&mollusk_at(T_REVEAL));
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &fx.creator), 1_000_000 + lamports);
    assert_closed(&res, &b.address());
}

#[test]
fn close_is_refused_before_the_deadline_while_prizes_are_unpaid() {
    for claimed in [0u8, 1, 2] {
        let winners = vec![0, 1, 2];
        let (fx, b, lamports) = close_fixture(winners, claimed, false);
        let case = close_case_with(&fx, &b, lamports);
        assert_custom(&case.run(&mollusk_at(T_REVEAL)), code::CLOSE_NOT_ALLOWED);
        assert_custom(&case.run(&mollusk_at(RD - 1)), code::CLOSE_NOT_ALLOWED);
        assert_ok(&case.run(&mollusk_at(RD)));
    }
}

#[test]
fn close_is_refused_in_the_commit_phase() {
    let (fx, b, lamports) = close_fixture(vec![], 0, false);
    let case = close_case_with(&fx, &b, lamports);
    assert_custom(&case.run(&mollusk_at(NOW)), code::CLOSE_NOT_ALLOWED);
}

#[test]
fn close_does_not_refund_twice() {
    // Threat row 24: `refunded` is set, one winner paid, two prizes already gone
    // (one paid, two refunded earlier). Only the rent is left, and closing must
    // return only that. A second refund would need 2 prizes the bounty lacks.
    let (fx, b, _) = close_fixture(vec![4], 1, true);
    let case = close_case_with(&fx, &b, rent(BOUNTY_LEN));
    let res = case.run(&mollusk_at(RD));
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &fx.creator), 1_000_000 + rent(BOUNTY_LEN));
    assert_closed(&res, &b.address());
}

#[test]
fn close_again_with_unpaid_winners_changes_nothing() {
    // Refund already taken, one winner still unpaid: the bounty stays as is.
    let (fx, b, _) = close_fixture(vec![4], 0, true);
    let lamports = rent(BOUNTY_LEN) + PRIZE;
    let case = close_case_with(&fx, &b, lamports);
    let res = case.run(&mollusk_at(RD));
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &fx.creator), 1_000_000);
    assert_eq!(lamports_of(&res, &b.address()), lamports);
    assert_eq!(data_of(&res, &b.address()), &b.bytes()[..]);
}

#[test]
fn close_by_someone_other_than_the_creator_fails() {
    let (fx, b, lamports) = close_fixture(vec![], 0, false);
    let attacker = unique();
    let case = close_case_with(&fx, &b, lamports).put(0, attacker, wallet(1_000_000));
    assert_err(
        &case.run(&mollusk_at(RD)),
        InstructionError::IncorrectAuthority,
    );
}

#[test]
fn close_without_the_creator_signature_fails() {
    let (fx, b, lamports) = close_fixture(vec![], 0, false);
    let case = close_case_with(&fx, &b, lamports).signer(0, false);
    assert_err(
        &case.run(&mollusk_at(RD)),
        InstructionError::MissingRequiredSignature,
    );
}

#[test]
fn close_with_a_read_only_account_fails() {
    for idx in [0usize, 1] {
        let (fx, b, lamports) = close_fixture(vec![], 0, false);
        let case = close_case_with(&fx, &b, lamports).writable(idx, false);
        assert_custom(&case.run(&mollusk_at(RD)), code::ACCOUNT_NOT_WRITABLE);
    }
}

#[test]
fn close_rejects_a_bad_bounty_account() {
    let (fx, b, lamports) = close_fixture(vec![], 0, false);
    bounty_rejections(
        &mollusk_at(RD),
        &|bb| close_case_with(&fx, bb, lamports),
        &b,
    );
}

#[test]
fn close_on_a_bounty_of_another_asset_fails() {
    for asset in [1u8, 2] {
        let (fx, mut b, lamports) = close_fixture(vec![], 0, false);
        b.asset = asset;
        let case = close_case_with(&fx, &b, lamports);
        assert_custom(&case.run(&mollusk_at(RD)), code::WRONG_ASSET);
    }
}

#[test]
fn close_on_a_bounty_in_another_mode_fails() {
    // Whether the winners list is final depends on the mode, and only modes 0
    // and 1 are implemented: a Bounty in any other mode cannot be closed.
    for mode in [2u8, 3, 255] {
        let (fx, mut b, lamports) = close_fixture(vec![], 0, false);
        b.mode = mode;
        let case = close_case_with(&fx, &b, lamports);
        assert_custom(&case.run(&mollusk_at(RD)), code::UNSUPPORTED_MODE);
    }
}

#[test]
fn close_with_instruction_data_fails() {
    let (fx, b, lamports) = close_fixture(vec![], 0, false);
    let case = close_case_with(&fx, &b, lamports).data(vec![6u8, 1]);
    assert_err(
        &case.run(&mollusk_at(RD)),
        InstructionError::InvalidInstructionData,
    );
}

// ===========================================================================
// close_submission
// ===========================================================================

fn cs_fixture() -> (Fx, SubState) {
    let mut fx = Fx::new();
    fx.bounty.max_winners = 2;
    fx.bounty.winners = vec![0];
    fx.bounty.commit_count = 5;
    let sub = fx.committed(3);
    (fx, sub)
}

fn cs_case(fx: &Fx, sub: &SubState, bounty_account: solana_account::Account) -> Case {
    close_submission_case(sub, &fx.solver, &fx.bounty.address(), bounty_account)
}

fn assert_cs_closes(fx: &Fx, sub: &SubState, case: Case, time: i64) {
    let res = case.run(&mollusk_at(time));
    assert_ok(&res);
    assert_closed(&res, &sub.address());
    assert_eq!(
        lamports_of(&res, &fx.solver),
        1_000_000 + rent(SUBMISSION_LEN),
        "rent goes back to the solver"
    );
}

#[test]
fn close_submission_of_a_committed_submission_succeeds_at_any_time() {
    let (fx, sub) = cs_fixture();
    for time in [NOW, CD + 5, T_REVEAL, RD + 1] {
        let case = cs_case(&fx, &sub, fx.bounty.account());
        assert_cs_closes(&fx, &sub, case, time);
    }
}

#[test]
fn close_submission_of_a_committed_submission_leaves_the_bounty_untouched() {
    let (fx, sub) = cs_fixture();
    let case = cs_case(&fx, &sub, fx.bounty.account());
    let res = case.run(&mollusk_at(T_REVEAL));
    assert_ok(&res);
    assert_eq!(data_of(&res, &fx.bounty.address()), &fx.bounty.bytes()[..]);
    assert_eq!(
        lamports_of(&res, &fx.bounty.address()),
        lamports_of_case(&case, &fx.bounty.address())
    );
}

#[test]
fn close_submission_when_no_bounty_exists_succeeds() {
    let (fx, sub) = cs_fixture();
    let sub = sub.verified();
    // Verified and a winner, but the bounty is gone: the prize can never come.
    let mut sub_winner = sub.clone();
    sub_winner.seq = 0;
    for bounty_account in [wallet(0), wallet(rent(0) + 12_345)] {
        let case = cs_case(&fx, &sub_winner, bounty_account);
        assert_cs_closes(&fx, &sub_winner, case, RD + 1);
    }
}

#[test]
fn close_submission_of_a_later_bounty_instance_succeeds() {
    let (mut fx, sub) = cs_fixture();
    let sub = sub.verified();
    // The bounty at the address was created in another slot; its winners list
    // holds this sequence number, which means nothing for this instance.
    fx.bounty.created_slot = sub.bounty_created_slot + 7;
    fx.bounty.winners = vec![sub.seq];
    let case = cs_case(&fx, &sub, fx.bounty.account());
    assert_cs_closes(&fx, &sub, case, RD + 1);
}

#[test]
fn close_submission_of_a_verified_non_winner_succeeds() {
    let (fx, sub) = cs_fixture();
    let sub = sub.verified(); // seq 3, winners [0]
    let case = cs_case(&fx, &sub, fx.bounty.account());
    assert_cs_closes(&fx, &sub, case, T_REVEAL);
}

#[test]
fn close_submission_of_a_winner_is_refused() {
    let (fx, mut sub) = cs_fixture();
    sub.seq = 0;
    let sub = sub.verified();
    for time in [T_REVEAL, RD, RD + 1_000] {
        let case = cs_case(&fx, &sub, fx.bounty.account());
        assert_custom(&case.run(&mollusk_at(time)), code::CLOSE_NOT_ALLOWED);
    }
}

#[test]
fn close_submission_of_a_verified_submission_on_a_bounty_in_another_mode_fails() {
    for mode in [1u8, 2, 255] {
        let (mut fx, sub) = cs_fixture();
        let sub = sub.verified();
        fx.bounty.mode = mode;
        let case = cs_case(&fx, &sub, fx.bounty.account());
        assert_custom(&case.run(&mollusk_at(T_REVEAL)), code::UNSUPPORTED_MODE);
    }
}

#[test]
fn close_submission_without_the_solver_signature_fails() {
    let (fx, sub) = cs_fixture();
    let case = cs_case(&fx, &sub, fx.bounty.account()).signer(0, false);
    assert_err(
        &case.run(&mollusk_at(T_REVEAL)),
        InstructionError::MissingRequiredSignature,
    );
}

#[test]
fn close_submission_with_a_read_only_solver_or_submission_fails() {
    let (fx, sub) = cs_fixture();
    for idx in [0usize, 1] {
        let case = cs_case(&fx, &sub, fx.bounty.account()).writable(idx, false);
        assert_custom(&case.run(&mollusk_at(T_REVEAL)), code::ACCOUNT_NOT_WRITABLE);
    }
}

#[test]
fn close_submission_by_someone_else_fails() {
    // Threat row 9.
    let (fx, sub) = cs_fixture();
    let attacker = unique();
    let case = cs_case(&fx, &sub, fx.bounty.account()).put(0, attacker, wallet(1_000_000));
    assert_err(
        &case.run(&mollusk_at(T_REVEAL)),
        InstructionError::InvalidSeeds,
    );
}

#[test]
fn close_submission_takes_the_solver_seed_from_the_signer_not_from_the_stored_field() {
    let (fx, mut sub) = cs_fixture();
    let attacker = unique();
    sub.solver = attacker;
    let case = cs_case(&fx, &sub, fx.bounty.account()).put(0, attacker, wallet(1_000_000));
    assert_err(
        &case.run(&mollusk_at(T_REVEAL)),
        InstructionError::InvalidSeeds,
    );
}

#[test]
fn close_submission_with_a_bounty_other_than_the_stored_one_fails() {
    let (fx, sub) = cs_fixture();
    let other = BountyState::new(&fx.creator, 77);
    let case = cs_case(&fx, &sub, fx.bounty.account()).put(2, other.address(), other.account());
    assert_custom(&case.run(&mollusk_at(T_REVEAL)), code::BOUNTY_MISMATCH);
    // Even where no bounty exists at all.
    let case = cs_case(&fx, &sub, fx.bounty.account()).put(2, unique(), wallet(0));
    assert_custom(&case.run(&mollusk_at(T_REVEAL)), code::BOUNTY_MISMATCH);
}

#[test]
fn close_submission_with_the_submission_passed_as_the_bounty_fails() {
    let (fx, sub) = cs_fixture();
    let (saddr, sacct) = sub.keyed();
    let case = cs_case(&fx, &sub, fx.bounty.account()).put(2, saddr, sacct);
    assert_custom(&case.run(&mollusk_at(T_REVEAL)), code::BOUNTY_MISMATCH);
}

#[test]
fn close_submission_rejects_a_bad_submission_account() {
    let (fx, sub) = cs_fixture();
    submission_rejections(
        &mollusk_at(T_REVEAL),
        &|| cs_case(&fx, &sub, fx.bounty.account()),
        &sub.address(),
        &fx.bounty,
    );
}

#[test]
fn close_submission_rejects_a_bad_bounty_account_when_it_is_read() {
    // A Verified submission reads the bounty; an existing but malformed
    // Bounty is an error, never "absent".
    let (fx, sub) = cs_fixture();
    let sub = sub.verified();
    let m = mollusk_at(T_REVEAL);
    let addr = fx.bounty.address();

    for version in [0u8, 2] {
        let mut case = cs_case(&fx, &sub, fx.bounty.account());
        case.account_mut(&addr).data[1] = version;
        assert_custom(&case.run(&m), code::UNSUPPORTED_VERSION);
    }
    for len in [BOUNTY_LEN - 1, BOUNTY_LEN + 1] {
        let mut case = cs_case(&fx, &sub, fx.bounty.account());
        case.account_mut(&addr).data.resize(len, 0);
        assert_custom(&case.run(&m), code::INVALID_ACCOUNT_SIZE);
    }
    // Not the PDA of its own (creator, id).
    let mut case = cs_case(&fx, &sub, fx.bounty.account());
    case.account_mut(&addr).data[2] = fx.bounty.bump.wrapping_sub(1);
    assert_err(&case.run(&m), InstructionError::InvalidSeeds);
}

#[test]
fn close_submission_treats_a_bounty_address_owned_by_another_program_as_absent() {
    let (fx, sub) = cs_fixture();
    let sub = sub.verified();
    let mut acct = fx.bounty.account();
    acct.owner = unique();
    // Even though its data looks like a bounty whose winners list holds seq 3.
    let mut b = fx.bounty.clone();
    b.winners = vec![3];
    acct.data = b.bytes();
    let case = cs_case(&fx, &sub, acct);
    assert_cs_closes(&fx, &sub, case, T_REVEAL);
}

#[test]
fn close_submission_with_instruction_data_fails() {
    let (fx, sub) = cs_fixture();
    let case = cs_case(&fx, &sub, fx.bounty.account()).data(vec![8u8, 0]);
    assert_err(
        &case.run(&mollusk_at(T_REVEAL)),
        InstructionError::InvalidInstructionData,
    );
}

// ===========================================================================
// unsafe length boundaries
//
// The checked account handles in `program/src/state/account.rs` cast account
// data in place, through `Bounty` and `Submission` in `state.rs`, after a
// length check. For every instruction that reads either account, one
// byte short and one byte long must be refused with InvalidAccountSize, and the
// exact length must work.
// ===========================================================================

fn resized(case: &mut Case, addr: &Address, len: usize) {
    case.account_mut(addr).data.resize(len, 0);
}

#[test]
fn unsafe_bounty_length_boundary_commit() {
    let (fx, c) = commit_fixture();
    let m = mollusk_at(T_COMMIT);
    let addr = fx.bounty.address();
    for (len, ok) in [(535usize, false), (536, true), (537, false)] {
        let mut case = commit_case(&fx.bounty, &fx.solver, &c, None);
        resized(&mut case, &addr, len);
        let res = case.run(&m);
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, code::INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn unsafe_bounty_length_boundary_reveal() {
    let (fx, sub) = reveal_fixture();
    let m = mollusk_at(T_REVEAL);
    let addr = fx.bounty.address();
    for (len, ok) in [(535usize, false), (536, true), (537, false)] {
        let mut case = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution);
        resized(&mut case, &addr, len);
        let res = case.run(&m);
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, code::INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn unsafe_bounty_length_boundary_claim() {
    let (fx, sub) = claim_fixture();
    let m = mollusk_at(T_REVEAL);
    let addr = fx.bounty.address();
    for (len, ok) in [(535usize, false), (536, true), (537, false)] {
        let mut case = claim_case(&fx.bounty, &sub, &fx.solver);
        resized(&mut case, &addr, len);
        let res = case.run(&m);
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, code::INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn unsafe_bounty_length_boundary_close_bounty() {
    let (fx, b, lamports) = close_fixture(vec![], 0, false);
    let m = mollusk_at(RD);
    let addr = b.address();
    for (len, ok) in [(535usize, false), (536, true), (537, false)] {
        let mut case = close_case_with(&fx, &b, lamports);
        resized(&mut case, &addr, len);
        let res = case.run(&m);
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, code::INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn unsafe_bounty_length_boundary_close_submission() {
    // The bounty is read for a Verified submission.
    let (fx, sub) = cs_fixture();
    let sub = sub.verified();
    let m = mollusk_at(T_REVEAL);
    let addr = fx.bounty.address();
    for (len, ok) in [(535usize, false), (536, true), (537, false)] {
        let mut case = cs_case(&fx, &sub, fx.bounty.account());
        resized(&mut case, &addr, len);
        let res = case.run(&m);
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, code::INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn unsafe_submission_length_boundary_commit() {
    // Re-committing reads and rewrites an existing submission in place.
    let (fx, c) = commit_fixture();
    let m = mollusk_at(T_COMMIT);
    let old = fx.committed(1);
    for (len, ok) in [(111usize, false), (112, true), (113, false)] {
        let mut case = commit_case(&fx.bounty, &fx.solver, &c, Some(&old));
        resized(&mut case, &old.address(), len);
        let res = case.run(&m);
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, code::INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn unsafe_submission_length_boundary_reveal() {
    let (fx, sub) = reveal_fixture();
    let m = mollusk_at(T_REVEAL);
    for (len, ok) in [(111usize, false), (112, true), (113, false)] {
        let mut case = reveal_case(&fx.bounty, &sub, &fx.solver, &fx.solution);
        resized(&mut case, &sub.address(), len);
        let res = case.run(&m);
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, code::INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn unsafe_submission_length_boundary_claim() {
    let (fx, sub) = claim_fixture();
    let m = mollusk_at(T_REVEAL);
    for (len, ok) in [(111usize, false), (112, true), (113, false)] {
        let mut case = claim_case(&fx.bounty, &sub, &fx.solver);
        resized(&mut case, &sub.address(), len);
        let res = case.run(&m);
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, code::INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn unsafe_submission_length_boundary_close_submission() {
    let (fx, sub) = cs_fixture();
    let m = mollusk_at(T_REVEAL);
    for (len, ok) in [(111usize, false), (112, true), (113, false)] {
        let mut case = cs_case(&fx, &sub, fx.bounty.account());
        resized(&mut case, &sub.address(), len);
        let res = case.run(&m);
        if ok {
            assert_ok(&res);
        } else {
            assert_custom(&res, code::INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn bounty_and_submission_sizes_match_the_spec_and_the_rent_helper() {
    // Spec 5.1: 536 and 112 bytes. The helper's rent formula must agree with
    // the runtime's, or every balance assertion in this suite is off.
    let m = mollusk();
    assert_eq!(m.sysvars.rent.minimum_balance(BOUNTY_LEN), rent(BOUNTY_LEN));
    assert_eq!(
        m.sysvars.rent.minimum_balance(SUBMISSION_LEN),
        rent(SUBMISSION_LEN)
    );
    assert_eq!(m.sysvars.rent.minimum_balance(0), rent(0));
    let creator = unique();
    assert_eq!(BountyState::new(&creator, 1).bytes().len(), 536);
    assert_eq!(
        SubState::new(&BountyState::new(&creator, 1), &creator, 0, &[])
            .bytes()
            .len(),
        112
    );
}
