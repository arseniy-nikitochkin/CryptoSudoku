/**
 * The simulated program's proof upload against spec 15.10: `resize_proof_upload`,
 * `write_proof_upload`, `close_proof_upload` and `submit_uploaded_proof_sol`, run at an exact chain
 * time. Each check the simulation makes fails on its own with the error of 5.7; the account checks
 * are shown as not simulated (spec 8). The upload's checks sit where 15.10 puts them: the upload is
 * looked for after the checks that `submit_proof_*` makes, and the verifier comes last.
 *
 * - An upload grows by at most 10,240 bytes an instruction; `resize` pays the rent of the new size.
 * - A part must lie inside the proof (`UploadOutOfBounds`), may come in any order and more than once.
 * - The submission does not change the upload; closing it returns its rent at any time.
 */

import type { Address } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findProofUploadAddress, findWinnerRecordAddress } from "../../src/chain/addresses.ts";
import {
  INSTRUCTIONS,
  MAX_ACCOUNT_GROWTH,
  PROOF_UPLOAD_HEADER_SIZE,
} from "../../src/chain/program.ts";
import {
  closeProofUploadIx,
  resizeProofUploadIx,
  submitUploadedProofIx,
  writeProofUploadIx,
} from "../../src/chain/simulated/instructions.ts";
import { createStubProver } from "../../src/chain/simulated/stub-prover.ts";
import type { SimBounty } from "../../src/chain/simulated/world.ts";
import { Direct } from "../helpers/direct.ts";
import { boot, puzzle, type Sim } from "../helpers/sim.ts";

const NOW = 1_800_000_000;
const EXPIRY = NOW + 7_200;
const PRIZE = 1_000_000n;
const PART = 967;
const PROOF_BYTES = 47_092;
/** The program's rent rate: (128 + data length) * 6960 (5.1). */
const rentOf = (dataLength: number) => BigInt(128 + dataLength) * 6_960n;

let sim: Sim;
let d: Direct;
beforeEach(async () => {
  sim = await boot();
  d = new Direct(sim);
});
afterEach(() => sim.gw.dispose());

const p4 = puzzle(2, 1);

interface Setup {
  bounty: Address;
  solver: Address;
  upload: Address;
  uploadBump: number;
  record: Address;
  recordBump: number;
  b: SimBounty;
}

async function arrange(over: { expiry?: number; winners?: number } = {}): Promise<Setup> {
  const creator = await sim.signer();
  const solver = await sim.signer();
  const { bounty } = await d.create({
    creator: creator.address,
    now: NOW,
    givens: p4.givens,
    winners: over.winners ?? 2,
    prize: PRIZE,
    mode: 1,
    scheme: 5,
    commitDeadline: 0,
    revealDeadline: over.expiry ?? EXPIRY,
  });
  d.fund(solver.address, 10_000_000_000n);
  const up = await findProofUploadAddress(bounty, solver.address);
  const rec = await findWinnerRecordAddress(bounty, solver.address);
  return {
    bounty,
    solver: solver.address,
    upload: up.address,
    uploadBump: up.bump,
    record: rec.address,
    recordBump: rec.bump,
    b: sim.gw.world.bounties.get(bounty) as SimBounty,
  };
}

const resize = (s: Setup, length: number) =>
  resizeProofUploadIx({
    solver: s.solver,
    bounty: s.bounty,
    upload: s.upload,
    uploadBump: s.uploadBump,
    length,
  });
const write = (s: Setup, offset: number, bytes: Uint8Array) =>
  writeProofUploadIx({ solver: s.solver, upload: s.upload, offset, bytes });
const close = (s: Setup) => closeProofUploadIx({ solver: s.solver, upload: s.upload });
const submit = (s: Setup) =>
  submitUploadedProofIx({
    solver: s.solver,
    bounty: s.bounty,
    record: s.record,
    recordBump: s.recordBump,
    upload: s.upload,
    token: null,
  });
const held = (s: Setup) => sim.gw.world.proofUploads.get(s.upload);
const lamports = (a: Address) => sim.gw.world.lamports.get(a) ?? 0n;

/** The stub's proof for the wallet (15.3: the tag binds it to the wallet). */
async function proofFor(s: Setup): Promise<Uint8Array> {
  return createStubProver(5, { timeScale: 0 }).prove({
    givens: s.b.cells,
    solution: p4.solution,
    wallet: s.solver,
  });
}

/** Opens an upload for `length` bytes, with as many resizes as it takes. */
function open(s: Setup, length: number) {
  const times = Math.ceil((PROOF_UPLOAD_HEADER_SIZE + length) / MAX_ACCOUNT_GROWTH);
  for (let i = 0; i < times; i++) d.succeeds(d.run([resize(s, length)], s.solver, NOW));
}

/** Writes a whole proof in parts of 967 bytes. */
function writeAll(s: Setup, proof: Uint8Array) {
  for (let at = 0; at < proof.length; at += PART)
    d.succeeds(d.run([write(s, at, proof.subarray(at, at + PART))], s.solver, NOW));
}

describe("the order of the checks of 15.10", () => {
  const ids = (name: keyof typeof INSTRUCTIONS) => INSTRUCTIONS[name].checks.map((c) => c.id);

  it("submit_uploaded_proof_* makes the checks of submit_proof_* in their order, then looks for the upload, and the verifier comes after it", () => {
    for (const [uploaded, plain] of [
      ["submit_uploaded_proof_sol", "submit_proof_sol"],
      ["submit_uploaded_proof_token", "submit_proof_token"],
    ] as const) {
      const a = ids(uploaded);
      const without = a.filter((id) => id !== "upload-exists" && id !== "upload-account");
      expect(without, uploaded).toEqual(ids(plain));
      expect(a.indexOf("public-inputs")).toBeLessThan(a.indexOf("upload-exists"));
      expect(a.indexOf("upload-exists")).toBeLessThan(a.indexOf("upload-account"));
      expect(a.indexOf("upload-account")).toBeLessThan(a.indexOf("verify"));
    }
  });
});

describe("resize_proof_upload", () => {
  it("opens an upload of the length asked, at most 10,240 bytes at a time, and the solver pays its rent", async () => {
    const s = await arrange();
    const before = lamports(s.solver);
    d.succeeds(d.run([resize(s, PROOF_BYTES)], s.solver, NOW));
    expect(held(s)?.proofBytes).toBe(MAX_ACCOUNT_GROWTH - PROOF_UPLOAD_HEADER_SIZE);
    expect(lamports(s.upload)).toBe(rentOf(MAX_ACCOUNT_GROWTH));
    expect(before - lamports(s.solver)).toBe(rentOf(MAX_ACCOUNT_GROWTH) + 5_000n);
    // Five instructions in all reach the length, and a sixth changes nothing.
    for (let i = 0; i < 4; i++) d.succeeds(d.run([resize(s, PROOF_BYTES)], s.solver, NOW));
    expect(held(s)?.proofBytes).toBe(PROOF_BYTES);
    expect(lamports(s.upload)).toBe(rentOf(PROOF_UPLOAD_HEADER_SIZE + PROOF_BYTES));
    const settled = lamports(s.upload);
    d.succeeds(d.run([resize(s, PROOF_BYTES)], s.solver, NOW));
    expect(held(s)?.proofBytes).toBe(PROOF_BYTES);
    expect(lamports(s.upload)).toBe(settled);
  });

  it("five resizes in one transaction open the largest proof's upload", async () => {
    const s = await arrange();
    d.succeeds(
      d.run(
        Array.from({ length: 5 }, () => resize(s, 48_660)),
        s.solver,
        NOW,
      ),
    );
    expect(held(s)?.proofBytes).toBe(48_660);
  });

  it("cuts an upload at once to a shorter proof: the bytes that remain keep their value, and the surplus stays until it is closed", async () => {
    const s = await arrange();
    open(s, 3_000);
    d.succeeds(d.run([write(s, 0, new Uint8Array(100).fill(7))], s.solver, NOW));
    d.succeeds(d.run([write(s, 2_500, new Uint8Array(100).fill(8))], s.solver, NOW));
    const deposit = lamports(s.upload);
    d.succeeds(d.run([resize(s, 2_000)], s.solver, NOW));
    expect(held(s)?.proofBytes).toBe(2_000);
    expect(held(s)?.parts.get("0")).toBe(100);
    expect(held(s)?.parts.has("2500")).toBe(false);
    expect(lamports(s.upload)).toBe(deposit);
  });

  it("upload-rent: a solver that cannot pay the rent of the new size is refused with SystemInsufficientLamports", async () => {
    const s = await arrange();
    d.fund(s.solver, 6_000n);
    d.fails(
      d.run([resize(s, PROOF_BYTES)], s.solver, NOW),
      "resize_proof_upload",
      "SystemInsufficientLamports",
      "upload-rent",
    );
    expect(held(s)).toBeUndefined();
  });
});

describe("write_proof_upload", () => {
  it("writes parts in any order and more than once, the last of them ending exactly at the end", async () => {
    const s = await arrange();
    open(s, PROOF_BYTES);
    const proof = await proofFor(s);
    const last = Math.floor((PROOF_BYTES - 1) / PART) * PART;
    d.succeeds(d.run([write(s, last, proof.subarray(last))], s.solver, NOW));
    d.succeeds(d.run([write(s, 0, proof.subarray(0, PART))], s.solver, NOW));
    d.succeeds(d.run([write(s, 0, proof.subarray(0, PART))], s.solver, NOW));
    expect(held(s)?.parts.get("0")).toBe(PART);
    expect(held(s)?.parts.get(String(last))).toBe(PROOF_BYTES - last);
  });

  it("chunk-range: a part that ends one byte past the proof is refused with UploadOutOfBounds", async () => {
    const s = await arrange();
    open(s, PROOF_BYTES);
    d.fails(
      d.run([write(s, PROOF_BYTES - PART + 1, new Uint8Array(PART))], s.solver, NOW),
      "write_proof_upload",
      "UploadOutOfBounds",
      "chunk-range",
    );
    d.fails(
      d.run([write(s, PROOF_BYTES, new Uint8Array(1))], s.solver, NOW),
      "write_proof_upload",
      "UploadOutOfBounds",
      "chunk-range",
    );
    expect(held(s)?.parts.size).toBe(0);
  });

  it("upload-exists: a write to an upload that was never opened is refused with InvalidAccountOwner", async () => {
    const s = await arrange();
    d.fails(
      d.run([write(s, 0, new Uint8Array(10))], s.solver, NOW),
      "write_proof_upload",
      "InvalidAccountOwner",
      "upload-exists",
    );
  });
});

describe("close_proof_upload", () => {
  it("returns the whole deposit to the solver, at any time, even before the proof was written, and after the bounty's expiry", async () => {
    const s = await arrange();
    open(s, PROOF_BYTES);
    const deposit = lamports(s.upload);
    const before = lamports(s.solver);
    const out = d.succeeds(d.run([close(s)], s.solver, EXPIRY + 10_000));
    expect(out.results.rentReturned).toBe(deposit);
    expect(lamports(s.solver)).toBe(before + deposit - 5_000n);
    expect(held(s)).toBeUndefined();
    expect(lamports(s.upload)).toBe(0n);
  });

  it("upload-exists: closing an upload that does not exist is refused with InvalidAccountOwner", async () => {
    const s = await arrange();
    d.fails(
      d.run([close(s)], s.solver, NOW),
      "close_proof_upload",
      "InvalidAccountOwner",
      "upload-exists",
    );
  });
});

describe("submit_uploaded_proof_sol", () => {
  it("pays once the whole proof was written for this wallet, leaves the upload as it was, and the close in the same transaction returns its deposit", async () => {
    const s = await arrange();
    open(s, PROOF_BYTES);
    writeAll(s, await proofFor(s));
    const deposit = lamports(s.upload);
    const before = lamports(s.solver);
    const out = d.succeeds(d.run([submit(s), close(s)], s.solver, NOW + 10));
    expect(out.results.rentReturned).toBe(deposit);
    expect(held(s)).toBeUndefined();
    expect(sim.gw.world.winnerRecords.has(s.record)).toBe(true);
    // The prize, the upload's deposit back, less the fee and the record's rent.
    expect(lamports(s.solver)).toBe(before + PRIZE + deposit - 5_000n - rentOf(75));
  });

  it("does not change the upload by itself: without the close it is still there, whole", async () => {
    const s = await arrange();
    open(s, PROOF_BYTES);
    writeAll(s, await proofFor(s));
    const before = held(s)?.parts.size;
    d.succeeds(d.run([submit(s)], s.solver, NOW + 10));
    expect(held(s)?.parts.size).toBe(before);
    expect(held(s)?.proofBytes).toBe(PROOF_BYTES);
  });

  it("upload-exists: without an upload it is refused with InvalidAccountOwner, and nothing is paid", async () => {
    const s = await arrange();
    const before = lamports(s.solver);
    d.fails(
      d.run([submit(s)], s.solver, NOW + 10),
      "submit_uploaded_proof_sol",
      "InvalidAccountOwner",
      "upload-exists",
    );
    // Only the fee was taken.
    expect(lamports(s.solver)).toBe(before - 5_000n);
    expect(sim.gw.world.winnerRecords.has(s.record)).toBe(false);
  });

  it("the checks before it come first: an expired bounty is refused with BountyExpired even without an upload", async () => {
    const s = await arrange();
    d.fails(
      d.run([submit(s)], s.solver, EXPIRY),
      "submit_uploaded_proof_sol",
      "BountyExpired",
      "open",
    );
  });

  it("the verifier comes last: a proof that was not all written is refused with InvalidProof", async () => {
    const s = await arrange();
    open(s, PROOF_BYTES);
    const proof = await proofFor(s);
    writeAll(s, proof.subarray(0, PROOF_BYTES - PART));
    d.fails(
      d.run([submit(s)], s.solver, NOW + 10),
      "submit_uploaded_proof_sol",
      "InvalidProof",
      "verify",
    );
  });

  it("verify: a proof written for another wallet is refused with InvalidProof, and the upload stays", async () => {
    const s = await arrange();
    const other = await sim.signer();
    open(s, PROOF_BYTES);
    const foreign = createStubProver(5, { timeScale: 0 });
    writeAll(
      s,
      await foreign.prove({ givens: s.b.cells, solution: p4.solution, wallet: other.address }),
    );
    d.fails(
      d.run([submit(s)], s.solver, NOW + 10),
      "submit_uploaded_proof_sol",
      "InvalidProof",
      "verify",
    );
    expect(held(s)?.proofBytes).toBe(PROOF_BYTES);
  });

  it("a wallet with a winner record cannot win twice with a second upload (one-per-wallet comes before the upload is looked for)", async () => {
    const s = await arrange();
    open(s, PROOF_BYTES);
    writeAll(s, await proofFor(s));
    d.succeeds(d.run([submit(s), close(s)], s.solver, NOW + 10));
    d.fails(
      d.run([submit(s)], s.solver, NOW + 20),
      "submit_uploaded_proof_sol",
      "AlreadyWon",
      "one-per-wallet",
    );
  });
});
