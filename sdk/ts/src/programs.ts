/**
 * Addresses of the programs the SDK calls besides the Sudoku Bounty program.
 */

import type { Address } from "@solana/kit";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";

/** The SPL Token program. */
export const SPL_TOKEN_PROGRAM: Address = TOKEN_PROGRAM_ADDRESS;
/** The Token-2022 program. */
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" as Address;
/** The Associated Token Account program. */
export const ASSOCIATED_TOKEN_PROGRAM: Address = ASSOCIATED_TOKEN_PROGRAM_ADDRESS;
/** The System program. */
export const SYSTEM_PROGRAM = "11111111111111111111111111111111" as Address;
/** The Compute Budget program. */
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111" as Address;
/** The program that owns the sysvar accounts. */
export const SYSVAR_PROGRAM = "Sysvar1111111111111111111111111111111111111" as Address;
