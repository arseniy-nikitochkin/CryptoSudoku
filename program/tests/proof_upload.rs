//! The proof upload and the instructions that read it, one instruction at a time,
//! in Mollusk on the build with the devnet test keys (spec 15.10, 15.13
//! "Instructions", 15.17 "Tests" > "Upload"): `resize_proof_upload`,
//! `write_proof_upload`, `close_proof_upload`, `submit_uploaded_proof_sol` and
//! `submit_uploaded_proof_token`. Each check of 15.10 has a test that violates
//! only that check and asserts the specific error; where 15.10 names no error the
//! test asserts the one the other accounts of the program give for the same
//! failure (5.3, 5.7): `InvalidAccountOwner` for a wrong owner,
//! `InvalidAccountData` for a wrong type, `UnsupportedVersion`,
//! `InvalidAccountSize`, `InvalidSeeds` for a wrong address.
//!
//! Expectations come from `docs/spec.md` 5.3, 5.7, 6 and 15.10, never from the
//! program's code.

mod common;

use common::code::*;
use common::plonk::*;
use common::proof::*;
use common::token::codes::*;
use common::token::*;
use common::upload::*;
use common::*;
use mollusk_svm::result::InstructionResult;
use solana_account::Account;
use solana_address::Address;

/// A second in the schedule: the clock of every fixture.
const T: i64 = NOW + 10;

fn m() -> mollusk_svm::Mollusk {
    mollusk_up(T)
}

fn acct<'a>(res: &'a InstructionResult, addr: &Address) -> &'a Account {
    res.get_account(addr)
        .unwrap_or_else(|| panic!("no resulting account {addr}"))
}

fn owned_by_program(data: Vec<u8>, lamports: u64) -> Account {
    Account {
        lamports,
        data,
        owner: program_id(),
        executable: false,
        rent_epoch: 0,
    }
}

/// An upload of `len` bytes in all, rent-exempt, with a pattern as its proof.
fn upload_of_len(fx: &UploadFx, len: usize) -> UploadState {
    assert!(len >= HEADER);
    fx.state(pattern(len - HEADER, 3))
}

// ===========================================================================
// resize_proof_upload: creation
// ===========================================================================

#[test]
fn resize_creates_the_upload_with_its_header_and_a_zero_proof() {
    for length in [0u32, 1, 100, 4_000, 10_000] {
        let fx = UploadFx::new();
        let res = fx.create_case(length).run(&m());
        assert_ok(&res);
        let a = acct(&res, &fx.address());
        assert_eq!(a.owner, program_id());
        assert_eq!(a.data.len(), HEADER + length as usize, "length {length}");
        let (_, bump) = upload_pda(&fx.bounty, &fx.solver);
        let expected = UploadState {
            discriminator: 4,
            version: 1,
            bump,
            reserved: 0,
            bounty: fx.bounty,
            solver: fx.solver,
            proof: vec![0; length as usize],
        };
        assert_eq!(UploadState::parse(&a.data), expected, "length {length}");
        assert_eq!(a.data, expected.bytes());
        // The solver pays the rent deposit of the size, and nothing else moves.
        assert_eq!(a.lamports, rent(HEADER + length as usize));
        assert_eq!(
            lamports_of(&res, &fx.solver),
            100_000_000_000 - rent(HEADER + length as usize)
        );
        assert_eq!(
            lamports_of(&res, &fx.bounty),
            0,
            "the bounty account is untouched"
        );
    }
}

#[test]
fn resize_creation_takes_at_most_10240_bytes_in_all_including_the_header() {
    // 10,172 + 68 = 10,240 is the last length that is granted whole.
    for (length, size) in [
        (10_170u32, 10_238usize),
        (10_171, 10_239),
        (10_172, 10_240),
        (10_173, 10_240),
        (10_240, 10_240),
        (100_000, 10_240),
        (u32::MAX - 68, 10_240),
        (u32::MAX - 67, 10_240),
        (u32::MAX, 10_240),
    ] {
        let fx = UploadFx::new();
        let res = fx.create_case(length).run(&m());
        assert_ok(&res);
        let a = acct(&res, &fx.address());
        assert_eq!(a.data.len(), size, "length {length}");
        assert_eq!(a.lamports, rent(size), "length {length}");
        let parsed = UploadState::parse(&a.data);
        assert_eq!(parsed.discriminator, 4);
        assert!(parsed.proof.iter().all(|b| *b == 0));
    }
}

#[test]
fn resize_creation_tolerates_lamports_already_at_the_address() {
    // Anyone may send lamports to the address first (spec 6, row 46): one,
    // less than the deposit, exactly the deposit, more than it.
    let length = 500u32;
    let size = HEADER + length as usize;
    for pre in [
        1u64,
        rent(size) - 1,
        rent(size),
        rent(size) + 1,
        50 * rent(size),
    ] {
        let fx = UploadFx::new();
        let res = fx
            .resize_case(
                length,
                Account {
                    lamports: pre,
                    ..wallet(0)
                },
            )
            .run(&m());
        assert_ok(&res);
        let a = acct(&res, &fx.address());
        assert_eq!(a.owner, program_id(), "pre {pre}");
        assert_eq!(a.data.len(), size);
        assert_eq!(UploadState::parse(&a.data).solver, fx.solver);
        // The solver tops it up to the deposit, and a surplus stays.
        assert_eq!(a.lamports, pre.max(rent(size)), "pre {pre}");
        assert_eq!(
            lamports_of(&res, &fx.solver),
            100_000_000_000 - rent(size).saturating_sub(pre),
            "pre {pre}"
        );
    }
}

#[test]
fn resize_creation_with_lamports_at_the_address_still_caps_at_10240() {
    let fx = UploadFx::new();
    let res = fx
        .resize_case(
            u32::MAX,
            Account {
                lamports: 7,
                ..wallet(0)
            },
        )
        .run(&m());
    assert_ok(&res);
    let a = acct(&res, &fx.address());
    assert_eq!(a.data.len(), MAX_GROWTH);
    assert_eq!(a.lamports, rent(MAX_GROWTH));
}

#[test]
fn resize_creation_fails_when_the_solver_cannot_pay_the_deposit() {
    let fx = UploadFx::new();
    let mut case = fx.create_case(100);
    case.account_mut(&fx.solver).lamports = rent(HEADER + 100) - 1;
    // The System Program refuses the transfer: insufficient funds (code 1).
    assert_err(&case.run(&m()), custom(1));
}

#[test]
fn resize_accepts_any_account_as_the_bounty() {
    // The bounty account is used for its address only (spec 15.10): a wallet,
    // nothing, an account of the program of another type, a commit-reveal or a
    // proof-mode or an expired or refunded bounty, the solver itself.
    let creator = unique();
    let mut expired = BountyState::proof(&creator, 1, 2);
    expired.refunded = 1;
    let candidates: Vec<(Address, Account)> = vec![
        (unique(), wallet(0)),
        (unique(), wallet(5)),
        (unique(), owned_by_program(vec![9; 40], 1_000)),
        (
            unique(),
            Account {
                owner: token_program(),
                ..wallet(1_000)
            },
        ),
        BountyState::new(&creator, 1).keyed(),
        BountyState::proof(&creator, 2, 2).keyed(),
        expired.keyed(),
    ];
    for (addr, account) in candidates {
        let solver = unique();
        let upload = upload_pda(&addr, &solver).0;
        let case = Case::new(
            resize_ix(&solver, &addr, &upload, 64),
            vec![
                (solver, wallet(100_000_000_000)),
                (addr, account),
                (upload, wallet(0)),
            ],
        );
        let res = case.run(&m());
        assert_ok(&res);
        let parsed = UploadState::parse(data_of(&res, &upload));
        assert_eq!(parsed.bounty, addr, "the upload is for the address given");
        assert_eq!(parsed.solver, solver);
    }
    // The solver's own address as the bounty.
    let solver = unique();
    let upload = upload_pda(&solver, &solver).0;
    let case = Case::new(
        resize_ix(&solver, &solver, &upload, 64),
        vec![(solver, wallet(100_000_000_000)), (upload, wallet(0))],
    );
    assert_ok(&case.run(&m()));
}

// ===========================================================================
// resize_proof_upload: growing and cutting an upload that exists
// ===========================================================================

#[test]
fn resize_grows_by_the_length_asked_and_keeps_the_bytes_it_has() {
    let fx = UploadFx::new();
    let old = upload_of_len(&fx, 1_000);
    let res = fx.resize_case(5_000, old.account()).run(&m());
    assert_ok(&res);
    let a = acct(&res, &fx.address());
    assert_eq!(a.data.len(), HEADER + 5_000);
    let parsed = UploadState::parse(&a.data);
    // The header and the bytes that were there keep their value.
    assert_eq!(parsed.discriminator, 4);
    assert_eq!(parsed.version, 1);
    assert_eq!(parsed.bump, old.bump);
    assert_eq!(parsed.reserved, 0);
    assert_eq!(parsed.bounty, fx.bounty);
    assert_eq!(parsed.solver, fx.solver);
    assert_eq!(&parsed.proof[..old.proof.len()], old.proof.as_slice());
    // The new ones are zero.
    assert!(parsed.proof[old.proof.len()..].iter().all(|b| *b == 0));
    assert_eq!(a.lamports, rent(HEADER + 5_000));
    assert_eq!(
        lamports_of(&res, &fx.solver),
        100_000_000_000 - (rent(HEADER + 5_000) - rent(1_000))
    );
}

#[test]
fn resize_grows_by_at_most_10240_bytes_at_the_boundary() {
    let old_len = 1_000usize;
    let most = old_len + MAX_GROWTH;
    // `length` is the proof's; the account is 68 more.
    for (length, size) in [
        ((most - HEADER - 1) as u32, most - 1),
        ((most - HEADER) as u32, most),
        ((most - HEADER + 1) as u32, most),
        (100_000, most),
        (u32::MAX, most),
    ] {
        let fx = UploadFx::new();
        let old = upload_of_len(&fx, old_len);
        let res = fx.resize_case(length, old.account()).run(&m());
        assert_ok(&res);
        let a = acct(&res, &fx.address());
        assert_eq!(a.data.len(), size, "length {length}");
        assert_eq!(a.lamports, rent(size), "deposit of the size reached");
        let parsed = UploadState::parse(&a.data);
        assert_eq!(&parsed.proof[..old.proof.len()], old.proof.as_slice());
        assert!(parsed.proof[old.proof.len()..].iter().all(|b| *b == 0));
    }
}

#[test]
fn resize_grows_an_upload_of_10240_bytes_to_20480() {
    let fx = UploadFx::new();
    let old = upload_of_len(&fx, MAX_GROWTH);
    let res = fx.resize_case(u32::MAX, old.account()).run(&m());
    assert_ok(&res);
    assert_eq!(acct(&res, &fx.address()).data.len(), 2 * MAX_GROWTH);
}

#[test]
fn resize_tops_the_upload_up_to_the_deposit_before_it_grows() {
    let old_len = 2_000usize;
    let new_len = 6_000usize;
    // At the old deposit, a little above it, and a little below the new one.
    for held in [
        rent(old_len),
        rent(old_len) + 1_000,
        rent(new_len) - 1,
        rent(new_len),
    ] {
        let fx = UploadFx::new();
        let old = upload_of_len(&fx, old_len);
        let res = fx
            .resize_case((new_len - HEADER) as u32, old.account_with(held))
            .run(&m());
        assert_ok(&res);
        assert_eq!(
            lamports_of(&res, &fx.address()),
            rent(new_len),
            "held {held}"
        );
        assert_eq!(
            lamports_of(&res, &fx.solver),
            100_000_000_000 - (rent(new_len) - held),
            "held {held}"
        );
    }
}

#[test]
fn resize_keeps_a_surplus_that_is_above_the_new_deposit() {
    let fx = UploadFx::new();
    let old = upload_of_len(&fx, 2_000);
    let held = rent(60_000);
    let res = fx.resize_case(5_000, old.account_with(held)).run(&m());
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &fx.address()), held, "nothing is taken");
    assert_eq!(lamports_of(&res, &fx.solver), 100_000_000_000);
}

#[test]
fn resize_fails_when_the_solver_cannot_pay_the_top_up() {
    let fx = UploadFx::new();
    let old = upload_of_len(&fx, 2_000);
    let mut case = fx.resize_case(8_000, old.account());
    case.account_mut(&fx.solver).lamports = rent(HEADER + 8_000) - rent(2_000) - 1;
    assert_err(&case.run(&m()), custom(1));
}

#[test]
fn resize_cuts_at_once_keeps_the_bytes_that_remain_and_keeps_the_surplus() {
    for (old_len, length) in [
        (MAX_GROWTH, 100usize),
        (MAX_GROWTH, 0),
        (5_000, 4_931),
        (3_000, 1),
    ] {
        let fx = UploadFx::new();
        let old = upload_of_len(&fx, old_len);
        let res = fx.resize_case(length as u32, old.account()).run(&m());
        assert_ok(&res);
        let a = acct(&res, &fx.address());
        assert_eq!(a.data.len(), HEADER + length, "cut {old_len} to {length}");
        assert_eq!(
            UploadState::parse(&a.data).proof,
            old.proof[..length].to_vec(),
            "the bytes that remain keep their value"
        );
        assert_eq!(UploadState::parse(&a.data).solver, fx.solver);
        // Nothing is given back until the upload is closed.
        assert_eq!(a.lamports, rent(old_len), "surplus stays");
        assert_eq!(lamports_of(&res, &fx.solver), 100_000_000_000);
    }
}

#[test]
fn resize_cuts_an_upload_of_any_size_at_once_not_by_steps_of_10240() {
    // 50,000 bytes down to the header in one instruction: the limit of 10,240
    // is for growth only.
    let fx = UploadFx::new();
    let old = upload_of_len(&fx, 50_000);
    let res = fx.resize_case(0, old.account()).run(&m());
    assert_ok(&res);
    assert_eq!(acct(&res, &fx.address()).data.len(), HEADER);
}

#[test]
fn resize_to_the_length_it_has_changes_nothing() {
    let fx = UploadFx::new();
    let old = upload_of_len(&fx, 3_000);
    let case = fx.resize_case((3_000 - HEADER) as u32, old.account());
    let res = case.run(&m());
    assert_ok(&res);
    assert_eq!(acct(&res, &fx.address()), &old.account());
    assert_eq!(lamports_of(&res, &fx.solver), 100_000_000_000);
}

#[test]
fn resize_tops_up_only_before_a_growth_not_for_the_same_length_or_a_cut() {
    // Spec 15.10: "Before it grows, the solver tops it up". An upload that holds
    // less than its deposit (a rate that rose) is left as it is when it does not
    // grow, and the solver pays nothing.
    for (old_len, length) in [(3_000usize, 3_000 - HEADER), (3_000, 100), (3_000, 0)] {
        let fx = UploadFx::new();
        let old = upload_of_len(&fx, old_len);
        let held = rent(old_len) - 1;
        let res = fx
            .resize_case(length as u32, old.account_with(held))
            .run(&m());
        assert_ok(&res);
        assert_eq!(
            acct(&res, &fx.address()).lamports,
            held,
            "{old_len} bytes to a proof of {length}: nothing is added"
        );
        assert_eq!(lamports_of(&res, &fx.solver), 100_000_000_000);
    }
}

#[test]
fn resize_cut_then_grow_gives_zeros_where_the_cut_bytes_were() {
    // Two instructions in sequence, the second starting from what the first
    // left: the bytes cut away must not come back.
    let fx = UploadFx::new();
    let old = upload_of_len(&fx, 3_000);
    let case = fx.resize_case(100, old.account());
    let grow = resize_ix(&fx.solver, &fx.bounty, &fx.address(), 2_000);
    let res = m().process_instruction_chain(&[case.ix.clone(), grow], &case.accounts);
    assert_ok(&res);
    let a = acct(&res, &fx.address());
    assert_eq!(a.data.len(), HEADER + 2_000);
    let parsed = UploadState::parse(&a.data);
    assert_eq!(&parsed.proof[..100], &old.proof[..100], "the bytes kept");
    assert!(
        parsed.proof[100..].iter().all(|b| *b == 0),
        "everything after the cut is zero, not what was there before"
    );
}

#[test]
fn resize_cut_then_grow_from_the_same_deposit_pays_nothing_more() {
    let fx = UploadFx::new();
    let old = upload_of_len(&fx, 3_000);
    let case = fx.resize_case(100, old.account());
    let grow = resize_ix(&fx.solver, &fx.bounty, &fx.address(), 2_900);
    let res = m().process_instruction_chain(&[case.ix.clone(), grow], &case.accounts);
    assert_ok(&res);
    // The deposit of 3,000 bytes covers 3,000 bytes again.
    assert_eq!(lamports_of(&res, &fx.address()), rent(3_000));
    assert_eq!(lamports_of(&res, &fx.solver), 100_000_000_000);
}

#[test]
fn resize_in_a_sequence_builds_the_largest_proof_with_five_instructions() {
    // Spec 15.10: "5 for a proof of 15.17". The largest proof has 48,660 bytes.
    let fx = UploadFx::new();
    let length = 48_660usize;
    assert_eq!(resizes_needed(length), 5);
    let ix = resize_ix(&fx.solver, &fx.bounty, &fx.address(), length as u32);
    let case = fx.create_case(length as u32);
    let ixs = vec![ix; 5];
    let res = m().process_instruction_chain(&ixs, &case.accounts);
    assert_ok(&res);
    let a = acct(&res, &fx.address());
    assert_eq!(a.data.len(), HEADER + length);
    assert_eq!(a.lamports, rent(HEADER + length));
    // Four are not enough: each gives at most 10,240 bytes.
    let res = m().process_instruction_chain(&ixs[..4], &case.accounts);
    assert_ok(&res);
    assert_eq!(acct(&res, &fx.address()).data.len(), 4 * MAX_GROWTH);
    assert!(4 * MAX_GROWTH < HEADER + length);
}

#[test]
fn resize_an_upload_of_any_length_asked_reaches_it_in_a_few_steps() {
    // A very long upload "costs only its owner" (spec 15.10): the program sets
    // no limit of its own, so each instruction still gives 10,240 bytes.
    let fx = UploadFx::new();
    let case = fx.create_case(u32::MAX);
    let ix = case.ix.clone();
    let res = m().process_instruction_chain(&[ix.clone(), ix.clone(), ix], &case.accounts);
    assert_ok(&res);
    assert_eq!(acct(&res, &fx.address()).data.len(), 3 * MAX_GROWTH);
}

// ===========================================================================
// resize_proof_upload: the checks
// ===========================================================================

#[test]
fn resize_without_the_solver_signature_fails() {
    let fx = UploadFx::new();
    let case = fx.create_case(10).signer(0, false);
    assert_err(&case.run(&m()), InstructionError::MissingRequiredSignature);
}

#[test]
fn resize_with_a_read_only_solver_fails() {
    let fx = UploadFx::new();
    let case = fx.create_case(10).writable(0, false);
    assert_custom(&case.run(&m()), ACCOUNT_NOT_WRITABLE);
}

#[test]
fn resize_with_a_read_only_upload_fails() {
    let fx = UploadFx::new();
    let case = fx.create_case(10).writable(2, false);
    assert_custom(&case.run(&m()), ACCOUNT_NOT_WRITABLE);
    let old = upload_of_len(&fx, 500);
    let case = fx.resize_case(10, old.account()).writable(2, false);
    assert_custom(&case.run(&m()), ACCOUNT_NOT_WRITABLE);
}

#[test]
fn resize_with_a_wrong_system_program_fails() {
    let fx = UploadFx::new();
    for other in [unique(), token_program(), ata_program()] {
        let case = fx.create_case(10).put(3, other, wallet(1));
        assert_err(&case.run(&m()), InstructionError::IncorrectProgramId);
    }
}

#[test]
fn resize_with_the_upload_at_another_address_fails_with_invalid_seeds() {
    let fx = UploadFx::new();
    // A fresh address, for the same signer and bounty.
    let case = fx.create_case(10).put(2, unique(), wallet(0));
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
    // The address of another solver's upload for the bounty.
    let other = upload_pda(&fx.bounty, &unique()).0;
    let case = fx.create_case(10).put(2, other, wallet(0));
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
    // The address of this solver's upload for another bounty.
    let other = upload_pda(&unique(), &fx.solver).0;
    let case = fx.create_case(10).put(2, other, wallet(0));
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
    // The bounty account passed is not the one the upload's address was made for.
    let case = fx.create_case(10).put(1, unique(), wallet(0));
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
    // The winner record's and the submission's addresses are other accounts.
    for other in [
        winner_pda(&fx.bounty, &fx.solver).0,
        submission_pda(&fx.bounty, &fx.solver).0,
        fx.bounty,
        fx.solver,
    ] {
        let case = fx.create_case(10).put(2, other, wallet(0));
        assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
    }
}

#[test]
fn resize_with_another_solvers_upload_fails_with_invalid_seeds() {
    // An upload that exists, at its own address, passed by a signer it does not
    // belong to: nothing is cut or grown (spec 6, row 44).
    let fx = UploadFx::new();
    let victim = unique();
    let theirs = UploadState::new(&fx.bounty, &victim, pattern(900, 1));
    for length in [0u32, 10, 100_000] {
        let case = fx
            .resize_case(length, wallet(0))
            .put(2, theirs.address(), theirs.account());
        assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
    }
}

#[test]
fn resize_checks_the_address_before_it_looks_at_what_is_there() {
    let fx = UploadFx::new();
    let junk = owned_by_program(vec![1u8; 200], 1_000_000);
    let case = fx.create_case(10).put(2, unique(), junk);
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
}

#[test]
fn resize_over_an_address_in_use_fails() {
    // "Nothing is there" means owned by the System Program with no data.
    let fx = UploadFx::new();
    for (owner, data) in [
        (unique(), vec![]),
        (token_program(), vec![4u8; 165]),
        (system_program(), vec![1u8; 8]),
        (unique(), vec![4u8; 168]),
    ] {
        let acc = Account {
            lamports: 100_000_000,
            data,
            owner,
            executable: false,
            rent_epoch: 0,
        };
        let res = fx.resize_case(100, acc).run(&m());
        assert_err(&res, InstructionError::AccountAlreadyInitialized);
    }
}

#[test]
fn resize_with_an_upload_of_a_wrong_type_version_or_size_fails() {
    let fx = UploadFx::new();
    let base = upload_of_len(&fx, 400);
    // Wrong discriminator: a Bounty, a Submission, a WinnerRecord, zero, 5, 255.
    for d in [1u8, 2, 3, 0, 5, 255] {
        let mut acc = base.account();
        acc.data[0] = d;
        assert_err(
            &fx.resize_case(10, acc).run(&m()),
            InstructionError::InvalidAccountData,
        );
    }
    // Wrong version.
    for v in [0u8, 2, 255] {
        let mut acc = base.account();
        acc.data[1] = v;
        assert_custom(&fx.resize_case(10, acc).run(&m()), UNSUPPORTED_VERSION);
    }
    // Shorter than the header, with the right type and version.
    for len in [2usize, 3, 4, 36, 67] {
        let mut acc = base.account();
        acc.data.truncate(len);
        assert_custom(&fx.resize_case(10, acc).run(&m()), INVALID_ACCOUNT_SIZE);
    }
    // Empty: no discriminator; one byte: no version.
    let mut acc = base.account();
    acc.data.clear();
    assert_err(
        &fx.resize_case(10, acc).run(&m()),
        InstructionError::InvalidAccountData,
    );
    let mut acc = base.account();
    acc.data.truncate(1);
    assert_custom(&fx.resize_case(10, acc).run(&m()), UNSUPPORTED_VERSION);
}

#[test]
fn unsafe_upload_header_length_boundary_resize() {
    // The header is cast from the first 68 bytes of an account that exists:
    // 67 bytes are refused, 68 and 69 are read.
    let fx = UploadFx::new();
    for (len, ok) in [(67usize, false), (68, true), (69, true), (70, true)] {
        let mut acc = upload_of_len(&fx, HEADER).account_with(rent(len.max(HEADER)));
        acc.data.resize(len, 0);
        let res = fx.resize_case(0, acc).run(&m());
        if ok {
            assert_ok(&res);
            assert_eq!(acct(&res, &fx.address()).data.len(), HEADER, "len {len}");
        } else {
            assert_custom(&res, INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn resize_treats_an_upload_of_another_program_as_an_address_in_use() {
    let fx = UploadFx::new();
    let mut acc = upload_of_len(&fx, 400).account();
    acc.owner = unique();
    assert_err(
        &fx.resize_case(10, acc).run(&m()),
        InstructionError::AccountAlreadyInitialized,
    );
}

#[test]
fn resize_with_malformed_arguments_fails() {
    let fx = UploadFx::new();
    let good = fx.create_case(100);
    let mut trailing = good.ix.data.clone();
    trailing.push(0);
    for data in [
        vec![12u8],
        vec![12u8, 1, 0, 0],
        trailing,
        vec![12u8, 0, 0, 0, 0, 0, 0],
    ] {
        let case = fx.create_case(100).data(data);
        assert_err(&case.run(&m()), InstructionError::InvalidInstructionData);
    }
}

#[test]
fn resize_with_too_few_accounts_fails() {
    let fx = UploadFx::new();
    let mut case = fx.create_case(10);
    case.ix.accounts.pop();
    assert_err(&case.run(&m()), not_enough_account_keys());
    case.ix.accounts.truncate(2);
    assert_err(&case.run(&m()), not_enough_account_keys());
    case.ix.accounts.clear();
    assert_err(&case.run(&m()), not_enough_account_keys());
}

#[test]
fn a_refused_resize_changes_nothing() {
    let fx = UploadFx::new();
    let case = fx.create_case(10).put(2, unique(), wallet(0));
    let res = case.run(&m());
    assert_err(&res, InstructionError::InvalidSeeds);
    for (addr, before) in &case.accounts {
        assert_eq!(res.get_account(addr).unwrap(), before, "{addr}");
    }
}

// ===========================================================================
// write_proof_upload
// ===========================================================================

#[test]
fn write_copies_the_chunk_to_the_offset_and_touches_nothing_else() {
    let fx = UploadFx::new();
    let old = fx.state(pattern(1_000, 5));
    for (offset, len) in [
        (0usize, 1usize),
        (0, 1_000),
        (1, 998),
        (500, 100),
        (999, 1),
        (400, 0),
    ] {
        let chunk = pattern(len, 77);
        let res = fx
            .write_case(offset as u32, &chunk, old.account())
            .run(&m());
        assert_ok(&res);
        let a = acct(&res, &fx.address());
        let mut expected = old.clone();
        expected.proof[offset..offset + len].copy_from_slice(&chunk);
        assert_eq!(a.data, expected.bytes(), "offset {offset} len {len}");
        // The header is untouched, the size and the lamports too.
        assert_eq!(a.lamports, old.account().lamports);
        assert_eq!(a.owner, program_id());
        // The solver only signs: nothing moves.
        assert_eq!(lamports_of(&res, &fx.solver), 1_000_000);
    }
}

#[test]
fn write_fails_out_of_bounds_at_the_exact_boundary() {
    let fx = UploadFx::new();
    let length = 1_000usize;
    let old = fx.state(pattern(length, 5));
    // (offset, chunk length, fits)
    for (offset, len, fits) in [
        (0u32, length, true),
        (0, length + 1, false),
        (1, length, false),
        (1, length - 1, true),
        (length as u32 - 1, 1, true),
        (length as u32 - 1, 2, false),
        (length as u32, 0, true),
        (length as u32, 1, false),
        (length as u32 + 1, 0, false),
        (u32::MAX, 0, false),
        (u32::MAX, 1, false),
        (u32::MAX - 1, 2, false),
        (u32::MAX - 999, 1_000, false),
        (0x8000_0000, 1, false),
    ] {
        let chunk = pattern(len, 9);
        let res = fx.write_case(offset, &chunk, old.account()).run(&m());
        if fits {
            assert_ok(&res);
        } else {
            assert_custom(&res, UPLOAD_OUT_OF_BOUNDS);
        }
    }
}

#[test]
fn write_is_bounded_by_the_length_of_the_proof_and_not_by_the_account_it_was_made_in() {
    // An upload that was cut: the bytes after the cut are out of bounds even
    // though the account was once longer. An upload with only the header takes
    // the empty chunk at offset 0 and nothing else.
    let fx = UploadFx::new();
    let empty = fx.state(vec![]);
    assert_ok(&fx.write_case(0, &[], empty.account()).run(&m()));
    assert_custom(
        &fx.write_case(0, &[1], empty.account()).run(&m()),
        UPLOAD_OUT_OF_BOUNDS,
    );
    assert_custom(
        &fx.write_case(1, &[], empty.account()).run(&m()),
        UPLOAD_OUT_OF_BOUNDS,
    );
}

#[test]
fn write_in_any_order_and_more_than_once_gives_the_last_bytes_at_each_place() {
    let fx = UploadFx::new();
    let proof = pattern(600, 21);
    let mut account = fx.state(vec![0; 600]).account();
    // Out of order: the last third, the first third, the middle.
    for (start, end) in [(400usize, 600usize), (0, 200), (200, 400)] {
        let res = fx
            .write_case(start as u32, &proof[start..end], account.clone())
            .run(&m());
        assert_ok(&res);
        account = acct(&res, &fx.address()).clone();
    }
    assert_eq!(UploadState::parse(&account.data).proof, proof);
    // The same place twice: the later chunk wins. An overlapping one too.
    let second = pattern(100, 99);
    let res = fx.write_case(250, &second, account.clone()).run(&m());
    assert_ok(&res);
    account = acct(&res, &fx.address()).clone();
    let third = pattern(100, 55);
    let res = fx.write_case(300, &third, account.clone()).run(&m());
    assert_ok(&res);
    let mut expected = proof.clone();
    expected[250..350].copy_from_slice(&second);
    expected[300..400].copy_from_slice(&third);
    assert_eq!(
        UploadState::parse(&acct(&res, &fx.address()).data).proof,
        expected
    );
}

#[test]
fn write_does_not_change_the_header() {
    // A chunk at offset 0 lands after the header, never on it.
    let fx = UploadFx::new();
    let old = fx.state(vec![0; 100]);
    let chunk = vec![0xEE; 100];
    let res = fx.write_case(0, &chunk, old.account()).run(&m());
    assert_ok(&res);
    let a = acct(&res, &fx.address());
    assert_eq!(&a.data[..HEADER], &old.bytes()[..HEADER]);
    assert_eq!(&a.data[HEADER..], chunk.as_slice());
}

#[test]
fn write_without_the_solver_signature_fails() {
    let fx = UploadFx::new();
    let case = fx
        .write_case(0, &[1], fx.state(vec![0; 10]).account())
        .signer(0, false);
    assert_err(&case.run(&m()), InstructionError::MissingRequiredSignature);
}

#[test]
fn write_with_a_read_only_upload_fails() {
    let fx = UploadFx::new();
    let case = fx
        .write_case(0, &[1], fx.state(vec![0; 10]).account())
        .writable(1, false);
    assert_custom(&case.run(&m()), ACCOUNT_NOT_WRITABLE);
}

#[test]
fn write_does_not_need_the_solver_to_be_writable_or_to_hold_lamports() {
    let fx = UploadFx::new();
    let mut case = fx.write_case(0, &[1, 2], fx.state(vec![0; 10]).account());
    assert!(
        !case.ix.accounts[0].is_writable,
        "the spec's flags: solver (s)"
    );
    case.account_mut(&fx.solver).lamports = 0;
    assert_ok(&case.run(&m()));
}

#[test]
fn write_into_another_solvers_upload_fails_with_invalid_seeds() {
    // Spec 6, row 44. The upload exists at its own address and holds its own
    // solver; the signer is someone else.
    let fx = UploadFx::new();
    let victim = unique();
    let theirs = UploadState::new(&fx.bounty, &victim, vec![0; 100]);
    let case = Case::new(
        write_ix(&fx.solver, &theirs.address(), 0, &[1]),
        vec![(fx.solver, wallet(1_000_000)), theirs.keyed()],
    );
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
    // The same with the victim's upload carrying the attacker as its stored
    // solver: the address is derived from the signer, and the victim's address
    // is not the attacker's.
    let mut forged = theirs.account();
    forged.data[36..68].copy_from_slice(fx.solver.as_ref());
    let case = Case::new(
        write_ix(&fx.solver, &theirs.address(), 0, &[1]),
        vec![(fx.solver, wallet(1_000_000)), (theirs.address(), forged)],
    );
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
}

#[test]
fn write_with_the_upload_at_another_address_fails_with_invalid_seeds() {
    // An exact copy of the right upload at a fresh address.
    let fx = UploadFx::new();
    let old = fx.state(vec![0; 100]);
    let case = fx
        .write_case(0, &[1], old.account())
        .put(1, unique(), old.account());
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
}

#[test]
fn write_derives_the_address_from_what_the_upload_stores_and_the_signer() {
    let fx = UploadFx::new();
    // The bounty stored in the upload is not the one its address was made for.
    let mut acc = fx.state(vec![0; 100]).account();
    acc.data[4..36].copy_from_slice(unique().as_ref());
    assert_err(
        &fx.write_case(0, &[1], acc).run(&m()),
        InstructionError::InvalidSeeds,
    );
    // The bump stored is not canonical: never trusted from the account.
    let (_, bump) = upload_pda(&fx.bounty, &fx.solver);
    for other in [bump.wrapping_add(1), bump.wrapping_sub(1), 0, 255] {
        if other == bump {
            continue;
        }
        let mut acc = fx.state(vec![0; 100]).account();
        acc.data[2] = other;
        assert_err(
            &fx.write_case(0, &[1], acc).run(&m()),
            InstructionError::InvalidSeeds,
        );
    }
}

#[test]
fn write_with_a_wrong_owner_type_version_or_size_fails() {
    let fx = UploadFx::new();
    let base = fx.state(vec![7; 100]);
    let mk = |f: &dyn Fn(&mut Account)| {
        let mut acc = base.account();
        f(&mut acc);
        fx.write_case(0, &[1], acc)
    };
    assert_err(
        &mk(&|a| a.owner = unique()).run(&m()),
        InstructionError::InvalidAccountOwner,
    );
    assert_err(
        &mk(&|a| a.owner = system_program()).run(&m()),
        InstructionError::InvalidAccountOwner,
    );
    // Not there at all.
    let case = fx.write_case(0, &[1], wallet(0));
    assert_err(&case.run(&m()), InstructionError::InvalidAccountOwner);
    for d in [1u8, 2, 3, 0, 5, 255] {
        assert_err(
            &mk(&|a| a.data[0] = d).run(&m()),
            InstructionError::InvalidAccountData,
        );
    }
    for v in [0u8, 2, 255] {
        assert_custom(&mk(&|a| a.data[1] = v).run(&m()), UNSUPPORTED_VERSION);
    }
    for len in [2usize, 36, 67] {
        assert_custom(
            &mk(&|a| a.data.truncate(len)).run(&m()),
            INVALID_ACCOUNT_SIZE,
        );
    }
    assert_err(
        &mk(&|a| a.data.clear()).run(&m()),
        InstructionError::InvalidAccountData,
    );
}

#[test]
fn unsafe_upload_header_length_boundary_write() {
    // 67 bytes are refused; 68 holds an empty proof; 69 holds one byte.
    let fx = UploadFx::new();
    let mk = |len: usize, chunk: &[u8]| {
        let mut acc = fx.state(vec![0; 100]).account();
        acc.data.truncate(len);
        fx.write_case(0, chunk, acc)
    };
    assert_custom(&mk(67, &[]).run(&m()), INVALID_ACCOUNT_SIZE);
    assert_ok(&mk(68, &[]).run(&m()));
    assert_custom(&mk(68, &[1]).run(&m()), UPLOAD_OUT_OF_BOUNDS);
    assert_ok(&mk(69, &[1]).run(&m()));
    assert_custom(&mk(69, &[1, 2]).run(&m()), UPLOAD_OUT_OF_BOUNDS);
}

#[test]
fn write_with_malformed_arguments_fails() {
    let fx = UploadFx::new();
    let acc = || fx.state(vec![0; 100]).account();
    let good = fx.write_case(0, &[1, 2, 3], acc()).ix.data;
    let mut trailing = good.clone();
    trailing.push(0);
    let mut short = good.clone();
    short.pop(); // the prefix promises 3 bytes
    let mut huge_prefix = good.clone();
    huge_prefix[5..9].copy_from_slice(&u32::MAX.to_le_bytes());
    for data in [
        trailing,
        short,
        huge_prefix,
        vec![13u8],
        vec![13u8, 0, 0, 0],
        vec![13u8, 0, 0, 0, 0],
        vec![13u8, 0, 0, 0, 0, 0, 0, 0],
    ] {
        let case = fx.write_case(0, &[1, 2, 3], acc()).data(data);
        assert_err(&case.run(&m()), InstructionError::InvalidInstructionData);
    }
}

#[test]
fn write_with_too_few_accounts_fails() {
    let fx = UploadFx::new();
    let mut case = fx.write_case(0, &[1], fx.state(vec![0; 10]).account());
    case.ix.accounts.pop();
    assert_err(&case.run(&m()), not_enough_account_keys());
    case.ix.accounts.clear();
    assert_err(&case.run(&m()), not_enough_account_keys());
}

#[test]
fn write_of_the_largest_chunk_a_transaction_holds_lands_whole() {
    let fx = UploadFx::new();
    let chunk_len = max_chunk(false, false);
    let chunk = pattern(chunk_len, 13);
    let res = fx
        .write_case(0, &chunk, fx.state(vec![0; chunk_len]).account())
        .run(&m());
    assert_ok(&res);
    assert_eq!(
        UploadState::parse(data_of(&res, &fx.address())).proof,
        chunk
    );
}

// ===========================================================================
// close_proof_upload
// ===========================================================================

#[test]
fn close_returns_every_lamport_to_the_solver_and_closes_the_account() {
    let fx = UploadFx::new();
    for (len, held) in [
        (0usize, rent(HEADER)),
        (5_000, rent(HEADER + 5_000)),
        (100, rent(60_000)),
    ] {
        let old = fx.state(pattern(len, 2));
        let res = fx.close_case(old.account_with(held)).run(&m());
        assert_ok(&res);
        assert_closed(&res, &fx.address());
        // The solver held 1,000,000; the deposit and any surplus come back.
        assert_eq!(lamports_of(&res, &fx.solver), 1_000_000 + held, "len {len}");
    }
}

#[test]
fn close_works_at_any_time_and_without_a_bounty() {
    // The upload reads no Bounty (spec 15.10): not the clock either.
    let fx = UploadFx::new();
    let old = fx.state(pattern(300, 2));
    for t in [
        i64::MIN,
        0,
        NOW,
        RD,
        RD + 1,
        NOW + MAX_SCHEDULE + 1,
        i64::MAX,
    ] {
        let res = fx.close_case(old.account()).run(&mollusk_up(t));
        assert_ok(&res);
        assert_closed(&res, &fx.address());
    }
}

#[test]
fn close_without_the_solver_signature_fails() {
    let fx = UploadFx::new();
    let case = fx
        .close_case(fx.state(vec![0; 10]).account())
        .signer(0, false);
    assert_err(&case.run(&m()), InstructionError::MissingRequiredSignature);
}

#[test]
fn close_with_a_read_only_solver_or_upload_fails() {
    let fx = UploadFx::new();
    for idx in [0usize, 1] {
        let case = fx
            .close_case(fx.state(vec![0; 10]).account())
            .writable(idx, false);
        assert_custom(&case.run(&m()), ACCOUNT_NOT_WRITABLE);
    }
}

#[test]
fn close_of_another_solvers_upload_fails_with_invalid_seeds() {
    // Spec 6, row 44.
    let fx = UploadFx::new();
    let victim = unique();
    let theirs = UploadState::new(&fx.bounty, &victim, pattern(500, 3));
    let case = Case::new(
        close_upload_ix(&fx.solver, &theirs.address()),
        vec![(fx.solver, wallet(1_000_000)), theirs.keyed()],
    );
    let res = case.run(&m());
    assert_err(&res, InstructionError::InvalidSeeds);
    // The victim's upload and the attacker's balance are as they were.
    assert_eq!(acct(&res, &theirs.address()), &theirs.account());
    assert_eq!(lamports_of(&res, &fx.solver), 1_000_000);
}

#[test]
fn close_with_the_upload_at_another_address_fails_with_invalid_seeds() {
    let fx = UploadFx::new();
    let old = fx.state(vec![0; 100]);
    let case = fx.close_case(old.account()).put(1, unique(), old.account());
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
    // Stored bounty or bump that do not belong to the address.
    let mut acc = old.account();
    acc.data[4..36].copy_from_slice(unique().as_ref());
    assert_err(
        &fx.close_case(acc).run(&m()),
        InstructionError::InvalidSeeds,
    );
    let (_, bump) = upload_pda(&fx.bounty, &fx.solver);
    let mut acc = old.account();
    acc.data[2] = bump.wrapping_add(1);
    assert_err(
        &fx.close_case(acc).run(&m()),
        InstructionError::InvalidSeeds,
    );
}

#[test]
fn close_with_a_wrong_owner_type_version_size_or_nothing_fails() {
    let fx = UploadFx::new();
    let base = fx.state(vec![7; 100]);
    let mk = |f: &dyn Fn(&mut Account)| {
        let mut acc = base.account();
        f(&mut acc);
        fx.close_case(acc)
    };
    assert_err(
        &mk(&|a| a.owner = unique()).run(&m()),
        InstructionError::InvalidAccountOwner,
    );
    assert_err(
        &fx.close_case(wallet(0)).run(&m()),
        InstructionError::InvalidAccountOwner,
    );
    for d in [1u8, 2, 3, 0, 5] {
        assert_err(
            &mk(&|a| a.data[0] = d).run(&m()),
            InstructionError::InvalidAccountData,
        );
    }
    for v in [0u8, 2, 255] {
        assert_custom(&mk(&|a| a.data[1] = v).run(&m()), UNSUPPORTED_VERSION);
    }
    for len in [2usize, 36, 67] {
        assert_custom(
            &mk(&|a| a.data.truncate(len)).run(&m()),
            INVALID_ACCOUNT_SIZE,
        );
    }
}

#[test]
fn unsafe_upload_header_length_boundary_close() {
    let fx = UploadFx::new();
    for (len, ok) in [(67usize, false), (68, true), (69, true)] {
        let mut acc = fx.state(vec![0; 100]).account();
        acc.data.truncate(len);
        let res = fx.close_case(acc).run(&m());
        if ok {
            assert_ok(&res);
            assert_closed(&res, &fx.address());
        } else {
            assert_custom(&res, INVALID_ACCOUNT_SIZE);
        }
    }
}

#[test]
fn close_with_arguments_fails() {
    let fx = UploadFx::new();
    for data in [vec![14u8, 0], vec![14u8, 0, 0, 0, 0]] {
        let case = fx.close_case(fx.state(vec![0; 10]).account()).data(data);
        assert_err(&case.run(&m()), InstructionError::InvalidInstructionData);
    }
}

#[test]
fn close_with_too_few_accounts_fails() {
    let fx = UploadFx::new();
    let mut case = fx.close_case(fx.state(vec![0; 10]).account());
    case.ix.accounts.pop();
    assert_err(&case.run(&m()), not_enough_account_keys());
    case.ix.accounts.clear();
    assert_err(&case.run(&m()), not_enough_account_keys());
}

#[test]
fn close_then_resize_in_one_sequence_opens_a_fresh_zero_upload() {
    // "It can be opened again in the same transaction" (15.10): nothing of the
    // closed upload comes back.
    let fx = UploadFx::new();
    let old = fx.state(pattern(2_000, 4));
    let mut case = fx.close_case(old.account());
    case.account_mut(&fx.solver).lamports = 100_000_000;
    let reopen = resize_ix(&fx.solver, &fx.bounty, &fx.address(), 3_000);
    let mut accounts = case.accounts.clone();
    accounts.push((fx.bounty, wallet(0)));
    let res = m().process_instruction_chain(&[case.ix.clone(), reopen], &accounts);
    assert_ok(&res);
    let a = acct(&res, &fx.address());
    assert_eq!(a.owner, program_id());
    assert_eq!(a.data.len(), HEADER + 3_000);
    let parsed = UploadState::parse(&a.data);
    assert!(
        parsed.proof.iter().all(|b| *b == 0),
        "a fresh, zeroed proof"
    );
    assert_eq!(parsed.solver, fx.solver);
    assert_eq!(a.lamports, rent(HEADER + 3_000));
}

// ===========================================================================
// submit_uploaded_proof_sol
// ===========================================================================

fn sol_fx() -> ProofFx {
    ProofFx::new(2)
}

/// A bounty of the STARK scheme whose solver is the fixtures' wallet.
fn stark_fx() -> ProofFx {
    let mut fx = ProofFx::new(2);
    fx.bounty.scheme = STARK_SCHEME;
    fx
}

fn sol_fails(case: &Case, t: i64, code: u32) {
    assert_eq!(
        case.run(&mollusk_up(t)).raw_result,
        Err(custom(code)),
        "at {t}"
    );
}

#[test]
fn submit_uploaded_proof_sol_pays_the_prize_writes_the_record_and_counts_the_win() {
    let fx = sol_fx();
    let upload = fx.upload(&fx.proof());
    let res = fx.submit_uploaded_case(upload.account()).run(&m());
    assert_ok(&res);
    let (winners_len, claimed, commit_count, winners_zero) =
        counters(data_of(&res, &fx.bounty.address()));
    assert_eq!(
        (winners_len, claimed, commit_count, winners_zero),
        (1, 1, 0, true)
    );
    assert_eq!(
        WinnerState::parse(data_of(&res, &fx.record_address())),
        fx.winner()
    );
    assert_eq!(lamports_of(&res, &fx.record_address()), rent(WINNER_LEN));
    assert_eq!(
        lamports_of(&res, &fx.bounty.address()),
        rent(BOUNTY_LEN) + PRIZE
    );
    assert_eq!(
        lamports_of(&res, &fx.solver),
        100_000_000 + PRIZE - rent(WINNER_LEN)
    );
}

#[test]
fn submit_uploaded_proof_sol_changes_nothing_in_the_upload() {
    let fx = sol_fx();
    let upload = fx
        .upload(&fx.proof())
        .account_with(rent(HEADER + PROOF_LEN) + 12_345);
    let res = fx.submit_uploaded_case(upload.clone()).run(&m());
    assert_ok(&res);
    assert_eq!(acct(&res, &fx.upload_address()), &upload);
}

#[test]
fn submit_uploaded_proof_sol_gives_the_same_result_as_submit_proof_sol() {
    // Where the bytes come from does not change what the verifier checks and
    // what is paid: the two families leave the same accounts.
    let fx = sol_fx();
    let by_argument = fx.submit_case(&fx.proof()).run(&m());
    let by_upload = fx
        .submit_uploaded_case(fx.upload(&fx.proof()).account())
        .run(&m());
    assert_ok(&by_argument);
    assert_ok(&by_upload);
    for addr in [fx.solver, fx.bounty.address(), fx.record_address()] {
        assert_eq!(acct(&by_argument, &addr), acct(&by_upload, &addr), "{addr}");
    }
}

#[test]
fn submit_uploaded_proof_sol_works_for_every_groth16_board_size() {
    for box_side in [2u8, 3, 4] {
        let fx = ProofFx::new(2).with_box(box_side);
        let upload = fx.upload(&fx.proof());
        assert_ok(&fx.submit_uploaded_case(upload.account()).run(&m()));
    }
}

#[test]
fn submit_uploaded_proof_sol_takes_the_last_free_slot_and_tolerates_lamports_at_the_record() {
    let mut fx = sol_fx();
    fx.bounty = fx.bounty.clone().with_winners(1);
    let upload = fx.upload(&fx.proof()).account();
    let mut case = fx.submit_uploaded_case_with(
        upload.clone(),
        Account {
            lamports: 1,
            ..wallet(0)
        },
    );
    case.account_mut(&fx.bounty.address()).lamports = rent(BOUNTY_LEN) + PRIZE;
    let res = case.run(&m());
    assert_ok(&res);
    assert_eq!(lamports_of(&res, &fx.record_address()), rent(WINNER_LEN));
    assert_eq!(counters(data_of(&res, &fx.bounty.address())).0, 2);
}

#[test]
fn submit_uploaded_proof_sol_overwrites_the_record_of_an_earlier_instance() {
    let fx = sol_fx();
    let mut old = fx.winner();
    old.bounty_created_slot = CREATED_SLOT - 1;
    let res = fx
        .submit_uploaded_case_with(fx.upload(&fx.proof()).account(), old.account())
        .run(&m());
    assert_ok(&res);
    assert_eq!(
        WinnerState::parse(data_of(&res, &fx.record_address())),
        fx.winner()
    );
}

// --- the checks of submit_proof_*, through the upload -----------------------

#[test]
fn submit_uploaded_proof_sol_on_a_bounty_of_another_asset_or_mode_fails() {
    let mut fx = sol_fx();
    fx.bounty.asset = 1;
    sol_fails(
        &fx.submit_uploaded_case(fx.upload(&fx.proof()).account()),
        T,
        WRONG_ASSET,
    );
    for mode in [0u8, 2, 255] {
        let mut fx = sol_fx();
        fx.bounty.mode = mode;
        sol_fails(
            &fx.submit_uploaded_case(fx.upload(&fx.proof()).account()),
            T,
            UNSUPPORTED_MODE,
        );
    }
}

#[test]
fn submit_uploaded_proof_sol_from_the_expiry_after_the_refund_or_when_full_fails() {
    let fx = sol_fx();
    let case = || fx.submit_uploaded_case(fx.upload(&fx.proof()).account());
    sol_fails(&case(), RD, BOUNTY_EXPIRED);
    assert_ok(&case().run(&mollusk_up(RD - 1)));
    let mut refunded = sol_fx();
    refunded.bounty.refunded = 1;
    sol_fails(
        &refunded.submit_uploaded_case(refunded.upload(&refunded.proof()).account()),
        T,
        BOUNTY_EXPIRED,
    );
    let mut full = sol_fx();
    full.bounty = full.bounty.clone().with_winners(2);
    sol_fails(
        &full.submit_uploaded_case(full.upload(&full.proof()).account()),
        T,
        BOUNTY_FULL,
    );
}

#[test]
fn submit_uploaded_proof_sol_for_a_scheme_this_build_lacks_fails() {
    for scheme in [0u16, 6, 0x0100, u16::MAX] {
        let mut fx = sol_fx();
        fx.bounty.scheme = scheme;
        sol_fails(
            &fx.submit_uploaded_case(fx.upload(&fx.proof()).account()),
            T,
            UNSUPPORTED_SCHEME,
        );
    }
    // The STARK scheme has a key for the 4x4 board only.
    for box_side in [3u8, 4] {
        let mut fx = ProofFx::new(2).with_box(box_side);
        fx.bounty.scheme = STARK_SCHEME;
        sol_fails(
            &fx.submit_uploaded_case(fx.upload(&junk_proof()).account()),
            T,
            UNSUPPORTED_SCHEME,
        );
    }
}

#[test]
fn submit_uploaded_proof_sol_from_a_wallet_that_already_won_fails() {
    let fx = sol_fx();
    let res = fx
        .submit_uploaded_case_with(fx.upload(&fx.proof()).account(), fx.winner().account())
        .run(&m());
    assert_custom(&res, ALREADY_WON);
}

// --- the upload check --------------------------------------------------------

/// A case whose upload is `upload` at the upload's address.
fn with_upload(fx: &ProofFx, upload: Account) -> Case {
    fx.submit_uploaded_case(upload)
}

#[test]
fn submit_uploaded_proof_sol_without_an_upload_fails() {
    let fx = sol_fx();
    // Nothing at the address: the upload must exist.
    assert_err(
        &with_upload(&fx, wallet(0)).run(&m()),
        InstructionError::InvalidAccountOwner,
    );
    // Lamports sitting there do not make an upload.
    assert_err(
        &with_upload(&fx, wallet(10_000_000)).run(&m()),
        InstructionError::InvalidAccountOwner,
    );
}

#[test]
fn submit_uploaded_proof_sol_with_an_upload_of_a_wrong_owner_type_version_or_size_fails() {
    let fx = sol_fx();
    let base = fx.upload(&fx.proof());
    let mk = |f: &dyn Fn(&mut Account)| {
        let mut acc = base.account();
        f(&mut acc);
        with_upload(&fx, acc)
    };
    assert_err(
        &mk(&|a| a.owner = unique()).run(&m()),
        InstructionError::InvalidAccountOwner,
    );
    assert_err(
        &mk(&|a| a.owner = system_program()).run(&m()),
        InstructionError::InvalidAccountOwner,
    );
    // A Bounty, a Submission and a WinnerRecord in the upload's place.
    for d in [1u8, 2, 3, 0, 5, 255] {
        assert_err(
            &mk(&|a| a.data[0] = d).run(&m()),
            InstructionError::InvalidAccountData,
        );
    }
    for v in [0u8, 2, 255] {
        assert_custom(&mk(&|a| a.data[1] = v).run(&m()), UNSUPPORTED_VERSION);
    }
    for len in [2usize, 36, 67] {
        assert_custom(
            &mk(&|a| a.data.truncate(len)).run(&m()),
            INVALID_ACCOUNT_SIZE,
        );
    }
}

#[test]
fn unsafe_upload_header_length_boundary_submit_uploaded() {
    // 67 bytes are refused as a header; 68 is a header with an empty proof,
    // which the verifier refuses for its length; 69 likewise.
    let fx = sol_fx();
    let mut header_only = fx.upload(&[]).account();
    header_only.data.truncate(67);
    assert_custom(
        &with_upload(&fx, header_only).run(&m()),
        INVALID_ACCOUNT_SIZE,
    );
    let empty = fx.upload(&[]).account();
    assert_custom(&with_upload(&fx, empty).run(&m()), INVALID_PROOF_LENGTH);
    let one = fx.upload(&[7]).account();
    assert_custom(&with_upload(&fx, one).run(&m()), INVALID_PROOF_LENGTH);
}

#[test]
fn submit_uploaded_proof_sol_with_the_upload_of_another_solver_fails_with_invalid_seeds() {
    // Spec 6, row 44: the upload of another wallet, at its own address.
    let fx = sol_fx();
    let other = unique();
    let theirs = UploadState::new(&fx.bounty.address(), &other, fx.proof().to_vec());
    let case = with_upload(&fx, wallet(0)).put(3, theirs.address(), theirs.account());
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
    // The same bytes under the solver's own fields, at the other's address.
    let forged = UploadState::new(&fx.bounty.address(), &fx.solver, fx.proof().to_vec());
    let case = with_upload(&fx, wallet(0)).put(3, theirs.address(), forged.account());
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
}

#[test]
fn submit_uploaded_proof_sol_with_an_upload_for_another_bounty_fails_with_invalid_seeds() {
    let fx = sol_fx();
    let elsewhere = UploadState::new(&unique(), &fx.solver, fx.proof().to_vec());
    let case = with_upload(&fx, wallet(0)).put(3, elsewhere.address(), elsewhere.account());
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
    // An exact copy of the right upload at a fresh address.
    let right = fx.upload(&fx.proof());
    let case = with_upload(&fx, wallet(0)).put(3, unique(), right.account());
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
}

#[test]
fn submit_uploaded_proof_sol_derives_the_upload_address_with_the_stored_bump() {
    let fx = sol_fx();
    let (_, bump) = upload_pda(&fx.bounty.address(), &fx.solver);
    for other in [bump.wrapping_add(1), bump.wrapping_sub(1)] {
        let mut acc = fx.upload(&fx.proof()).account();
        acc.data[2] = other;
        assert_err(
            &with_upload(&fx, acc).run(&m()),
            InstructionError::InvalidSeeds,
        );
    }
}

#[test]
fn submit_uploaded_proof_sol_does_not_read_the_bounty_and_solver_fields_of_the_upload() {
    // The address is checked against (the bounty account, the signer); the
    // fields stored in the upload are not what the proof is bound to. An upload
    // whose `solver` field names someone else, at the right address, is still
    // the solver's: only the PDA decides (5.3: "never taken from the fields").
    let fx = sol_fx();
    let (_, bump) = upload_pda(&fx.bounty.address(), &fx.solver);
    let mut acc = fx.upload(&fx.proof()).account();
    acc.data[36..68].copy_from_slice(unique().as_ref());
    // The address derived from the stored bump and the bounty of the call is the
    // upload's address; the stored solver does not enter it.
    assert_eq!(acc.data[2], bump);
    assert_ok(&with_upload(&fx, acc).run(&m()));
}

#[test]
fn submit_uploaded_proof_sol_with_a_proof_of_the_wrong_length_fails() {
    let fx = sol_fx();
    let good = fx.proof().to_vec();
    let mut long = good.clone();
    long.push(0);
    for proof in [
        vec![],
        good[..191].to_vec(),
        long,
        vec![0; 384],
        good[..96].to_vec(),
    ] {
        assert_ne!(proof.len(), PROOF_LEN);
        let res = with_upload(&fx, fx.upload(&proof).account()).run(&m());
        assert_custom(&res, INVALID_PROOF_LENGTH);
    }
}

#[test]
fn submit_uploaded_proof_sol_with_a_proof_for_another_wallet_or_other_givens_fails() {
    let fx = sol_fx();
    // Row 33: the proof of another wallet, read from the chain, in the solver's own upload.
    let other_wallet = Address::from([0x43; 32]);
    let copied = valid_proof(2, &other_wallet);
    assert_custom(
        &with_upload(&fx, fx.upload(&copied).account()).run(&m()),
        INVALID_PROOF,
    );
    // Row 34: a proof made for other givens.
    let other_givens = givens_without(2, 1);
    let proof = make_proof(2, &other_givens, &solution(2), &fx.solver);
    assert_custom(
        &with_upload(&fx, fx.upload(&proof).account()).run(&m()),
        INVALID_PROOF,
    );
}

#[test]
fn submit_uploaded_proof_sol_verifies_the_bytes_in_the_upload_not_an_argument() {
    // The instruction carries no proof: a junk upload fails in the verifier,
    // with the verifier's error, after every other check passed.
    let fx = sol_fx();
    let res = with_upload(&fx, fx.upload(&junk_proof()).account()).run(&m());
    assert_custom(&res, INVALID_PROOF_POINT);
}

// --- order ---------------------------------------------------------------------

#[test]
fn submit_uploaded_proof_sol_checks_the_upload_after_every_other_check_and_before_the_proof() {
    // Each case violates an earlier check and the upload check at once (no
    // upload at all): the earlier check's error comes back.
    let absent = || wallet(0);
    let build = |f: &dyn Fn(&mut ProofFx)| {
        let mut fx = sol_fx();
        f(&mut fx);
        fx
    };
    let mut cases: Vec<(&str, Case, i64, u32)> = vec![];
    let fx = build(&|fx| {
        fx.bounty.asset = 1;
        fx.bounty.mode = 0;
    });
    cases.push(("asset", fx.submit_uploaded_case(absent()), T, WRONG_ASSET));
    let fx = build(&|fx| fx.bounty.mode = 0);
    cases.push((
        "mode",
        fx.submit_uploaded_case(absent()),
        T,
        UNSUPPORTED_MODE,
    ));
    let fx = build(&|_| {});
    cases.push((
        "expiry",
        fx.submit_uploaded_case(absent()),
        RD,
        BOUNTY_EXPIRED,
    ));
    let fx = build(&|fx| fx.bounty = fx.bounty.clone().with_winners(2));
    cases.push(("full", fx.submit_uploaded_case(absent()), T, BOUNTY_FULL));
    let fx = build(&|fx| fx.bounty.scheme = 0);
    cases.push((
        "scheme",
        fx.submit_uploaded_case(absent()),
        T,
        UNSUPPORTED_SCHEME,
    ));
    let fx = build(&|_| {});
    cases.push((
        "record",
        fx.submit_uploaded_case_with(absent(), fx.winner().account()),
        T,
        ALREADY_WON,
    ));
    for (what, case, t, code) in cases {
        sol_fails(&case, t, code);
        eprintln!("order: {what} before the upload check");
    }
    // With all of those passed, the upload check comes before the verifier: a
    // junk proof in no upload is the upload's error, not the verifier's.
    let fx = sol_fx();
    assert_err(
        &fx.submit_uploaded_case(absent()).run(&m()),
        InstructionError::InvalidAccountOwner,
    );
    // And a valid upload with junk reaches the verifier.
    assert_custom(
        &fx.submit_uploaded_case(fx.upload(&junk_proof()).account())
            .run(&m()),
        INVALID_PROOF_POINT,
    );
}

#[test]
fn a_refused_submit_uploaded_proof_sol_changes_nothing() {
    let fx = sol_fx();
    for upload in [wallet(0), fx.upload(&junk_proof()).account()] {
        let case = fx.submit_uploaded_case(upload);
        let res = case.run(&m());
        assert!(res.raw_result.is_err());
        for (addr, before) in &case.accounts {
            assert_eq!(res.get_account(addr).unwrap(), before, "{addr}");
        }
    }
}

// --- accounts and data -------------------------------------------------------

#[test]
fn submit_uploaded_proof_sol_without_the_solver_signature_fails() {
    let fx = sol_fx();
    let case = fx
        .submit_uploaded_case(fx.upload(&fx.proof()).account())
        .signer(0, false);
    assert_err(&case.run(&m()), InstructionError::MissingRequiredSignature);
}

#[test]
fn submit_uploaded_proof_sol_with_a_read_only_account_fails() {
    let fx = sol_fx();
    for idx in [0usize, 1, 2] {
        let case = fx
            .submit_uploaded_case(fx.upload(&fx.proof()).account())
            .writable(idx, false);
        assert_custom(&case.run(&m()), ACCOUNT_NOT_WRITABLE);
    }
}

#[test]
fn submit_uploaded_proof_sol_with_a_writable_upload_still_leaves_it_as_it_was() {
    // The spec gives the upload read-only; the program must not need more, and
    // must not change it when the flag is set.
    let fx = sol_fx();
    let upload = fx.upload(&fx.proof()).account();
    let case = fx.submit_uploaded_case(upload.clone()).writable(3, true);
    let res = case.run(&m());
    assert_ok(&res);
    assert_eq!(acct(&res, &fx.upload_address()), &upload);
}

#[test]
fn submit_uploaded_proof_sol_with_a_wrong_system_program_fails() {
    let fx = sol_fx();
    let case = fx
        .submit_uploaded_case(fx.upload(&fx.proof()).account())
        .put(4, unique(), wallet(1));
    assert_err(&case.run(&m()), InstructionError::IncorrectProgramId);
}

#[test]
fn submit_uploaded_proof_sol_with_too_few_accounts_fails() {
    let fx = sol_fx();
    let mut case = fx.submit_uploaded_case(fx.upload(&fx.proof()).account());
    // Four accounts are the list of submit_proof_sol: the upload is the fifth.
    case.ix.accounts.pop();
    assert_err(&case.run(&m()), not_enough_account_keys());
    case.ix.accounts.truncate(1);
    assert_err(&case.run(&m()), not_enough_account_keys());
    case.ix.accounts.clear();
    assert_err(&case.run(&m()), not_enough_account_keys());
}

#[test]
fn submit_uploaded_proof_sol_with_arguments_fails() {
    let fx = sol_fx();
    for data in [
        vec![15u8, 0],
        vec![15u8, 0, 0, 0, 0],
        proof_data(15, &fx.proof()),
    ] {
        let case = fx
            .submit_uploaded_case(fx.upload(&fx.proof()).account())
            .data(data);
        assert_err(&case.run(&m()), InstructionError::InvalidInstructionData);
    }
}

#[test]
fn submit_uploaded_proof_sol_with_the_upload_slot_holding_another_account_fails() {
    // The bounty in the upload's place: an account of the program of another
    // type. The winner record's address in its place: nothing there. The solver
    // in its place: not an account of the program.
    let fx = sol_fx();
    let case = fx
        .submit_uploaded_case(fx.upload(&fx.proof()).account())
        .put(3, fx.bounty.address(), fx.bounty.account());
    assert_err(&case.run(&m()), InstructionError::InvalidAccountData);
    let case = fx
        .submit_uploaded_case(fx.upload(&fx.proof()).account())
        .put(3, fx.record_address(), wallet(0));
    assert_err(&case.run(&m()), InstructionError::InvalidAccountOwner);
    let case = fx
        .submit_uploaded_case(fx.upload(&fx.proof()).account())
        .put(3, fx.solver, wallet(100_000_000));
    assert_err(&case.run(&m()), InstructionError::InvalidAccountOwner);
}

// ===========================================================================
// submit_uploaded_proof_token
// ===========================================================================

fn tok(kind: MintKind) -> ProofTokFx {
    ProofTokFx::new(kind, 2)
}

fn tok_fails(case: &Case, code: u32) {
    assert_eq!(case.run(&m()).raw_result, Err(custom(code)));
}

#[test]
fn submit_uploaded_proof_token_pays_the_prize_and_writes_the_record_for_every_accepted_mint() {
    for kind in ACCEPTED {
        let fx = tok(kind);
        let upload = fx.upload(&fx.proof());
        let case = fx.submit_uploaded_case(2 * TOKEN_PRIZE, upload.account());
        let dest = case.ix.accounts[6].pubkey;
        let res = case.run(&m());
        assert_ok(&res);
        assert_eq!(amount_of(acct(&res, &dest)), 5 + TOKEN_PRIZE, "{kind:?}");
        assert_eq!(
            amount_of(acct(&res, &fx.tok.vault)),
            TOKEN_PRIZE,
            "{kind:?}"
        );
        assert_eq!(
            WinnerState::parse(data_of(&res, &fx.record_address())),
            fx.winner()
        );
        let (winners_len, claimed, ..) = counters(data_of(&res, &fx.tok.bounty.address()));
        assert_eq!((winners_len, claimed), (1, 1), "{kind:?}");
        // The upload is as it was.
        assert_eq!(
            acct(&res, &fx.upload_address()),
            &upload.account(),
            "{kind:?}"
        );
        // Paid in tokens: the solver's lamports only pay the record.
        assert_eq!(
            lamports_of(&res, &fx.tok.solver),
            100_000_000 - rent(WINNER_LEN),
            "{kind:?}"
        );
    }
}

#[test]
fn submit_uploaded_proof_token_gives_the_same_result_as_submit_proof_token() {
    for kind in ACCEPTED {
        let fx = tok(kind);
        let dest = fx.tok.solver_ata(5);
        let by_argument = fx
            .submit_case_with(&fx.proof(), 2 * TOKEN_PRIZE, dest.clone(), wallet(0))
            .run(&m());
        let by_upload = fx
            .submit_uploaded_case_with(
                2 * TOKEN_PRIZE,
                dest.clone(),
                wallet(0),
                fx.upload(&fx.proof()).account(),
            )
            .run(&m());
        assert_ok(&by_argument);
        assert_ok(&by_upload);
        for addr in [
            fx.tok.solver,
            fx.tok.bounty.address(),
            fx.record_address(),
            fx.tok.vault,
            dest.0,
        ] {
            assert_eq!(
                acct(&by_argument, &addr),
                acct(&by_upload, &addr),
                "{kind:?} {addr}"
            );
        }
    }
}

#[test]
fn submit_uploaded_proof_token_pays_a_destination_that_is_not_the_associated_account() {
    let fx = tok(MintKind::Spl);
    let dest = (unique(), fx.tok.ta(&fx.tok.solver, 9));
    let case = fx.submit_uploaded_case_with(
        2 * TOKEN_PRIZE,
        dest,
        wallet(0),
        fx.upload(&fx.proof()).account(),
    );
    assert_ok(&case.run(&m()));
}

#[test]
fn submit_uploaded_proof_token_on_the_wrong_asset_mode_or_token_program_fails() {
    let fx = tok(MintKind::Spl);
    let up = || fx.upload(&fx.proof()).account();
    // A SOL bounty.
    let mut sol = tok(MintKind::Spl);
    sol.tok.bounty.asset = 0;
    tok_fails(
        &sol.submit_uploaded_case(2 * TOKEN_PRIZE, up()),
        WRONG_ASSET,
    );
    // The other token program.
    let mut other = tok(MintKind::Spl);
    other.tok.bounty.asset = 2;
    tok_fails(
        &other.submit_uploaded_case(2 * TOKEN_PRIZE, up()),
        WRONG_ASSET,
    );
    // A commit-reveal bounty.
    let mut commit = tok(MintKind::Spl);
    commit.tok.bounty.mode = 0;
    tok_fails(
        &commit.submit_uploaded_case(2 * TOKEN_PRIZE, up()),
        UNSUPPORTED_MODE,
    );
    // A token program that is neither.
    let mut case = fx.submit_uploaded_case(2 * TOKEN_PRIZE, up());
    let fake = unique();
    case = case.put(7, fake, wallet(1));
    tok_fails(&case, UNSUPPORTED_TOKEN_PROGRAM);
}

#[test]
fn submit_uploaded_proof_token_with_the_wrong_mint_vault_or_destination_fails() {
    let fx = tok(MintKind::Token2022);
    let up = || fx.upload(&fx.proof()).account();
    // The mint and the vault are the bounty's own.
    let case =
        fx.submit_uploaded_case(2 * TOKEN_PRIZE, up())
            .put(4, unique(), fx.tok.mint_acct().1);
    tok_fails(&case, MINT_MISMATCH);
    let case = fx.submit_uploaded_case(2 * TOKEN_PRIZE, up()).put(
        5,
        unique(),
        fx.tok.vault_acct(2 * TOKEN_PRIZE).1,
    );
    tok_fails(&case, VAULT_MISMATCH);
    // A destination whose authority is someone else.
    let dest = (unique(), fx.tok.ta(&unique(), 5));
    tok_fails(
        &fx.submit_uploaded_case_with(2 * TOKEN_PRIZE, dest, wallet(0), up()),
        DESTINATION_NOT_OWNED,
    );
    // The vault as the destination.
    let case = fx.submit_uploaded_case(2 * TOKEN_PRIZE, up()).put(
        6,
        fx.tok.vault,
        fx.tok.vault_acct(2 * TOKEN_PRIZE).1,
    );
    tok_fails(&case, DUPLICATE_ACCOUNTS);
}

#[test]
fn submit_uploaded_proof_token_checks_the_upload_after_the_token_accounts_and_before_the_proof() {
    let fx = tok(MintKind::Spl);
    let absent = || wallet(0);
    // Wrong mint, no upload: the mint's error.
    let case =
        fx.submit_uploaded_case(2 * TOKEN_PRIZE, absent())
            .put(4, unique(), fx.tok.mint_acct().1);
    tok_fails(&case, MINT_MISMATCH);
    let case = fx.submit_uploaded_case(2 * TOKEN_PRIZE, absent()).put(
        5,
        unique(),
        fx.tok.vault_acct(2 * TOKEN_PRIZE).1,
    );
    tok_fails(&case, VAULT_MISMATCH);
    let dest = (unique(), fx.tok.ta(&unique(), 5));
    tok_fails(
        &fx.submit_uploaded_case_with(2 * TOKEN_PRIZE, dest, wallet(0), absent()),
        DESTINATION_NOT_OWNED,
    );
    // Everything else right, no upload: the upload's error, not the verifier's.
    let res = fx.submit_uploaded_case(2 * TOKEN_PRIZE, absent()).run(&m());
    assert_err(&res, InstructionError::InvalidAccountOwner);
    // And with a junk upload, the verifier's.
    let res = fx
        .submit_uploaded_case(2 * TOKEN_PRIZE, fx.upload(&junk_proof()).account())
        .run(&m());
    assert_custom(&res, INVALID_PROOF_POINT);
    // An upload of another solver: the seeds.
    let theirs = UploadState::new(&fx.tok.bounty.address(), &unique(), fx.proof().to_vec());
    let case = fx.submit_uploaded_case(2 * TOKEN_PRIZE, absent()).put(
        3,
        theirs.address(),
        theirs.account(),
    );
    assert_err(&case.run(&m()), InstructionError::InvalidSeeds);
}

#[test]
fn submit_uploaded_proof_token_with_flags_and_lists_that_are_wrong_fails() {
    let fx = tok(MintKind::Spl);
    let up = || fx.upload(&fx.proof()).account();
    let case = fx
        .submit_uploaded_case(2 * TOKEN_PRIZE, up())
        .signer(0, false);
    assert_err(&case.run(&m()), InstructionError::MissingRequiredSignature);
    for idx in [0usize, 1, 2, 5, 6] {
        let case = fx
            .submit_uploaded_case(2 * TOKEN_PRIZE, up())
            .writable(idx, false);
        assert_custom(&case.run(&m()), ACCOUNT_NOT_WRITABLE);
    }
    let case = fx
        .submit_uploaded_case(2 * TOKEN_PRIZE, up())
        .put(8, unique(), wallet(1));
    assert_err(&case.run(&m()), InstructionError::IncorrectProgramId);
    // The list of submit_proof_token has eight accounts: one short of this one.
    let mut case = fx.submit_uploaded_case(2 * TOKEN_PRIZE, up());
    case.ix.accounts.pop();
    assert_err(&case.run(&m()), not_enough_account_keys());
    let case = fx
        .submit_uploaded_case(2 * TOKEN_PRIZE, up())
        .data(proof_data(16, &fx.proof()));
    assert_err(&case.run(&m()), InstructionError::InvalidInstructionData);
}

// ===========================================================================
// An uploaded proof of any scheme works through submit_uploaded_*
// ===========================================================================

fn plonk_fx() -> (ProofFx, Vec<u8>) {
    use solana_keypair::Keypair;
    use solana_signer::Signer;
    let mut fx = ProofFx::new(2);
    fx.solver = Keypair::new_from_array([0x51; 32]).pubkey();
    fx.bounty.scheme = PLONK_SCHEME;
    (fx, vector("valid", 2).proof)
}

#[test]
fn an_uploaded_groth16_proof_works_for_sol_and_every_accepted_mint() {
    let fx = sol_fx();
    assert_eq!(fx.bounty.scheme, 1);
    assert_ok(
        &fx.submit_uploaded_case(fx.upload(&fx.proof()).account())
            .run(&m()),
    );
    for kind in ACCEPTED {
        let fx = tok(kind);
        assert_eq!(fx.tok.bounty.scheme, 1);
        let case = fx.submit_uploaded_case(2 * TOKEN_PRIZE, fx.upload(&fx.proof()).account());
        assert_ok(&case.run(&m()));
    }
}

#[test]
fn an_uploaded_plonk_proof_works_through_submit_uploaded_proof_sol() {
    let (fx, proof) = plonk_fx();
    assert_eq!(proof.len(), PLONK_PROOF_LEN);
    let case = fx.submit_uploaded_case(fx.upload(&proof).account());
    let res = case.run(&m());
    assert_ok(&res);
    eprintln!(
        "CU submit_uploaded_proof_sol PLONK 4x4: {}",
        res.compute_units_consumed
    );
    assert_eq!(counters(data_of(&res, &fx.bounty.address())).0, 1);
    // A proof of another length is refused in either family.
    let mut long = proof.clone();
    long.push(0);
    assert_custom(
        &fx.submit_uploaded_case(fx.upload(&long).account())
            .run(&m()),
        INVALID_PROOF_LENGTH,
    );
}

#[test]
fn an_uploaded_plonk_proof_works_through_submit_uploaded_proof_token() {
    let (fx, proof) = plonk_fx();
    let mut tokfx = tok(MintKind::Spl);
    tokfx.tok.solver = fx.solver;
    tokfx.tok.bounty.scheme = PLONK_SCHEME;
    let case = tokfx.submit_uploaded_case(2 * TOKEN_PRIZE, tokfx.upload(&proof).account());
    assert_ok(&case.run(&m()));
}

#[test]
fn a_proof_of_one_scheme_in_an_upload_is_refused_by_a_bounty_of_another() {
    // Groth16 bytes for a PLONK bounty and the reverse: each fails in the
    // verifier of the bounty's scheme, whichever family carried it.
    let mut fx = sol_fx();
    fx.bounty.scheme = PLONK_SCHEME;
    assert_custom(
        &fx.submit_uploaded_case(fx.upload(&fx.proof()).account())
            .run(&m()),
        INVALID_PROOF_LENGTH,
    );
    let (fx, proof) = plonk_fx();
    let mut groth = fx;
    groth.bounty.scheme = SCHEME;
    assert_custom(
        &groth
            .submit_uploaded_case(groth.upload(&proof).account())
            .run(&m()),
        INVALID_PROOF_LENGTH,
    );
}

// ===========================================================================
// The STARK proof through the upload
// ===========================================================================

#[test]
fn an_uploaded_stark_proof_wins_in_sol_and_the_upload_stays_as_it_was() {
    let fx = stark_fx();
    let proof = stark_proof(&fx.solver);
    assert!(
        proof.len() >= 24_212 && proof.len() <= 48_660 && proof.len() % 32 == 24_212 % 32,
        "proof of {} bytes",
        proof.len()
    );
    let upload = fx.upload(&proof).account();
    let res = fx.submit_uploaded_case(upload.clone()).run(&m());
    assert_ok(&res);
    eprintln!(
        "CU submit_uploaded_proof_sol STARK 4x4: {} ({} proof bytes)",
        res.compute_units_consumed,
        proof.len()
    );
    assert_eq!(acct(&res, &fx.upload_address()), &upload);
    assert_eq!(
        lamports_of(&res, &fx.solver),
        100_000_000 + PRIZE - rent(WINNER_LEN)
    );
    assert_eq!(
        WinnerState::parse(data_of(&res, &fx.record_address())),
        fx.winner()
    );
    assert_eq!(counters(data_of(&res, &fx.bounty.address())).0, 1);
}

#[test]
fn an_uploaded_stark_proof_wins_in_tokens_for_every_accepted_mint() {
    for kind in ACCEPTED {
        let mut fx = tok(kind);
        fx.tok.bounty.scheme = STARK_SCHEME;
        let proof = stark_proof(&fx.tok.solver);
        let case = fx.submit_uploaded_case(2 * TOKEN_PRIZE, fx.upload(&proof).account());
        let dest = case.ix.accounts[6].pubkey;
        let res = case.run(&m());
        assert_ok(&res);
        eprintln!(
            "CU submit_uploaded_proof_token STARK 4x4 {kind:?}: {}",
            res.compute_units_consumed
        );
        assert_eq!(amount_of(acct(&res, &dest)), 5 + TOKEN_PRIZE, "{kind:?}");
    }
}

#[test]
fn an_uploaded_stark_proof_stays_under_the_compute_a_transaction_may_ask_for() {
    let fx = stark_fx();
    let proof = stark_proof(&fx.solver);
    let res = fx
        .submit_uploaded_case(fx.upload(&proof).account())
        .run(&m());
    assert_ok(&res);
    assert!(
        res.compute_units_consumed < 700_000,
        "{} units: the spec expects about 520,000",
        res.compute_units_consumed
    );
    assert!(
        res.compute_units_consumed > 200_000,
        "above one instruction's default"
    );
    // With the default limit of 200,000 the instruction cannot finish.
    let mut small = mollusk_tokens_devnet_at(T);
    small.compute_budget.compute_unit_limit = 200_000;
    let res = fx
        .submit_uploaded_case(fx.upload(&proof).account())
        .run(&small);
    // Mollusk reports an exhausted budget as a program that failed to complete.
    assert_err(&res, InstructionError::ProgramFailedToComplete);
}

#[test]
fn an_uploaded_stark_proof_for_another_wallet_fails_in_the_verifier() {
    // Row 33 on the STARK scheme: the proof of another wallet, in the solver's
    // own upload.
    let fx = stark_fx();
    let other = stark_proof(&Address::from([0x43; 32]));
    let res = fx
        .submit_uploaded_case(fx.upload(&other).account())
        .run(&m());
    assert_custom(&res, INVALID_PROOF);
}

#[test]
fn an_uploaded_stark_proof_with_a_digest_more_or_less_fails_with_invalid_proof_length() {
    let fx = stark_fx();
    let proof = stark_proof(&fx.solver);
    let mut with_more = proof.clone();
    with_more.extend_from_slice(&[0u8; 32]);
    let less = proof[..proof.len() - 32].to_vec();
    let mut off_by_one = proof.clone();
    off_by_one.push(0);
    for (what, bytes) in [
        ("one digest more", with_more),
        ("one digest less", less),
        ("one byte more", off_by_one),
    ] {
        let res = fx
            .submit_uploaded_case(fx.upload(&bytes).account())
            .run(&m());
        assert_custom(&res, INVALID_PROOF_LENGTH);
        eprintln!("{what}: refused for its length");
    }
    // An upload cut to the header and one that is too short for any proof.
    for bytes in [vec![], vec![1u8; 100], vec![0u8; 24_211]] {
        let res = fx
            .submit_uploaded_case(fx.upload(&bytes).account())
            .run(&m());
        assert_custom(&res, INVALID_PROOF_LENGTH);
    }
}

#[test]
fn an_uploaded_stark_proof_of_the_largest_upload_account_is_read_whole() {
    // A proof read from an account of 48,728 bytes (spec 15.17): the most a
    // proof has, 48,660 bytes, after the header. A valid proof padded with
    // digests it does not need is refused for its length (step 8: one digest is
    // left at the end); the program does not read only a prefix.
    let fx = stark_fx();
    let mut padded = stark_proof(&fx.solver);
    assert!(
        padded.len() < 48_660,
        "a proof with the most digests: make another"
    );
    padded.resize(48_660, 0);
    let account = fx.upload(&padded).account();
    assert_eq!(account.data.len(), 48_728);
    let res = fx.submit_uploaded_case(account).run(&m());
    assert_custom(&res, INVALID_PROOF_LENGTH);
}
