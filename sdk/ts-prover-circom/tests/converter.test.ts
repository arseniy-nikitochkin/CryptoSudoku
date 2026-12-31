/**
 * The key converter `setup/verifying-key.ts` (spec 11, 15.11, 15.15): it writes
 * the committed key from the committed proving key and refuses, one by one, every
 * key that the program must not be given.
 */

import { readFileSync } from "node:fs";
import type { Groth16VerifyingKey } from "snarkjs";
import { afterAll, describe, expect, it } from "vitest";
import { verifyingKeyBytes } from "../setup/verifying-key.ts";
import { BOX_SIDES, type Box } from "./support/board.ts";
import { bls, closeCurve, exportedKey, MARKER, programKeyPath } from "./support/keys.ts";
import { P } from "./support/zcash.ts";

type G1 = [string, string, string];
type G2 = [[string, string], [string, string], [string, string]];
interface Vectors {
  g1: { point: G1 }[];
  g2: { point: G2 }[];
  g1OutsideSubgroup: { point: G1 };
  g2OutsideSubgroup: { point: G2 };
}
const vectors: Vectors = JSON.parse(
  readFileSync(new URL("./support/points.json", import.meta.url), "utf8"),
);
const GENERATOR_1 = (vectors.g1.at(-1) as { point: G1 }).point;
const GENERATOR_2 = (vectors.g2.at(-1) as { point: G2 }).point;
const NEGATIVE_GENERATOR_1 = negate1(GENERATOR_1);
const NEGATIVE_GENERATOR_2 = negate2(GENERATOR_2);

function negate1([x, y, z]: G1): G1 {
  return [x, ((P - BigInt(y)) % P).toString(), z];
}
function negate2([x, [y0, y1], z]: G2): G2 {
  return [x, [((P - BigInt(y0)) % P).toString(), ((P - BigInt(y1)) % P).toString()], z];
}

const INFINITY_1: G1 = ["0", "1", "0"];
const INFINITY_2: G2 = [
  ["0", "0"],
  ["1", "0"],
  ["0", "0"],
];

const clone = (key: Groth16VerifyingKey) => structuredClone(key) as Mutable;
interface Mutable {
  vk_alpha_1: G1;
  vk_beta_2: G2;
  vk_gamma_2: G2;
  vk_delta_2: G2;
  IC: G1[];
}

afterAll(closeCurve);

describe.each(BOX_SIDES)("the converter for box side %i", (box: Box) => {
  const convert = async (key: Groth16VerifyingKey | Mutable) =>
    verifyingKeyBytes(box, key as Groth16VerifyingKey, await bls());

  it("writes the committed key, behind the marker, from the committed proving key", async () => {
    const written = await convert(await exportedKey(box));
    const file = readFileSync(programKeyPath(box));
    expect(file.subarray(0, MARKER.length).toString("latin1")).toBe(MARKER);
    expect(Buffer.from(written).equals(file.subarray(MARKER.length))).toBe(true);
    // Spec 15.11: -alpha, beta, -gamma, -delta, then one G1 point per input and the constant.
    const inputs = { 2: 3, 3: 5, 4: 11 }[box];
    expect(written.length).toBe(96 + 3 * 192 + 96 * (inputs + 1));
  });

  it("refuses a key for another board size, with one point too many or too few", async () => {
    const base = await exportedKey(box);
    const few = clone(base);
    few.IC.pop();
    const many = clone(base);
    many.IC.push(many.IC[0] as G1);
    const none = clone(base);
    none.IC = [];
    for (const key of [few, many, none]) {
      await expect(convert(key)).rejects.toThrow("The key is for another board size.");
    }
    for (const other of BOX_SIDES) {
      if (other === box) continue;
      const curve = await bls();
      expect(() => verifyingKeyBytes(other, base, curve)).toThrow(
        "The key is for another board size.",
      );
    }
  });

  it("refuses delta equal to gamma, as the key of a setup nobody contributed to has it", async () => {
    const base = await exportedKey(box);
    const same = clone(base);
    same.vk_delta_2 = structuredClone(same.vk_gamma_2);
    await expect(convert(same)).rejects.toThrow("Nobody contributed to this key.");
    // The sign of a point is not a secret: the negation is the same key.
    const negated = clone(base);
    negated.vk_delta_2 = negate2(negated.vk_gamma_2);
    await expect(convert(negated)).rejects.toThrow("Nobody contributed to this key.");
  });

  it("refuses alpha or beta at the generator, as the key of powers of tau nobody contributed to has them", async () => {
    const base = await exportedKey(box);
    for (const alpha of [GENERATOR_1, NEGATIVE_GENERATOR_1]) {
      const key = clone(base);
      key.vk_alpha_1 = structuredClone(alpha);
      await expect(convert(key)).rejects.toThrow(
        "Nobody contributed to the powers of tau of this key.",
      );
    }
    for (const beta of [GENERATOR_2, NEGATIVE_GENERATOR_2]) {
      const key = clone(base);
      key.vk_beta_2 = structuredClone(beta);
      await expect(convert(key)).rejects.toThrow(
        "Nobody contributed to the powers of tau of this key.",
      );
    }
  });

  it("refuses every point that is at infinity, off its curve or outside its subgroup", async () => {
    const base = await exportedKey(box);
    const count = base.IC.length;
    const offCurve1 = (point: G1): G1 => [point[0], ((BigInt(point[1]) + 1n) % P).toString(), "1"];
    const offCurve2 = (point: G2): G2 => [
      point[0],
      [((BigInt(point[1][0]) + 1n) % P).toString(), point[1][1]],
      ["1", "0"],
    ];

    // The test points are what they are meant to be, by the library's own checks.
    const curve = await bls();
    const parse1 = (p: G1) => curve.G1.fromObject(p.map(BigInt));
    const parse2 = (p: G2) => curve.G2.fromObject(p.map((c) => c.map(BigInt)));
    const bad1 = vectors.g1OutsideSubgroup.point;
    const bad2 = vectors.g2OutsideSubgroup.point;
    expect(curve.G1.isValid(parse1(bad1))).toBe(true);
    expect(curve.G1.isZero(curve.G1.timesScalar(parse1(bad1), curve.r))).toBe(false);
    expect(curve.G2.isValid(parse2(bad2))).toBe(true);
    expect(curve.G2.isZero(curve.G2.timesScalar(parse2(bad2), curve.r))).toBe(false);
    expect(curve.G1.isValid(parse1(offCurve1(base.vk_alpha_1 as G1)))).toBe(false);
    expect(curve.G2.isValid(parse2(offCurve2(base.vk_beta_2 as G2)))).toBe(false);

    const slots: {
      name: string;
      g2: boolean;
      set: (key: Mutable, point: G1 & G2) => void;
      get: (key: Mutable) => G1 | G2;
    }[] = [
      {
        name: "alpha",
        g2: false,
        set: (k, p) => (k.vk_alpha_1 = p as G1),
        get: (k) => k.vk_alpha_1,
      },
      {
        name: "beta",
        g2: true,
        set: (k, p) => (k.vk_beta_2 = p as unknown as G2),
        get: (k) => k.vk_beta_2,
      },
      {
        name: "gamma",
        g2: true,
        set: (k, p) => (k.vk_gamma_2 = p as unknown as G2),
        get: (k) => k.vk_gamma_2,
      },
      {
        name: "delta",
        g2: true,
        set: (k, p) => (k.vk_delta_2 = p as unknown as G2),
        get: (k) => k.vk_delta_2,
      },
    ];
    for (let i = 0; i < count; i++) {
      slots.push({
        name: `IC[${i}]`,
        g2: false,
        set: (k, p) => (k.IC[i] = p as G1),
        get: (k) => k.IC[i] as G1,
      });
    }
    for (const slot of slots) {
      const cases: [string, G1 | G2, string][] = [
        ["at infinity", slot.g2 ? INFINITY_2 : INFINITY_1, "A point of the key is at infinity."],
        [
          "off its curve",
          slot.g2 ? offCurve2(slot.get(clone(base)) as G2) : offCurve1(slot.get(clone(base)) as G1),
          "A point of the key is not on its curve.",
        ],
        [
          "outside its subgroup",
          slot.g2 ? bad2 : bad1,
          "A point of the key is outside its subgroup.",
        ],
      ];
      for (const [what, point, message] of cases) {
        const key = clone(base);
        slot.set(key, structuredClone(point) as G1 & G2);
        await expect(convert(key), `${slot.name} ${what}`).rejects.toThrow(message);
      }
    }
  });
});
