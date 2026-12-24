/**
 * Reading a typed amount (spec 5.6 "Amounts", 8 creator form): a decimal
 * string to base units, exact, or null. Underscores and spaces are dropped; a
 * single comma without a dot is the decimal point; a comma beside a dot, or
 * several commas, is ambiguous and refused rather than guessed.
 */

import { describe, expect, it } from "vitest";
import { formatAmount, parseAmount } from "../../src/chain/index.ts";

describe("parseAmount", () => {
  it("reads whole and decimal numbers exactly", () => {
    expect(parseAmount("1", 9)).toBe(1_000_000_000n);
    expect(parseAmount("1.5", 9)).toBe(1_500_000_000n);
    expect(parseAmount("0.000000001", 9)).toBe(1n);
    expect(parseAmount(".5", 6)).toBe(500_000n);
    expect(parseAmount("5.", 6)).toBe(5_000_000n);
    expect(parseAmount("0", 6)).toBe(0n);
    expect(parseAmount("12", 0)).toBe(12n);
  });

  it("does not round: more decimals than the asset has gives null", () => {
    expect(parseAmount("0.0000000001", 9)).toBeNull();
    expect(parseAmount("1.5", 0)).toBeNull();
    expect(parseAmount("1.1234567", 6)).toBeNull();
  });

  it("drops underscores and spaces anywhere", () => {
    expect(parseAmount("1_000", 6)).toBe(1_000_000_000n);
    expect(parseAmount("1 000", 6)).toBe(1_000_000_000n);
    expect(parseAmount("  1 000 . 5_0 ", 6)).toBe(1_000_500_000n);
    expect(parseAmount("1\t000", 0)).toBe(1_000n);
    // Dropping them cannot turn nothing into something.
    expect(parseAmount("_ _", 6)).toBeNull();
    expect(parseAmount("   ", 6)).toBeNull();
  });

  it("takes a single comma without a dot as the decimal point", () => {
    expect(parseAmount("1,5", 9)).toBe(1_500_000_000n);
    expect(parseAmount("0,25", 6)).toBe(250_000n);
    expect(parseAmount(",5", 6)).toBe(500_000n);
    expect(parseAmount("1,", 6)).toBe(1_000_000n);
    expect(parseAmount("1 000,5", 6)).toBe(1_000_500_000n);
    // It is a decimal point, so it obeys the decimals of the asset.
    expect(parseAmount("1,5", 0)).toBeNull();
    expect(parseAmount("1,1234567", 6)).toBeNull();
  });

  it("refuses a comma beside a dot, in either order", () => {
    expect(parseAmount("1,000.5", 6)).toBeNull();
    expect(parseAmount("1.000,5", 6)).toBeNull();
    expect(parseAmount("1,5.", 6)).toBeNull();
    expect(parseAmount(".5,", 6)).toBeNull();
  });

  it("refuses several commas", () => {
    expect(parseAmount("1,000,000", 6)).toBeNull();
    expect(parseAmount("1,,5", 6)).toBeNull();
    expect(parseAmount(",,", 6)).toBeNull();
  });

  it("refuses what is not a non-negative number", () => {
    for (const text of ["", ".", ",", "-1", "+1", "1e3", "abc", "1.2.3", "0x10", "1..5", "١٢"])
      expect(parseAmount(text, 6), JSON.stringify(text)).toBeNull();
  });

  it("holds numbers beyond 2^53 exactly", () => {
    expect(parseAmount("9007199254740993", 0)).toBe(9_007_199_254_740_993n);
    expect(parseAmount("18446744073709551615", 0)).toBe((1n << 64n) - 1n);
  });
});

describe("formatAmount reads back what parseAmount read", () => {
  it("round-trips", () => {
    for (const [text, decimals] of [
      ["1.5", 9],
      ["1,000.000001", 6],
      ["0.000001", 6],
      ["12", 0],
    ] as const) {
      const base = parseAmount(text.replace(",", ""), decimals);
      expect(base).not.toBeNull();
      expect(formatAmount(base as bigint, decimals)).toBe(text);
    }
  });
});
