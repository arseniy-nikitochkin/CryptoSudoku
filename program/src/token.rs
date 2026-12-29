//! Token programs, mints and token accounts (spec 5.3, 5.6).
//!
//! SPL Token and Token-2022 share one code path. This module identifies the
//! token program, reads mints and token accounts, applies the mint rules of
//! spec 5.6 and checks prize and refund destinations. It moves nothing; the
//! settlement routines do.
//!
//! Mints and token accounts are read through borrow-checked byte slices at the
//! fixed offsets of the token programs' layouts, after their owner is checked
//! against a [`TokenProgram`], which only its own check builds. Nothing is
//! cast. Errors:
//!
//! - token program is neither SPL Token nor Token-2022: `UnsupportedTokenProgram`;
//! - wrong Associated Token Account program id: `IncorrectProgramId`;
//! - mint is not `bounty.mint`: `MintMismatch`;
//! - vault is not `bounty.vault`, or not the Bounty's associated token account
//!   at creation: `VaultMismatch`;
//! - mint or token account not owned by the token program: `InvalidAccountOwner`;
//! - not a mint, or not a token account, by length and account-type byte:
//!   `InvalidAccountData`;
//! - mint or token account not initialized: `UninitializedAccount`;
//! - Token-2022 mint extension outside the allowlist, or an extension list
//!   that cannot be read to its end: `UnsupportedMintExtension`;
//! - vault that does not look like a fresh associated token account:
//!   `InvalidVault`;
//! - destination is the vault: `DuplicateAccounts`;
//! - destination authority is not the payee, or a claim the solver did not
//!   sign does not pay the solver's associated token account:
//!   `DestinationNotOwned`.

use pinocchio::{error::ProgramError, AccountView, Address, ProgramResult};
use pinocchio_token_2022::state::ExtensionType;

use crate::{
    error::SudokuBountyError,
    state::{Asset, Bounty},
};

/// The SPL Token program.
pub const TOKEN_PROGRAM_ID: Address = pinocchio_token::ID;
/// The Token-2022 program.
pub const TOKEN_2022_PROGRAM_ID: Address = pinocchio_token_2022::ID;
/// The Associated Token Account program.
pub const ASSOCIATED_TOKEN_PROGRAM_ID: Address = pinocchio_associated_token_account::ID;

/// Token-2022 mint extensions a bounty accepts (spec 5.6); their type numbers
/// are 3, 10, 18, 19, 20, 21, 22, 23 and 25. Any other type, known or not, is
/// rejected by its presence alone.
const ALLOWED_MINT_EXTENSIONS: [ExtensionType; 9] = [
    ExtensionType::MintCloseAuthority,
    ExtensionType::InterestBearingConfig,
    ExtensionType::MetadataPointer,
    ExtensionType::TokenMetadata,
    ExtensionType::GroupPointer,
    ExtensionType::TokenGroup,
    ExtensionType::GroupMemberPointer,
    ExtensionType::TokenGroupMember,
    ExtensionType::ScaledUiAmount,
];

// Layout of a mint, the same in both programs.
const MINT_LEN: usize = 82;
const MINT_DECIMALS: usize = 44;
const MINT_IS_INITIALIZED: usize = 45;

// Layout of a token account, the same in both programs.
const ACCOUNT_LEN: usize = 165;
const ACCOUNT_OWNER: usize = 32;
const ACCOUNT_AMOUNT: usize = 64;
const ACCOUNT_AMOUNT_END: usize = 72;
const ACCOUNT_STATE: usize = 108;

// Token-2022 extended layout: a mint is padded with zeros to the length of a
// token account; the account-type byte follows, then the extension entries,
// each a `u16` type, a `u16` length and the value. A multisig has its own
// length and never carries extensions.
const MULTISIG_LEN: usize = 355;
const ACCOUNT_TYPE_INDEX: usize = ACCOUNT_LEN;
const ACCOUNT_TYPE_MINT: u8 = 1;
const ACCOUNT_TYPE_ACCOUNT: u8 = 2;
const TLV_START: usize = ACCOUNT_LEN + 1;

/// The token program passed to a token instruction, checked to be SPL Token
/// or Token-2022, with the asset it stands for. Only [`TokenProgram::check`]
/// builds one, so every owner check against it compares with one of the two
/// token programs, never with an arbitrary program named in the instruction.
#[derive(Clone, Copy)]
pub struct TokenProgram<'a> {
    account: &'a AccountView,
    asset: Asset,
}

impl<'a> TokenProgram<'a> {
    /// The account must be SPL Token or Token-2022. Fails with
    /// `UnsupportedTokenProgram` for any other account.
    pub fn check(account: &'a AccountView) -> Result<Self, ProgramError> {
        let asset = if account.address() == &TOKEN_PROGRAM_ID {
            Asset::SplToken
        } else if account.address() == &TOKEN_2022_PROGRAM_ID {
            Asset::Token2022
        } else {
            return Err(SudokuBountyError::UnsupportedTokenProgram.into());
        };
        Ok(Self { account, asset })
    }

    /// The program account, for a call to it.
    pub fn view(&self) -> &'a AccountView {
        self.account
    }

    /// The program's address: SPL Token or Token-2022.
    pub fn address(&self) -> &'a Address {
        self.account.address()
    }

    /// `SplToken` or `Token2022`, never `Sol`.
    pub fn asset(&self) -> Asset {
        self.asset
    }
}

/// The account must be the Associated Token Account program, checked before
/// any call to it.
pub fn require_associated_token_program(account: &AccountView) -> ProgramResult {
    if account.address() == &ASSOCIATED_TOKEN_PROGRAM_ID {
        Ok(())
    } else {
        Err(ProgramError::IncorrectProgramId)
    }
}

/// The associated token account of `wallet` for `mint` under `token_program`.
pub fn find_associated_token_address(
    wallet: &Address,
    token_program: &Address,
    mint: &Address,
) -> Result<Address, ProgramError> {
    Address::derive_program_address(
        &[wallet.as_ref(), token_program.as_ref(), mint.as_ref()],
        &ASSOCIATED_TOKEN_PROGRAM_ID,
    )
    .map(|(address, _)| address)
    .ok_or(ProgramError::InvalidSeeds)
}

/// A token bounty's mint and token program, checked, with the mint's decimals
/// for `TransferChecked`. It can only be built by [`TokenMint::for_new_bounty`]
/// at creation, and by [`TokenMint::for_bounty`] or
/// [`TokenMint::for_closing_bounty`] afterwards, so holding one means the
/// checks have run.
#[derive(Clone, Copy)]
pub struct TokenMint<'a> {
    token_program: TokenProgram<'a>,
    mint: &'a AccountView,
    /// Read from the mint when the value is built, or `None` until a transfer
    /// needs it ([`TokenMint::for_closing_bounty`]).
    decimals: Option<u8>,
}

impl<'a> TokenMint<'a> {
    /// The token program account, SPL Token or Token-2022, matching the asset.
    pub fn token_program(&self) -> &'a AccountView {
        self.token_program.view()
    }

    /// The mint account. Its address is the bounty's mint.
    pub fn mint(&self) -> &'a AccountView {
        self.mint
    }

    /// The asset of the token program: `SplToken` or `Token2022`, never `Sol`.
    pub fn asset(&self) -> Asset {
        self.token_program.asset()
    }

    /// The mint's decimals, for `TransferChecked`. If the mint was not read
    /// when this value was built, it is read now: it must be owned by the token
    /// program (`InvalidAccountOwner`) and be a mint (`InvalidAccountData`,
    /// `UninitializedAccount`).
    pub fn decimals(&self) -> Result<u8, ProgramError> {
        match self.decimals {
            Some(decimals) => Ok(decimals),
            None => read_decimals(self.mint, self.token_program),
        }
    }

    /// The mint of a new bounty (spec 5.3 `create_bounty_token`, 5.6): the
    /// checked token program owns the mint, the account is a mint, and every
    /// Token-2022 extension on it is on the allowlist.
    pub fn for_new_bounty(
        token_program: TokenProgram<'a>,
        mint: &'a AccountView,
    ) -> Result<Self, ProgramError> {
        let data = borrow_owned(mint, token_program)?;
        let (decimals, extensions) = read_mint(&data, token_program.asset())?;
        check_mint_extensions(extensions)?;
        Ok(Self {
            token_program,
            mint,
            decimals: Some(decimals),
        })
    }

    /// The mint of an existing bounty (spec 5.3, "Asset"): the mint is
    /// `bounty.mint` and the vault is `bounty.vault`, then the mint is owned
    /// by the checked token program and is a mint. Its extensions were checked
    /// at creation, and none outside the allowlist can be added to an
    /// initialized mint. The caller has checked that the token program matches
    /// `bounty.asset`.
    pub fn for_bounty(
        token_program: TokenProgram<'a>,
        mint: &'a AccountView,
        vault: &AccountView,
        bounty: &Bounty,
    ) -> Result<Self, ProgramError> {
        let token = Self::for_closing_bounty(token_program, mint, vault, bounty)?;
        let decimals = token.decimals()?;
        Ok(Self {
            decimals: Some(decimals),
            ..token
        })
    }

    /// As [`TokenMint::for_bounty`], but the mint account is not read until a
    /// transfer needs its decimals (spec 5.3 `close_bounty_token`). Only the
    /// mint's address is compared with `bounty.mint`. A mint with a close
    /// authority can be closed once the vault is empty, and the final close
    /// must still succeed then.
    pub fn for_closing_bounty(
        token_program: TokenProgram<'a>,
        mint: &'a AccountView,
        vault: &AccountView,
        bounty: &Bounty,
    ) -> Result<Self, ProgramError> {
        if mint.address() != bounty.mint() {
            return Err(SudokuBountyError::MintMismatch.into());
        }
        if vault.address() != bounty.vault() {
            return Err(SudokuBountyError::VaultMismatch.into());
        }
        Ok(Self {
            token_program,
            mint,
            decimals: None,
        })
    }

    /// Checks that the vault looks like a fresh associated token account
    /// (spec 5.6), whether the idempotent create made it now or found it
    /// already at its address. Under SPL Token it has exactly the base length.
    /// Under Token-2022 it has the base length, or it is a token account with
    /// an extension list holding nothing but `ImmutableOwner`, which the
    /// Associated Token Account program adds; that is 170 bytes for a mint
    /// whose extensions are all on the allowlist, since none of them requires
    /// an account extension. Any other account extension, such as
    /// `NonTransferableAccount` left by an earlier mint at the same address,
    /// fails with `InvalidVault`. The vault must be owned by the token program
    /// (`InvalidAccountOwner`).
    pub fn check_fresh_vault(&self, vault: &AccountView) -> ProgramResult {
        let data = borrow_owned(vault, self.token_program)?;
        let fresh = data.len() == ACCOUNT_LEN
            || (self.asset() == Asset::Token2022
                && data.len() > ACCOUNT_LEN
                && data.len() != MULTISIG_LEN
                && data.get(ACCOUNT_TYPE_INDEX) == Some(&ACCOUNT_TYPE_ACCOUNT)
                && data.get(TLV_START..).is_some_and(|entries| {
                    extension_list_allows(entries, is_fresh_vault_extension)
                }));
        if fresh {
            Ok(())
        } else {
            Err(SudokuBountyError::InvalidVault.into())
        }
    }

    /// The token balance of a token account of this program, read after its
    /// owner and layout are checked.
    pub fn balance(&self, account: &AccountView) -> Result<u64, ProgramError> {
        let data = borrow_owned(account, self.token_program)?;
        let fields = read_token_account(&data, self.asset())?;
        Ok(fields.amount)
    }

    /// Checks a prize or refund destination (spec 5.6, "Destination
    /// accounts"): it is not the vault, it is a token account of this
    /// program, and its authority is `payee`. `TransferChecked` itself
    /// enforces that it holds the bounty's mint.
    pub fn check_destination(
        &self,
        destination: &AccountView,
        vault: &AccountView,
        payee: &Address,
    ) -> ProgramResult {
        if destination.address() == vault.address() {
            return Err(SudokuBountyError::DuplicateAccounts.into());
        }
        let data = borrow_owned(destination, self.token_program)?;
        let fields = read_token_account(&data, self.asset())?;
        if &fields.owner != payee {
            return Err(SudokuBountyError::DestinationNotOwned.into());
        }
        Ok(())
    }

    /// Checks that `destination` is the associated token account of `wallet`
    /// for this mint. Fails with `DestinationNotOwned`.
    pub fn check_associated_destination(
        &self,
        destination: &AccountView,
        wallet: &Address,
    ) -> ProgramResult {
        let expected = find_associated_token_address(
            wallet,
            self.token_program.address(),
            self.mint.address(),
        )?;
        if destination.address() == &expected {
            Ok(())
        } else {
            Err(SudokuBountyError::DestinationNotOwned.into())
        }
    }
}

/// Borrows the data of a mint or token account after checking that the token
/// program owns it. The program is a [`TokenProgram`], so the owner compared
/// with is SPL Token or Token-2022. Fails with `InvalidAccountOwner`.
#[allow(
    clippy::disallowed_methods,
    reason = "reads a mint or token account only after checking that SPL Token or Token-2022 owns it"
)]
fn borrow_owned<'b>(
    account: &'b AccountView,
    token_program: TokenProgram<'_>,
) -> Result<pinocchio::account::Ref<'b, [u8]>, ProgramError> {
    if !account.owned_by(token_program.address()) {
        return Err(ProgramError::InvalidAccountOwner);
    }
    account.try_borrow()
}

/// Reads the decimals of a mint of the token program, after checking that the
/// program owns it and that it is a mint.
fn read_decimals(mint: &AccountView, token_program: TokenProgram<'_>) -> Result<u8, ProgramError> {
    let data = borrow_owned(mint, token_program)?;
    let (decimals, _) = read_mint(&data, token_program.asset())?;
    Ok(decimals)
}

/// Reads a mint of `asset`'s program: its decimals and its extension entries,
/// empty for a mint without extensions.
///
/// An SPL Token mint has exactly the base length. A Token-2022 mint has the
/// base length, or more than a token account's length with zero padding up to
/// it, and the mint account-type byte after it; a multisig's length is
/// excluded. Fails with `InvalidAccountData`, or `UninitializedAccount` if the
/// mint is not initialized.
fn read_mint(data: &[u8], asset: Asset) -> Result<(u8, &[u8]), ProgramError> {
    let extensions = if data.len() == MINT_LEN {
        &[][..]
    } else if asset == Asset::Token2022 && data.len() > ACCOUNT_LEN && data.len() != MULTISIG_LEN {
        let padding = data
            .get(MINT_LEN..ACCOUNT_TYPE_INDEX)
            .ok_or(ProgramError::InvalidAccountData)?;
        if padding.iter().any(|byte| *byte != 0) {
            return Err(ProgramError::InvalidAccountData);
        }
        if data.get(ACCOUNT_TYPE_INDEX) != Some(&ACCOUNT_TYPE_MINT) {
            return Err(ProgramError::InvalidAccountData);
        }
        data.get(TLV_START..)
            .ok_or(ProgramError::InvalidAccountData)?
    } else {
        return Err(ProgramError::InvalidAccountData);
    };
    match data.get(MINT_IS_INITIALIZED) {
        Some(1) => {}
        Some(0) => return Err(ProgramError::UninitializedAccount),
        _ => return Err(ProgramError::InvalidAccountData),
    }
    let decimals = *data
        .get(MINT_DECIMALS)
        .ok_or(ProgramError::InvalidAccountData)?;
    Ok((decimals, extensions))
}

/// Fails with `UnsupportedMintExtension` unless every entry of a Token-2022
/// mint's extension list is on the allowlist and the list can be read to its
/// end.
fn check_mint_extensions(entries: &[u8]) -> ProgramResult {
    if extension_list_allows(entries, is_allowed_mint_extension) {
        Ok(())
    } else {
        Err(SudokuBountyError::UnsupportedMintExtension.into())
    }
}

fn is_allowed_mint_extension(extension_type: u16) -> bool {
    ALLOWED_MINT_EXTENSIONS
        .iter()
        .any(|allowed| *allowed as u16 == extension_type)
}

fn is_fresh_vault_extension(extension_type: u16) -> bool {
    extension_type == ExtensionType::ImmutableOwner as u16
}

/// Reads a Token-2022 extension list to its end. True if every entry's type
/// passes `allowed` and the list is well-formed.
///
/// The list ends at an entry of type `Uninitialized` (0), or where fewer than
/// two bytes remain, as Token-2022 itself reads it. The bytes after the end
/// must be zero, so nothing is hidden behind it. An entry whose header or value
/// runs past the data is malformed.
fn extension_list_allows(mut entries: &[u8], allowed: fn(u16) -> bool) -> bool {
    loop {
        let Some((extension_type, rest)) = entries.split_first_chunk::<2>() else {
            return all_zero(entries);
        };
        let extension_type = u16::from_le_bytes(*extension_type);
        if extension_type == ExtensionType::Uninitialized as u16 {
            return all_zero(rest);
        }
        if !allowed(extension_type) {
            return false;
        }
        let Some((length, rest)) = rest.split_first_chunk::<2>() else {
            return false;
        };
        let length = usize::from(u16::from_le_bytes(*length));
        let Some((_value, rest)) = rest.split_at_checked(length) else {
            return false;
        };
        entries = rest;
    }
}

fn all_zero(bytes: &[u8]) -> bool {
    bytes.iter().all(|byte| *byte == 0)
}

/// The fields of a token account this program reads.
struct TokenAccountFields {
    owner: Address,
    amount: u64,
}

/// Reads a token account of `asset`'s program.
///
/// An SPL Token account has exactly the base length. A Token-2022 account has
/// the base length, or more with the account-type byte for a token account
/// after it; a multisig's length is excluded. Fails with `InvalidAccountData`,
/// or `UninitializedAccount` if the account is not initialized.
fn read_token_account(data: &[u8], asset: Asset) -> Result<TokenAccountFields, ProgramError> {
    let is_account = data.len() == ACCOUNT_LEN
        || (asset == Asset::Token2022
            && data.len() > ACCOUNT_LEN
            && data.len() != MULTISIG_LEN
            && data.get(ACCOUNT_TYPE_INDEX) == Some(&ACCOUNT_TYPE_ACCOUNT));
    if !is_account {
        return Err(ProgramError::InvalidAccountData);
    }
    if data.get(ACCOUNT_STATE) == Some(&0) {
        return Err(ProgramError::UninitializedAccount);
    }
    let owner = data
        .get(ACCOUNT_OWNER..ACCOUNT_AMOUNT)
        .and_then(|bytes| <[u8; 32]>::try_from(bytes).ok())
        .ok_or(ProgramError::InvalidAccountData)?;
    let amount = data
        .get(ACCOUNT_AMOUNT..ACCOUNT_AMOUNT_END)
        .and_then(|bytes| <[u8; 8]>::try_from(bytes).ok())
        .ok_or(ProgramError::InvalidAccountData)?;
    Ok(TokenAccountFields {
        owner: Address::new_from_array(owner),
        amount: u64::from_le_bytes(amount),
    })
}
