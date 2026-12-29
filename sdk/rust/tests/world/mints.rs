//! Mints and token accounts, byte by byte, from the layouts of SPL Token and Token-2022.

use solana_account::Account;
use solana_address::Address;
use solana_keypair::Keypair;
use solana_signer::Signer;
use sudoku_bounty_sdk::{AssetKind, Prize};

use super::chain::*;

/// Token-2022 extension type numbers.
pub mod ext {
    pub const TRANSFER_FEE_CONFIG: u16 = 1;
    pub const MINT_CLOSE_AUTHORITY: u16 = 3;
    pub const CONFIDENTIAL_TRANSFER_MINT: u16 = 4;
    pub const DEFAULT_ACCOUNT_STATE: u16 = 6;
    pub const IMMUTABLE_OWNER: u16 = 7;
    pub const MEMO_TRANSFER: u16 = 8;
    pub const NON_TRANSFERABLE: u16 = 9;
    pub const INTEREST_BEARING_CONFIG: u16 = 10;
    pub const CPI_GUARD: u16 = 11;
    pub const PERMANENT_DELEGATE: u16 = 12;
    pub const TRANSFER_HOOK: u16 = 14;
    pub const CONFIDENTIAL_TRANSFER_FEE_CONFIG: u16 = 16;
    pub const METADATA_POINTER: u16 = 18;
    pub const TOKEN_METADATA: u16 = 19;
    pub const GROUP_POINTER: u16 = 20;
    pub const TOKEN_GROUP: u16 = 21;
    pub const GROUP_MEMBER_POINTER: u16 = 22;
    pub const TOKEN_GROUP_MEMBER: u16 = 23;
    pub const CONFIDENTIAL_MINT_BURN: u16 = 24;
    pub const SCALED_UI_AMOUNT: u16 = 25;
    pub const PAUSABLE: u16 = 26;
    pub const PERMISSIONED_BURN: u16 = 28;

    /// The nine extensions spec 5.6 allows on a bounty's mint, with their names.
    pub const ALLOWED: [(&str, u16); 9] = [
        ("MintCloseAuthority", 3),
        ("InterestBearingConfig", 10),
        ("MetadataPointer", 18),
        ("TokenMetadata", 19),
        ("GroupPointer", 20),
        ("TokenGroup", 21),
        ("GroupMemberPointer", 22),
        ("TokenGroupMember", 23),
        ("ScaledUiAmount", 25),
    ];

    /// The ten extensions spec 5.6 rejects, with their names.
    pub const REJECTED: [(&str, u16); 10] = [
        ("TransferFeeConfig", 1),
        ("TransferHook", 14),
        ("PermanentDelegate", 12),
        ("NonTransferable", 9),
        ("DefaultAccountState", 6),
        ("Pausable", 26),
        ("ConfidentialTransferMint", 4),
        ("ConfidentialTransferFeeConfig", 16),
        ("ConfidentialMintBurn", 24),
        ("PermissionedBurn", 28),
    ];

    /// The length of a well-formed value of this extension type.
    pub fn value_len(ty: u16) -> usize {
        match ty {
            1 => 108,
            2 => 8,
            3 => 32,
            4 => 65,
            6 => 1,
            7 => 0,
            8 => 1,
            9 => 0,
            10 => 52,
            11 => 1,
            12 => 32,
            13 => 0,
            14 => 64,
            15 => 1,
            16 => 129,
            17 => 8,
            18 => 64,
            19 => 80,
            20 => 64,
            21 => 80,
            22 => 64,
            23 => 72,
            24 => 196,
            25 => 56,
            26 => 32,
            27 => 1,
            28 => 32,
            _ => 4,
        }
    }
}

/// One TLV entry: type, length, value.
pub fn tlv_entry(ty: u16, value: &[u8]) -> Vec<u8> {
    let mut out = ty.to_le_bytes().to_vec();
    out.extend_from_slice(&(value.len() as u16).to_le_bytes());
    out.extend_from_slice(value);
    out
}

/// An entry of the right length, zeros except a default-account-state of "initialized".
pub fn tlv_of(ty: u16) -> Vec<u8> {
    let mut value = vec![0u8; ext::value_len(ty)];
    if ty == ext::DEFAULT_ACCOUNT_STATE {
        value[0] = 1;
    }
    tlv_entry(ty, &value)
}

#[derive(Debug, Clone)]
pub struct MintSpec {
    pub program: Address,
    pub decimals: u8,
    pub supply: u64,
    pub mint_authority: Option<Address>,
    pub freeze_authority: Option<Address>,
    /// Extension entries, written after the account type byte. Token-2022 only.
    pub extensions: Vec<Vec<u8>>,
    pub initialized: bool,
}

impl MintSpec {
    pub fn new(program: Address) -> Self {
        Self {
            program,
            decimals: DECIMALS,
            supply: 1_000_000_000,
            mint_authority: Some(Address::new_from_array([7; 32])),
            freeze_authority: None,
            extensions: vec![],
            initialized: true,
        }
    }

    pub fn with_extension(mut self, ty: u16) -> Self {
        self.extensions.push(tlv_of(ty));
        self
    }

    pub fn with_extension_value(mut self, ty: u16, value: &[u8]) -> Self {
        self.extensions.push(tlv_entry(ty, value));
        self
    }

    pub fn with_freeze_authority(mut self, who: Address) -> Self {
        self.freeze_authority = Some(who);
        self
    }

    pub fn bytes(&self) -> Vec<u8> {
        let mut d = vec![0u8; 82];
        if let Some(a) = self.mint_authority {
            d[0..4].copy_from_slice(&1u32.to_le_bytes());
            d[4..36].copy_from_slice(a.as_ref());
        }
        d[36..44].copy_from_slice(&self.supply.to_le_bytes());
        d[44] = self.decimals;
        d[45] = u8::from(self.initialized);
        if let Some(a) = self.freeze_authority {
            d[46..50].copy_from_slice(&1u32.to_le_bytes());
            d[50..82].copy_from_slice(a.as_ref());
        }
        if !self.extensions.is_empty() {
            d.resize(165, 0);
            d.push(1);
            for e in &self.extensions {
                d.extend_from_slice(e);
            }
        }
        d
    }
}

#[derive(Debug, Clone)]
pub struct TokenAccountSpec {
    pub program: Address,
    pub mint: Address,
    pub owner: Address,
    pub amount: u64,
    pub frozen: bool,
    /// Extension entries, written after the account type byte. Token-2022 only.
    pub extensions: Vec<Vec<u8>>,
}

impl TokenAccountSpec {
    pub fn new(program: Address, mint: Address, owner: Address, amount: u64) -> Self {
        Self {
            program,
            mint,
            owner,
            amount,
            frozen: false,
            extensions: vec![],
        }
    }

    /// What an associated token account of Token-2022 carries, as the program creates it.
    pub fn associated(program: Address, mint: Address, owner: Address, amount: u64) -> Self {
        let mut spec = Self::new(program, mint, owner, amount);
        if program == token_2022_program() {
            spec.extensions.push(tlv_of(ext::IMMUTABLE_OWNER));
        }
        spec
    }

    pub fn frozen(mut self) -> Self {
        self.frozen = true;
        self
    }

    pub fn with_extension_value(mut self, ty: u16, value: &[u8]) -> Self {
        self.extensions.push(tlv_entry(ty, value));
        self
    }

    pub fn bytes(&self) -> Vec<u8> {
        let mut d = vec![0u8; 165];
        d[0..32].copy_from_slice(self.mint.as_ref());
        d[32..64].copy_from_slice(self.owner.as_ref());
        d[64..72].copy_from_slice(&self.amount.to_le_bytes());
        d[108] = if self.frozen { 2 } else { 1 };
        if !self.extensions.is_empty() {
            d.push(2);
            for e in &self.extensions {
                d.extend_from_slice(e);
            }
        }
        d
    }
}

pub fn amount_of(account: &Account) -> u64 {
    u64::from_le_bytes(account.data[64..72].try_into().expect("a token account"))
}

/// The four ways a bounty can pay that the flows run through.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asset {
    Sol,
    Spl,
    Token2022,
    Token2022Extensions,
}

pub const ALL_ASSETS: [Asset; 4] = [
    Asset::Sol,
    Asset::Spl,
    Asset::Token2022,
    Asset::Token2022Extensions,
];

impl Asset {
    pub fn is_token(self) -> bool {
        self != Asset::Sol
    }

    pub fn program(self) -> Option<Address> {
        match self {
            Asset::Sol => None,
            Asset::Spl => Some(token_program()),
            _ => Some(token_2022_program()),
        }
    }

    pub fn kind(self) -> AssetKind {
        match self {
            Asset::Sol => AssetKind::Sol,
            Asset::Spl => AssetKind::SplToken,
            _ => AssetKind::Token2022,
        }
    }

    /// The prize of one winner, in lamports or base units.
    pub fn prize(self) -> u64 {
        if self.is_token() {
            TOKEN_PRIZE
        } else {
            SOL_PRIZE
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Asset::Sol => "sol",
            Asset::Spl => "spl",
            Asset::Token2022 => "t22",
            Asset::Token2022Extensions => "t22ext",
        }
    }

    pub fn mint_spec(self) -> Option<MintSpec> {
        let program = self.program()?;
        let mut spec = MintSpec::new(program);
        if self == Asset::Token2022Extensions {
            for (_, ty) in ext::ALLOWED {
                spec.extensions.push(tlv_of(ty));
            }
        }
        Some(spec)
    }
}

impl World {
    /// Puts a mint at a new address.
    pub fn add_mint(&self, spec: &MintSpec) -> Address {
        let address = Keypair::new().pubkey();
        let data = spec.bytes();
        self.put(
            &address,
            Account {
                lamports: self.rent(data.len()),
                data,
                owner: spec.program,
                executable: false,
                rent_epoch: 0,
            },
        );
        self.label(&address, "mint");
        address
    }

    /// The mint of `asset`, or `None` for SOL.
    pub fn mint_for(&self, asset: Asset) -> Option<Address> {
        asset.mint_spec().map(|spec| self.add_mint(&spec))
    }

    pub fn put_token_account(&self, address: &Address, spec: &TokenAccountSpec) {
        let data = spec.bytes();
        self.put(
            address,
            Account {
                lamports: self.rent(data.len()),
                data,
                owner: spec.program,
                executable: false,
                rent_epoch: 0,
            },
        );
    }

    /// Puts the associated token account of `owner` for `mint` holding `amount`, and returns its
    /// address.
    pub fn fund_ata(
        &self,
        program: &Address,
        mint: &Address,
        owner: &Address,
        amount: u64,
    ) -> Address {
        let address = ata(owner, program, mint);
        self.put_token_account(
            &address,
            &TokenAccountSpec::associated(*program, *mint, *owner, amount),
        );
        address
    }

    pub fn token_balance(&self, address: &Address) -> u64 {
        self.account(address).map(|a| amount_of(&a)).unwrap_or(0)
    }

    /// The token program and mint of `asset`'s prize, with the creator funded.
    pub fn prize_of(&self, asset: Asset, mint: Option<Address>, per_winner: u64) -> Prize {
        match (asset, mint) {
            (Asset::Sol, _) => Prize::Sol { per_winner },
            (_, Some(mint)) => Prize::Token { mint, per_winner },
            (_, None) => panic!("a token asset has a mint"),
        }
    }
}
