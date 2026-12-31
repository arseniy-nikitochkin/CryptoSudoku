/**
 * The simulation's compute for `submit_proof_*` by scheme (spec 15.16 "Cost", `docs/compute.md`): a
 * proof of scheme 4 costs far more than one of the Groth16 schemes, above the verifier alone and
 * within half of a transaction's 1.4 million, and the figure the app shows for the scheme is the one
 * the simulated transaction reports, to the rounding of the simulation's rows. The exact number is the row of `docs/compute.md` for scheme 4.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { measuredFor, schemeByKey } from "../../src/chain/index.ts";
import { boot, createInput, puzzle, type Sim } from "../helpers/sim.ts";

vi.setConfig({ testTimeout: 60_000 });

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
});
afterEach(() => sim.gw.dispose());

const DOCS_PLONK_SUBMIT_UNITS = { 2: 382_487, 3: 409_138 } as const;
const VERIFIER_ALONE = { 2: 378_000, 3: 405_000 } as const;

async function unitsOf(scheme: number, box: 2 | 3): Promise<number> {
  const P = puzzle(box, 41);
  const creator = await sim.signer();
  const solver = await sim.signer();
  const made = await sim.gw.createBounty(
    createInput(P, {
      mode: "proof",
      scheme,
      winners: 1,
      prize: { asset: "SOL", perWinner: 10_000_000n },
      schedule: { expiresIn: 3_600 },
    }),
    { signer: creator },
  );
  const result = await sim.gw.proveAndSubmit(
    { bounty: made.bounty, solution: P.solution },
    { signer: solver },
  );
  expect(result.scheme).toBe(scheme);
  return result.computeUnits ?? 0;
}

describe("the simulated compute of a proof, by scheme", () => {
  for (const box of [2, 3] as const) {
    it(`${box * box}x${box * box}: scheme 4 is above the Groth16 schemes, above its verifier alone and within half of 1.4 million`, async () => {
      const groth = await unitsOf(1, box);
      const plonk = await unitsOf(4, box);
      expect(plonk).toBeGreaterThan(groth);
      expect(plonk).toBeGreaterThan(VERIFIER_ALONE[box]);
      expect(plonk).toBeLessThanOrEqual(700_000);
      expect(await unitsOf(2, box)).toBe(groth);
      expect(await unitsOf(3, box)).toBe(groth);
    });

    it(`${box * box}x${box * box}: the simulated figure is the one the app shows for the scheme (docs/compute.md ${DOCS_PLONK_SUBMIT_UNITS[box]})`, async () => {
      const plonk = await unitsOf(4, box);
      // The simulation's rows are rounded up (to 100 units or so): within 1,000 of the figure shown.
      const shown = measuredFor(schemeByKey("plonk-gnark").figures.verifyCompute, box) ?? 0;
      expect(Math.abs(plonk - shown)).toBeLessThanOrEqual(1_000);
      expect(Math.abs(plonk - DOCS_PLONK_SUBMIT_UNITS[box])).toBeLessThanOrEqual(1_000);
    });
  }

  it("a create of scheme 4 costs about 4,576 units more than one of scheme 1 (docs/compute.md), the others the same", async () => {
    const createUnits = async (scheme: number) => {
      const from = sim.events.length;
      await sim.gw.createBounty(
        createInput(puzzle(2, 41), {
          mode: "proof",
          scheme,
          winners: 1,
          prize: { asset: "SOL", perWinner: 10_000_000n },
          schedule: { expiresIn: 3_600 },
        }),
        { signer: await sim.signer() },
      );
      const landed = sim.events
        .slice(from)
        .find((e) => e.type === "tx.processed" || e.type === "tx.confirmed");
      const units = landed && "computeUnits" in landed ? landed.computeUnits : null;
      expect(units, `scheme ${scheme}`).not.toBeNull();
      return units ?? 0;
    };
    const one = await createUnits(1);
    expect(await createUnits(2)).toBe(one);
    expect(await createUnits(3)).toBe(one);
    expect(Math.abs((await createUnits(4)) - one - 4_576)).toBeLessThanOrEqual(150);
  });
});
