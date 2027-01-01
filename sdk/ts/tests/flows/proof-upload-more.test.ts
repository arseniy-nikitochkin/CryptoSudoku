// More of what `solve` does with an upload (spec 7.5 "Proofs that are uploaded", 7.2), found by the
// mutation pass: the upload stays after an unknown outcome when nothing landed; no close is sent
// for an upload that the submission already closed; the next read is at or after the slot of what
// landed; a second version of the opening is sized by what the upload holds; a win that comes
// while proving is found at the first look; `recoverRent` in its instruction form lets go of its
// claim; a block height that is exactly the last valid one is not an expiry; the parts that were
// never sent expire with their blockhash; resends are capped per look; a signer that returns a
// transaction unsigned is refused; a part keeps its transaction id across its signatures.

import { getAddressEncoder, type Signature } from "@solana/kit";
import { findProofUploadPda } from "@sudoku-bounty/client";
import { describe, expect, it } from "vitest";
import {
  OutcomeUnknownError,
  type ProgressReport,
  SigningFailedError,
  type Transport,
} from "../../src/index.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import {
  api,
  cachedProver,
  createProofBounty,
  expectWin,
  type ProofSetup,
  proofFor,
  proofSetup,
  stubProver,
} from "../support/svm/proof.ts";
import {
  CHUNK_SEPARATE_PAYER,
  partsOf,
  programInstructions,
  reportsOf,
  resizeLength,
  sendsOf,
  UPLOAD_HEADER,
  uploadAddress,
  versionsOf,
  writeOf,
} from "../support/svm/upload.ts";
import { PROGRAM_ID } from "../support/svm/world.ts";

const first = <T>(items: readonly T[]): T => {
  const item = items[0];
  if (item === undefined) throw new Error("empty");
  return item;
};

const nameOf = (transaction: Parameters<typeof programInstructions>[0]) =>
  programInstructions(transaction)[0]?.name;
const offsetOf = (transaction: Parameters<typeof programInstructions>[0]) => {
  const [instruction] = programInstructions(transaction);
  return instruction?.name === "write_proof_upload" ? writeOf(instruction).offset : null;
};

function clientOver(s: ProofSetup, transport: Transport, i = 0, config = {}) {
  return s.world.client(s.people[i] as never, {
    transport,
    config: { provers: [cachedProver(5).prover], ...config },
  }).sudokuBounty;
}

describe("an unknown outcome leaves the upload when nothing of the submission landed", () => {
  it("the submission is never delivered and the status reads fail for good: OutcomeUnknownError, the upload is still there, no close is sent", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const upload = await uploadAddress(created.bounty, first(s.people).address);
    s.spy.onSend = (_v, send) =>
      nameOf(send.transaction) === "submit_uploaded_proof_sol" ? "drop" : undefined;
    let submitted = false;
    const transport: Transport = {
      ...s.spy.transport,
      async sendTransaction(transaction, signature, options) {
        if (nameOf(transaction) === "submit_uploaded_proof_sol") submitted = true;
        return s.spy.transport.sendTransaction(transaction, signature, options);
      },
      async getSignatureStatuses(signatures, options) {
        if (submitted) throw new Error("the node is gone");
        return s.spy.transport.getSignatureStatuses(signatures, options);
      },
    };
    await rejectsWith(
      clientOver(s, transport, 0, { readTimeoutMs: 5_000 }).solve({
        bounty: created.bounty,
        solution: s.solution,
      }),
      OutcomeUnknownError,
    );
    expect(s.world.exists(upload)).toBe(true);
    expect(sendsOf(s.spy.sends, "close_proof_upload")).toHaveLength(0);
    expect(versionsOf(s.spy.sends).at(-1)?.instructions[0]?.name).toBe("submit_uploaded_proof_sol");
  });
});

describe("a win that the call did not land", () => {
  it("found after a submission that landed unseen: the upload is already closed, and no close is sent for it", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    s.spy.onSend = (_v, send) =>
      nameOf(send.transaction) === "submit_uploaded_proof_sol" ? "hide" : undefined;
    const result = await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    if (result.mode !== "proof") throw new Error("expected proof mode");
    expect(result.alreadyWon).toBe(true);
    expect(sendsOf(s.spy.sends, "close_proof_upload")).toHaveLength(0);
    expectWin(s, created, first(s.people).address);
    await s.ledger.check("paid once");
  });

  it("found at the first look, when it came while the proof was made: nothing is opened or written, and the call succeeds", async () => {
    const s = await proofSetup({ scheme: 5, winners: 2, solvers: 1 });
    const created = await createProofBounty(s, { winners: 2 });
    const solver = first(s.people);
    const proof = await proofFor(5, {
      boxSide: 2,
      givens: s.givens,
      solution: s.solution,
      wallet: solver.address,
    });
    // The wallet's other client wins with its own proof while this call is proving.
    const { prover: elsewhere } = cachedProver(5);
    const { prover } = stubProver(5, async () => {
      const other = s.world.client(solver, { config: { provers: [elsewhere] } });
      await other.sudokuBounty.solve({ bounty: created.bounty, solution: s.solution });
      return new Uint8Array(proof);
    });
    const result = await s.world
      .client(solver, { transport: s.spy.transport, config: { provers: [prover] } })
      .sudokuBounty.solve({ bounty: created.bounty, solution: s.solution });
    if (result.mode !== "proof") throw new Error("expected proof mode");
    expect(result.alreadyWon).toBe(true);
    expect(sendsOf(s.spy.sends, "resize_proof_upload")).toHaveLength(0);
    expect(sendsOf(s.spy.sends, "write_proof_upload")).toHaveLength(0);
  });
});

describe("the next read is at or after what landed", () => {
  it("every read of the upload names a slot no lower than the slot of the last write that landed, and after a refused submission no lower than its slot", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const person = first(s.people);
    const upload = await uploadAddress(created.bounty, person.address);
    const landedSlots = new Map<Signature, bigint>();
    const reads: { floor: bigint | undefined; landed: bigint }[] = [];
    let highest = 0n;
    const transport: Transport = {
      ...s.spy.transport,
      async getSignatureStatuses(signatures, options) {
        const answer = await s.spy.transport.getSignatureStatuses(signatures, options);
        for (const [i, status] of answer.statuses.entries()) {
          const signature = signatures[i];
          if (status && status.confirmationStatus !== "processed" && signature) {
            landedSlots.set(signature, status.slot);
            if (status.slot > highest) highest = status.slot;
          }
        }
        return answer;
      },
      async getAccounts(addresses, options) {
        if (addresses.includes(upload))
          reads.push({ floor: options.minContextSlot, landed: highest });
        return s.spy.transport.getAccounts(addresses, options);
      },
    };
    // A late write of an earlier call breaks a part, so the first submission is refused.
    let broke = false;
    s.spy.onSend = (_v, send) => {
      if (nameOf(send.transaction) !== "submit_uploaded_proof_sol" || broke) return undefined;
      broke = true;
      const data = Uint8Array.from(s.world.dataOf(upload));
      data[UPLOAD_HEADER + 5] = (data[UPLOAD_HEADER + 5] ?? 0) ^ 1;
      s.world.setRaw(upload, PROGRAM_ID, data);
      return undefined;
    };
    await clientOver(s, transport).solve({ bounty: created.bounty, solution: s.solution });
    expect(reads.length).toBeGreaterThan(3);
    // After the opening, each read that follows a landing names a floor at least that slot.
    for (const read of reads.slice(1)) {
      expect(read.floor, "a floor").toBeDefined();
      expect(read.floor as bigint).toBeGreaterThanOrEqual(read.landed);
    }
  });
});

describe("a second version of the opening", () => {
  it("is sized by what the upload holds: one resize after the first version landed unseen, not the five of the first", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    let hidden = false;
    s.spy.onSend = (_v, send) => {
      if (nameOf(send.transaction) !== "resize_proof_upload" || hidden) return undefined;
      hidden = true;
      return "hide";
    };
    await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    const opens = sendsOf(s.spy.sends, "resize_proof_upload");
    expect(opens.length).toBeGreaterThanOrEqual(2);
    expect(first(opens).instructions).toHaveLength(5);
    for (const later of opens.slice(1)) {
      expect(
        later.instructions,
        "already of the right size: one instruction keeps it",
      ).toHaveLength(1);
      expect(resizeLength(first(later.instructions))).toBe(
        resizeLength(first(first(opens).instructions)),
      );
    }
    expectWin(s, created, first(s.people).address);
  });
});

describe("recoverRent in its instruction form", () => {
  it("lets go of its claim on the upload: it can be built twice, and the action then closes the upload", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    const [at, bump] = await findProofUploadPda({ bounty: created.bounty, solver });
    const data = new Uint8Array(UPLOAD_HEADER + 100);
    data.set([4, 1, bump, 0]);
    data.set(getAddressEncoder().encode(created.bounty), 4);
    data.set(getAddressEncoder().encode(solver), 36);
    s.world.setRaw(at, PROGRAM_ID, data);
    const one = await api(s, 0).instructions.recoverRent({ bounty: created.bounty });
    const two = await api(s, 0).instructions.recoverRent({ bounty: created.bounty });
    expect([one.closes, two.closes]).toEqual(["proof-upload", "proof-upload"]);
    const done = await api(s, 0).recoverRent({ bounty: created.bounty });
    expect(done.closed).toBe("proof-upload");
  });
});

/** The finalized block is answered by `height(lastValid)` while the first blockhash of the call is the latest. */
function withBlocks(s: ProofSetup, height: (lastValid: bigint, answers: number) => bigint) {
  // The first blockhash is the opening's; the second is the one the parts of the first round share.
  let requests = 0;
  let firstHash: { blockhash: string; lastValid: bigint } | null = null;
  let answers = 0;
  const state = { past: false };
  const transport: Transport = {
    ...s.spy.transport,
    async getLatestBlockhash(commitment, signal) {
      const latest = await s.spy.transport.getLatestBlockhash(commitment, signal);
      requests++;
      if (requests === 2)
        firstHash = { blockhash: latest.blockhash, lastValid: latest.lastValidBlockHeight };
      return latest;
    },
    async getFinalizedBlock(signal) {
      const real = await s.spy.transport.getFinalizedBlock(signal);
      // Only the first blockhash is decided here; later ones follow the chain.
      if (firstHash === null || requests !== 2) return real;
      const lastValid = (firstHash as { lastValid: bigint }).lastValid;
      const at = height(lastValid, answers++);
      if (at > lastValid) state.past = true;
      return { blockHeight: at, slot: real.slot };
    },
  };
  return { transport, state };
}

describe("the end of a blockhash", () => {
  it("a block height that is the last valid one is not an expiry: the lost part expires only once the height is past it", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const parts = await partsOf(s);
    const target = (parts - 1) * CHUNK_SEPARATE_PAYER;
    let dropped = false;
    s.spy.onSend = (_v, send) => {
      if (offsetOf(send.transaction) !== target || dropped) return undefined;
      dropped = true;
      return "drop";
    };
    // Exactly the last valid height for the first answers, then one above it.
    const { transport, state } = withBlocks(s, (lastValid, n) =>
      n < 6 ? lastValid : lastValid + 1n,
    );
    const reports: ProgressReport[] = [];
    const late: boolean[] = [];
    await clientOver(s, transport).solve(
      { bounty: created.bounty, solution: s.solution },
      {
        onProgress: (r) => {
          reports.push(r);
          if (r.type === "expired") late.push(state.past);
        },
      },
    );
    expect(late.length).toBeGreaterThan(0);
    expect(late.every(Boolean), "no expiry while the height was the last valid one").toBe(true);
  });

  it("the parts that were never sent expire with the blockhash, and are signed again and written: the call succeeds", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const parts = await partsOf(s);
    // A first part whose status is never seen keeps the round looking at the finalized block.
    let hidden = false;
    s.spy.onSend = (_v, send) => {
      if (offsetOf(send.transaction) !== 0 || hidden) return undefined;
      hidden = true;
      return "hide";
    };
    const { transport } = withBlocks(s, (lastValid) => lastValid + 1n);
    const reports: ProgressReport[] = [];
    // The first blockhash of the writes is declared past at the first look; the open used an earlier one.
    const result = await clientOver(s, transport).solve(
      { bounty: created.bounty, solution: s.solution },
      { onProgress: (r) => reports.push(r) },
    );
    expect(result.mode).toBe("proof");
    const writes = reportsOf(reports, "signed").filter((r) => r.label === "write-proof-upload");
    expect(writes.length, "parts signed again after they expired unsent").toBeGreaterThan(parts);
    expect(reports.some((r) => r.type === "expired")).toBe(true);
  }, 30_000);
});

describe("the sends between two looks", () => {
  it("are at most four, resends included, when many parts are lost together", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const seen = new Set<string>();
    s.spy.onSend = (_v, send) => {
      const offset = offsetOf(send.transaction);
      if (offset === null || offset >= 12 * CHUNK_SEPARATE_PAYER) return undefined;
      if (seen.has(String(offset))) return undefined;
      seen.add(String(offset));
      return "drop";
    };
    const log: ("send" | "look")[] = [];
    const transport: Transport = {
      ...s.spy.transport,
      async sendTransaction(transaction, signature, options) {
        if (offsetOf(transaction) !== null) log.push("send");
        return s.spy.transport.sendTransaction(transaction, signature, options);
      },
      async getSignatureStatuses(signatures, options) {
        log.push("look");
        return s.spy.transport.getSignatureStatuses(signatures, options);
      },
    };
    await clientOver(s, transport).solve({ bounty: created.bounty, solution: s.solution });
    let run = 0;
    let most = 0;
    for (const entry of log) {
      run = entry === "send" ? run + 1 : 0;
      most = Math.max(most, run);
    }
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(4);
  });
});

describe("a signer that returns a transaction without its signature", () => {
  it("is refused with SigningFailedError, and nothing of the round is sent", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const person = first(s.people);
    let asked = 0;
    const wallet = {
      address: person.address,
      async modifyAndSignTransactions(transactions: readonly unknown[]) {
        asked++;
        // The round of the writes comes back as it was given: unsigned.
        if (asked === 2) return transactions;
        const signed = await person.signTransactions(transactions as never);
        return (transactions as { signatures: object }[]).map((t, i) =>
          Object.freeze({ ...t, signatures: { ...t.signatures, ...signed[i] } }),
        );
      },
    };
    await rejectsWith(
      s.world
        .client(wallet as never, {
          transport: s.spy.transport,
          config: { provers: [cachedProver(5).prover] },
        })
        .sudokuBounty.solve({ bounty: created.bounty, solution: s.solution }),
      SigningFailedError,
    );
    expect(sendsOf(s.spy.sends, "write_proof_upload")).toHaveLength(0);
  });
});

describe("a part keeps its transaction id across its signatures", () => {
  it("the second signature of a lost part has the id of the first, and no other part shares it", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const lost = 4 * CHUNK_SEPARATE_PAYER;
    let dropped = false;
    s.spy.onSend = (_v, send) => {
      if (offsetOf(send.transaction) !== lost || dropped) return undefined;
      dropped = true;
      return "drop";
    };
    const reports: ProgressReport[] = [];
    await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { onProgress: (r) => reports.push(r) },
    );
    const signed = reportsOf(reports, "signed").filter((r) => r.label === "write-proof-upload");
    const again = signed.find((r) => r.signing === 2);
    const before = signed.filter((r) => r.txId === again?.txId);
    expect(before.map((r) => r.signing)).toEqual([1, 2]);
    expect(new Set(signed.map((r) => r.txId)).size).toBe(signed.length - 1);
  });
});
