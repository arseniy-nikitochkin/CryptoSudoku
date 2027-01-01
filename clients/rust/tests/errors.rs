//! The error enum against the code table of spec 5.7: every code, none missing
//! and none extra, the conversion from a number and the conversion to a
//! program error.

use num_traits::FromPrimitive;
use solana_program_error::ProgramError;
use sudoku_bounty_client::errors::SudokuBountyError as E;

/// The table of spec 5.7, code by code.
const TABLE: [(u32, E); 41] = [
    (6000, E::UnsupportedVersion),
    (6001, E::UnsupportedMode),
    (6002, E::InvalidBoard),
    (6003, E::InvalidGivens),
    (6004, E::InvalidWinnerCount),
    (6005, E::InvalidPrize),
    (6006, E::InvalidSchedule),
    (6007, E::AmountOverflow),
    (6008, E::WrongAsset),
    (6009, E::UnsupportedTokenProgram),
    (6010, E::UnsupportedMintExtension),
    (6011, E::VaultMismatch),
    (6012, E::DepositMismatch),
    (6013, E::DestinationNotOwned),
    (6014, E::CommitClosed),
    (6015, E::RevealNotOpen),
    (6016, E::RevealClosed),
    (6017, E::ClaimNotOpen),
    (6018, E::CloseNotAllowed),
    (6019, E::CommitmentMismatch),
    (6020, E::InvalidSolution),
    (6021, E::AlreadyVerified),
    (6022, E::StaleSubmission),
    (6023, E::NotAWinner),
    (6024, E::AccountNotWritable),
    (6025, E::InvalidAccountSize),
    (6026, E::InvalidSolutionLength),
    (6027, E::NotVerified),
    (6028, E::BountyMismatch),
    (6029, E::DuplicateAccounts),
    (6030, E::MintMismatch),
    (6031, E::InvalidVault),
    (6032, E::UnsupportedScheme),
    (6033, E::BountyExpired),
    (6034, E::BountyFull),
    (6035, E::AlreadyWon),
    (6036, E::InvalidProofLength),
    (6037, E::InvalidProofPoint),
    (6038, E::InvalidProof),
    (6039, E::InvalidVerifyingKey),
    (6040, E::UploadOutOfBounds),
];

/// An exhaustive match without a wildcard: a variant added to the enum stops
/// this file from compiling, so the table above cannot silently fall behind.
fn name(e: &E) -> &'static str {
    match e {
        E::UnsupportedVersion => "UnsupportedVersion",
        E::UnsupportedMode => "UnsupportedMode",
        E::InvalidBoard => "InvalidBoard",
        E::InvalidGivens => "InvalidGivens",
        E::InvalidWinnerCount => "InvalidWinnerCount",
        E::InvalidPrize => "InvalidPrize",
        E::InvalidSchedule => "InvalidSchedule",
        E::AmountOverflow => "AmountOverflow",
        E::WrongAsset => "WrongAsset",
        E::UnsupportedTokenProgram => "UnsupportedTokenProgram",
        E::UnsupportedMintExtension => "UnsupportedMintExtension",
        E::VaultMismatch => "VaultMismatch",
        E::DepositMismatch => "DepositMismatch",
        E::DestinationNotOwned => "DestinationNotOwned",
        E::CommitClosed => "CommitClosed",
        E::RevealNotOpen => "RevealNotOpen",
        E::RevealClosed => "RevealClosed",
        E::ClaimNotOpen => "ClaimNotOpen",
        E::CloseNotAllowed => "CloseNotAllowed",
        E::CommitmentMismatch => "CommitmentMismatch",
        E::InvalidSolution => "InvalidSolution",
        E::AlreadyVerified => "AlreadyVerified",
        E::StaleSubmission => "StaleSubmission",
        E::NotAWinner => "NotAWinner",
        E::AccountNotWritable => "AccountNotWritable",
        E::InvalidAccountSize => "InvalidAccountSize",
        E::InvalidSolutionLength => "InvalidSolutionLength",
        E::NotVerified => "NotVerified",
        E::BountyMismatch => "BountyMismatch",
        E::DuplicateAccounts => "DuplicateAccounts",
        E::MintMismatch => "MintMismatch",
        E::InvalidVault => "InvalidVault",
        E::UnsupportedScheme => "UnsupportedScheme",
        E::BountyExpired => "BountyExpired",
        E::BountyFull => "BountyFull",
        E::AlreadyWon => "AlreadyWon",
        E::InvalidProofLength => "InvalidProofLength",
        E::InvalidProofPoint => "InvalidProofPoint",
        E::InvalidProof => "InvalidProof",
        E::InvalidVerifyingKey => "InvalidVerifyingKey",
        E::UploadOutOfBounds => "UploadOutOfBounds",
    }
}

#[test]
fn each_variant_has_the_code_of_the_spec() {
    for (code, e) in &TABLE {
        assert_eq!(e.clone() as u32, *code, "{}", name(e));
    }
}

#[test]
fn the_table_lists_every_variant_once() {
    let mut names: Vec<&str> = TABLE.iter().map(|(_, e)| name(e)).collect();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), 41);
    // Codes are 6000..=6040, each once.
    let codes: Vec<u32> = TABLE.iter().map(|(c, _)| *c).collect();
    assert_eq!(codes, (6000..6041).collect::<Vec<u32>>());
}

#[test]
fn a_number_converts_back_to_its_variant_and_nothing_else_converts() {
    for (code, e) in &TABLE {
        assert_eq!(E::from_u32(*code).as_ref(), Some(e), "{code}");
        assert_eq!(E::from_u64(u64::from(*code)).as_ref(), Some(e));
    }
    for code in [0, 1, 5999, 6041, 6042, 7000, u32::MAX] {
        assert_eq!(E::from_u32(code), None, "{code}");
    }
}

#[test]
fn an_error_converts_to_the_custom_program_error_with_its_code() {
    for (code, e) in &TABLE {
        assert_eq!(ProgramError::from(e.clone()), ProgramError::Custom(*code));
    }
}

#[test]
fn every_error_has_its_own_message() {
    let mut messages: Vec<String> = TABLE.iter().map(|(_, e)| e.to_string()).collect();
    assert!(messages.iter().all(|m| !m.is_empty()));
    messages.sort();
    messages.dedup();
    assert_eq!(messages.len(), 41);
}

#[test]
fn the_proof_mode_errors_carry_their_names() {
    let expected = [
        (6032, "UnsupportedScheme"),
        (6033, "BountyExpired"),
        (6034, "BountyFull"),
        (6035, "AlreadyWon"),
        (6036, "InvalidProofLength"),
        (6037, "InvalidProofPoint"),
        (6038, "InvalidProof"),
        (6039, "InvalidVerifyingKey"),
        (6040, "UploadOutOfBounds"),
    ];
    for (code, n) in expected {
        let e = E::from_u32(code).expect("known code");
        assert_eq!(name(&e), n);
    }
}
