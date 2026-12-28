// A full winners list of 32 (spec 5.8, 7.2 "Compute limit"): revealed in ascending, descending and
// random order of sequence number, with the claim in the same transaction and without it, claimed at
// every position, then closed. Every transaction must succeed with the limit the SDK sets.

import { afterAll, describe, expect, it } from "vitest";
import { ASSET_KINDS } from "../support/svm/assets.ts";
import { type Row, runFullList, table } from "../support/svm/compute.ts";

const all: Row[] = [];

describe("full winners list", () => {
  for (const kind of ASSET_KINDS) {
    for (const order of ["ascending", "descending", "random"] as const) {
      for (const withClaim of [true, false]) {
        it(`${kind}: 32 winners revealed ${order}, ${withClaim ? "with the claim" : "claimed afterwards"}`, async () => {
          const { rows, problems } = await runFullList(kind, 2, order, withClaim);
          all.push(...rows);
          expect(rows.filter((r) => r.label.startsWith("reveal")).length).toBeGreaterThan(0);
          expect(problems).toEqual([]);
        });
      }
    }
  }
  afterAll(() => {
    console.log(table(all));
  });
});
