//! The client (spec 7.3).

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use solana_address::Address;
use solana_signer::Signer;

use crate::abort::{lock, AbortSignal};
use crate::error::{Error, Result};
use crate::landing::Actor;
use crate::provers::SolutionProver;
use crate::retry::{Call, Env};
use crate::rpc::RpcTransport;
use crate::stores::{MemorySolutionStore, SolutionFilter, SolutionStore, StoredSolution};
use crate::transport::{RealScheduler, Scheduler, Transport};
use crate::types::*;
use crate::{actions, reads};

const DEFAULT_POLL: Duration = Duration::from_secs(1);
const DEFAULT_READ_TIMEOUT: Duration = Duration::from_secs(120);

/// What the clones of a client share.
pub(crate) struct Shared {
    env: Arc<Env>,
    store: Arc<dyn SolutionStore>,
    /// Holds entries whose store failed, when the caller allows it.
    memory: Arc<dyn SolutionStore>,
    wallet: Option<Arc<dyn Signer + Send + Sync>>,
    fee_payer: Option<Arc<dyn Signer + Send + Sync>>,
    /// Commits in progress, by bounty and solver.
    pending: Mutex<HashSet<(Address, Address)>>,
    /// The latest slot in which a commit landed, by bounty and solver.
    landed: Mutex<HashMap<(Address, Address), u64>>,
    /// Proof uploads that a `solve` is using, by bounty and solver.
    uploading: Mutex<HashSet<(Address, Address)>>,
    next_transaction: AtomicU64,
    /// The provers registered, in order.
    provers: Vec<Arc<dyn SolutionProver>>,
}

impl Shared {
    pub fn call(&self, abort: &AbortSignal) -> Call {
        Call::new(Arc::clone(&self.env), abort.clone())
    }

    pub fn store(&self) -> &Arc<dyn SolutionStore> {
        &self.store
    }

    pub fn memory(&self) -> &Arc<dyn SolutionStore> {
        &self.memory
    }

    /// The store, and the memory store when it is another one.
    pub fn stores(&self) -> Vec<&Arc<dyn SolutionStore>> {
        let mut stores = vec![&self.store];
        if !Arc::ptr_eq(&self.store, &self.memory) {
            stores.push(&self.memory);
        }
        stores
    }

    /// The wallet's address, when there is a wallet that can tell it.
    pub fn wallet_address(&self) -> Option<Address> {
        self.wallet.as_ref()?.try_pubkey().ok()
    }

    pub fn actor(&self) -> Result<Actor> {
        let wallet = self.wallet.clone().ok_or(Error::WalletRequired)?;
        let address = wallet.try_pubkey().map_err(|_| Error::WalletRequired)?;
        let (payer, payer_address) = match &self.fee_payer {
            Some(payer) => {
                let payer_address = payer.try_pubkey().map_err(|_| Error::WalletRequired)?;
                (Arc::clone(payer), payer_address)
            }
            None => (Arc::clone(&wallet), address),
        };
        Ok(Actor {
            wallet,
            address,
            payer,
            payer_address,
        })
    }

    pub fn next_transaction(&self) -> u64 {
        self.next_transaction.fetch_add(1, Ordering::Relaxed)
    }

    /// Takes the guard on a commit; `false` when another one holds it.
    pub fn claim_pending(&self, key: (Address, Address)) -> bool {
        lock(&self.pending).insert(key)
    }

    pub fn release_pending(&self, key: &(Address, Address)) {
        lock(&self.pending).remove(key);
    }

    /// Takes the proof upload of `key` until the guard is dropped; `None` when a `solve` holds it.
    pub fn claim_upload(&self, key: (Address, Address)) -> Option<UploadGuard<'_>> {
        lock(&self.uploading)
            .insert(key)
            .then(|| UploadGuard { shared: self, key })
    }

    pub fn landed_slot(&self, key: &(Address, Address)) -> Option<u64> {
        lock(&self.landed).get(key).copied()
    }

    pub fn note_landed(&self, key: (Address, Address), slot: u64) {
        let mut landed = lock(&self.landed);
        let held = landed.entry(key).or_insert(slot);
        *held = (*held).max(slot);
    }

    /// The first prover registered for this scheme and board size.
    pub fn prover_for(&self, scheme: u16, box_side: u8) -> Option<Arc<dyn SolutionProver>> {
        self.provers
            .iter()
            .find(|prover| prover.scheme() == scheme && prover.supports(box_side))
            .cloned()
    }
}

/// Holds a proof upload for one call.
pub(crate) struct UploadGuard<'a> {
    shared: &'a Shared,
    key: (Address, Address),
}

impl Drop for UploadGuard<'_> {
    fn drop(&mut self) {
        lock(&self.shared.uploading).remove(&self.key);
    }
}

/// A client of the Sudoku Bounty program. Its calls block. Clones share one state, also between
/// threads: while one of them commits for a bounty and solver, another cannot.
///
/// Reads need no wallet. An action without one ends with
/// [`Error::WalletRequired`](crate::Error::WalletRequired).
#[derive(Clone)]
pub struct SudokuBountyClient {
    shared: Arc<Shared>,
}

impl fmt::Debug for SudokuBountyClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SudokuBountyClient").finish_non_exhaustive()
    }
}

/// Builds a [`SudokuBountyClient`]. It needs a transport or the URL of a node; everything else
/// has a default.
#[derive(Default)]
pub struct ClientBuilder {
    rpc_url: Option<String>,
    transport: Option<Arc<dyn Transport>>,
    wallet: Option<Arc<dyn Signer + Send + Sync>>,
    fee_payer: Option<Arc<dyn Signer + Send + Sync>>,
    store: Option<Arc<dyn SolutionStore>>,
    scheduler: Option<Arc<dyn Scheduler>>,
    poll_interval: Option<Duration>,
    read_timeout: Option<Duration>,
    provers: Vec<Arc<dyn SolutionProver>>,
}

impl ClientBuilder {
    /// The node to talk to.
    pub fn rpc_url(self, url: impl Into<String>) -> Self {
        Self {
            rpc_url: Some(url.into()),
            ..self
        }
    }

    /// The network, in place of a node's URL.
    pub fn transport(self, transport: Arc<dyn Transport>) -> Self {
        Self {
            transport: Some(transport),
            ..self
        }
    }

    /// The wallet that acts as creator or solver. It deposits prizes, pays the rent of the
    /// program's accounts and, unless there is a separate fee payer, the fees.
    pub fn wallet(self, wallet: Arc<dyn Signer + Send + Sync>) -> Self {
        Self {
            wallet: Some(wallet),
            ..self
        }
    }

    /// A separate fee payer. It pays the fees and the rent of a token account that a claim or a
    /// close creates. It never acts as creator or solver.
    pub fn fee_payer(self, fee_payer: Arc<dyn Signer + Send + Sync>) -> Self {
        Self {
            fee_payer: Some(fee_payer),
            ..self
        }
    }

    /// Where solutions are kept between commit and reveal. Default: in memory, lost when the
    /// process ends. One store must hold the solutions of one cluster only.
    pub fn store(self, store: Arc<dyn SolutionStore>) -> Self {
        Self {
            store: Some(store),
            ..self
        }
    }

    /// All waiting. Default: real time.
    pub fn scheduler(self, scheduler: Arc<dyn Scheduler>) -> Self {
        Self {
            scheduler: Some(scheduler),
            ..self
        }
    }

    /// The pause between two looks at a transaction's status. Default: a second.
    pub fn poll_interval(self, interval: Duration) -> Self {
        Self {
            poll_interval: Some(interval),
            ..self
        }
    }

    /// How long a call repeats failed reads in all before it ends. Default: two minutes. A
    /// commit and a reveal that know their deadline repeat until then instead.
    pub fn read_timeout(self, timeout: Duration) -> Self {
        Self {
            read_timeout: Some(timeout),
            ..self
        }
    }

    /// Registers a prover for `solve` in proof mode. Without one for a bounty's scheme and board
    /// size, everything but proving works, and `solve` ends with
    /// [`Error::ProverRequired`](crate::Error::ProverRequired). With the feature `arkworks`,
    /// [`ArkworksGroth16`](crate::ArkworksGroth16) proves scheme 1, and with `plonky3`
    /// [`Plonky3Stark`](crate::Plonky3Stark) proves scheme 5. When several fit, the first
    /// registered is used.
    pub fn prover(mut self, prover: Arc<dyn SolutionProver>) -> Self {
        self.provers.push(prover);
        self
    }

    /// The client.
    ///
    /// # Errors
    ///
    /// [`Error::InvalidInput`](crate::Error::InvalidInput) without a transport and a URL, or with
    /// both.
    pub fn build(self) -> Result<SudokuBountyClient> {
        let transport = match (self.transport, self.rpc_url) {
            (Some(transport), None) => transport,
            (None, Some(url)) => Arc::new(RpcTransport::new(url)),
            (Some(_), Some(_)) => {
                return Err(Error::InvalidInput {
                    field: "transport",
                    message: "give a transport or the URL of a node, not both".to_owned(),
                })
            }
            (None, None) => {
                return Err(Error::InvalidInput {
                    field: "transport",
                    message: "give a transport or the URL of a node".to_owned(),
                })
            }
        };
        let memory: Arc<dyn SolutionStore> = Arc::new(MemorySolutionStore::new());
        let store = self.store.unwrap_or_else(|| Arc::clone(&memory));
        let scheduler = self.scheduler.unwrap_or_else(|| Arc::new(RealScheduler));
        Ok(SudokuBountyClient {
            shared: Arc::new(Shared {
                env: Arc::new(Env {
                    transport,
                    scheduler,
                    poll: self.poll_interval.unwrap_or(DEFAULT_POLL),
                    read_timeout: self.read_timeout.unwrap_or(DEFAULT_READ_TIMEOUT),
                }),
                store,
                memory,
                wallet: self.wallet,
                fee_payer: self.fee_payer,
                pending: Mutex::default(),
                landed: Mutex::default(),
                uploading: Mutex::default(),
                next_transaction: AtomicU64::new(1),
                provers: self.provers,
            }),
        })
    }
}

impl SudokuBountyClient {
    /// A client over the node at `rpc_url`. `wallet` acts and pays.
    ///
    /// The default store keeps solutions in memory: a solution, and with it the prize, is lost
    /// when the process ends between a commit and its reveal. Use the
    /// [`builder`](Self::builder) with a [`FileSolutionStore`](crate::FileSolutionStore) when it
    /// may.
    pub fn new(rpc_url: impl Into<String>, wallet: impl Signer + Send + Sync + 'static) -> Self {
        let transport: Arc<dyn Transport> = Arc::new(RpcTransport::new(rpc_url));
        match Self::builder()
            .transport(transport)
            .wallet(Arc::new(wallet))
            .build()
        {
            Ok(client) => client,
            // A transport is given and nothing else can fail.
            Err(error) => unreachable!("a client over a transport builds: {error}"),
        }
    }

    /// Builds a client piece by piece.
    pub fn builder() -> ClientBuilder {
        ClientBuilder::default()
    }

    /// The store of the solutions.
    pub fn store(&self) -> &Arc<dyn SolutionStore> {
        &self.shared.store
    }

    /// Creates a bounty and deposits its prizes. The board, the schedule, the mint and the
    /// creator's token account are checked before anything is signed.
    ///
    /// For a token prize, `per_winner` is in base units (see
    /// [`describe_asset`](Self::describe_asset) for the decimals). The creator's associated
    /// token account for the mint must exist and hold the whole pool, `per_winner` times
    /// `winners`: the SDK does not create it for a create, and refuses with
    /// [`Error::TokenAccount`](crate::Error::TokenAccount) when it is missing or short.
    ///
    /// When it ends with [`Error::OutcomeUnknown`](crate::Error::OutcomeUnknown), the error
    /// carries the bounty's address and `id`. Call again with that `id`, never without one, which
    /// could fund a second bounty.
    pub fn create_bounty(&self, input: CreateBounty) -> Result<CreatedBounty> {
        self.create_bounty_with(input, &ActionOptions::default())
    }

    /// [`create_bounty`](Self::create_bounty) with options.
    pub fn create_bounty_with(
        &self,
        input: CreateBounty,
        options: &ActionOptions,
    ) -> Result<CreatedBounty> {
        actions::create_bounty(&self.shared, input, options)
    }

    /// Commits a solution. It is checked and stored before anything is signed, and commits sent
    /// earlier for this bounty are waited for first. A solution that differs from the one
    /// committed before is refused with
    /// [`Error::ReplaceRequired`](crate::Error::ReplaceRequired); use
    /// [`commit_with`](Self::commit_with) and [`Replace`] to agree to a replacement.
    ///
    /// With the default memory store the solution, and with it the prize, is lost when the
    /// process ends before the reveal. Build the client with a
    /// [`FileSolutionStore`](crate::FileSolutionStore) to keep it. Repeating a commit with the
    /// same solution is safe: when one landed, nothing is sent.
    pub fn commit(&self, bounty: &Address, solution: &[u8]) -> Result<CommitResult> {
        self.commit_with(Commit::new(*bounty, solution), &ActionOptions::default())
    }

    /// [`commit`](Self::commit) with its optional inputs and options.
    pub fn commit_with(&self, input: Commit<'_>, options: &ActionOptions) -> Result<CommitResult> {
        actions::commit(&self.shared, input, options)
    }

    /// Waits until reveals are open by the chain's finalized clock, then reveals the stored
    /// solution, and claims the prize in the same transaction when it can be paid at once: when
    /// the Submission's sequence number is below the number of winners. When the claim fails, the
    /// reveal is sent alone. A later prize is claimed with [`claim`](Self::claim) from the reveal
    /// deadline; [`RevealResult::claim_due`] says whether a claim is still to be made.
    ///
    /// The wait ends when reveals open. It ends with [`Error::WrongPhase`](crate::Error::WrongPhase)
    /// at the reveal deadline, and with [`Error::Aborted`](crate::Error::Aborted) when the abort
    /// signal of the options is aborted. Once the clock has been read, reads that fail are repeated
    /// until the reveal deadline.
    /// `wait_for_opening: false` in [`Reveal`] ends a call before reveals open with `WrongPhase`
    /// at once.
    pub fn reveal(&self, bounty: &Address) -> Result<RevealResult> {
        self.reveal_with(Reveal::new(*bounty), &ActionOptions::default())
    }

    /// [`reveal`](Self::reveal) with its optional inputs and options.
    pub fn reveal_with(&self, input: Reveal<'_>, options: &ActionOptions) -> Result<RevealResult> {
        actions::reveal(&self.shared, input, options)
    }

    /// Solves a bounty, by its mode. In commit-reveal it is [`commit`](Self::commit), and the
    /// caller goes on with [`reveal`](Self::reveal). In proof mode it proves, submits and is paid
    /// in one call: it refuses before proving a wallet that has won it, a bounty that has expired
    /// or is full, a wrong solution, a scheme without a registered prover for the board size and,
    /// for a token, a token account that cannot be paid; then proves on a thread of its own, and
    /// signs again until the expiry. A win of this wallet that the call did not land itself, seen
    /// in the winner record, is a success with [`ProofOutcome::WonEarlier`](crate::ProofOutcome)
    /// and no signature. The solution is never stored, sent or reported.
    ///
    /// The proof of a scheme with [`ProofScheme::uploaded`](crate::ProofScheme::uploaded) does not
    /// fit one transaction. It is written to an upload account of the wallet first, in about 50
    /// transactions, and the one that submits it closes the upload. The wallet needs its rent for
    /// that time, about 0.126 SOL. A call that ends without a win closes the upload, except after an
    /// abort, a lost connection, an unknown outcome, a refused signature, or when another client of
    /// the wallet changed it: [`recover_rent`](Self::recover_rent) then does. After
    /// [`Error::OutcomeUnknown`](crate::Error::OutcomeUnknown) wait until its `attempts` can no
    /// longer land before calling either again: both change the upload, and a submission that is
    /// still on its way then fails.
    pub fn solve(&self, bounty: &Address, solution: &[u8]) -> Result<SolveResult> {
        self.solve_with(Solve::new(*bounty, solution), &ActionOptions::default())
    }

    /// [`solve`](Self::solve) with its optional inputs and options.
    pub fn solve_with(&self, input: Solve<'_>, options: &ActionOptions) -> Result<SolveResult> {
        actions::solve(&self.shared, input, options)
    }

    /// Pays the wallet's own prize. It does not wait: before the prize can be paid it ends with
    /// [`Error::WrongPhase`](crate::Error::WrongPhase) (with a sequence number not below the number
    /// of winners, it can be paid from the reveal deadline), or with [`Error::InvalidState`](crate::Error::InvalidState) when the
    /// Submission has not been revealed.
    pub fn claim(&self, bounty: &Address) -> Result<ClaimResult> {
        self.claim_with(
            Claim {
                bounty: *bounty,
                solver: None,
            },
            &ActionOptions::default(),
        )
    }

    /// Pays the prize of the wallet or of another winner, with options. The prize goes only to
    /// the winner: a token goes to their associated token account, which is created when it is
    /// missing.
    pub fn claim_with(&self, input: Claim, options: &ActionOptions) -> Result<ClaimResult> {
        actions::claim(&self.shared, input, options)
    }

    /// Returns unwon prizes to the creator, and closes the bounty once every winner is paid. It
    /// does not wait: before the reveal deadline, in proof mode the expiry, it ends with
    /// [`Error::WrongPhase`](crate::Error::WrongPhase), unless every prize is paid already. From
    /// that deadline it refunds what was not won; while winners are unpaid the accounts stay
    /// open, and the result says how many are unpaid (`closed` is false) until they are claimed.
    pub fn close_bounty(&self, bounty: &Address) -> Result<CloseBountyResult> {
        self.close_bounty_with(bounty, &ActionOptions::default())
    }

    /// [`close_bounty`](Self::close_bounty) with options.
    pub fn close_bounty_with(
        &self,
        bounty: &Address,
        options: &ActionOptions,
    ) -> Result<CloseBountyResult> {
        actions::close_bounty(&self.shared, bounty, options)
    }

    /// Closes the wallet's Submission on a bounty when it will never be paid, or its winner record
    /// once that bounty instance is gone, and returns the rent; the result says which. A
    /// Submission that can still be revealed or paid, and a record whose bounty instance still
    /// exists, are refused. When the wallet holds one of each at the bounty's addresses, a call
    /// closes the Submission and the next one the record.
    ///
    /// A proof upload of the wallet on the bounty is closed before either, at any time. While a
    /// `solve` of this client uses it, the call ends with
    /// [`Error::UploadInUse`](crate::Error::UploadInUse). A `solve` of another client, on another
    /// device say, cannot be seen from here: closing its upload ends it without a win. The same
    /// holds for a submission of an earlier call whose outcome is unknown, while it can still land.
    pub fn recover_rent(&self, bounty: &Address) -> Result<RecoverRentResult> {
        self.recover_rent_with(bounty, &ActionOptions::default())
    }

    /// [`recover_rent`](Self::recover_rent) with options.
    pub fn recover_rent_with(
        &self,
        bounty: &Address,
        options: &ActionOptions,
    ) -> Result<RecoverRentResult> {
        actions::recover_rent(&self.shared, bounty, options)
    }

    /// A bounty's status, with the wallet's own Submission and next action.
    pub fn status(&self, bounty: &Address) -> Result<BountyStatus> {
        self.status_with(bounty, &StatusOptions::default())
    }

    /// [`status`](Self::status) with options.
    pub fn status_with(&self, bounty: &Address, options: &StatusOptions) -> Result<BountyStatus> {
        reads::status(&self.shared, bounty, options)
    }

    /// The bounties that match, in both modes unless the filter names one. Accounts this SDK cannot
    /// handle are left out: those of another layout version, of an unknown admission mode, or
    /// malformed. A bounty whose scheme has no registered prover is listed all the same. A solver
    /// can still enter a bounty in the [`BountyPhase::Commit`] or [`BountyPhase::Open`] phase only:
    /// filter on them to find bounties to solve.
    pub fn list_bounties(&self, filter: &BountyFilter) -> Result<Vec<BountyStatus>> {
        self.list_bounties_with(filter, &AbortSignal::new())
    }

    /// [`list_bounties`](Self::list_bounties) with an abort signal.
    pub fn list_bounties_with(
        &self,
        filter: &BountyFilter,
        abort: &AbortSignal,
    ) -> Result<Vec<BountyStatus>> {
        reads::list_bounties(&self.shared, filter, abort)
    }

    /// The Submissions on a bounty, by sequence number. Those of an earlier bounty at the same
    /// address are left out.
    pub fn list_submissions(&self, bounty: &Address) -> Result<Vec<SubmissionListing>> {
        self.list_submissions_with(bounty, &AbortSignal::new())
    }

    /// [`list_submissions`](Self::list_submissions) with an abort signal.
    pub fn list_submissions_with(
        &self,
        bounty: &Address,
        abort: &AbortSignal,
    ) -> Result<Vec<SubmissionListing>> {
        reads::list_submissions(&self.shared, bounty, abort)
    }

    /// Winner records: by bounty, the winners of that proof-mode bounty's instance; by solver, the
    /// records whose rent can be recovered, those whose bounty instance no longer exists.
    /// Malformed accounts are left out, and so is a record whose address holds a Bounty this SDK
    /// cannot read.
    pub fn list_winner_records(
        &self,
        filter: &WinnerRecordFilter,
    ) -> Result<Vec<WinnerRecordListing>> {
        self.list_winner_records_with(filter, &AbortSignal::new())
    }

    /// [`list_winner_records`](Self::list_winner_records) with an abort signal.
    pub fn list_winner_records_with(
        &self,
        filter: &WinnerRecordFilter,
        abort: &AbortSignal,
    ) -> Result<Vec<WinnerRecordListing>> {
        reads::list_winner_records(&self.shared, filter, abort)
    }

    /// The proof uploads of a solver, on every bounty: those a `solve` is writing now, and forgotten
    /// ones, whose rent [`recover_rent`](Self::recover_rent) returns. Malformed accounts are left
    /// out.
    pub fn list_proof_uploads(&self, solver: &Address) -> Result<Vec<ProofUploadAccount>> {
        self.list_proof_uploads_with(solver, &AbortSignal::new())
    }

    /// [`list_proof_uploads`](Self::list_proof_uploads) with an abort signal.
    pub fn list_proof_uploads_with(
        &self,
        solver: &Address,
        abort: &AbortSignal,
    ) -> Result<Vec<ProofUploadAccount>> {
        reads::list_proof_uploads(&self.shared, solver, abort)
    }

    /// Describes a mint: its token program, decimals, authorities and extensions.
    pub fn describe_asset(&self, mint: &Address) -> Result<AssetDescription> {
        self.describe_asset_with(mint, &AbortSignal::new())
    }

    /// [`describe_asset`](Self::describe_asset) with an abort signal.
    pub fn describe_asset_with(
        &self,
        mint: &Address,
        abort: &AbortSignal,
    ) -> Result<AssetDescription> {
        reads::describe_asset(&self.shared, mint, abort)
    }

    /// Deletes the stored solutions that will not be needed any more, and returns them. An entry
    /// goes only when finalized state shows that its bounty is gone, was created again, is refunded
    /// or is past its reveal deadline, or, once commits have closed, that this solver's Submission
    /// no longer holds that commitment (it was replaced, revealed, paid or closed). One whose
    /// commit is pending stays (`docs/spec.md` 8, "Stored solutions").
    ///
    /// One store must hold the solutions of one cluster only: a bounty of another cluster does not
    /// exist on the one this client is connected to, so its entries would be deleted.
    pub fn prune_solutions(&self, filter: &SolutionFilter) -> Result<Vec<StoredSolution>> {
        self.prune_solutions_with(filter, &AbortSignal::new())
    }

    /// [`prune_solutions`](Self::prune_solutions) with an abort signal.
    pub fn prune_solutions_with(
        &self,
        filter: &SolutionFilter,
        abort: &AbortSignal,
    ) -> Result<Vec<StoredSolution>> {
        reads::prune_solutions(&self.shared, filter, abort)
    }

    /// The forms of the actions that return instructions.
    pub fn instructions(&self) -> Instructions<'_> {
        Instructions { client: self }
    }
}

/// The actions as instructions: they read the chain and check what the actions check before
/// signing, except where said, and sign and send nothing. The wallet and the fee payer appear as
/// signers in the instructions.
///
/// `create_bounty_*`, `claim_*`, `close_bounty_*`, `submit_proof_*`, `close_submission`,
/// `close_winner_record` and `close_proof_upload` in the docs below are the names of the program's instructions: each form
/// picks the SOL or the token one itself.
pub struct Instructions<'a> {
    client: &'a SudokuBountyClient,
}

impl Instructions<'_> {
    /// `create_bounty_*`.
    pub fn create_bounty(&self, input: &CreateBounty) -> Result<BuiltCreate> {
        actions::built_create(&self.client.shared, input)
    }

    /// `commit`. It neither looks for a solution committed before nor for a pending commit, and
    /// stores nothing: keep the solution yourself.
    pub fn commit(&self, bounty: &Address, solution: &[u8]) -> Result<BuiltInstructions> {
        actions::built_commit(&self.client.shared, bounty, solution)
    }

    /// `reveal`, with the claim when the prize can be paid at once. It ends with
    /// [`Error::WrongPhase`](crate::Error::WrongPhase) unless reveals are open by the chain's
    /// finalized clock. Without a solution it uses the stored one.
    pub fn reveal(&self, input: &Reveal<'_>) -> Result<BuiltInstructions> {
        actions::built_reveal(&self.client.shared, input)
    }

    /// `claim_*`, with the creation of the winner's token account when it is missing.
    pub fn claim(&self, input: &Claim) -> Result<BuiltInstructions> {
        actions::built_claim(&self.client.shared, input)
    }

    /// `close_bounty_*`, with the creation of the creator's token account when it is missing and
    /// tokens come back.
    pub fn close_bounty(&self, bounty: &Address) -> Result<BuiltInstructions> {
        actions::built_close(&self.client.shared, bounty)
    }

    /// In commit-reveal, [`commit`](Self::commit). In proof mode, `submit_proof_*` with the
    /// creation of the solver's token account when it is missing: it makes the checks of `solve`,
    /// proves in the calling thread, and stores nothing. The instruction data holds the proof, never
    /// the solution. A scheme whose proof is uploaded is refused before proving, with
    /// [`StateReason::UploadRequired`](crate::StateReason::UploadRequired): use
    /// [`solve`](SudokuBountyClient::solve).
    pub fn solve(&self, bounty: &Address, solution: &[u8]) -> Result<BuiltInstructions> {
        actions::built_solve(&self.client.shared, bounty, solution)
    }

    /// `close_proof_upload`, `close_submission` or `close_winner_record`: what [`recover_rent`] would close.
    ///
    /// [`recover_rent`]: SudokuBountyClient::recover_rent
    pub fn recover_rent(&self, bounty: &Address) -> Result<BuiltInstructions> {
        actions::built_recover(&self.client.shared, bounty)
    }
}
