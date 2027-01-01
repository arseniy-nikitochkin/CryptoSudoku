/**
 * Spec 15.10 "Creation": `scheme` names a scheme this build has a key for, at this board size;
 * anything else, a scheme without a key for the board size included, fails with
 * `UnsupportedScheme`. Spec 9: the simulation refuses "one the board size lacks" the same way.
 * Scheme 4 (PLONK) has keys for 4x4 and 9x9 (15.16); scheme 5 (the STARK) has parameters for 4x4
 * alone (15.17).
 */

import { afterEach, beforeEach, describe, it } from "vitest";
import {
  boot,
  createInput,
  expectPrecheck,
  expectProgramError,
  puzzle,
  type Sim,
} from "../helpers/sim.ts";

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
});
afterEach(() => {
  sim.gw.dispose();
});

describe("proof-mode creation and the board size", () => {
  it.each([
    [5, 3],
    [5, 4],
    [4, 4],
  ] as const)(
    "refuses scheme %i on a board of box side %i with UnsupportedScheme (scheme), checked and unchecked",
    async (scheme, box) => {
      const creator = await sim.signer();
      const input = createInput(puzzle(box, 4), {
        mode: "proof",
        scheme,
        schedule: { expiresIn: 3_600 },
      });
      await expectPrecheck(sim.gw.createBounty(input, { signer: creator }), {
        error: "UnsupportedScheme",
        checkId: "scheme",
      });
      await expectProgramError(sim.gw.createBounty(input, { signer: creator, unchecked: true }), {
        error: "UnsupportedScheme",
        checkId: "scheme",
      });
    },
  );

  it("accepts that scheme on the board size it supports, and another scheme on the size the first lacks", async () => {
    // One account for each: a 16x16 board's rent is more than one account holds.
    for (const [box, scheme] of [
      [2, 5],
      [3, 4],
      [4, 1],
    ] as const) {
      const creator = await sim.signer();
      await sim.gw.createBounty(
        createInput(puzzle(box, 5), { mode: "proof", scheme, schedule: { expiresIn: 3_600 } }),
        { signer: creator },
      );
    }
  });
});
