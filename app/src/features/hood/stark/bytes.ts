/**
 * Byte helpers for the toy STARK: SHA-256 through WebCrypto, hex, and the
 * encoding of field elements (2 bytes, little-endian, because 256 does not
 * fit in one byte).
 */

/** Bytes of one encoded field element. */
export const ELEMENT_BYTES = 2;

/** Bytes of a SHA-256 digest. */
export const HASH_BYTES = 32;

/** SHA-256 of `data`, through `globalThis.crypto.subtle` (browsers, Workers, Node). */
export async function sha256(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", data));
}

/** The parts, one after the other. */
export function concat(...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  let length = 0;
  for (const p of parts) length += p.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Lower-case hex. */
export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += HEX[b];
  return out;
}

const HEX = Array.from({ length: 256 }, (_, b) => b.toString(16).padStart(2, "0"));

/** Field elements as 2-byte little-endian words. */
export function encodeElements(values: readonly number[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(values.length * ELEMENT_BYTES);
  values.forEach((v, i) => {
    out[i * ELEMENT_BYTES] = v & 0xff;
    out[i * ELEMENT_BYTES + 1] = (v >>> 8) & 0xff;
  });
  return out;
}

/** A 32-bit unsigned integer, big-endian. */
export function encodeU32(value: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0, false);
  return out;
}

/** The first 4 bytes as a big-endian unsigned integer. */
export function readU32(bytes: Uint8Array): number {
  return (
    (((bytes[0] ?? 0) << 24) |
      ((bytes[1] ?? 0) << 16) |
      ((bytes[2] ?? 0) << 8) |
      (bytes[3] ?? 0)) >>>
    0
  );
}

/** Leading zero bits of a digest. */
export function leadingZeroBits(bytes: Uint8Array): number {
  let bits = 0;
  for (const b of bytes) {
    if (b === 0) {
      bits += 8;
      continue;
    }
    bits += Math.clz32(b) - 24;
    break;
  }
  return bits;
}
