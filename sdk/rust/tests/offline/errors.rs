//! The program's errors as a client reads them from a failed transaction (spec 5.7).

use solana_instruction::error::InstructionError;
use solana_transaction_error::TransactionError;
use sudoku_bounty_sdk::*;

fn custom(code: u32) -> TransactionFailure {
    TransactionFailure::new(TransactionError::InstructionError(
        2,
        InstructionError::Custom(code),
    ))
}

#[test]
fn every_code_of_the_program_maps_to_its_error() {
    // The names and codes are those of spec 5.7, in order.
    let expected = [
        (6000, ProgramError::UnsupportedVersion),
        (6001, ProgramError::UnsupportedMode),
        (6002, ProgramError::InvalidBoard),
        (6003, ProgramError::InvalidGivens),
        (6004, ProgramError::InvalidWinnerCount),
        (6005, ProgramError::InvalidPrize),
        (6006, ProgramError::InvalidSchedule),
        (6007, ProgramError::AmountOverflow),
        (6008, ProgramError::WrongAsset),
        (6009, ProgramError::UnsupportedTokenProgram),
        (6010, ProgramError::UnsupportedMintExtension),
        (6011, ProgramError::VaultMismatch),
        (6012, ProgramError::DepositMismatch),
        (6013, ProgramError::DestinationNotOwned),
        (6014, ProgramError::CommitClosed),
        (6015, ProgramError::RevealNotOpen),
        (6016, ProgramError::RevealClosed),
        (6017, ProgramError::ClaimNotOpen),
        (6018, ProgramError::CloseNotAllowed),
        (6019, ProgramError::CommitmentMismatch),
        (6020, ProgramError::InvalidSolution),
        (6021, ProgramError::AlreadyVerified),
        (6022, ProgramError::StaleSubmission),
        (6023, ProgramError::NotAWinner),
        (6024, ProgramError::AccountNotWritable),
        (6025, ProgramError::InvalidAccountSize),
        (6026, ProgramError::InvalidSolutionLength),
        (6027, ProgramError::NotVerified),
        (6028, ProgramError::BountyMismatch),
        (6029, ProgramError::DuplicateAccounts),
        (6030, ProgramError::MintMismatch),
        (6031, ProgramError::InvalidVault),
        // Proof mode, spec 5.7 and 15.10.
        (6032, ProgramError::UnsupportedScheme),
        (6033, ProgramError::BountyExpired),
        (6034, ProgramError::BountyFull),
        (6035, ProgramError::AlreadyWon),
        (6036, ProgramError::InvalidProofLength),
        (6037, ProgramError::InvalidProofPoint),
        (6038, ProgramError::InvalidProof),
        (6039, ProgramError::InvalidVerifyingKey),
    ];
    for (code, error) in expected {
        let failure = custom(code);
        assert_eq!(failure.program_error(), Some(error.clone()), "code {code}");
        assert_eq!(failure.instruction, Some(2), "code {code}");
        assert_eq!(error as u32, code);
    }
}

#[test]
fn the_whole_range_of_codes_maps_and_nothing_beyond_it() {
    for code in 6000..=6040u32 {
        let got = custom(code).program_error();
        assert!(got.is_some(), "code {code} is the program's");
        assert_eq!(got.unwrap() as u32, code);
    }
    assert_eq!(ProgramError::InvalidVault as u32, 6031);
    assert_eq!(ProgramError::InvalidVerifyingKey as u32, 6039);
    assert_eq!(ProgramError::UploadOutOfBounds as u32, 6040);
    for code in [0u32, 1, 5999, 6041, 7000, u32::MAX] {
        assert_eq!(custom(code).program_error(), None, "code {code}");
    }
}

#[test]
fn an_error_that_is_not_a_custom_one_is_not_the_programs() {
    for error in [
        TransactionError::InstructionError(0, InstructionError::InvalidAccountData),
        TransactionError::InstructionError(0, InstructionError::ComputationalBudgetExceeded),
        TransactionError::BlockhashNotFound,
        TransactionError::AccountNotFound,
    ] {
        let failure = TransactionFailure::new(error.clone());
        assert_eq!(failure.program_error(), None, "{error:?}");
        assert_eq!(failure.error, Some(error.clone()));
        assert_eq!(failure.text, error.to_string());
    }
}

#[test]
fn a_failure_records_the_instruction_that_failed() {
    let failure = TransactionFailure::new(TransactionError::InstructionError(
        3,
        InstructionError::Custom(6017),
    ));
    assert_eq!(failure.instruction, Some(3));
    assert_eq!(failure.program_error(), Some(ProgramError::ClaimNotOpen));
    assert_eq!(
        TransactionFailure::new(TransactionError::AccountNotFound).instruction,
        None
    );
}

#[test]
fn a_failure_of_an_unknown_kind_keeps_what_was_reported() {
    let failure = TransactionFailure::unknown("SomethingNew { code: 4 }", Some(1));
    assert_eq!(failure.error, None);
    assert_eq!(failure.instruction, Some(1));
    assert_eq!(failure.text, "SomethingNew { code: 4 }");
    assert_eq!(failure.to_string(), "SomethingNew { code: 4 }");
    assert_eq!(failure.program_error(), None);
    let without = TransactionFailure::unknown("x", None);
    assert_eq!(without.instruction, None);
}
