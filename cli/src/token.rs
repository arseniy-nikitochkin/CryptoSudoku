//! The few token instructions `e2e` needs for its test mint, encoded by hand from the token
//! programs' documentation, and the reading of the Rent sysvar and of a token account's balance.
//!
//! SPL Token and Token-2022 share these layouts. A Token-2022 mint without extensions is as long
//! as an SPL Token mint, so one size serves both.

use solana_address::{address, Address};
use solana_instruction::{AccountMeta, Instruction};

/// The SPL Token program.
pub const SPL_TOKEN: Address = address!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
/// The Token-2022 program.
pub const TOKEN_2022: Address = address!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
/// The Associated Token Account program.
pub const ASSOCIATED_TOKEN: Address = address!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
/// The System program.
pub const SYSTEM: Address = address!("11111111111111111111111111111111");
/// The Clock sysvar, read as an account.
pub const CLOCK_SYSVAR: Address = address!("SysvarC1ock11111111111111111111111111111111");
/// The Rent sysvar, read as an account.
pub const RENT_SYSVAR: Address = address!("SysvarRent111111111111111111111111111111111");

/// The size of a mint without extensions, in both token programs: a 4 byte option and the 32 byte
/// mint authority, the supply (8), the decimals (1), a 1 byte flag and the freeze authority (4 + 32).
pub const MINT_LEN: usize = 82;

/// `InitializeMint2`, which needs no Rent sysvar account.
///
/// Instruction data: the tag `20`, the decimals (1 byte), the mint authority (32 bytes) and the
/// freeze authority as an option (`0` for none, or `1` and 32 bytes), here none: 35 bytes.
/// Accounts: the mint, writable.
pub fn initialize_mint2(
    token_program: &Address,
    mint: &Address,
    decimals: u8,
    authority: &Address,
) -> Instruction {
    let mut data = vec![20, decimals];
    data.extend_from_slice(authority.as_ref());
    data.push(0);
    Instruction {
        program_id: *token_program,
        accounts: vec![AccountMeta::new(*mint, false)],
        data,
    }
}

/// `MintTo`.
///
/// Instruction data: the tag `7` and the amount in base units (8 bytes, little endian).
/// Accounts: the mint (writable), the destination token account (writable), the mint authority
/// (signer).
pub fn mint_to(
    token_program: &Address,
    mint: &Address,
    destination: &Address,
    authority: &Address,
    amount: u64,
) -> Instruction {
    let mut data = vec![7];
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction {
        program_id: *token_program,
        accounts: vec![
            AccountMeta::new(*mint, false),
            AccountMeta::new(*destination, false),
            AccountMeta::new_readonly(*authority, true),
        ],
        data,
    }
}

/// The associated token account of `owner` for `mint`: the program derived address of the seeds
/// owner, token program and mint under the Associated Token Account program.
pub fn associated_token_account(
    owner: &Address,
    mint: &Address,
    token_program: &Address,
) -> Address {
    Address::find_program_address(
        &[owner.as_ref(), token_program.as_ref(), mint.as_ref()],
        &ASSOCIATED_TOKEN,
    )
    .0
}

/// `CreateIdempotent` of the Associated Token Account program: creates the account, or does
/// nothing when it exists.
///
/// Instruction data: the tag `1`. Accounts: the payer (writable, signer), the new account
/// (writable), its owner, the mint, the System program and the token program.
pub fn create_associated_token_account_idempotent(
    payer: &Address,
    owner: &Address,
    mint: &Address,
    token_program: &Address,
) -> (Address, Instruction) {
    let account = associated_token_account(owner, mint, token_program);
    let instruction = Instruction {
        program_id: ASSOCIATED_TOKEN,
        accounts: vec![
            AccountMeta::new(*payer, true),
            AccountMeta::new(account, false),
            AccountMeta::new_readonly(*owner, false),
            AccountMeta::new_readonly(*mint, false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new_readonly(*token_program, false),
        ],
        data: vec![1],
    };
    (account, instruction)
}

/// The balance of a token account: its `amount` field, 8 bytes at offset 64 (after the mint and
/// the owner), the same in both token programs.
pub fn token_balance(account_data: &[u8]) -> Option<u64> {
    let bytes = account_data.get(64..72)?;
    Some(u64::from_le_bytes(bytes.try_into().ok()?))
}

/// The rent-exempt minimum for `data_len` bytes of account data, from the data of the Rent
/// sysvar: the lamports per byte (8 bytes, little endian), a deprecated 8 byte threshold and a
/// deprecated burn percentage. The minimum is `(128 + data_len)` times the rate, times 2 when the
/// threshold is the float `2.0` (the rate then counts a year; since SIMD-0194 the threshold is
/// `1.0`). Any other threshold is refused rather than computed with floating point.
pub fn rent_minimum(sysvar_data: &[u8], data_len: usize) -> Result<u64, String> {
    const ONE: [u8; 8] = [0, 0, 0, 0, 0, 0, 240, 63];
    const TWO: [u8; 8] = [0, 0, 0, 0, 0, 0, 0, 64];
    let unreadable = || "the Rent sysvar is not in a layout this tool reads".to_owned();
    let rate = u64::from_le_bytes(
        sysvar_data
            .get(..8)
            .and_then(|b| b.try_into().ok())
            .ok_or_else(unreadable)?,
    );
    let threshold: [u8; 8] = sysvar_data
        .get(8..16)
        .and_then(|b| b.try_into().ok())
        .ok_or_else(unreadable)?;
    let factor: u64 = match threshold {
        ONE => 1,
        TWO => 2,
        _ => return Err(unreadable()),
    };
    let size = u64::try_from(data_len).map_err(|_| unreadable())?;
    size.checked_add(128)
        .and_then(|bytes| bytes.checked_mul(rate))
        .and_then(|rent| rent.checked_mul(factor))
        .ok_or_else(unreadable)
}
