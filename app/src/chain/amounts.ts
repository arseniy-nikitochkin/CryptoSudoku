/**
 * Amounts in base units (spec 5.6 "Amounts"): formatting, parsing, and the
 * split of a total into an equal prize per winner, reporting how it rounds.
 */

/** Lamports in one SOL. */
export const LAMPORTS_PER_SOL = 1_000_000_000n;

/** Base units as a decimal string: `formatAmount(1_500_000_000n, 9)` is "1.5". */
export function formatAmount(
  amount: bigint,
  decimals: number,
  options: { readonly maxFractionDigits?: number } = {},
): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  let fraction = decimals > 0 ? (abs % scale).toString().padStart(decimals, "0") : "";
  const max = options.maxFractionDigits;
  if (max !== undefined && fraction.length > max) fraction = fraction.slice(0, max);
  fraction = fraction.replace(/0+$/, "");
  const wholeText = whole.toLocaleString("en-US");
  return `${negative ? "-" : ""}${wholeText}${fraction ? `.${fraction}` : ""}`;
}

/**
 * A decimal string to base units, or null if it is not a non-negative number with at most `decimals` decimals.
 * Spaces and `_` are dropped. A single `,` with no `.` is the decimal point (a phone's keypad in a
 * comma-decimal locale types it); a `,` beside a `.`, or more than one `,`, is ambiguous and gives null.
 */
export function parseAmount(text: string, decimals: number): bigint | null {
  let trimmed = text.replace(/[_\s]/g, "");
  const commas = trimmed.split(",").length - 1;
  if (commas > 1 || (commas === 1 && trimmed.includes("."))) return null;
  if (commas === 1) trimmed = trimmed.replace(",", ".");
  const match = /^(\d*)(?:\.(\d*))?$/.exec(trimmed);
  if (!match || trimmed === "" || trimmed === ".") return null;
  const whole = match[1] ?? "";
  const fraction = match[2] ?? "";
  if (fraction.length > decimals) return null;
  return (
    BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0")
  );
}

/** An equal split of `total` among `winners` (spec 5.6: the SDKs accept a total and report how it rounds). */
export function splitTotal(
  total: bigint,
  winners: number,
): { readonly perWinner: bigint; readonly deposit: bigint; readonly remainder: bigint } {
  const n = BigInt(winners);
  if (n <= 0n) return { perWinner: 0n, deposit: 0n, remainder: total };
  const perWinner = total / n;
  return { perWinner, deposit: perWinner * n, remainder: total - perWinner * n };
}

/** The rent-exempt minimum for an account of `dataBytes` bytes, at Solana's default rate. */
export function rentExemptMinimum(dataBytes: number): bigint {
  // (128 bytes of account overhead + data) × 3,480 lamports per byte-year × 2 years.
  return BigInt(128 + dataBytes) * 6_960n;
}
