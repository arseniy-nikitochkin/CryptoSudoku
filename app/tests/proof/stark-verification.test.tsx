/**
 * A full simulated STARK proof run (spec 8 "Proof-mode preview in phase 1"):
 * 8 verification steps, none above 1.2 million compute units, about 9.4 million
 * in all. The narrator says why the verification is split and what each step
 * checks; the compact pipeline shows each step's topic and the cap.
 */

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { schemeByKey } from "../../src/chain/index.ts";
import {
  createActivityState,
  foldActivity,
  type OperationView,
  selectOperations,
} from "../../src/features/activity/model.ts";
import { narrate } from "../../src/features/activity/narrator.ts";
import { verifyStepTopic } from "../../src/features/proof/figures.ts";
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
    createInput(p, { mode: "proof", schemes: [scheme.id], schedule: { expiresIn: 3_600 } }),
    { signer: creator },
  );
  const result = await sim.gw.proveAndSubmit(
    { bounty: made.bounty, solution: p.solution, scheme: scheme.id },
    { signer: solver },
  );
  const state = foldActivity(createActivityState(), sim.events);
  const op = selectOperations(state, (o) => o.id === result.operationId)[0];
  if (!op) throw new Error("no operation");
  return op;
}

const CTX = { msPerSlot: 400 } as const;

describe("a simulated STARK proof run", () => {
  it("sends 8 verification steps, each within 1.2 million, summing to at least 9.4 million", async () => {
    await starkOp();
    const sending = sim.events.filter((e) => e.type === "verify.step" && e.stage === "sending");
    expect(sending).toHaveLength(8);
    const steps = sim.events.filter((e) => e.type === "verify.step");
    for (const e of steps) {
      if (e.type !== "verify.step") continue;
      expect(e.total).toBe(8);
      expect(e.computeUnits).toBeGreaterThan(0);
      expect(e.computeUnits).toBeLessThanOrEqual(1_200_000);
    }
    const indexes = sending.map((e) => (e.type === "verify.step" ? e.index : -1));
    expect(indexes).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const sum = sending.reduce((s, e) => s + (e.type === "verify.step" ? e.computeUnits : 0), 0);
    expect(sum).toBeGreaterThanOrEqual(9_400_000);
  }, 60_000);

  it("the narrator says why the verification is split", async () => {
    const op = await starkOp();
    const lines = op.log
      .filter((l) => l.event.type === "step.started" && l.event.step === "verify-proof")
      .map((l) => narrate(l, { op, ...CTX })?.text ?? "");
    expect(lines).toHaveLength(1);
    const text = lines[0] ?? "";
    expect(text).toContain("spread over 8 transactions");
    expect(text).toContain("9,400,000");
    expect(text).toContain("1,400,000");
    expect(text).toContain("at most 1,200,000");
  }, 60_000);

  it("the narrator names each step's topic", async () => {
    const op = await starkOp();
    const lines = op.log
      .filter((l) => l.event.type === "verify.step" && l.event.stage === "sending")
      .map((l) => narrate(l, { op, ...CTX })?.text ?? "");
    expect(lines).toHaveLength(8);
    lines.forEach((text, i) => {
      expect(text).toContain(`Verification step ${i + 1} of 8 is sent: `);
      expect(text.toLowerCase()).toContain(verifyStepTopic(i, 8).toLowerCase());
    });
    expect(lines[0]).toMatch(/transcript.*grinding.*out-of-domain/i);
    expect(lines[7]).toMatch(/final polynomial/i);
    for (let i = 1; i <= 6; i++) expect(lines[i]).toContain(`queries, batch ${i} of 6`);
  }, 60_000);

  it("the compact pipeline shows each step's topic and the 1.2 million cap", async () => {
    const op = await starkOp();
    render(<ProofPipeline op={op} />);
    const cells = [...document.querySelectorAll("[data-verify]")];
    expect(cells).toHaveLength(8);
    cells.forEach((cell, i) => {
      expect(cell.textContent).toContain(`Step ${i + 1}`);
      expect(cell.textContent).toContain(verifyStepTopic(i, 8));
    });
    expect(cells[0]?.textContent).toMatch(/Transcript, grinding and out-of-domain check/);
    expect(cells[7]?.textContent).toContain("Final polynomial");
    const text = document.body.textContent ?? "";
    expect(text).toContain("Verify over 8 transactions");
    expect(text).toContain("at most 1,200,000 each");
    expect(text).toContain("9.4 million");
    expect(text).toContain("1,400,000");
    expect(text).toMatch(/verifiers of other statements in 15\.4/);
  }, 60_000);
});
