//! Landing transactions (spec 7.2 "Landing transactions"): sign, send, resend, confirm, and sign
//! again only when the earlier version can no longer land.
//!
//! - A transaction has landed when its signature reaches confirmed commitment, with or without an
//!   error.
//! - A signed transaction is resent unchanged until it lands or can no longer land. It can no
//!   longer land when the finalized block height is past its last valid block height and a status
//!   query, answered at or after the slot of that finalized block, finds no status for it.
//! - Only then is the action signed again, with a new blockhash and a doubled price. So within one
//!   call two versions never both land.
//! - A read that fails proves nothing. The reads of a [`Call`] repeat for the call's read time. If
//!   the finalized height or the status query still cannot be read, or the call is aborted after a
//!   signature was made, the call ends with `OutcomeUnknown` and never signs again.
//! - Only the first send is simulated, and it is waited for up to 5 seconds. A simulation that
//!   fails within that time ends the attempt, except `BlockhashNotFound` and `AlreadyProcessed`,
//!   which say nothing about the transaction. After that time it counts as sent, and a later
//!   simulation failure is ignored.
//! - A transaction that ran out of compute, in the simulation or after landing, is signed again
//!   once with twice the limit; that counts as a signature.
//! - Every signature is verified against the message that was built before it is trusted. With a
//!   separate fee payer, the wallet signs first and alone, and the fee payer is asked only once the
//!   wallet's signature fits.
//! - Resends are spawned and not waited for. Their answers are looked at on later rounds of the
//!   loop, so that the progress callback always runs on the thread of the call, in order.

use std::cell::{Cell, RefCell};
use std::fmt;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use solana_address::Address;
use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_instruction::Instruction;
use solana_message::Message;
use solana_signature::Signature;
use solana_signer::Signer;
use solana_transaction::Transaction;

use crate::abort::lock;
use crate::error::{
    Error, FailureStage, OutcomeUnknown, Result, SignedAttempt, TransactionFailed,
    TransactionFailure,
};
use crate::fees::{
    percentile_75, price_for_signing, starting_price, total_fee, MAX_COMPUTE_UNIT_LIMIT,
};
use crate::progress::{Progress, ProgressCallback, TransactionLabel};
use crate::retry::{Call, Pending, Ran};
use crate::transport::{Commitment, SendError, SendOptions, SignatureStatus};
use crate::types::Landed;

/// How long the first send, which is simulated, is waited for before it counts as sent.
pub(crate) const FIRST_SEND_WAIT: Duration = Duration::from_secs(5);
/// How long the price is looked for before it starts at its floor.
const FEE_READ_TIME: Duration = Duration::from_secs(15);
/// The least time a block takes. A transaction cannot have expired before `blocks left` times
/// this has passed since the finalized height was read.
pub(crate) const MIN_BLOCK_TIME: Duration = Duration::from_millis(300);
pub(crate) const MAX_QUIET: Duration = Duration::from_secs(60);
/// Rounds a finalization handle polls before it gives up.
const FINALIZATION_ROUNDS: u32 = 120;

/// Reports to the progress callback. A callback that panics changes nothing about the call.
pub(crate) fn report(callback: &Option<ProgressCallback>, progress: Progress) {
    if let Some(callback) = callback {
        let _ = catch_unwind(AssertUnwindSafe(|| callback(&progress)));
    }
}

/// Who signs: the wallet, which acts as creator or solver, and the account that pays the fees,
/// which is the wallet unless a separate fee payer was given.
#[derive(Clone)]
pub(crate) struct Actor {
    pub wallet: Arc<dyn Signer + Send + Sync>,
    pub address: Address,
    pub payer: Arc<dyn Signer + Send + Sync>,
    pub payer_address: Address,
}

impl Actor {
    /// Whether the fee payer is another account than the wallet.
    fn separate(&self) -> bool {
        self.payer_address != self.address
    }
}

/// The instructions of one signature and the compute limit for them, the compute budget pair
/// included.
#[derive(Clone)]
pub(crate) struct Prepared {
    pub instructions: Vec<Instruction>,
    pub compute_units: u32,
}

/// What a transaction is, and how it is landed.
pub(crate) struct Spec<'a> {
    pub label: TransactionLabel,
    pub transaction: u64,
    pub actor: &'a Actor,
    /// The instruction the action is about, by program and first data byte. A failure at a later
    /// position is in what follows it (a claim that follows a reveal).
    pub anchor: Option<(Address, u8)>,
    /// Accounts whose recent prioritization fees set the starting price. None: nobody else writes
    /// to what the transaction touches, and the price starts at its floor.
    pub fee_accounts: Vec<Address>,
    /// The cap on the priority fee in lamports.
    pub fee_cap: u64,
    /// Signatures allowed, or `None` to sign again until `can_sign_again` says stop.
    pub max_signings: Option<u32>,
    pub progress: Option<ProgressCallback>,
}

/// A resend in flight, and whether it has been reported.
type Resend = (Pending<std::result::Result<(), SendError>>, bool);

type BeforeSend<'a> = Box<dyn FnMut(&SignedAttempt) -> Result<()> + 'a>;

/// What an action decides while its transaction is landed.
pub(crate) struct Hooks<'a> {
    /// Builds the instructions for the `signing`th signature (0 first). May read the chain.
    pub prepare: Box<dyn FnMut(u32) -> Result<Prepared> + 'a>,
    /// Whether the unchanged transaction may be resent now. Asked only without a status.
    pub can_resend: Option<Box<dyn FnMut() -> Result<bool> + 'a>>,
    /// Asked before signing again: `false` ends the call with `deadline_error`, since every earlier
    /// version is known to have expired.
    pub can_sign_again: Option<Box<dyn FnMut() -> Result<bool> + 'a>>,
    pub deadline_error: Option<Box<dyn Fn() -> Error + 'a>>,
    /// Called with each signature before it is sent. An error stops the call: nothing was sent.
    pub before_send: Option<BeforeSend<'a>>,
    /// The label of the signature just prepared, when it differs from the spec's: it belongs to
    /// what `prepare` built.
    pub label: Option<Box<dyn Fn() -> TransactionLabel + 'a>>,
}

impl<'a> Hooks<'a> {
    pub fn new(prepare: impl FnMut(u32) -> Result<Prepared> + 'a) -> Self {
        Self {
            prepare: Box::new(prepare),
            can_resend: None,
            can_sign_again: None,
            deadline_error: None,
            before_send: None,
            label: None,
        }
    }
}

// --------------------------------------------------------------- statuses seen

/// The levels a transaction has been reported at, shared with its [`Finalization`].
#[derive(Default)]
pub(crate) struct Seen {
    levels: [bool; 3],
}

fn level_index(commitment: Commitment) -> usize {
    match commitment {
        Commitment::Processed => 0,
        Commitment::Confirmed => 1,
        Commitment::Finalized => 2,
    }
}

const LEVELS: [Commitment; 3] = [
    Commitment::Processed,
    Commitment::Confirmed,
    Commitment::Finalized,
];

/// Reports each level up to the one `status` shows that was not reported yet.
pub(crate) fn report_levels(
    seen: &Mutex<Seen>,
    progress: &Option<ProgressCallback>,
    transaction: u64,
    signature: Signature,
    status: &SignatureStatus,
) {
    let reached = level_index(status.commitment);
    for (index, level) in LEVELS.iter().enumerate().take(reached + 1) {
        let fresh = !std::mem::replace(&mut lock(seen).levels[index], true);
        if fresh {
            report(
                progress,
                Progress::Reached {
                    transaction,
                    signature,
                    commitment: *level,
                    slot: status.slot,
                },
            );
        }
    }
}

/// Waits for a landed transaction to be finalized.
#[derive(Clone)]
pub struct Finalization {
    inner: Arc<FinalizationState>,
}

struct FinalizationState {
    call: Call,
    transaction: u64,
    signature: Signature,
    progress: Option<ProgressCallback>,
    seen: Arc<Mutex<Seen>>,
    /// The slot, once the transaction is known to be finalized.
    finalized: Mutex<Option<u64>>,
}

impl Finalization {
    /// Waits until the transaction is finalized, and reports that to the action's progress
    /// callback the first time. Returns the slot the transaction ran in, or `None` when the call
    /// was aborted, or finalization was not seen within about two minutes.
    pub fn wait(&self) -> Option<u64> {
        let state = &self.inner;
        if let Some(slot) = *lock(&state.finalized) {
            return Some(slot);
        }
        for _ in 0..FINALIZATION_ROUNDS {
            state.call.sleep(state.call.env.poll).ok()?;
            let answer = state.call.statuses(&state.signature, None).ok()?;
            let Some(status) = answer.statuses.into_iter().flatten().next() else {
                continue;
            };
            if status.commitment == Commitment::Finalized {
                *lock(&state.finalized) = Some(status.slot);
                report_levels(
                    &state.seen,
                    &state.progress,
                    state.transaction,
                    state.signature,
                    &status,
                );
                return Some(status.slot);
            }
        }
        None
    }

    fn new(
        call: &Call,
        spec: &Spec<'_>,
        signature: Signature,
        seen: Arc<Mutex<Seen>>,
        status: &SignatureStatus,
    ) -> Self {
        // Its own reads and budget: the call that landed the transaction has ended by the time
        // this waits, and the slots it saw do not bind a look at one signature.
        let finalized = (status.commitment == Commitment::Finalized).then_some(status.slot);
        Self {
            inner: Arc::new(FinalizationState {
                call: call.with_fresh_budget(),
                transaction: spec.transaction,
                signature,
                progress: spec.progress.clone(),
                seen,
                finalized: Mutex::new(finalized),
            }),
        }
    }
}

impl fmt::Debug for Finalization {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Finalization").finish_non_exhaustive()
    }
}

// ------------------------------------------------------------------- landing

pub(crate) fn transaction_failed(
    signature: Signature,
    stage: FailureStage,
    failure: Option<TransactionFailure>,
    slot: Option<u64>,
    message: String,
    anchor: Option<u8>,
) -> Error {
    Error::TransactionFailed(Box::new(TransactionFailed {
        signature,
        stage,
        failure,
        slot,
        message,
        anchor,
    }))
}

/// How a transaction ended: it landed, or it can no longer land.
enum Resolution {
    Landed(SignatureStatus),
    Expired,
}

enum Next {
    /// Sign again.
    Again,
    Landed(Landed),
}

struct Lander<'a, 'h> {
    call: &'a Call,
    spec: &'a Spec<'a>,
    hooks: &'a mut Hooks<'h>,
    attempts: Vec<SignedAttempt>,
    start: Option<u64>,
    /// Signings made because an earlier version expired: they raise the price.
    expiries: u32,
    /// Whether the compute limit was doubled already.
    limit_raised: bool,
    seen: Arc<Mutex<Seen>>,
}

/// Lands one transaction, signing again only after the earlier version can no longer land.
///
/// # Errors
///
/// `TransactionFailed` for a failed simulation, a landed error, or when no version landed within
/// the signatures allowed; `SigningFailed` before anything is sent; `OutcomeUnknown` when the call
/// stopped with a signed transaction that may still land; `Aborted` when it was aborted with
/// nothing in flight; and whatever the hooks return.
pub(crate) fn land(call: &Call, spec: &Spec<'_>, hooks: &mut Hooks<'_>) -> Result<Landed> {
    let mut lander = Lander {
        call,
        spec,
        hooks,
        attempts: Vec::new(),
        start: None,
        expiries: 0,
        limit_raised: false,
        seen: Arc::default(),
    };
    let mut signing = 0u32;
    loop {
        match lander.once(signing)? {
            Next::Again => signing = signing.saturating_add(1),
            Next::Landed(landed) => return Ok(landed),
        }
    }
}

impl Lander<'_, '_> {
    fn unknown(&self, cause: Error) -> Error {
        Error::OutcomeUnknown(Box::new(OutcomeUnknown {
            attempts: self.attempts.clone(),
            cause,
            created: None,
        }))
    }

    fn last_signature(&self) -> Signature {
        self.attempts
            .last()
            .map(|a| a.signature)
            .unwrap_or_default()
    }

    fn once(&mut self, signing: u32) -> Result<Next> {
        let (call, spec) = (self.call, self.spec);
        let progress = &spec.progress;
        let transaction = spec.transaction;
        if spec.max_signings.is_some_and(|max| signing >= max) {
            let message = format!(
                "No version of the transaction landed after {signing} signatures; each expired."
            );
            let signature = self.last_signature();
            report(
                progress,
                Progress::Failed {
                    transaction,
                    signature: Some(signature),
                    stage: Some(FailureStage::Expiry),
                    failure: None,
                    message: message.clone(),
                },
            );
            return Err(transaction_failed(
                signature,
                FailureStage::Expiry,
                None,
                None,
                message,
                None,
            ));
        }
        if call.abort.is_aborted() {
            return Err(Error::Aborted);
        }
        if signing > 0 {
            if let Some(can) = self.hooks.can_sign_again.as_mut() {
                if !can()? {
                    return Err(match &self.hooks.deadline_error {
                        Some(error) => error(),
                        None => transaction_failed(
                            self.last_signature(),
                            FailureStage::Expiry,
                            None,
                            None,
                            "The deadline passed before any version landed.".into(),
                            None,
                        ),
                    });
                }
            }
        }

        let built = (self.hooks.prepare)(signing)?;
        let label = self
            .hooks
            .label
            .as_ref()
            .map_or(spec.label, |label| label());
        // The last signature allowed: a failure of compute is final, since no signing remains.
        let last_signing = spec
            .max_signings
            .is_some_and(|max| signing.saturating_add(1) >= max);
        let units = if self.limit_raised {
            built
                .compute_units
                .saturating_mul(2)
                .min(MAX_COMPUTE_UNIT_LIMIT)
        } else {
            built.compute_units
        };

        let start = match self.start {
            Some(start) => start,
            None if spec.fee_accounts.is_empty() => {
                let start = starting_price(0);
                self.start = Some(start);
                start
            }
            None => {
                // The price is an input, not evidence about a transaction: the read is repeated for
                // a short time, and when it still fails the price starts at its floor, so a lasting
                // failure delays a call by seconds, never by minutes.
                let fees = match call
                    .new_with_time(FEE_READ_TIME)
                    .recent_fees(&spec.fee_accounts)
                {
                    Ok(fees) => fees,
                    Err(Error::Aborted) => return Err(Error::Aborted),
                    Err(_) if call.abort.is_aborted() => return Err(Error::Aborted),
                    Err(_) => Vec::new(),
                };
                let start = starting_price(percentile_75(&fees));
                self.start = Some(start);
                start
            }
        };
        let price = price_for_signing(start, self.expiries, units, spec.fee_cap);
        let wanted = u128::from(start) << self.expiries.min(64);
        let blockhash = call.latest_blockhash(Commitment::Confirmed)?;

        let mut instructions = vec![
            ComputeBudgetInstruction::set_compute_unit_limit(units),
            ComputeBudgetInstruction::set_compute_unit_price(price),
        ];
        instructions.extend(built.instructions);
        let message = Message::new_with_blockhash(
            &instructions,
            Some(&spec.actor.payer_address),
            &blockhash.blockhash,
        );
        let signed = match sign(spec.actor, message) {
            Ok(signed) => signed,
            Err(text) => {
                report(
                    progress,
                    Progress::Failed {
                        transaction,
                        signature: None,
                        stage: None,
                        failure: None,
                        message: text.clone(),
                    },
                );
                return Err(if call.abort.is_aborted() {
                    Error::Aborted
                } else {
                    Error::SigningFailed(text)
                });
            }
        };
        if call.abort.is_aborted() {
            // Signed but never sent: it cannot land.
            return Err(Error::Aborted);
        }
        let signature = signed.signatures.first().copied().unwrap_or_default();
        let anchor = spec.anchor.as_ref().and_then(|(program, discriminator)| {
            signed.message.instructions.iter().position(|i| {
                signed
                    .message
                    .account_keys
                    .get(usize::from(i.program_id_index))
                    == Some(program)
                    && i.data.first() == Some(discriminator)
            })
        });
        let anchor = anchor.and_then(|i| u8::try_from(i).ok());
        let after_anchor = |failure: &TransactionFailure| matches!((anchor, failure.instruction), (Some(a), Some(i)) if i > a);
        let attempt = SignedAttempt {
            signature,
            last_valid_block_height: blockhash.last_valid_block_height,
        };
        self.attempts.push(attempt);
        let fee_lamports = total_fee(
            usize::from(signed.message.header.num_required_signatures),
            price,
            units,
        );
        report(
            progress,
            Progress::Signed {
                transaction,
                label,
                signing: signing.saturating_add(1),
                signature,
                blockhash: blockhash.blockhash,
                last_valid_block_height: blockhash.last_valid_block_height,
                compute_unit_limit: units,
                price_micro_lamports: price,
                fee_lamports,
                fee_payer: spec.actor.payer_address,
                capped: u128::from(price) < wanted,
            },
        );
        if let Some(before) = self.hooks.before_send.as_mut() {
            if let Err(error) = before(&attempt) {
                // Nothing was sent for this signature. Every earlier one is known to have expired.
                self.attempts.pop();
                return Err(error);
            }
        }

        // The first send, which is simulated, is waited for up to five seconds, and nothing is
        // resent before it has answered or that time is over. A simulation that fails within that
        // time ends the attempt: nothing of this version was sent, so signing again, or failing
        // with `landed: false`, cannot put two versions on the chain. After that time the
        // transaction counts as sent, and a failed simulation that arrives later is ignored: a
        // resend may have taken it to the chain, so only its status or its expiry decides. Any
        // other failure of the first send leaves it unknown whether the node took the
        // transaction, and the loop resends and watches the status.
        let signed = Arc::new(signed);
        let floor = call.floor(Commitment::Confirmed);
        let first = {
            let (transport, signed) = (Arc::clone(&call.env.transport), Arc::clone(&signed));
            Pending::spawn(&*call.env.scheduler, "send_transaction", move || {
                transport.send_transaction(
                    &signed,
                    SendOptions {
                        simulate: true,
                        min_context_slot: (floor > 0).then_some(floor),
                    },
                )
            })
        };
        let first = first.wait(&*call.env.scheduler, FIRST_SEND_WAIT, &call.abort);
        let accepted = match first {
            Ran::Aborted => return Err(self.unknown(Error::Aborted)),
            Ran::Answer(Err(SendError::SimulationFailed(failure)))
                if !failure.is_blockhash_not_found() && !failure.is_already_processed() =>
            {
                if failure.is_compute_exhausted()
                    && !self.limit_raised
                    && !last_signing
                    && !after_anchor(&failure)
                {
                    // A limit that is too low: sign again once with twice the limit.
                    self.limit_raised = true;
                    report(
                        progress,
                        Progress::Failed {
                            transaction,
                            signature: Some(signature),
                            stage: Some(FailureStage::Simulation),
                            failure: Some(failure),
                            message: "The simulation ran out of compute; signing again with twice \
                                      the limit."
                                .into(),
                        },
                    );
                    return Ok(Next::Again);
                }
                let message = format!("The transaction failed its simulation: {failure}");
                report(
                    progress,
                    Progress::Failed {
                        transaction,
                        signature: Some(signature),
                        stage: Some(FailureStage::Simulation),
                        failure: Some(failure.clone()),
                        message: message.clone(),
                    },
                );
                return Err(transaction_failed(
                    signature,
                    FailureStage::Simulation,
                    Some(failure),
                    None,
                    message,
                    anchor,
                ));
            }
            Ran::Answer(Ok(())) => true,
            _ => false,
        };
        report(
            progress,
            Progress::Sent {
                transaction,
                signature,
                accepted,
            },
        );

        let resends: RefCell<Vec<Resend>> = RefCell::default();
        let reported = Cell::new(0u32);
        // Reports the resends the node has taken, on the thread of the call. It runs at the start
        // of each round and before the status or the expiry is reported, so that a `Resent` is
        // never lost behind them. Nothing about a send is reported after that.
        let drain = || {
            for (pending, counted) in resends.borrow_mut().iter_mut() {
                if !*counted && matches!(pending.try_take(), Some(Some(Ok(())))) {
                    *counted = true;
                    reported.set(reported.get().saturating_add(1));
                    report(
                        progress,
                        Progress::Resent {
                            transaction,
                            signature,
                            resend: reported.get(),
                        },
                    );
                }
            }
        };
        let resolution = {
            let seen = Arc::clone(&self.seen);
            let hooks = &mut *self.hooks;
            resolve(
                call,
                &attempt,
                &mut |status| {
                    drain();
                    report_levels(&seen, progress, transaction, signature, status);
                },
                &mut |round| {
                    drain();
                    if round % 2 == 1 {
                        return Ok(());
                    }
                    if let Some(can) = hooks.can_resend.as_mut() {
                        if !can()? {
                            return Ok(());
                        }
                    }
                    // Not waited for: an earlier send that gets no answer does not hold back the
                    // next resend or the status polls, and a resend that fails changes nothing.
                    let (transport, signed) =
                        (Arc::clone(&call.env.transport), Arc::clone(&signed));
                    resends.borrow_mut().push((
                        Pending::spawn(&*call.env.scheduler, "send_transaction", move || {
                            transport.send_transaction(
                                &signed,
                                SendOptions {
                                    simulate: false,
                                    min_context_slot: None,
                                },
                            )
                        }),
                        false,
                    ));
                    Ok(())
                },
            )
        };
        let resolution = resolution.map_err(|error| self.unknown(error))?;
        let status = match resolution {
            Resolution::Expired => {
                drain();
                report(
                    progress,
                    Progress::Expired {
                        transaction,
                        signature,
                        last_valid_block_height: attempt.last_valid_block_height,
                    },
                );
                self.expiries = self.expiries.saturating_add(1);
                return Ok(Next::Again);
            }
            Resolution::Landed(status) => status,
        };
        if let Some(failure) = &status.error {
            if failure.is_compute_exhausted()
                && !self.limit_raised
                && !last_signing
                && !after_anchor(failure)
            {
                self.limit_raised = true;
                report(
                    progress,
                    Progress::Failed {
                        transaction,
                        signature: Some(signature),
                        stage: Some(FailureStage::Execution),
                        failure: Some(failure.clone()),
                        message: "The transaction ran out of compute; signing again with twice \
                                  the limit."
                            .into(),
                    },
                );
                return Ok(Next::Again);
            }
            let message = format!("The transaction landed with an error: {failure}");
            report(
                progress,
                Progress::Failed {
                    transaction,
                    signature: Some(signature),
                    stage: Some(FailureStage::Execution),
                    failure: Some(failure.clone()),
                    message: message.clone(),
                },
            );
            return Err(transaction_failed(
                signature,
                FailureStage::Execution,
                Some(failure.clone()),
                Some(status.slot),
                message,
                anchor,
            ));
        }
        Ok(Next::Landed(Landed {
            signature,
            signatures: self.attempts.iter().map(|a| a.signature).collect(),
            slot: status.slot,
            fee_lamports,
            finalization: Finalization::new(call, spec, signature, Arc::clone(&self.seen), &status),
        }))
    }
}

/// Signs `message`: the wallet first and alone, then, when the fee payer is another account, the
/// fee payer. Each signature is checked against the bytes that were built before the next signer
/// is asked, so a signature that does not fit is never sent and never trusted. One signer that is
/// both signs once.
pub(crate) fn sign(actor: &Actor, message: Message) -> std::result::Result<Transaction, String> {
    let bytes = message.serialize();
    let mut transaction = Transaction::new_unsigned(message);
    let required = usize::from(transaction.message.header.num_required_signatures);
    let keys = transaction
        .message
        .account_keys
        .get(..required)
        .ok_or("the message needs more signers than it has accounts")?
        .to_vec();
    let mut signers: Vec<(&dyn Signer, Address, &str)> =
        vec![(&*actor.wallet, actor.address, "wallet")];
    if actor.separate() {
        signers.push((&*actor.payer, actor.payer_address, "fee payer"));
    }
    let mut signed = vec![false; required];
    for (signer, address, role) in signers {
        let Some(position) = keys.iter().position(|key| *key == address) else {
            continue;
        };
        let signature = signer
            .try_sign_message(&bytes)
            .map_err(|error| format!("the {role} did not sign the transaction: {error}"))?;
        if !signature.verify(address.as_ref(), &bytes) {
            return Err(format!(
                "the {role}'s signature does not fit the transaction that was built"
            ));
        }
        transaction.signatures[position] = signature;
        signed[position] = true;
    }
    if signed.contains(&false) {
        return Err("a signer the transaction needs is not the wallet or the fee payer".into());
    }
    Ok(transaction)
}

/// Polls until `attempt` has landed (a status at confirmed or finalized) or can no longer land
/// (spec 7.2 "Resending"). `on_no_status` runs each round in which there is no status, to resend.
/// `on_status` sees each status.
fn resolve(
    call: &Call,
    attempt: &SignedAttempt,
    on_status: &mut dyn FnMut(&SignatureStatus),
    on_no_status: &mut dyn FnMut(u64) -> Result<()>,
) -> Result<Resolution> {
    // Two rules say when the finalized block is read again, whichever comes first:
    // - the slots of the answers: a block takes one slot at most, so once the highest slot seen
    //   has moved by the blocks that were left at the last read of the finalized block, the
    //   transaction can have expired. The slots move while the loop pauses or a request is held
    //   up, so this rule is not delayed by rate limits, slow requests or late timers;
    // - the planned pauses, counted from the scheduler, never from the local clock.
    // The status is asked first and the finalized block after it: the status answer is then at or
    // after the slot of that block, and the proof of expiry does not wait for another request.
    let poll = call.env.poll;
    let mut elapsed = Duration::ZERO;
    let mut next_finalized_read = Duration::ZERO;
    let mut high_slot = 0u64;
    let mut blocks_left: Option<i128> = None;
    let mut finalized_slot = 0u64;
    // The slot of the first finalized block seen past the last valid block height. From then on
    // every status answer at or after that slot that finds nothing proves the expiry: the
    // finalized block is not read again, so a status node that stays a few slots behind a newer
    // finalized block cannot keep the proof away.
    let mut expired_at: Option<u64> = None;
    let mut round = 0u64;
    loop {
        let answer = call.statuses(&attempt.signature, expired_at)?;
        high_slot = high_slot.max(answer.context_slot);
        let status = answer.statuses.into_iter().next().flatten();
        match &status {
            Some(status) => {
                on_status(status);
                if status.commitment >= Commitment::Confirmed {
                    return Ok(Resolution::Landed(status.clone()));
                }
            }
            None if expired_at.is_some_and(|at| answer.context_slot >= at) => {
                return Ok(Resolution::Expired);
            }
            None => {}
        }
        // Not confirmed yet: the expiry is looked for, also while a node shows the transaction as
        // processed (a processed status can stay for ever on a node that is behind). Only an
        // answer that finds nothing proves it.
        let slots_say_so = blocks_left
            .is_some_and(|left| i128::from(high_slot) - i128::from(finalized_slot) >= left);
        if expired_at.is_none() && (elapsed >= next_finalized_read || slots_say_so) {
            let finalized = call.finalized_block()?;
            high_slot = high_slot.max(finalized.slot);
            finalized_slot = finalized.slot;
            let left =
                i128::from(attempt.last_valid_block_height) - i128::from(finalized.block_height);
            blocks_left = Some(left);
            if left < 0 {
                expired_at = Some(finalized.slot);
                if status.is_none() && answer.context_slot >= finalized.slot {
                    return Ok(Resolution::Expired);
                }
            }
            next_finalized_read = elapsed
                + if left > 0 {
                    let blocks = u32::try_from(left).unwrap_or(u32::MAX);
                    MAX_QUIET.min(MIN_BLOCK_TIME.saturating_mul(blocks))
                } else {
                    poll
                };
        }
        if status.is_none() {
            on_no_status(round)?;
        }
        call.sleep(poll)?;
        elapsed = elapsed.saturating_add(poll);
        round = round.saturating_add(1);
    }
}

/// Waits until every attempt has landed or can no longer land, for pending commits (spec 7.2
/// "Pending commits"). Sends nothing. Returns the latest slot in which one landed without an
/// error, so that a later read of the Submission reflects it ("Old answers").
///
/// # Errors
///
/// `OutcomeUnknown` when a read fails or the call is aborted: they are still unresolved.
pub(crate) fn settle(call: &Call, attempts: &[SignedAttempt]) -> Result<Option<u64>> {
    let mut slot: Option<u64> = None;
    for attempt in attempts {
        match resolve(call, attempt, &mut |_| {}, &mut |_| Ok(())) {
            Ok(Resolution::Landed(status)) => {
                if status.error.is_none() {
                    slot = slot.max(Some(status.slot));
                }
            }
            Ok(Resolution::Expired) => {}
            Err(cause) => {
                return Err(Error::OutcomeUnknown(Box::new(OutcomeUnknown {
                    attempts: attempts.to_vec(),
                    cause,
                    created: None,
                })))
            }
        }
    }
    Ok(slot)
}
