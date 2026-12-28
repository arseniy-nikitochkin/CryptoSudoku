/**
 * The schemes' figures (spec 15.4, 15.5): Groth16 runs over BLS12-381 with a 192-byte compressed
 * proof, 384 bytes not, and about 80,000 to 120,000 compute units; Noir with Sunspot is not a
 * candidate; the other ids are unchanged.
 */

import { describe, expect, it } from "vitest";
import { SCHEMES, schemeByKey } from "../../src/chain/index.ts";

const groth = SCHEMES.filter((s) => s.system === "groth16");

describe("the schemes", () => {
  it("are five, and none is Noir with Sunspot, which proves only over BN254", () => {
    expect(SCHEMES.map((s) => s.key)).toEqual([
      "groth16-arkworks",
      "groth16-circom",
      "groth16-gnark",
      "plonk-circom",
      "stark-plonky3",
    ]);
    for (const s of SCHEMES) {
      expect(`${s.label} ${s.toolchain} ${s.verifier} ${s.notes.join(" ")}`).not.toMatch(
        /Sunspot|Noir/i,
      );
    }
  });

  it("keep their ids and bits, and leave bit 2 unused", () => {
    expect(SCHEMES.map((s) => s.id)).toEqual([0, 1, 3, 4, 5]);
    for (const s of SCHEMES) expect(s.bit).toBe(1 << s.id);
    expect(SCHEMES.some((s) => (s.bit & (1 << 2)) !== 0)).toBe(false);
  });
});

describe("the Groth16 schemes' figures of 15.4", () => {
  it("there are three, each with a 192 to 384 byte proof and a stub proof of 384 bytes", () => {
    expect(groth.map((s) => s.key)).toEqual([
      "groth16-arkworks",
      "groth16-circom",
      "groth16-gnark",
    ]);
    for (const s of groth) {
      expect(s.figures.proofSize).toMatchObject({ known: true, min: 192, max: 384, unit: "bytes" });
      expect(s.stub.proofBytes).toBe(384);
      expect(s.delivery).toBe("inline");
    }
  });

  it("verify for about 80,000 to 120,000 compute units in one transaction, an estimate not a measurement", () => {
    for (const s of groth) {
      expect(s.figures.verifyCompute).toMatchObject({
        known: true,
        min: 80_000,
        max: 120_000,
        unit: "compute-units",
        approximate: true,
        measured: false,
      });
      expect(s.figures.transactions).toMatchObject({ min: 1, max: 1 });
    }
  });

  it("name the program's own BLS12-381 verifier, unaudited, and no figure or note of gnark's own", () => {
    for (const s of groth) {
      expect(s.verifier).toMatch(/BLS12-381 verifier/);
      expect(s.verifier).toMatch(/unaudited/);
    }
    const gnark = schemeByKey("groth16-gnark");
    expect(gnark.figures.verifyCompute).toMatchObject({ min: 80_000, max: 120_000 });
    expect(JSON.stringify(gnark.figures)).not.toMatch(/135,000|165,000|135000|165000/);
  });

  it("PLONK and the STARK keep their own figures", () => {
    expect(schemeByKey("plonk-circom").figures.verifyCompute).toMatchObject({ min: 968_000 });
    expect(schemeByKey("stark-plonky3").stub.proofBytes).toBe(24_000);
  });
});
