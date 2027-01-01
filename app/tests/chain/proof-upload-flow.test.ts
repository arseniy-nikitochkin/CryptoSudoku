/**
 * A proof that is uploaded, on the simulation (spec 7.5, 8, 15.10, 15.17): the STARK scheme's stub
 * proof of 47,092 bytes goes up in 49 parts of 967 bytes, after one opening transaction, and one
 * transaction then checks it, pays and closes the upload: 51 transactions. The simulation is held
 * to what the SDK does on devnet:
 *
 * - An upload that an earlier run left is reused: no opening, the parts written again.
 * - A run that ends without a win closes its upload, unless it was cancelled, and its error says
 *   what became of the upload (`upload`) and whether the submitting transaction was sent
 *   (`submitSent`).
 * - `closeSubmission` closes a left upload and returns its deposit.
 * - The simulation never ends a run with an outcome that is not known.
 */

import type { Address } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findProofUploadAddress } from "../../src/chain/addresses.ts";
import { type ChainEvent, createMemorySolutionStore, isChainError } from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { describeError } from "../../src/features/bounty/errors.ts";
import { createInput, puzzle } from "../helpers/sim.ts";

// A lost transaction is given up after the simulated chain has moved on: that takes a while.
vi.setConfig({ testTimeout: 90_000 });

const PROOF_BYTES = 47_092;
const PART = 967;
const PARTS = 49;

let gw: SimulatedGateway;
let events: ChainEvent[];
beforeEach(async () => {
  gw = await createSimulatedGateway({
    persist: false,
    bots: false,
    solutionStore: createMemorySolutionStore(),
    proverTimeScale: 0.02,
  });
  gw.simulation.setSpeed(16);
  events = [];
  gw.subscribe((e) => events.push(e));
});
afterEach(() => gw.dispose());

const p4 = puzzle(2, 9);

async function arrange(winners = 2) {
  const creator = await gw.simulation.addDemoSigner("creator");
  const solver = await gw.simulation.addDemoSigner("solver");
  const made = await gw.createBounty(
    createInput(p4, { mode: "proof", scheme: 5, winners, schedule: { expiresIn: 3_600 } }),
    { signer: creator },
  );
  return { creator, solver, bounty: made.bounty };
}

const prove = (a: Awaited<ReturnType<typeof arrange>>, over: { signal?: AbortSignal } = {}) =>
  gw.proveAndSubmit(
    { bounty: a.bounty, solution: p4.solution },
    { signer: a.solver, ...(over.signal ? { signal: over.signal } : {}) },
  );

/** The transactions built after `from`, by label. */
const labels = (from = 0) =>
  events
    .slice(from)
    .filter((e) => e.type === "tx.built")
    .map((e) => (e.type === "tx.built" ? e.label : ""));

const caught = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  if (!isChainError(e)) throw new Error(`expected a ChainError, got ${String(e)}`);
  return e;
};

/** Reacts to an event while a run goes on. */
function when(match: (e: ChainEvent) => boolean, act: () => void) {
  let done = false;
  return gw.subscribe((e) => {
    if (!done && match(e)) {
      done = true;
      act();
    }
  });
}

const uploadsOf = (solver: Address) => gw.listProofUploads(solver);

describe("a whole run", () => {
  it("opens the upload once, writes 49 parts and sends one transaction that checks: 51 transactions", async () => {
    const a = await arrange();
    const from = events.length;
    const result = await prove(a);
    expect(result.transactions).toBe(51);
    expect(result.proofBytes).toBe(PROOF_BYTES);
    expect(result.alreadyWon).toBe(false);
    const built = labels(from);
    expect(built).toHaveLength(51);
    expect(built[0]).toBe("open-proof-upload");
    expect(built.at(-1)).toBe("submit-proof");
    expect(built.filter((l) => l === "write-proof-upload")).toHaveLength(PARTS);
    expect(built.slice(1, -1).every((l) => l === "write-proof-upload")).toBe(true);
  });

  it("the opening carries five resizes, each part one write, and the last transaction the submission and the close of the upload", async () => {
    const a = await arrange();
    const from = events.length;
    await prove(a);
    const txs = events.slice(from).filter((e) => e.type === "tx.built");
    const names = (label: string) =>
      txs
        .filter((e) => e.type === "tx.built" && e.label === label)
        .map((e) =>
          e.type === "tx.built"
            ? e.instructions.filter((i) => i.program === "sudoku-bounty").map((i) => i.name)
            : [],
        );
    expect(names("open-proof-upload")).toEqual([Array(5).fill("resize_proof_upload")]);
    for (const w of names("write-proof-upload")) expect(w).toEqual(["write_proof_upload"]);
    expect(names("submit-proof")).toEqual([["submit_uploaded_proof_sol", "close_proof_upload"]]);
    for (const e of txs)
      if (e.type === "tx.built") expect(e.sizeBytes).toBeLessThanOrEqual(e.maxSizeBytes);
  });

  it("the upload step and its chunk events tile the proof: every part at its offset, the last one shorter, and each goes queued, sending, written, confirmed", async () => {
    const a = await arrange();
    const from = events.length;
    await prove(a);
    const mine = events.slice(from);
    const started = mine.find((e) => e.type === "step.started" && e.step === "upload-proof");
    expect(started?.type === "step.started" && started.detail).toMatchObject({
      chunks: PARTS,
      bytes: PROOF_BYTES,
      chunkBytes: PART,
    });
    expect(mine.some((e) => e.type === "step.finished" && e.step === "upload-proof" && e.ok)).toBe(
      true,
    );
    for (let i = 0; i < PARTS; i++) {
      const own = mine.filter((e) => e.type === "chunk" && e.index === i);
      expect(
        own.map((e) => (e.type === "chunk" ? e.stage : "")),
        `part ${i}`,
      ).toEqual(["queued", "sending", "written", "confirmed"]);
      for (const e of own)
        if (e.type === "chunk") {
          expect(e.total).toBe(PARTS);
          expect(e.offset).toBe(i * PART);
          expect(e.bytes).toBe(Math.min(PART, PROOF_BYTES - i * PART));
        }
    }
    // The first part's transaction was sent after the upload step began, and the last confirmation
    // comes before the submitting transaction is built.
    const lastConfirmed = mine.findLastIndex((e) => e.type === "chunk" && e.stage === "confirmed");
    const submitBuilt = mine.findIndex((e) => e.type === "tx.built" && e.label === "submit-proof");
    expect(lastConfirmed).toBeGreaterThan(-1);
    expect(submitBuilt).toBeGreaterThan(lastConfirmed);
  });

  it("closes the upload with the submission: no upload is left and its deposit is back", async () => {
    const a = await arrange();
    await prove(a);
    expect(await uploadsOf(a.solver.address)).toEqual([]);
  });
});

describe("an upload that an earlier run left", () => {
  /** A run whose transactions are lost from its tenth part on, and that gives up. */
  async function leave() {
    const a = await arrange();
    const off = when(
      (e) => e.type === "chunk" && e.stage === "sending" && e.index === 9,
      () => gw.simulation.setFaults({ dropRate: 1 }),
    );
    const error = await caught(prove(a));
    off();
    gw.simulation.setFaults({ dropRate: 0 });
    return { a, error };
  }

  it("a run that gave up leaves its upload, and says so: the error carries `upload` 'left' and the run sent no submission", async () => {
    const { a, error } = await leave();
    expect(error.detail.kind).toBe("expired");
    expect(error.detail.upload).toBe("left");
    expect(error.detail.submitSent).toBeUndefined();
    const left = await uploadsOf(a.solver.address);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({
      bounty: a.bounty,
      solver: a.solver.address,
      proofBytes: PROOF_BYTES,
    });
    expect(left[0]?.lamports).toBeGreaterThan(0n);
    const { address } = await findProofUploadAddress(a.bounty, a.solver.address);
    expect(left[0]?.address).toBe(address);
    expect(describeError(error).summary).toMatch(/may still hold its deposit/);
  });

  it("the next run reuses it: no opening is sent, 49 parts are written and the submission pays; 50 transactions", async () => {
    const { a } = await leave();
    const from = events.length;
    const result = await prove(a);
    expect(result.transactions).toBe(50);
    const built = labels(from);
    expect(built).not.toContain("open-proof-upload");
    expect(built.filter((l) => l === "write-proof-upload")).toHaveLength(PARTS);
    expect(built.at(-1)).toBe("submit-proof");
    expect(await uploadsOf(a.solver.address)).toEqual([]);
  });

  it("closeSubmission closes it and returns the deposit to the solver, as a close-proof-upload transaction", async () => {
    const { a } = await leave();
    const [left] = await uploadsOf(a.solver.address);
    const from = events.length;
    const result = await gw.closeSubmission({ bounty: a.bounty }, { signer: a.solver });
    expect(result.closed).toBe("proof-upload");
    expect(result.rentReturned).toBe(left?.lamports);
    expect(labels(from)).toEqual(["close-proof-upload"]);
    expect(await uploadsOf(a.solver.address)).toEqual([]);
  });

  it("a run that reuses it and then fails carries `upload` as well: closed, and the submission was refused by the preflight, so it was not sent", async () => {
    const { a } = await leave();
    const off = when(
      (e) => e.type === "step.finished" && e.step === "upload-proof",
      () => void gw.simulation.jumpTo(a.bounty, "expiry"),
    );
    const from = events.length;
    const error = await caught(prove(a));
    off();
    expect(labels(from)).not.toContain("open-proof-upload");
    expect(error.detail).toMatchObject({ kind: "program", error: "BountyExpired", landed: false });
    expect(error.detail.upload).toBe("closed");
    // The preflight simulation refused it: the transaction was never sent.
    expect(error.detail.submitSent).toBeUndefined();
    expect(await uploadsOf(a.solver.address)).toEqual([]);
    expect(describeError(error).summary).toContain("The proof was not submitted.");
    expect(describeError(error).summary).toMatch(/deposit came back/);
  });
});

describe("a run that ends without a win", () => {
  it("before anything was opened carries no `upload`", async () => {
    const a = await arrange();
    const off = when(
      (e) => e.type === "operation.started" && e.operation.kind === "prove-and-submit",
      () => gw.simulation.setFaults({ dropRate: 1 }),
    );
    const error = await caught(prove(a));
    off();
    expect(error.detail.kind).toBe("expired");
    expect(error.detail.upload).toBeUndefined();
    expect(describeError(error).summary).not.toMatch(/upload/i);
  });

  it("closes the upload when the transaction that checks is refused before it is sent, and says the proof was not submitted", async () => {
    const a = await arrange();
    const off = when(
      (e) => e.type === "step.finished" && e.step === "upload-proof",
      () => void gw.simulation.jumpTo(a.bounty, "expiry"),
    );
    const error = await caught(prove(a));
    off();
    expect(error.detail).toMatchObject({ kind: "program", error: "BountyExpired", landed: false });
    expect(error.detail.upload).toBe("closed");
    expect(error.detail.submitSent).toBeUndefined();
    expect(labels()).toContain("close-proof-upload");
  });

  it("leaves the upload when nothing lands from the writes on, and says the proof was not submitted", async () => {
    const a = await arrange();
    const off = when(
      (e) => e.type === "chunk" && e.stage === "sending" && e.index === 3,
      () => gw.simulation.setFaults({ dropRate: 1 }),
    );
    const error = await caught(prove(a));
    off();
    expect(error.detail.kind).toBe("expired");
    expect(error.detail.upload).toBe("left");
    expect(error.detail.submitSent).toBeUndefined();
    expect(await uploadsOf(a.solver.address)).toHaveLength(1);
    expect(describeError(error).summary).toContain("The proof was not submitted.");
  });

  it("leaves the upload and says the submission was sent when the transaction that checks was lost", async () => {
    const a = await arrange();
    const off = when(
      (e) => e.type === "step.finished" && e.step === "upload-proof",
      () => gw.simulation.setFaults({ dropRate: 1 }),
    );
    const error = await caught(prove(a));
    off();
    expect(error.detail.kind).toBe("expired");
    expect(error.detail.upload).toBe("left");
    expect(error.detail.submitSent).toBe(true);
    expect(describeError(error).summary).not.toContain("The proof was not submitted.");
  });

  it("never ends with an outcome that is not known: the simulation either lands a transaction or gives it up", async () => {
    const a = await arrange();
    const off = when(
      (e) => e.type === "chunk" && e.stage === "sending" && e.index === 3,
      () => gw.simulation.setFaults({ dropRate: 1 }),
    );
    const error = await caught(prove(a));
    off();
    expect(error.detail.kind).not.toBe("outcome-unknown");
    const finished = events.findLast((e) => e.type === "operation.finished");
    expect(finished?.type === "operation.finished" && finished.outcome).toBe("failed");
  });
});
