import { type Address, getAddressDecoder, getAddressEncoder } from "@solana/kit";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/**
 * Another valid address whose first four and last four characters are the
 * same as `address`'s, so that a shortened display of the two is identical.
 * The address is a base-58 number: adding a multiple of 58^4 leaves its last
 * four digits alone and, for a small multiple, its first digits too.
 */
export function lookalike(address: Address, step = 7n): Address {
  const bytes = getAddressEncoder().encode(address);
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  n += 58n ** 4n * step;
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  const other = getAddressDecoder().decode(out);
  if (
    other === address ||
    other.slice(0, 4) !== address.slice(0, 4) ||
    other.slice(-4) !== address.slice(-4) ||
    ![...other].every((c) => ALPHABET.includes(c))
  )
    throw new Error("no lookalike for this address");
  return other;
}
