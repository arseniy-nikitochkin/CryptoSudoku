/**
 * The proof pipeline of the preview (spec 8 "Proof-mode preview in phase 1",
 * 15.2): an inline scheme is one transaction; a chunked one is a cell per
 * part of the upload, then the one transaction that checks. The operation comes from a real run on
 * the simulation, with its stub prover.
 */

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { schemeByKey } from "../../src/chain/index.ts";
import {
  createActivityState,
  foldActivity,
  type OperationView,
  operationTxs,
  selectOperations,
} from "../../src/features/activity/model.ts";
import { ProofPipeline } from "../../src/features/proof/ProofPipeline.tsx";
import { boot, createInput, puzzle, type Sim } from "../helpers/sim.ts";

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
});
afterEach(() => {
  cleanup();
  sim.gw.dispose();
});

async function proveWith(key: Parameters<typeof schemeByKey>[0]): Promise<OperationView> {
  const scheme = schemeByKey(key);
  const creator = await sim.signer();
  const solver = await sim.signer();
  const p = puzzle(2, 9);
  const made = await sim.gw.createBounty(
    createInput(p, { mode: "proof", scheme: scheme.id, schedule: { expiresIn: 3_600 } }),
    { signer: creator },
  );
  const result = await sim.gw.proveAndSubmit(
    { bounty: made.bounty, solution: p.solution },
    { signer: solver },
  );
  const state = foldActivity(createActivityState(), sim.events);
  const op = selectOperations(state, (o) => o.id === result.operationId)[0];
  if (!op) throw new Error("no operation");
  return op;
}

/** One real chunked run serves the tests that need its history. */
let starkRun: Promise<OperationView> | null = null;
const starkOperation = () => {
  starkRun ??= proveWith("stark-plonky3");
  return starkRun;
};

const count = (selector: string) => document.querySelectorAll(selector).length;

describe("ProofPipeline", () => {
  it("inline delivery: one transaction, no grid of parts", async () => {
    const op = await proveWith("groth16-arkworks");
    expect(operationTxs(op).map((t) => t.label)).toEqual(["submit-proof"]);
    render(<ProofPipeline op={op} />);
    expect(document.querySelector("section")?.getAttribute("data-scheme")).toBe("groth16-arkworks");
    expect(count("[data-chunk]")).toBe(0);
    expect(count("[data-verify]")).toBe(0);
    expect(document.body.textContent).toContain("it fits one transaction next to the accounts");
    expect(document.body.textContent).toContain("Submit the proof and pay one prize");
    expect(document.body.textContent).not.toContain("Upload in");
    // The four prover stages are shown, each finished.
    const stages = [...document.querySelectorAll("[data-step]")];
    expect(stages.map((s) => s.getAttribute("data-step"))).toEqual([
      "load-prover",
      "compute-witness",
      "prove",
      "serialise",
    ]);
    expect(stages.every((s) => s.getAttribute("data-state") === "done")).toBe(true);
  }, 30_000);

  it("uploaded delivery: the opening, one cell per part, all confirmed, and the one transaction that checks", async () => {
    const op = await starkOperation();
    const scheme = schemeByKey("stark-plonky3");
    const parts = Math.ceil(scheme.stub.proofBytes / scheme.stub.chunkBytes);
    expect(parts).toBe(49);
    const labels = operationTxs(op).map((t) => t.label);
    expect(labels.filter((l) => l === "write-proof-upload")).toHaveLength(parts);
    expect(labels.filter((l) => l === "submit-proof")).toHaveLength(1);
    expect(labels.filter((l) => l === "open-proof-upload")).toHaveLength(1);
    expect(labels).toHaveLength(parts + 2);
    expect(labels[0]).toBe("open-proof-upload");
    expect(labels.at(-1)).toBe("submit-proof");

    render(<ProofPipeline op={op} />);
    expect(count("[data-chunk]")).toBe(parts);
    expect(count('[data-chunk][data-stage="confirmed"]')).toBe(parts);
    expect(
      [...document.querySelectorAll("[data-chunk]")].map((c) => c.getAttribute("data-chunk")),
    ).toEqual(Array.from({ length: parts }, (_, i) => String(i)));
    expect(document.body.textContent).toContain(`Upload in ${parts} parts`);
    expect(document.body.textContent).toContain(`${parts}/${parts} confirmed`);
    expect(document.body.textContent).toContain("up to 967 B each");
    expect(document.body.textContent).toContain("Open the upload and pay its deposit");
    expect(document.body.textContent).toContain(
      "Check the proof, pay one prize and return the deposit",
    );
    expect(document.body.textContent).toContain(
      "Every part is written. One more transaction checks the whole proof.",
    );
    // There are no verification steps: the checks are one transaction.
    expect(count("[data-verify]")).toBe(0);
    expect(document.body.textContent).not.toMatch(/Verify over/);
  }, 60_000);

  it("an upload in progress shows the parts that are not yet confirmed as such", async () => {
    const op = await starkOperation();
    // Cut the history after the second part's confirmation: the rest is queued or in flight.
    const cut = op.proof;
    expect(cut).not.toBeNull();
    const partial: OperationView = {
      ...op,
      status: "running",
      proof: cut
        ? {
            ...cut,
            chunks: cut.chunks.map((c, i) => ({
              ...c,
              stage: i < 2 ? "confirmed" : i === 2 ? "sending" : "queued",
            })),
            chunkCounts: {
              queued: cut.chunkTotal - 3,
              sending: 1,
              written: 0,
              confirmed: 2,
              failed: 0,
            },
          }
        : null,
    };
    render(<ProofPipeline op={partial} />);
    expect(count('[data-chunk][data-stage="confirmed"]')).toBe(2);
    expect(count('[data-chunk][data-stage="sending"]')).toBe(1);
    expect(count('[data-chunk][data-stage="queued"]')).toBe((cut?.chunkTotal ?? 0) - 3);
    expect(document.body.textContent).not.toContain("Every part is written");
    expect(document.body.textContent).toContain("2/49 confirmed");
  }, 60_000);

  it("renders nothing for an operation that is not a proof", async () => {
    const creator = await sim.signer();
    await sim.gw.createBounty(createInput(puzzle(2, 9)), { signer: creator });
    const state = foldActivity(createActivityState(), sim.events);
    const op = selectOperations(state, (o) => o.kind === "create-bounty")[0] as OperationView;
    const { container } = render(<ProofPipeline op={op} />);
    expect(container.innerHTML).toBe("");
  });
});
