import { createHash } from "node:crypto";
import { getAddressDecoder, getAddressEncoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  bytesEqual,
  COMMIT_DOMAIN,
  commitmentPreimage,
  computeCommitment,
  fromHex,
  toHex,
} from "../../src/chain/index.ts";
import { SIDES, solved } from "../helpers/boards.ts";

const decode = getAddressDecoder();
const addr = (fill: number) => decode.decode(new Uint8Array(32).fill(fill));
const encode = getAddressEncoder();

/** The commitment of spec 5.5, computed here with node:crypto, independent of the app. */
function reference(bounty: string, solver: string, solution: Uint8Array): string {
  const hash = createHash("sha256");
  hash.update(new TextEncoder().encode("sudoku-bounty/commit/v1"));
  hash.update(Uint8Array.from(encode.encode(bounty as never)));
  hash.update(Uint8Array.from(encode.encode(solver as never)));
  hash.update(Uint8Array.from(solution));
  return hash.digest("hex");
}

describe("commitment (spec 5.5)", () => {
  it("the domain is the spec's string", () => {
    expect(COMMIT_DOMAIN).toBe("sudoku-bounty/commit/v1");
  });

  it("matches SHA-256(domain || bounty || solver || solution) for every board size", async () => {
    for (const box of SIDES) {
      for (let seed = 1; seed <= 3; seed++) {
        const solution = solved(box, seed);
        const bounty = addr(seed);
        const solver = addr(seed + 100);
        const digest = await computeCommitment(bounty, solver, solution);
        expect(digest).toHaveLength(32);
        expect(toHex(digest)).toBe(reference(bounty, solver, solution));
      }
    }
  });

  it("matches a fixed vector (digest computed once with node:crypto from the spec's formula)", async () => {
    const bounty = addr(1);
    const solver = addr(2);
    const solution = Uint8Array.from({ length: 16 }, (_, i) => (i % 4) + 1);
    const hex = toHex(await computeCommitment(bounty, solver, solution));
    expect(hex).toBe(reference(bounty, solver, solution));
    expect(hex).toMatch(/^[0-9a-f]{64}$/);
    // Pin the value so a change of the preimage layout is caught even if both sides change together.
    const fixed = createHash("sha256")
      .update("sudoku-bounty/commit/v1")
      .update(new Uint8Array(32).fill(1))
      .update(new Uint8Array(32).fill(2))
      .update(solution)
      .digest("hex");
    expect(hex).toBe(fixed);
    expect(hex).toBe("dbcf262877a36e00af39446b00d8160bf22628f772643d816f2ff4373e62b581");
  });

  it("the preimage is the domain, 32 bytes, 32 bytes, then the solution, in that order", () => {
    const solution = Uint8Array.from([1, 2, 3, 4]);
    const pre = commitmentPreimage(addr(7), addr(9), solution);
    const domain = new TextEncoder().encode("sudoku-bounty/commit/v1");
    expect(pre).toHaveLength(domain.length + 64 + 4);
    expect([...pre.slice(0, domain.length)]).toEqual([...domain]);
    expect([...pre.slice(domain.length, domain.length + 32)]).toEqual(new Array(32).fill(7));
    expect([...pre.slice(domain.length + 32, domain.length + 64)]).toEqual(new Array(32).fill(9));
    expect([...pre.slice(domain.length + 64)]).toEqual([1, 2, 3, 4]);
  });

  it("changes with the bounty, the solver and any solution byte", async () => {
    const solution = solved(2, 1);
    const base = toHex(await computeCommitment(addr(1), addr(2), solution));
    expect(toHex(await computeCommitment(addr(3), addr(2), solution))).not.toBe(base);
    expect(toHex(await computeCommitment(addr(1), addr(3), solution))).not.toBe(base);
    expect(toHex(await computeCommitment(addr(2), addr(1), solution))).not.toBe(base);
    for (let i = 0; i < solution.length; i++) {
      const other = solution.slice();
      other[i] = ((other[i] as number) % 4) + 1;
      expect(toHex(await computeCommitment(addr(1), addr(2), other))).not.toBe(base);
    }
  });

  it("hex helpers round trip and reject bad input", () => {
    const bytes = Uint8Array.from([0, 1, 254, 255]);
    expect(toHex(bytes)).toBe("0001feff");
    expect([...fromHex("0001FEFF")]).toEqual([...bytes]);
    expect(() => fromHex("abc")).toThrow(RangeError);
    expect(() => fromHex("zz")).toThrow(RangeError);
    expect(bytesEqual(bytes, bytes.slice())).toBe(true);
    expect(bytesEqual(bytes, Uint8Array.from([0, 1, 254]))).toBe(false);
  });
});
