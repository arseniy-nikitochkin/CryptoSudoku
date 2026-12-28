/**
 * Program-derived addresses of spec 5.1, with Kit's `getProgramDerivedAddress`
 * (canonical bump), and the associated token account address of 5.1 "Token
 * vault". The proof-mode seeds are provisional (spec 8, 15.2).
 */

import {
  type Address,
  getAddressEncoder,
  getProgramDerivedAddress,
  getU64Encoder,
} from "@solana/kit";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  BOUNTY_SEED,
  PROGRAM_ID,
  SUBMISSION_SEED,
} from "./program.ts";

/** An address and its canonical bump. */
export interface DerivedAddress {
  readonly address: Address;
  readonly bump: number;
}

/** The Bounty PDA, seeds `["bounty", creator, id as u64 little-endian]` (5.1). */
export async function findBountyAddress(
  creator: Address,
  id: bigint,
  programId: Address = PROGRAM_ID,
): Promise<DerivedAddress> {
  const [address, bump] = await getProgramDerivedAddress({
    programAddress: programId,
    seeds: [BOUNTY_SEED, getAddressEncoder().encode(creator), getU64Encoder().encode(id)],
  });
  return { address, bump };
}

/** The Submission PDA, seeds `["submission", bounty, solver]` (5.1). */
export async function findSubmissionAddress(
  bounty: Address,
  solver: Address,
  programId: Address = PROGRAM_ID,
): Promise<DerivedAddress> {
  const [address, bump] = await getProgramDerivedAddress({
    programAddress: programId,
    seeds: [
      SUBMISSION_SEED,
      getAddressEncoder().encode(bounty),
      getAddressEncoder().encode(solver),
    ],
  });
  return { address, bump };
}

/** The associated token account of `owner` for `mint` under `tokenProgram` (5.1 "Token vault", 5.6). */
export async function findAssociatedTokenAddress(
  owner: Address,
  tokenProgram: Address,
  mint: Address,
): Promise<Address> {
  const encoder = getAddressEncoder();
  const [address] = await getProgramDerivedAddress({
    programAddress: ASSOCIATED_TOKEN_PROGRAM_ID,
    seeds: [encoder.encode(owner), encoder.encode(tokenProgram), encoder.encode(mint)],
  });
  return address;
}

/** Proof mode's winner record, seeds `["winner", bounty, solver]`. Provisional (15.2). */
export async function findWinnerRecordAddress(
  bounty: Address,
  solver: Address,
  programId: Address = PROGRAM_ID,
): Promise<DerivedAddress> {
  const [address, bump] = await getProgramDerivedAddress({
    programAddress: programId,
    seeds: ["winner", getAddressEncoder().encode(bounty), getAddressEncoder().encode(solver)],
  });
  return { address, bump };
}

/** Proof mode's chunked-proof buffer, seeds `["proof", bounty, solver]`. Provisional and illustrative (15.2, 15.7). */
export async function findProofBufferAddress(
  bounty: Address,
  solver: Address,
  programId: Address = PROGRAM_ID,
): Promise<DerivedAddress> {
  const [address, bump] = await getProgramDerivedAddress({
    programAddress: programId,
    seeds: ["proof", getAddressEncoder().encode(bounty), getAddressEncoder().encode(solver)],
  });
  return { address, bump };
}

/** A short form for display: first and last four characters. */
export function shortAddress(address: string): string {
  return address.length <= 10 ? address : `${address.slice(0, 4)}…${address.slice(-4)}`;
}
