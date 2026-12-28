import type { BoardSide } from "../../ui/BoardSkeleton.tsx";

export type { BoardSide };

/** Side of one box: 2, 3 or 4, for boards of 4x4, 9x9 and 16x16 (spec 5.5). */
export type BoxSide = 2 | 3 | 4;

/** How a board is being filled: a creator's givens, or a solver's solution over locked givens. */
export type BoardMode = "givens" | "solve";

/** A row, a column or a box. */
export type UnitKind = "row" | "column" | "box";

/** One unit of the board. Indices start at 0; boxes are numbered row by row. */
export type UnitRef = { kind: UnitKind; index: number };

/** Where the selection moves. "previous" steps back in reading order, across rows. */
export type MoveDirection =
  "up" | "down" | "left" | "right" | "row-start" | "row-end" | "first" | "last" | "previous";

/** Colour of an external highlight: being checked, passed, failed. */
export type HighlightTone = "check" | "pass" | "fail";

/**
 * An externally driven highlight, such as the chain view showing the program
 * checking one row, column or box during `reveal`.
 */
export type BoardHighlight =
  | { kind: UnitKind; index: number; tone: HighlightTone }
  | { kind: "cells"; cells: readonly number[]; tone: HighlightTone };

/** What the last action did, for animation and announcements. Each carries a fresh `seq`. */
export type BoardEventBody =
  | {
      kind: "edit";
      index: number;
      /** The new value; 0 when the cell was cleared. */
      value: number;
      previous: number;
      /** Units that became complete and valid with this edit. */
      completed: readonly UnitRef[];
      /** The board became full with every unit valid. */
      solved: boolean;
    }
  | { kind: "note"; index: number; value: number; on: boolean }
  | { kind: "notes-cleared"; index: number }
  | { kind: "locked"; index: number }
  | { kind: "undo" | "redo"; index: number | null }
  | { kind: "clear" }
  | { kind: "fill"; animate: boolean; changed: readonly number[]; solved: boolean }
  | { kind: "load"; boxSide: BoxSide; animate: boolean }
  | { kind: "notes-mode"; on: boolean };

/** A {@link BoardEventBody} with its sequence number. */
export type BoardEvent = BoardEventBody & { seq: number };

/** Difficulty asked of the puzzle generator. */
export type Difficulty = "easy" | "medium" | "hard";

/** State of the creator's generator, reported by the page. */
export type GenerateStatus =
  | { state: "idle" }
  | { state: "working" }
  | { state: "done"; unique: boolean }
  | { state: "failed"; message: string };

/** State of the solver's auto-fill, reported by the page. */
export type AutofillStatus =
  | { state: "idle" }
  | { state: "working" }
  | { state: "done" }
  | { state: "no-solution" }
  | { state: "gave-up" }
  | { state: "failed"; message: string };
