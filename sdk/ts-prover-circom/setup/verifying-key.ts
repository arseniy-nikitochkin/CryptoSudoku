/** Writes a verifying key as the program reads it (spec 15.11, 15.15). */

import type { Curve, Groth16VerifyingKey, Group } from "snarkjs";
import { concat, type G1, type G2, g1Bytes, g2Bytes, negateG1, negateG2 } from "../src/points.ts";

/**
 * The key, uncompressed: -alpha, beta, -gamma, -delta, then one point for the
 * constant and one per public input. Throws for a key that the program must not
 * be given: one with another number of points than the board size needs, with a
 * point at infinity, off its curve or outside its subgroup, or from a setup that
 * someone did not contribute to, for which anyone can forge proofs.
 */
export function verifyingKeyBytes(
  boxSide: number,
  key: Groth16VerifyingKey,
  curve: Curve,
): Uint8Array<ArrayBuffer> {
  const inputs = Math.ceil(32 / 31) + Math.ceil(boxSide ** 4 / 31);
  if (key.IC.length !== inputs + 1) throw new Error("The key is for another board size.");
  const { vk_alpha_1: alpha, vk_beta_2: beta, vk_gamma_2: gamma, vk_delta_2: delta } = key;
  for (const point of [alpha, ...key.IC]) check(curve, curve.G1, point);
  for (const point of [beta, gamma, delta]) check(curve, curve.G2, point);
  // Without a contribution delta is where the setup starts, at gamma, and so are
  // alpha and beta, at the generators.
  if (same(curve.G2, delta, gamma)) throw new Error("Nobody contributed to this key.");
  if (isGenerator(curve.G1, alpha) || isGenerator(curve.G2, beta)) {
    throw new Error("Nobody contributed to the powers of tau of this key.");
  }
  return concat([
    g1Bytes(negateG1(alpha)),
    g2Bytes(beta),
    g2Bytes(negateG2(gamma)),
    g2Bytes(negateG2(delta)),
    ...key.IC.map(g1Bytes),
  ]);
}

function check(curve: Curve, group: Group, point: G1 | G2): void {
  const parsed = parse(group, point);
  if (group.isZero(parsed)) throw new Error("A point of the key is at infinity.");
  if (!group.isValid(parsed)) throw new Error("A point of the key is not on its curve.");
  if (!group.isZero(group.timesScalar(parsed, curve.r))) {
    throw new Error("A point of the key is outside its subgroup.");
  }
}

/** Compares up to the sign, which is not a secret. */
function same(group: Group, a: G1 | G2, b: G1 | G2): boolean {
  const [left, right] = [parse(group, a), parse(group, b)];
  return group.eq(left, right) || group.eq(left, group.neg(right));
}

function isGenerator(group: Group, point: G1 | G2): boolean {
  const parsed = parse(group, point);
  return group.eq(parsed, group.g) || group.eq(parsed, group.neg(group.g));
}

function parse(group: Group, point: G1 | G2): Uint8Array {
  return group.fromObject(
    point.map((part) => (typeof part === "string" ? BigInt(part) : part.map(BigInt))),
  );
}
