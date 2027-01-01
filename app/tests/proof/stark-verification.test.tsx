/**
 * A full simulated STARK proof run (spec 8 "Proof-mode preview in phase 1", 15.17): the proof is
 * uploaded in parts, and one transaction then checks it, in the four groups of the verifier's
 * checks, within the 1.4 million compute-unit limit, and pays. The narrator says what the upload
 * is and that the checks are one transaction; the compact pipeline shows the parts and the
 * transaction that checks.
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
import { narrate } from "../../src/features/activity/narrator.ts";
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

async function starkOp(): Promise<OperationView> {
  const scheme = schemeByKey("stark-plonky3");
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

describe("a simulated STARK proof run", () => {
  it("sends the opening, 49 writes and one transaction that checks: 51 transactions, and no verification step", async () => {
    const op = await starkOp();
    const labels = operationTxs(op).map((t) => t.label);
    expect(labels).toHaveLength(51);
    expect(labels.filter((l) => l === "open-proof-upload")).toHaveLength(1);
    expect(labels.filter((l) => l === "write-proof-upload")).toHaveLength(49);
    expect(labels.filter((l) => l === "submit-proof")).toHaveLength(1);
    expect(sim.events.some((e) => (e.type as string) === "verify.step")).toBe(false);
    expect(op.steps.some((s) => (s.step as string) === "verify-proof")).toBe(false);
  }, 60_000);

  it("the one transaction that checks stays within the limit of 1.4 million and is of the measured size", async () => {
    const op = await starkOp();
    const submit = operationTxs(op).find((t) => t.label === "submit-proof");
    expect(submit?.status).toBe("succeeded");
    expect(submit?.computeUnits).toBeGreaterThan(0);
    expect(submit?.computeUnits).toBeLessThanOrEqual(1_400_000);
    expect(submit?.sizeBytes).toBeLessThanOrEqual(1_232);
  }, 60_000);

  it("the narrator says what the upload is: 49 parts, each in a transaction of its own", async () => {
    const op = await starkOp();
    const lines = op.log
      .filter((l) => l.event.type === "step.started" && l.event.step === "upload-proof")
      .map((l) => narrate(l, { op, msPerSlot: 400 })?.text ?? "");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      "uploaded in 49 parts of up to 967 bytes, each in its own transaction",
    );
  }, 60_000);

  it("the compact pipeline shows the parts and the transaction that checks, not steps", async () => {
    const op = await starkOp();
    render(<ProofPipeline op={op} />);
    expect(document.querySelectorAll("[data-chunk]")).toHaveLength(49);
    expect(document.querySelectorAll("[data-verify]")).toHaveLength(0);
    const text = document.body.textContent ?? "";
    expect(text).toContain("Upload in 49 parts");
    expect(text).toContain("Check the proof, pay one prize and return the deposit");
    expect(text).not.toMatch(/9\.4 million|1,200,000/);
  }, 60_000);
});
