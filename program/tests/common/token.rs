//! Helpers for the token path: program ids, hand-built mints and token
//! accounts, instruction encoders and fixtures for Mollusk and LiteSVM.
//!
//! Layouts come from the SPL Token and Token-2022 programs (82-byte mint,
//! 165-byte account, account-type byte and TLV entries after 165) and from
//! `docs/spec.md` 5.1 and 5.6. The real token and Associated Token Account
//! programs run in every test; only the mint and token account bytes are written
//! by hand, where the bundled programs cannot create them.

#![allow(dead_code)]

use std::str::FromStr;
use std::sync::OnceLock;

use mollusk_svm::Mollusk;
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};

use super::*;

pub const TOKEN_STR: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
pub const TOKEN_2022_STR: &str = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
pub const ATA_STR: &str = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
pub const MEMO_STR: &str = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

pub fn token_program() -> Address {
    Address::from_str(TOKEN_STR).unwrap()
}
pub fn token_2022_program() -> Address {
    Address::from_str(TOKEN_2022_STR).unwrap()
}
pub fn ata_program() -> Address {
    Address::from_str(ATA_STR).unwrap()
}
pub fn memo_program() -> Address {
    Address::from_str(MEMO_STR).unwrap()
}
pub fn loader_v3() -> Address {
    mollusk_svm::program::loader_keys::LOADER_V3
}

/// Prize per winner of token bounties, in base units, and decimals of test mints.
pub const TOKEN_PRIZE: u64 = 1_000;
pub const DECIMALS: u8 = 6;
/// Tokens held by the creator's source account at the start.
pub const CREATOR_TOKENS: u64 = 1_000_000;

/// The associated token account of `wallet` for `mint` under `token_program`,
/// derived from spec 5.6 (the standard seeds), independently of the program.
pub fn ata(wallet: &Address, token_program: &Address, mint: &Address) -> Address {
    Address::find_program_address(
        &[wallet.as_ref(), token_program.as_ref(), mint.as_ref()],
        &ata_program(),
    )
    .0
}

// ---------------------------------------------------------------------------
// Real program binaries, taken from the ones LiteSVM bundles
// ---------------------------------------------------------------------------

struct Elfs {
    token: Vec<u8>,
    token_2022: Vec<u8>,
    ata: Vec<u8>,
}

fn elfs() -> &'static Elfs {
    static ELFS: OnceLock<Elfs> = OnceLock::new();
    ELFS.get_or_init(|| {
        let svm = litesvm::LiteSVM::new();
        let load = |id: Address| -> Vec<u8> {
            let a = svm.get_account(&id).expect("bundled program");
            if a.owner == loader_v3() {
                let pd = Address::try_from(&a.data[4..36]).unwrap();
                svm.get_account(&pd).unwrap().data[45..].to_vec()
            } else {
                a.data
            }
        };
        Elfs {
            token: load(token_program()),
            token_2022: load(token_2022_program()),
            ata: load(ata_program()),
        }
    })
}

/// Mollusk with this program and the real token programs and ATA program.
pub fn mollusk_tokens() -> Mollusk {
    with_token_programs(mollusk())
}

/// As [`mollusk_tokens`], with the build that has the devnet test keys.
pub fn mollusk_tokens_devnet() -> Mollusk {
    with_token_programs(mollusk_devnet())
}

pub fn mollusk_tokens_devnet_at(unix_timestamp: i64) -> Mollusk {
    let mut m = mollusk_tokens_devnet();
    m.sysvars.clock.unix_timestamp = unix_timestamp;
    m
}

fn with_token_programs(mut m: Mollusk) -> Mollusk {
    let e = elfs();
    m.add_program_with_loader_and_elf(&token_program(), &loader_v3(), &e.token);
    m.add_program_with_loader_and_elf(&token_2022_program(), &loader_v3(), &e.token_2022);
    m.add_program_with_loader_and_elf(
        &ata_program(),
        &mollusk_svm::program::loader_keys::LOADER_V2,
        &e.ata,
    );
    m
}

pub fn mollusk_tokens_at(unix_timestamp: i64) -> Mollusk {
    let mut m = mollusk_tokens();
    m.sysvars.clock.unix_timestamp = unix_timestamp;
    m
}

/// Accounts of the three programs, to pass along with an instruction that
/// invokes them.
pub fn program_accounts() -> Vec<(Address, Account)> {
    use mollusk_svm::program::*;
    let e = elfs();
    let mut out = vec![keyed_account_for_bpf_loader_v3_program()];
    for (id, elf) in [
        (token_program(), &e.token),
        (token_2022_program(), &e.token_2022),
    ] {
        let (prog, data) = create_program_account_pair_loader_v3(&id, elf);
        let pd = Address::find_program_address(&[id.as_ref()], &loader_v3()).0;
        out.push((id, prog));
        out.push((pd, data));
    }
    out.push((ata_program(), create_program_account_loader_v2(&e.ata)));
    out.push(keyed_account_for_bpf_loader_v2_program());
    out
}

// ---------------------------------------------------------------------------
// Mints and token accounts, byte by byte
// ---------------------------------------------------------------------------

/// Token-2022 extension type numbers used by the tests.
pub mod ext {
    pub const TRANSFER_FEE_CONFIG: u16 = 1;
    pub const MINT_CLOSE_AUTHORITY: u16 = 3;
    pub const CONFIDENTIAL_TRANSFER_MINT: u16 = 4;
    pub const DEFAULT_ACCOUNT_STATE: u16 = 6;
    pub const IMMUTABLE_OWNER: u16 = 7;
    pub const MEMO_TRANSFER: u16 = 8;
    pub const NON_TRANSFERABLE: u16 = 9;
    pub const INTEREST_BEARING_CONFIG: u16 = 10;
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

    /// The nine extensions spec 5.6 allows on a bounty's mint.
    pub const ALLOWED: [u16; 9] = [3, 10, 18, 19, 20, 21, 22, 23, 25];
    /// The rejected extensions named in spec 5.6, with their names.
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

/// One TLV entry: type, length, value (zeros of the right length).
pub fn tlv(ty: u16) -> Vec<u8> {
    let len = ext::value_len(ty);
    let mut out = ty.to_le_bytes().to_vec();
    out.extend_from_slice(&(len as u16).to_le_bytes());
    out.extend(std::iter::repeat_n(0u8, len));
    out
}

/// A mint's bytes: 82 bytes for SPL Token or an extension-free mint, otherwise
/// the Token-2022 extended layout (padding to 165, type byte 1, TLV entries).
pub fn mint_bytes(authority: &Address, decimals: u8, extensions: &[u8]) -> Vec<u8> {
    let mut d = vec![0u8; 82];
    d[0..4].copy_from_slice(&1u32.to_le_bytes());
    d[4..36].copy_from_slice(authority.as_ref());
    d[36..44].copy_from_slice(&1_000_000_000u64.to_le_bytes());
    d[44] = decimals;
    d[45] = 1;
    if !extensions.is_empty() {
        d.resize(165, 0);
        d.push(1);
        d.extend_from_slice(extensions);
    }
    d
}

pub fn mint_account(program: &Address, authority: &Address, extensions: &[u8]) -> Account {
    Account {
        lamports: 100_000_000,
        data: mint_bytes(authority, DECIMALS, extensions),
        owner: *program,
        executable: false,
        rent_epoch: 0,
    }
}

/// The mints of spec 9's matrix that bounties accept.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MintKind {
    Spl,
    Token2022,
    Token2022Allowed,
}

pub const ACCEPTED: [MintKind; 3] = [
    MintKind::Spl,
    MintKind::Token2022,
    MintKind::Token2022Allowed,
];

impl MintKind {
    pub fn program(self) -> Address {
        match self {
            MintKind::Spl => token_program(),
            _ => token_2022_program(),
        }
    }
    pub fn asset(self) -> u8 {
        match self {
            MintKind::Spl => 1,
            _ => 2,
        }
    }
    pub fn extensions(self) -> Vec<u8> {
        match self {
            MintKind::Token2022Allowed => ext::ALLOWED.iter().flat_map(|t| tlv(*t)).collect(),
            _ => vec![],
        }
    }
    pub fn mint_account(self, authority: &Address) -> Account {
        mint_account(&self.program(), authority, &self.extensions())
    }
}

/// A token account's bytes (state Initialized), with optional TLV entries.
pub fn token_account_bytes(
    mint: &Address,
    owner: &Address,
    amount: u64,
    extensions: &[u8],
) -> Vec<u8> {
    let mut d = vec![0u8; 165];
    d[0..32].copy_from_slice(mint.as_ref());
    d[32..64].copy_from_slice(owner.as_ref());
    d[64..72].copy_from_slice(&amount.to_le_bytes());
    d[108] = 1;
    if !extensions.is_empty() {
        d.push(2);
        d.extend_from_slice(extensions);
    }
    d
}

pub fn token_account(
    program: &Address,
    mint: &Address,
    owner: &Address,
    amount: u64,
    extensions: &[u8],
) -> Account {
    Account {
        lamports: 100_000_000,
        data: token_account_bytes(mint, owner, amount, extensions),
        owner: *program,
        executable: false,
        rent_epoch: 0,
    }
}

pub fn amount_of(account: &Account) -> u64 {
    u64::from_le_bytes(account.data[64..72].try_into().unwrap())
}

pub fn owner_field(account: &Account) -> Address {
    Address::try_from(&account.data[32..64]).unwrap()
}

// ---------------------------------------------------------------------------
// Instruction encoders
// ---------------------------------------------------------------------------

fn meta(addr: &Address, signer: bool, writable: bool) -> AccountMeta {
    AccountMeta {
        pubkey: *addr,
        is_signer: signer,
        is_writable: writable,
    }
}

#[allow(clippy::too_many_arguments)]
pub fn create_token_ix(
    creator: &Address,
    bounty: &Address,
    mint: &Address,
    source: &Address,
    vault: &Address,
    token_program: &Address,
    args: &CreateArgs,
) -> Instruction {
    let mut data = args.data();
    data[0] = 1;
    Instruction {
        program_id: program_id(),
        accounts: vec![
            meta(creator, true, true),
            meta(bounty, false, true),
            meta(mint, false, false),
            meta(source, false, true),
            meta(vault, false, true),
            meta(token_program, false, false),
            meta(&ata_program(), false, false),
            meta(&system_program(), false, false),
        ],
        data,
    }
}

#[allow(clippy::too_many_arguments)]
pub fn claim_token_ix(
    solver: &Address,
    solver_signs: bool,
    bounty: &Address,
    submission: &Address,
    mint: &Address,
    vault: &Address,
    destination: &Address,
    token_program: &Address,
) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: vec![
            meta(solver, solver_signs, true),
            meta(bounty, false, true),
            meta(submission, false, true),
            meta(mint, false, false),
            meta(vault, false, true),
            meta(destination, false, true),
            meta(token_program, false, false),
        ],
        data: vec![5u8],
    }
}

pub fn close_token_ix(
    creator: &Address,
    bounty: &Address,
    mint: &Address,
    vault: &Address,
    destination: &Address,
    token_program: &Address,
) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: vec![
            meta(creator, true, true),
            meta(bounty, false, true),
            meta(mint, false, false),
            meta(vault, false, true),
            meta(destination, false, true),
            meta(token_program, false, false),
        ],
        data: vec![7u8],
    }
}

/// The Associated Token Account program's `CreateIdempotent`.
pub fn ata_create_ix(
    payer: &Address,
    wallet: &Address,
    mint: &Address,
    token_program: &Address,
) -> Instruction {
    Instruction {
        program_id: ata_program(),
        accounts: vec![
            meta(payer, true, true),
            meta(&ata(wallet, token_program, mint), false, true),
            meta(wallet, false, false),
            meta(mint, false, false),
            meta(&system_program(), false, false),
            meta(token_program, false, false),
        ],
        data: vec![1u8],
    }
}

/// A token program `TransferChecked`.
pub fn transfer_checked_ix(
    token_program: &Address,
    source: &Address,
    mint: &Address,
    destination: &Address,
    authority: &Address,
    amount: u64,
) -> Instruction {
    let mut data = vec![12u8];
    data.extend_from_slice(&amount.to_le_bytes());
    data.push(DECIMALS);
    Instruction {
        program_id: *token_program,
        accounts: vec![
            meta(source, false, true),
            meta(mint, false, false),
            meta(destination, false, true),
            meta(authority, true, false),
        ],
        data,
    }
}

/// An SPL Memo instruction, to precede a transfer to an account that requires
/// memos.
pub fn memo_ix(text: &str) -> Instruction {
    Instruction {
        program_id: memo_program(),
        accounts: vec![],
        data: text.as_bytes().to_vec(),
    }
}

// ---------------------------------------------------------------------------
// Mollusk fixture
// ---------------------------------------------------------------------------

/// A token bounty at rest, for Mollusk tests.
#[derive(Clone)]
pub struct TokFx {
    pub kind: MintKind,
    pub token_program: Address,
    pub mint: Address,
    pub creator: Address,
    pub solver: Address,
    pub bounty: BountyState,
    pub vault: Address,
    pub solution: Vec<u8>,
}

impl TokFx {
    pub fn new(kind: MintKind) -> Self {
        let creator = unique();
        let mint = unique();
        let mut bounty = BountyState::new(&creator, 1);
        bounty.asset = kind.asset();
        bounty.mint = mint;
        bounty.prize = TOKEN_PRIZE;
        bounty.commit_count = 1;
        let vault = ata(&bounty.address(), &kind.program(), &mint);
        bounty.vault = vault;
        TokFx {
            kind,
            token_program: kind.program(),
            mint,
            creator,
            solver: unique(),
            bounty,
            vault,
            solution: solution(2),
        }
    }

    pub fn mint_acct(&self) -> (Address, Account) {
        (self.mint, self.kind.mint_account(&unique()))
    }

    pub fn ta(&self, owner: &Address, amount: u64) -> Account {
        token_account(&self.token_program, &self.mint, owner, amount, &[])
    }

    /// The vault: the Bounty PDA's token account holding `amount`.
    pub fn vault_acct(&self, amount: u64) -> (Address, Account) {
        (self.vault, self.ta(&self.bounty.address(), amount))
    }

    /// The Bounty account of a token bounty: only its rent deposit.
    pub fn bounty_acct(&self) -> (Address, Account) {
        (
            self.bounty.address(),
            self.bounty.account_with(rent(BOUNTY_LEN)),
        )
    }

    pub fn committed(&self, seq: u32) -> SubState {
        SubState::new(&self.bounty, &self.solver, seq, &self.solution)
    }

    pub fn finish(&self, case: Case) -> Case {
        let mut case = case;
        for (a, acct) in program_accounts() {
            if !case.accounts.iter().any(|(k, _)| *k == a) {
                case.accounts.push((a, acct));
            }
        }
        case
    }

    /// `create_bounty_token`: the creator's source account is
    /// `ta(creator, CREATOR_TOKENS)` at `source`.
    pub fn create_case(&self, args: &CreateArgs) -> (Case, Address) {
        let source = unique();
        let ix = create_token_ix(
            &self.creator,
            &self.bounty.address(),
            &self.mint,
            &source,
            &self.vault,
            &self.token_program,
            args,
        );
        let accounts = vec![
            (self.creator, wallet(100_000_000_000)),
            (self.bounty.address(), wallet(0)),
            self.mint_acct(),
            (source, self.ta(&self.creator, CREATOR_TOKENS)),
            (self.vault, wallet(0)),
        ];
        (self.finish(Case::new(ix, accounts)), source)
    }

    pub fn create_args(&self, max_winners: u8) -> CreateArgs {
        CreateArgs {
            max_winners,
            prize: TOKEN_PRIZE,
            ..CreateArgs::new(1)
        }
    }

    /// `claim_token` with the vault holding `vault_amount` and a destination
    /// `dest` (address and account). The solver signs when `signed`.
    pub fn claim_case(
        &self,
        sub: &SubState,
        vault_amount: u64,
        dest: (Address, Account),
        signed: bool,
    ) -> Case {
        let ix = claim_token_ix(
            &self.solver,
            signed,
            &self.bounty.address(),
            &sub.address(),
            &self.mint,
            &self.vault,
            &dest.0,
            &self.token_program,
        );
        let accounts = vec![
            (self.solver, wallet(1_000_000)),
            self.bounty_acct(),
            sub.keyed(),
            self.mint_acct(),
            self.vault_acct(vault_amount),
            dest,
        ];
        self.finish(Case::new(ix, accounts))
    }

    /// The solver's associated token account holding `amount`.
    pub fn solver_ata(&self, amount: u64) -> (Address, Account) {
        (
            ata(&self.solver, &self.token_program, &self.mint),
            self.ta(&self.solver, amount),
        )
    }

    pub fn close_case(&self, vault_amount: u64, dest: (Address, Account)) -> Case {
        let ix = close_token_ix(
            &self.creator,
            &self.bounty.address(),
            &self.mint,
            &self.vault,
            &dest.0,
            &self.token_program,
        );
        let accounts = vec![
            (self.creator, wallet(1_000_000)),
            self.bounty_acct(),
            self.mint_acct(),
            self.vault_acct(vault_amount),
            dest,
        ];
        self.finish(Case::new(ix, accounts))
    }

    pub fn creator_dest(&self, amount: u64) -> (Address, Account) {
        (unique(), self.ta(&self.creator, amount))
    }
}

pub mod codes {
    pub const UNSUPPORTED_TOKEN_PROGRAM: u32 = 6009;
    pub const UNSUPPORTED_MINT_EXTENSION: u32 = 6010;
    pub const VAULT_MISMATCH: u32 = 6011;
    pub const DEPOSIT_MISMATCH: u32 = 6012;
    pub const DESTINATION_NOT_OWNED: u32 = 6013;
    pub const DUPLICATE_ACCOUNTS: u32 = 6029;
    pub const MINT_MISMATCH: u32 = 6030;
    pub const INVALID_VAULT: u32 = 6031;
    /// Errors of the token programs themselves.
    pub const TOKEN_INSUFFICIENT_FUNDS: u32 = 1;
    pub const TOKEN_MINT_MISMATCH: u32 = 3;
    pub const TOKEN_OWNER_MISMATCH: u32 = 4;
    pub const TOKEN_2022_NO_MEMO: u32 = 36;
}

// ---------------------------------------------------------------------------
// LiteSVM: a creator, a token bounty and funded solvers
// ---------------------------------------------------------------------------

use solana_keypair::Keypair;

pub fn token_elf() -> &'static [u8] {
    &elfs().token
}
pub fn ata_elf() -> &'static [u8] {
    &elfs().ata
}

pub struct TokenWorld {
    pub env: Env,
    pub program: Address,
    pub mint: Address,
    pub creator: Keypair,
    /// The creator's token account (their associated account), funded with
    /// `CREATOR_TOKENS`.
    pub creator_ta: Address,
    pub bounty: Address,
    pub vault: Address,
    pub solvers: Vec<Keypair>,
    pub args: CreateArgs,
    pub r: u64,
    pub rs: u64,
}

impl TokenWorld {
    /// Everything but the bounty: mint, creator and its tokens, solvers.
    pub fn prepare(
        program: Address,
        mint_account: Account,
        max_winners: u8,
        solvers: usize,
    ) -> Self {
        Self::prepare_in(Env::new(), program, mint_account, max_winners, solvers)
    }

    /// As [`TokenWorld::prepare`], in a given runtime.
    pub fn prepare_in(
        mut env: Env,
        program: Address,
        mint_account: Account,
        max_winners: u8,
        solvers: usize,
    ) -> Self {
        let mint = unique();
        env.put(&mint, mint_account);
        let creator = env.wallet(10 * SOL);
        let creator_ta = ata(&pk(&creator), &program, &mint);
        env.put(
            &creator_ta,
            token_account(&program, &mint, &pk(&creator), CREATOR_TOKENS, &[]),
        );
        let args = CreateArgs {
            max_winners,
            prize: TOKEN_PRIZE,
            ..CreateArgs::new(1)
        };
        let bounty = bounty_pda(&pk(&creator), 1).0;
        let vault = ata(&bounty, &program, &mint);
        let solvers = (0..solvers).map(|_| env.wallet(SOL)).collect();
        TokenWorld {
            r: env.rent(BOUNTY_LEN),
            rs: env.rent(SUBMISSION_LEN),
            env,
            program,
            mint,
            creator,
            creator_ta,
            bounty,
            vault,
            solvers,
            args,
        }
    }

    pub fn create_ix(&self) -> Instruction {
        create_token_ix(
            &pk(&self.creator),
            &self.bounty,
            &self.mint,
            &self.creator_ta,
            &self.vault,
            &self.program,
            &self.args,
        )
    }

    pub fn create(&mut self) {
        let ix = self.create_ix();
        self.env.send_ok(&[ix], &[&self.creator]);
    }

    /// A world of an accepted mint kind with the bounty created.
    pub fn new(kind: MintKind, max_winners: u8, solvers: usize) -> Self {
        let mut w = Self::prepare(
            kind.program(),
            kind.mint_account(&unique()),
            max_winners,
            solvers,
        );
        w.create();
        w
    }

    pub fn sol(&self) -> Vec<u8> {
        solution(2)
    }

    pub fn commit(&mut self, i: usize) {
        let sol = self.sol();
        let kp = Keypair::try_from(&self.solvers[i].to_bytes()[..]).unwrap();
        self.env.commit_solution(&kp, &self.bounty, &sol);
    }

    pub fn sub(&self, i: usize) -> Address {
        submission_pda(&self.bounty, &pk(&self.solvers[i])).0
    }

    pub fn reveal_ix(&self, i: usize) -> Instruction {
        self.env
            .reveal_ix(&self.solvers[i], &self.bounty, &self.sol())
    }

    pub fn claim_ix(&self, i: usize, dest: &Address, solver_signs: bool) -> Instruction {
        claim_token_ix(
            &pk(&self.solvers[i]),
            solver_signs,
            &self.bounty,
            &self.sub(i),
            &self.mint,
            &self.vault,
            dest,
            &self.program,
        )
    }

    pub fn close_ix(&self, dest: &Address) -> Instruction {
        close_token_ix(
            &pk(&self.creator),
            &self.bounty,
            &self.mint,
            &self.vault,
            dest,
            &self.program,
        )
    }

    pub fn ata_of(&self, wallet: &Address) -> Address {
        ata(wallet, &self.program, &self.mint)
    }

    /// Creates `wallet`'s associated token account with the real ATA program.
    pub fn create_ata(&mut self, wallet: &Address) -> Address {
        let payer = pk(&self.env.payer);
        let ix = ata_create_ix(&payer, wallet, &self.mint, &self.program);
        self.env.send_ok(&[ix], &[]);
        self.ata_of(wallet)
    }

    /// A token account of `owner` at a fresh address, as a test fixture.
    pub fn plain_account(&mut self, owner: &Address, amount: u64) -> Address {
        let addr = unique();
        self.env.put(
            &addr,
            token_account(&self.program, &self.mint, owner, amount, &[]),
        );
        addr
    }

    pub fn tokens(&self, account: &Address) -> u64 {
        amount_of(&self.env.account(account).expect("token account exists"))
    }

    pub fn lamports(&self, kp: &Keypair) -> u64 {
        self.env.balance(&pk(kp))
    }

    pub fn is_closed(&self, addr: &Address) -> bool {
        self.env
            .account(addr)
            .is_none_or(|a| a.lamports == 0 && a.data.is_empty())
    }
}

/// `assert_custom` with a label naming the case in the failure message.
pub fn assert_custom_msg(res: &mollusk_svm::result::InstructionResult, code: u32, label: &str) {
    assert_eq!(res.raw_result, Err(custom(code)), "{label}");
}
