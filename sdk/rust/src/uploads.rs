//! Writing a proof to its upload account (spec 7.5 "Proofs that are uploaded", 15.10): `solve`
//! opens the upload, writes the parts that differ until none does, and submits the proof from
//! there.

use solana_address::Address;

use crate::accounts::{
    decode_bounty, decode_proof_upload, decode_winner_record, derive_proof_upload,
    derive_winner_record, is_absent, won_this_instance,
};
use crate::actions::{
    bounty_full, bounty_instance_gone, expired_before_landing, invalid_state, spec, MAX_SIGNINGS,
};
use crate::batch::{land_all, Batch, End, Item};
use crate::client::Shared;
use crate::error::{Error, Result, StateReason, TransactionFailed};
use crate::instructions::{build_close_upload, build_resize_upload, build_write_upload};
use crate::landing::{land, report, Actor, Hooks};
use crate::programs::CLOCK;
use crate::progress::{Progress, TransactionLabel};
use crate::retry::{clock_of, Call};
use crate::transport::{AccountSnapshot, Commitment, Read};
use crate::types::{ActionOptions, BountyAccount, ProofUploadAccount, WinnerRecordAccount};

/// The most of a proof that one transaction writes: 1,232 bytes less everything else in it, the
/// compute budget pair included (`docs/compute.md`, "The largest upload transactions").
const CHUNK: usize = 967;
/// The same with a separate fee payer, which adds a signature and an address.
const CHUNK_WITH_FEE_PAYER: usize = 871;
/// The longest proof of a scheme that is uploaded, in bytes (spec 15.17).
pub(crate) const MAX_UPLOADED_PROOF: usize = 48_660;

/// The Bounty as it is now, when the proof can still win there; `None` when this wallet has won
/// this instance (spec 7.5, step 4). Everything else is an error.
pub(crate) fn still_open(
    bounty: &BountyAccount,
    current: Option<&AccountSnapshot>,
    record_address: &Address,
    record: Option<&AccountSnapshot>,
) -> Result<Option<BountyAccount>> {
    let held: Option<WinnerRecordAccount> = match decode_winner_record(record_address, record) {
        Ok(held) => Some(held),
        Err(refused) if is_absent(&refused) => None,
        Err(refused) => return Err(refused.into()),
    };
    if held.is_some_and(|held| won_this_instance(bounty, &held)) {
        return Ok(None);
    }
    let current = decode_bounty(&bounty.address, current)?;
    if current.created_slot != bounty.created_slot {
        // The instance the proof was made for is gone.
        return Err(bounty_instance_gone(bounty));
    }
    if current.winner_count >= current.max_winners {
        return Err(bounty_full());
    }
    Ok(Some(current))
}

/// One part of the proof.
struct Part {
    offset: usize,
    signings: u32,
    expiries: u32,
    transaction: u64,
    /// Whether it ran out of compute once: its limit is doubled from then on (spec 7.2).
    doubled: bool,
}

/// What [`Upload::write`] found.
pub(crate) enum Written {
    /// The upload holds the proof. `changed` says whether this call of `write` sent anything.
    Ready { changed: bool },
    /// This wallet has won the bounty meanwhile.
    AlreadyWon,
}

/// What one look at the chain shows.
struct Look {
    read: Read<Vec<Option<AccountSnapshot>>>,
    upload: Address,
}

impl Look {
    fn upload(&self) -> Result<Option<(ProofUploadAccount, &[u8])>> {
        let snapshot = self.read.value.get(3).and_then(Option::as_ref);
        match decode_proof_upload(&self.upload, snapshot) {
            Ok(found) => Ok(Some(found)),
            Err(refused) if is_absent(&refused) => Ok(None),
            Err(refused) => Err(refused.into()),
        }
    }
}

/// The upload of one proof, for the length of a `solve`.
pub(crate) struct Upload<'a> {
    shared: &'a Shared,
    call: &'a Call,
    actor: &'a Actor,
    bounty: &'a BountyAccount,
    options: &'a ActionOptions,
    fee_cap: u64,
    proof: &'a [u8],
    address: Address,
    chunk: usize,
    parts: Vec<Part>,
    opened: bool,
    /// The slot of the last transaction that landed: reads are at or after it.
    slot: Option<u64>,
}

impl<'a> Upload<'a> {
    pub fn new(
        shared: &'a Shared,
        call: &'a Call,
        actor: &'a Actor,
        bounty: &'a BountyAccount,
        options: &'a ActionOptions,
        fee_cap: u64,
        proof: &'a [u8],
    ) -> Self {
        let chunk = if actor.payer_address == actor.address {
            CHUNK
        } else {
            CHUNK_WITH_FEE_PAYER
        };
        let parts = (0..proof.len())
            .step_by(chunk)
            .map(|offset| Part {
                offset,
                signings: 0,
                expiries: 0,
                transaction: 0,
                doubled: false,
            })
            .collect();
        Self {
            shared,
            call,
            actor,
            bounty,
            options,
            fee_cap,
            proof,
            address: derive_proof_upload(&bounty.address, &actor.address).0,
            chunk,
            parts,
            opened: false,
            slot: None,
        }
    }

    /// The clock, the Bounty, the winner record and the upload, in one request. `None` when this
    /// wallet has won.
    fn look(&self) -> Result<Option<Look>> {
        let (record, _) = derive_winner_record(&self.bounty.address, &self.actor.address);
        let read = self.call.accounts(
            &[CLOCK, self.bounty.address, record, self.address],
            Commitment::Confirmed,
            self.slot,
        )?;
        let snapshot = |i: usize| read.value.get(i).and_then(Option::as_ref);
        if still_open(self.bounty, snapshot(1), &record, snapshot(2))?.is_none() {
            return Ok(None);
        }
        let now = clock_of(snapshot(0))?.now;
        if now >= self.bounty.reveal_deadline {
            return Err(expired_before_landing(self.bounty, now));
        }
        Ok(Some(Look {
            read,
            upload: self.address,
        }))
    }

    /// Opens the upload the first time, then writes until it holds the proof.
    pub fn write(&mut self) -> Result<Written> {
        if !self.opened {
            let Some(look) = self.look()? else {
                return Ok(Written::AlreadyWon);
            };
            let held = look.upload()?.map(|(upload, _)| upload.proof_len);
            if held != Some(self.proof.len()) {
                self.open(held)?;
            }
            self.opened = true;
        }
        let mut changed = false;
        loop {
            let Some(look) = self.look()? else {
                return Ok(Written::AlreadyWon);
            };
            let found = look.upload()?;
            let held =
                match &found {
                    Some((_, held)) if held.len() == self.proof.len() => *held,
                    _ => return Err(invalid_state(
                        StateReason::UploadChanged,
                        "Another client of this wallet closed or resized the proof upload while \
                         this call was using it.",
                    )),
                };
            let differ: Vec<usize> = self
                .parts
                .iter()
                .enumerate()
                .filter(|(_, part)| self.bytes(part) != range(held, part.offset, self.chunk))
                .map(|(index, _)| index)
                .collect();
            self.report_parts(differ.len());
            if differ.is_empty() {
                return Ok(Written::Ready { changed });
            }
            self.round(&differ)?;
            changed = true;
        }
    }

    /// The next look is at or after `slot`, in which a submission failed.
    pub fn look_from(&mut self, slot: Option<u64>) {
        self.slot = self.slot.max(slot);
    }

    fn bytes(&self, part: &Part) -> &'a [u8] {
        range(self.proof, part.offset, self.chunk)
    }

    fn report_parts(&self, missing: usize) {
        let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
        report(
            &self.options.on_progress,
            Progress::Uploaded {
                written: count(self.parts.len().saturating_sub(missing)),
                parts: count(self.parts.len()),
            },
        );
    }

    /// Brings the upload, which holds `held` bytes of proof or does not exist, to the size of the
    /// proof.
    fn open(&mut self, held: Option<usize>) -> Result<()> {
        let (bounty, solver) = (self.bounty.address, self.actor.address);
        let (call, address, len) = (self.call, self.address, self.proof.len());
        let mut hooks = Hooks::new(|signing| {
            let held = if signing == 0 {
                held
            } else {
                read_upload(call, &address, None)?.map(|upload| upload.proof_len)
            };
            build_resize_upload(&bounty, &solver, held, len)
        });
        let spec = self.spec(TransactionLabel::OpenProofUpload);
        let landed = land(call, &spec, &mut hooks)?;
        self.slot = self.slot.max(Some(landed.slot));
        Ok(())
    }

    fn spec(&self, label: TransactionLabel) -> crate::landing::Spec<'a> {
        // No accounts for the price: nobody else writes to an upload, so it starts at its floor.
        spec(
            self.shared,
            self.actor,
            self.options,
            label,
            Vec::new(),
            self.fee_cap,
            Some(MAX_SIGNINGS),
        )
    }

    /// Signs and lands one version of each part named.
    fn round(&mut self, indexes: &[usize]) -> Result<()> {
        let mut items = Vec::with_capacity(indexes.len());
        for index in indexes {
            let (proof, chunk) = (self.proof, self.chunk);
            let Some(part) = self.parts.get_mut(*index) else {
                continue;
            };
            if part.signings >= MAX_SIGNINGS {
                return Err(invalid_state(
                    StateReason::UploadIncomplete,
                    "A part of the proof is still not in the upload after three signatures for it.",
                ));
            }
            if part.signings == 0 {
                part.transaction = self.shared.next_transaction();
            }
            part.signings = part.signings.saturating_add(1);
            let offset = u32::try_from(part.offset).map_err(|_| Error::InvalidInput {
                field: "proof",
                message: "The proof is too large for an upload.".to_owned(),
            })?;
            let mut prepared = build_write_upload(
                &self.address,
                &self.actor.address,
                offset,
                range(proof, part.offset, chunk),
            );
            if part.doubled {
                prepared.compute_units = prepared.compute_units.saturating_mul(2);
            }
            items.push(Item {
                transaction: part.transaction,
                signing: part.signings,
                expiries: part.expiries,
                prepared,
            });
        }
        let batch = Batch {
            label: TransactionLabel::WriteProofUpload,
            actor: self.actor,
            fee_cap: self.fee_cap,
            progress: self.options.on_progress.clone(),
        };
        let ends = land_all(self.call, &batch, items)?;
        let mut stopped = None;
        for (index, end) in indexes.iter().zip(ends) {
            let Some(part) = self.parts.get_mut(*index) else {
                continue;
            };
            match end {
                End::Landed(slot) => self.slot = self.slot.max(Some(slot)),
                End::Expired => part.expiries = part.expiries.saturating_add(1),
                End::NotSigned => part.signings = part.signings.saturating_sub(1),
                End::Failed(failed) => {
                    if failed.failure.is_compute_exhausted() && !part.doubled {
                        part.doubled = true;
                    } else {
                        stopped = Some(failed);
                    }
                }
            }
        }
        let Some(failed) = stopped else {
            return Ok(());
        };
        // An upload that is gone or was cut makes a write fail: the next look says so, and is the
        // better answer.
        let failure = Error::TransactionFailed(Box::new(TransactionFailed {
            signature: failed.signature,
            message: failed.message(),
            stage: failed.stage,
            failure: Some(failed.failure),
            slot: failed.slot,
            anchor: None,
        }));
        match read_upload(self.call, &self.address, failed.slot) {
            Ok(Some(upload)) if upload.proof_len == self.proof.len() => Err(failure),
            Ok(_) => Ok(()),
            Err(_) => Err(failure),
        }
    }
}

/// At most `len` bytes of `data` from `offset`.
fn range(data: &[u8], offset: usize, len: usize) -> &[u8] {
    let end = offset.saturating_add(len).min(data.len());
    data.get(offset..end).unwrap_or_default()
}

/// The upload at `address`, or `None` when no account of the program is there.
pub(crate) fn read_upload(
    call: &Call,
    address: &Address,
    min_slot: Option<u64>,
) -> Result<Option<ProofUploadAccount>> {
    let read = call.accounts(&[*address], Commitment::Confirmed, min_slot)?;
    match decode_proof_upload(address, read.value.first().and_then(Option::as_ref)) {
        Ok((upload, _)) => Ok(Some(upload)),
        Err(refused) if is_absent(&refused) => Ok(None),
        Err(refused) => Err(refused.into()),
    }
}

/// Closes the upload of a `solve` that ended without a win, if there is one. An attempt: whatever
/// happens here, the call ends with its own result, and `recover_rent` can close it later.
pub(crate) fn close_after(
    shared: &Shared,
    call: &Call,
    actor: &Actor,
    bounty: &Address,
    options: &ActionOptions,
    fee_cap: u64,
) {
    let call = call.with_fresh_budget();
    let (address, _) = derive_proof_upload(bounty, &actor.address);
    if !matches!(read_upload(&call, &address, None), Ok(Some(_))) {
        return;
    }
    let mut hooks = Hooks::new(|_| Ok(build_close_upload(&actor.address, &address)));
    let spec = spec(
        shared,
        actor,
        options,
        TransactionLabel::CloseProofUpload,
        Vec::new(),
        fee_cap,
        Some(MAX_SIGNINGS),
    );
    let _ = land(&call, &spec, &mut hooks);
}
