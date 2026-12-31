//! A bounty under test: the world, the asset, the creator, and the arithmetic of who pays whom.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use solana_address::Address;
use sudoku_bounty_sdk::*;

use crate::world::*;

pub struct Solver {
    pub p: Party,
    pub client: SudokuBountyClient,
}

impl Solver {
    pub fn address(&self) -> Address {
        self.p.address
    }
}

pub struct Scene {
    pub w: World,
    pub asset: Asset,
    pub mint: Option<Address>,
    pub creator: Party,
    pub client: SudokuBountyClient,
}

/// The deadlines of a bounty made at `NOW` with the default schedule.
pub const CD: i64 = NOW + COMMIT_FOR as i64;
pub const OPENS: i64 = CD + GAP;
pub const RD: i64 = OPENS + REVEAL_FOR as i64;

pub fn default_deadlines() -> Deadlines {
    Deadlines {
        commit_deadline: CD,
        reveal_opens: OPENS,
        reveal_deadline: RD,
    }
}

pub fn schedule() -> Schedule {
    Schedule::Relative {
        commit_for: Duration::from_secs(COMMIT_FOR),
        reveal_for: Duration::from_secs(REVEAL_FOR),
    }
}

impl Scene {
    pub fn new(asset: Asset) -> Self {
        Self::with_mint(asset, asset.mint_spec())
    }

    /// A scene whose token is described by `spec` (`None` for SOL). The creator holds
    /// `CREATOR_TOKENS` of it in the associated token account.
    pub fn with_mint(asset: Asset, spec: Option<MintSpec>) -> Self {
        Self::in_world(World::new(), asset, spec)
    }

    /// A scene over the devnet build, which accepts proof-mode bounties.
    pub fn devnet(asset: Asset) -> Self {
        Self::in_world(World::devnet(), asset, asset.mint_spec())
    }

    fn in_world(w: World, asset: Asset, spec: Option<MintSpec>) -> Self {
        let creator = w.party("creator", 100 * SOL);
        let mint = spec.map(|s| w.add_mint(&s));
        if let Some(mint) = mint {
            let program = asset.program().expect("a token asset");
            let a = w.fund_ata(&program, &mint, &creator.address, CREATOR_TOKENS);
            w.label(&a, "creator_ata");
        }
        let client = w.client(&creator);
        Self {
            w,
            asset,
            mint,
            creator,
            client,
        }
    }

    pub fn program(&self) -> Option<Address> {
        self.asset.program()
    }

    pub fn prize(&self) -> Prize {
        self.w.prize_of(self.asset, self.mint, self.asset.prize())
    }

    pub fn input(&self, winners: u8, id: u64) -> CreateBounty {
        CreateBounty {
            board: puzzle(2),
            prize: self.prize(),
            winners,
            schedule: schedule(),
            id: Some(id),
        }
    }

    /// Creates a bounty with the default schedule and a 4x4 board, through the client.
    pub fn create(&self, winners: u8, id: u64) -> CreatedBounty {
        let created = self
            .client
            .create_bounty(self.input(winners, id))
            .unwrap_or_else(|e| panic!("create_bounty failed: {e:?}"));
        self.label_bounty(&created.bounty);
        created
    }

    pub fn label_bounty(&self, bounty: &Address) {
        self.w.label(bounty, "bounty");
        if let (Some(p), Some(m)) = (self.program(), self.mint) {
            self.w.label(&ata(bounty, &p, &m), "vault");
        }
    }

    pub fn solver(&self, name: &str) -> Solver {
        let p = self.w.party(name, 10 * SOL);
        let client = self.w.client(&p);
        if let (Some(program), Some(mint)) = (self.program(), self.mint) {
            self.w
                .label(&ata(&p.address, &program, &mint), &format!("{name}_ata"));
        }
        Solver { p, client }
    }

    // ---- who holds what ----

    pub fn ata_of(&self, owner: &Address) -> Address {
        ata(
            owner,
            &self.program().expect("a token asset"),
            &self.mint.expect("a token asset"),
        )
    }

    pub fn vault(&self, bounty: &Address) -> Address {
        self.ata_of(bounty)
    }

    /// The address that holds the prizes.
    pub fn pot(&self, bounty: &Address) -> Address {
        if self.asset.is_token() {
            self.vault(bounty)
        } else {
            *bounty
        }
    }

    /// Every address whose balance a step may change: the parties, their token accounts, the
    /// bounty with its vault and the submissions.
    pub fn track(&self, bounty: &Address, parties: &[&Address]) -> Vec<Address> {
        let mut out = vec![*bounty];
        for p in parties {
            out.push(**p);
            out.push(submission_pda(bounty, p).0);
            if self.asset.is_token() {
                out.push(self.ata_of(p));
            }
        }
        if self.asset.is_token() {
            out.push(self.vault(bounty));
        }
        out.sort();
        out.dedup();
        out
    }

    /// The prize `amount` leaving the pot of `bounty` for `to`.
    pub fn pay(&self, bounty: &Address, to: &Address, amount: u64) -> Vec<(Address, Delta)> {
        let amount = i128::from(amount);
        if self.asset.is_token() {
            vec![
                (self.vault(bounty), tok(-amount)),
                (self.ata_of(to), tok(amount)),
            ]
        } else {
            vec![(*bounty, sol(-amount)), (*to, sol(amount))]
        }
    }

    /// The rent that holds a token account now, if it did not exist in `before`.
    pub fn new_account_rent(&self, before: &Snapshot, account: &Address) -> u64 {
        let existed = before.balances.get(account).is_some_and(|(l, _)| *l > 0);
        if existed {
            0
        } else {
            self.w.rent(self.w.data(account).len())
        }
    }

    pub fn rent_bounty(&self) -> u64 {
        self.w.rent(BOUNTY_LEN)
    }

    pub fn rent_submission(&self) -> u64 {
        self.w.rent(SUBMISSION_LEN)
    }

    /// The fee `landed` paid, checked against the transaction that was sent.
    #[track_caller]
    pub fn fee(&self, landed: &Landed) -> i128 {
        i128::from(self.w.fee_of(landed))
    }

    pub fn sent(&self) -> usize {
        self.w.recording().count()
    }
}

impl World {
    /// The fee a landed transaction paid. It must equal what the runtime charges for the
    /// transaction that was sent: the base fee per signature and the priority fee.
    #[track_caller]
    pub fn fee_of(&self, landed: &Landed) -> u64 {
        let sent = self.recording().sent();
        let tx = sent
            .iter()
            .find(|s| s.tx.signatures.first() == Some(&landed.signature))
            .unwrap_or_else(|| {
                panic!(
                    "no recorded transaction has the signature {}",
                    landed.signature
                )
            });
        assert_eq!(
            landed.fee_lamports,
            tx.info.expected_fee(),
            "the fee in the result is the fee of the transaction sent"
        );
        landed.fee_lamports
    }
}

/// Collects progress reports.
#[derive(Clone, Default)]
pub struct Capture {
    reports: Arc<Mutex<Vec<Progress>>>,
}

impl Capture {
    pub fn options(&self) -> ActionOptions {
        let reports = self.reports.clone();
        ActionOptions {
            on_progress: Some(Arc::new(move |p: &Progress| lock(&reports).push(p.clone()))),
            ..ActionOptions::default()
        }
    }

    pub fn reports(&self) -> Vec<Progress> {
        lock(&self.reports).clone()
    }

    /// The label of each signed transaction, in order, one per transaction number.
    pub fn labels(&self) -> Vec<TransactionLabel> {
        let mut seen = Vec::new();
        let mut out = Vec::new();
        for p in self.reports() {
            if let Progress::Signed {
                transaction, label, ..
            } = p
            {
                if !seen.contains(&transaction) {
                    seen.push(transaction);
                    out.push(label);
                }
            }
        }
        out
    }

    pub fn ended(&self) -> Vec<(Action, Outcome)> {
        self.reports()
            .into_iter()
            .filter_map(|p| match p {
                Progress::Ended {
                    action, outcome, ..
                } => Some((action, outcome)),
                _ => None,
            })
            .collect()
    }
}

/// Runs `$body(asset)` as one test for each of SOL, SPL Token, Token-2022 and Token-2022 with all
/// the allowed extensions.
#[macro_export]
macro_rules! per_asset {
    ($name:ident, $body:path) => {
        mod $name {
            use super::*;
            #[test]
            fn sol() {
                $body(Asset::Sol)
            }
            #[test]
            fn spl_token() {
                $body(Asset::Spl)
            }
            #[test]
            fn token_2022() {
                $body(Asset::Token2022)
            }
            #[test]
            fn token_2022_with_extensions() {
                $body(Asset::Token2022Extensions)
            }
        }
    };
}

impl Scene {
    /// The expected changes of a claim: the prize and the Submission's rent to the solver, the fee
    /// and the rent of a new token account to `payer`.
    pub fn claim_deltas(
        &self,
        bounty: &Address,
        solver: &Address,
        payer: &Address,
        fee: i128,
        before: &Snapshot,
    ) -> Vec<(Address, Delta)> {
        let rent_s = i128::from(self.rent_submission());
        let mut v = self.pay(bounty, solver, self.asset.prize());
        v.push((*solver, sol(rent_s)));
        v.push((submission_pda(bounty, solver).0, sol(-rent_s)));
        v.push((*payer, sol(-fee)));
        if self.asset.is_token() {
            let account = self.ata_of(solver);
            let rent = i128::from(self.new_account_rent(before, &account));
            v.push((*payer, sol(-rent)));
            v.push((account, sol(rent)));
        }
        v
    }

    /// The expected changes of a commit that creates the Submission.
    pub fn commit_deltas(
        &self,
        bounty: &Address,
        solver: &Address,
        fee: i128,
    ) -> Vec<(Address, Delta)> {
        let rent_s = i128::from(self.rent_submission());
        vec![
            (*solver, sol(-fee - rent_s)),
            (submission_pda(bounty, solver).0, sol(rent_s)),
        ]
    }
}

impl Scene {
    /// The expected changes of a close that returns `refund` and closes the accounts: the creator
    /// gets the refund, the lamports of the Bounty, and for a token the lamports of the vault.
    pub fn close_deltas(
        &self,
        bounty: &Address,
        creator: &Address,
        fee: i128,
        before: &Snapshot,
        refund: u64,
    ) -> Vec<(Address, Delta)> {
        let held = i128::from(before.balances[bounty].0);
        let mut v = vec![(*bounty, sol(-held)), (*creator, sol(held - fee))];
        if self.asset.is_token() {
            let vault = self.vault(bounty);
            let vault_rent = i128::from(before.balances[&vault].0);
            let refund = i128::from(refund);
            v.push((vault, both(-vault_rent, -refund)));
            v.push((self.ata_of(creator), tok(refund)));
            v.push((*creator, sol(vault_rent)));
        }
        v
    }
}
