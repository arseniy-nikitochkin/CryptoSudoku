/**
 * The schemes (spec 15.2, 15.4, 15.5, 8 "Figures"): ids 1 to 3 are built (arkworks, gnark, Circom),
 * all Groth16 over BLS12-381 with a 192-byte proof; PLONK and the STARK are previews of the
 * simulation with ids of its own, and 65001 is not used. A figure that is measured is marked as
 * measured, with the numbers of `docs/compute.md` and 15.12, 15.14 and 15.15; Noir with Sunspot is
 * not a candidate.
 */

import { describe, expect, it } from "vitest";
import {
  measuredFor,
  SCHEMES,
  SIMULATION_SCHEME_IDS_FROM,
  schemeById,
  schemeByKey,
} from "../../src/chain/index.ts";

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

  it("have the ids of 15.2, 1 arkworks, 2 gnark, 3 Circom, and the previews 65002 and 65003, with 65001 unused", () => {
    expect(SCHEMES.map((s) => s.id)).toEqual([1, 2, 3, 65_002, 65_003]);
    expect(SCHEMES.map((s) => s.built)).toEqual([true, true, true, false, false]);
    expect(schemeById(65_001)).toBeNull();
    expect(schemeById(0)).toBeNull();
    expect(schemeById(4)).toBeNull();
    expect(schemeById(65_002)?.key).toBe("plonk-gnark");
    expect(schemeById(65_003)?.key).toBe("stark-plonky3");
    for (const s of SCHEMES.filter((x) => !x.built)) {
      expect(s.id).toBeGreaterThanOrEqual(SIMULATION_SCHEME_IDS_FROM);
    }
    for (const s of SCHEMES.filter((x) => x.built)) expect(s.id).toBeLessThan(10);
  });

  it("carry no bitmask: the ids are numbers of a table, not bits", () => {
    for (const s of SCHEMES) expect("bit" in s).toBe(false);
  });

  it("have a key for every board size, the three built ones as 15.2, 15.12, 15.14 and 15.15 say", () => {
    for (const s of SCHEMES.filter((x) => x.built)) expect(s.boxSides).toEqual([2, 3, 4]);
  });

  it("mark the keys of the three built schemes as coming from one party (15.6), so each is for devnet only", () => {
    for (const s of SCHEMES.filter((x) => x.built)) {
      expect(s.onePartySetup).toBe(true);
      expect(s.devnetOnly).toBe(true);
    }
  });
});

/** `docs/compute.md`, `submit_proof_sol` on the devnet build: 4x4, 9x9, 16x16. */
const COMPUTE_DOC = { 2: 90_169, 3: 100_415, 4: 131_027 } as const;
/** `docs/compute.md`, scheme 2 (gnark) at bump 255, the same instruction. */
const COMPUTE_GNARK = { 2: 90_170, 3: 100_416, 4: 131_029 } as const;
/** Spec 15.15 and `docs/compute.md`, scheme 3 (Circom). */
const COMPUTE_CIRCOM = { 2: 90_170, 3: 100_416, 4: 131_030 } as const;
const BOXES = [2, 3, 4] as const;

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

  it("the third scheme's compute is the 90,170, 100,416 and 131,030 units of 15.15, marked as measured", () => {
    const f = schemeByKey("groth16-circom").figures.verifyCompute;
    expect(f).toMatchObject({ known: true, measured: true, unit: "compute-units" });
    for (const box of BOXES) expect(measuredFor(f, box)).toBe(COMPUTE_CIRCOM[box]);
    if (f.measured) expect(f.where).toMatch(/docs\/compute\.md|15\.15/);
  });

  it("the second scheme has its own measurement, 90,170, 100,416 and 131,029 units (docs/compute.md)", () => {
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

  it("PLONK (15.16) has a proof of 624 bytes by design, compute that is no measurement, and no proving time", () => {
    const plonk = schemeByKey("plonk-gnark");
    expect(plonk.label).toBe("PLONK · gnark");
    expect(plonk.figures.proofSize).toMatchObject({ measured: false, min: 624, max: 624 });
    expect(plonk.stub.proofBytes).toBe(624);
    expect(plonk.figures.verifyCompute.measured).toBe(false);
    expect(plonk.stub.placeholder).toBe(true);
    expect(plonk.figures.browserProvingTime.known).toBe(false);
    expect(plonk.built).toBe(false);
  });

  it("the STARK keeps its own figures, as estimates and placeholders, never as measurements", () => {
    const stark = schemeByKey("stark-plonky3");
    expect(stark.stub.proofBytes).toBe(24_000);
    expect(stark.figures.verifyCompute.measured).toBe(false);
    expect(stark.figures.browserProvingTime.known).toBe(false);
  });
});
