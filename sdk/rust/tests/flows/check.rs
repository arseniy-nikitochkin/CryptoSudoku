//! Assertions on the SDK's errors that print what was actually returned.

use std::fmt::Debug;

use sudoku_bounty_sdk::*;

#[track_caller]
pub fn err_of<T: Debug>(result: Result<T>) -> Error {
    match result {
        Ok(v) => panic!("expected an error, got Ok({v:?})"),
        Err(e) => e,
    }
}

#[track_caller]
pub fn wrong_phase<T: Debug>(result: Result<T>, program: ProgramError) -> Box<WrongPhase> {
    match err_of(result) {
        Error::WrongPhase(w) => {
            assert_eq!(w.program_error, program, "WrongPhase carries {w:?}");
            w
        }
        other => panic!("expected WrongPhase({program:?}), got {other:?}"),
    }
}

#[track_caller]
pub fn invalid_state<T: Debug>(result: Result<T>, reason: StateReason) {
    match err_of(result) {
        Error::InvalidState { reason: got, .. } => {
            assert_eq!(got, reason, "InvalidState carries another reason")
        }
        other => panic!("expected InvalidState({reason:?}), got {other:?}"),
    }
}

#[track_caller]
pub fn token_account<T: Debug>(
    result: Result<T>,
    role: TokenAccountRole,
    reason: TokenAccountReason,
) -> Box<TokenAccountError> {
    match err_of(result) {
        Error::TokenAccount(e) => {
            assert_eq!((e.role, e.reason), (role, reason), "TokenAccount: {e:?}");
            e
        }
        other => panic!("expected TokenAccount({role:?}, {reason:?}), got {other:?}"),
    }
}

#[track_caller]
pub fn unsupported_mint<T: Debug>(result: Result<T>, reason: MintReason) {
    match err_of(result) {
        Error::UnsupportedMint(e) => assert_eq!(e.reason, reason, "UnsupportedMint: {e:?}"),
        other => panic!("expected UnsupportedMint({reason:?}), got {other:?}"),
    }
}

#[track_caller]
pub fn invalid_account<T: Debug>(result: Result<T>, reason: AccountReason) {
    match err_of(result) {
        Error::InvalidAccount(e) => assert_eq!(e.reason, reason, "InvalidAccount: {e:?}"),
        other => panic!("expected InvalidAccount({reason:?}), got {other:?}"),
    }
}

#[track_caller]
pub fn invalid_board<T: Debug>(result: Result<T>, reason: BoardError) {
    match err_of(result) {
        Error::InvalidBoard { reason: got, .. } => assert_eq!(got, reason),
        other => panic!("expected InvalidBoard({reason:?}), got {other:?}"),
    }
}

#[track_caller]
pub fn invalid_schedule<T: Debug>(result: Result<T>) {
    match err_of(result) {
        Error::InvalidSchedule(_) => {}
        other => panic!("expected InvalidSchedule, got {other:?}"),
    }
}

#[track_caller]
pub fn invalid_input<T: Debug>(result: Result<T>, field_contains: &str) {
    match err_of(result) {
        Error::InvalidInput { field, message } => assert!(
            field.contains(field_contains),
            "InvalidInput names the field {field:?} ({message}), expected one with {field_contains:?}"
        ),
        other => panic!("expected InvalidInput({field_contains}), got {other:?}"),
    }
}

#[track_caller]
pub fn wallet_required<T: Debug>(result: Result<T>) {
    match err_of(result) {
        Error::WalletRequired => {}
        other => panic!("expected WalletRequired, got {other:?}"),
    }
}

/// The program's error of a failed transaction.
#[track_caller]
pub fn program_error<T: Debug>(result: Result<T>, program: ProgramError) -> Box<TransactionFailed> {
    match err_of(result) {
        Error::TransactionFailed(f) => {
            assert_eq!(
                f.program_error(),
                Some(program.clone()),
                "TransactionFailed carries {f:?}"
            );
            f
        }
        other => panic!("expected TransactionFailed({program:?}), got {other:?}"),
    }
}
