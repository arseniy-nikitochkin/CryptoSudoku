import { afterAll, describe, expect, it } from "vitest";
import { SIDES } from "../support/svm/boards.ts";
import { type Row, runMatrix, table } from "../support/svm/compute.ts";

const all: Row[] = [];

describe("compute and size: t22ext", () => {
  for (const side of SIDES) {
    const name = `${side * side}x${side * side}`;
    const run = runMatrix("t22ext", side, 20).then((r) => {
      all.push(...r.rows);
      return r;
    });
    run.catch(() => {});
    it(`${name}: every action lands below the limit the SDK sets, and fits a transaction`, async () => {
      const { rows, problems } = await run;
      expect(rows.length).toBeGreaterThan(0);
      expect(problems).toEqual([]);
    });
    it(`${name}: the limit is not more than three times the units used`, async () => {
      expect((await run).ratios).toEqual([]);
    });
  }
  afterAll(async () => {
    await Promise.allSettled([]);
    console.log(table(all));
  });
});
