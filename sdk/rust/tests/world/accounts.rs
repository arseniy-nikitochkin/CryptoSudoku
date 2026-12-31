//! The program's accounts, written and read byte by byte from the layouts of spec 5.1.

use solana_account::Account;
use solana_address::Address;

use super::boards::padded;
use super::chain::*;

pub const BOUNTY_DISCRIMINATOR: u8 = 1;
pub const SUBMISSION_DISCRIMINATOR: u8 = 2;
pub const COMMITTED: u8 = 1;
pub const VERIFIED: u8 = 2;

/// A Bounty as the program writes it.
#[derive(Debug, Clone)]
pub struct BountySpec {
    pub creator: Address,
    pub id: u64,
    pub version: u8,
    pub asset: u8,
    pub box_side: u8,
    pub max_winners: u8,
    pub claimed: u8,
    pub refunded: u8,
    pub mode: u8,
    /// The proof scheme; 0 in commit-reveal.
    pub scheme: u16,
    pub mint: Address,
    pub vault: Address,
    pub prize: u64,
    pub created_slot: u64,
    pub commit_deadline: i64,
    pub reveal_deadline: i64,
    pub commit_count: u32,
    pub winners: Vec<u32>,
    /// Proof mode: the number of winners (`winners_len`), while `winners` stays empty.
    pub won: u8,
    pub cells: Vec<u8>,
}

impl BountySpec {
    pub fn sol(creator: Address, id: u64, box_side: u8, cells: Vec<u8>) -> Self {
        Self {
            creator,
            id,
            version: 1,
            asset: 0,
            box_side,
            max_winners: 2,
            claimed: 0,
            refunded: 0,
            mode: 0,
            scheme: 0,
            mint: Address::default(),
            vault: Address::default(),
            prize: SOL_PRIZE,
            created_slot: SLOT,
            commit_deadline: NOW + COMMIT_FOR as i64,
            reveal_deadline: NOW + COMMIT_FOR as i64 + GAP + REVEAL_FOR as i64,
            commit_count: 0,
            winners: vec![],
            won: 0,
            cells,
        }
    }

    pub fn address(&self) -> Address {
        bounty_pda(&self.creator, self.id).0
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        assert!(self.winners.len() <= 32, "at most 32 winners");
        let mut d = vec![0u8; BOUNTY_LEN];
        d[0] = BOUNTY_DISCRIMINATOR;
        d[1] = self.version;
        d[2] = bounty_pda(&self.creator, self.id).1;
        d[3] = self.asset;
        d[4] = self.box_side;
        d[5] = self.max_winners;
        d[6] = if self.winners.is_empty() {
            self.won
        } else {
            self.winners.len() as u8
        };
        d[7] = self.claimed;
        d[8] = self.refunded;
        d[9] = self.mode;
        d[10..12].copy_from_slice(&self.scheme.to_le_bytes());
        d[12..44].copy_from_slice(self.creator.as_ref());
        d[44..76].copy_from_slice(self.mint.as_ref());
        d[76..108].copy_from_slice(self.vault.as_ref());
        d[108..116].copy_from_slice(&self.id.to_le_bytes());
        d[116..124].copy_from_slice(&self.prize.to_le_bytes());
        d[124..132].copy_from_slice(&self.created_slot.to_le_bytes());
        d[132..140].copy_from_slice(&self.commit_deadline.to_le_bytes());
        d[140..148].copy_from_slice(&self.reveal_deadline.to_le_bytes());
        d[148..152].copy_from_slice(&self.commit_count.to_le_bytes());
        for (i, w) in self.winners.iter().enumerate() {
            d[152 + 4 * i..156 + 4 * i].copy_from_slice(&w.to_le_bytes());
        }
        d[280..536].copy_from_slice(&padded(&self.cells));
        d
    }
}

/// A Submission as the program writes it.
#[derive(Debug, Clone)]
pub struct SubmissionSpec {
    pub bounty: Address,
    pub solver: Address,
    pub state: u8,
    pub commitment: [u8; 32],
    pub seq: u32,
    pub bounty_created_slot: u64,
}

impl SubmissionSpec {
    pub fn address(&self) -> Address {
        submission_pda(&self.bounty, &self.solver).0
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut d = vec![0u8; SUBMISSION_LEN];
        d[0] = SUBMISSION_DISCRIMINATOR;
        d[1] = 1;
        d[2] = submission_pda(&self.bounty, &self.solver).1;
        d[3] = self.state;
        d[4..36].copy_from_slice(self.bounty.as_ref());
        d[36..68].copy_from_slice(self.solver.as_ref());
        d[68..100].copy_from_slice(&self.commitment);
        d[100..104].copy_from_slice(&self.seq.to_le_bytes());
        d[104..112].copy_from_slice(&self.bounty_created_slot.to_le_bytes());
        d
    }
}

/// What the test reads back from a Bounty on the chain.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BountyView {
    pub asset: u8,
    pub max_winners: u8,
    pub claimed: u8,
    pub refunded: u8,
    pub mode: u8,
    pub scheme: u16,
    pub winners_len: u8,
    pub creator: Address,
    pub mint: Address,
    pub vault: Address,
    pub id: u64,
    pub prize: u64,
    pub created_slot: u64,
    pub commit_deadline: i64,
    pub reveal_deadline: i64,
    pub commit_count: u32,
    pub winners: Vec<u32>,
    pub cells: Vec<u8>,
}

impl BountyView {
    pub fn read(d: &[u8]) -> Self {
        assert_eq!(d.len(), BOUNTY_LEN, "a Bounty has {BOUNTY_LEN} bytes");
        assert_eq!(d[0], BOUNTY_DISCRIMINATOR);
        let u64_at = |o: usize| u64::from_le_bytes(d[o..o + 8].try_into().unwrap());
        let addr_at = |o: usize| Address::new_from_array(d[o..o + 32].try_into().unwrap());
        let winners_len = usize::from(d[6]);
        let box_side = usize::from(d[4]);
        Self {
            asset: d[3],
            max_winners: d[5],
            claimed: d[7],
            refunded: d[8],
            mode: d[9],
            scheme: u16::from_le_bytes([d[10], d[11]]),
            winners_len: d[6],
            creator: addr_at(12),
            mint: addr_at(44),
            vault: addr_at(76),
            id: u64_at(108),
            prize: u64_at(116),
            created_slot: u64_at(124),
            commit_deadline: u64_at(132) as i64,
            reveal_deadline: u64_at(140) as i64,
            commit_count: u32::from_le_bytes(d[148..152].try_into().unwrap()),
            winners: (0..winners_len)
                .map(|i| u32::from_le_bytes(d[152 + 4 * i..156 + 4 * i].try_into().unwrap()))
                .collect(),
            cells: d[280..280 + box_side.pow(4)].to_vec(),
        }
    }
}

/// What the test reads back from a Submission on the chain.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubmissionView {
    pub state: u8,
    pub bounty: Address,
    pub solver: Address,
    pub commitment: [u8; 32],
    pub seq: u32,
    pub bounty_created_slot: u64,
}

impl SubmissionView {
    pub fn read(d: &[u8]) -> Self {
        assert_eq!(
            d.len(),
            SUBMISSION_LEN,
            "a Submission has {SUBMISSION_LEN} bytes"
        );
        assert_eq!(d[0], SUBMISSION_DISCRIMINATOR);
        Self {
            state: d[3],
            bounty: Address::new_from_array(d[4..36].try_into().unwrap()),
            solver: Address::new_from_array(d[36..68].try_into().unwrap()),
            commitment: d[68..100].try_into().unwrap(),
            seq: u32::from_le_bytes(d[100..104].try_into().unwrap()),
            bounty_created_slot: u64::from_le_bytes(d[104..112].try_into().unwrap()),
        }
    }
}

impl World {
    /// Writes a Bounty account holding the rent deposit plus `extra` lamports.
    pub fn put_bounty(&self, spec: &BountySpec, extra: u64) -> Address {
        let address = spec.address();
        self.put(
            &address,
            Account {
                lamports: self.rent(BOUNTY_LEN) + extra,
                data: spec.to_bytes(),
                owner: program_id(),
                executable: false,
                rent_epoch: 0,
            },
        );
        address
    }

    pub fn put_submission(&self, spec: &SubmissionSpec) -> Address {
        let address = spec.address();
        self.put(
            &address,
            Account {
                lamports: self.rent(SUBMISSION_LEN),
                data: spec.to_bytes(),
                owner: program_id(),
                executable: false,
                rent_epoch: 0,
            },
        );
        address
    }

    pub fn bounty_view(&self, bounty: &Address) -> BountyView {
        BountyView::read(&self.data(bounty))
    }

    pub fn submission_view(&self, bounty: &Address, solver: &Address) -> SubmissionView {
        SubmissionView::read(&self.data(&submission_pda(bounty, solver).0))
    }

    /// Whether the solver has a Submission on the bounty.
    pub fn has_submission(&self, bounty: &Address, solver: &Address) -> bool {
        self.exists(&submission_pda(bounty, solver).0)
    }
}

pub const WINNER_RECORD_DISCRIMINATOR: u8 = 3;
pub const WINNER_RECORD_LEN: usize = 75;

/// A WinnerRecord as the program writes it (spec 15.10).
#[derive(Debug, Clone)]
pub struct WinnerRecordSpec {
    pub bounty: Address,
    pub solver: Address,
    pub bounty_created_slot: u64,
}

impl WinnerRecordSpec {
    pub fn address(&self) -> Address {
        winner_pda(&self.bounty, &self.solver).0
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut d = vec![0u8; WINNER_RECORD_LEN];
        d[0] = WINNER_RECORD_DISCRIMINATOR;
        d[1] = 1;
        d[2] = winner_pda(&self.bounty, &self.solver).1;
        d[3..35].copy_from_slice(self.bounty.as_ref());
        d[35..67].copy_from_slice(self.solver.as_ref());
        d[67..75].copy_from_slice(&self.bounty_created_slot.to_le_bytes());
        d
    }
}

impl World {
    pub fn put_winner_record(&self, spec: &WinnerRecordSpec) -> Address {
        let address = spec.address();
        self.put(
            &address,
            Account {
                lamports: self.rent(WINNER_RECORD_LEN),
                data: spec.to_bytes(),
                owner: program_id(),
                executable: false,
                rent_epoch: 0,
            },
        );
        address
    }
}
