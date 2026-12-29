/**
 * LiteSVM transport (`@sudoku-bounty/sdk/litesvm`, Node only). Import it from
 * tests; browser bundles never pull it in.
 *
 * Behaviour, which tests can rely on:
 * - The clock is LiteSVM's: `svm.getClock()` and `svm.setClock()`. Every
 *   commitment answers from the current state. Move time with `setClock` (set
 *   `slot` and `unixTimestamp`) or `warpToSlot`.
 * - A sent transaction runs at once. Its status is recorded with the slot it
 *   ran in and `confirmationStatus: "finalized"`; a failed run is recorded with
 *   its error, as a landed error. Sending a signature again is a no-op.
 * - Block height equals the slot. A blockhash is valid for 150 slots past the
 *   current one; `svm.expireBlockhash()` gives the next call a new blockhash.
 * - The finalized block is the current slot.
 * - The Clock sysvar address answers `getAccount` and `getAccounts` with the
 *   state `getClock` reads.
 * - Recent prioritization fees are `options.recentFees` (default none).
 */

import type { Address, Signature, Transaction } from "@solana/kit";
import type { LiteSVM } from "litesvm";
import { encodeClockData } from "./clock.ts";
import { CLOCK_SYSVAR_ADDRESS } from "./constants.ts";
import { SYSVAR_PROGRAM } from "./programs.ts";
import { normalizeFailure } from "./rpc.ts";
import {
  type AccountFilter,
  type AccountSnapshot,
  type Scheduler,
  type SignatureStatus,
  type Transport,
  TransportSendError,
} from "./transport.ts";

/** Blocks a blockhash stays valid for. */
const BLOCKHASH_LIFETIME = 150n;

/** Options of `createLiteSvmTransport`. */
export interface LiteSvmTransportOptions {
  /** What `getRecentPrioritizationFees` answers, micro-lamports per unit. */
  readonly recentFees?: readonly bigint[];
}

/** The names of LiteSVM's fieldless transaction errors, by number (`TransactionErrorFieldless`). */
const FIELDLESS_ERRORS = [
  "AccountInUse",
  "AccountLoadedTwice",
  "AccountNotFound",
  "ProgramAccountNotFound",
  "InsufficientFundsForFee",
  "InvalidAccountForFee",
  "AlreadyProcessed",
  "BlockhashNotFound",
  "CallChainTooDeep",
  "MissingSignatureForFee",
  "InvalidAccountIndex",
  "SignatureFailure",
  "InvalidProgramForExecution",
  "SanitizeFailure",
  "ClusterMaintenance",
] as const;

/** The names of LiteSVM's fieldless instruction errors, by number (`InstructionErrorFieldless`). */
const INSTRUCTION_ERRORS = [
  "GenericError",
  "InvalidArgument",
  "InvalidInstructionData",
  "InvalidAccountData",
  "AccountDataTooSmall",
  "InsufficientFunds",
  "IncorrectProgramId",
  "MissingRequiredSignature",
  "AccountAlreadyInitialized",
  "UninitializedAccount",
  "UnbalancedInstruction",
  "ModifiedProgramId",
  "ExternalAccountLamportSpend",
  "ExternalAccountDataModified",
  "ReadonlyLamportChange",
  "ReadonlyDataModified",
  "DuplicateAccountIndex",
  "ExecutableModified",
  "RentEpochModified",
  "NotEnoughAccountKeys",
  "AccountDataSizeChanged",
  "AccountNotExecutable",
  "AccountBorrowFailed",
  "AccountBorrowOutstanding",
  "DuplicateAccountOutOfSync",
  "InvalidError",
  "ExecutableDataModified",
  "ExecutableLamportChange",
  "ExecutableAccountNotRentExempt",
  "UnsupportedProgramId",
  "CallDepth",
  "MissingAccount",
  "ReentrancyNotAllowed",
  "MaxSeedLengthExceeded",
  "InvalidSeeds",
  "InvalidRealloc",
  "ComputationalBudgetExceeded",
  "PrivilegeEscalation",
  "ProgramEnvironmentSetupFailure",
  "ProgramFailedToComplete",
  "ProgramFailedToCompile",
  "Immutable",
  "IncorrectAuthority",
  "AccountNotRentExempt",
  "InvalidAccountOwner",
  "ArithmeticOverflow",
  "UnsupportedSysvar",
  "IllegalOwner",
  "MaxAccountsDataAllocationsExceeded",
  "MaxAccountsExceeded",
  "MaxInstructionTraceLengthExceeded",
  "BuiltinProgramsMustConsumeComputeUnits",
  "BorshIoError",
] as const;

function failureObject(error: unknown): unknown {
  // A transaction error without fields comes as its number; the name is what callers match.
  if (typeof error === "number") return FIELDLESS_ERRORS[error] ?? `TransactionError ${error}`;
  // LiteSVM errors are class instances: an instruction error has `index` and `err()`.
  const candidate = error as {
    index?: unknown;
    err?: () => { code?: unknown } | unknown;
    accountIndex?: unknown;
    toString?: () => string;
  };
  // An error about one account has `accountIndex`: given as a node's JSON gives it.
  if (typeof candidate?.accountIndex === "number") {
    const name = /^TransactionError(\w+)/.exec(String(candidate))?.[1];
    if (name !== undefined) return { [name]: { account_index: candidate.accountIndex } };
  }
  if (typeof candidate?.index === "number" && typeof candidate.err === "function") {
    const inner = candidate.err() as { code?: unknown };
    if (typeof inner === "number") {
      return {
        InstructionError: [
          candidate.index,
          INSTRUCTION_ERRORS[inner] ?? `InstructionError ${inner}`,
        ],
      };
    }
    if (typeof inner?.code === "number") {
      return { InstructionError: [candidate.index, { Custom: inner.code }] };
    }
    return { InstructionError: [candidate.index, String(inner)] };
  }
  return typeof candidate?.toString === "function" ? candidate.toString() : String(error);
}

/**
 * A `Transport` over a LiteSVM instance. Pass the instance the program is
 * loaded into. Use `createLiteSvmScheduler` for the matching scheduler.
 */
export function createLiteSvmTransport(
  svm: LiteSVM,
  options: LiteSvmTransportOptions = {},
): Transport {
  const statuses = new Map<string, SignatureStatus>();
  const snapshot = (address: Address): AccountSnapshot | null => {
    if (address === CLOCK_SYSVAR_ADDRESS) {
      // The Clock answers like an account, from the same state `getClock` reads (Transport contract).
      const clock = svm.getClock();
      return {
        address,
        owner: SYSVAR_PROGRAM,
        lamports: 1n,
        data: encodeClockData({ slot: clock.slot, unixTimestamp: clock.unixTimestamp }),
        executable: false,
      };
    }
    const account = svm.getAccount(address);
    if (!account.exists) return null;
    return {
      address,
      owner: account.programAddress,
      lamports: account.lamports,
      data: new Uint8Array(account.data),
      executable: account.executable,
    };
  };
  const slot = () => svm.getClock().slot;
  return {
    async getClock() {
      const clock = svm.getClock();
      return {
        value: { slot: clock.slot, unixTimestamp: clock.unixTimestamp },
        contextSlot: clock.slot,
      };
    },
    async getAccount(address) {
      return { value: snapshot(address), contextSlot: slot() };
    },
    async getAccounts(addresses) {
      return { value: addresses.map(snapshot), contextSlot: slot() };
    },
    async getProgramAccounts(program, filters: readonly AccountFilter[]) {
      const matching = svm.getProgramAccounts(program).flatMap((account) => {
        const data = new Uint8Array(account.data);
        const ok = filters.every((filter) => {
          if ("dataSize" in filter) return data.length === filter.dataSize;
          return filter.bytes.every((byte, i) => data[filter.offset + i] === byte);
        });
        return ok
          ? [
              {
                address: account.address,
                owner: account.programAddress,
                lamports: account.lamports,
                data,
                executable: account.executable,
              } satisfies AccountSnapshot,
            ]
          : [];
      });
      return { value: matching, contextSlot: slot() };
    },
    async getLatestBlockhash() {
      return {
        blockhash: svm.latestBlockhash(),
        lastValidBlockHeight: slot() + BLOCKHASH_LIFETIME,
      };
    },
    async getFinalizedBlock() {
      return { blockHeight: slot(), slot: slot() };
    },
    async sendTransaction(transaction: Transaction, signature: Signature) {
      if (statuses.has(signature)) return { preflight: "skipped" };
      const result = svm.sendTransaction(transaction);
      const failed = "err" in result && typeof result.err === "function";
      if (failed) {
        const error = result.err();
        const failure = normalizeFailure(failureObject(error));
        // A transaction rejected before execution (blockhash, signature, funds for fee)
        // did not land. One that ran and failed landed with an error.
        const ran = failure.instructionIndex !== null;
        if (!ran) {
          throw new TransportSendError("preflight-failed", failure.summary, { failure });
        }
        statuses.set(signature, {
          slot: slot(),
          confirmationStatus: "finalized",
          err: failure,
          computeUnitsConsumed: result.meta().computeUnitsConsumed(),
        });
        return { preflight: "skipped" };
      }
      statuses.set(signature, {
        slot: slot(),
        confirmationStatus: "finalized",
        err: null,
        computeUnitsConsumed: (result as { computeUnitsConsumed(): bigint }).computeUnitsConsumed(),
      });
      return { preflight: "passed" };
    },
    async getSignatureStatuses(signatures) {
      return {
        contextSlot: slot(),
        statuses: signatures.map((signature) => statuses.get(signature) ?? null),
      };
    },
    async getRecentPrioritizationFees() {
      return options.recentFees ?? [];
    },
    async getMinimumBalanceForRentExemption(dataSize) {
      return svm.minimumBalanceForRentExemption(BigInt(dataSize));
    },
  };
}

/**
 * A scheduler for LiteSVM: `sleep` returns at once and moves LiteSVM's slot
 * forward by one, so loops that wait for the chain make progress without
 * waiting in real time. The unix time is not moved.
 */
export function createLiteSvmScheduler(svm: LiteSVM): Scheduler {
  return {
    async sleep(_ms, signal) {
      if (signal?.aborted) throw signal.reason;
      svm.warpToSlot(svm.getClock().slot + 1n);
    },
  };
}
