import { type RefObject, useEffect, useRef } from "react";
import { cellName, type Geometry, repeatsAt, unitName } from "./geometry.ts";
import type { BoardEvent, BoardMode } from "./types.ts";

/** Quiet time, in ms, before queued messages are read out, so fast typing does not flood. */
export const ANNOUNCE_DEBOUNCE_MS = 450;

/** At most this many important messages are read after one burst; the most recent are kept. */
const MAX_IMPORTANT = 3;

/**
 * A message for the live region. Important ones survive later messages in the same burst.
 * A board completion makes the unit completions of the same burst redundant.
 */
export type Announcement = { text: string; important: boolean; tag?: "unit" | "solved" };

function list(words: string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** Candidates of a notes mask, in order. */
export function noteValues(mask: number): number[] {
  const out: number[] = [];
  for (let v = 1; mask >> (v - 1); v++) if (mask & (1 << (v - 1))) out.push(v);
  return out;
}

/** The accessible name of a cell: "Row 3, column 5, 7, given", "Row 3, column 5, empty, notes 2 and 7". */
export function cellLabel(
  row: number,
  col: number,
  value: number,
  notes: number,
  flags: { given: boolean; conflict: boolean; mode: BoardMode },
): string {
  const parts = [`Row ${row + 1}`, `column ${col + 1}`];
  if (value) {
    parts.push(String(value));
    if (flags.given && flags.mode === "solve") parts.push("given");
  } else {
    parts.push("empty");
    const candidates = noteValues(notes);
    if (candidates.length === 1) parts.push(`note ${candidates[0]}`);
    else if (candidates.length > 1) parts.push(`notes ${list(candidates.map(String))}`);
  }
  if (flags.conflict) parts.push("conflict");
  return parts.join(", ");
}

/** What a board event sounds like, or null for events that need no words. */
export function describeEvent(
  event: BoardEvent,
  g: Geometry,
  cells: Uint8Array,
  conflicts: ReadonlySet<number>,
): Announcement[] {
  switch (event.kind) {
    case "edit": {
      const where = cellName(g, event.index);
      if (!event.value) return [{ text: `Cleared ${where}`, important: false }];
      const out: Announcement[] = [{ text: `${event.value}, ${where}`, important: false }];
      if (conflicts.has(event.index)) {
        const units = repeatsAt(cells, g, event.index).map((unit) => unitName(unit).toLowerCase());
        out.push({
          text: units.length
            ? `Conflict: ${event.value} repeats in ${list(units)}`
            : `Conflict at ${where}`,
          important: true,
        });
      }
      if (event.solved) {
        out.push({ text: "Board complete, no conflicts", important: true, tag: "solved" });
        return out;
      }
      for (const unit of event.completed) {
        out.push({ text: `${unitName(unit)} complete`, important: true, tag: "unit" });
      }
      return out;
    }
    case "note":
      return [
        {
          text: `Note ${event.value} ${event.on ? "added" : "removed"}, ${cellName(g, event.index)}`,
          important: false,
        },
      ];
    case "notes-cleared":
      return [{ text: `Notes cleared, ${cellName(g, event.index)}`, important: false }];
    case "locked":
      return [{ text: `${cellName(g, event.index)} is a given`, important: true }];
    case "undo":
    case "redo": {
      const verb = event.kind === "undo" ? "Undone" : "Redone";
      return [
        {
          text: event.index === null ? verb : `${verb}, ${cellName(g, event.index)}`,
          important: false,
        },
      ];
    }
    case "clear":
      return [{ text: "Board cleared", important: true }];
    case "fill": {
      const out: Announcement[] = [{ text: "Board filled", important: true }];
      if (event.solved) {
        out.push({ text: "Board complete, no conflicts", important: true, tag: "solved" });
      }
      return out;
    }
    case "load":
      return [{ text: `New ${g.side} by ${g.side} board`, important: true }];
    case "notes-mode":
      return [{ text: event.on ? "Notes on" : "Notes off", important: false }];
  }
}

/**
 * A debounced writer for an `aria-live="polite"` region. Messages wait for a
 * pause; then the latest one is read with the burst's important ones: at most
 * three, the most recent, and no unit completions once the board is complete.
 */
export function useAnnouncer(region: RefObject<HTMLElement | null>) {
  const timer = useRef<number | undefined>(undefined);
  const queue = useRef<{ important: Announcement[]; last: string | null }>({
    important: [],
    last: null,
  });

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (messages: Announcement[]) => {
    if (messages.length === 0) return;
    const q = queue.current;
    for (const m of messages) {
      if (m.important) {
        q.important = q.important.filter((held) => held.text !== m.text);
        q.important.push(m);
      } else {
        q.last = m.text;
      }
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const el = region.current;
      const solved = q.important.some((m) => m.tag === "solved");
      const important = q.important
        .filter((m) => !(solved && m.tag === "unit"))
        .slice(-MAX_IMPORTANT)
        .map((m) => m.text);
      const parts = q.last && !important.includes(q.last) ? [q.last, ...important] : important;
      queue.current = { important: [], last: null };
      if (!el || parts.length === 0) return;
      // Text set outside React: the region renders no children, so React never overwrites it.
      // A repeat of the same words gets a trailing no-break space, so it is read again.
      const text = `${parts.join(". ")}.`;
      el.textContent = el.textContent === text ? `${text}\u00a0` : text;
    }, ANNOUNCE_DEBOUNCE_MS);
  };
}
