/**
 * Parsing and formatting boards, and the symbols shown for values (spec 5.5
 * encoding, spec 8 "The board can be typed or pasted").
 *
 * Accepted paste formats, with the size inferred from the cell count:
 *
 * - one character per cell: 16, 81 or 256 of them, `.` or `0` for empty,
 *   `1`-`9`, and for 16x16 `A`-`G` (A = 10 .. G = 16, any case);
 * - numbers separated by commas, semicolons or spaces, `0` or `.` for empty,
 *   which is how 16x16 boards with two-digit values are usually written;
 * - either of the above wrapped in grid decoration: whitespace, `|`, `+`,
 *   `-`, `=`, brackets and quotes are ignored.
 */

import { type BoxSide, boardSide, boxSideForCellCount, cellCount } from "./board.ts";

/** Why a pasted board could not be read. */
export type ParseFailure =
  | { readonly ok: false; readonly reason: "empty" }
  | {
      readonly ok: false;
      readonly reason: "cell-count";
      readonly count: number;
      readonly expected: readonly number[];
    }
  | {
      readonly ok: false;
      readonly reason: "symbol";
      /** The offending character or token. */
      readonly symbol: string;
      /** Its position among the cells read so far (0-based). */
      readonly cell: number;
    }
  | {
      readonly ok: false;
      readonly reason: "out-of-range";
      readonly cell: number;
      readonly value: number;
      readonly max: number;
    };

/** A parsed board, or why it failed. */
export type ParseResult =
  | {
      readonly ok: true;
      readonly boxSide: BoxSide;
      readonly cells: Uint8Array;
      readonly format: "characters" | "tokens";
    }
  | ParseFailure;

/** Options for `parseBoard`. */
export interface ParseOptions {
  /** Require this size instead of inferring it from the cell count. */
  readonly boxSide?: BoxSide;
}

const DECORATION = /[|+\-=[\](){}"'`]/g;
const TOKEN_SEPARATOR = /[\s,;]+/;

/** Value of one character cell: 0 for empty, null if it is not a cell symbol. */
function characterValue(ch: string): number | null {
  if (ch === "." || ch === "0") return 0;
  if (ch >= "1" && ch <= "9") return ch.charCodeAt(0) - 48;
  const upper = ch.toUpperCase();
  if (upper >= "A" && upper <= "G") return upper.charCodeAt(0) - 55;
  return null;
}

/** Value of one token: a number 0..16, `.`, or a letter A..G; null otherwise. */
function tokenValue(token: string): number | null {
  if (token === ".") return 0;
  if (/^\d{1,2}$/.test(token)) return Number(token);
  if (token.length === 1) return characterValue(token);
  return null;
}

function finish(
  values: number[],
  format: "characters" | "tokens",
  options: ParseOptions,
): ParseResult {
  if (values.length === 0) return { ok: false, reason: "empty" };
  const boxSide = options.boxSide ?? boxSideForCellCount(values.length);
  if (boxSide === null || values.length !== cellCount(boxSide)) {
    const expected = options.boxSide ? [cellCount(options.boxSide)] : [16, 81, 256];
    return { ok: false, reason: "cell-count", count: values.length, expected };
  }
  const max = boardSide(boxSide);
  const cells = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const value = values[i] ?? 0;
    if (value > max) return { ok: false, reason: "out-of-range", cell: i, value, max };
    cells[i] = value;
  }
  return { ok: true, boxSide, cells, format };
}

/**
 * Reads a pasted or typed board. Comma- or space-separated numbers are read as
 * tokens when a separator is a comma or semicolon or a token has two digits;
 * anything else is read one character per cell.
 */
export function parseBoard(text: string, options: ParseOptions = {}): ParseResult {
  const stripped = text.replace(DECORATION, " ");
  const tokens = stripped.split(TOKEN_SEPARATOR).filter((t) => t.length > 0);
  const tokenMode = /[,;]/.test(stripped) || tokens.some((t) => /^\d{2}$/.test(t));
  if (tokenMode) {
    const values: number[] = [];
    for (const token of tokens) {
      const value = tokenValue(token);
      if (value === null)
        return { ok: false, reason: "symbol", symbol: token, cell: values.length };
      values.push(value);
    }
    return finish(values, "tokens", options);
  }
  const values: number[] = [];
  for (const ch of stripped) {
    if (/\s/.test(ch)) continue;
    const value = characterValue(ch);
    if (value === null) return { ok: false, reason: "symbol", symbol: ch, cell: values.length };
    values.push(value);
  }
  return finish(values, "characters", options);
}

/** Display symbol of a value: "" for empty, "1".."9", then "A".."G" for 10..16 on 16x16. */
export function symbolOf(value: number): string {
  if (value <= 0) return "";
  if (value <= 9) return String(value);
  return String.fromCharCode(55 + value);
}

/** The symbols of a board size, for values 1..n in order. */
export function symbolsFor(boxSide: BoxSide): readonly string[] {
  const side = boardSide(boxSide);
  const list: string[] = [];
  for (let v = 1; v <= side; v++) list.push(symbolOf(v));
  return list;
}

/**
 * The cell value a key stands for on a board of this size, from
 * `KeyboardEvent.key`: 1..n for a value key (`A`-`G` on 16x16), 0 for a key
 * that clears the cell (`0`, `.`, Backspace, Delete, space), null otherwise.
 */
export function valueForKey(boxSide: BoxSide, key: string): number | null {
  if (key === "Backspace" || key === "Delete" || key === " " || key === "0" || key === ".")
    return 0;
  if (key.length !== 1) return null;
  const value = characterValue(key);
  if (value === null || value === 0) return null;
  return value <= boardSide(boxSide) ? value : null;
}

/** How `formatBoard` lays a board out. */
export type BoardFormat =
  /** One line, one character per cell, `.` for empty. */
  | "compact"
  /** One row per line, boxes separated by `|` and lines of `-`. */
  | "grid"
  /** Comma-separated numbers, `0` for empty: unambiguous for 16x16. */
  | "tokens";

/** Writes a board as text that `parseBoard` reads back. */
export function formatBoard(
  boxSide: BoxSide,
  cells: Uint8Array,
  format: BoardFormat = "compact",
): string {
  const side = boardSide(boxSide);
  if (format === "tokens") return Array.from(cells, (v) => String(v)).join(",");
  const symbol = (v: number) => (v === 0 ? "." : symbolOf(v));
  if (format === "compact") return Array.from(cells, symbol).join("");
  const lines: string[] = [];
  for (let row = 0; row < side; row++) {
    if (row > 0 && row % boxSide === 0) {
      const segment = "-".repeat(boxSide * 2 - 1);
      lines.push(Array.from({ length: boxSide }, () => segment).join("-+-"));
    }
    const parts: string[] = [];
    for (let box = 0; box < boxSide; box++) {
      const start = row * side + box * boxSide;
      parts.push(Array.from(cells.subarray(start, start + boxSide), symbol).join(" "));
    }
    lines.push(parts.join(" | "));
  }
  return lines.join("\n");
}
