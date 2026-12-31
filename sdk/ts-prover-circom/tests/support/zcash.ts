/**
 * Reads the compressed points of the Zcash specification (spec 15.11) without
 * snarkjs, by taking the square root of the curve equation, so that a test can
 * check a proof's bytes with snarkjs's verifier.
 */

export const P =
  0x1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaabn;

const mod = (x: bigint) => ((x % P) + P) % P;

function power(base: bigint, exponent: bigint): bigint {
  let [result, b, e] = [1n, mod(base), exponent];
  while (e > 0n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return result;
}

function sqrt(a: bigint): bigint | null {
  const root = power(a, (P + 1n) / 4n);
  return (root * root) % P === mod(a) ? root : null;
}

const larger = (y: bigint) => y > (P - 1n) / 2n;

function number(bytes: Uint8Array): bigint {
  return bytes.reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
}

/** The flags in the top three bits: compressed, infinity, larger y. */
function flags(bytes: Uint8Array) {
  const top = bytes[0] as number;
  return { compressed: !!(top & 0x80), infinity: !!(top & 0x40), larger: !!(top & 0x20) };
}

function coordinate(bytes: Uint8Array): bigint {
  const copy = Uint8Array.from(bytes);
  copy[0] = (copy[0] as number) & 0x1f;
  const value = number(copy);
  if (value >= P) throw new Error("a coordinate is not below the prime");
  return value;
}

/** A point in the form snarkjs takes: decimal strings, `z` 1. */
export function g1FromCompressed(bytes: Uint8Array) {
  if (bytes.length !== 48) throw new Error("a G1 point has 48 bytes");
  const f = flags(bytes);
  if (!f.compressed || f.infinity) throw new Error("not a finite compressed point");
  const x = coordinate(bytes);
  const y = sqrt(mod(x ** 3n + 4n));
  if (y === null) throw new Error("x is not on the curve");
  return [x.toString(), (larger(y) === f.larger ? y : mod(-y)).toString(), "1"] as const;
}

type Fp2 = readonly [bigint, bigint];

function fp2Sqrt([a0, a1]: Fp2): Fp2 | null {
  if (a1 === 0n) {
    const root = sqrt(a0);
    if (root !== null) return [root, 0n];
    const imaginary = sqrt(mod(-a0));
    return imaginary === null ? null : [0n, imaginary];
  }
  const alpha = sqrt(mod(a0 * a0 + a1 * a1));
  if (alpha === null) return null;
  const half = (P + 1n) / 2n;
  for (const candidate of [mod((a0 + alpha) * half), mod((a0 - alpha) * half)]) {
    const x0 = sqrt(candidate);
    if (x0 === null || x0 === 0n) continue;
    const x1 = mod(a1 * power(2n * x0, P - 2n));
    if (mod(x0 * x0 - x1 * x1) === mod(a0) && mod(2n * x0 * x1) === mod(a1)) return [x0, x1];
  }
  return null;
}

const mul = ([a0, a1]: Fp2, [b0, b1]: Fp2): Fp2 => [mod(a0 * b0 - a1 * b1), mod(a0 * b1 + a1 * b0)];

export function g2FromCompressed(bytes: Uint8Array) {
  if (bytes.length !== 96) throw new Error("a G2 point has 96 bytes");
  const f = flags(bytes);
  if (!f.compressed || f.infinity) throw new Error("not a finite compressed point");
  const x1 = coordinate(bytes.subarray(0, 48));
  const x0 = number(bytes.subarray(48));
  if (x0 >= P) throw new Error("a coordinate is not below the prime");
  const x: Fp2 = [x0, x1];
  const cube = mul(mul(x, x), x);
  const y = fp2Sqrt([mod(cube[0] + 4n), mod(cube[1] + 4n)]);
  if (y === null) throw new Error("x is not on the curve");
  const isLarger = y[1] === 0n ? larger(y[0]) : larger(y[1]);
  const chosen: Fp2 = isLarger === f.larger ? y : [mod(-y[0]), mod(-y[1])];
  return [
    [x0.toString(), x1.toString()],
    [chosen[0].toString(), chosen[1].toString()],
    ["1", "0"],
  ] as const;
}
