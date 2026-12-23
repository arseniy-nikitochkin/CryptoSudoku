import { useMemo, useReducer } from "react";
import { createEditorState, editorReducer, sameBytes, toCells } from "./editorState.ts";
import { sideOf } from "./geometry.ts";
import type { BoardEvent, BoardSide, BoxSide, MoveDirection } from "./types.ts";

/** Finds the cells that break a rule, given the box side and the cells. The engine supplies it. */
export type ComputeConflicts = (boxSide: BoxSide, cells: Uint8Array) => Iterable<number>;

/** Options of {@link useBoardEditor}. */
export type BoardEditorOptions = {
  boxSide: BoxSide;
  /** Givens to lock, for a solver: non-zero cells cannot change. Leave out for a creator. */
  givens?: ArrayLike<number> | undefined;
  /** Starting cells, such as a draft; givens override them. */
  initial?: ArrayLike<number> | undefined;
  /** The engine's conflict finder. Without it, no cell is marked as a conflict. */
  computeConflicts?: ComputeConflicts | undefined;
};

/** Options of {@link BoardEditor.setCell} and {@link BoardEditor.toggleNote}. */
export type EditOptions = {
  /** Edits with the same group as the previous step join it as one undo step. */
  group?: string | undefined;
};

/** Options of {@link BoardEditor.fill} and {@link BoardEditor.load}. */
export type FillOptions = {
  /** Play the cascade. */
  animate?: boolean | undefined;
};

/** Options of {@link BoardEditor.move}. */
export type MoveOptions = {
  /** Skip filled cells and stop on the next empty one. */
  toEmpty?: boolean | undefined;
};

/** The board's state and the actions that change it. Returned by {@link useBoardEditor}. */
export type BoardEditor = {
  boxSide: BoxSide;
  /** 4, 9 or 16. */
  side: BoardSide;
  /** One byte per cell, row by row, 0 for empty (spec 5.5). Givens included. Never mutate it. */
  cells: Uint8Array;
  /** One mask per cell: bit v-1 set when v is a candidate. */
  notes: Uint16Array;
  /** The locked givens, or null when nothing is locked. */
  givens: Uint8Array | null;
  selected: number | null;
  /** The grid's tab stop: the selected cell, or the last one selected. */
  anchor: number;
  notesMode: boolean;
  /** Cells that break a rule, from `computeConflicts`. */
  conflicts: ReadonlySet<number>;
  /** What the last action did; the board animates and announces it. */
  event: BoardEvent | null;
  canUndo: boolean;
  canRedo: boolean;
  /** Puts a value from 1 to n in a cell and clears its notes. A locked given refuses. */
  setCell: (index: number, value: number, options?: EditOptions) => void;
  /** Clears a cell's value, or its notes when it has no value. */
  clearCell: (index: number) => void;
  /** Adds or removes a candidate in an empty cell. */
  toggleNote: (index: number, value: number, options?: EditOptions) => void;
  select: (index: number | null) => void;
  move: (direction: MoveDirection, options?: MoveOptions) => void;
  undo: () => void;
  redo: () => void;
  /** Empties every cell that is not a locked given, and every note. One undo step. */
  clear: () => void;
  /** Replaces the board with one of the same size, keeping locked givens. One undo step. */
  fill: (cells: ArrayLike<number>, options?: FillOptions) => void;
  /** Starts a new board, of any size, with no history. `givens` locks cells. */
  load: (
    boxSide: BoxSide,
    cells: ArrayLike<number>,
    options?: FillOptions & { givens?: ArrayLike<number> | undefined },
  ) => void;
  setNotesMode: (on: boolean) => void;
  toggleNotesMode: () => void;
};

const NO_CONFLICTS: ReadonlySet<number> = new Set();

/**
 * State of one board being filled in: cells, notes, selection, notes mode and
 * an undo history. Engine-agnostic: conflicts come from `computeConflicts`.
 *
 * A change of the `boxSide` or `givens` option starts a new board, unless the
 * board already has that size and those givens, for example after `load`.
 */
export function useBoardEditor(options: BoardEditorOptions): BoardEditor {
  const { boxSide, givens, initial, computeConflicts } = options;
  const [state, dispatch] = useReducer(
    editorReducer,
    { boxSide, givens, initial },
    createEditorState,
  );

  // Follow the options: the "store information from previous renders" pattern, kept in the
  // state. Givens are compared as the state keeps them, so invalid input cannot loop.
  if (
    boxSide !== state.source.boxSide ||
    !sameBytes(toCells(givens, boxSide), state.source.givens)
  ) {
    dispatch({ type: "sync", boxSide, givens: givens ?? null, initial: initial ?? null });
  }

  const actions = useMemo(
    () => ({
      setCell: (index: number, value: number, edit?: EditOptions) =>
        dispatch({ type: "set", index, value, group: edit?.group }),
      clearCell: (index: number) => dispatch({ type: "clear-cell", index }),
      toggleNote: (index: number, value: number, edit?: EditOptions) =>
        dispatch({ type: "toggle-note", index, value, group: edit?.group }),
      select: (index: number | null) => dispatch({ type: "select", index }),
      move: (direction: MoveDirection, move?: MoveOptions) =>
        dispatch({ type: "move", direction, toEmpty: move?.toEmpty ?? false }),
      undo: () => dispatch({ type: "undo" }),
      redo: () => dispatch({ type: "redo" }),
      clear: () => dispatch({ type: "clear" }),
      fill: (cells: ArrayLike<number>, fill?: FillOptions) =>
        dispatch({ type: "fill", cells, animate: fill?.animate ?? false }),
      load: (
        nextBoxSide: BoxSide,
        cells: ArrayLike<number>,
        load?: FillOptions & { givens?: ArrayLike<number> | undefined },
      ) =>
        dispatch({
          type: "load",
          boxSide: nextBoxSide,
          cells,
          givens: load?.givens ?? null,
          animate: load?.animate ?? false,
        }),
      setNotesMode: (on: boolean) => dispatch({ type: "notes-mode", on }),
      toggleNotesMode: () => dispatch({ type: "notes-mode", on: "toggle" }),
    }),
    [],
  );

  const conflicts = useMemo<ReadonlySet<number>>(
    () => (computeConflicts ? new Set(computeConflicts(state.boxSide, state.cells)) : NO_CONFLICTS),
    [computeConflicts, state.boxSide, state.cells],
  );

  return {
    boxSide: state.boxSide,
    side: sideOf(state.boxSide),
    cells: state.cells,
    notes: state.notes,
    givens: state.locked,
    selected: state.selected,
    anchor: state.anchor,
    notesMode: state.notesMode,
    conflicts,
    event: state.event,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    ...actions,
  };
}
