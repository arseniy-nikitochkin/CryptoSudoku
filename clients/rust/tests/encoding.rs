//! Instruction bytes and account lists of the seventeen instructions, built by hand
//! from spec 5.3: discriminator, field order and width, little-endian integers,
//! the `u32` length prefix of byte arguments, and the signer and writable flags
//! of the account tables. No chain is involved.

mod support;

use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use sudoku_bounty_client::instructions::*;
use support::*;

/// 256 cells (box side 4), every byte different from its neighbours.
fn board256() -> Vec<u8> {
    (0..256u32).map(|i| (i * 7 % 251 + 1) as u8).collect()
}

fn create_args() -> CreateBountySolInstructionArgs {
    CreateBountySolInstructionArgs {
        id: 0x0102_0304_0506_0708,
        box_side: 4,
        max_winners: 7,
        mode: 9,
        scheme: 0xA1B2,
        prize_per_winner: 0x1112_1314_1516_1718,
        commit_deadline: 0x2122_2324_2526_2728,
        // A negative value: two's complement, little-endian.
        reveal_deadline: -0x0102_0304_0506_0708,
        cells: board256(),
    }
}

fn token_create_args() -> CreateBountyTokenInstructionArgs {
    let a = create_args();
    CreateBountyTokenInstructionArgs {
        id: a.id,
        box_side: a.box_side,
        max_winners: a.max_winners,
        mode: a.mode,
        scheme: a.scheme,
        prize_per_winner: a.prize_per_winner,
        commit_deadline: a.commit_deadline,
        reveal_deadline: a.reveal_deadline,
        cells: a.cells,
    }
}

/// The argument bytes of `create_bounty_*` under spec 5.3, written out.
fn create_data(discriminator: u8) -> Vec<u8> {
    let mut d = vec![discriminator];
    d.extend_from_slice(&[0x08, 0x07, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01]); // id
    d.push(4); // box_side
    d.push(7); // max_winners
    d.push(9); // mode
    d.extend_from_slice(&[0xB2, 0xA1]); // scheme
    d.extend_from_slice(&[0x18, 0x17, 0x16, 0x15, 0x14, 0x13, 0x12, 0x11]); // prize
    d.extend_from_slice(&[0x28, 0x27, 0x26, 0x25, 0x24, 0x23, 0x22, 0x21]); // commit_deadline
    d.extend_from_slice(&[0xF8, 0xF8, 0xF9, 0xFA, 0xFB, 0xFC, 0xFD, 0xFE]); // reveal_deadline
    d.extend_from_slice(&[0x00, 0x01, 0x00, 0x00]); // cells: u32 length 256
    d.extend_from_slice(&board256());
    d
}

fn flags(address: &Address, signer: bool, writable: bool) -> AccountMeta {
    meta(address, signer, writable)
}

// ---------------------------------------------------------------------------
// Instruction bytes
// ---------------------------------------------------------------------------

#[test]
fn create_bounty_sol_bytes() {
    let ix = CreateBountySol {
        creator: distinct(1),
        bounty: distinct(2),
        system_program: system_program(),
    }
    .instruction(create_args());
    assert_eq!(ix.data.len(), 1 + 8 + 1 + 1 + 1 + 2 + 8 + 8 + 8 + 4 + 256);
    assert_eq!(ix.data, create_data(0));
    assert_eq!(ix.program_id, program_id());
}

#[test]
fn create_bounty_token_bytes() {
    let ix = CreateBountyToken {
        creator: distinct(1),
        bounty: distinct(2),
        mint: distinct(3),
        creator_token_account: distinct(4),
        vault: distinct(5),
        token_program: token_program(),
        associated_token_program: ata_program(),
        system_program: system_program(),
    }
    .instruction(token_create_args());
    assert_eq!(ix.data, create_data(1));
    assert_eq!(ix.program_id, program_id());
}

#[test]
fn create_with_a_board_of_other_sizes_prefixes_its_own_length() {
    for len in [0usize, 16, 81, 255, 256, 257, 65_536] {
        let mut args = create_args();
        args.cells = vec![3; len];
        let ix = CreateBountySol {
            creator: distinct(1),
            bounty: distinct(2),
            system_program: system_program(),
        }
        .instruction(args);
        let n = 1 + 8 + 1 + 1 + 1 + 2 + 8 + 8 + 8;
        assert_eq!(ix.data[n..n + 4], (len as u32).to_le_bytes(), "len {len}");
        assert_eq!(ix.data.len(), n + 4 + len);
        assert!(ix.data[n + 4..].iter().all(|b| *b == 3));
    }
}

#[test]
fn commit_bytes() {
    let commitment: [u8; 32] = std::array::from_fn(|i| (i as u8) * 5 + 1);
    let ix = Commit {
        solver: distinct(1),
        bounty: distinct(2),
        submission: distinct(3),
        system_program: system_program(),
    }
    .instruction(CommitInstructionArgs { commitment });
    let mut expected = vec![2u8];
    expected.extend_from_slice(&commitment);
    assert_eq!(ix.data, expected);
    assert_eq!(ix.data.len(), 33);
}

#[test]
fn reveal_bytes() {
    let solution: Vec<u8> = (1..=16).rev().collect();
    let ix = Reveal {
        solver: distinct(1),
        bounty: distinct(2),
        submission: distinct(3),
    }
    .instruction(RevealInstructionArgs {
        solution: solution.clone(),
    });
    let mut expected = vec![3u8, 16, 0, 0, 0];
    expected.extend_from_slice(&solution);
    assert_eq!(ix.data, expected);
}

#[test]
fn reveal_with_a_256_byte_solution_prefixes_256() {
    let ix = Reveal {
        solver: distinct(1),
        bounty: distinct(2),
        submission: distinct(3),
    }
    .instruction(RevealInstructionArgs {
        solution: board256(),
    });
    assert_eq!(ix.data[..5], [3, 0, 1, 0, 0]);
    assert_eq!(ix.data[5..], board256()[..]);
}

#[test]
fn instructions_without_arguments_are_one_byte() {
    let sol = ClaimSol {
        solver: (distinct(1), false),
        bounty: distinct(2),
        submission: distinct(3),
    }
    .instruction();
    assert_eq!(sol.data, [4]);
    let token = ClaimToken {
        solver: (distinct(1), false),
        bounty: distinct(2),
        submission: distinct(3),
        mint: distinct(4),
        vault: distinct(5),
        solver_token_account: distinct(6),
        token_program: token_program(),
    }
    .instruction();
    assert_eq!(token.data, [5]);
    let close_sol = CloseBountySol {
        creator: distinct(1),
        bounty: distinct(2),
    }
    .instruction();
    assert_eq!(close_sol.data, [6]);
    let close_token = CloseBountyToken {
        creator: distinct(1),
        bounty: distinct(2),
        mint: distinct(3),
        vault: distinct(4),
        creator_token_account: distinct(5),
        token_program: token_program(),
    }
    .instruction();
    assert_eq!(close_token.data, [7]);
    let close_sub = CloseSubmission {
        solver: distinct(1),
        submission: distinct(2),
        bounty: distinct(3),
    }
    .instruction();
    assert_eq!(close_sub.data, [8]);
}

#[test]
fn discriminator_constants_follow_the_table_of_spec_5_3() {
    assert_eq!(CREATE_BOUNTY_SOL_DISCRIMINATOR, 0);
    assert_eq!(CREATE_BOUNTY_TOKEN_DISCRIMINATOR, 1);
    assert_eq!(COMMIT_DISCRIMINATOR, 2);
    assert_eq!(REVEAL_DISCRIMINATOR, 3);
    assert_eq!(CLAIM_SOL_DISCRIMINATOR, 4);
    assert_eq!(CLAIM_TOKEN_DISCRIMINATOR, 5);
    assert_eq!(CLOSE_BOUNTY_SOL_DISCRIMINATOR, 6);
    assert_eq!(CLOSE_BOUNTY_TOKEN_DISCRIMINATOR, 7);
    assert_eq!(CLOSE_SUBMISSION_DISCRIMINATOR, 8);
    // Spec 15.10.
    assert_eq!(SUBMIT_PROOF_SOL_DISCRIMINATOR, 9);
    assert_eq!(SUBMIT_PROOF_TOKEN_DISCRIMINATOR, 10);
    assert_eq!(CLOSE_WINNER_RECORD_DISCRIMINATOR, 11);
}

// ---------------------------------------------------------------------------
// Proof mode (spec 15.10)
// ---------------------------------------------------------------------------

fn proof_bytes() -> Vec<u8> {
    (0..192u32).map(|i| (i * 13 % 253 + 1) as u8).collect()
}

#[test]
fn submit_proof_sol_bytes_and_accounts() {
    let proof = proof_bytes();
    let ix = SubmitProofSol {
        solver: distinct(1),
        bounty: distinct(2),
        winner_record: distinct(3),
        system_program: system_program(),
    }
    .instruction(SubmitProofSolInstructionArgs {
        proof: proof.clone(),
    });
    // Discriminator 9, then the proof with a u32 little-endian length prefix.
    let mut expected = vec![9u8];
    expected.extend_from_slice(&192u32.to_le_bytes());
    expected.extend_from_slice(&proof);
    assert_eq!(ix.data, expected);
    assert_eq!(ix.program_id, program_id());
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, true),
            flags(&distinct(2), false, true),
            flags(&distinct(3), false, true),
            flags(&system_program(), false, false),
        ]
    );
}

#[test]
fn submit_proof_token_bytes_and_accounts() {
    let proof = proof_bytes();
    let ix = SubmitProofToken {
        solver: distinct(1),
        bounty: distinct(2),
        winner_record: distinct(3),
        mint: distinct(4),
        vault: distinct(5),
        solver_token_account: distinct(6),
        token_program: token_2022_program(),
        system_program: system_program(),
    }
    .instruction(SubmitProofTokenInstructionArgs {
        proof: proof.clone(),
    });
    let mut expected = vec![10u8];
    expected.extend_from_slice(&192u32.to_le_bytes());
    expected.extend_from_slice(&proof);
    assert_eq!(ix.data, expected);
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, true),
            flags(&distinct(2), false, true),
            flags(&distinct(3), false, true),
            flags(&distinct(4), false, false),
            flags(&distinct(5), false, true),
            flags(&distinct(6), false, true),
            flags(&token_2022_program(), false, false),
            flags(&system_program(), false, false),
        ]
    );
}

#[test]
fn submit_proof_prefixes_the_length_of_proofs_of_other_sizes() {
    for len in [0usize, 1, 191, 192, 193, 65_536] {
        let ix = SubmitProofSolBuilder::new()
            .solver(distinct(1))
            .bounty(distinct(2))
            .winner_record(distinct(3))
            .proof(vec![7; len])
            .instruction();
        assert_eq!(ix.data[0], 9);
        assert_eq!(ix.data[1..5], (len as u32).to_le_bytes(), "len {len}");
        assert_eq!(ix.data.len(), 5 + len);
        assert!(ix.data[5..].iter().all(|b| *b == 7));
    }
}

#[test]
fn close_winner_record_bytes_and_accounts() {
    let ix = CloseWinnerRecord {
        solver: distinct(1),
        winner_record: distinct(2),
        bounty: distinct(3),
    }
    .instruction();
    assert_eq!(ix.data, [11]);
    assert_eq!(ix.program_id, program_id());
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, true),
            flags(&distinct(2), false, true),
            flags(&distinct(3), false, false),
        ]
    );
}

#[test]
fn proof_builders_default_the_system_program_and_agree_with_the_structs() {
    let sol = SubmitProofSolBuilder::new()
        .solver(distinct(1))
        .bounty(distinct(2))
        .winner_record(distinct(3))
        .proof(proof_bytes())
        .instruction();
    assert_eq!(sol.accounts[3], flags(&system_program(), false, false));
    let token = SubmitProofTokenBuilder::new()
        .solver(distinct(1))
        .bounty(distinct(2))
        .winner_record(distinct(3))
        .mint(distinct(4))
        .vault(distinct(5))
        .solver_token_account(distinct(6))
        .token_program(token_program())
        .proof(proof_bytes())
        .instruction();
    assert_eq!(token.accounts[7], flags(&system_program(), false, false));
    assert_eq!(token.accounts[6], flags(&token_program(), false, false));
    let close = CloseWinnerRecordBuilder::new()
        .solver(distinct(1))
        .winner_record(distinct(2))
        .bounty(distinct(3))
        .instruction();
    assert_eq!(close.data, [11]);
}

// ---------------------------------------------------------------------------
// Proof upload (spec 15.10)
// ---------------------------------------------------------------------------

#[test]
fn resize_proof_upload_bytes_and_accounts() {
    let ix = ResizeProofUpload {
        solver: distinct(1),
        bounty: distinct(2),
        proof_upload: distinct(3),
        system_program: system_program(),
    }
    .instruction(ResizeProofUploadInstructionArgs {
        length: 0x0102_0304,
    });
    // Discriminator 12, then `length` as a u32, little-endian.
    assert_eq!(ix.data, [12, 0x04, 0x03, 0x02, 0x01]);
    assert_eq!(ix.program_id, program_id());
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, true),
            flags(&distinct(2), false, false),
            flags(&distinct(3), false, true),
            flags(&system_program(), false, false),
        ]
    );
    let built = ResizeProofUploadBuilder::new()
        .solver(distinct(1))
        .bounty(distinct(2))
        .proof_upload(distinct(3))
        .length(0x0102_0304)
        .instruction();
    assert_eq!(built.data, ix.data);
    assert_eq!(
        built.accounts, ix.accounts,
        "the System Program is defaulted"
    );
    for length in [0u32, 1, 10_240, u32::MAX] {
        let ix = ResizeProofUploadBuilder::new()
            .solver(distinct(1))
            .bounty(distinct(2))
            .proof_upload(distinct(3))
            .length(length)
            .instruction();
        assert_eq!(ix.data[0], 12);
        assert_eq!(ix.data[1..], length.to_le_bytes());
    }
}

#[test]
fn write_proof_upload_bytes_and_accounts() {
    let chunk: Vec<u8> = (0..300u32).map(|i| (i * 11 % 253 + 1) as u8).collect();
    let ix = WriteProofUpload {
        solver: distinct(1),
        proof_upload: distinct(2),
    }
    .instruction(WriteProofUploadInstructionArgs {
        offset: 0x0A0B_0C0D,
        chunk: chunk.clone(),
    });
    // Discriminator 13, `offset` as a u32, then `chunk` with a u32 length prefix.
    let mut expected = vec![13u8];
    expected.extend_from_slice(&0x0A0B_0C0Du32.to_le_bytes());
    expected.extend_from_slice(&300u32.to_le_bytes());
    expected.extend_from_slice(&chunk);
    assert_eq!(ix.data, expected);
    // The solver only signs; the upload is the one writable account.
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, false),
            flags(&distinct(2), false, true),
        ]
    );
    for len in [0usize, 1, 965] {
        let ix = WriteProofUploadBuilder::new()
            .solver(distinct(1))
            .proof_upload(distinct(2))
            .offset(7)
            .chunk(vec![9; len])
            .instruction();
        assert_eq!(ix.data[0], 13);
        assert_eq!(ix.data[1..5], 7u32.to_le_bytes());
        assert_eq!(ix.data[5..9], (len as u32).to_le_bytes());
        assert_eq!(ix.data.len(), 9 + len);
    }
}

#[test]
fn close_proof_upload_bytes_and_accounts() {
    let ix = CloseProofUpload {
        solver: distinct(1),
        proof_upload: distinct(2),
    }
    .instruction();
    assert_eq!(ix.data, [14]);
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, true),
            flags(&distinct(2), false, true),
        ]
    );
    let built = CloseProofUploadBuilder::new()
        .solver(distinct(1))
        .proof_upload(distinct(2))
        .instruction();
    assert_eq!(built.data, ix.data);
    assert_eq!(built.accounts, ix.accounts);
}

#[test]
fn submit_uploaded_proof_sol_bytes_and_accounts() {
    let ix = SubmitUploadedProofSol {
        solver: distinct(1),
        bounty: distinct(2),
        winner_record: distinct(3),
        proof_upload: distinct(4),
        system_program: system_program(),
    }
    .instruction();
    // No arguments: the proof is in the upload.
    assert_eq!(ix.data, [15]);
    // The accounts of submit_proof_sol, with the upload, read-only, after the record.
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, true),
            flags(&distinct(2), false, true),
            flags(&distinct(3), false, true),
            flags(&distinct(4), false, false),
            flags(&system_program(), false, false),
        ]
    );
    let built = SubmitUploadedProofSolBuilder::new()
        .solver(distinct(1))
        .bounty(distinct(2))
        .winner_record(distinct(3))
        .proof_upload(distinct(4))
        .instruction();
    assert_eq!(built.data, ix.data);
    assert_eq!(built.accounts, ix.accounts);
}

#[test]
fn submit_uploaded_proof_token_bytes_and_accounts() {
    let ix = SubmitUploadedProofToken {
        solver: distinct(1),
        bounty: distinct(2),
        winner_record: distinct(3),
        proof_upload: distinct(4),
        mint: distinct(5),
        vault: distinct(6),
        solver_token_account: distinct(7),
        token_program: token_2022_program(),
        system_program: system_program(),
    }
    .instruction();
    assert_eq!(ix.data, [16]);
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, true),
            flags(&distinct(2), false, true),
            flags(&distinct(3), false, true),
            flags(&distinct(4), false, false),
            flags(&distinct(5), false, false),
            flags(&distinct(6), false, true),
            flags(&distinct(7), false, true),
            flags(&token_2022_program(), false, false),
            flags(&system_program(), false, false),
        ]
    );
    let built = SubmitUploadedProofTokenBuilder::new()
        .solver(distinct(1))
        .bounty(distinct(2))
        .winner_record(distinct(3))
        .proof_upload(distinct(4))
        .mint(distinct(5))
        .vault(distinct(6))
        .solver_token_account(distinct(7))
        .token_program(token_2022_program())
        .instruction();
    assert_eq!(built.data, ix.data);
    assert_eq!(built.accounts, ix.accounts);
}

// ---------------------------------------------------------------------------
// Account lists
// ---------------------------------------------------------------------------

#[test]
fn the_fixture_addresses_are_all_different() {
    let all = [
        distinct(1),
        distinct(2),
        distinct(3),
        distinct(4),
        distinct(5),
        distinct(6),
        system_program(),
        token_program(),
        token_2022_program(),
        ata_program(),
        program_id(),
    ];
    for (i, a) in all.iter().enumerate() {
        for b in &all[i + 1..] {
            assert_ne!(a, b);
        }
    }
}

#[test]
fn create_bounty_sol_accounts() {
    let ix = CreateBountySolBuilder::new()
        .creator(distinct(1))
        .bounty(distinct(2))
        .id(1)
        .box_side(2)
        .max_winners(1)
        .mode(0)
        .scheme(0)
        .prize_per_winner(1)
        .commit_deadline(1)
        .reveal_deadline(1)
        .cells(vec![0; 16])
        .instruction();
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, true),
            flags(&distinct(2), false, true),
            flags(&system_program(), false, false),
        ]
    );
}

#[test]
fn create_bounty_token_accounts() {
    let ix = CreateBountyTokenBuilder::new()
        .creator(distinct(1))
        .bounty(distinct(2))
        .mint(distinct(3))
        .creator_token_account(distinct(4))
        .vault(distinct(5))
        .token_program(distinct(6))
        .id(1)
        .box_side(2)
        .max_winners(1)
        .mode(0)
        .scheme(0)
        .prize_per_winner(1)
        .commit_deadline(1)
        .reveal_deadline(1)
        .cells(vec![0; 16])
        .instruction();
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, true),
            flags(&distinct(2), false, true),
            flags(&distinct(3), false, false),
            flags(&distinct(4), false, true),
            flags(&distinct(5), false, true),
            flags(&distinct(6), false, false),
            flags(&ata_program(), false, false),
            flags(&system_program(), false, false),
        ]
    );
}

#[test]
fn commit_accounts() {
    let ix = CommitBuilder::new()
        .solver(distinct(1))
        .bounty(distinct(2))
        .submission(distinct(3))
        .commitment([0; 32])
        .instruction();
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, true),
            flags(&distinct(2), false, true),
            flags(&distinct(3), false, true),
            flags(&system_program(), false, false),
        ]
    );
}

#[test]
fn reveal_accounts() {
    let ix = RevealBuilder::new()
        .solver(distinct(1))
        .bounty(distinct(2))
        .submission(distinct(3))
        .solution(vec![1; 16])
        .instruction();
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, false),
            flags(&distinct(2), false, true),
            flags(&distinct(3), false, true),
        ]
    );
}

#[test]
fn claim_sol_accounts_and_the_solver_flag() {
    for signs in [false, true] {
        let ix = ClaimSolBuilder::new()
            .solver(distinct(1), signs)
            .bounty(distinct(2))
            .submission(distinct(3))
            .instruction();
        assert_eq!(
            ix.accounts,
            vec![
                flags(&distinct(1), signs, true),
                flags(&distinct(2), false, true),
                flags(&distinct(3), false, true),
            ]
        );
    }
}

#[test]
fn claim_token_accounts_and_the_solver_flag() {
    for signs in [false, true] {
        let ix = ClaimTokenBuilder::new()
            .solver(distinct(1), signs)
            .bounty(distinct(2))
            .submission(distinct(3))
            .mint(distinct(4))
            .vault(distinct(5))
            .solver_token_account(distinct(6))
            .token_program(token_2022_program())
            .instruction();
        assert_eq!(
            ix.accounts,
            vec![
                flags(&distinct(1), signs, true),
                flags(&distinct(2), false, true),
                flags(&distinct(3), false, true),
                flags(&distinct(4), false, false),
                flags(&distinct(5), false, true),
                flags(&distinct(6), false, true),
                flags(&token_2022_program(), false, false),
            ]
        );
    }
}

#[test]
fn close_bounty_sol_accounts() {
    let ix = CloseBountySolBuilder::new()
        .creator(distinct(1))
        .bounty(distinct(2))
        .instruction();
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, true),
            flags(&distinct(2), false, true),
        ]
    );
}

#[test]
fn close_bounty_token_accounts() {
    let ix = CloseBountyTokenBuilder::new()
        .creator(distinct(1))
        .bounty(distinct(2))
        .mint(distinct(3))
        .vault(distinct(4))
        .creator_token_account(distinct(5))
        .token_program(distinct(6))
        .instruction();
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, true),
            flags(&distinct(2), false, true),
            flags(&distinct(3), false, false),
            flags(&distinct(4), false, true),
            flags(&distinct(5), false, true),
            flags(&distinct(6), false, false),
        ]
    );
}

#[test]
fn close_submission_accounts() {
    let ix = CloseSubmissionBuilder::new()
        .solver(distinct(1))
        .submission(distinct(2))
        .bounty(distinct(3))
        .instruction();
    assert_eq!(
        ix.accounts,
        vec![
            flags(&distinct(1), true, true),
            flags(&distinct(2), false, true),
            flags(&distinct(3), false, false),
        ]
    );
}

#[test]
fn remaining_accounts_come_last_and_keep_their_flags() {
    let extra = flags(&distinct(9), true, false);
    let ix = CloseBountySolBuilder::new()
        .creator(distinct(1))
        .bounty(distinct(2))
        .add_remaining_account(extra.clone())
        .instruction();
    assert_eq!(ix.accounts.len(), 3);
    assert_eq!(ix.accounts[2], extra);
}

// ---------------------------------------------------------------------------
// Defaults of the constant programs
// ---------------------------------------------------------------------------

#[test]
fn constant_programs_default_and_can_be_overridden() {
    let sol = |system: Option<Address>| {
        let mut b = CreateBountySolBuilder::new();
        b.creator(distinct(1))
            .bounty(distinct(2))
            .id(1)
            .box_side(2)
            .max_winners(1)
            .mode(0)
            .scheme(0)
            .prize_per_winner(1)
            .commit_deadline(1)
            .reveal_deadline(1)
            .cells(vec![0; 16]);
        if let Some(a) = system {
            b.system_program(a);
        }
        b.instruction()
    };
    assert_eq!(
        sol(None).accounts[2].pubkey,
        addr("11111111111111111111111111111111")
    );
    assert_eq!(sol(Some(distinct(7))).accounts[2].pubkey, distinct(7));

    let token = |ata: Option<Address>, system: Option<Address>| {
        let mut b = CreateBountyTokenBuilder::new();
        b.creator(distinct(1))
            .bounty(distinct(2))
            .mint(distinct(3))
            .creator_token_account(distinct(4))
            .vault(distinct(5))
            .token_program(token_program())
            .id(1)
            .box_side(2)
            .max_winners(1)
            .mode(0)
            .scheme(0)
            .prize_per_winner(1)
            .commit_deadline(1)
            .reveal_deadline(1)
            .cells(vec![0; 16]);
        if let Some(a) = ata {
            b.associated_token_program(a);
        }
        if let Some(a) = system {
            b.system_program(a);
        }
        b.instruction()
    };
    let default = token(None, None);
    assert_eq!(default.accounts[6].pubkey, addr(ATA_PROGRAM));
    assert_eq!(
        default.accounts[7].pubkey,
        addr("11111111111111111111111111111111")
    );
    let custom = token(Some(distinct(8)), Some(distinct(9)));
    assert_eq!(custom.accounts[6].pubkey, distinct(8));
    assert_eq!(custom.accounts[7].pubkey, distinct(9));

    let commit = CommitBuilder::new()
        .solver(distinct(1))
        .bounty(distinct(2))
        .submission(distinct(3))
        .commitment([0; 32])
        .instruction();
    assert_eq!(
        commit.accounts[3].pubkey,
        addr("11111111111111111111111111111111")
    );
    let mut b = CommitBuilder::new();
    let overridden = b
        .solver(distinct(1))
        .bounty(distinct(2))
        .submission(distinct(3))
        .system_program(distinct(7))
        .commitment([0; 32])
        .instruction();
    assert_eq!(overridden.accounts[3].pubkey, distinct(7));
}

#[test]
#[should_panic(expected = "token_program is not set")]
fn create_bounty_token_has_no_default_token_program() {
    CreateBountyTokenBuilder::new()
        .creator(distinct(1))
        .bounty(distinct(2))
        .mint(distinct(3))
        .creator_token_account(distinct(4))
        .vault(distinct(5))
        .id(1)
        .box_side(2)
        .max_winners(1)
        .mode(0)
        .scheme(0)
        .prize_per_winner(1)
        .commit_deadline(1)
        .reveal_deadline(1)
        .cells(vec![0; 16])
        .instruction();
}

#[test]
#[should_panic(expected = "token_program is not set")]
fn claim_token_has_no_default_token_program() {
    ClaimTokenBuilder::new()
        .solver(distinct(1), false)
        .bounty(distinct(2))
        .submission(distinct(3))
        .mint(distinct(4))
        .vault(distinct(5))
        .solver_token_account(distinct(6))
        .instruction();
}

#[test]
#[should_panic(expected = "token_program is not set")]
fn close_bounty_token_has_no_default_token_program() {
    CloseBountyTokenBuilder::new()
        .creator(distinct(1))
        .bounty(distinct(2))
        .mint(distinct(3))
        .vault(distinct(4))
        .creator_token_account(distinct(5))
        .instruction();
}

#[test]
#[should_panic(expected = "solver is not set")]
fn a_missing_required_account_panics_and_names_it() {
    CloseSubmissionBuilder::new()
        .submission(distinct(2))
        .bounty(distinct(3))
        .instruction();
}

#[test]
#[should_panic(expected = "cells is not set")]
fn a_missing_argument_panics_and_names_it() {
    CreateBountySolBuilder::new()
        .creator(distinct(1))
        .bounty(distinct(2))
        .id(1)
        .box_side(2)
        .max_winners(1)
        .mode(0)
        .scheme(0)
        .prize_per_winner(1)
        .commit_deadline(1)
        .reveal_deadline(1)
        .instruction();
}

// ---------------------------------------------------------------------------
// The builder and the plain struct give the same instruction
// ---------------------------------------------------------------------------

fn same(a: Instruction, b: Instruction) {
    assert_eq!(a.program_id, b.program_id);
    assert_eq!(a.accounts, b.accounts);
    assert_eq!(a.data, b.data);
}

#[test]
fn builders_and_structs_agree() {
    let a = create_args();
    same(
        CreateBountySolBuilder::new()
            .creator(distinct(1))
            .bounty(distinct(2))
            .id(a.id)
            .box_side(a.box_side)
            .max_winners(a.max_winners)
            .mode(a.mode)
            .scheme(a.scheme)
            .prize_per_winner(a.prize_per_winner)
            .commit_deadline(a.commit_deadline)
            .reveal_deadline(a.reveal_deadline)
            .cells(a.cells.clone())
            .instruction(),
        CreateBountySol {
            creator: distinct(1),
            bounty: distinct(2),
            system_program: system_program(),
        }
        .instruction(a.clone()),
    );
    let t = token_create_args();
    same(
        CreateBountyTokenBuilder::new()
            .creator(distinct(1))
            .bounty(distinct(2))
            .mint(distinct(3))
            .creator_token_account(distinct(4))
            .vault(distinct(5))
            .token_program(token_2022_program())
            .id(t.id)
            .box_side(t.box_side)
            .max_winners(t.max_winners)
            .mode(t.mode)
            .scheme(t.scheme)
            .prize_per_winner(t.prize_per_winner)
            .commit_deadline(t.commit_deadline)
            .reveal_deadline(t.reveal_deadline)
            .cells(t.cells.clone())
            .instruction(),
        CreateBountyToken {
            creator: distinct(1),
            bounty: distinct(2),
            mint: distinct(3),
            creator_token_account: distinct(4),
            vault: distinct(5),
            token_program: token_2022_program(),
            associated_token_program: ata_program(),
            system_program: system_program(),
        }
        .instruction(t),
    );
    same(
        CommitBuilder::new()
            .solver(distinct(1))
            .bounty(distinct(2))
            .submission(distinct(3))
            .commitment([7; 32])
            .instruction(),
        Commit {
            solver: distinct(1),
            bounty: distinct(2),
            submission: distinct(3),
            system_program: system_program(),
        }
        .instruction(CommitInstructionArgs {
            commitment: [7; 32],
        }),
    );
    same(
        RevealBuilder::new()
            .solver(distinct(1))
            .bounty(distinct(2))
            .submission(distinct(3))
            .solution(vec![4; 16])
            .instruction(),
        Reveal {
            solver: distinct(1),
            bounty: distinct(2),
            submission: distinct(3),
        }
        .instruction(RevealInstructionArgs {
            solution: vec![4; 16],
        }),
    );
    same(
        ClaimSolBuilder::new()
            .solver(distinct(1), true)
            .bounty(distinct(2))
            .submission(distinct(3))
            .instruction(),
        ClaimSol {
            solver: (distinct(1), true),
            bounty: distinct(2),
            submission: distinct(3),
        }
        .instruction(),
    );
    same(
        ClaimTokenBuilder::new()
            .solver(distinct(1), false)
            .bounty(distinct(2))
            .submission(distinct(3))
            .mint(distinct(4))
            .vault(distinct(5))
            .solver_token_account(distinct(6))
            .token_program(token_program())
            .instruction(),
        ClaimToken {
            solver: (distinct(1), false),
            bounty: distinct(2),
            submission: distinct(3),
            mint: distinct(4),
            vault: distinct(5),
            solver_token_account: distinct(6),
            token_program: token_program(),
        }
        .instruction(),
    );
    same(
        CloseBountySolBuilder::new()
            .creator(distinct(1))
            .bounty(distinct(2))
            .instruction(),
        CloseBountySol {
            creator: distinct(1),
            bounty: distinct(2),
        }
        .instruction(),
    );
    same(
        CloseBountyTokenBuilder::new()
            .creator(distinct(1))
            .bounty(distinct(2))
            .mint(distinct(3))
            .vault(distinct(4))
            .creator_token_account(distinct(5))
            .token_program(token_program())
            .instruction(),
        CloseBountyToken {
            creator: distinct(1),
            bounty: distinct(2),
            mint: distinct(3),
            vault: distinct(4),
            creator_token_account: distinct(5),
            token_program: token_program(),
        }
        .instruction(),
    );
    same(
        CloseSubmissionBuilder::new()
            .solver(distinct(1))
            .submission(distinct(2))
            .bounty(distinct(3))
            .instruction(),
        CloseSubmission {
            solver: distinct(1),
            submission: distinct(2),
            bounty: distinct(3),
        }
        .instruction(),
    );
}

// ---------------------------------------------------------------------------
// The builders write the same bytes as the table of spec 5.3
// ---------------------------------------------------------------------------

#[test]
fn builders_write_the_bytes_of_the_spec() {
    let a = create_args();
    let sol = CreateBountySolBuilder::new()
        .creator(distinct(1))
        .bounty(distinct(2))
        .id(a.id)
        .box_side(a.box_side)
        .max_winners(a.max_winners)
        .mode(a.mode)
        .scheme(a.scheme)
        .prize_per_winner(a.prize_per_winner)
        .commit_deadline(a.commit_deadline)
        .reveal_deadline(a.reveal_deadline)
        .cells(a.cells.clone())
        .instruction();
    assert_eq!(sol.data, create_data(0));
    let token = CreateBountyTokenBuilder::new()
        .creator(distinct(1))
        .bounty(distinct(2))
        .mint(distinct(3))
        .creator_token_account(distinct(4))
        .vault(distinct(5))
        .token_program(token_program())
        .id(a.id)
        .box_side(a.box_side)
        .max_winners(a.max_winners)
        .mode(a.mode)
        .scheme(a.scheme)
        .prize_per_winner(a.prize_per_winner)
        .commit_deadline(a.commit_deadline)
        .reveal_deadline(a.reveal_deadline)
        .cells(a.cells)
        .instruction();
    assert_eq!(token.data, create_data(1));

    let commitment: [u8; 32] = std::array::from_fn(|i| (i as u8) * 5 + 1);
    let commit = CommitBuilder::new()
        .solver(distinct(1))
        .bounty(distinct(2))
        .submission(distinct(3))
        .commitment(commitment)
        .instruction();
    assert_eq!([&[2u8][..], &commitment[..]].concat(), commit.data);

    let solution: Vec<u8> = (1..=16).rev().collect();
    let reveal = RevealBuilder::new()
        .solver(distinct(1))
        .bounty(distinct(2))
        .submission(distinct(3))
        .solution(solution.clone())
        .instruction();
    assert_eq!(
        [&[3u8, 16, 0, 0, 0][..], &solution[..]].concat(),
        reveal.data
    );
}
