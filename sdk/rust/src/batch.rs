//! Landing the writes of a proof upload side by side (spec 7.5 "Proofs that are uploaded"), by the
//! rules of spec 7.2 that [`landing`](crate::landing) follows for one transaction: a version is
//! simulated on its first send only, resent unchanged, and counts as expired only when the
//! finalized block is past its last valid block height and a status query at or after that block's
//! slot finds nothing.
//!
//! One call signs each transaction once. Whether one that expired is signed again is for the
//! caller, who reads the upload first.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_message::Message;
use solana_signature::Signature;
use solana_transaction::Transaction;

use crate::error::{
    Error, FailureStage, OutcomeUnknown, Result, SignedAttempt, TransactionFailure,
};
use crate::fees::{price_for_signing, starting_price, total_fee};
use crate::landing::{
    report, report_levels, sign, Actor, Prepared, Seen, FIRST_SEND_WAIT, MAX_QUIET, MIN_BLOCK_TIME,
};
use crate::progress::{Progress, ProgressCallback, TransactionLabel};
use crate::retry::{Call, Pending, Ran};
use crate::transport::{Commitment, SendError, SendOptions, SignatureStatus};

/// Sends, resends included, between two looks at the statuses (spec 7.5).
const SENDS_PER_ROUND: usize = 4;
/// Rounds between two sends of one transaction.
const RESEND_ROUNDS: u64 = 2;

/// What the transactions of a batch share.
pub(crate) struct Batch<'a> {
    pub label: TransactionLabel,
    pub actor: &'a Actor,
    /// The cap on the priority fee of each in lamports.
    pub fee_cap: u64,
    pub progress: Option<ProgressCallback>,
}

/// One transaction to sign and land.
pub(crate) struct Item {
    /// Its number within the client, the same for each time it is signed.
    pub transaction: u64,
    /// 1 for its first signature, 2 for the next.
    pub signing: u32,
    /// How many earlier versions expired: they raise the price.
    pub expiries: u32,
    pub prepared: Prepared,
}

/// How one transaction ended.
#[derive(Debug)]
pub(crate) enum End {
    /// It landed without an error, in this slot.
    Landed(u64),
    /// It can no longer land.
    Expired,
    /// Its simulation failed, or it landed with an error.
    Failed(Box<Failed>),
    /// It was not signed, because another one failed first.
    NotSigned,
}

#[derive(Debug)]
pub(crate) struct Failed {
    pub signature: Signature,
    pub stage: FailureStage,
    pub failure: TransactionFailure,
    pub slot: Option<u64>,
}

impl Failed {
    /// The failure in words.
    pub fn message(&self) -> String {
        match self.stage {
            FailureStage::Simulation => {
                format!("The transaction failed its simulation: {}", self.failure)
            }
            _ => format!("The transaction landed with an error: {}", self.failure),
        }
    }
}

/// A transaction that was sent and has not ended.
struct Flying {
    /// Its place in the batch.
    index: usize,
    transaction: u64,
    attempt: SignedAttempt,
    signed: Arc<Transaction>,
    /// The round of its last send.
    sent_at: u64,
    resends: Vec<(Pending<std::result::Result<(), SendError>>, bool)>,
    resent: u32,
    /// The slot of the first finalized block seen past its last valid block height.
    expired_at: Option<u64>,
    seen: Mutex<Seen>,
}

impl Flying {
    /// Reports the resends the node has taken.
    fn drain(&mut self, progress: &Option<ProgressCallback>) {
        for (pending, counted) in &mut self.resends {
            if !*counted && matches!(pending.try_take(), Some(Some(Ok(())))) {
                *counted = true;
                self.resent = self.resent.saturating_add(1);
                report(
                    progress,
                    Progress::Resent {
                        transaction: self.transaction,
                        signature: self.attempt.signature,
                        resend: self.resent,
                    },
                );
            }
        }
    }
}

/// When the finalized block is read next. See `resolve` in [`landing`](crate::landing).
#[derive(Default)]
struct Finalized {
    elapsed: Duration,
    next_read: Duration,
    /// The latest slot of any answer.
    high_slot: u64,
    /// The slot of the last finalized block read, and the blocks left then until the first expiry.
    last_read: Option<(u64, u64)>,
}

impl Finalized {
    /// Whether the planned pauses or the slots of the answers say that one can have expired.
    fn due(&self) -> bool {
        self.elapsed >= self.next_read
            || self
                .last_read
                .is_some_and(|(slot, left)| self.high_slot.saturating_sub(slot) >= left)
    }
}

struct Lander<'a> {
    call: &'a Call,
    batch: &'a Batch<'a>,
    flying: Vec<Flying>,
    ends: Vec<End>,
    /// Whether one failed: nothing more is signed.
    failed: bool,
    /// The signer's refusal: nothing more is signed.
    refused: Option<Error>,
}

/// Signs each item once and lands them side by side. Returns how each ended, in their order, once
/// all that were signed have landed or can no longer land (spec 7.5). After a failure nothing more
/// is signed, except when the compute limit ran out: that one needs a higher limit, and the others
/// go on.
///
/// # Errors
///
/// `SigningFailed`, once those signed before it have ended; `OutcomeUnknown` when the call is aborted or reads keep failing with
/// transactions in flight, which it names; `Aborted` or `Network` with none.
pub(crate) fn land_all(call: &Call, batch: &Batch<'_>, items: Vec<Item>) -> Result<Vec<End>> {
    let mut lander = Lander {
        call,
        batch,
        flying: Vec::new(),
        ends: items.iter().map(|_| End::NotSigned).collect(),
        failed: false,
        refused: None,
    };
    let result = lander.run(items);
    result.map_err(|error| lander.unknown(error))?;
    match lander.refused {
        Some(refused) => Err(refused),
        None => Ok(lander.ends),
    }
}

impl Lander<'_> {
    /// The error of a call that stops: with transactions in flight, their outcome is not known.
    fn unknown(&self, cause: Error) -> Error {
        if self.flying.is_empty() {
            return cause;
        }
        Error::OutcomeUnknown(Box::new(OutcomeUnknown {
            attempts: self.flying.iter().map(|f| f.attempt).collect(),
            cause,
            created: None,
        }))
    }

    fn run(&mut self, items: Vec<Item>) -> Result<()> {
        let mut queue: VecDeque<(usize, Item)> = items.into_iter().enumerate().collect();
        let mut finalized = Finalized::default();
        let mut round = 0u64;
        loop {
            let group: Vec<(usize, Item)> =
                queue.drain(..queue.len().min(SENDS_PER_ROUND)).collect();
            let sends_left = SENDS_PER_ROUND.saturating_sub(group.len());
            self.send_first(group, round)?;
            self.look(&mut finalized)?;
            if self.failed || self.refused.is_some() {
                queue.clear();
            }
            if queue.is_empty() && self.flying.is_empty() {
                return Ok(());
            }
            self.resend(sends_left, round);
            self.call.sleep(self.call.env.poll)?;
            finalized.elapsed = finalized.elapsed.saturating_add(self.call.env.poll);
            round = round.saturating_add(1);
        }
    }

    /// Signs and sends a group on one blockhash, and waits up to five seconds for the answers.
    fn send_first(&mut self, group: Vec<(usize, Item)>, round: u64) -> Result<()> {
        if group.is_empty() {
            return Ok(());
        }
        let (call, batch) = (self.call, self.batch);
        let blockhash = call.latest_blockhash(Commitment::Confirmed)?;
        let floor = call.floor(Commitment::Confirmed);
        let mut firsts = Vec::with_capacity(group.len());
        for (index, item) in group {
            let units = item.prepared.compute_units;
            let start = starting_price(0);
            let price = price_for_signing(start, item.expiries, units, batch.fee_cap);
            let mut instructions = vec![
                ComputeBudgetInstruction::set_compute_unit_limit(units),
                ComputeBudgetInstruction::set_compute_unit_price(price),
            ];
            instructions.extend(item.prepared.instructions);
            let message = Message::new_with_blockhash(
                &instructions,
                Some(&batch.actor.payer_address),
                &blockhash.blockhash,
            );
            let signed = sign(batch.actor, message);
            if call.abort.is_aborted() {
                // Signed but never sent: it cannot land.
                return Err(Error::Aborted);
            }
            let signed = match signed {
                Ok(signed) => signed,
                Err(text) => {
                    report(
                        &batch.progress,
                        Progress::Failed {
                            transaction: item.transaction,
                            signature: None,
                            stage: None,
                            failure: None,
                            message: text.clone(),
                        },
                    );
                    self.refused = Some(Error::SigningFailed(text));
                    break;
                }
            };
            let signature = signed.signatures.first().copied().unwrap_or_default();
            let attempt = SignedAttempt {
                signature,
                last_valid_block_height: blockhash.last_valid_block_height,
            };
            report(
                &batch.progress,
                Progress::Signed {
                    transaction: item.transaction,
                    label: batch.label,
                    signing: item.signing,
                    signature,
                    blockhash: blockhash.blockhash,
                    last_valid_block_height: blockhash.last_valid_block_height,
                    compute_unit_limit: units,
                    price_micro_lamports: price,
                    fee_lamports: total_fee(
                        usize::from(signed.message.header.num_required_signatures),
                        price,
                        units,
                    ),
                    fee_payer: batch.actor.payer_address,
                    capped: u128::from(price) < u128::from(start) << item.expiries.min(64),
                },
            );
            let signed = Arc::new(signed);
            firsts.push(self.spawn(
                &signed,
                SendOptions {
                    simulate: true,
                    min_context_slot: (floor > 0).then_some(floor),
                },
            ));
            self.flying.push(Flying {
                index,
                transaction: item.transaction,
                attempt,
                signed,
                sent_at: round,
                resends: Vec::new(),
                resent: 0,
                expired_at: None,
                seen: Mutex::default(),
            });
        }
        // They run at the same time, so once one has used up the five seconds the others have too.
        let first_new = self.flying.len().saturating_sub(firsts.len());
        let mut limit = FIRST_SEND_WAIT;
        let mut failures = Vec::new();
        for (flying, first) in self.flying.iter().skip(first_new).zip(firsts) {
            let accepted = match first.wait(&*call.env.scheduler, limit, &call.abort) {
                Ran::Aborted => return Err(Error::Aborted),
                Ran::TimedOut => {
                    limit = Duration::ZERO;
                    false
                }
                Ran::Answer(Err(SendError::SimulationFailed(failure)))
                    if !failure.is_blockhash_not_found() && !failure.is_already_processed() =>
                {
                    failures.push((flying.index, flying.attempt.signature, failure));
                    continue;
                }
                Ran::Answer(Ok(())) => true,
                _ => false,
            };
            report(
                &batch.progress,
                Progress::Sent {
                    transaction: flying.transaction,
                    signature: flying.attempt.signature,
                    accepted,
                },
            );
        }
        for (index, signature, failure) in failures {
            // The node did not forward it, and nothing else has sent it: it cannot land.
            self.fail(index, signature, FailureStage::Simulation, failure, None);
        }
        Ok(())
    }

    fn spawn(
        &self,
        signed: &Arc<Transaction>,
        options: SendOptions,
    ) -> Pending<std::result::Result<(), SendError>> {
        let env = &self.call.env;
        let (transport, signed) = (Arc::clone(&env.transport), Arc::clone(signed));
        Pending::spawn(&*env.scheduler, "send_transaction", move || {
            transport.send_transaction(&signed, options)
        })
    }

    fn fail(
        &mut self,
        index: usize,
        signature: Signature,
        stage: FailureStage,
        failure: TransactionFailure,
        slot: Option<u64>,
    ) {
        let Some(flying) = self.take(index) else {
            return;
        };
        let failed = Failed {
            signature,
            stage,
            failure,
            slot,
        };
        report(
            &self.batch.progress,
            Progress::Failed {
                transaction: flying.transaction,
                signature: Some(signature),
                stage: Some(stage),
                failure: Some(failed.failure.clone()),
                message: failed.message(),
            },
        );
        self.failed |= !failed.failure.is_compute_exhausted();
        self.end(index, End::Failed(Box::new(failed)));
    }

    fn take(&mut self, index: usize) -> Option<Flying> {
        let at = self.flying.iter().position(|f| f.index == index)?;
        Some(self.flying.remove(at))
    }

    fn end(&mut self, index: usize, end: End) {
        if let Some(slot) = self.ends.get_mut(index) {
            *slot = end;
        }
    }

    /// One look at every transaction in flight: the statuses, then the finalized block when one of
    /// them can have expired.
    fn look(&mut self, finalized: &mut Finalized) -> Result<()> {
        if self.flying.is_empty() {
            return Ok(());
        }
        let signatures: Vec<Signature> = self.flying.iter().map(|f| f.attempt.signature).collect();
        let answer = self.call.statuses_of(&signatures)?;
        finalized.high_slot = finalized.high_slot.max(answer.context_slot);
        let mut statuses: Vec<(usize, Option<SignatureStatus>)> = self
            .flying
            .iter()
            .map(|f| f.index)
            .zip(answer.statuses)
            .collect();
        // One whose last block is finalized: an answer of this look that is too old for the proof
        // is asked for again, by the rules of a single transaction, so that a node that stays
        // behind ends the call and not the other way round.
        for (flying, (_, status)) in self.flying.iter().zip(&mut statuses) {
            let Some(expired_at) = flying.expired_at else {
                continue;
            };
            let landed = status
                .as_ref()
                .is_some_and(|s| s.commitment >= Commitment::Confirmed);
            if !landed && (status.is_some() || answer.context_slot < expired_at) {
                let again = self
                    .call
                    .statuses(&flying.attempt.signature, Some(expired_at))?;
                *status = again.statuses.into_iter().next().flatten();
            }
        }
        for (index, status) in statuses {
            self.judge(index, status);
        }
        if self.flying.is_empty() {
            return Ok(());
        }
        // The finalized block is read after the statuses, so the proof of an expiry waits for the
        // next look.
        if finalized.due() {
            let block = self.call.finalized_block()?;
            let mut left = u64::MAX;
            for flying in &mut self.flying {
                let last = flying.attempt.last_valid_block_height;
                if last < block.block_height {
                    flying.expired_at.get_or_insert(block.slot);
                    left = 0;
                } else {
                    left = left.min(last.saturating_sub(block.block_height));
                }
            }
            finalized.high_slot = finalized.high_slot.max(block.slot);
            finalized.last_read = Some((block.slot, left));
            let blocks = u32::try_from(left).unwrap_or(u32::MAX);
            finalized.next_read = finalized.elapsed.saturating_add(
                MIN_BLOCK_TIME
                    .saturating_mul(blocks)
                    .clamp(self.call.env.poll, MAX_QUIET.max(self.call.env.poll)),
            );
        }
        Ok(())
    }

    /// Ends a transaction that its status, or the proven lack of one, says has ended.
    fn judge(&mut self, index: usize, status: Option<SignatureStatus>) {
        let progress = self.batch.progress.clone();
        let Some(flying) = self.flying.iter_mut().find(|f| f.index == index) else {
            return;
        };
        flying.drain(&progress);
        let (transaction, attempt) = (flying.transaction, flying.attempt);
        let Some(status) = status else {
            if flying.expired_at.is_some() {
                report(
                    &progress,
                    Progress::Expired {
                        transaction,
                        signature: attempt.signature,
                        last_valid_block_height: attempt.last_valid_block_height,
                    },
                );
                self.take(index);
                self.end(index, End::Expired);
            }
            return;
        };
        report_levels(
            &flying.seen,
            &progress,
            transaction,
            attempt.signature,
            &status,
        );
        if status.commitment < Commitment::Confirmed {
            return;
        }
        match status.error {
            Some(failure) => self.fail(
                index,
                attempt.signature,
                FailureStage::Execution,
                failure,
                Some(status.slot),
            ),
            None => {
                self.take(index);
                self.end(index, End::Landed(status.slot));
            }
        }
    }

    /// Sends again, unchanged, up to `limit` transactions that have waited longest.
    fn resend(&mut self, limit: usize, round: u64) {
        let mut due: Vec<(u64, usize)> = self
            .flying
            .iter()
            .enumerate()
            .filter(|(_, f)| round.saturating_sub(f.sent_at) >= RESEND_ROUNDS)
            .map(|(at, f)| (f.sent_at, at))
            .collect();
        due.sort_unstable();
        for (_, at) in due.into_iter().take(limit) {
            let Some(signed) = self.flying.get(at).map(|f| Arc::clone(&f.signed)) else {
                continue;
            };
            let pending = self.spawn(
                &signed,
                SendOptions {
                    simulate: false,
                    min_context_slot: None,
                },
            );
            if let Some(flying) = self.flying.get_mut(at) {
                flying.sent_at = round;
                flying.resends.push((pending, false));
            }
        }
    }
}
