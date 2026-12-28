/**
 * Text widths for laying drawings out, from the advance widths of the fonts
 * the drawings use: Geist Mono is 0.6 em for every character, and Geist sans
 * is given per character at weight 500, the heavier of the two weights used.
 * Layouts that size boxes and wrap lines from these widths come out the same
 * on the server and in the browser.
 */

/** Width of a Geist Mono character, as a share of the font size (measured: 0.600 to 0.602). */
export const MONO_EM = 0.602;

const SANS_CHARS =
  " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~·–—→←×≤≥≠‖Σπζαβγδωλ…“”‘’₀₁₂₃₄₅₆₇₈₉⁰¹²³⁴⁵⁶⁷⁸⁹√∏∑≡⋯−±⨯✓✗•";

/** Geist sans at weight 500, in thousandths of an em, in the order of {@link SANS_CHARS}. */
const SANS_WIDTHS = [
  243, 228, 361, 515, 643, 810, 649, 186, 290, 290, 427, 562, 213, 418, 213, 494, 673, 406, 630,
  625, 629, 641, 604, 531, 624, 606, 302, 302, 546, 544, 546, 570, 925, 689, 688, 713, 701, 609,
  595, 713, 716, 280, 607, 656, 583, 890, 745, 751, 657, 745, 680, 654, 568, 694, 688, 968, 633,
  594, 561, 361, 470, 361, 438, 558, 258, 565, 608, 563, 608, 576, 412, 607, 591, 256, 284, 609,
  282, 885, 591, 588, 608, 608, 394, 537, 410, 586, 560, 829, 607, 553, 552, 395, 274, 395, 523,
  213, 592, 908, 1056, 1056, 515, 579, 579, 579, 436, 652, 728, 465, 610, 607, 528, 588, 824, 528,
  612, 399, 399, 218, 218, 338, 248, 314, 328, 336, 325, 342, 302, 335, 342, 338, 255, 356, 344,
  336, 325, 342, 302, 335, 342, 579, 869, 752, 616, 1000, 528, 542, 458, 881, 817, 329,
];

const SANS = new Map<string, number>([...SANS_CHARS].map((ch, i) => [ch, SANS_WIDTHS[i] ?? 650]));

/** A character the table does not hold is taken as wide as a capital. */
const SANS_UNKNOWN = 720;

/** How a line of text is set. */
export interface TextStyle {
  /** Geist Mono rather than Geist sans. */
  readonly mono?: boolean;
  /** Set in capitals, as the eyebrows are. */
  readonly upper?: boolean;
  /** Extra space after each character, as a share of the font size. */
  readonly tracking?: number;
}

/** The advance width of `text` set at `size`, in the same units as `size`. */
export function textWidth(text: string, size: number, style: TextStyle = {}): number {
  const chars = [...(style.upper ? text.toUpperCase() : text)];
  const tracking = (style.tracking ?? 0) * chars.length;
  if (style.mono) return size * (chars.length * MONO_EM + tracking);
  let em = 0;
  for (const ch of chars) em += (SANS.get(ch) ?? SANS_UNKNOWN) / 1000;
  return size * (em + tracking);
}

/** The words of `text` broken into lines no wider than `width`; a single long word keeps its own line. */
export function wrapText(
  text: string,
  size: number,
  width: number,
  style: TextStyle = {},
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (line && textWidth(next, size, style) > width) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** `text` cut at the end, with an ellipsis, so that it is no wider than `width`. */
export function fitText(text: string, size: number, width: number, style: TextStyle = {}): string {
  if (textWidth(text, size, style) <= width) return text;
  const chars = [...text];
  while (chars.length > 1 && textWidth(`${chars.join("")}…`, size, style) > width) chars.pop();
  return `${chars.join("").trimEnd()}…`;
}
