/**
 * Points of BLS12-381 as the program reads them (spec 15.11): big-endian, with
 * flags in the top bits, as the Zcash specification writes them. snarkjs gives
 * coordinates in decimal, and its own compressed form is another one.
 */

import type { Groth16Proof } from "snarkjs";

export type G1 = Groth16Proof["pi_a"];
export type G2 = Groth16Proof["pi_b"];

/** The prime of the field that coordinates are in. */
const FIELD =
  0x1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaabn;
const COORDINATE_LENGTH = 48;
const COMPRESSED = 0x80;
const LARGER_Y = 0x20;

export function g1Bytes([x, y, z]: G1): Uint8Array {
  finite(z === "1");
  return concat([coordinate(x), coordinate(y)]);
}

export function g2Bytes([x, y, z]: G2): Uint8Array {
  finite(z[0] === "1" && z[1] === "0");
  return concat([x[1], x[0], y[1], y[0]].map(coordinate));
}

export function g1Compressed(point: G1): Uint8Array {
  return compress(g1Bytes(point), isLarger(point[1]));
}

export function g2Compressed(point: G2): Uint8Array {
  const [c0, c1] = point[1];
  return compress(g2Bytes(point), BigInt(c1) === 0n ? isLarger(c0) : isLarger(c1));
}

export function negateG1([x, y, z]: G1): G1 {
  return [x, negate(y), z];
}

export function negateG2([x, y, z]: G2): G2 {
  return [x, [negate(y[0]), negate(y[1])], z];
}

export function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Keeps x and one bit that tells y from its negative. */
function compress(point: Uint8Array, larger: boolean): Uint8Array {
  const x = point.slice(0, point.length / 2);
  x[0] = (x[0] ?? 0) | COMPRESSED | (larger ? LARGER_Y : 0);
  return x;
}

function isLarger(y: string): boolean {
  return BigInt(y) > (FIELD - 1n) / 2n;
}

function negate(y: string): string {
  return ((FIELD - BigInt(y)) % FIELD).toString();
}

function coordinate(decimal: string): Uint8Array {
  let value = BigInt(decimal);
  if (value < 0n || value >= FIELD) throw new Error("A coordinate is not in the field.");
  const out = new Uint8Array(COORDINATE_LENGTH);
  for (let i = COORDINATE_LENGTH - 1; i >= 0; i--) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return out;
}

/** snarkjs writes a point with `z` 1, and the point at infinity with `z` 0. */
function finite(affine: boolean): void {
  if (!affine) throw new Error("A point is at infinity or not in affine form.");
}
