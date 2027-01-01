// Wallets and an upload (spec 7.5 "Proofs that are uploaded", last point): the transactions of one
// round are handed to the wallet together, in one request, so that a wallet can ask its user once;
// a wallet that can only modify and sign works; one that changes what it signs, or does not sign
// all of them, is refused before anything of that round is sent.

import {
  type KeyPairSigner,
  signBytes,
  type Transaction,
  type TransactionModifyingSigner,
  type TransactionPartialSigner,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  SigningFailedError,
  WalletChangedBlockhashError,
  WalletChangedTransactionError,
} from "../../src/index.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import {
  cachedProver,
  createProofBounty,
  expectWin,
  type ProofSetup,
  proofSetup,
} from "../support/svm/proof.ts";
import {
  CHUNK,
  CHUNK_SEPARATE_PAYER,
  partsOf,
  programInstructions,
  sendsOf,
  starkProofOf,
  uploadAddress,
  writeOf,
} from "../support/svm/upload.ts";

const first = <T>(items: readonly T[]): T => {
  const item = items[0];
  if (item === undefined) throw new Error("empty");
  return item;
};

/** A partial signer that counts the size of each request. */
function countingWallet(inner: KeyPairSigner, requests: number[]): TransactionPartialSigner {
  return {
    address: inner.address,
    async signTransactions(transactions, config) {
      requests.push(transactions.length);
      return inner.signTransactions(transactions, config);
    },
  };
}

/** A signer that returns the signed transactions itself, as a hardware wallet's adapter does. */
function modifyingWallet(
  inner: KeyPairSigner,
  requests: number[],
  change: (
    transaction: Transaction,
    index: number,
    request: number,
  ) => Promise<Transaction> = async (transaction) => transaction,
  keep = Number.POSITIVE_INFINITY,
): TransactionModifyingSigner {
  return {
    address: inner.address,
    async modifyAndSignTransactions(transactions) {
      requests.push(transactions.length);
      const request = requests.length;
      const out = await Promise.all(
        transactions.map(async (transaction, i) => {
          const changed = await change(transaction as Transaction, i, request);
          const signature = await signBytes(inner.keyPair.privateKey, changed.messageBytes);
          return Object.freeze({
            ...changed,
            signatures: { ...changed.signatures, [inner.address]: signature },
          });
        }),
      );
      return out.slice(0, keep) as never;
    },
  };
}

function clientFor(
  s: ProofSetup,
  wallet: TransactionPartialSigner | TransactionModifyingSigner,
  selfPay = false,
) {
  return s.world.client(wallet, {
    selfPay,
    transport: s.spy.transport,
    config: { provers: [cachedProver(5).prover] },
  }).sudokuBounty;
}

describe("the transactions of one round go to the wallet in one request", () => {
  it("a partial signer is asked once for the open, once for all the parts, once for the submission", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const parts = await partsOf(s);
    const requests: number[] = [];
    const wallet = countingWallet(first(s.people), requests);
    const result = await clientFor(s, wallet).solve({
      bounty: created.bounty,
      solution: s.solution,
    });
    expect(result.mode).toBe("proof");
    expect(requests).toEqual([1, parts, 1]);
    expectWin(s, created, first(s.people).address);
    await s.ledger.check("paid");
  });

  it("a part that is lost is signed again in a request of its own, and only it", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const parts = await partsOf(s);
    const lost = [2, 7].map((i) => i * CHUNK_SEPARATE_PAYER);
    s.spy.onSend = (_v, send) => {
      const [instruction] = programInstructions(send.transaction);
      if (instruction?.name !== "write_proof_upload") return undefined;
      const { offset } = writeOf(instruction);
      const copies = sendsOf(s.spy.sends, "write_proof_upload").filter(
        (v) => writeOf(first(v.instructions)).offset === offset,
      ).length;
      return lost.includes(offset) && copies === 1 ? "drop" : undefined;
    };
    const requests: number[] = [];
    await clientFor(s, countingWallet(first(s.people), requests)).solve({
      bounty: created.bounty,
      solution: s.solution,
    });
    expect(requests).toEqual([1, parts, 2, 1]);
  });

  it("a wallet that pays for itself writes 967 bytes a part, and is asked in one request for all of them", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const proof = await starkProofOf(s);
    const requests: number[] = [];
    await clientFor(s, countingWallet(first(s.people), requests), true).solve({
      bounty: created.bounty,
      solution: s.solution,
    });
    expect(requests).toEqual([1, Math.ceil(proof.length / CHUNK), 1]);
  });

  it("a signer that modifies and signs is asked in the same way, and the proof lands", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const parts = await partsOf(s);
    const requests: number[] = [];
    const result = await clientFor(s, modifyingWallet(first(s.people), requests)).solve({
      bounty: created.bounty,
      solution: s.solution,
    });
    expect(result.mode).toBe("proof");
    expect(requests).toEqual([1, parts, 1]);
    expectWin(s, created, first(s.people).address);
  });
});

describe("a wallet that does not do what it was asked", () => {
  it("changes the message of one part in a round whose fee is paid by another: WalletChangedTransactionError, nothing of the round is sent, the upload stays", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const person = first(s.people);
    const upload = await uploadAddress(created.bounty, person.address);
    const requests: number[] = [];
    const wallet = modifyingWallet(person, requests, async (transaction, index, request) => {
      // The round of the writes is the second request: add a byte to the message of one part.
      if (request !== 2 || index !== 3) return transaction;
      const bytes = new Uint8Array(transaction.messageBytes);
      bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
      return { ...transaction, messageBytes: bytes as never };
    });
    const e = await rejectsWith(
      clientFor(s, wallet).solve({ bounty: created.bounty, solution: s.solution }),
      WalletChangedTransactionError,
    );
    expect(e.changedBy).toBe("wallet");
    expect(sendsOf(s.spy.sends, "write_proof_upload")).toHaveLength(0);
    // Nothing is known to be in flight: the open had landed and nothing else was signed.
    expect(s.world.exists(upload)).toBe(true);
    expect(sendsOf(s.spy.sends, "close_proof_upload")).toHaveLength(0);
  });

  it("replaces the blockhash of the parts of a wallet that pays for itself: WalletChangedBlockhashError, nothing sent", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const person = first(s.people);
    const wallet = modifyingWallet(person, [], async (transaction, _i, request) => {
      if (request !== 2) return transaction;
      const bytes = new Uint8Array(transaction.messageBytes);
      // A legacy message: 3 header bytes, the accounts with their count, then the blockhash.
      const accounts = bytes[3] ?? 0;
      const at = 4 + 32 * accounts;
      bytes[at] = (bytes[at] ?? 0) ^ 1;
      return { ...transaction, messageBytes: bytes as never };
    });
    await rejectsWith(
      clientFor(s, wallet, true).solve({ bounty: created.bounty, solution: s.solution }),
      WalletChangedBlockhashError,
    );
    expect(sendsOf(s.spy.sends, "write_proof_upload")).toHaveLength(0);
  });

  it("returns fewer transactions than it was given: SigningFailedError, nothing sent, and failures are reported for each part", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const parts = await partsOf(s);
    const person = first(s.people);
    const requests: number[] = [];
    const wallet = modifyingWallet(person, requests, async (t) => t, 5);
    const reports: { type: string; stage?: string }[] = [];
    await rejectsWith(
      clientFor(s, wallet).solve(
        { bounty: created.bounty, solution: s.solution },
        { onProgress: (r) => reports.push(r) },
      ),
      SigningFailedError,
    );
    // The open signs one transaction: `keep` 5 is enough. The round of parts gets 5 of them back.
    expect(requests[1]).toBe(parts);
    expect(sendsOf(s.spy.sends, "write_proof_upload")).toHaveLength(0);
    const failed = reports.filter((r) => r.type === "failed" && r.stage === "signature");
    expect(failed).toHaveLength(parts);
  });

  it("refuses to sign: SigningFailedError, the upload stays for recoverRent", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const person = first(s.people);
    const upload = await uploadAddress(created.bounty, person.address);
    let asked = 0;
    const wallet: TransactionPartialSigner = {
      address: person.address,
      async signTransactions(transactions, config) {
        asked++;
        if (asked === 2) throw new Error("the user said no");
        return person.signTransactions(transactions, config);
      },
    };
    await rejectsWith(
      clientFor(s, wallet).solve({ bounty: created.bounty, solution: s.solution }),
      SigningFailedError,
    );
    expect(s.world.exists(upload)).toBe(true);
    expect(sendsOf(s.spy.sends, "write_proof_upload")).toHaveLength(0);
    const done = await clientFor(s, person).recoverRent({ bounty: created.bounty });
    expect(done.closed).toBe("proof-upload");
  });
});
