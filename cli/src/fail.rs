//! How a command ends badly, and the text of each error of the SDK.

use sudoku_bounty_sdk::{AccountReason, Error, FailureStage, OutcomeUnknown};

use crate::cluster::Endpoint;
use crate::values::hex;

/// A failed command, with its message. Each carries the exit code (spec 7.4).
#[derive(Debug)]
pub enum Fail {
    /// Wrong usage, or an input that was refused before anything was done: exit 2.
    Usage(String),
    /// A failure after which nothing that was signed can still land: exit 1.
    Failed(String),
    /// A signature may still land: exit 3.
    Unknown(String),
}

impl Fail {
    /// The exit code.
    pub fn code(&self) -> u8 {
        match self {
            Self::Failed(_) => 1,
            Self::Usage(_) => 2,
            Self::Unknown(_) => 3,
        }
    }

    /// The message.
    pub fn message(&self) -> &str {
        match self {
            Self::Usage(text) | Self::Failed(text) | Self::Unknown(text) => text,
        }
    }
}

/// An input that was refused.
pub fn usage(text: impl Into<String>) -> Fail {
    Fail::Usage(text.into())
}

/// A failure after which nothing can still land.
pub fn failed(text: impl Into<String>) -> Fail {
    Fail::Failed(text.into())
}

/// What the commands tell about an unknown outcome of a create: the bounty, so that a repeat can
/// name its `id`.
fn unknown_text(unknown: &OutcomeUnknown, endpoint: &Endpoint) -> String {
    let mut text = format!(
        "the outcome is unknown: {}\n",
        endpoint.scrub_line(&unknown.cause.to_string())
    );
    text.push_str("A transaction this command signed may still land. Its signatures:\n");
    for attempt in &unknown.attempts {
        text.push_str(&format!(
            "signature: {} (it can land until block height {})\n",
            attempt.signature, attempt.last_valid_block_height
        ));
    }
    if let Some((bounty, id)) = unknown.created {
        text.push_str(&format!("bounty: {bounty}\nid: {id}\n"));
        text.push_str(&format!(
            "Run the same create again with --id {id}: while this bounty exists nothing is sent, so \
             it cannot fund a second bounty. Run it without --id and a new bounty is funded.\n"
        ));
    }
    text.push_str(&format!(
        "Look each signature up before you send anything again, for example with \
         `solana confirm -v <signature>{}` or in an explorer.",
        endpoint.solana_option()
    ));
    text
}

/// The failure for an error of the SDK. `OutcomeUnknown` comes first: its `cause` is an
/// `Aborted` or a `Network` that means something else when it is the result of a call.
pub fn from_sdk(error: &Error, endpoint: &Endpoint) -> Fail {
    match error {
        Error::OutcomeUnknown(unknown) => Fail::Unknown(unknown_text(unknown, endpoint)),
        // Values the SDK refuses before it reads the chain are wrong usage. `InvalidInput` is
        // also returned after a read, for a node's wrong answer: field `bounty` ("the node
        // answered for other accounts", "a token bounty without a mint or a vault"), field
        // `prize` with "not a token" (after the mint is read), `id` (no randomness) and
        // `transport`. Those are failures. What is left is `winners` and the prize checks.
        Error::InvalidInput { field, message }
            if matches!(*field, "winners" | "prize") && message != "not a token" =>
        {
            usage(endpoint.scrub_line(&error.to_string()))
        }
        Error::InvalidInput { .. } => failed(endpoint.scrub_line(&error.to_string())),
        Error::InvalidSchedule(_) | Error::UnsupportedScheme { .. } => {
            usage(endpoint.scrub_line(&error.to_string()))
        }
        // A commit-reveal action on a proof-mode bounty (spec 7.2 "Mode-aware").
        Error::InvalidAccount(refused) if refused.reason == AccountReason::UnsupportedMode(1) => {
            failed(format!(
                "{}\nthe bounty is in proof mode, which takes no commit, reveal or claim: run \
                 `sudoku-bounty solve`",
                endpoint.scrub_line(&error.to_string())
            ))
        }
        Error::Aborted => failed("the call was aborted"),
        Error::Network { .. } => failed(endpoint.scrub_line(&error.to_string())),
        Error::TransactionFailed(failure) => {
            let stage = match failure.stage {
                FailureStage::Simulation => {
                    "this transaction failed its simulation and was not sent to the chain"
                }
                FailureStage::Execution => "the transaction landed with an error and paid its fee",
                FailureStage::Expiry => "no version of the transaction landed",
            };
            // The runtime gives a program's error as a number; this is its name (spec 5.7).
            let name = failure
                .program_error()
                .map(|error| format!("\nprogram error: {error:?}"))
                .unwrap_or_default();
            failed(format!(
                "{}{name}\n{stage}\nsignature: {}",
                endpoint.scrub_line(&failure.message),
                failure.signature
            ))
        }
        Error::BountyExists(exists) => {
            let mut text = format!("{exists}");
            if let Some(failed_create) = &exists.failed {
                text.push_str(&format!(
                    "\nthe create this call signed did not take effect; signature: {}",
                    failed_create.signature
                ));
            }
            failed(text)
        }
        Error::ReplaceRequired {
            existing_commitment,
            seq,
        } => {
            let held = hex(existing_commitment);
            failed(format!(
                "a different solution is committed already (commitment {held}, sequence \
                 number {seq}); replacing it takes a later sequence number.\nTo replace it, run \
                 the commit again with --replace {held}"
            ))
        }
        Error::SolutionNotFound { .. } => failed(
            "no stored solution fits the commitment on chain; give the solution with \
             --solution",
        ),
        Error::CommitPending { .. } => failed(format!(
            "{}; wait for it, then run the command again",
            error
        )),
        other => failed(endpoint.scrub_line(&other.to_string())),
    }
}
