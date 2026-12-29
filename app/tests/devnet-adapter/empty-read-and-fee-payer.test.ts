/**
 * Spec 7.2 "Old answers" (a read of no accounts sends no request, and its empty answer is never
 * old), 8 "What a closed account no longer tells" and 8 "An account that cannot pay".
 *
 * Part 1: the list of an account's submissions on a transport whose empty read answers slot 0,
 * as the real RPC transport does, resolves at once, without the SDK's two-minute read limit.
 * Part 2: each name a node has for a fee payer that cannot pay, in each raw form, is a
 * `transaction` error with a sentence that asks for SOL; other errors are not shown that way.
 */

import {
  AccountRole,
  type Address,
  appendTransactionMessageInstruction,
  type Blockhash,
  createTransactionMessage,
  generateKeyPairSigner,
  getSignatureFromTransaction,
  type KeyPairSigner,
  type Signature,
  SOLANA_ERROR__FAILED_TO_SEND_TRANSACTION,
  SOLANA_ERROR__TRANSACTION_ERROR__ACCOUNT_NOT_FOUND,
  SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_FEE,
  SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_RENT,
  SOLANA_ERROR__TRANSACTION_ERROR__INVALID_ACCOUNT_FOR_FEE,
  SOLANA_ERROR__TRANSACTION_ERROR__PROGRAM_ACCOUNT_NOT_FOUND,
  SolanaError,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import {
  type Scheduler,
  TransactionFailedError,
  type Transport,
  TransportSendError,
} from "@sudoku-bounty/sdk";
import { describe, expect, it } from "vitest";
import { type ErrorContext, toChainError } from "../../src/chain/devnet/error-map.ts";
import { failureText } from "../../src/features/activity/narrator.ts";
import { describeError } from "../../src/features/bounty/errors.ts";
import {
  type AdapterWorld,
  adapterWorld,
  createInput,
  GAP,
  PROGRAM_ID,
  SOLUTION,
  setupAdapterEnv,
  TestStorage,
} from "../helpers/adapter/world.ts";

setupAdapterEnv();

// ------------------------------------------------------------------ part 1

/** A transport that answers a read of no accounts as the real RPC one does: slot 0. */
function slotZeroOnEmpty(inner: Transport, seen: { empty: number }): Transport {
  return {
    ...inner,
    getAccounts: async (addresses, options) => {
      if (addresses.length === 0) {
        seen.empty++;
        return { value: [], contextSlot: 0n };
      }
      return inner.getAccounts(addresses, options);
    },
  };
}

/** Counts the pauses the SDK takes between repeated reads. */
function countingScheduler(inner: Scheduler, count: { sleeps: number }): Scheduler {
  return {
    sleep: (ms, signal) => {
      count.sleeps++;
      return inner.sleep(ms, signal);
    },
    ...(inner.timeout
      ? { timeout: (ms, signal) => inner.timeout?.(ms, signal) as Promise<void> }
      : {}),
  };
}

function zeroSlotGateway(w: AdapterWorld, storage = new TestStorage()) {
  const seen = { empty: 0 };
  const count = { sleeps: 0 };
  const gw = w.gateway({
    storage,
    transport: slotZeroOnEmpty(w.net.transport, seen),
    scheduler: countingScheduler(w.base.scheduler, count),
  });
  return { gw, seen, count, storage };
}

describe("the submissions of an account, on a transport whose empty read answers slot 0", () => {
  it("an account with no Submission and no record is an empty list, with no repeated read", async () => {
    const w = await adapterWorld();
    const stranger = await w.actor("stranger");
    const { gw, count } = zeroSlotGateway(w);
    const before = w.unix();

    await expect(gw.listSolverStatuses(stranger.address)).resolves.toEqual([]);

    expect(count.sleeps).toBe(0);
    // No virtual time was spent: the chain's clock moves only when the SDK pauses.
    expect(w.unix()).toBe(before);
  });

  it.each([
    ["still open", false],
    ["closed", true],
  ])(
    "an account whose Submissions were all paid and closed gets the recorded ones as won and paid, the bounty %s",
    async (_name, closeBounty) => {
      const w = await adapterWorld();
      const storage = new TestStorage();
      const creator = await w.actor("creator");
      const solver = await w.actor("solver");
      const created = await w.gateway().createBounty(createInput({ winners: 1 }), {
        signer: creator.signer,
      });
      const first = zeroSlotGateway(w, storage);
      await first.gw.getBounty(created.bounty);
      await first.gw.commit(
        { bounty: created.bounty, solution: SOLUTION },
        { signer: solver.signer },
      );
      w.setUnix(created.commitDeadline + GAP + 1);
      await first.gw.getSolverStatus(created.bounty, solver.address);
      const revealed = await first.gw.reveal({ bounty: created.bounty }, { signer: solver.signer });
      expect(revealed.claimed).toBe(true);
      if (closeBounty) {
        w.setUnix(created.revealDeadline + 1);
        await w.gateway().closeBounty({ bounty: created.bounty }, { signer: creator.signer });
        expect(w.base.exists(created.bounty)).toBe(false);
      }

      // A new page load: the same storage, a transport that gives an empty read slot 0.
      const later = zeroSlotGateway(w, storage);
      const before = w.unix();
      const list = await later.gw.listSolverStatuses(solver.address);

      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        bounty: created.bounty,
        outcome: "won-paid",
        isWinner: true,
      });
      expect(list[0]?.paid?.amount).toBeGreaterThan(0n);
      expect(later.count.sleeps).toBe(0);
      expect(w.unix()).toBe(before);
    },
  );
});

// ------------------------------------------------------------------ part 2

const A = "11111111111111111111111111111112" as Address;
const B = "11111111111111111111111111111113" as Address;
const SIG = "1".repeat(64) as Signature;
const context: ErrorContext = {
  action: "commit",
  program: PROGRAM_ID,
  signer: A,
  bounty: B,
  submission: null,
  asset: "sol",
  tokenProgram: null,
  txIdOf: () => "tx-1",
  attemptsOf: () => 1,
  instructionsOf: () => null,
};

function failed(raw: unknown, stage: "preflight" | "execution" = "preflight") {
  return new TransactionFailedError("The transaction failed.", {
    signature: SIG,
    landed: stage === "execution",
    stage,
    failure: { raw, instructionIndex: null, customCode: null, summary: "x" },
  });
}

const rentObject = (accountIndex: number) => ({
  InsufficientFundsForRent: { account_index: accountIndex },
});

/** The raw forms of each name: a bare string, the node's JSON object, a Kit error and a Kit error as a cause. */
const CANNOT_PAY: readonly (readonly [string, () => unknown])[] = [
  ["AccountNotFound, a bare string", () => "AccountNotFound"],
  ["AccountNotFound, a JSON object", () => ({ AccountNotFound: null })],
  [
    "AccountNotFound, a Kit error 7050003",
    () => new SolanaError(SOLANA_ERROR__TRANSACTION_ERROR__ACCOUNT_NOT_FOUND),
  ],
  ["InvalidAccountForFee, a bare string", () => "InvalidAccountForFee"],
  ["InvalidAccountForFee, a JSON object", () => ({ InvalidAccountForFee: null })],
  [
    "InvalidAccountForFee, a Kit error 7050006",
    () => new SolanaError(SOLANA_ERROR__TRANSACTION_ERROR__INVALID_ACCOUNT_FOR_FEE),
  ],
  ["InsufficientFundsForFee, a bare string", () => "InsufficientFundsForFee"],
  ["InsufficientFundsForFee, a JSON object", () => ({ InsufficientFundsForFee: null })],
  [
    "InsufficientFundsForFee, a Kit error 7050005",
    () => new SolanaError(SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_FEE),
  ],
  ["InsufficientFundsForRent of account 0, a JSON object", () => rentObject(0)],
  [
    "InsufficientFundsForRent of account 0, a Kit error 7050031",
    () =>
      new SolanaError(SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_RENT, {
        accountIndex: 0,
      }),
  ],
  [
    "InvalidAccountForFee, a Kit error as the cause of another",
    () =>
      Object.assign(
        new SolanaError(SOLANA_ERROR__FAILED_TO_SEND_TRANSACTION, {
          causeMessage: "x",
          transactionPlanResult: null,
        }),
        {
          cause: new SolanaError(SOLANA_ERROR__TRANSACTION_ERROR__INVALID_ACCOUNT_FOR_FEE),
        },
      ),
  ],
];

const NOT_THE_FEE_PAYER: readonly (readonly [string, () => unknown])[] = [
  ["ProgramAccountNotFound, a bare string", () => "ProgramAccountNotFound"],
  ["ProgramAccountNotFound, a JSON object", () => ({ ProgramAccountNotFound: null })],
  [
    "ProgramAccountNotFound, a Kit error 7050004",
    () => new SolanaError(SOLANA_ERROR__TRANSACTION_ERROR__PROGRAM_ACCOUNT_NOT_FOUND),
  ],
  ["InsufficientFundsForRent of account 1, a JSON object", () => rentObject(1)],
  [
    "InsufficientFundsForRent of account 1, a Kit error 7050031",
    () =>
      new SolanaError(SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_RENT, {
        accountIndex: 1,
      }),
  ],
];

describe("a fee payer that cannot pay", () => {
  it.each(CANNOT_PAY)("%s is a transaction error that asks for SOL", (_name, make) => {
    const mapped = toChainError(failed(make()), context);
    expect(mapped.detail.kind).toBe("transaction");

    const person = describeError(mapped);
    expect(person.quiet).toBe(false);
    expect(person.summary).toMatch(/Add SOL/);

    const narrated = failureText(mapped.detail);
    expect(narrated).toMatch(/fee payer (cannot pay|would be left with less SOL)/);
  });

  it("the same on a transaction that landed and failed (execution stage)", () => {
    const mapped = toChainError(failed("InvalidAccountForFee", "execution"), context);
    expect(mapped.detail.kind).toBe("transaction");
    expect(describeError(mapped).summary).toMatch(/Add SOL/);
  });

  it.each(NOT_THE_FEE_PAYER)("%s is not shown as this account needing SOL", (_name, make) => {
    const mapped = toChainError(failed(make()), context);
    expect(mapped.detail.kind).not.toBe("transaction");
    expect(describeError(mapped).summary).not.toMatch(/Add SOL|needs SOL|fee payer/);
    expect(failureText(mapped.detail)).not.toMatch(/fee payer|Add SOL|needs SOL/);
  });

  it("InsufficientFundsForRent of the fee payer on a transaction that landed says that the fee was paid, and not when it never landed", () => {
    const landed = toChainError(failed(rentObject(0), "execution"), context);
    expect(landed.detail.kind).toBe("transaction");
    expect(describeError(landed).summary).toMatch(/fee (was|has been) paid/i);
    const notLanded = toChainError(failed(rentObject(0), "preflight"), context);
    expect(describeError(notLanded).summary).not.toMatch(/fee (was|has been) paid/i);
    expect(describeError(notLanded).summary).toMatch(/Add SOL/);
    // The narrator says the same.
    expect(failureText(landed.detail)).toMatch(/landed/i);
    expect(failureText(landed.detail)).toMatch(/fee (was|has been) paid/i);
    expect(failureText(notLanded.detail)).not.toMatch(/fee (was|has been) paid/i);
  });

  it("a name that only contains another name is not that name", () => {
    const mapped = toChainError(failed("ProgramAccountNotFound: AccountNotFound"), context);
    expect(mapped.detail.kind).not.toBe("transaction");
  });
});

// ------------------------------------------------------------------ part 3: the real LiteSVM

describe("a fee payer that cannot pay, on the real LiteSVM, through the app's mapping", () => {
  const SYSTEM = "11111111111111111111111111111111" as Address;

  /** A transfer of `lamports` from `payer` to `to`, signed by `payer`, sent through LiteSVM's transport. */
  async function transfer(w: AdapterWorld, payer: KeyPairSigner, to: Address, lamports: bigint) {
    const data = new Uint8Array(12);
    new DataView(data.buffer).setUint32(0, 2, true);
    new DataView(data.buffer).setBigUint64(4, lamports, true);
    const latest = await w.base.transport.getLatestBlockhash("confirmed");
    const blockhash = { ...latest, blockhash: latest.blockhash as Blockhash };
    const message = appendTransactionMessageInstruction(
      {
        programAddress: SYSTEM,
        accounts: [
          { address: payer.address, role: AccountRole.WRITABLE_SIGNER, signer: payer },
          { address: to, role: AccountRole.WRITABLE },
        ],
        data,
      },
      setTransactionMessageLifetimeUsingBlockhash(
        blockhash,
        setTransactionMessageFeePayerSigner(payer, createTransactionMessage({ version: 0 })),
      ),
    );
    const signed = await signTransactionMessageWithSigners(message);
    const signature = getSignatureFromTransaction(signed);
    try {
      await w.base.transport.sendTransaction(signed as never, signature, {} as never);
    } catch (error) {
      return error as TransportSendError;
    }
    throw new Error("the transfer was accepted");
  }

  const mapped = (error: TransportSendError) =>
    toChainError(
      new TransactionFailedError("The transaction failed.", {
        signature: SIG,
        landed: false,
        stage: "preflight",
        failure: error.failure,
      }),
      context,
    );

  it("a payer left below the rent-exempt minimum is InsufficientFundsForRent of account 0, as a node's JSON gives it, and asks for SOL", async () => {
    const w = await adapterWorld();
    const payer = await generateKeyPairSigner();
    const to = (await generateKeyPairSigner()).address;
    w.base.fund(payer.address, 1_000_000n);
    const error = await transfer(w, payer, to, 990_000n);
    expect(error).toBeInstanceOf(TransportSendError);
    expect(error.failure?.raw).toEqual({ InsufficientFundsForRent: { account_index: 0 } });
    const chain = mapped(error);
    expect(chain.detail).toMatchObject({ kind: "transaction", error: "InsufficientFundsForRent" });
    expect(describeError(chain).summary).toMatch(/Add SOL/);
  });

  it("a fee payer that does not exist is AccountNotFound, and asks for SOL", async () => {
    const w = await adapterWorld();
    const payer = await generateKeyPairSigner();
    const to = (await generateKeyPairSigner()).address;
    const error = await transfer(w, payer, to, 1_000n);
    expect(error.failure?.raw).toBe("AccountNotFound");
    const chain = mapped(error);
    expect(chain.detail).toMatchObject({ kind: "transaction", error: "InsufficientFundsForFee" });
    expect(describeError(chain).summary).toMatch(/Add SOL/);
  });
});
