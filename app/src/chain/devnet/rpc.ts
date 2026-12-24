/**
 * The devnet preview's reads (spec 8 "Devnet preview before M7 and M8"), from
 * the configured RPC endpoint through Solana Kit's RPC client: the Clock
 * sysvar, an address's SOL balance, the endpoint's genesis hash and the
 * rent-exempt minimum. No account owned by the Sudoku Bounty program is read,
 * and nothing is sent: the RPC type below carries no other method.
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
  getI64Decoder,
  getStructDecoder,
  getU64Decoder,
  isSolanaError,
  type Rpc,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
} from "@solana/kit";
import { RPC_URL } from "../../config.ts";
import { ChainError } from "../errors.ts";

/** The RPC methods the preview calls, and no others. */
export type DevnetPreviewRpc = Rpc<
  GetAccountInfoApi & GetBalanceApi & GetGenesisHashApi & GetMinimumBalanceForRentExemptionApi
>;

let shared: DevnetPreviewRpc | null = null;

/** The RPC client for the configured endpoint (`RPC_URL`), created on first use. */
export function getPreviewRpc(): DevnetPreviewRpc {
  shared ??= createSolanaRpc(RPC_URL);
  return shared;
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
