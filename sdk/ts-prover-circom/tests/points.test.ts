/**
 * The point encoding of `src/points.ts` against points that gnark-crypto wrote
 * (`tests/support/points.json`, made by `circuits/gnark/cmd/point-vectors`):
 * both signs of y in G1 and in G2, the negation, and what the encoder refuses.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  concat,
  g1Bytes,
  g1Compressed,
  g2Bytes,
  g2Compressed,
  negateG1,
  negateG2,
} from "../src/points.ts";
import { g1FromCompressed, g2FromCompressed, P } from "./support/zcash.ts";

interface Vectors {
  g1: { point: [string, string, string]; compressed: string; raw: string }[];
  g2: {
    point: [[string, string], [string, string], [string, string]];
    compressed: string;
    raw: string;
  }[];
}
const vectors: Vectors = JSON.parse(
  readFileSync(new URL("./support/points.json", import.meta.url), "utf8"),
);

/** The element at an index of a list, which the vectors must have. */
function at<T>(list: readonly T[], index: number): T {
  const found = list[index];
  if (found === undefined) throw new Error(`no vector ${index}`);
  return found;
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const SIGN = 0x20;

describe("G1", () => {
  it("has points of both signs among the vectors", () => {
    const signs = new Set(
      vectors.g1.map(({ compressed }) => Number.parseInt(compressed.slice(0, 2), 16) & SIGN),
    );
    expect(signs).toEqual(new Set([0, SIGN]));
  });

  it.each(vectors.g1.map((v, i) => [i, v] as const))(
    "writes vector %i as gnark-crypto does",
    (_, v) => {
      expect(hex(g1Bytes(v.point))).toBe(v.raw);
      expect(hex(g1Compressed(v.point))).toBe(v.compressed);
      // The compressed form is a point that the decoder gets back.
      expect(g1FromCompressed(g1Compressed(v.point))).toEqual(v.point);
    },
  );

  it("negates to the other sign and no other change", () => {
    // The vectors come in pairs: a point and its negation, then the generator.
    for (let i = 0; i + 1 < vectors.g1.length - 1; i += 2) {
      const [p, q] = [at(vectors.g1, i).point, at(vectors.g1, i + 1).point];
      expect(negateG1(p)).toEqual(q);
      expect(negateG1(q)).toEqual(p);
    }
  });

  it("decides the sign at the middle of the field", () => {
    const x = at(vectors.g1, 0).point[0];
    const half = (P - 1n) / 2n;
    // The flag only reads y: x and y need not be a point.
    expect((g1Compressed([x, half.toString(), "1"])[0] as number) & SIGN).toBe(0);
    expect((g1Compressed([x, (half + 1n).toString(), "1"])[0] as number) & SIGN).toBe(SIGN);
    expect((g1Compressed([x, "0", "1"])[0] as number) & SIGN).toBe(0);
    expect((g1Compressed([x, (P - 1n).toString(), "1"])[0] as number) & SIGN).toBe(SIGN);
  });

  it("refuses a point at infinity, one that is not affine, and a coordinate outside the field", () => {
    const [x, y] = at(vectors.g1, 0).point;
    for (const encode of [g1Bytes, g1Compressed]) {
      expect(() => encode(["0", "1", "0"])).toThrow();
      expect(() => encode([x, y, "2"])).toThrow();
      expect(() => encode([P.toString(), y, "1"])).toThrow();
      expect(() => encode([x, (P + 5n).toString(), "1"])).toThrow();
      expect(() => encode(["-1", y, "1"])).toThrow();
    }
  });
});

describe("G2", () => {
  it("has points of both signs among the vectors", () => {
    const signs = new Set(
      vectors.g2.map(({ compressed }) => Number.parseInt(compressed.slice(0, 2), 16) & SIGN),
    );
    expect(signs).toEqual(new Set([0, SIGN]));
  });

  it.each(vectors.g2.map((v, i) => [i, v] as const))(
    "writes vector %i as gnark-crypto does",
    (_, v) => {
      expect(hex(g2Bytes(v.point))).toBe(v.raw);
      expect(hex(g2Compressed(v.point))).toBe(v.compressed);
      expect(g2FromCompressed(g2Compressed(v.point))).toEqual(v.point);
    },
  );

  it("negates to the other sign and no other change", () => {
    for (let i = 0; i + 1 < vectors.g2.length - 1; i += 2) {
      const [p, q] = [at(vectors.g2, i).point, at(vectors.g2, i + 1).point];
      expect(negateG2(p)).toEqual(q);
      expect(negateG2(q)).toEqual(p);
    }
  });

  it("decides the sign by the imaginary part, and by the real part when that is zero", () => {
    const [x, y] = at(vectors.g2, 0).point;
    const half = (P - 1n) / 2n;
    const flag = (y0: bigint, y1: bigint) =>
      (g2Compressed([x, [y0.toString(), y1.toString()], ["1", "0"]])[0] as number) & SIGN;
    // The real part is ignored while the imaginary part is not zero.
    expect(flag(half + 1n, half)).toBe(0);
    expect(flag(0n, half + 1n)).toBe(SIGN);
    expect(flag(P - 1n, 1n)).toBe(0);
    // With a zero imaginary part the real part decides.
    expect(flag(half, 0n)).toBe(0);
    expect(flag(half + 1n, 0n)).toBe(SIGN);
    expect(y).toBeDefined();
  });

  it("writes the imaginary coordinate first", () => {
    const point = at(vectors.g2, 0).point;
    const bytes = g2Bytes(point);
    expect(bytes.length).toBe(192);
    const readBack = (at: number) => BigInt(`0x${hex(bytes.subarray(at, at + 48))}`).toString();
    expect([readBack(0), readBack(48), readBack(96), readBack(144)]).toEqual([
      point[0][1],
      point[0][0],
      point[1][1],
      point[1][0],
    ]);
  });

  it("refuses infinity, a point that is not affine and a coordinate outside the field", () => {
    const [x, y] = at(vectors.g2, 0).point;
    for (const encode of [g2Bytes, g2Compressed]) {
      expect(() => encode([x, y, ["0", "0"]])).toThrow();
      expect(() => encode([x, y, ["1", "1"]])).toThrow();
      expect(() => encode([x, y, ["2", "0"]])).toThrow();
      expect(() => encode([[P.toString(), x[1]], y, ["1", "0"]])).toThrow();
      expect(() => encode([x, [y[0], (P + 1n).toString()], ["1", "0"]])).toThrow();
    }
  });
});

describe("a proof", () => {
  it("is A, B and C compressed, in 192 bytes", () => {
    const a = at(vectors.g1, 0).point;
    const b = at(vectors.g2, 1).point;
    const c = at(vectors.g1, 3).point;
    const proof = concat([g1Compressed(a), g2Compressed(b), g1Compressed(c)]);
    expect(proof.length).toBe(192);
    expect(hex(proof)).toBe(
      at(vectors.g1, 0).compressed + at(vectors.g2, 1).compressed + at(vectors.g1, 3).compressed,
    );
  });
});
