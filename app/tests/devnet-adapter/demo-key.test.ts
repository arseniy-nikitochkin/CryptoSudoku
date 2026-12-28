/**
 * Spec 8 "Wallet" and 6 row 30: the app signs with the devnet demo key only
 * transactions its own send functions build for this program, and never a
 * message. Before each signature it checks that an action of the app runs for
 * the key, that the key is the fee payer, that no address lookup table is used
 * and that every instruction is this program's, the compute-budget program's or
 * the creation of an associated token account. The key is the real one of
 * `devnetKey.ts` (in the fake IndexedDB), and the checks are made on the bytes.
 */

import {
  AccountRole,
  type Address,
  appendTransactionMessageInstruction,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  generateKeyPairSigner,
  type Instruction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Transaction,
  type TransactionPartialSigner,
} from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodeMessage } from "../../src/chain/devnet/message.ts";
import { DemoKeyCheckError, type KitSigners } from "../../src/chain/devnet/signer.ts";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  COMPUTE_BUDGET_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
} from "../../src/chain/program.ts";
import type { Signer } from "../../src/chain/types.ts";
import {
  DemoKeySigningRefusedError,
  loadOrCreateDevnetKey,
} from "../../src/features/wallet/devnetKey.ts";
import {
  type AdapterWorld,
  adapterWorld,
  createInput,
  GAP,
  PROGRAM_ID,
  rejection,
  SOLUTION,
  setupAdapterEnv,
} from "../helpers/adapter/world.ts";
import { createFakeIdb } from "../helpers/fakeIdb.ts";

setupAdapterEnv();
const idb = createFakeIdb();
beforeEach(() => idb.install());
afterEach(() => {
  idb.data.clear();
});

async function demo(w: AdapterWorld) {
  const key = await loadOrCreateDevnetKey();
  w.base.fund(key.address, 100_000_000_000n);
  const signer: Signer = {
    address: key.address,
    kind: "demo",
    label: "Demo key",
    network: "devnet",
    transactionSigner: key.transactionSigner,
  };
  return { key, signer };
}

const BLOCKHASH = blockhash("EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k");

/** A transaction that the demo key is asked to sign: message bytes of `instructions`, `payer` paying. */
function messageOf(
  payer: Address,
  instructions: readonly Instruction[],
  version: 0 | "legacy" = "legacy",
): Transaction {
  return compileTransaction(
    pipe(
      createTransactionMessage({ version }),
      (m) => setTransactionMessageFeePayer(payer, m),
      (m) =>
        setTransactionMessageLifetimeUsingBlockhash(
          { blockhash: BLOCKHASH, lastValidBlockHeight: 1n },
          m,
        ),
      (m) => appendTransactionMessageInstructions(instructions, m),
    ),
  );
}

const ownInstruction = (accounts: readonly Address[] = []): Instruction => ({
  programAddress: PROGRAM_ID,
  accounts: accounts.map((address) => ({ address, role: AccountRole.READONLY })),
  data: Uint8Array.of(2, ...new Uint8Array(32)),
});
const budgetInstruction: Instruction = {
  programAddress: COMPUTE_BUDGET_PROGRAM_ID,
  data: Uint8Array.of(2, 1, 0, 0, 0),
};
const ataInstruction = (data: Uint8Array, payer: Address): Instruction => ({
  programAddress: ASSOCIATED_TOKEN_PROGRAM_ID,
  accounts: [{ address: payer, role: AccountRole.WRITABLE_SIGNER }],
  data,
});
const transfer = (from: Address, to: Address): Instruction => ({
  programAddress: SYSTEM_PROGRAM_ID,
  accounts: [
    { address: from, role: AccountRole.WRITABLE_SIGNER },
    { address: to, role: AccountRole.WRITABLE },
  ],
  data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0),
});

describe("the demo key signs what the adapter's own actions build", () => {
  it("a SOL bounty from creation to the payout, every transaction signed by the key and nothing else", async () => {
    const w = await adapterWorld();
    const gw = w.gateway();
    const { key, signer } = await demo(w);
    const created = await gw.createBounty(createInput({ winners: 1 }), { signer });
    await gw.commit({ bounty: created.bounty, solution: SOLUTION }, { signer });
    w.setUnix(created.commitDeadline + GAP + 1);
    const revealed = await gw.reveal({ bounty: created.bounty }, { signer });
    expect(revealed.claimed).toBe(true);
    expect(w.net.sent.length).toBeGreaterThanOrEqual(3);
    for (const sent of w.net.sent) {
      const message = decodeMessage(sent.transaction.messageBytes);
      expect(message?.feePayer).toBe(key.address);
      expect(message?.lookupTables).toBe(0);
      for (const ix of message?.instructions ?? []) {
        expect([PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID]).toContain(ix.program);
      }
    }
  });

  it("a token bounty: the creation of an associated token account is signed too, for a claim for another solver", async () => {
    const w = await adapterWorld();
    const gw = w.gateway();
    const asset = await w.asset("spl");
    const { key, signer } = await demo(w);
    const solverA = await w.actor("A");
    const solverB = await w.actor("B");
    await asset.fund(key.address, 1_000_000_000n);
    const created = await gw.createBounty(
      createInput({ prize: asset.prize(5_000_000n), winners: 1 }),
      { signer },
    );
    await gw.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: solverA.signer });
    await gw.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: solverB.signer });
    w.setUnix(created.commitDeadline + GAP + 1);
    // B has seq 1, not below N = 1: it wins a place, and its claim waits for the deadline.
    await gw.reveal({ bounty: created.bounty }, { signer: solverB.signer });
    w.setUnix(created.revealDeadline + 1);
    expect(await asset.ata(solverB.address)).not.toBeNull();
    expect(await asset.balance(solverB.address)).toBe(0n);
    const sentBefore = w.net.sent.length;
    const claim = await gw.claim({ bounty: created.bounty, solver: solverB.address }, { signer });
    expect(claim.prize).toBe(5_000_000n);
    expect(await asset.balance(solverB.address)).toBe(5_000_000n);
    const programs = new Set<Address>();
    for (const sent of w.net.sent.slice(sentBefore)) {
      const message = decodeMessage(sent.transaction.messageBytes);
      expect(message?.feePayer).toBe(key.address);
      for (const ix of message?.instructions ?? []) programs.add(ix.program);
    }
    expect([...programs].sort()).toEqual(
      [PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID].sort(),
    );
  });
});

/** A demo key that has run an action, so that the gateway's own checked signer is the one cached for it. */
async function ready() {
  const w = await adapterWorld();
  const gw = w.gateway();
  const { key, signer } = await demo(w);
  const created = await gw.createBounty(createInput({ winners: 1 }), { signer });
  // What the app itself built and sent: legitimate messages to try again, and to alter.
  const legit = w.net.sent[0]?.transaction as Transaction;
  // The gateway's own checked signer for this key: the one its actions sign with.
  const signers = (gw as unknown as { actions: { signers: KitSigners } }).actions.signers;
  const checked = signers.for(signer) as TransactionPartialSigner;
  expect(signers.for(signer)).toBe(checked);
  const other = (await generateKeyPairSigner()).address;
  return { w, gw, key, signer, created, legit, checked, other };
}

const sign = (signer: TransactionPartialSigner, ...transactions: Transaction[]) =>
  signer.signTransactions(transactions as never);

describe("the demo key refuses, signing nothing", () => {
  it("any message while no action runs for the key, also one the app built itself and sent earlier", async () => {
    const s = await ready();
    const error = await rejection(sign(s.checked, s.legit));
    expect(error).toBeInstanceOf(DemoKeyCheckError);
    expect((error as Error).message).toContain("no action of the app is running");
    // Not approved behind the check's back either: the key itself refuses the same bytes.
    expect(await rejection(sign(s.key.transactionSigner, s.legit))).toBeInstanceOf(
      DemoKeySigningRefusedError,
    );
  });

  it("also after an action ended, though the same message was signed during it", async () => {
    const s = await ready();
    const during = s.w.net.hold(["getLatestBlockhash"]);
    const mine = s.gw.commit(
      { bounty: s.created.bounty, solution: SOLUTION },
      { signer: s.signer },
    );
    await during.reached;
    const signed = await sign(s.checked, s.legit);
    expect(Object.keys(signed[0] ?? {})).toContain(s.key.address);
    during.release();
    await mine;
    // The action ended: the same message is refused now.
    const error = await rejection(sign(s.checked, s.legit));
    expect(error).toBeInstanceOf(DemoKeyCheckError);
    expect((error as Error).message).toContain("no action of the app is running");
  });

  it("while an action runs: a message with another fee payer, a lookup table, a foreign program or another associated-token instruction", async () => {
    const s = await ready();
    const table = (await generateKeyPairSigner()).address;
    const inTable = (await generateKeyPairSigner()).address;
    const withTable = compressTransactionMessageUsingAddressLookupTables(
      pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayer(s.key.address, m),
        (m) =>
          setTransactionMessageLifetimeUsingBlockhash(
            { blockhash: BLOCKHASH, lastValidBlockHeight: 1n },
            m,
          ),
        (m) => appendTransactionMessageInstruction(ownInstruction([inTable]), m),
      ),
      { [table]: [inTable] },
    );
    const cases: readonly [string, Transaction, RegExp][] = [
      ["another fee payer", messageOf(s.other, [ownInstruction()]), /not the fee payer/],
      ["a lookup table", compileTransaction(withTable), /lookup table/],
      [
        "a transfer of SOL",
        messageOf(s.key.address, [transfer(s.key.address, s.other)]),
        /calls 1111/,
      ],
      [
        "a program of someone else",
        messageOf(s.key.address, [{ programAddress: s.other, data: Uint8Array.of(1) }]),
        /calls /,
      ],
      [
        "an instruction of the associated token program that is not a creation",
        messageOf(s.key.address, [ataInstruction(Uint8Array.of(2), s.key.address)]),
        /calls /,
      ],
      [
        "an associated token instruction with more data",
        messageOf(s.key.address, [ataInstruction(Uint8Array.of(1, 1), s.key.address)]),
        /calls /,
      ],
      [
        "one good instruction and one foreign",
        messageOf(s.key.address, [
          budgetInstruction,
          ownInstruction(),
          transfer(s.key.address, s.other),
        ]),
        /calls 1111/,
      ],
      [
        "a transaction of the key that carries nothing readable",
        {
          messageBytes: new Uint8Array([1, 2, 3, 4]) as never,
          signatures: { [s.key.address]: null },
        } as Transaction,
        /cannot be read/,
      ],
    ];
    const hold = s.w.net.hold(["getLatestBlockhash"]);
    const running = s.gw.commit(
      { bounty: s.created.bounty, solution: SOLUTION },
      { signer: s.signer },
    );
    await hold.reached;
    for (const [name, transaction, reason] of cases) {
      const error = await rejection(sign(s.checked, transaction));
      expect(error, name).toBeInstanceOf(DemoKeyCheckError);
      expect((error as Error).message, name).toMatch(reason);
      // The refusal left no approval: the key itself still refuses these bytes.
      expect(await rejection(sign(s.key.transactionSigner, transaction)), name).toBeInstanceOf(
        DemoKeySigningRefusedError,
      );
    }
    hold.release();
    await running;
  });

  it("while an action runs it still signs what the app builds: compute budget, its own program, an associated token account creation", async () => {
    const s = await ready();
    const hold = s.w.net.hold(["getLatestBlockhash"]);
    const running = s.gw.commit(
      { bounty: s.created.bounty, solution: SOLUTION },
      { signer: s.signer },
    );
    await hold.reached;
    for (const data of [new Uint8Array(0), Uint8Array.of(0), Uint8Array.of(1)]) {
      const ok = messageOf(s.key.address, [
        budgetInstruction,
        ataInstruction(data, s.key.address),
        ownInstruction(),
      ]);
      const signed = await sign(s.checked, ok);
      expect(Object.keys(signed[0] ?? {})).toContain(s.key.address);
    }
    hold.release();
    await running;
  });

  it("a signature once given is not given twice: the approval is spent", async () => {
    const s = await ready();
    const hold = s.w.net.hold(["getLatestBlockhash"]);
    const running = s.gw.commit(
      { bounty: s.created.bounty, solution: SOLUTION },
      { signer: s.signer },
    );
    await hold.reached;
    await sign(s.checked, s.legit);
    expect(await rejection(sign(s.key.transactionSigner, s.legit))).toBeInstanceOf(
      DemoKeySigningRefusedError,
    );
    hold.release();
    await running;
  });

  it("never signs a message that is not a transaction: it has no way to", async () => {
    const s = await ready();
    expect("signMessages" in s.checked).toBe(false);
    expect("signMessages" in s.key.transactionSigner).toBe(false);
    expect(Object.isFrozen(s.checked)).toBe(true);
    // And bytes that are no transaction are refused as a transaction, acting or not.
    const text = new TextEncoder().encode("Sign in to Sudoku Bounty");
    const asTransaction = {
      messageBytes: text,
      signatures: { [s.key.address]: null },
    } as unknown as Transaction;
    expect(await rejection(sign(s.checked, asTransaction))).toBeInstanceOf(DemoKeyCheckError);
    expect(await rejection(sign(s.key.transactionSigner, asTransaction))).toBeInstanceOf(
      DemoKeySigningRefusedError,
    );
  });

  it("an action that refuses to sign leaves the key's guard closed (a wrong key for the action)", async () => {
    // The message the action builds names the key as fee payer; a message for another payer never gets approved.
    const s = await ready();
    const error = await rejection(sign(s.checked, messageOf(s.other, [ownInstruction()])));
    expect(error).toBeInstanceOf(DemoKeyCheckError);
  });
});
