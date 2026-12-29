/**
 * Spec 7.2 "Pending commits": a record that could not be written stops the commit before anything
 * is sent, and the entry is not rewritten, because another process may be recording on it.
 */

import { describe, expect, it } from "vitest";
import { SolutionStoreError } from "../../src/index.ts";
import { rejection, SOLUTION_A } from "../support/fake/fixtures.ts";
import { clientFor, scenario } from "../support/fake/scenario.ts";

describe("a store that refuses the pending record", () => {
  it("stops the commit before anything is sent, and the store sees no clearPending", async () => {
    const s = await scenario();
    s.store.refuse("addPending", 1);
    const error = await rejection(
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(error).toBeInstanceOf(SolutionStoreError);
    expect((error as SolutionStoreError).operation).toBe("pending");
    expect(s.world.sent).toHaveLength(0);
    expect(s.store.ops.filter((o) => o.op === "clearPending")).toEqual([]);
    const stored = await s.store.inner.list();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.pending).toEqual([]);
  });
});
