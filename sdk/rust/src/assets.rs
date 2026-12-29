//! Assets and mints (spec 5.6, 7.2 "Asset detection"): reading a mint, the flags the app shows, and
//! the token account checks made before anything is sent.

use solana_address::Address;

use crate::accounts::token_program_of;
use crate::error::{
    Error, MintReason, Result, TokenAccountError, TokenAccountReason, TokenAccountRole,
    UnsupportedMint,
};
use crate::fees::TokenVariant;
use crate::mints::{
    extension_name, parse_mint, parse_token_account, MintProblem, ParsedMint, ParsedTokenAccount,
    TokenKind,
};
use crate::programs::{SPL_TOKEN, TOKEN_2022};
use crate::retry::Call;
use crate::transport::{AccountSnapshot, Commitment};
use crate::types::{AssetDescription, AssetKind};

/// The kind of token program an owner address is, or `None`.
pub(crate) fn kind_of_program(program: &Address) -> Option<TokenKind> {
    if *program == SPL_TOKEN {
        Some(TokenKind::Spl)
    } else if *program == TOKEN_2022 {
        Some(TokenKind::Token2022)
    } else {
        None
    }
}

/// The token kind of a bounty's asset; `None` for SOL.
pub(crate) fn token_kind(asset: AssetKind) -> Option<TokenKind> {
    match asset {
        AssetKind::Sol => None,
        AssetKind::SplToken => Some(TokenKind::Spl),
        AssetKind::Token2022 => Some(TokenKind::Token2022),
    }
}

fn unsupported(mint: &Address, reason: MintReason) -> Error {
    Error::UnsupportedMint(Box::new(UnsupportedMint {
        mint: *mint,
        reason,
    }))
}

fn token_account_error(
    role: TokenAccountRole,
    account: &Address,
    reason: TokenAccountReason,
    message: impl Into<String>,
) -> Error {
    Error::TokenAccount(Box::new(TokenAccountError {
        role,
        account: *account,
        reason,
        message: message.into(),
    }))
}

/// A mint read, as far as `describe_asset` goes.
pub(crate) struct ReadMint {
    pub description: AssetDescription,
    pub parsed: ParsedMint,
    pub token_program: Address,
}

/// Interprets the account at a mint's address: its owner picks the token program, it must be a
/// mint, and its extensions are read with the program's rules.
pub(crate) fn interpret_mint(
    mint: &Address,
    snapshot: Option<&AccountSnapshot>,
) -> Result<ReadMint> {
    let Some(account) = snapshot else {
        return Err(unsupported(mint, MintReason::NotFound));
    };
    let Some(kind) = kind_of_program(&account.owner) else {
        return Err(unsupported(mint, MintReason::WrongOwner));
    };
    let parsed = parse_mint(&account.data, kind).map_err(|problem| match problem {
        MintProblem::Malformed => unsupported(mint, MintReason::Malformed),
        MintProblem::Uninitialized => unsupported(mint, MintReason::Uninitialized),
    })?;
    Ok(ReadMint {
        description: AssetDescription {
            kind: match kind {
                TokenKind::Spl => AssetKind::SplToken,
                TokenKind::Token2022 => AssetKind::Token2022,
            },
            mint: *mint,
            decimals: parsed.decimals,
            supply: parsed.supply,
            freeze_authority: parsed.freeze_authority,
            close_authority: parsed.close_authority,
            extensions: parsed
                .extensions
                .iter()
                .map(|k| extension_name(*k))
                .collect(),
            rejected_extensions: parsed.rejected.clone(),
        },
        parsed,
        token_program: account.owner,
    })
}

/// Reads a mint.
pub(crate) fn read_mint(call: &Call, mint: &Address, commitment: Commitment) -> Result<ReadMint> {
    let read = call.accounts(&[*mint], commitment, None)?;
    interpret_mint(mint, read.value.first().and_then(Option::as_ref))
}

/// Refuses a mint the program would reject (spec 5.6).
pub(crate) fn assert_accepted(read: &ReadMint) -> Result<()> {
    if read.parsed.rejected.is_empty() {
        return Ok(());
    }
    Err(unsupported(
        &read.description.mint,
        MintReason::Extensions(read.parsed.rejected.clone()),
    ))
}

/// A token account, or `None` when it does not exist.
pub(crate) type ReadTokenAccount = Option<ParsedTokenAccount>;

/// Interprets the snapshot of a token account of `kind`'s program.
pub(crate) fn interpret_token_account(
    snapshot: Option<&AccountSnapshot>,
    address: &Address,
    kind: TokenKind,
    role: TokenAccountRole,
) -> Result<ReadTokenAccount> {
    let program = match kind {
        TokenKind::Spl => SPL_TOKEN,
        TokenKind::Token2022 => TOKEN_2022,
    };
    let Some(snapshot) = snapshot else {
        return Ok(None);
    };
    if snapshot.owner != program {
        // Lamports at an address make no token account; data of another owner does not fit.
        return if snapshot.data.is_empty() {
            Ok(None)
        } else {
            Err(token_account_error(
                role,
                address,
                TokenAccountReason::Malformed,
                format!("{address} is not a token account of the bounty's token program."),
            ))
        };
    }
    parse_token_account(&snapshot.data, kind)
        .map(Some)
        .ok_or_else(|| {
            token_account_error(
                role,
                address,
                TokenAccountReason::Malformed,
                format!("{address} is not an initialized token account."),
            )
        })
}

/// The compute variant of a token instruction for a mint read from `snapshot`. A Token-2022 mint
/// that cannot be read is sized as the dearest case.
pub(crate) fn token_variant(kind: TokenKind, mint: Option<&AccountSnapshot>) -> TokenVariant {
    if kind == TokenKind::Spl {
        return TokenVariant::Spl;
    }
    match mint.map(|m| parse_mint(&m.data, kind)) {
        Some(Ok(parsed)) if parsed.extensions.is_empty() => TokenVariant::Token2022,
        _ => TokenVariant::Token2022Extensions,
    }
}

/// Checks that a prize or refund can be paid into a token account: owned by `owner` (a token
/// account can be given a new owner), holding `mint`, not frozen, and not requiring memos (the
/// program sends none).
pub(crate) fn assert_can_receive(
    address: &Address,
    account: &ParsedTokenAccount,
    mint: &Address,
    owner: &Address,
) -> Result<()> {
    let role = TokenAccountRole::Destination;
    let refuse = |reason, message: String| Err(token_account_error(role, address, reason, message));
    if account.owner != *owner {
        return refuse(
            TokenAccountReason::WrongOwner,
            format!(
                "{address} is owned by {}, not by {owner}, so a payout to it would fail.",
                account.owner
            ),
        );
    }
    if account.mint != *mint {
        return refuse(
            TokenAccountReason::WrongMint,
            format!("{address} holds another mint."),
        );
    }
    if account.frozen {
        return refuse(
            TokenAccountReason::Frozen,
            format!("{address} is frozen, so it cannot receive tokens."),
        );
    }
    if account.memo_required {
        return refuse(
            TokenAccountReason::MemoRequired,
            format!(
                "{address} requires a memo on incoming transfers, which this program cannot send."
            ),
        );
    }
    Ok(())
}

/// The error for a vault that cannot pay.
pub(crate) fn vault_error(address: &Address, reason: TokenAccountReason, message: &str) -> Error {
    token_account_error(TokenAccountRole::Vault, address, reason, message)
}

/// The error for a creator's source account that cannot deposit.
pub(crate) fn source_error(
    address: &Address,
    reason: TokenAccountReason,
    message: String,
) -> Error {
    token_account_error(TokenAccountRole::Source, address, reason, message)
}

/// The associated token account of `owner` for `mint` under the program of `kind`, and its bump.
pub(crate) fn associated_for(
    owner: &Address,
    mint: &Address,
    asset: AssetKind,
) -> Option<(Address, u8)> {
    let program = token_program_of(asset)?;
    Some(crate::programs::associated_token(owner, mint, &program))
}
