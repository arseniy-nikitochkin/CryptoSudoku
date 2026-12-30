//! The sender of the transactions that are not the SDK's: funding and emptying the solver wallets,
//! and setting up the test mint (spec 7.4, `e2e`).
//!
//! A transaction is signed once and resent unchanged until it is confirmed, or until the
//! finalized block height is past its last valid block height and its status is still absent. It
//! is never signed again. Everything goes through the SDK's `Transport` and `Scheduler`.

use std::sync::Arc;
use std::time::Duration;

use solana_address::Address;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signature::Signature;
use solana_signer::Signer;
use solana_transaction::Transaction;
use sudoku_bounty_sdk::{
    AbortSignal, AccountSnapshot, Commitment, ReadOptions, Scheduler, SendError, SendOptions,
    TransactionFailure, Transport,
};

use crate::cluster::Endpoint;
use crate::fail::{failed, Fail};

/// The pause between two looks at a status, and the first pause after a failed read.
const POLL: Duration = Duration::from_secs(1);
/// The longest pause after a failed read, and the longest one a node may ask for.
const LONGEST_PAUSE: Duration = Duration::from_secs(10);
const LONGEST_ASKED: Duration = Duration::from_secs(60);
/// How long a transaction is waited for in all, in planned pauses, before its outcome is called
/// unknown: far beyond the life of a blockhash, so only a chain that does not move gets here.
const LONGEST_WAIT: Duration = Duration::from_secs(900);
/// How long failed reads are repeated, in all, before the call gives up.
const READ_BUDGET: Duration = Duration::from_secs(120);

/// What is known of a transaction that did not land cleanly.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// It was signed and sent, and it may still land.
    Unknown,
    /// It landed with an error and paid its fee.
    LandedWithError,
    /// It can never land: the chain refused it before it was sent, or it expired.
    NeverLanded,
}

/// Why a transaction did not land, with its signature when one was made.
pub struct SendFailure {
    /// The failure: exit code 1, or 3 when it may still land.
    pub fail: Fail,
    /// The signature, when the transaction was signed.
    pub signature: Option<Signature>,
    /// What is known of it.
    pub outcome: Outcome,
}

/// What `send` returns once the transaction is confirmed.
pub struct Landed {
    /// The signature.
    pub signature: Signature,
    /// The slot it ran in.
    pub slot: u64,
}

/// Sends transactions of the CLI's own.
pub struct Sender {
    transport: Arc<dyn Transport>,
    scheduler: Arc<dyn Scheduler>,
    endpoint: Endpoint,
}

/// The state of the loop that waits for a transaction.
struct Waiting {
    /// Planned pauses after failed reads.
    spent: Duration,
    /// The number of failed reads in a row, for the length of the next pause.
    streak: u32,
}

impl Waiting {
    fn new() -> Self {
        Self {
            spent: Duration::ZERO,
            streak: 0,
        }
    }
}

/// Whether a failure is the transaction error `name`, or says `phrase`.
fn is_error(why: &TransactionFailure, name: &str, phrase: &str) -> bool {
    format!("{:?}", why.error).contains(name)
        || why.text.contains(name)
        || why.text.to_lowercase().contains(phrase)
}

impl Sender {
    /// A sender over this network and clock.
    pub fn new(
        transport: Arc<dyn Transport>,
        scheduler: Arc<dyn Scheduler>,
        endpoint: Endpoint,
    ) -> Self {
        Self {
            transport,
            scheduler,
            endpoint,
        }
    }

    fn sleep(&self, duration: Duration) -> bool {
        self.scheduler.sleep(duration, &AbortSignal::new()).is_ok()
    }

    /// Pauses after a failed read, for the node's `Retry-After` when it gave one (at most a
    /// minute); `false` when the budget of failed reads is used up.
    fn pause_after_failure(&self, waiting: &mut Waiting, retry_after: Option<Duration>) -> bool {
        let seconds = 1u64 << waiting.streak.min(4);
        let mut pause = Duration::from_secs(seconds).min(LONGEST_PAUSE);
        if let Some(asked) = retry_after {
            pause = pause.max(asked.min(LONGEST_ASKED));
        }
        waiting.streak = waiting.streak.saturating_add(1);
        waiting.spent = waiting.spent.saturating_add(pause);
        waiting.spent <= READ_BUDGET && self.sleep(pause)
    }

    fn scrub(&self, text: &str) -> String {
        self.endpoint.scrub_line(text)
    }

    /// The accounts at confirmed commitment, in the order asked, reflecting `min_slot` or a later
    /// slot. Failed reads, and answers from before that slot, are repeated for up to two minutes.
    pub fn accounts(
        &self,
        addresses: &[Address],
        min_slot: Option<u64>,
    ) -> Result<Vec<Option<AccountSnapshot>>, String> {
        let mut waiting = Waiting::new();
        loop {
            let options = ReadOptions {
                commitment: Commitment::Confirmed,
                min_context_slot: min_slot,
            };
            let (reason, asked) = match self.transport.get_accounts(addresses, options) {
                Ok(read) if min_slot.is_none_or(|slot| read.context_slot >= slot) => {
                    return Ok(read.value)
                }
                Ok(_) => (
                    "the node answered from before the transaction landed".to_owned(),
                    None,
                ),
                Err(error) => (error.to_string(), error.retry_after),
            };
            if !self.pause_after_failure(&mut waiting, asked) {
                return Err(self.scrub(&format!("cannot read accounts: {reason}")));
            }
        }
    }

    /// Signs `instructions` once, with `payer` paying and `others` also signing, and sends them
    /// until the transaction has landed or can no longer land.
    pub fn send(
        &self,
        payer: &Keypair,
        others: &[&Keypair],
        instructions: &[Instruction],
    ) -> Result<Landed, SendFailure> {
        let nothing_signed = |text: String| SendFailure {
            fail: failed(text),
            signature: None,
            outcome: Outcome::NeverLanded,
        };
        let mut waiting = Waiting::new();
        let blockhash = loop {
            match self.transport.get_latest_blockhash(Commitment::Confirmed) {
                Ok(found) => break found,
                Err(error) => {
                    if !self.pause_after_failure(&mut waiting, error.retry_after) {
                        return Err(nothing_signed(
                            self.scrub(&format!("cannot read a recent blockhash: {error}")),
                        ));
                    }
                }
            }
        };
        let message =
            Message::new_with_blockhash(instructions, Some(&payer.pubkey()), &blockhash.blockhash);
        let mut transaction = Transaction::new_unsigned(message);
        let mut signers: Vec<&dyn Signer> = vec![payer];
        signers.extend(others.iter().map(|key| *key as &dyn Signer));
        transaction
            .try_sign(&signers[..], blockhash.blockhash)
            .map_err(|_| nothing_signed("the transaction could not be signed".into()))?;
        let signature = transaction.signatures.first().copied().unwrap_or_default();
        let last_valid = blockhash.last_valid_block_height;
        let failure = |fail: Fail, outcome: Outcome| SendFailure {
            fail,
            signature: Some(signature),
            outcome,
        };

        // `Some` once a finalized block is past the last valid block height: the slot of the
        // first one seen. Only a status answered at or after that slot can say it is absent.
        let mut expired_at: Option<u64> = None;
        let mut first = true;
        // The planned pauses of the whole wait: a chain that does not move must not keep this
        // loop running without end.
        let mut elapsed = Duration::ZERO;
        loop {
            let sent = self.transport.send_transaction(
                &transaction,
                SendOptions {
                    simulate: first,
                    min_context_slot: None,
                },
            );
            if let Err(SendError::SimulationFailed(why)) = &sent {
                // Only the first send is simulated. A failure that is not an unknown blockhash or
                // a transaction processed already means the chain refuses it.
                if first
                    && !is_error(why, "BlockhashNotFound", "blockhash not found")
                    && !is_error(why, "AlreadyProcessed", "already been processed")
                {
                    return Err(failure(
                        failed(self.scrub(&format!(
                            "the simulation failed, so nothing was sent to the chain: {}",
                            why.text
                        ))),
                        Outcome::NeverLanded,
                    ));
                }
            }
            // Every other answer, a refusal because the node has not reached the slot asked for
            // included, says nothing about the transaction: it is sent again, and its status is
            // watched. It is signed once, so this cannot make two versions land.
            first = false;

            let mut stuck = false;
            let mut asked = None;
            match self.transport.get_signature_statuses(&[signature]) {
                Ok(answer) => match answer.statuses.into_iter().next().flatten() {
                    Some(status) if status.commitment >= Commitment::Confirmed => {
                        return match status.error {
                            None => Ok(Landed {
                                signature,
                                slot: status.slot,
                            }),
                            Some(error) => Err(failure(
                                failed(self.scrub(&format!(
                                    "the transaction landed with an error and paid its fee: {}",
                                    error.text
                                ))),
                                Outcome::LandedWithError,
                            )),
                        };
                    }
                    Some(_) => stuck = expired_at.is_some(),
                    None => match expired_at {
                        Some(slot) if answer.context_slot >= slot => {
                            return Err(failure(
                                failed(
                                    "the transaction expired before it landed and can no longer \
                                     land",
                                ),
                                Outcome::NeverLanded,
                            ));
                        }
                        // An answer from before the slot cannot say that it is absent.
                        Some(_) => stuck = true,
                        None => {}
                    },
                },
                Err(error) => {
                    stuck = true;
                    asked = error.retry_after;
                }
            }
            if stuck {
                // Counts as a failed read: it ends as an unknown outcome within the time failed
                // reads get.
                if !self.pause_after_failure(&mut waiting, asked) {
                    return Err(failure(
                        self.unknown("the status could not be settled", signature, last_valid),
                        Outcome::Unknown,
                    ));
                }
                continue;
            }
            waiting.streak = 0;

            if expired_at.is_none() {
                match self.transport.get_finalized_block() {
                    Ok(block) if block.block_height > last_valid => expired_at = Some(block.slot),
                    Ok(_) => {}
                    Err(error) => {
                        if !self.pause_after_failure(&mut waiting, error.retry_after) {
                            return Err(failure(
                                self.unknown(
                                    "the finalized block could not be read",
                                    signature,
                                    last_valid,
                                ),
                                Outcome::Unknown,
                            ));
                        }
                        continue;
                    }
                }
            }
            elapsed = elapsed.saturating_add(POLL);
            if elapsed > LONGEST_WAIT || !self.sleep(POLL) {
                return Err(failure(
                    self.unknown(
                        "the transaction was neither confirmed nor expired in time",
                        signature,
                        last_valid,
                    ),
                    Outcome::Unknown,
                ));
            }
        }
    }

    fn unknown(&self, why: &str, signature: Signature, last_valid: u64) -> Fail {
        Fail::Unknown(format!(
            "the outcome is unknown: {why}, after a transaction was sent\n\
             signature: {signature} (it can land until block height {last_valid})\n\
             Look the signature up before you send anything again, for example with \
             `solana confirm -v <signature>{}`.",
            self.endpoint.solana_option()
        ))
    }
}
