/**
 * The solution commitment of spec 5.5, with WebCrypto's SHA-256:
 * `SHA-256("sudoku-bounty/commit/v1" || bounty address || solver address || solution bytes)`,
 * the addresses as their 32 raw bytes. Until M7 this is the app's own port;
 * the SDK's replaces it (spec 8 "What runs where"). WebCrypto is looked up at
 * call time, so importing this module is safe during server rendering.
 */

import { type Address, getAddressEncoder } from "@solana/kit";
import { ChainError } from "./errors.ts";
import { COMMIT_DOMAIN } from "./program.ts";

/** The bytes that are hashed, in order (5.5). */
export function commitmentPreimage(
  bounty: Address,
  solver: Address,
  solution: Uint8Array,
): Uint8Array {
  const encoder = getAddressEncoder();
  const domain = new TextEncoder().encode(COMMIT_DOMAIN);
  const out = new Uint8Array(domain.length + 32 + 32 + solution.length);
  out.set(domain, 0);
  out.set(encoder.encode(bounty), domain.length);
  out.set(encoder.encode(solver), domain.length + 32);
  out.set(solution, domain.length + 64);
  return out;
}

/** SHA-256 of `bytes` through WebCrypto; rejects with `ChainError` "unavailable" without it. */
export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (!subtle) throw new ChainError({ kind: "unavailable", reason: "crypto" });
  const copy = new Uint8Array(bytes);
  return new Uint8Array(await subtle.digest("SHA-256", copy));
}

/** The 32-byte commitment of spec 5.5. */
export function computeCommitment(
  bounty: Address,
  solver: Address,
  solution: Uint8Array,
): Promise<Uint8Array> {
  return sha256(commitmentPreimage(bounty, solver, solution));
}

/** Lower-case hex of bytes. */
export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

/** Bytes from hex; throws on odd length or a non-hex character. */
export function fromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) throw new RangeError("invalid hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Whether two byte arrays are equal. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
