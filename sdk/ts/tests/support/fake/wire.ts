/**
 * Reads a raw transaction the way a test needs it: independent of the SDK's own
 * inspection, built only on Kit's codecs and the Compute Budget wire format.
 */

import {
  type Address,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type Signature,
  type Transaction,
} from "@solana/kit";

export const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111" as Address;

export interface ParsedInstruction {
  readonly program: Address;
  readonly accounts: readonly Address[];
  readonly data: Uint8Array;
}

export interface ParsedTx {
  readonly wire: Uint8Array;
  readonly signature: Signature;
  readonly feePayer: Address;
  readonly signers: readonly Address[];
  readonly blockhash: string;
  readonly instructions: readonly ParsedInstruction[];
  /** Instructions that are not the Compute Budget program's. */
  readonly programInstructions: readonly ParsedInstruction[];
  readonly computeUnitLimit: number | null;
  readonly priceMicroLamports: bigint | null;
}

export function wireOf(tx: Transaction): Uint8Array {
  return new Uint8Array(Buffer.from(getBase64EncodedWireTransaction(tx), "base64"));
}

/** Parses the legacy transaction in `wire`. */
export function parseWire(wire: Uint8Array): ParsedTx {
  const tx = getTransactionDecoder().decode(wire);
  const compiled = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (compiled.version === 1) throw new Error("The fake reads legacy and v0 messages only.");
  const keys = compiled.staticAccounts;
  const feePayer = keys[0] as Address;
  const signatureBytes = tx.signatures[feePayer];
  if (!signatureBytes) throw new Error("The transaction carries no fee payer signature.");
  const signature = getBase58Decoder().decode(signatureBytes) as Signature;
  const instructions: ParsedInstruction[] = compiled.instructions.map((ix) => ({
    program: keys[ix.programAddressIndex] as Address,
    accounts: (ix.accountIndices ?? []).map((i) => keys[i] as Address),
    data: ix.data ? new Uint8Array(ix.data) : new Uint8Array(),
  }));
  let limit: number | null = null;
  let price: bigint | null = null;
  for (const ix of instructions) {
    if (ix.program !== COMPUTE_BUDGET) continue;
    const view = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
    if (ix.data[0] === 2 && ix.data.length === 5) limit = view.getUint32(1, true);
    if (ix.data[0] === 3 && ix.data.length === 9) price = view.getBigUint64(1, true);
  }
  return {
    wire,
    signature,
    feePayer,
    signers: keys.slice(0, compiled.header.numSignerAccounts),
    blockhash: String(compiled.lifetimeToken),
    instructions,
    programInstructions: instructions.filter((ix) => ix.program !== COMPUTE_BUDGET),
    computeUnitLimit: limit,
    priceMicroLamports: price,
  };
}

/** The priority fee in lamports a price and limit pay: `ceil(price * limit / 1,000,000)`. */
export function priorityLamports(price: bigint, limit: number): bigint {
  return (price * BigInt(limit) + 999_999n) / 1_000_000n;
}

/** Whether `needle` occurs in `haystack`. */
export function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0) return true;
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}
