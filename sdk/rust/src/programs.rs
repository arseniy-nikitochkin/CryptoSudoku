//! Addresses of the programs the SDK calls besides the Sudoku Bounty program, and the one
//! instruction it builds itself.

use solana_address::{address, Address};
use solana_instruction::{AccountMeta, Instruction};

/// The SPL Token program.
pub(crate) const SPL_TOKEN: Address = address!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
/// The Token-2022 program.
pub(crate) const TOKEN_2022: Address = address!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
/// The Associated Token Account program.
pub(crate) const ASSOCIATED_TOKEN: Address =
    address!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
/// The System program.
pub(crate) const SYSTEM: Address = address!("11111111111111111111111111111111");
/// The Clock sysvar, which the SDK reads as an account.
pub(crate) const CLOCK: Address = address!("SysvarC1ock11111111111111111111111111111111");

/// The associated token account of `owner` for `mint` under `token_program`, and its bump.
pub(crate) fn associated_token(
    owner: &Address,
    mint: &Address,
    token_program: &Address,
) -> (Address, u8) {
    Address::find_program_address(
        &[owner.as_ref(), token_program.as_ref(), mint.as_ref()],
        &ASSOCIATED_TOKEN,
    )
}

/// The idempotent creation of an associated token account: it does nothing when the account
/// exists already. `payer` signs and pays the rent.
pub(crate) fn create_associated_token_idempotent(
    payer: &Address,
    ata: &Address,
    owner: &Address,
    mint: &Address,
    token_program: &Address,
) -> Instruction {
    Instruction {
        program_id: ASSOCIATED_TOKEN,
        accounts: vec![
            AccountMeta::new(*payer, true),
            AccountMeta::new(*ata, false),
            AccountMeta::new_readonly(*owner, false),
            AccountMeta::new_readonly(*mint, false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new_readonly(*token_program, false),
        ],
        data: vec![1],
    }
}
