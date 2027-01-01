/**
 * Reads a transaction's message from the bytes that are signed and sent, never
 * from the instruction objects that built it: the demo key's check (spec 8
 * "Wallet") and the naming of a failing instruction (spec 8 "Showing what
 * happens on-chain") both rest on what the chain sees.
 */

import { type Address, getCompiledTransactionMessageDecoder } from "@solana/kit";
import type { InstructionSummary, ProgramLabel } from "../events.ts";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  COMPUTE_BUDGET_PROGRAM_ID,
  type ExternalInstructionName,
  INSTRUCTIONS,
  type InstructionName,
  SYSTEM_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "../program.ts";

/** One instruction of a compiled message. */
export interface MessageInstruction {
  readonly program: Address;
  /** The instruction data, empty when it has none. */
  readonly data: Uint8Array;
  /** How many accounts it names. */
  readonly accounts: number;
}

/** What a compiled message holds, as far as the app checks it. */
export interface DecodedMessage {
  readonly version: "legacy" | 0 | 1;
  /** The first static account: the fee payer. */
  readonly feePayer: Address | null;
  /** Address lookup tables the message loads accounts from. */
  readonly lookupTables: number;
  /** Accounts listed in the message itself. */
  readonly staticAccounts: number;
  /** Signatures the message requires. */
  readonly signers: number;
  readonly instructions: readonly MessageInstruction[];
}

/** Decodes message bytes; null when they are not a message this client can read. */
export function decodeMessage(bytes: Uint8Array | ArrayLike<number>): DecodedMessage | null {
  try {
    const compiled = getCompiledTransactionMessageDecoder().decode(
      bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes),
    );
    if (compiled.version === 1) {
      return {
        version: 1,
        feePayer: null,
        lookupTables: 0,
        staticAccounts: 0,
        signers: 0,
        instructions: [],
      };
    }
    const instructions: MessageInstruction[] = [];
    for (const instruction of compiled.instructions) {
      const program = compiled.staticAccounts[instruction.programAddressIndex];
      // A program id is always a static account; one outside them is no message the app built.
      if (program === undefined) return null;
      instructions.push({
        program,
        data: Uint8Array.from(instruction.data ?? []),
        accounts: instruction.accountIndices?.length ?? 0,
      });
    }
    return {
      version: compiled.version,
      feePayer: compiled.staticAccounts[0] ?? null,
      lookupTables: compiled.version === 0 ? (compiled.addressTableLookups?.length ?? 0) : 0,
      staticAccounts: compiled.staticAccounts.length,
      signers: compiled.header.numSignerAccounts,
      instructions,
    };
  } catch {
    return null;
  }
}

/** This program's instruction names by discriminator (5.3). */
const BY_DISCRIMINATOR = new Map<number, InstructionName>(
  Object.values(INSTRUCTIONS).map((spec) => [spec.discriminator, spec.name]),
);

/** An instruction as the catalogue names it. */
export type NamedInstruction =
  | { readonly own: true; readonly name: InstructionName }
  | { readonly own: false; readonly name: ExternalInstructionName };

/** Names an instruction of a sent message; null for one the catalogue does not know. */
export function nameInstruction(
  instruction: MessageInstruction,
  program: Address,
): NamedInstruction | null {
  const first = instruction.data[0];
  if (instruction.program === program) {
    const name = first === undefined ? undefined : BY_DISCRIMINATOR.get(first);
    return name ? { own: true, name } : null;
  }
  if (instruction.program === COMPUTE_BUDGET_PROGRAM_ID) {
    if (first === 2) return { own: false, name: "SetComputeUnitLimit" };
    if (first === 3) return { own: false, name: "SetComputeUnitPrice" };
    return null;
  }
  if (instruction.program === ASSOCIATED_TOKEN_PROGRAM_ID) {
    return { own: false, name: "CreateIdempotent" };
  }
  if (instruction.program === SYSTEM_PROGRAM_ID && first === 2) {
    return { own: false, name: "Transfer" };
  }
  return null;
}

/** The part of a proof that a `write_proof_upload` of a sent message writes (15.10); null for any other. */
export function uploadPart(
  instruction: MessageInstruction,
  program: Address,
): { readonly offset: number; readonly bytes: number } | null {
  const named = nameInstruction(instruction, program);
  if (!named?.own || named.name !== "write_proof_upload") return null;
  const { data } = instruction;
  // The discriminator, the offset and the length of the part, both as u32.
  if (data.length < 9) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { offset: view.getUint32(1, true), bytes: view.getUint32(5, true) };
}

const PROGRAM_LABELS = new Map<Address, ProgramLabel>([
  [COMPUTE_BUDGET_PROGRAM_ID, "compute-budget"],
  [SYSTEM_PROGRAM_ID, "system"],
  [ASSOCIATED_TOKEN_PROGRAM_ID, "associated-token"],
  [TOKEN_PROGRAM_ID, "spl-token"],
  [TOKEN_2022_PROGRAM_ID, "token-2022"],
]);

/** An instruction for the "built" view; null for one the catalogue does not name. */
export function summarizeInstruction(
  instruction: MessageInstruction,
  program: Address,
): InstructionSummary | null {
  const named = nameInstruction(instruction, program);
  const label =
    instruction.program === program ? "sudoku-bounty" : PROGRAM_LABELS.get(instruction.program);
  if (named === null || label === undefined) return null;
  return {
    program: label,
    name: named.name,
    dataBytes: instruction.data.length,
    accounts: instruction.accounts,
  };
}
