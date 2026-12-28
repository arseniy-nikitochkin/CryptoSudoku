// Independent helpers for the client tests: base58, SHA-256, and a program
// derived address routine that does not use the generated finders or Kit's.
// Written from the Solana address rules: a PDA is
// SHA-256(seeds || program id || "ProgramDerivedAddress") for the highest bump,
// counting down from 255, whose hash is not a point on the Ed25519 curve.

import { createHash } from "node:crypto";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function b58encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  return "1".repeat(zeros) + out;
}

export function b58decode(text: string): Uint8Array {
  let n = 0n;
  for (const ch of text) {
    const digit = ALPHABET.indexOf(ch);
    if (digit < 0) throw new Error(`not base58: ${ch}`);
    n = n * 58n + BigInt(digit);
  }
  const body: number[] = [];
  while (n > 0n) {
    body.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  let zeros = 0;
  while (zeros < text.length && text[zeros] === "1") zeros++;
  return Uint8Array.from([...new Array<number>(zeros).fill(0), ...body]);
}

export function sha256(...parts: Uint8Array[]): Uint8Array {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return new Uint8Array(hash.digest());
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function u64le(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value, true);
  return out;
}

export function i64le(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, value, true);
  return out;
}

export function u32le(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}

export function u16le(value: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value, true);
  return out;
}

export function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

// --- Ed25519 point check (RFC 8032 section 5.1.3, decoding of the y coordinate)

const P = 2n ** 255n - 19n;
const D = (((-121665n * modPow(121666n, P - 2n, P)) % P) + P) % P;

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let b = ((base % modulus) + modulus) % modulus;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    b = (b * b) % modulus;
    e >>= 1n;
  }
  return result;
}

/** True when the 32 bytes decode to a point on the Ed25519 curve. */
export function isOnCurve(bytes: Uint8Array): boolean {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]!);
  const signBit = y >> 255n;
  y &= (1n << 255n) - 1n;
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const u = (y2 - 1n + P) % P;
  const v = (D * y2 + 1n) % P;
  const x2 = (u * modPow(v, P - 2n, P)) % P;
  if (x2 === 0n) return signBit === 0n;
  // x2 is a square mod P (P = 5 mod 8) exactly when x2^((P-1)/2) = 1.
  return modPow(x2, (P - 1n) / 2n, P) === 1n;
}

/** The PDA and canonical bump for `seeds` under `programId`. */
export function findPda(
  programId: string,
  seeds: Uint8Array[],
): { address: string; bump: number } {
  for (let bump = 255; bump >= 0; bump--) {
    const hash = sha256(
      ...seeds,
      Uint8Array.of(bump),
      b58decode(programId),
      utf8("ProgramDerivedAddress"),
    );
    if (!isOnCurve(hash)) return { address: b58encode(hash), bump };
  }
  throw new Error("no bump found");
}

/** The commitment of spec 5.5. */
export function commitmentOf(
  bounty: string,
  solver: string,
  solution: Uint8Array,
): Uint8Array {
  return sha256(
    utf8("sudoku-bounty/commit/v1"),
    b58decode(bounty),
    b58decode(solver),
    solution,
  );
}
