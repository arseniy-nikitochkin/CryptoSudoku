import type { BoardSide, MoveDirection } from "./types.ts";

/** Two digits typed within this many milliseconds combine into one value on 16x16. */
export const TWO_DIGIT_MS = 600;

/** The parts of a keyboard event the board reads. */
export type KeyInput = Pick<
  KeyboardEvent,
  "key" | "code" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey"
>;

/** What a key press asks the board to do. */
export type KeyCommand =
  | { type: "move"; direction: MoveDirection; toEmpty: boolean }
  /** A digit key, 0 to 9. On 16x16 a quick second digit combines with a first 1. */
  | { type: "digit"; digit: number; note: boolean }
  /** A letter A to G on 16x16: the values 10 to 16. */
  | { type: "value"; value: number; note: boolean }
  | { type: "clear" }
  | { type: "backspace" }
  | { type: "notes-mode" }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "escape" };

const ARROWS: Record<string, MoveDirection> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

/**
 * The Latin letter of a key, from the character when it is one, otherwise from
 * the physical key, so shortcuts also work on other layouts such as Cyrillic.
 */
function letterOf(input: KeyInput): string | null {
  if (/^[a-z]$/i.test(input.key)) return input.key.toLowerCase();
  const match = /^Key([A-Z])$/.exec(input.code);
  return match?.[1] ? match[1].toLowerCase() : null;
}

/**
 * The digit of a key. The physical key decides, because Shift changes the
 * character (Shift+1 is "!") and some layouts put symbols on the digit row.
 */
function digitOf(input: KeyInput): number | null {
  const match = /^(?:Digit|Numpad)([0-9])$/.exec(input.code);
  if (match?.[1]) return Number(match[1]);
  if (/^[0-9]$/.test(input.key)) return Number(input.key);
  return null;
}

/**
 * Maps a key press on the grid to a command, or null for keys the board leaves
 * alone (Tab, Ctrl+V, Ctrl+C and the rest).
 */
export function interpretKey(input: KeyInput, side: BoardSide): KeyCommand | null {
  const { key, shiftKey, altKey } = input;
  const mod = input.ctrlKey || input.metaKey;

  if (mod && !altKey) {
    const letter = letterOf(input);
    if (letter === "z") return shiftKey ? { type: "redo" } : { type: "undo" };
    if (letter === "y" && input.ctrlKey && !input.metaKey) return { type: "redo" };
    if (key === "Home") return { type: "move", direction: "first", toEmpty: false };
    if (key === "End") return { type: "move", direction: "last", toEmpty: false };
    return null;
  }
  if (mod || altKey) return null;

  const arrow = ARROWS[key];
  if (arrow) return { type: "move", direction: arrow, toEmpty: shiftKey };
  if (key === "Home") return { type: "move", direction: "row-start", toEmpty: false };
  if (key === "End") return { type: "move", direction: "row-end", toEmpty: false };
  if (key === "Escape") return { type: "escape" };
  if (key === "Backspace") return { type: "backspace" };
  if (key === "Delete" || key === "." || key === " " || key === "Spacebar")
    return { type: "clear" };
  if (input.code === "NumpadDecimal" || input.code === "Space") return { type: "clear" };

  const digit = digitOf(input);
  if (digit !== null) return { type: "digit", digit, note: shiftKey };

  const letter = letterOf(input);
  if (letter === "n") return { type: "notes-mode" };
  if (side === 16 && letter !== null && letter >= "a" && letter <= "g") {
    return { type: "value", value: 10 + letter.charCodeAt(0) - 97, note: shiftKey };
  }
  return null;
}
