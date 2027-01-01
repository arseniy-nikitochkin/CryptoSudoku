// Proofs that are uploaded, in LiteSVM (spec 7.5 "Proofs that are uploaded", 15.10, 15.17): a world
// of scheme 5 with the real prover behind a cache, and a reader of the instructions of every
// transaction a client sent. Written from the spec; the SDK is used through its public API only.

import {
  type Address,
  getCompiledTransactionMessageDecoder,
  type Signature,
  type Transaction,
} from "@solana/kit";
import { findProofUploadPda } from "@sudoku-bounty/client";
import type { ProgressReport } from "../../../src/index.ts";
import { type ProofSetup, proofFor, type Send } from "./proof.ts";
import { PROGRAM_ID } from "./world.ts";

/** The names of the program's instructions by their discriminator byte (spec 5.3, 15.10). */
export const INSTRUCTION_NAMES: Record<number, string> = {
  9: "submit_proof_sol",
  10: "submit_proof_token",
  11: "close_winner_record",
  12: "resize_proof_upload",
  13: "write_proof_upload",
  14: "close_proof_upload",
  15: "submit_uploaded_proof_sol",
  16: "submit_uploaded_proof_token",
};

/** The bytes of a proof upload's header (spec 15.10). */
export const UPLOAD_HEADER = 68;
/** The most a proof of scheme 5 has (spec 15.17). */
export const MAX_PROOF = 48_660;
/** What fits one transaction with a compute budget set (spec 15.17). */
export const CHUNK = 967;
export const CHUNK_SEPARATE_PAYER = 871;

/** One instruction of the program, as a transaction carries it. */
export interface Decoded {
  readonly name: string;
  readonly data: Uint8Array;
  /** The addresses of its accounts, in order. */
  readonly accounts: readonly Address[];
}

/** The program's instructions in a transaction, in order. */
export function programInstructions(transaction: Transaction): Decoded[] {
  const message = getCompiledTransactionMessageDecoder().decode(
    transaction.messageBytes,
  ) as unknown as {
    staticAccounts: readonly Address[];
    instructions: readonly {
      programAddressIndex: number;
      accountIndices?: readonly number[];
      data?: Uint8Array;
    }[];
  };
  const program = message.staticAccounts.indexOf(PROGRAM_ID);
  const out: Decoded[] = [];
  for (const instruction of message.instructions) {
    if (instruction.programAddressIndex !== program || instruction.data === undefined) continue;
    const data = new Uint8Array(instruction.data);
    out.push({
      name: INSTRUCTION_NAMES[data[0] as number] ?? `instruction ${data[0]}`,
      data,
      accounts: (instruction.accountIndices ?? []).map((i) => message.staticAccounts[i] as Address),
    });
  }
  return out;
}

/** Every first send of a signature, with the program's instructions it carries. */
export function versionsOf(sends: readonly Send[]) {
  return sends
    .filter((send) => send.first)
    .map((send) => ({ send, instructions: programInstructions(send.transaction) }));
}

/** The first sends that carry `name` as their first program instruction. */
export function sendsOf(sends: readonly Send[], name: string) {
  return versionsOf(sends).filter(({ instructions }) => instructions[0]?.name === name);
}

/** The offset and length of a `write_proof_upload`: `[13, offset u32, length u32, bytes]`. */
export function writeOf(instruction: Decoded): { offset: number; bytes: Uint8Array } {
  const view = new DataView(instruction.data.buffer, instruction.data.byteOffset);
  const offset = view.getUint32(1, true);
  const length = view.getUint32(5, true);
  return { offset, bytes: instruction.data.subarray(9, 9 + length) };
}

/** The `length` of a `resize_proof_upload`. */
export function resizeLength(instruction: Decoded): number {
  return new DataView(instruction.data.buffer, instruction.data.byteOffset).getUint32(1, true);
}

/** The address of the upload of `(bounty, solver)`. */
export async function uploadAddress(bounty: Address, solver: Address): Promise<Address> {
  return (await findProofUploadPda({ bounty, solver }))[0];
}

/** The reports of one type. */
export function reportsOf<T extends ProgressReport["type"]>(
  reports: readonly ProgressReport[],
  type: T,
): Extract<ProgressReport, { type: T }>[] {
  return reports.filter((r): r is Extract<ProgressReport, { type: T }> => r.type === type);
}

/** The signatures of the first sends, in order. */
export const signaturesOf = (sends: readonly Send[]): Signature[] =>
  sends.filter((s) => s.first).map((s) => s.signature);

/** The length of a proof upload's data, or null when it does not exist. */
export function uploadLength(s: ProofSetup, address: Address): number | null {
  return s.world.exists(address) ? s.world.dataOf(address).length : null;
}

/** The proof the real prover makes for solver `i` of the setup: the bytes a call of that solver writes. */
export function starkProofOf(s: ProofSetup, i = 0): Promise<Uint8Array> {
  return proofFor(5, {
    boxSide: 2,
    givens: s.givens,
    solution: s.solution,
    wallet: (s.people[i] as { address: Address }).address,
  });
}

/** How many parts a call of solver `i` writes with a separate fee payer: the length of its proof over 871. */
export async function partsOf(s: ProofSetup, i = 0): Promise<number> {
  return Math.ceil((await starkProofOf(s, i)).length / CHUNK_SEPARATE_PAYER);
}
