/**
 * Facts about the configured RPC endpoint's cluster that devnet needs besides
 * the gateway's reads (spec 8): whether it is devnet, by its genesis hash,
 * which decides whether anything is read from the program or signed, and
 * whether the demo key and the no-SOL banner are offered at all; and what a
 * commit costs there, which decides the banner.
 */

import { SUBMISSION_ACCOUNT_SIZE } from "../program.ts";
import { type DevnetPreviewRpc, getPreviewRpc, readSignal, toReadError } from "./rpc.ts";

/**
 * Devnet's genesis hash, as `getGenesisHash` on https://api.devnet.solana.com
 * returned it on 2026-12-24.
 */
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

/** Solana's base fee for one signature, in lamports (spec 8, the no-SOL warning). */
export const SIGNATURE_FEE_LAMPORTS = 5_000n;

const READ_TIMEOUT_MS = 15_000;
/** The rent-exempt minimum is read again after this long. */
const RENT_TTL_MS = 10 * 60_000;

/** The endpoint's cluster, by its genesis hash. */
export interface EndpointCluster {
  readonly genesisHash: string;
  /** True when `genesisHash` is devnet's. */
  readonly devnet: boolean;
}

const genesisChecks = new WeakMap<DevnetPreviewRpc, Promise<EndpointCluster>>();

/**
 * Reads the endpoint's genesis hash and says whether it is devnet's. A
 * successful answer is kept for the page's life; a failed read rejects with a
 * `ChainError` and is tried again on the next call.
 */
export function checkEndpoint(rpc: DevnetPreviewRpc = getPreviewRpc()): Promise<EndpointCluster> {
  const known = genesisChecks.get(rpc);
  if (known) return known;
  const check = rpc
    .getGenesisHash()
    .send({ abortSignal: readSignal(READ_TIMEOUT_MS) })
    .then(
      (hash): EndpointCluster => ({ genesisHash: hash, devnet: hash === DEVNET_GENESIS_HASH }),
      (error: unknown) => {
        genesisChecks.delete(rpc);
        throw toReadError(error);
      },
    );
  genesisChecks.set(rpc, check);
  return check;
}

/** What a commit needs from the solver's balance (spec 8, the no-SOL warning). */
export interface CommitCost {
  /** One signature fee. */
  readonly fee: bigint;
  /** The rent-exempt minimum of a Submission account (5.1), as the endpoint reports it. */
  readonly deposit: bigint;
  /** `fee + deposit`. A balance below this shows the banner; one equal to it does not. */
  readonly total: bigint;
}

const costs = new WeakMap<DevnetPreviewRpc, { readonly at: number; readonly cost: CommitCost }>();

/**
 * One signature fee plus `getMinimumBalanceForRentExemption` for a
 * Submission's 112 bytes, read from the endpoint and kept for ten minutes.
 * The priority fee (7.2) is left out, as the spec says.
 */
export async function readCommitCost(rpc: DevnetPreviewRpc = getPreviewRpc()): Promise<CommitCost> {
  const kept = costs.get(rpc);
  if (kept && Date.now() - kept.at < RENT_TTL_MS) return kept.cost;
  let deposit: bigint;
  try {
    deposit = await rpc
      .getMinimumBalanceForRentExemption(BigInt(SUBMISSION_ACCOUNT_SIZE))
      .send({ abortSignal: readSignal(READ_TIMEOUT_MS) });
  } catch (error) {
    throw toReadError(error);
  }
  const cost: CommitCost = {
    fee: SIGNATURE_FEE_LAMPORTS,
    deposit,
    total: SIGNATURE_FEE_LAMPORTS + deposit,
  };
  costs.set(rpc, { at: Date.now(), cost });
  return cost;
}
