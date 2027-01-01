// A proof that is uploaded, end to end on LiteSVM with the build that holds scheme 5 (spec 7.5
// "Proofs that are uploaded", 15.10 "Proof upload", 15.17): `solve` opens the upload, writes the
// parts, submits from the upload and closes it in the same transaction. The real STARK prover makes
// the proof, and the program verifies it.

import { type Address, getAddressEncoder } from "@solana/kit";
import { findProofUploadPda } from "@sudoku-bounty/client";
import { describe, expect, it } from "vitest";
import type { ProgressReport } from "../../src/index.ts";
import { ASSET_KINDS } from "../support/svm/assets.ts";
import {
  api,
  cachedProver,
  createProofBounty,
  expectWin,
  hex,
  type ProofSetup,
  proofFor,
  proofSetup,
  recordAddress,
} from "../support/svm/proof.ts";
import {
  CHUNK,
  CHUNK_SEPARATE_PAYER,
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

type ProgressReportsLike = ProgressReport[];

const first = <T>(items: readonly T[]): T => {
  const item = items[0];
  if (item === undefined) throw new Error("empty");
  return item;
};

/** The proof the real prover makes for solver 0 of the setup (cached: the same bytes the call sends). */
function proofOf(s: ProofSetup, i = 0): Promise<Uint8Array> {
  return proofFor(5, {
    boxSide: 2,
    givens: s.givens,
    solution: s.solution,
    wallet: (s.people[i] as { address: Address }).address,
  });
}

describe("solve, scheme 5, SOL: open, write, submit", () => {
  it("pays the prize, returns the upload's rent and leaves no upload; the chain holds exactly what the spec says at each step", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const solver = first(s.people).address;
    const upload = await uploadAddress(created.bounty, solver);
    const proof = await proofOf(s);
    const reports: ProgressReportsLike = [];
    // At the moment of the submission the upload holds the whole proof and its deposit.
    let atSubmit: { data: Uint8Array; lamports: bigint } | null = null;
    s.spy.onSend = (_v, send) => {
      const names = programInstructions(send.transaction).map((i) => i.name);
      if (names[0] === "submit_uploaded_proof_sol") {
        atSubmit = { data: s.world.dataOf(upload), lamports: s.world.lamportsOf(upload) };
      }
      return undefined;
    };
    const result = await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      {
        onProgress: (r) => {
          reports.push(r);
          s.spy.progress(r);
        },
      },
    );
    if (result.mode !== "proof") throw new Error("expected proof mode");
    expect(result.scheme).toBe(5);
    expect(result.proofBytes).toBe(proof.length);
    expect(result.alreadyWon).toBe(false);
    expectWin(s, created, solver);
    await s.ledger.check("paid, the upload's rent back");
    expect(s.world.exists(upload), "the upload is closed with the submission").toBe(false);
    expect(s.world.exists(await recordAddress(created.bounty, solver))).toBe(true);

    const held = atSubmit as { data: Uint8Array; lamports: bigint } | null;
    if (held === null) throw new Error("no submission was sent");
    expect(held.data.length).toBe(UPLOAD_HEADER + proof.length);
    expect(held.data[0]).toBe(4);
    expect(hex(held.data.subarray(UPLOAD_HEADER))).toBe(hex(proof));
    expect(held.lamports).toBe(s.world.rent(UPLOAD_HEADER + proof.length));
  });

  it("sends one transaction that opens, then one per part of the proof, then one that submits and closes, in that order", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const proof = await proofOf(s);
    await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    const versions = versionsOf(s.spy.sends);
    const names = versions.map((v) => v.instructions.map((i) => i.name));
    const parts = Math.ceil(proof.length / CHUNK_SEPARATE_PAYER);
    const resizes = Math.ceil((UPLOAD_HEADER + proof.length) / 10_240);
    expect(resizes).toBe(5);
    expect(names).toHaveLength(parts + 2);
    expect(names[0]).toEqual(new Array(resizes).fill("resize_proof_upload"));
    expect(names.slice(1, -1).every((n) => n.length === 1 && n[0] === "write_proof_upload")).toBe(
      true,
    );
    expect(names.at(-1)).toEqual(["submit_uploaded_proof_sol", "close_proof_upload"]);
    // Every resize names the length of the proof, not of the account.
    for (const instruction of first(versions).instructions) {
      expect(resizeLength(instruction)).toBe(proof.length);
    }
  });

  it("the parts tile the proof: each at a multiple of 871 (a separate fee payer), none longer, the last the rest; the bytes are the proof's", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const proof = await proofOf(s);
    await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    const writes = sendsOf(s.spy.sends, "write_proof_upload").map((v) =>
      writeOf(first(v.instructions)),
    );
    const rebuilt = new Uint8Array(proof.length);
    const seen = new Set<number>();
    for (const { offset, bytes } of writes) {
      expect(offset % CHUNK_SEPARATE_PAYER).toBe(0);
      expect(bytes.length).toBeLessThanOrEqual(CHUNK_SEPARATE_PAYER);
      expect(seen.has(offset), `offset ${offset} once`).toBe(false);
      seen.add(offset);
      rebuilt.set(bytes, offset);
    }
    expect(writes.at(-1)?.bytes.length).toBe(
      proof.length - CHUNK_SEPARATE_PAYER * (writes.length - 1),
    );
    expect(hex(rebuilt)).toBe(hex(proof));
  });

  it("no transaction is over the 1,232 bytes of the network, and the largest write is within 871 bytes of proof", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    const sizes = s.world.sent.map((t) => t.size);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(1_232);
    // A full part with a separate fee payer is the largest transaction of the call: a shorter chunk
    // would waste the room (spec 15.17: 871 bytes).
    const fullParts = s.world.sent.filter((t) => t.size > 1_100);
    expect(fullParts.length).toBeGreaterThan(40);
  });

  it("a wallet that pays its own fees writes 967 bytes a part, the figure of 15.17 for one signature", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const proof = await proofOf(s);
    const person = first(s.people);
    const own = s.world.client(person, {
      selfPay: true,
      transport: s.spy.transport,
      config: { provers: [cachedProver(5).prover] },
    });
    await own.sudokuBounty.solve({ bounty: created.bounty, solution: s.solution });
    const writes = sendsOf(s.spy.sends, "write_proof_upload").map((v) =>
      writeOf(first(v.instructions)),
    );
    expect(writes).toHaveLength(Math.ceil(proof.length / CHUNK));
    for (const { offset } of writes) expect(offset % CHUNK).toBe(0);
    expect(Math.max(...writes.map((w) => w.bytes.length))).toBe(CHUNK);
    expect(Math.max(...s.world.sent.map((t) => t.size))).toBeLessThanOrEqual(1_232);
    expect(s.world.exists(await uploadAddress(created.bounty, person.address))).toBe(false);
  });

  it("the writes are sent at the price floor of 7.2, 1,000 micro-lamports a unit, and every transaction has one signature per signer", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const reports: ProgressReportsLike = [];
    await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { onProgress: (r) => reports.push(r) },
    );
    const writes = reportsOf(reports, "signed").filter((r) => r.label === "write-proof-upload");
    expect(writes.length).toBeGreaterThan(40);
    for (const r of writes) {
      expect(r.signing).toBe(1);
      expect(r.priceMicroLamports).toBe(1_000n);
      expect(r.feePayer).toBe(s.world.relayer.address);
    }
    expect(new Set(writes.map((r) => r.blockhash)).size, "one blockhash for the round").toBe(1);
    expect(new Set(writes.map((r) => r.txId)).size).toBe(writes.length);
  });

  it("the progress says how many parts are written: 0 of N before the first round, N of N at the end, in the order of the call", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const proof = await proofOf(s);
    const reports: ProgressReportsLike = [];
    await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { onProgress: (r) => reports.push(r) },
    );
    const parts = Math.ceil(proof.length / CHUNK_SEPARATE_PAYER);
    const uploaded = reportsOf(reports, "uploaded");
    expect(uploaded.map((r) => [r.written, r.parts])).toEqual([
      [0, parts],
      [parts, parts],
    ]);
    expect(uploaded.every((r) => r.action === "solve")).toBe(true);
    const types = reports.map((r) => r.type);
    const at = (type: string, label?: string) =>
      reports.findIndex(
        (r) => r.type === type && (label === undefined || ("label" in r && r.label === label)),
      );
    expect(at("proving")).toBeLessThan(at("proved"));
    expect(at("proved")).toBeLessThan(at("signed", "open-proof-upload"));
    expect(at("signed", "open-proof-upload")).toBeLessThan(at("uploaded"));
    expect(at("uploaded")).toBeLessThan(at("signed", "write-proof-upload"));
    expect(types.lastIndexOf("uploaded")).toBeLessThan(at("signed", "submit-proof"));
    expect(reports.at(-1)).toMatchObject({ type: "outcome", action: "solve", outcome: "landed" });
    // The reports carry the proof's size and not its bytes.
    expect(
      JSON.stringify(reports, (_, v) => (typeof v === "bigint" ? String(v) : v)),
    ).not.toContain(hex(proof.subarray(0, 32)));
  });

  it("the solution's bytes appear in no transaction and no report", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const reports: ProgressReportsLike = [];
    await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { onProgress: (r) => reports.push(r) },
    );
    const text = JSON.stringify(reports, (_, v) => (typeof v === "bigint" ? String(v) : v));
    expect(text).not.toContain(JSON.stringify(Array.from(s.solution)));
    for (const { send } of versionsOf(s.spy.sends)) {
      expect(hex(new Uint8Array(send.transaction.messageBytes))).not.toContain(hex(s.solution));
    }
  });
});

describe("solve, scheme 5, tokens", () => {
  for (const kind of ASSET_KINDS.filter((k) => k !== "sol")) {
    it(`${kind}: the ATA is created in the submitting transaction, the prize and the rent arrive, the upload is gone`, async () => {
      const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1, kind });
      const created = await createProofBounty(s, { winners: 1 });
      const solver = first(s.people).address;
      const result = await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
      expect(result.mode).toBe("proof");
      expectWin(s, created, solver);
      await s.ledger.check("paid");
      expect(s.world.exists(await uploadAddress(created.bounty, solver))).toBe(false);
      const last = first(versionsOf(s.spy.sends).slice(-1));
      expect(last.instructions.map((i) => i.name)).toEqual([
        "submit_uploaded_proof_token",
        "close_proof_upload",
      ]);
    });
  }
});

describe("the upload is reused", () => {
  it("a call that starts with a complete upload of its own proof opens nothing, writes nothing, and submits", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const proof = await proofOf(s);
    const solver = first(s.people).address;
    await putUpload(s, created.bounty, solver, proof);
    const result = await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    expect(result.mode).toBe("proof");
    const names = versionsOf(s.spy.sends).map((v) => v.instructions.map((i) => i.name));
    expect(names).toEqual([["submit_uploaded_proof_sol", "close_proof_upload"]]);
    expectWin(s, created, solver);
    // The leftover's lamports came from nowhere, and come back to the solver whatever its size.
    s.ledger.lamports(solver, s.world.rent(UPLOAD_HEADER + proof.length));
    await s.ledger.check("paid");
    expect(s.world.exists(await uploadAddress(created.bounty, solver))).toBe(false);
  });

  it("a leftover that differs in two parts is mended by writing those two parts only", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const proof = await proofOf(s);
    const solver = first(s.people).address;
    const old = Uint8Array.from(proof);
    const parts = Math.ceil(proof.length / CHUNK_SEPARATE_PAYER);
    // A byte in part 3 and the last byte of the last part.
    old[3 * CHUNK_SEPARATE_PAYER + 10] = (old[3 * CHUNK_SEPARATE_PAYER + 10] ?? 0) ^ 0xff;
    old[proof.length - 1] = (old[proof.length - 1] ?? 0) ^ 0x01;
    await putUpload(s, created.bounty, solver, old);
    await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    const writes = sendsOf(s.spy.sends, "write_proof_upload").map(
      (v) => writeOf(first(v.instructions)).offset,
    );
    expect(writes.sort((a, b) => a - b)).toEqual([
      3 * CHUNK_SEPARATE_PAYER,
      (parts - 1) * CHUNK_SEPARATE_PAYER,
    ]);
    const open = sendsOf(s.spy.sends, "resize_proof_upload");
    expect(open, "an upload of the right size is not resized").toHaveLength(0);
    expectWin(s, created, solver);
    s.ledger.lamports(solver, s.world.rent(UPLOAD_HEADER + proof.length));
    await s.ledger.check("paid");
  });

  it("a leftover that is too short is grown by one resize per 10,240 bytes missing, and one too long is cut by one", async () => {
    const proof = await (async () => {
      const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
      return proofOf(s);
    })();
    for (const [label, held, resizes] of [
      ["short by 25,000", proof.length - 25_000, 3],
      ["short by one", proof.length - 1, 1],
      ["long by 30,000", proof.length + 30_000, 1],
      ["long by one", proof.length + 1, 1],
    ] as const) {
      const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
      const created = await createProofBounty(s, { winners: 1 });
      const solver = first(s.people).address;
      const leftover = new Uint8Array(held);
      leftover.set(proof.subarray(0, Math.min(held, proof.length)));
      await putUpload(s, created.bounty, solver, leftover);
      await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
      const open = sendsOf(s.spy.sends, "resize_proof_upload");
      expect(open, label).toHaveLength(1);
      expect(first(open).instructions, label).toHaveLength(resizes);
      expectWin(s, created, solver);
      // What the leftover held came from nowhere; a growth is paid by the solver, and all returns.
      s.ledger.lamports(solver, s.world.rent(UPLOAD_HEADER + held));
      await s.ledger.check(label);
    }
  });
});

/** Writes an upload of the solver by hand, rent exempt, with these proof bytes. */
async function putUpload(s: ProofSetup, bounty: Address, solver: Address, proof: Uint8Array) {
  const [address, bump] = await findProofUploadPda({ bounty, solver });
  const data = new Uint8Array(UPLOAD_HEADER + proof.length);
  data.set([4, 1, bump, 0]);
  data.set(getAddressEncoder().encode(bounty), 4);
  data.set(getAddressEncoder().encode(solver), 36);
  data.set(proof, UPLOAD_HEADER);
  s.world.setRaw(address, PROGRAM_ID, data);
}
