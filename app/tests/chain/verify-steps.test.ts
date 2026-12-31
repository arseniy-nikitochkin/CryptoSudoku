/**
 * The STARK stub's verification follows its compute (spec 8 "Proof-mode
 * preview in phase 1"): about 9.4 million compute units (15.7) in steps of at
 * most 1.2 million, so 8 steps; an inline scheme verifies in the one
 * transaction that also pays.
 */

import { describe, expect, it } from "vitest";
import {
  MAX_COMPUTE_UNITS_PER_TRANSACTION,
  SCHEMES,
  schemeByKey,
  VERIFY_STEP_COMPUTE_LIMIT,
  verifyStepsFor,
} from "../../src/chain/index.ts";
import { verifyStepTopic } from "../../src/features/proof/figures.ts";

const STARK_TOTAL = 9_400_000;
const stark = () => schemeByKey("stark-plonky3");

describe("the step limit", () => {
  it("is 1.2 million, within one transaction's 1.4 million", () => {
    expect(VERIFY_STEP_COMPUTE_LIMIT).toBe(1_200_000);
    expect(MAX_COMPUTE_UNITS_PER_TRANSACTION).toBe(1_400_000);
    expect(VERIFY_STEP_COMPUTE_LIMIT).toBeLessThanOrEqual(MAX_COMPUTE_UNITS_PER_TRANSACTION);
  });
});

describe("verifyStepsFor", () => {
  it("rounds the total over the limit up", () => {
    expect(verifyStepsFor(STARK_TOTAL)).toBe(8);
    expect(verifyStepsFor(1_200_000)).toBe(1);
    expect(verifyStepsFor(1_200_001)).toBe(2);
    expect(verifyStepsFor(2_400_000)).toBe(2);
    expect(verifyStepsFor(2_400_001)).toBe(3);
    expect(verifyStepsFor(9_600_000)).toBe(8);
    expect(verifyStepsFor(9_600_001)).toBe(9);
  });

  it("is never below one step", () => {
    expect(verifyStepsFor(0)).toBe(1);
    expect(verifyStepsFor(1)).toBe(1);
    expect(verifyStepsFor(95_000)).toBe(1);
  });
});

describe("the STARK stub", () => {
  it("assumes about 9.4 million compute units in all, over 8 steps", () => {
    const s = stark().stub;
    expect(s.verifyComputeUnits).toBe(STARK_TOTAL);
    expect(s.verifyTransactions).toBe(8);
    expect(s.verifyTransactions).toBe(Math.ceil(STARK_TOTAL / 1_200_000));
  });

  it("uses at most 1.2 million per step, which is within one transaction", () => {
    const s = stark().stub;
    const per = Math.ceil(s.verifyComputeUnits / s.verifyTransactions);
    expect(per).toBeLessThanOrEqual(1_200_000);
    expect(per).toBeLessThanOrEqual(MAX_COMPUTE_UNITS_PER_TRANSACTION);
  });

  it("would break the limit with one step fewer", () => {
    const s = stark().stub;
    const fewer = Math.ceil(s.verifyComputeUnits / (s.verifyTransactions - 1));
    expect(fewer).toBeGreaterThan(1_200_000);
  });

  it("is the only chunked scheme", () => {
    expect(SCHEMES.filter((x) => x.delivery === "chunked").map((x) => x.key)).toEqual([
      "stark-plonky3",
    ]);
  });
});

describe("the inline schemes", () => {
  const inline = SCHEMES.filter((s) => s.delivery === "inline");
  it("are all the others, and there are four: three Groth16 and PLONK", () => {
    expect(inline).toHaveLength(SCHEMES.length - 1);
    expect(inline).toHaveLength(4);
  });
  it.each(inline.map((s) => [s.key, s] as const))(
    "%s verifies in one transaction that fits its compute",
    (_key, s) => {
      expect(s.stub.verifyTransactions).toBe(1);
      expect(s.stub.verifyComputeUnits).toBeGreaterThan(0);
      expect(s.stub.verifyComputeUnits).toBeLessThanOrEqual(MAX_COMPUTE_UNITS_PER_TRANSACTION);
    },
  );
});

describe("the STARK compute figure", () => {
  it("is the 9.4 million of spec 15.7, not the 1.1 to 1.3 million of 15.4", () => {
    const f = stark().figures.verifyCompute;
    expect(f.known).toBe(true);
    expect(f.measured).toBe(false);
    if (!f.known || f.measured) return;
    expect(f.min).toBe(STARK_TOTAL);
    expect(f.max).toBe(STARK_TOTAL);
    expect(f.unit).toBe("compute-units");
    expect(f.source).toBe("spec 15.7");
    expect(f.approximate).toBe(true);
  });

  it("names the two examples of 15.4 beside it, as verifiers of other statements", () => {
    const f = stark().figures.verifyCompute;
    const note = f.note ?? "";
    expect(note).toMatch(/two examples of 15\.4/);
    expect(note).toMatch(/verify in one transaction/);
    expect(note).toMatch(/after their upload/);
    expect(note).toMatch(/1\.1 to 1\.3 million/);
    expect(note).toMatch(/other statements/);
  });
});

describe("verifyStepTopic", () => {
  it("the first step covers the transcript, grinding and the out-of-domain check", () => {
    const t = verifyStepTopic(0, 8);
    expect(t).toMatch(/transcript/i);
    expect(t).toMatch(/grinding/i);
    expect(t).toMatch(/out-of-domain/i);
  });

  it("the last step covers the final polynomial", () => {
    expect(verifyStepTopic(7, 8)).toMatch(/final polynomial/i);
  });

  it("the ones between are query batches, numbered 1 to total minus 2", () => {
    const mids = [1, 2, 3, 4, 5, 6].map((i) => verifyStepTopic(i, 8));
    expect(mids).toEqual([1, 2, 3, 4, 5, 6].map((n) => `Queries, batch ${n} of 6`));
    for (const m of mids) {
      expect(m).not.toMatch(/transcript|final polynomial/i);
    }
  });

  it("gives each of the 8 steps a different topic", () => {
    const topics = Array.from({ length: 8 }, (_, i) => verifyStepTopic(i, 8));
    expect(new Set(topics).size).toBe(8);
  });

  it("two steps: the transcript checks, then the final polynomial", () => {
    expect(verifyStepTopic(0, 2)).toMatch(/transcript/i);
    expect(verifyStepTopic(1, 2)).toMatch(/final polynomial/i);
  });

  it("three steps: one batch of queries between", () => {
    expect(verifyStepTopic(1, 3)).toMatch(/^Queries/);
    expect(verifyStepTopic(1, 3)).not.toMatch(/batch \d+ of/);
  });

  it("a single step, or none, is the whole proof", () => {
    expect(verifyStepTopic(0, 1)).toMatch(/whole proof/i);
    expect(verifyStepTopic(0, 0)).toMatch(/whole proof/i);
  });
});
