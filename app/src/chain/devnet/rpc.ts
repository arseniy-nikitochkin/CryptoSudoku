/**
 * The app's own reads on devnet (spec 8 "What runs where"), from the
 * configured RPC endpoint through Solana Kit's RPC client: the Clock sysvar,
 * an address's SOL balance, the endpoint's genesis hash and the rent-exempt
 * minimum. `DevnetPreviewRpc` carries those methods and no other. Besides
 * them, the compute a landed proof transaction used is read with
 * `getTransaction` (spec 8 "Proof mode", `readComputeUnits`). Program
 * accounts are read, and transactions sent, only by the SDK, over the
 * transport made from `getSdkRpc` (`session.ts`).
 *
 * The Clock sysvar is decoded with the layout `@solana/sysvars` 8.6.0 uses
 * (`getSysvarClockDecoder`). That package is a dependency of `@solana/kit` but
 * not one of its exports, so the decoder is rebuilt here from the codecs Kit
 * does export, rather than adding a dependency.
 */

import {
  type Address,
  address,
  assertAccountExists,
  type Commitment,
  createSolanaRpc,
  decodeAccount,
  fetchEncodedAccount,
  type GetAccountInfoApi,
  type GetBalanceApi,
  type GetGenesisHashApi,
  type GetMinimumBalanceForRentExemptionApi,
  type GetTransactionApi,
  getI64Decoder,
  getStructDecoder,
  getU64Decoder,
  isSolanaError,
  type Rpc,
  type Signature,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  type SolanaRpcApi,
} from "@solana/kit";
import { RPC_URL } from "../../config.ts";
import { ChainError } from "../errors.ts";

/** The RPC methods the app calls itself, and no others. */
export type DevnetPreviewRpc = Rpc<
  GetAccountInfoApi & GetBalanceApi & GetGenesisHashApi & GetMinimumBalanceForRentExemptionApi
>;

let shared: Rpc<SolanaRpcApi> | null = null;

function endpointRpc(): Rpc<SolanaRpcApi> {
  shared ??= createSolanaRpc(RPC_URL);
  return shared;
}

/** The RPC client for the configured endpoint (`RPC_URL`), created on first use. */
export function getPreviewRpc(): DevnetPreviewRpc {
  return endpointRpc();
}

/** The same client, for the SDK's RPC transport: one connection to the one endpoint. */
export function getSdkRpc(): Rpc<SolanaRpcApi> {
  return endpointRpc();
}

/**
 * The compute units a landed transaction used, from `getTransaction` at
 * confirmed commitment; null when the node does not have it (yet).
 */
export async function readComputeUnits(
  rpc: Rpc<GetTransactionApi>,
  signature: Signature,
  signal: AbortSignal,
): Promise<number | null> {
  const tx = await rpc
    .getTransaction(signature, {
      commitment: "confirmed",
      encoding: "json",
      maxSupportedTransactionVersion: 0,
    })
    .send({ abortSignal: signal });
  const units = tx?.meta?.computeUnitsConsumed;
  return units === undefined ? null : Number(units);
}

/** The Clock sysvar's address. */
export const CLOCK_SYSVAR_ADDRESS = address("SysvarC1ock11111111111111111111111111111111");

const clockDecoder = getStructDecoder([
  ["slot", getU64Decoder()],
  ["epochStartTimestamp", getI64Decoder()],
  ["epoch", getU64Decoder()],
  ["leaderScheduleEpoch", getU64Decoder()],
  ["unixTimestamp", getI64Decoder()],
]);

/** The Clock sysvar at one commitment: the bank's slot and `Clock.unix_timestamp`. */
export interface ClockReading {
  readonly slot: number;
  readonly unixTimestamp: number;
}

/** Reads the Clock sysvar at `commitment`. */
export async function readClockSysvar(
  rpc: DevnetPreviewRpc,
  commitment: Commitment,
  abortSignal: AbortSignal,
): Promise<ClockReading> {
  const account = await fetchEncodedAccount(rpc, CLOCK_SYSVAR_ADDRESS, { commitment, abortSignal });
  assertAccountExists(account);
  const { slot, unixTimestamp } = decodeAccount(account, clockDecoder).data;
  return { slot: Number(slot), unixTimestamp: Number(unixTimestamp) };
}

/** Reads the SOL balance of `owner` at confirmed commitment, in lamports. */
export async function readBalance(
  rpc: DevnetPreviewRpc,
  owner: Address,
  abortSignal: AbortSignal,
): Promise<bigint> {
  const { value } = await rpc.getBalance(owner, { commitment: "confirmed" }).send({ abortSignal });
  return value;
}

/**
 * A failed read as a `ChainError`: "network" with the reason the failure
 * shows, or "cancelled" when the reader was disposed. Nothing was sent, so a
 * failure never "may have landed".
 */
export function toReadError(error: unknown, disposed = false): ChainError {
  if (error instanceof ChainError) return error;
  if (disposed) return new ChainError({ kind: "cancelled" });
  const raw = error instanceof Error ? error.message : String(error);
  let reason: "unreachable" | "rate-limited" | "rpc-error" | "timeout" = "rpc-error";
  if (isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)) {
    reason = error.context.statusCode === 429 ? "rate-limited" : "rpc-error";
  } else if (error instanceof DOMException && error.name === "TimeoutError") {
    reason = "timeout";
  } else if (error instanceof TypeError) {
    // `fetch` rejects with a TypeError when the endpoint cannot be reached.
    reason = "unreachable";
  }
  return new ChainError({ kind: "network", reason, raw, txId: null, mayHaveLanded: false });
}

/** A signal that aborts after `ms`, and with `parent` when one is given. */
export function readSignal(ms: number, parent?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  if (!parent) return timeout;
  return typeof AbortSignal.any === "function" ? AbortSignal.any([parent, timeout]) : timeout;
}
