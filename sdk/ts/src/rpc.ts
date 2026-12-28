/**
 * `Transport` over a Solana Kit RPC client.
 */

import {
  type Address,
  type Base64EncodedBytes,
  type GetAccountInfoApi,
  type GetEpochInfoApi,
  type GetLatestBlockhashApi,
  type GetMinimumBalanceForRentExemptionApi,
  type GetMultipleAccountsApi,
  type GetProgramAccountsApi,
  type GetRecentPrioritizationFeesApi,
  type GetSignatureStatusesApi,
  getBase64Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  isSolanaError,
  type Rpc,
  type SendTransactionApi,
  type Signature,
  SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM,
  SOLANA_ERROR__JSON_RPC__INVALID_PARAMS,
  SOLANA_ERROR__JSON_RPC__INVALID_REQUEST,
  SOLANA_ERROR__JSON_RPC__METHOD_NOT_FOUND,
  SOLANA_ERROR__JSON_RPC__PARSE_ERROR,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_NODE_UNHEALTHY,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  type Transaction,
} from "@solana/kit";
import { decodeClockData } from "./clock.ts";
import { CLOCK_SYSVAR_ADDRESS } from "./constants.ts";
import type { TransactionFailure } from "./errors.ts";
import {
  type AccountFilter,
  type AccountSnapshot,
  type Commitment,
  type FinalizedBlock,
  type LatestBlockhash,
  type Read,
  type ReadOptions,
  type SendOptions,
  type SendResult,
  type SignatureStatuses,
  type Transport,
  TransportReadError,
  TransportSendError,
} from "./transport.ts";

/** The RPC methods `createRpcTransport` calls. */
export type SudokuRpcApi = GetAccountInfoApi &
  GetMultipleAccountsApi &
  GetProgramAccountsApi &
  GetLatestBlockhashApi &
  GetEpochInfoApi &
  SendTransactionApi &
  GetSignatureStatusesApi &
  GetRecentPrioritizationFeesApi &
  GetMinimumBalanceForRentExemptionApi;

/**
 * Normalizes a transaction error from any source: the JSON a node returns
 * (`{ InstructionError: [index, { Custom: code }] }`, or a bare name), a Kit
 * `SolanaError` chain, or a LiteSVM error object.
 */
export function normalizeFailure(raw: unknown): TransactionFailure {
  let instructionIndex: number | null = null;
  let customCode: number | null = null;
  let summary = "The transaction failed.";
  if (isSolanaError(raw)) {
    let current: unknown = raw;
    for (let depth = 0; depth < 8 && isSolanaError(current); depth++) {
      const context = current.context as Record<string, unknown>;
      if (instructionIndex === null && "index" in context) {
        instructionIndex = toNumber(context.index);
      }
      if (current.context.__code === SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM) {
        customCode = toNumber(context.code);
      }
      summary = current.message;
      current = current.cause;
    }
    return { raw, instructionIndex, customCode, summary };
  }
  if (typeof raw === "string") return { raw, instructionIndex, customCode, summary: raw };
  if (raw !== null && typeof raw === "object") {
    const object = raw as Record<string, unknown>;
    const instructionError = object.InstructionError;
    if (Array.isArray(instructionError)) {
      instructionIndex = toNumber(instructionError[0]);
      const inner = instructionError[1];
      if (inner !== null && typeof inner === "object") {
        customCode = toNumber((inner as Record<string, unknown>).Custom);
      }
      summary =
        customCode !== null
          ? `Instruction ${instructionIndex} failed with custom error ${customCode}.`
          : `Instruction ${instructionIndex} failed: ${JSON.stringify(inner, bigintReplacer)}.`;
    } else {
      summary = JSON.stringify(raw, bigintReplacer);
    }
  }
  return { raw, instructionIndex, customCode, summary };
}

function bigintReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

/** The options of a Kit request that cancels with `signal`. */
function abortOf(signal: AbortSignal | undefined): { abortSignal?: AbortSignal } {
  return signal === undefined ? {} : { abortSignal: signal };
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return null;
}

function snapshot(
  address: Address,
  info: {
    readonly lamports: bigint;
    readonly owner: Address;
    readonly executable: boolean;
    readonly data: readonly [Base64EncodedBytes, "base64"];
  },
): AccountSnapshot {
  return {
    address,
    owner: info.owner,
    lamports: info.lamports,
    data: new Uint8Array(getBase64Encoder().encode(info.data[0])),
    executable: info.executable,
  };
}

/** The pause a `Retry-After` header asks for, in milliseconds, or null. */
function retryAfterOf(headers: Headers | undefined): number | null {
  const value = headers?.get?.("retry-after");
  if (value === null || value === undefined) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1_000);
  const date = Date.parse(value);
  // An HTTP date is read against the local clock: it sets a pause only, never a decision about the chain.
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

/**
 * Describes a failed read to the SDK's repeat logic (spec 7.2 "Failed reads"):
 * a rate limit with the pause the node asked for, a node that is behind or
 * unhealthy, a refusal of the request itself that a repeat cannot change, or
 * a failed request.
 */
export function toReadError(error: unknown): TransportReadError {
  const message = String((error as Error | undefined)?.message ?? error);
  if (error instanceof TransportReadError) return error;
  if (isSolanaError(error)) {
    if (isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)) {
      const { statusCode, headers } = error.context;
      if (statusCode === 429) {
        return new TransportReadError("rate-limited", message, {
          retryAfterMs: retryAfterOf(headers),
          cause: error,
        });
      }
      if ([400, 401, 403, 404, 405].includes(statusCode)) {
        return new TransportReadError("refused", message, { cause: error });
      }
      return new TransportReadError("unavailable", message, {
        retryAfterMs: retryAfterOf(headers),
        cause: error,
      });
    }
    if (
      isSolanaError(error, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED) ||
      isSolanaError(error, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_NODE_UNHEALTHY)
    ) {
      return new TransportReadError("behind", message, { cause: error });
    }
    if (
      isSolanaError(error, SOLANA_ERROR__JSON_RPC__INVALID_PARAMS) ||
      isSolanaError(error, SOLANA_ERROR__JSON_RPC__INVALID_REQUEST) ||
      isSolanaError(error, SOLANA_ERROR__JSON_RPC__METHOD_NOT_FOUND) ||
      isSolanaError(error, SOLANA_ERROR__JSON_RPC__PARSE_ERROR)
    ) {
      return new TransportReadError("refused", message, { cause: error });
    }
  }
  return new TransportReadError("unavailable", message, { cause: error });
}

/**
 * A `Transport` over a Kit RPC client. Sends with the node's preflight
 * simulation on and `maxRetries: 0`, so the node does not resend by itself.
 * The clock is read from the Clock sysvar account at the requested commitment.
 *
 * Rejected reads are described for the SDK's repeat logic: see `toReadError`.
 *
 * @param rpc A Kit RPC client with the methods of `SudokuRpcApi`.
 */
export function createRpcTransport(rpc: Rpc<SudokuRpcApi>): Transport {
  const transport = createUnwrappedRpcTransport(rpc);
  const reading =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await call(...args);
      } catch (error) {
        throw toReadError(error);
      }
    };
  return {
    getClock: reading(transport.getClock),
    getAccount: reading(transport.getAccount),
    getAccounts: reading(transport.getAccounts),
    getProgramAccounts: reading(transport.getProgramAccounts),
    getLatestBlockhash: reading(transport.getLatestBlockhash),
    getFinalizedBlock: reading(transport.getFinalizedBlock),
    sendTransaction: transport.sendTransaction,
    getSignatureStatuses: reading(transport.getSignatureStatuses),
    getRecentPrioritizationFees: reading(transport.getRecentPrioritizationFees),
    getMinimumBalanceForRentExemption: reading(transport.getMinimumBalanceForRentExemption),
  };
}

function createUnwrappedRpcTransport(rpc: Rpc<SudokuRpcApi>): Transport {
  const accountOptions = (
    options: ReadOptions,
  ): { commitment: Commitment; encoding: "base64"; minContextSlot?: bigint } =>
    options.minContextSlot === undefined
      ? { commitment: options.commitment, encoding: "base64" }
      : {
          commitment: options.commitment,
          encoding: "base64",
          minContextSlot: options.minContextSlot,
        };

  return {
    async getClock(commitment, signal) {
      const response = await rpc
        .getAccountInfo(CLOCK_SYSVAR_ADDRESS as Address, { commitment, encoding: "base64" })
        .send(abortOf(signal));
      if (response.value === null) throw new Error("The Clock sysvar account was not returned.");
      const account = snapshot(CLOCK_SYSVAR_ADDRESS as Address, response.value);
      return { value: decodeClockData(account.data), contextSlot: response.context.slot };
    },

    async getAccount(address, options) {
      const response = await rpc
        .getAccountInfo(address, accountOptions(options))
        .send(abortOf(options.signal));
      return {
        value:
          response.value === null
            ? null
            : snapshot(address, response.value as unknown as Parameters<typeof snapshot>[1]),
        contextSlot: response.context.slot,
      };
    },

    async getAccounts(addresses, options) {
      if (addresses.length === 0) return { value: [], contextSlot: 0n };
      const response = await rpc
        .getMultipleAccounts(addresses, accountOptions(options))
        .send(abortOf(options.signal));
      return {
        value: response.value.map((info, i) => {
          const address = addresses[i];
          if (info === null || address === undefined) return null;
          return snapshot(address, info);
        }),
        contextSlot: response.context.slot,
      };
    },

    async getProgramAccounts(program, filters, options) {
      const response = await rpc
        .getProgramAccounts(program, {
          commitment: options.commitment,
          encoding: "base64",
          filters: filters.map(toRpcFilter),
          withContext: true,
          ...(options.minContextSlot === undefined
            ? {}
            : { minContextSlot: options.minContextSlot }),
        })
        .send(abortOf(options.signal));
      return {
        value: response.value.map((entry) => snapshot(entry.pubkey, entry.account)),
        contextSlot: response.context.slot,
      } satisfies Read<readonly AccountSnapshot[]>;
    },

    async getLatestBlockhash(commitment, signal): Promise<LatestBlockhash> {
      const { value } = await rpc.getLatestBlockhash({ commitment }).send(abortOf(signal));
      return { blockhash: value.blockhash, lastValidBlockHeight: value.lastValidBlockHeight };
    },

    async getFinalizedBlock(signal): Promise<FinalizedBlock> {
      const info = await rpc.getEpochInfo({ commitment: "finalized" }).send(abortOf(signal));
      return { blockHeight: info.blockHeight, slot: info.absoluteSlot };
    },

    async sendTransaction(
      transaction: Transaction,
      _signature: Signature,
      options?: SendOptions,
    ): Promise<SendResult> {
      const simulate = options?.simulate !== false;
      try {
        await rpc
          .sendTransaction(getBase64EncodedWireTransaction(transaction), {
            encoding: "base64",
            maxRetries: 0n,
            preflightCommitment: "confirmed",
            skipPreflight: !simulate,
            ...(options?.minContextSlot === undefined
              ? {}
              : { minContextSlot: options.minContextSlot }),
          })
          .send(abortOf(options?.signal));
        return { preflight: simulate ? "passed" : "skipped" };
      } catch (error) {
        if (
          isSolanaError(error) &&
          error.context.__code ===
            SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE
        ) {
          const context = error.context as unknown as { logs?: readonly string[] | null };
          throw new TransportSendError("preflight-failed", error.message, {
            failure: normalizeFailure(error.cause ?? error),
            logs: context.logs ?? [],
            cause: error,
          });
        }
        if (isServerRefusal(error)) {
          throw new TransportSendError("rejected", (error as Error).message, { cause: error });
        }
        throw new TransportSendError(
          "network",
          String((error as Error | undefined)?.message ?? error),
          {
            cause: error,
          },
        );
      }
    },

    async getSignatureStatuses(signatures, options): Promise<SignatureStatuses> {
      const response = await rpc
        .getSignatureStatuses(signatures, {
          searchTransactionHistory: options.searchTransactionHistory,
        })
        .send(abortOf(options.signal));
      return {
        contextSlot: response.context.slot,
        statuses: response.value.map((status) => {
          if (status === null) return null;
          return {
            slot: status.slot,
            confirmationStatus: (status.confirmationStatus ?? "processed") as Commitment,
            err: status.err === null ? null : normalizeFailure(status.err),
          };
        }),
      };
    },

    async getRecentPrioritizationFees(accounts, signal) {
      const fees = await rpc.getRecentPrioritizationFees(accounts).send(abortOf(signal));
      return fees.map((fee) => BigInt(fee.prioritizationFee));
    },

    async getMinimumBalanceForRentExemption(dataSize, signal) {
      return BigInt(
        await rpc.getMinimumBalanceForRentExemption(BigInt(dataSize)).send(abortOf(signal)),
      );
    },
  };
}

/** A JSON-RPC server error other than the preflight failure: the node answered and refused. */
function isServerRefusal(error: unknown): boolean {
  if (!isSolanaError(error)) return false;
  const code = Number(error.context.__code);
  return Number.isInteger(code) && code <= -32000 && code > -32100;
}

function toRpcFilter(filter: AccountFilter) {
  if ("dataSize" in filter) return { dataSize: BigInt(filter.dataSize) };
  return {
    memcmp: {
      offset: BigInt(filter.offset),
      bytes: getBase64Decoder().decode(filter.bytes) as Base64EncodedBytes,
      encoding: "base64" as const,
    },
  };
}
