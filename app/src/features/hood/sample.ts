/**
 * The Proof lab's fixed sample (spec 8, "Proof lab"): a 4x4 puzzle with one
 * solution, a wrong solution that repeats a value, and two sample wallet
 * addresses. The addresses are the base58 text of fixed bytes: nobody holds a
 * key for them, and they are never used to sign or to read anything.
 */

import type { HoodInput, HoodVariation } from "./model.ts";

/** The sample's givens, row-major; 0 is empty. Six givens, one solution. */
export const SAMPLE_GIVENS: Uint8Array = Uint8Array.from([
  0, 4, 0, 0, 1, 0, 2, 0, 0, 1, 0, 2, 0, 0, 4, 0,
]);

/** The sample's only solution. */
export const SAMPLE_SOLUTION: Uint8Array = Uint8Array.from([
  2, 4, 1, 3, 1, 3, 2, 4, 4, 1, 3, 2, 3, 2, 4, 1,
]);

/** The cell the wrong solution changes: row 2, column 2 (index 5), 3 becomes 4. */
export const WRONG_CELL = 5;

/** The wrong solution: 4 appears twice in row 2, column 2 and box 1. */
export const SAMPLE_WRONG_SOLUTION: Uint8Array = (() => {
  const cells = SAMPLE_SOLUTION.slice();
  cells[WRONG_CELL] = 4;
  return cells;
})();

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Base58 text of bytes, as Solana writes addresses. */
export function base58(bytes: Uint8Array): string {
  const digits: number[] = [0];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += (digits[i] ?? 0) << 8;
      digits[i] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "";
  for (const byte of bytes) {
    if (byte !== 0) break;
    out += "1";
  }
  for (let i = digits.length - 1; i >= 0; i--) out += ALPHABET[digits[i] ?? 0];
  return out;
}

/** Fixed bytes for sample wallet A: 7·i + 19, for i from 0 to 31. */
export const SAMPLE_WALLET_A_BYTES: Uint8Array = Uint8Array.from(
  { length: 32 },
  (_, i) => 7 * i + 19,
);

/** Fixed bytes for sample wallet B: 250 − 5·i, for i from 0 to 31. */
export const SAMPLE_WALLET_B_BYTES: Uint8Array = Uint8Array.from(
  { length: 32 },
  (_, i) => 250 - 5 * i,
);

/** Sample wallet A: the solver who makes the proof. Not a key. */
export const SAMPLE_WALLET_A: string = base58(SAMPLE_WALLET_A_BYTES);

/** Sample wallet B: the one who copies the proof and sends it. Not a key. */
export const SAMPLE_WALLET_B: string = base58(SAMPLE_WALLET_B_BYTES);

/** The input of a lab variation. */
export function labInput(variation: HoodVariation): HoodInput {
  return {
    boxSide: 2,
    givens: SAMPLE_GIVENS,
    solution: variation === "wrong-solution" ? SAMPLE_WRONG_SOLUTION : SAMPLE_SOLUTION,
    prover: SAMPLE_WALLET_A,
    sender: variation === "copied-proof" ? SAMPLE_WALLET_B : SAMPLE_WALLET_A,
    variation,
    sample: true,
  };
}

/** Bytes of a base58 address, or null when the text is not base58 of 32 bytes. */
export function base58Bytes(text: string): Uint8Array | null {
  let value = 0n;
  for (const ch of text) {
    const digit = ALPHABET.indexOf(ch);
    if (digit < 0) return null;
    value = value * 58n + BigInt(digit);
  }
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  if (value !== 0n) return null;
  return out;
}
