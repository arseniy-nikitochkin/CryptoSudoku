/**
 * Seeded pseudo-random numbers for puzzle generation: sfc32, seeded from a
 * string through a 128-bit string hash. The same seed gives the same puzzle
 * on every machine. Not for keys or anything secret.
 */

/** A deterministic source of random numbers. */
export interface Random {
  /** The seed this source was created from. */
  readonly seed: string;
  /** A float in [0, 1). */
  next(): number;
  /** An unsigned 32-bit integer. */
  uint32(): number;
  /** An integer in [0, maxExclusive). */
  int(maxExclusive: number): number;
  /** Shuffles `items` in place (Fisher-Yates) and returns it. */
  shuffle<T>(items: T[]): T[];
  /** One element of a non-empty list. */
  pick<T>(items: readonly T[]): T;
  /** `count` random bytes. */
  bytes(count: number): Uint8Array;
}

/** Four 32-bit words from a string (cyrb128). */
function hashSeed(text: string): [number, number, number, number] {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/** A seeded source; numbers are converted to their decimal string. */
export function createRandom(seed: string | number): Random {
  const seedText = String(seed);
  let [a, b, c, d] = hashSeed(seedText);
  const uint32 = (): number => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    let t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    t = (t + d) | 0;
    c = (c + t) | 0;
    return t >>> 0;
  };
  // Discard the first outputs, which are weakly mixed for similar seeds.
  for (let i = 0; i < 12; i++) uint32();
  const next = () => uint32() / 4294967296;
  const int = (maxExclusive: number) => Math.floor(next() * maxExclusive);
  return {
    seed: seedText,
    next,
    uint32,
    int,
    shuffle<T>(items: T[]): T[] {
      for (let i = items.length - 1; i > 0; i--) {
        const j = int(i + 1);
        const tmp = items[i] as T;
        items[i] = items[j] as T;
        items[j] = tmp;
      }
      return items;
    },
    pick<T>(items: readonly T[]): T {
      if (items.length === 0) throw new RangeError("pick from an empty list");
      return items[int(items.length)] as T;
    },
    bytes(count: number): Uint8Array {
      const out = new Uint8Array(count);
      for (let i = 0; i < count; i++) out[i] = uint32() & 0xff;
      return out;
    },
  };
}

/** A fresh seed: 8 base-36 characters from `crypto.getRandomValues` when present, else `Math.random`. */
export function randomSeed(): string {
  const words = new Uint32Array(2);
  const cryptoApi = (
    globalThis as { crypto?: { getRandomValues?: (array: Uint32Array) => Uint32Array } }
  ).crypto;
  if (cryptoApi?.getRandomValues) cryptoApi.getRandomValues(words);
  else {
    words[0] = Math.floor(Math.random() * 4294967296);
    words[1] = Math.floor(Math.random() * 4294967296);
  }
  const text = (words[0] ?? 0).toString(36) + (words[1] ?? 0).toString(36);
  return text.slice(0, 8).padStart(8, "0");
}
