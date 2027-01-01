/**
 * The schemes (spec 15.2, 15.4, 15.5, 15.16, 8 "Figures"): ids 1 to 3 are built (arkworks, gnark,
 * Circom), all Groth16 over BLS12-381 with a 192-byte proof; id 4 is PLONK with gnark, built, for 4x4
 * and 9x9, with a 624-byte proof; id 5 is the STARK with Plonky3, built, for 4x4 only, whose proof is
 * uploaded in parts (15.17); ids above 5 are unknown. A figure that is measured is marked as measured, with the numbers of
 * `docs/compute.md` and 15.12, 15.14 to 15.16; Noir with Sunspot is not a candidate.
 */

import { describe, expect, it } from "vitest";
import {
  measuredFor,
  PLONK_EXTRA_UNITS,
  SCHEMES,
  schemeById,
  schemeByKey,
} from "../../src/chain/index.ts";
import { figureRows } from "../../src/features/proof/figures.ts";

const groth = SCHEMES.filter((s) => s.system === "groth16");

describe("the schemes", () => {
  it("are five, in the order of the table, and none is Noir with Sunspot, which proves only over BN254", () => {
    expect(SCHEMES.map((s) => s.key)).toEqual([
      "groth16-arkworks",
      "groth16-gnark",
      "groth16-circom",
      "plonk-gnark",
      "stark-plonky3",
    ]);
    for (const s of SCHEMES) {
      expect(`${s.label} ${s.toolchain} ${s.verifier} ${s.notes.join(" ")}`).not.toMatch(
        /Sunspot|Noir/i,
      );
    }
  });

  it("have the ids of 15.2, 1 arkworks, 2 gnark, 3 Circom, 4 PLONK, 5 the STARK, and no other", () => {
    expect(SCHEMES.map((s) => s.id)).toEqual([1, 2, 3, 4, 5]);
    expect("built" in (SCHEMES[0] ?? {})).toBe(false);
    for (const id of [0, 6, 65_001, 65_002, 65_003, 65_535])
      expect(schemeById(id), String(id)).toBeNull();
    expect(schemeById(4)?.key).toBe("plonk-gnark");
    expect(schemeById(5)?.key).toBe("stark-plonky3");
  });

  it("carry no bitmask: the ids are numbers of a table, not bits", () => {
    for (const s of SCHEMES) expect("bit" in s).toBe(false);
  });

  it("have a key for every board size, the first three as 15.2, 15.12, 15.14 and 15.15 say, and PLONK for 4x4 and 9x9 only (15.16)", () => {
    for (const s of SCHEMES.filter((x) => x.system === "groth16")) {
      expect(s.boxSides).toEqual([2, 3, 4]);
    }
    expect(schemeByKey("plonk-gnark").boxSides).toEqual([2, 3]);
    expect(schemeByKey("stark-plonky3").boxSides).toEqual([2]);
  });

  it("mark the keys of the three Groth16 schemes as coming from one party (15.6), and those of PLONK and the STARK as not, and all five as for devnet only", () => {
    for (const s of SCHEMES) {
      expect(s.onePartySetup, s.key).toBe(s.system === "groth16");
      expect(s.devnetOnly, s.key).toBe(true);
    }
  });
});

/** `docs/compute.md`, `submit_proof_sol` on the devnet build: 4x4, 9x9, 16x16. */
const COMPUTE_DOC = { 2: 90_191, 3: 100_437, 4: 131_050 } as const;
/** `docs/compute.md`, scheme 2 (gnark) at bump 255, the same instruction. */
const COMPUTE_GNARK = { 2: 90_192, 3: 100_438, 4: 131_051 } as const;
/** Spec 15.15 and `docs/compute.md`, scheme 3 (Circom). */
const COMPUTE_CIRCOM = { 2: 90_190, 3: 100_436, 4: 131_049 } as const;
const BOXES = [2, 3, 4] as const;
/** Spec 15.16 "First steps": the built verifier alone, 4x4 and 9x9. */
const PLONK_VERIFIER_ALONE = { 2: 378_000, 3: 405_000 } as const;
/**
 * `docs/compute.md`, scheme 4 (PLONK, gnark): the whole `submit_proof_sol`
 * the app shows. The one place to change the exact numbers in this file.
 */
const DOCS_PLONK_SUBMIT_UNITS = { 2: 382_487, 3: 409_138 } as const;

describe("the Groth16 schemes' figures (15.4, 15.12, 15.14, 15.15, docs/compute.md)", () => {
  it("there are three, each with a 192-byte proof, measured, inline in one transaction, and a stub proof of 192 bytes", () => {
    expect(groth.map((s) => s.key)).toEqual([
      "groth16-arkworks",
      "groth16-gnark",
      "groth16-circom",
    ]);
    for (const s of groth) {
      expect(s.figures.proofSize).toMatchObject({ known: true, measured: true, unit: "bytes" });
      for (const box of BOXES) expect(measuredFor(s.figures.proofSize, box)).toBe(192);
      expect(s.stub.proofBytes).toBe(192);
      expect(s.delivery).toBe("inline");
      expect(s.figures.transactions).toMatchObject({ min: 1, max: 1 });
    }
  });

  it("the first scheme's compute is the program's own, from docs/compute.md, marked as measured with where", () => {
    const f = schemeByKey("groth16-arkworks").figures.verifyCompute;
    expect(f).toMatchObject({ known: true, measured: true, unit: "compute-units" });
    for (const box of BOXES) expect(measuredFor(f, box)).toBe(COMPUTE_DOC[box]);
    if (f.measured) expect(f.where).toMatch(/docs\/compute\.md/);
  });

  it("the third scheme's compute is the 90,190, 100,436 and 131,049 units of 15.15, marked as measured", () => {
    const f = schemeByKey("groth16-circom").figures.verifyCompute;
    expect(f).toMatchObject({ known: true, measured: true, unit: "compute-units" });
    for (const box of BOXES) expect(measuredFor(f, box)).toBe(COMPUTE_CIRCOM[box]);
    if (f.measured) expect(f.where).toMatch(/docs\/compute\.md|15\.15/);
  });

  it("the second scheme has its own measurement, 90,192, 100,438 and 131,051 units (docs/compute.md)", () => {
    const f = schemeByKey("groth16-gnark").figures.verifyCompute;
    expect(f).toMatchObject({ known: true, measured: true, unit: "compute-units" });
    for (const box of BOXES) expect(measuredFor(f, box)).toBe(COMPUTE_GNARK[box]);
    if (f.measured) expect(f.where).toMatch(/docs\/compute\.md/);
  });

  it("the proving times are the ones measured in 15.12, 15.14 and 15.15, in milliseconds", () => {
    const time = (key: Parameters<typeof schemeByKey>[0]) =>
      BOXES.map((box) => measuredFor(schemeByKey(key).figures.browserProvingTime, box));
    expect(time("groth16-arkworks")).toEqual([90, 800, 4_600]);
    expect(time("groth16-gnark")).toEqual([300, 1_300, 6_900]);
    expect(time("groth16-circom")).toEqual([150, 800, 4_200]);
    for (const s of groth) {
      const f = s.figures.browserProvingTime;
      expect(f).toMatchObject({ known: true, measured: true, unit: "seconds" });
      if (f.measured) expect(f.where.length).toBeGreaterThan(10);
    }
  });

  it("name the program's own BLS12-381 verifier, unaudited, and no figure of the old estimates", () => {
    for (const s of groth) {
      expect(s.verifier).toMatch(/BLS12-381 verifier/);
      expect(s.verifier).toMatch(/unaudited/);
      expect(JSON.stringify(s.figures)).not.toMatch(/135,000|165,000|135000|165000/);
    }
  });

  it("PLONK (15.16) has a measured proof of 624 bytes, a measured compute above its verifier alone, and the browser times of 1.3 s and 6.6 s", () => {
    const plonk = schemeByKey("plonk-gnark");
    expect(plonk.label).toBe("PLONK · gnark");
    expect(plonk.system).toBe("plonk");
    expect(plonk.figures.proofSize).toMatchObject({ known: true, measured: true, unit: "bytes" });
    for (const box of [2, 3] as const) expect(measuredFor(plonk.figures.proofSize, box)).toBe(624);
    expect(plonk.stub.proofBytes).toBe(624);
    expect(plonk.delivery).toBe("inline");
    expect(plonk.figures.transactions).toMatchObject({ min: 1, max: 1 });
    // The times of headless Chrome in one thread, in milliseconds; there is no 16x16.
    const time = [2, 3, 4].map((box) =>
      measuredFor(plonk.figures.browserProvingTime, box as 2 | 3 | 4),
    );
    expect(time).toEqual([1_300, 6_600, null]);
    expect(plonk.figures.browserProvingTime).toMatchObject({ measured: true, unit: "seconds" });
  });

  it("PLONK's compute is the whole instruction: above the verifier alone of spec 15.16 (378,000 and 405,000) and within half of a transaction", () => {
    const f = schemeByKey("plonk-gnark").figures.verifyCompute;
    expect(f).toMatchObject({ known: true, measured: true, unit: "compute-units" });
    expect(measuredFor(f, 2) ?? 0).toBeGreaterThan(PLONK_VERIFIER_ALONE[2]);
    expect(measuredFor(f, 3) ?? 0).toBeGreaterThan(PLONK_VERIFIER_ALONE[3]);
    expect(measuredFor(f, 2) ?? 0).toBeLessThanOrEqual(700_000);
    expect(measuredFor(f, 3) ?? 0).toBeLessThanOrEqual(700_000);
    expect(measuredFor(f, 3) ?? 0).toBeGreaterThan(measuredFor(f, 2) ?? 0);
    expect(measuredFor(f, 4)).toBeNull();
    // A size the scheme does not have is shown as none, with its own mark, not as a measurement.
    const rows = figureRows(schemeByKey("plonk-gnark"), 4).filter(
      (r) => r.key === "time" || r.key === "verify",
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect([row.value, row.mark, row.markText], row.key).toEqual([
        "none",
        "none",
        "Not for this size",
      ]);
    }
    if (f.measured) expect(f.where).toMatch(/docs\/compute\.md/);
  });

  it("PLONK's compute is the row of docs/compute.md for scheme 4, and its extra over Groth16 follows from it", () => {
    const f = schemeByKey("plonk-gnark").figures.verifyCompute;
    for (const box of [2, 3] as const) {
      expect(measuredFor(f, box)).toBe(DOCS_PLONK_SUBMIT_UNITS[box]);
      expect(PLONK_EXTRA_UNITS[box]).toBe(DOCS_PLONK_SUBMIT_UNITS[box] - COMPUTE_DOC[box]);
    }
    expect(PLONK_EXTRA_UNITS[4]).toBe(0);
  });

  it("PLONK names the program's own verifier as unaudited, and says in its notes that its keys come from a public ceremony and that it is for devnet only", () => {
    const plonk = schemeByKey("plonk-gnark");
    expect(plonk.verifier).toMatch(/unaudited/);
    expect(plonk.notes.join(" ")).toMatch(/ceremony/i);
    expect(plonk.notes.join(" ")).toMatch(/devnet only/i);
    expect(`${plonk.verifier} ${plonk.notes.join(" ")}`).not.toMatch(/one-party|one party/i);
  });

  it("the STARK (15.17) is uploaded, for 4x4, with a stub proof of 47,092 bytes and the figures of the prototype and of docs/compute.md", () => {
    const stark = schemeByKey("stark-plonky3");
    expect(stark.delivery).toBe("chunked");
    expect(stark.stub.proofBytes).toBe(47_092);
    expect(stark.stub.chunkBytes).toBe(967);
    expect(stark.setup).toBe("none");
    expect(measuredFor(stark.figures.verifyCompute, 2)).toBe(508_802);
    expect(measuredFor(stark.figures.verifyCompute, 3)).toBeNull();
    expect(measuredFor(stark.figures.browserProvingTime, 2)).toBe(600);
    expect(stark.figures.proofSize).toMatchObject({ measured: true, unit: "bytes" });
    expect(`${stark.verifier} ${stark.notes.join(" ")}`).toMatch(/unaudited/);
    expect(stark.notes.join(" ")).toMatch(/deposit for the upload comes back with the prize/);
  });

  it("the STARK's transactions are an estimate from spec 15.17, never a measurement: 51 for the proof of 47,092 bytes", () => {
    const f = schemeByKey("stark-plonky3").figures.transactions;
    expect(f.measured).toBe(false);
    expect(f).toMatchObject({
      known: true,
      measured: false,
      unit: "transactions",
      min: 51,
      max: 51,
      source: "spec 15.17",
    });
    // One that opens, ceil(47,092 / 967) = 49 parts, one that verifies and pays.
    expect(1 + Math.ceil(47_092 / 967) + 1).toBe(51);
  });
});
