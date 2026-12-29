//! Mints and token accounts, read by the program's own rules (`program/src/token.rs`, spec 5.6)
//! without a token library.
//!
//! - A mint is exactly 82 bytes under SPL Token. Under Token-2022 it is 82 bytes, or longer than a
//!   token account (165) and not a multisig (355): zero padding up to 165, the account-type byte
//!   `1` at 165, then the extension list.
//! - The list is read to its end: entries of a `u16` type, a `u16` length and the value. It ends
//!   at type 0, or where fewer than two bytes remain, and the bytes after the end must be zero.
//!   An entry whose header or value runs past the data is malformed. A type outside the allowlist
//!   rejects the mint.

use solana_address::Address;

/// The length of a token account, and the length a Token-2022 mint is padded to.
const ACCOUNT_LEN: usize = 165;
const MINT_LEN: usize = 82;
const MULTISIG_LEN: usize = 355;
const ACCOUNT_TYPE_MINT: u8 = 1;
const ACCOUNT_TYPE_ACCOUNT: u8 = 2;
const TLV_START: usize = ACCOUNT_LEN + 1;

const MINT_CLOSE_AUTHORITY: u16 = 3;
const MEMO_TRANSFER: u16 = 8;
const CPI_GUARD: u16 = 11;

/// The mint extension types a bounty accepts (spec 5.6).
const ALLOWED_MINT_EXTENSIONS: [u16; 9] = [3, 10, 18, 19, 20, 21, 22, 23, 25];

const EXTENSION_NAMES: [&str; 28] = [
    "TransferFeeConfig",
    "TransferFeeAmount",
    "MintCloseAuthority",
    "ConfidentialTransferMint",
    "ConfidentialTransferAccount",
    "DefaultAccountState",
    "ImmutableOwner",
    "MemoTransfer",
    "NonTransferable",
    "InterestBearingConfig",
    "CpiGuard",
    "PermanentDelegate",
    "NonTransferableAccount",
    "TransferHook",
    "TransferHookAccount",
    "ConfidentialTransferFeeConfig",
    "ConfidentialTransferFeeAmount",
    "MetadataPointer",
    "TokenMetadata",
    "GroupPointer",
    "TokenGroup",
    "GroupMemberPointer",
    "TokenGroupMember",
    "ConfidentialMintBurn",
    "ScaledUiAmount",
    "Pausable",
    "PausableAccount",
    "PermissionedBurn",
];

/// The name of an extension type, or `unknown:<type>`.
pub(crate) fn extension_name(kind: u16) -> String {
    usize::from(kind)
        .checked_sub(1)
        .and_then(|i| EXTENSION_NAMES.get(i))
        .map_or_else(|| format!("unknown:{kind}"), |name| (*name).to_owned())
}

/// Which token program a mint or token account belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TokenKind {
    Spl,
    Token2022,
}

/// Reads a Token-2022 extension list to its end, as the program does. `None` when an entry runs
/// past the data or non-zero bytes follow the end.
fn extension_list(mut rest: &[u8]) -> Option<Vec<(u16, &[u8])>> {
    let mut out = Vec::new();
    loop {
        let [t0, t1, tail @ ..] = rest else {
            return rest.iter().all(|b| *b == 0).then_some(out);
        };
        let kind = u16::from_le_bytes([*t0, *t1]);
        if kind == 0 {
            return tail.iter().all(|b| *b == 0).then_some(out);
        }
        let [l0, l1, value @ ..] = tail else {
            return None;
        };
        let len = usize::from(u16::from_le_bytes([*l0, *l1]));
        let (value, after) = value.split_at_checked(len)?;
        out.push((kind, value));
        rest = after;
    }
}

/// What the SDK reads from a mint account.
#[derive(Debug, Clone)]
pub(crate) struct ParsedMint {
    pub decimals: u8,
    pub supply: u64,
    pub freeze_authority: Option<Address>,
    pub close_authority: Option<Address>,
    /// Every extension type present, in order.
    pub extensions: Vec<u16>,
    /// The extensions outside the allowlist, by name.
    pub rejected: Vec<String>,
}

/// Why a mint cannot be read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum MintProblem {
    Malformed,
    Uninitialized,
}

fn address_at(data: &[u8], at: usize) -> Option<Address> {
    let bytes: [u8; 32] = data.get(at..at.checked_add(32)?)?.try_into().ok()?;
    Some(Address::new_from_array(bytes))
}

fn u64_at(data: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_le_bytes(
        data.get(at..at.checked_add(8)?)?.try_into().ok()?,
    ))
}

/// Reads a mint the way the program does. A mint with a rejected extension is returned with
/// `rejected` set, so that a caller can describe it; one whose list cannot be read to its end
/// carries the name `unreadable-extension-list`.
pub(crate) fn parse_mint(data: &[u8], kind: TokenKind) -> Result<ParsedMint, MintProblem> {
    let mut entries = Vec::new();
    let mut list_ok = true;
    if data.len() == MINT_LEN {
        // No extensions.
    } else if kind == TokenKind::Token2022 && data.len() > ACCOUNT_LEN && data.len() != MULTISIG_LEN
    {
        if data[MINT_LEN..ACCOUNT_LEN].iter().any(|b| *b != 0)
            || data[ACCOUNT_LEN] != ACCOUNT_TYPE_MINT
        {
            return Err(MintProblem::Malformed);
        }
        match extension_list(&data[TLV_START..]) {
            Some(list) => entries = list,
            None => list_ok = false,
        }
    } else {
        return Err(MintProblem::Malformed);
    }
    match data[45] {
        0 => return Err(MintProblem::Uninitialized),
        1 => {}
        _ => return Err(MintProblem::Malformed),
    }
    let tag = data[46..50] == 1u32.to_le_bytes();
    let freeze_authority = if tag { address_at(data, 50) } else { None };
    let close_authority = entries
        .iter()
        .find(|(kind, _)| *kind == MINT_CLOSE_AUTHORITY)
        .filter(|(_, value)| value.len() == 32 && value.iter().any(|b| *b != 0))
        .and_then(|(_, value)| address_at(value, 0));
    let mut rejected: Vec<String> = entries
        .iter()
        .filter(|(kind, _)| !ALLOWED_MINT_EXTENSIONS.contains(kind))
        .map(|(kind, _)| extension_name(*kind))
        .collect();
    if !list_ok {
        rejected.push("unreadable-extension-list".to_owned());
    }
    Ok(ParsedMint {
        decimals: data[44],
        supply: u64_at(data, 36).ok_or(MintProblem::Malformed)?,
        freeze_authority,
        close_authority,
        extensions: entries.iter().map(|(kind, _)| *kind).collect(),
        rejected,
    })
}

/// What the SDK reads from a token account.
#[derive(Debug, Clone)]
pub(crate) struct ParsedTokenAccount {
    pub mint: Address,
    pub owner: Address,
    pub amount: u64,
    pub frozen: bool,
    /// Token-2022 `MemoTransfer` with required incoming memos switched on.
    pub memo_required: bool,
    /// Token-2022 `CpiGuard` switched on: a transfer made in a cross-program call from this
    /// account fails.
    pub cpi_guard: bool,
}

/// Reads a token account as the program does: exactly 165 bytes under SPL Token; under Token-2022
/// 165 bytes, or more with the account-type byte `2` at 165 (a multisig's length excluded).
/// `None` when it is not one or is uninitialized.
pub(crate) fn parse_token_account(data: &[u8], kind: TokenKind) -> Option<ParsedTokenAccount> {
    let is_account = data.len() == ACCOUNT_LEN
        || (kind == TokenKind::Token2022
            && data.len() > ACCOUNT_LEN
            && data.len() != MULTISIG_LEN
            && data[ACCOUNT_LEN] == ACCOUNT_TYPE_ACCOUNT);
    if !is_account {
        return None;
    }
    let state = data[108];
    if state == 0 {
        return None;
    }
    let extensions = if data.len() > ACCOUNT_LEN {
        extension_list(&data[TLV_START..]).unwrap_or_default()
    } else {
        Vec::new()
    };
    let switched_on = |wanted: u16| {
        extensions
            .iter()
            .find(|(kind, _)| *kind == wanted)
            .is_some_and(|(_, value)| value.first().is_some_and(|b| *b != 0))
    };
    Some(ParsedTokenAccount {
        mint: address_at(data, 0)?,
        owner: address_at(data, 32)?,
        amount: u64_at(data, 64)?,
        frozen: state == 2,
        memo_required: switched_on(MEMO_TRANSFER),
        cpi_guard: switched_on(CPI_GUARD),
    })
}
