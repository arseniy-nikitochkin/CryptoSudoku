/**
 * The solution commitment of spec 5.5.
 */

import { type Address, getAddressEncoder } from "@solana/kit";
import { COMMITMENT_DOMAIN } from "./constants.ts";

/**
 * The bytes that are hashed, in order: the domain tag, the bounty address, the
 * solver address (32 raw bytes each) and the solution (5.5).
 */
export function commitmentPreimage(
  bounty: Address,
  solver: Address,
  solution: Uint8Array,
): Uint8Array {
  const encoder = getAddressEncoder();
  const domain = new TextEncoder().encode(COMMITMENT_DOMAIN);
  const out = new Uint8Array(domain.length + 64 + solution.length);
  out.set(domain, 0);
  out.set(encoder.encode(bounty), domain.length);
  out.set(encoder.encode(solver), domain.length + 32);
  out.set(solution, domain.length + 64);
  return out;
}

/**
 * `SHA-256("sudoku-bounty/commit/v1" || bounty address || solver address ||
 * solution)` (5.5), with WebCrypto, which browsers, workers and Node 24 have.
 *
 * @throws Error when WebCrypto is missing.
 */
export async function computeCommitment(
  bounty: Address,
  solver: Address,
  solution: Uint8Array,
): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto is not available, so SHA-256 cannot be computed.");
  const preimage = commitmentPreimage(bounty, solver, solution);
  return new Uint8Array(await subtle.digest("SHA-256", preimage.slice()));
}
