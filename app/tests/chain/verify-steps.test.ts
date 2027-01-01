/**
 * Where the STARK is verified (spec 8 "Proof mode", 15.17): in one transaction, the one that also
 * records the winner and pays, after the proof was uploaded in parts. It takes about 0.5 million
 * compute units of a transaction's 1.4 million, so there is no stepwise verification; an inline
 * scheme verifies in its one transaction too. The test replaces the one that expected eight
 * verification steps of 1.2 million units, which the spec no longer has.
 */

import { describe, expect, it } from "vitest";
import { SCHEMES, STARK_SUBMIT_UNITS, schemeByKey } from "../../src/chain/index.ts";
import { MAX_COMPUTE_UNITS_PER_TRANSACTION } from "../../src/chain/program.ts";
import { CHECK_GROUPS } from "../../src/features/hood/stark/titles.ts";
import { figureRows } from "../../src/features/proof/figures.ts";

const stark = () => schemeByKey("stark-plonky3");

describe("the limit of a transaction", () => {
  it("is 1.4 million compute units", () => {
    expect(MAX_COMPUTE_UNITS_PER_TRANSACTION).toBe(1_400_000);
  });
});

describe("the STARK verifies in one transaction", () => {
  it("that of docs/compute.md: 508,802 units for SOL and 510,411 for a token, well within the limit", () => {
    expect(STARK_SUBMIT_UNITS).toEqual({ sol: 508_802, token: 510_411 });
    expect(STARK_SUBMIT_UNITS.token).toBeLessThan(MAX_COMPUTE_UNITS_PER_TRANSACTION / 2);
  });

  it("its compute figure is the whole submit_uploaded_proof_sol instruction, measured, for 4x4 only", () => {
    const f = stark().figures.verifyCompute;
    expect(f).toMatchObject({ known: true, measured: true, unit: "compute-units" });
    if (!f.known || !f.measured) throw new Error("a measurement");
    expect(f.value).toEqual({ 2: 508_802 });
    expect(f.where).toMatch(/submit_uploaded_proof_sol/);
    expect(f.where).toMatch(/docs\/compute\.md/);
  });

  it("the stub has no compute of its own to spread over steps: no stepwise figures in its placeholders", () => {
    expect(Object.keys(stark().stub).sort()).toEqual([
      "chunkBytes",
      "loadProverMs",
      "placeholder",
      "proofBytes",
      "proveMs",
      "serialiseMs",
      "witnessMs",
    ]);
  });

  it("the verifier's checks are four groups, all in that one transaction, in the order of 15.17", () => {
    expect(CHECK_GROUPS.map((g) => g.id)).toEqual([
      "verify-transcript",
      "verify-grinding",
      "verify-folds",
      "verify-paths",
    ]);
  });

  it("the rows of the figures name the compute as a measurement, and the transactions as an estimate of spec 15.17", () => {
    const rows = figureRows(stark(), 2);
    const verify = rows.find((r) => r.key === "verify");
    const transactions = rows.find((r) => r.key === "transactions");
    expect(verify?.mark).toBe("measured");
    expect(transactions?.mark).toBe("estimate");
    expect(transactions?.markText).toBe("Spec 15.17 estimate");
    expect(transactions?.value).toMatch(/51 transactions/);
  });
});

describe("chunked and inline delivery", () => {
  it("the STARK is the only scheme whose proof is uploaded", () => {
    expect(SCHEMES.filter((x) => x.delivery === "chunked").map((x) => x.key)).toEqual([
      "stark-plonky3",
    ]);
  });

  it("the four others are inline, and each checks its proof in the transaction that pays, within its limit", () => {
    const inline = SCHEMES.filter((s) => s.delivery === "inline");
    expect(inline).toHaveLength(4);
    for (const s of inline) {
      expect(s.figures.transactions, s.key).toMatchObject({ min: 1, max: 1 });
      const units = s.figures.verifyCompute;
      if (!units.known || !units.measured) throw new Error("a measurement");
      for (const v of Object.values(units.value as Record<string, number>)) {
        expect(v, s.key).toBeLessThanOrEqual(MAX_COMPUTE_UNITS_PER_TRANSACTION);
      }
    }
  });
});
