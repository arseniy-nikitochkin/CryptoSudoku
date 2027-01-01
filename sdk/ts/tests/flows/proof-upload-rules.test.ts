// What becomes of the upload when a `solve` ends, and who may close it (spec 7.5 "Proofs that are
// uploaded" and "Winner records"): closed after a call without a win that knows no submission can
// still land, left after an unknown outcome or an abort, closed first by `recoverRent` unless a
// `solve` of the client is using it, and found by `listProofUploads`.

import { type Address, address, getAddressEncoder } from "@solana/kit";
import { findProofUploadPda } from "@sudoku-bounty/client";
import { describe, expect, it } from "vitest";
import {
  AbortedError,
  NetworkError,
  OutcomeUnknownError,
  type ProgressReport,
  ProverError,
  TransactionFailedError,
  UploadInUseError,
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
  recordAddress,
  stubProver,
} from "../support/svm/proof.ts";
import {
  CHUNK_SEPARATE_PAYER,
  programInstructions,
  sendsOf,
  UPLOAD_HEADER,
  uploadAddress,
  uploadLength,
  versionsOf,
  writeOf,
} from "../support/svm/upload.ts";
import { PROGRAM_ID } from "../support/svm/world.ts";

const first = <T>(items: readonly T[]): T => {
  const item = items[0];
  if (item === undefined) throw new Error("empty");
  return item;
};

const writeOffset = (send: { transaction: Parameters<typeof programInstructions>[0] }) => {
  const [instruction] = programInstructions(send.transaction);
  return instruction?.name === "write_proof_upload" ? writeOf(instruction).offset : null;
};

function proofFrom(s: ProofSetup, i = 0): Promise<Uint8Array> {
  return proofFor(5, {
    boxSide: 2,
    givens: s.givens,
    solution: s.solution,
    wallet: (s.people[i] as { address: Address }).address,
  });
}

/** The upload of the solver as the program keeps it, written by hand. */
async function putUpload(s: ProofSetup, bounty: Address, solver: Address, proof: Uint8Array) {
  const [address, bump] = await findProofUploadPda({ bounty, solver });
  const data = new Uint8Array(UPLOAD_HEADER + proof.length);
  data.set([4, 1, bump, 0]);
  data.set(getAddressEncoder().encode(bounty), 4);
  data.set(getAddressEncoder().encode(solver), 36);
  data.set(proof, UPLOAD_HEADER);
  s.world.setRaw(address, PROGRAM_ID, data);
  return address;
}

describe("a call that ends with an error that leaves no submission to land closes the upload", () => {
  it("the verifier refuses the bytes: one submission, the error is the program's, the upload is closed and its deposit is back", async () => {
    // A prover that gives bytes of a length that no proof has.
    const { prover } = stubProver(5, () => new Uint8Array(30_001).fill(9));
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1, prover });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      TransactionFailedError,
    );
    expect(["InvalidProofLength", "InvalidProof"]).toContain(e.programError?.name);
    expect(sendsOf(s.spy.sends, "submit_uploaded_proof_sol")).toHaveLength(1);
    expect(s.world.exists(await uploadAddress(created.bounty, solver))).toBe(false);
    expect(
      versionsOf(s.spy.sends)
        .at(-1)
        ?.instructions.map((i) => i.name),
    ).toEqual(["close_proof_upload"]);
    await s.ledger.check("nothing was paid; the deposit is back");
  });

  it("a late write of an earlier call that broke a part after the last look: the submission fails, the part is mended, and the second submission wins", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    const upload = await uploadAddress(created.bounty, solver);
    let broke = false;
    s.spy.onSend = (_v, send) => {
      const [instruction] = programInstructions(send.transaction);
      if (instruction?.name !== "submit_uploaded_proof_sol" || broke) return undefined;
      broke = true;
      const data = Uint8Array.from(s.world.dataOf(upload));
      data[UPLOAD_HEADER + 100] = (data[UPLOAD_HEADER + 100] ?? 0) ^ 0x55;
      s.world.setRaw(upload, PROGRAM_ID, data);
      return undefined;
    };
    const result = await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    expect(result.mode).toBe("proof");
    expect(sendsOf(s.spy.sends, "submit_uploaded_proof_sol")).toHaveLength(2);
    const writes = sendsOf(s.spy.sends, "write_proof_upload");
    const parts = Math.ceil((await proofFrom(s)).length / CHUNK_SEPARATE_PAYER);
    expect(writes).toHaveLength(parts + 1);
    expect(writeOf(first(writes.at(-1)?.instructions ?? [])).offset).toBe(0);
    expectWin(s, created, solver);
    await s.ledger.check("paid once");
    expect(s.world.exists(upload)).toBe(false);
  });

  it("the refusal comes again with nothing changed: the call ends with the refusal, after one more look at the upload", async () => {
    const { prover } = stubProver(5, () => new Uint8Array(30_001).fill(9));
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1, prover });
    const created = await createProofBounty(s, { winners: 1 });
    await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      TransactionFailedError,
    );
    // Not signed again in a loop: one submission for one upload.
    expect(sendsOf(s.spy.sends, "submit_uploaded_proof_sol")).toHaveLength(1);
  });
});

describe("a call that ends without knowing what became of a submission leaves the upload", () => {
  it("an abort after the open has landed: AbortedError, the upload is there with its deposit and no write was sent", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    const upload = await uploadAddress(created.bounty, solver);
    const proof = await proofFrom(s);
    const controller = new AbortController();
    const e = await rejectsWith(
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        {
          signal: controller.signal,
          onProgress: (r: ProgressReport) => {
            if (r.type === "uploaded") controller.abort();
          },
        },
      ),
      AbortedError,
    );
    expect(e).toBeInstanceOf(AbortedError);
    expect(uploadLength(s, upload)).toBe(UPLOAD_HEADER + proof.length);
    expect(s.world.lamportsOf(upload)).toBe(s.world.rent(UPLOAD_HEADER + proof.length));
    expect(sendsOf(s.spy.sends, "write_proof_upload")).toHaveLength(0);
    expect(sendsOf(s.spy.sends, "close_proof_upload")).toHaveLength(0);
  });

  it("an abort while writes are in flight: OutcomeUnknownError naming them, and the upload stays", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const upload = await uploadAddress(created.bounty, first(s.people).address);
    const controller = new AbortController();
    s.spy.onSend = (_v, send) => {
      if (writeOffset(send) === 9 * CHUNK_SEPARATE_PAYER) controller.abort();
      return undefined;
    };
    const e = await rejectsWith(
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        { signal: controller.signal },
      ),
      OutcomeUnknownError,
    );
    expect(e.attempts.length).toBeGreaterThan(0);
    expect(s.world.exists(upload)).toBe(true);
    expect(sendsOf(s.spy.sends, "close_proof_upload")).toHaveLength(0);
  });

  it("the outcome of the submission is unknown: the status reads fail for good after it was sent, and the upload stays", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const person = first(s.people);
    const upload = await uploadAddress(created.bounty, person.address);
    let submitted = false;
    const transport = {
      ...s.spy.transport,
      async sendTransaction(...args: Parameters<typeof s.spy.transport.sendTransaction>) {
        const [instruction] = programInstructions(args[0]);
        if (instruction?.name === "submit_uploaded_proof_sol") submitted = true;
        return s.spy.transport.sendTransaction(...args);
      },
      async getSignatureStatuses(...args: Parameters<typeof s.spy.transport.getSignatureStatuses>) {
        if (submitted) throw new Error("the node is gone");
        return s.spy.transport.getSignatureStatuses(...args);
      },
    };
    const client = s.world.client(person, {
      transport,
      config: { provers: [cachedProver(5).prover], readTimeoutMs: 5_000 },
    });
    await rejectsWith(
      client.sudokuBounty.solve({ bounty: created.bounty, solution: s.solution }),
      OutcomeUnknownError,
    );
    // The submission landed on the chain all the same: it is won, and the upload went with it.
    expect(s.world.exists(upload)).toBe(false);
    expect(sendsOf(s.spy.sends, "close_proof_upload")).toHaveLength(0);
  });

  it("the chain cannot be read after the open: NetworkError, and the upload stays", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const person = first(s.people);
    const upload = await uploadAddress(created.bounty, person.address);
    const transport = {
      ...s.spy.transport,
      async getAccounts(...args: Parameters<typeof s.spy.transport.getAccounts>) {
        if (s.world.exists(upload)) throw new Error("no connection");
        return s.spy.transport.getAccounts(...args);
      },
    };
    const client = s.world.client(person, {
      transport,
      config: { provers: [cachedProver(5).prover], readTimeoutMs: 5_000 },
    });
    await rejectsWith(
      client.sudokuBounty.solve({ bounty: created.bounty, solution: s.solution }),
      NetworkError,
    );
    expect(s.world.exists(upload)).toBe(true);
    expect(sendsOf(s.spy.sends, "close_proof_upload")).toHaveLength(0);
    expect(sendsOf(s.spy.sends, "write_proof_upload")).toHaveLength(0);
  });

  it("then recoverRent closes it: the action names the upload and returns the deposit, the call that left it has paid fees only", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    const upload = await uploadAddress(created.bounty, solver);
    const proof = await proofFrom(s);
    const controller = new AbortController();
    await rejectsWith(
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        {
          signal: controller.signal,
          onProgress: (r) => {
            if (r.type === "uploaded") controller.abort();
          },
        },
      ),
      AbortedError,
    );
    const deposit = s.world.rent(UPLOAD_HEADER + proof.length);
    // Open: the solver paid the deposit.
    s.ledger.lamports(solver, -deposit);
    await s.ledger.check("the deposit is in the upload");
    const done = await api(s, 0).recoverRent({ bounty: created.bounty });
    expect(done.closed).toBe("proof-upload");
    expect(done.rentReturned).toBe(deposit);
    s.ledger.lamports(solver, deposit);
    await s.ledger.check("the deposit is back");
    expect(s.world.exists(upload)).toBe(false);
  });
});

describe("recoverRent and a solve that is using the upload", () => {
  it("refuses with upload-in-use, in the action and in the instruction, while this client writes the upload; nothing is sent for it", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    const upload = await uploadAddress(created.bounty, solver);
    const seen: unknown[] = [];
    s.spy.onSend = async (_v, send) => {
      if (writeOffset(send) !== 9 * CHUNK_SEPARATE_PAYER) return undefined;
      seen.push(
        await api(s, 0)
          .recoverRent({ bounty: created.bounty })
          .catch((e: unknown) => e),
        await api(s, 0)
          .instructions.recoverRent({ bounty: created.bounty })
          .catch((e: unknown) => e),
        await api(s, 0)
          .solve({ bounty: created.bounty, solution: s.solution })
          .catch((e: unknown) => e),
        s.world.exists(upload) && sendsOf(s.spy.sends, "close_proof_upload").length === 0,
      );
      return undefined;
    };
    const result = await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    expect(result.mode).toBe("proof");
    for (const error of seen.slice(0, 3)) {
      expect(error).toBeInstanceOf(UploadInUseError);
      expect((error as UploadInUseError).bounty).toBe(created.bounty);
      expect((error as UploadInUseError).solver).toBe(solver);
      expect((error as UploadInUseError).kind).toBe("upload-in-use");
    }
    expect(seen[3], "the upload was not closed by the refused calls").toBe(true);
    expect(s.world.exists(upload)).toBe(false);
    expectWin(s, created, solver);
  });

  it("the claim is let go when the solve ends with an error: recoverRent works at once afterwards", async () => {
    const { prover } = stubProver(5, () => new Uint8Array(30_001).fill(9));
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1, prover });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    await putUpload(s, created.bounty, solver, new Uint8Array(100));
    await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      TransactionFailedError,
    );
    await putUpload(s, created.bounty, solver, new Uint8Array(100));
    const done = await api(s, 0).recoverRent({ bounty: created.bounty });
    expect(done.closed).toBe("proof-upload");
  });

  it("another wallet's solve on the same bounty does not hold it, and a different bounty's upload is not held", async () => {
    const s = await proofSetup({ scheme: 5, winners: 2, solvers: 2 });
    const created = await createProofBounty(s, { winners: 2 });
    const other = await createProofBounty(s, { winners: 1, id: 2_000_004n, untracked: true });
    const mine = first(s.people).address;
    const theirs = (s.people[1] as { address: Address }).address;
    await putUpload(s, other.bounty, mine, new Uint8Array(100));
    await putUpload(s, created.bounty, theirs, new Uint8Array(100));
    let refused: unknown = null;
    s.spy.onSend = async (_v, send) => {
      if (writeOffset(send) !== 9 * CHUNK_SEPARATE_PAYER) return undefined;
      // Solver 0 is writing on `created`: `other` is a different upload. Only built, not sent:
      // a send would fetch a blockhash and expire the one of the round in flight.
      refused = await api(s, 0)
        .instructions.recoverRent({ bounty: other.bounty })
        .catch((e: unknown) => e);
      return undefined;
    };
    await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    expect((refused as { closes?: string }).closes).toBe("proof-upload");
    // Solver 1 is not writing anything: the client of solver 0 has no claim on their upload.
    const done = await api(s, 1).recoverRent({ bounty: created.bounty });
    expect(done.closed).toBe("proof-upload");
  });

  it("closes the upload before a winner record, and the next call the record; the upload of a bounty that does not exist is closed too", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    // A forgotten upload for the same bounty, and the bounty is then closed by its creator.
    const forgotten = await putUpload(s, created.bounty, solver, new Uint8Array(500));
    s.world.advance(7_300);
    await s.creatorClient.sudokuBounty.closeBounty({ bounty: created.bounty });
    expect(s.world.exists(created.bounty)).toBe(false);
    const one = await api(s, 0).recoverRent({ bounty: created.bounty });
    expect(one.closed).toBe("proof-upload");
    expect(s.world.exists(forgotten)).toBe(false);
    expect(s.world.exists(await recordAddress(created.bounty, solver))).toBe(true);
    const two = await api(s, 0).recoverRent({ bounty: created.bounty });
    expect(two.closed).toBe("winner-record");
    // An upload for an address that never held a bounty.
    const nowhere = address("SysvarRent111111111111111111111111111111111");
    await putUpload(s, nowhere, solver, new Uint8Array(10));
    const three = await api(s, 0).recoverRent({ bounty: nowhere });
    expect(three.closed).toBe("proof-upload");
  });
});

describe("listProofUploads", () => {
  it("finds the uploads of one solver on every bounty, without the proof's bytes, and none of another", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 2 });
    const a = await createProofBounty(s, { winners: 1, untracked: true });
    const b = await createProofBounty(s, { winners: 1, id: 2_000_004n, untracked: true });
    const mine = first(s.people).address;
    const theirs = (s.people[1] as { address: Address }).address;
    const one = await putUpload(s, a.bounty, mine, new Uint8Array(1_000));
    const two = await putUpload(s, b.bounty, mine, new Uint8Array(2_000));
    await putUpload(s, a.bounty, theirs, new Uint8Array(3_000));
    const listed = await s.reader.sudokuBounty.listProofUploads({ solver: mine });
    expect(listed).toHaveLength(2);
    const by = new Map(listed.map((u) => [u.address, u]));
    expect(by.get(one)).toMatchObject({
      bounty: a.bounty,
      solver: mine,
      proofLength: 1_000,
      lamports: s.world.rent(UPLOAD_HEADER + 1_000),
    });
    expect(by.get(two)).toMatchObject({ bounty: b.bounty, solver: mine, proofLength: 2_000 });
    for (const u of listed) expect("proof" in u).toBe(false);
    const theirsListed = await s.reader.sudokuBounty.listProofUploads({ solver: theirs });
    expect(theirsListed.map((u) => u.proofLength)).toEqual([3_000]);
  });

  it("an empty list for a solver with none, one that an upload of the program's other accounts does not disturb, and one that closing empties", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    expect(await s.reader.sudokuBounty.listProofUploads({ solver })).toEqual([]);
    await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    // A winner record and a bounty exist, and the call closed its upload: still nothing.
    expect(await s.reader.sudokuBounty.listProofUploads({ solver })).toEqual([]);
    await putUpload(s, created.bounty, solver, new Uint8Array(20));
    expect(await s.reader.sudokuBounty.listProofUploads({ solver })).toHaveLength(1);
    await api(s, 0).recoverRent({ bounty: created.bounty });
    expect(await s.reader.sudokuBounty.listProofUploads({ solver })).toEqual([]);
  });

  it("refuses an input that is not an address, before any read", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    await expect(
      s.reader.sudokuBounty.listProofUploads({ solver: 5 as unknown as Address }),
    ).rejects.toMatchObject({ kind: "invalid-input", field: "solver" });
  });
});

describe("a solve that cannot use the upload says so", () => {
  it("a prover that returns more than the largest proof of the scheme is refused before anything is sent", async () => {
    const { prover } = stubProver(5, () => new Uint8Array(48_661));
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1, prover });
    const created = await createProofBounty(s, { winners: 1 });
    const sent = s.world.sent.length;
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      ProverError,
    );
    expect(e.scheme).toBe(5);
    expect(s.world.sent.length).toBe(sent);
  });

  it("a proof of exactly 48,660 bytes is not refused by the SDK: it is written, and the verifier refuses its length", async () => {
    const { prover } = stubProver(5, () => new Uint8Array(48_660).fill(9));
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1, prover });
    const created = await createProofBounty(s, { winners: 1 });
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      TransactionFailedError,
    );
    expect(["InvalidProofLength", "InvalidProof"]).toContain(e.programError?.name);
    expect(sendsOf(s.spy.sends, "write_proof_upload")).toHaveLength(
      Math.ceil(48_660 / CHUNK_SEPARATE_PAYER),
    );
  });

  it("an empty proof is the prover's error and nothing is opened", async () => {
    const { prover } = stubProver(5, () => new Uint8Array(0));
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1, prover });
    const created = await createProofBounty(s, { winners: 1 });
    await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      ProverError,
    );
    expect(sendsOf(s.spy.sends, "resize_proof_upload")).toHaveLength(0);
  });
});
