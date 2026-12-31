//! What the proof-mode tests share: a bounty of scheme 1, provers that count their calls, and a
//! transport that drops, holds or hides what is sent.

use std::collections::HashSet;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use solana_address::Address;
use solana_signature::Signature;
use solana_transaction::Transaction;
use sudoku_bounty_sdk::*;

use crate::scene::*;
use crate::world::*;

/// The scheme with a native prover.
pub const SCHEME: u16 = 1;
/// How long the bounties of these tests take proofs, from the clock at the create.
pub const EXPIRES_IN: u64 = 7_200;
/// The expiry of a bounty made at the start of a test.
pub const EXPIRY: i64 = NOW + EXPIRES_IN as i64;

pub fn proof_schedule(scheme: u16) -> Schedule {
    Schedule::ProofRelative {
        scheme,
        expires_in: Duration::from_secs(EXPIRES_IN),
    }
}

impl Scene {
    pub fn proof_input(&self, scheme: u16, winners: u8, id: u64) -> CreateBounty {
        CreateBounty {
            board: puzzle(2),
            prize: self.prize(),
            winners,
            schedule: proof_schedule(scheme),
            id: Some(id),
        }
    }

    /// A proof-mode bounty of `scheme` on a 4x4 board, made through the client.
    #[track_caller]
    pub fn create_proof_with(&self, scheme: u16, winners: u8, id: u64) -> CreatedBounty {
        let created = self
            .client
            .create_bounty(self.proof_input(scheme, winners, id))
            .unwrap_or_else(|e| panic!("create_bounty failed: {e:?}"));
        self.label_bounty(&created.bounty);
        created
    }

    /// A proof-mode bounty of scheme 1.
    #[track_caller]
    pub fn create_proof(&self, winners: u8, id: u64) -> CreatedBounty {
        self.create_proof_with(SCHEME, winners, id)
    }

    /// A solver whose client has these provers registered.
    pub fn prover_solver(&self, name: &str, provers: &[Arc<dyn SolutionProver>]) -> Solver {
        let p = self.w.party(name, 10 * SOL);
        let mut builder = self.w.builder().wallet(p.signer());
        for prover in provers {
            builder = builder.prover(prover.clone());
        }
        let client = builder.build().expect("a client");
        if let (Some(program), Some(mint)) = (self.program(), self.mint) {
            self.w
                .label(&ata(&p.address, &program, &mint), &format!("{name}_ata"));
        }
        Solver { p, client }
    }

    /// A solver with the real prover, counted.
    pub fn real_solver(&self, name: &str) -> (Solver, Arc<Probe>) {
        let probe = Probe::real();
        let as_prover: Arc<dyn SolutionProver> = probe.clone();
        let solver = self.prover_solver(name, std::slice::from_ref(&as_prover));
        (solver, probe)
    }

    /// Writes a proof-mode Bounty without the program: a bounty of `scheme` with its 4x4 puzzle,
    /// at id `id`, with `won` winners.
    pub fn forge_proof(&self, id: u64, scheme: u16, winners: u8, won: u8, expiry: i64) -> Address {
        let mut spec = BountySpec::sol(self.creator.address, id, 2, givens(2));
        spec.mode = 1;
        spec.scheme = scheme;
        spec.max_winners = winners;
        spec.won = won;
        spec.claimed = won;
        spec.commit_deadline = 0;
        spec.reveal_deadline = expiry;
        spec.created_slot = self.w.slot();
        let extra = spec.prize * u64::from(winners - won);
        self.w.put_bounty(&spec, extra)
    }

    /// The winner record at the address of `solver` on `bounty`, as bytes, when there is one.
    pub fn record(&self, bounty: &Address, solver: &Address) -> Option<Vec<u8>> {
        let address = winner_pda(bounty, solver).0;
        self.w.account(&address).map(|a| a.data)
    }

    pub fn record_address(&self, bounty: &Address, solver: &Address) -> Address {
        winner_pda(bounty, solver).0
    }

    /// Every address a proof win may change.
    pub fn track_proof(&self, bounty: &Address, parties: &[&Address]) -> Vec<Address> {
        let mut out = self.track(bounty, parties);
        for p in parties {
            out.push(winner_pda(bounty, p).0);
        }
        out.sort();
        out.dedup();
        out
    }

    /// The balance changes of a win: the prize from the pot to the solver, the winner record's
    /// rent from the solver, a new token account's rent from the payer, and the fee.
    pub fn win_deltas(
        &self,
        bounty: &Address,
        solver: &Address,
        fee: i128,
        before: &Snapshot,
    ) -> Vec<(Address, Delta)> {
        let rent_r = i128::from(self.w.rent(WINNER_RECORD_LEN));
        let mut v = self.pay(bounty, solver, self.asset.prize());
        v.push((*solver, sol(-rent_r - fee)));
        v.push((winner_pda(bounty, solver).0, sol(rent_r)));
        if self.asset.is_token() {
            let account = self.ata_of(solver);
            let rent = i128::from(self.new_account_rent(before, &account));
            v.push((*solver, sol(-rent)));
            v.push((account, sol(rent)));
        }
        v
    }

    /// `solve` through the client, which must pay.
    #[track_caller]
    pub fn win(&self, solver: &Solver, bounty: &Address, solution: &[u8]) -> ProofResult {
        match solver.client.solve(bounty, solution) {
            Ok(SolveResult::Proved(proved)) => proved,
            other => panic!("expected a proved solve, got {other:?}"),
        }
    }
}

// ---------------------------------------------------------------------------- the provers

/// What a prover was given.
#[derive(Debug, Clone)]
pub struct Seen {
    pub box_side: u8,
    pub givens: Vec<u8>,
    pub solution: Vec<u8>,
    pub wallet: Address,
}

type Behave = dyn Fn(ProveInput<'_>) -> Result<Vec<u8>, ProverError> + Send + Sync;

/// A prover that counts its calls and keeps what it was given.
pub struct Probe {
    scheme: u16,
    sides: Vec<u8>,
    calls: AtomicUsize,
    seen: Mutex<Vec<Seen>>,
    behave: Box<Behave>,
}

impl Probe {
    pub fn new(
        scheme: u16,
        sides: &[u8],
        behave: impl Fn(ProveInput<'_>) -> Result<Vec<u8>, ProverError> + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(Self {
            scheme,
            sides: sides.to_vec(),
            calls: AtomicUsize::new(0),
            seen: Mutex::new(Vec::new()),
            behave: Box::new(behave),
        })
    }

    /// The real prover of scheme 1, counted.
    pub fn real() -> Arc<Self> {
        let real = ArkworksGroth16::new();
        Self::new(SCHEME, &[2, 3, 4], move |input| real.prove(input))
    }

    /// A prover of scheme 1 for every board size that answers with `behave`.
    pub fn answering(
        behave: impl Fn(ProveInput<'_>) -> Result<Vec<u8>, ProverError> + Send + Sync + 'static,
    ) -> Arc<Self> {
        Self::new(SCHEME, &[2, 3, 4], behave)
    }

    /// A prover of scheme 1 that must not be called.
    pub fn never() -> Arc<Self> {
        Self::answering(|_| Err(ProverError::Failed("this prover must not be called".into())))
    }

    pub fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }

    pub fn seen(&self) -> Vec<Seen> {
        lock(&self.seen).clone()
    }

    /// The proof of the real prover for another wallet, or another statement.
    pub fn real_proof(box_side: u8, givens: &[u8], solution: &[u8], wallet: Address) -> Vec<u8> {
        let abort = AbortSignal::new();
        ArkworksGroth16::new()
            .prove(ProveInput {
                box_side,
                givens,
                solution,
                wallet,
                abort: &abort,
            })
            .expect("a proof")
    }
}

impl SolutionProver for Probe {
    fn scheme(&self) -> u16 {
        self.scheme
    }

    fn supports(&self, box_side: u8) -> bool {
        self.sides.contains(&box_side)
    }

    fn prove(&self, input: ProveInput<'_>) -> Result<Vec<u8>, ProverError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        lock(&self.seen).push(Seen {
            box_side: input.box_side,
            givens: input.givens.to_vec(),
            solution: input.solution.to_vec(),
            wallet: input.wallet,
        });
        (self.behave)(input)
    }
}

pub fn dynamic(probe: &Arc<Probe>) -> Arc<dyn SolutionProver> {
    probe.clone()
}

// -------------------------------------------------------------------------- a faulty network

/// What happens to a signed transaction, by the order of distinct signatures.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Plan {
    /// It reaches the chain.
    Land,
    /// The node takes it and it never lands, resends included.
    Drop,
    /// The first send is lost; the first resend lands.
    DropFirstSend,
    /// The node takes it; it lands later, just before the next transaction that is sent.
    Hold,
    /// It lands, and no status ever shows it.
    Hide,
}

type Hook = Arc<dyn Fn(usize, usize) + Send + Sync>;

/// A transport that passes everything to another, except the transactions its plan holds back.
pub struct Faulty {
    inner: Arc<dyn Transport>,
    script: Mutex<Vec<Plan>>,
    signatures: Mutex<Vec<Signature>>,
    sends: Mutex<Vec<(usize, Transaction)>>,
    held: Mutex<Vec<Transaction>>,
    hidden: Mutex<HashSet<Signature>>,
    on_send: Mutex<Option<Hook>>,
    on_sent: Mutex<Option<Hook>>,
}

impl Faulty {
    pub fn new(inner: Arc<dyn Transport>, script: Vec<Plan>) -> Arc<Self> {
        Arc::new(Self {
            inner,
            script: Mutex::new(script),
            signatures: Mutex::new(Vec::new()),
            sends: Mutex::new(Vec::new()),
            held: Mutex::new(Vec::new()),
            hidden: Mutex::new(HashSet::new()),
            on_send: Mutex::new(None),
            on_sent: Mutex::new(None),
        })
    }

    /// Runs `hook(signing, nth)` before each send is handled: `signing` counts distinct
    /// signatures from 0, `nth` the sends of this signature from 1.
    pub fn on_send(&self, hook: impl Fn(usize, usize) + Send + Sync + 'static) {
        *lock(&self.on_send) = Some(Arc::new(hook));
    }

    /// Runs `hook(signing, nth)` after each send was handled.
    pub fn on_sent(&self, hook: impl Fn(usize, usize) + Send + Sync + 'static) {
        *lock(&self.on_sent) = Some(Arc::new(hook));
    }

    /// The distinct signatures sent so far, in order.
    pub fn signings(&self) -> usize {
        lock(&self.signatures).len()
    }

    /// Every transaction sent, with the index of its signing, resends included.
    pub fn sent(&self) -> Vec<(usize, Transaction)> {
        lock(&self.sends).clone()
    }

    /// The distinct transactions sent, the first send of each.
    pub fn distinct(&self) -> Vec<Transaction> {
        let mut seen = HashSet::new();
        self.sent()
            .into_iter()
            .filter(|(_, tx)| seen.insert(tx.signatures[0]))
            .map(|(_, tx)| tx)
            .collect()
    }

    fn release_held(&self) {
        let held: Vec<Transaction> = std::mem::take(&mut *lock(&self.held));
        for tx in held {
            lock(&self.hidden).insert(tx.signatures[0]);
            let _ = self.inner.send_transaction(
                &tx,
                SendOptions {
                    simulate: false,
                    min_context_slot: None,
                },
            );
        }
    }
}

impl Transport for Faulty {
    fn get_accounts(
        &self,
        addresses: &[Address],
        options: ReadOptions,
    ) -> Result<Read<Vec<Option<AccountSnapshot>>>, ReadError> {
        self.inner.get_accounts(addresses, options)
    }

    fn get_program_accounts(
        &self,
        program: &Address,
        filters: &[AccountFilter],
        options: ReadOptions,
    ) -> Result<Read<Vec<AccountSnapshot>>, ReadError> {
        self.inner.get_program_accounts(program, filters, options)
    }

    fn get_latest_blockhash(&self, commitment: Commitment) -> Result<LatestBlockhash, ReadError> {
        self.inner.get_latest_blockhash(commitment)
    }

    fn get_finalized_block(&self) -> Result<FinalizedBlock, ReadError> {
        self.inner.get_finalized_block()
    }

    fn send_transaction(
        &self,
        transaction: &Transaction,
        options: SendOptions,
    ) -> Result<(), SendError> {
        let signature = transaction.signatures[0];
        let (signing, nth) = {
            let mut signatures = lock(&self.signatures);
            let signing = match signatures.iter().position(|s| *s == signature) {
                Some(i) => i,
                None => {
                    signatures.push(signature);
                    signatures.len() - 1
                }
            };
            let mut sends = lock(&self.sends);
            let nth = sends.iter().filter(|(i, _)| *i == signing).count() + 1;
            sends.push((signing, transaction.clone()));
            (signing, nth)
        };
        let hook = lock(&self.on_send).clone();
        if let Some(hook) = hook {
            hook(signing, nth);
        }
        let plan = lock(&self.script)
            .get(signing)
            .copied()
            .unwrap_or(Plan::Land);
        let result = match plan {
            Plan::Drop => Ok(()),
            Plan::DropFirstSend if nth == 1 => Ok(()),
            Plan::Hold => {
                lock(&self.held).push(transaction.clone());
                Ok(())
            }
            Plan::Hide => {
                self.release_held();
                lock(&self.hidden).insert(signature);
                self.inner.send_transaction(transaction, options)
            }
            Plan::Land | Plan::DropFirstSend => {
                self.release_held();
                self.inner.send_transaction(transaction, options)
            }
        };
        let after = lock(&self.on_sent).clone();
        if let Some(hook) = after {
            hook(signing, nth);
        }
        result
    }

    fn get_signature_statuses(
        &self,
        signatures: &[Signature],
    ) -> Result<SignatureStatuses, ReadError> {
        let mut answer = self.inner.get_signature_statuses(signatures)?;
        let hidden = lock(&self.hidden);
        for (i, s) in signatures.iter().enumerate() {
            if hidden.contains(s) {
                if let Some(slot) = answer.statuses.get_mut(i) {
                    *slot = None;
                }
            }
        }
        Ok(answer)
    }

    fn get_recent_prioritization_fees(&self, accounts: &[Address]) -> Result<Vec<u64>, ReadError> {
        self.inner.get_recent_prioritization_fees(accounts)
    }
}

impl World {
    /// A client for `wallet` over a faulty network with these provers, and the network.
    pub fn faulty_client(
        &self,
        wallet: &Party,
        script: Vec<Plan>,
        provers: &[Arc<dyn SolutionProver>],
    ) -> (SudokuBountyClient, Arc<Faulty>) {
        let inner: Arc<dyn Transport> = self.recording().clone();
        let faulty = Faulty::new(inner, script);
        let mut builder = self
            .builder()
            .transport(faulty.clone())
            .wallet(wallet.signer());
        for prover in provers {
            builder = builder.prover(prover.clone());
        }
        (builder.build().expect("a client"), faulty)
    }
}

/// The proof bytes inside a `submit_proof_*` transaction: discriminator, a length, the proof.
pub fn proof_in(tx: &Transaction) -> Vec<u8> {
    let keys = &tx.message.account_keys;
    let ix = tx
        .message
        .instructions
        .iter()
        .find(|ix| keys[usize::from(ix.program_id_index)] == program_id())
        .expect("an instruction of the program");
    assert!(matches!(ix.data.first(), Some(9 | 10)), "a submit_proof_*");
    ix.data[1..].to_vec()
}

impl Scene {
    /// Rewrites the scheme of a bounty that exists, as the program stored it, and nothing else.
    /// The bounty keeps its address, so the winner record's bump and the token account's stay the
    /// same, which makes two limits of one bounty comparable.
    pub fn set_scheme(&self, bounty: &Address, scheme: u16) {
        let mut account = self.w.account(bounty).expect("the bounty exists");
        account.data[10..12].copy_from_slice(&scheme.to_le_bytes());
        self.w.put(bounty, account);
    }
}
