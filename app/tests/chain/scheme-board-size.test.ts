/**
 * Spec 15.2: "The checks in `create_bounty_*`: `schemes` names exactly one known scheme, and that
 * scheme supports the board size." No scheme of the table is restricted to a size today, so the
 * STARK is restricted to 4x4 here.
 */

import { afterEach, beforeEach, describe, it } from "vitest";
import { schemeByKey } from "../../src/chain/index.ts";

import {
  boot,
  createInput,
  expectPrecheck,
  expectProgramError,
  puzzle,
  type Sim,
} from "../helpers/sim.ts";

/**
 * The scheme table's functions read their own array, so a module mock would not reach them: the
 * STARK's `boxSides` is narrowed in place and put back.
 */
const stark = schemeByKey("stark-plonky3") as { boxSides: readonly number[] };
const original = stark.boxSides;

let sim: Sim;
beforeEach(async () => {
  stark.boxSides = [2];
  sim = await boot();
});
afterEach(() => {
  stark.boxSides = original;
  sim.gw.dispose();
});

describe("proof-mode creation and the board size", () => {
  it("refuses a scheme the board size lacks with UnsupportedMode (mode-proof), checked and unchecked", async () => {
    const creator = await sim.signer();
    const input = createInput(puzzle(3, 4), {
      mode: "proof",
      schemes: [5],
      schedule: { expiresIn: 3_600 },
    });
    await expectPrecheck(sim.gw.createBounty(input, { signer: creator }), {
      error: "UnsupportedMode",
      checkId: "mode-proof",
    });
    await expectProgramError(sim.gw.createBounty(input, { signer: creator, unchecked: true }), {
      error: "UnsupportedMode",
      checkId: "mode-proof",
    });
  });

  it("accepts that scheme on the board size it supports, and another scheme on the size it lacks", async () => {
    const creator = await sim.signer();
    await sim.gw.createBounty(
      createInput(puzzle(2, 4), { mode: "proof", schemes: [5], schedule: { expiresIn: 3_600 } }),
      { signer: creator },
    );
    await sim.gw.createBounty(
      createInput(puzzle(3, 5), { mode: "proof", schemes: [0], schedule: { expiresIn: 3_600 } }),
      { signer: creator },
    );
  });
});
