// What `solve` does when a part of an uploaded proof is lost, refused or overtaken by the end of
// the bounty (spec 7.5 "Proofs that are uploaded", 7.2): a part that did not land is the only one
// signed again; each part is signed three times at most; the call stops when the bounty expires
// or fills up; and it ends with a typed error that says what it did to the upload.

import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  InvalidStateError,
  type ProgressReport,
  TransactionFailedError,
  WrongPhaseError,
} from "../../src/index.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import {
  api,
  cachedProver,
  createProofBounty,
  EXPIRY,
  expectWin,
  type ProofSetup,
  proofSetup,
} from "../support/svm/proof.ts";
import {
  CHUNK_SEPARATE_PAYER,
  partsOf,
  programInstructions,
  reportsOf,
  sendsOf,
  uploadAddress,
  uploadLength,
  versionsOf,
  writeOf,
} from "../support/svm/upload.ts";
import { PROGRAM_ID, setClock } from "../support/svm/world.ts";

const first = <T>(items: readonly T[]): T => {
  const item = items[0];
  if (item === undefined) throw new Error("empty");
  return item;
};

const writeOffset = (send: { transaction: Parameters<typeof programInstructions>[0] }) => {
  const [instruction] = programInstructions(send.transaction);
  return instruction?.name === "write_proof_upload" ? writeOf(instruction).offset : null;
};

const signedWrites = (reports: readonly ProgressReport[]) =>
  reportsOf(reports, "signed").filter((r) => r.label === "write-proof-upload");

describe("a part that did not land", () => {
  it("is the only one signed again: one more transaction, for the same bytes, at a higher price; the call succeeds", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const lost = 17 * CHUNK_SEPARATE_PAYER;
    s.spy.onSend = (_v, send) =>
      writeOffset(send) === lost && versionCount(s, lost) === 1 ? "drop" : undefined;
    const reports: ProgressReport[] = [];
    const result = await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { onProgress: (r) => reports.push(r) },
    );
    expect(result.mode).toBe("proof");
    const writes = sendsOf(s.spy.sends, "write_proof_upload").map((v) =>
      writeOf(first(v.instructions)),
    );
    const byOffset = new Map<number, number>();
    for (const { offset } of writes) byOffset.set(offset, (byOffset.get(offset) ?? 0) + 1);
    expect(byOffset.get(lost)).toBe(2);
    for (const [offset, times] of byOffset) {
      if (offset !== lost) expect(times, `offset ${offset}`).toBe(1);
    }
    // The two versions carry the same bytes.
    const same = writes.filter((w) => w.offset === lost);
    expect(Buffer.from(first(same).bytes).equals(Buffer.from(same[1]?.bytes ?? []))).toBe(true);
    // A new version, with the price of the fee rule of 7.2: doubled once.
    const signed = signedWrites(reports).filter((r) => r.signing === 2);
    expect(signed).toHaveLength(1);
    expect(signed[0]?.priceMicroLamports).toBe(2_000n);
    expect(reports.some((r) => r.type === "expired")).toBe(true);
    expectWin(s, created, first(s.people).address);
    await s.ledger.check("paid once");
  });

  it("the lost parts of one round are signed together in the next, and only they: three lost, three more transactions", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const parts = await partsOf(s);
    const lost = new Set([0, 30, parts - 1].map((i) => i * CHUNK_SEPARATE_PAYER));
    s.spy.onSend = (_v, send) => {
      const offset = writeOffset(send);
      return offset !== null && lost.has(offset) && !seenTwice(s, offset) ? "drop" : undefined;
    };
    const reports: ProgressReport[] = [];
    await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { onProgress: (r) => reports.push(r) },
    );
    const writes = sendsOf(s.spy.sends, "write_proof_upload");
    expect(writes).toHaveLength(parts + 3);
    const again = signedWrites(reports).filter((r) => r.signing === 2);
    expect(again).toHaveLength(3);
    expect(new Set(again.map((r) => r.blockhash)).size, "one blockhash for the second round").toBe(
      1,
    );
    const uploaded = reportsOf(reports, "uploaded").map((r) => r.written);
    expect(uploaded).toEqual([0, parts - 3, parts]);
  });

  it("a part that landed but whose status was never seen is not signed again: the read of the upload shows it", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const parts = await partsOf(s);
    const hidden = 5 * CHUNK_SEPARATE_PAYER;
    s.spy.onSend = (_v, send) => (writeOffset(send) === hidden ? "hide" : undefined);
    await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    const writes = sendsOf(s.spy.sends, "write_proof_upload");
    expect(writes).toHaveLength(parts);
    expectWin(s, created, first(s.people).address);
  });

  it("a write that fails ends the round: nothing more is sent, and a failure the upload does not explain is the call's own", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    const upload = await uploadAddress(created.bounty, solver);
    // The upload names another bounty from now on: its address is no longer the PDA of (bounty,
    // signer), so the program refuses every write, and the upload keeps its length.
    s.spy.onSend = (_v, send) => {
      if (writeOffset(send) !== 8 * CHUNK_SEPARATE_PAYER) return undefined;
      const data = Uint8Array.from(s.world.dataOf(upload));
      data.fill(7, 4, 36);
      s.world.setRaw(upload, PROGRAM_ID, data, 0n);
      return undefined;
    };
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      TransactionFailedError,
    );
    // InvalidSeeds is the runtime's own error (spec 15.10), not a code of the program.
    expect(e.failure?.summary).toContain("InvalidSeeds");
    expect(e.stage).toBe("execution");
    // Three groups of four went out; once one failed nothing more was sent.
    const writes = sendsOf(s.spy.sends, "write_proof_upload").length;
    expect(writes).toBeGreaterThanOrEqual(9);
    expect(writes).toBeLessThanOrEqual(12);
    // The attempt to close it fails for the same reason, and the call still ends with its own error.
    expect(s.world.exists(upload)).toBe(true);
  });

  it("the upload is gone while the writes are sent: the failed writes end the round, and the answer is upload-changed, not the failure", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const upload = await uploadAddress(created.bounty, first(s.people).address);
    s.spy.onSend = (_v, send) => {
      if (writeOffset(send) === 8 * CHUNK_SEPARATE_PAYER) s.world.remove(upload);
      return undefined;
    };
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      InvalidStateError,
    );
    expect(e.reason).toBe("upload-changed");
    expect(sendsOf(s.spy.sends, "write_proof_upload").length).toBeLessThanOrEqual(12);
  });
});

/** How many versions of the part at `offset` have been sent, the one being sent included. */
function versionCount(s: ProofSetup, offset: number): number {
  return sendsOf(s.spy.sends, "write_proof_upload").filter(
    ({ instructions }) => writeOf(first(instructions)).offset === offset,
  ).length;
}

/** Whether the part at `offset` has been sent before (the hook runs at the first send of a version). */
function seenTwice(s: ProofSetup, offset: number): boolean {
  return (
    sendsOf(s.spy.sends, "write_proof_upload").filter(
      ({ instructions }) => writeOf(first(instructions)).offset === offset,
    ).length > 1
  );
}

describe("three signatures for a part", () => {
  it("a part that never lands is signed three times with prices 1,000, 2,000 and 4,000, then the call ends with upload-incomplete and closes the upload", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    const upload = await uploadAddress(created.bounty, solver);
    const lost = 40 * CHUNK_SEPARATE_PAYER;
    s.spy.onSend = (_v, send) => (writeOffset(send) === lost ? "drop" : undefined);
    const reports: ProgressReport[] = [];
    const e = await rejectsWith(
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        { onProgress: (r) => reports.push(r) },
      ),
      InvalidStateError,
    );
    expect(e.reason).toBe("upload-incomplete");
    const writes = sendsOf(s.spy.sends, "write_proof_upload").filter(
      ({ instructions }) => writeOf(first(instructions)).offset === lost,
    );
    expect(writes).toHaveLength(3);
    const ours = signedWrites(reports).filter((r) => r.signing >= 1);
    const prices = ours
      .filter((r) => writes.some((w) => w.send.signature === r.signature))
      .map((r) => r.priceMicroLamports);
    expect(prices).toEqual([1_000n, 2_000n, 4_000n]);
    // No win, and no submission can land: the upload is closed, the deposit is back.
    expect(s.world.exists(upload)).toBe(false);
    const names = versionsOf(s.spy.sends).map((v) => v.instructions.map((i) => i.name));
    expect(names.at(-1)).toEqual(["close_proof_upload"]);
    expect(names.some((n) => n[0] === "submit_uploaded_proof_sol")).toBe(false);
    expect(reports.at(-1)).toMatchObject({ type: "outcome", outcome: "failed" });
    await s.ledger.check("nothing was paid");
  });

  it("the count is per part: a part lost twice and another lost once do not add up, and both land on their last try", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const parts = await partsOf(s);
    const a = 3 * CHUNK_SEPARATE_PAYER;
    const b = 4 * CHUNK_SEPARATE_PAYER;
    s.spy.onSend = (_v, send) => {
      const offset = writeOffset(send);
      const sent = sendsOf(s.spy.sends, "write_proof_upload").filter(
        ({ instructions }) => writeOf(first(instructions)).offset === offset,
      ).length;
      if (offset === a && sent <= 2) return "drop";
      if (offset === b && sent <= 1) return "drop";
      return undefined;
    };
    const result = await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    expect(result.mode).toBe("proof");
    expect(sendsOf(s.spy.sends, "write_proof_upload")).toHaveLength(parts + 2 + 1);
  });
});

describe("the bounty ends while the proof is written", () => {
  it("it fills up: the part that was lost is not signed again, the call ends with bounty-full and the upload is closed", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 2 });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    const lost = 9 * CHUNK_SEPARATE_PAYER;
    s.spy.onSend = async (_v, send) => {
      if (writeOffset(send) !== lost) return undefined;
      // Someone else's proof wins the only prize while this round is in flight.
      await winWithUpload(s, 1, created.bounty);
      return "drop";
    };
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      InvalidStateError,
    );
    expect(e.reason).toBe("bounty-full");
    expect(e.programError).toBe("BountyFull");
    const writes = sendsOf(s.spy.sends, "write_proof_upload").filter(
      ({ instructions }) => writeOf(first(instructions)).offset === lost,
    );
    expect(writes, "no second version of the lost part").toHaveLength(1);
    expect(s.world.exists(await uploadAddress(created.bounty, solver))).toBe(false);
    expect(
      versionsOf(s.spy.sends)
        .at(-1)
        ?.instructions.map((i) => i.name),
    ).toEqual(["close_proof_upload"]);
  });

  it("it expires: nothing more is written, the call ends with BountyExpired and the upload is closed", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    const lost = 9 * CHUNK_SEPARATE_PAYER;
    s.spy.onSend = (_v, send) => {
      if (writeOffset(send) !== lost) return undefined;
      setClock(s.world.svm, s.world.svm.getClock().slot + 5n, BigInt(EXPIRY) + 5n);
      return "drop";
    };
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      WrongPhaseError,
    );
    expect(e.programError).toBe("BountyExpired");
    expect(
      sendsOf(s.spy.sends, "write_proof_upload").filter(
        ({ instructions }) => writeOf(first(instructions)).offset === lost,
      ),
    ).toHaveLength(1);
    expect(s.world.exists(await uploadAddress(created.bounty, solver))).toBe(false);
    await s.ledger.check("nothing was paid, and the deposit came back");
  });

  it("it was won from another device while the parts were written: the call succeeds, names no signature of the win, and closes the upload", async () => {
    const s = await proofSetup({ scheme: 5, winners: 2, solvers: 1 });
    const created = await createProofBounty(s, { winners: 2 });
    const solver = first(s.people).address;
    const lost = 9 * CHUNK_SEPARATE_PAYER;
    s.spy.onSend = async (_v, send) => {
      if (writeOffset(send) !== lost) return undefined;
      await winWithUpload(s, 0, created.bounty);
      return "drop";
    };
    const result = await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    if (result.mode !== "proof") throw new Error("expected proof mode");
    expect(result.alreadyWon).toBe(true);
    expect(result.signature).toBeNull();
    expect(s.world.exists(await uploadAddress(created.bounty, solver))).toBe(false);
    expectWin(s, created, solver);
    await s.ledger.check("paid once");
  });
});

describe("another client of the wallet changes the upload", () => {
  it("one that closes it while the parts are written: upload-changed, and nothing more is written", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    const upload = await uploadAddress(created.bounty, solver);
    s.spy.onSend = (_v, send) => {
      if (writeOffset(send) !== 9 * CHUNK_SEPARATE_PAYER) return undefined;
      s.world.remove(upload);
      return "drop";
    };
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      InvalidStateError,
    );
    expect(e.reason).toBe("upload-changed");
    expect(uploadLength(s, upload)).toBeNull();
  });

  it("one that cuts it to another length: upload-changed", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    const upload = await uploadAddress(created.bounty, solver);
    s.spy.onSend = (_v, send) => {
      if (writeOffset(send) !== 9 * CHUNK_SEPARATE_PAYER) return undefined;
      const data = s.world.dataOf(upload);
      s.world.setRaw(upload, PROGRAM_ID, data.slice(0, data.length - 100));
      return "drop";
    };
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      InvalidStateError,
    );
    expect(e.reason).toBe("upload-changed");
    // The other client may still be using it: this call does not close it (spec 7.5), and
    // `recoverRent` can.
    expect(s.world.exists(upload)).toBe(true);
    expect(sendsOf(s.spy.sends, "close_proof_upload")).toHaveLength(0);
  });
});

/**
 * Person `index` wins the bounty with a proof of their own, from another client: the whole of a
 * `solve` runs inside a send of the call under test, straight on the chain.
 */
async function winWithUpload(s: ProofSetup, index: number, bounty: Address) {
  const person = s.people[index];
  if (person === undefined) throw new Error("no such person");
  const client = s.world.client(person, { config: { provers: [cachedProver(5).prover] } });
  await client.sudokuBounty.solve({ bounty, solution: s.solution });
}
