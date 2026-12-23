/**
 * Formatting helpers. Output is fixed to one locale so that the server and the
 * browser render the same text.
 */

const LOCALE = "en-US";
const integerFormat = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });

/** Lamports in one SOL. */
export const LAMPORTS_PER_SOL = 1_000_000_000n;

/** Groups the digits of an integer: 1234567 -> "1,234,567". */
export function formatInteger(value: number | bigint): string {
  return integerFormat.format(value);
}

/**
 * Formats an amount in base units with a fixed number of decimals, trimming
 * trailing zeros: (1500000000n, 9) -> "1.5". Never rounds up.
 */
export function formatUnits(base: bigint, decimals: number, maxFraction = decimals): string {
  const negative = base < 0n;
  const abs = negative ? -base : base;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  let fraction = (abs % scale).toString().padStart(decimals, "0").slice(0, maxFraction);
  fraction = fraction.replace(/0+$/, "");
  const text = fraction ? `${formatInteger(whole)}.${fraction}` : formatInteger(whole);
  return negative ? `-${text}` : text;
}

/** Formats lamports as SOL: 100000000n -> "0.1 SOL". */
export function formatSol(lamports: bigint, maxFraction = 4): string {
  return `${formatUnits(lamports, 9, maxFraction)} SOL`;
}

/** The board side for a box side: 3 -> "9×9". */
export function formatBoardSize(boxSide: number): string {
  const side = boxSide * boxSide;
  return `${side}×${side}`;
}

/** Shortens a base58 address or a hash: "AbCd…WxYz". */
export function shortenAddress(value: string, chars = 4): string {
  if (value.length <= chars * 2 + 1) return value;
  return `${value.slice(0, chars)}…${value.slice(-chars)}`;
}

const pad2 = (n: number) => n.toString().padStart(2, "0");

/**
 * Formats a remaining time in whole seconds for a countdown:
 * 59 -> "0:59", 3725 -> "1:02:05", 190000 -> "2d 04:46:40". Negative values read as 0.
 */
export function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(s / 86_400);
  const hours = Math.floor((s % 86_400) / 3_600);
  const minutes = Math.floor((s % 3_600) / 60);
  const seconds = s % 60;
  if (days > 0) return `${days}d ${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  if (hours > 0) return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  return `${minutes}:${pad2(seconds)}`;
}

/** Formats a duration in words, two units at most: 5400 -> "1 h 30 min", 45 -> "45 s". */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const units: Array<[number, string]> = [
    [86_400, "d"],
    [3_600, "h"],
    [60, "min"],
    [1, "s"],
  ];
  const parts: string[] = [];
  let rest = s;
  for (const [size, label] of units) {
    if (parts.length === 2) break;
    const count = Math.floor(rest / size);
    if (count > 0 || (parts.length === 0 && size === 1)) {
      parts.push(`${count} ${label}`);
      rest -= count * size;
    } else if (parts.length > 0) {
      break;
    }
  }
  return parts.join(" ");
}

/** Formats a byte count: 1232 -> "1,232 B", 40960 -> "40 KB". */
export function formatBytes(bytes: number): string {
  if (bytes < 10_240) return `${formatInteger(bytes)} B`;
  if (bytes < 10_485_760) return `${formatInteger(Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}
