import {
  boardIsSolved,
  geometry,
  isBoxSide,
  moveTarget,
  sideOf,
  unitIsComplete,
  unitsOfCell,
} from "./geometry.ts";
import type { BoardEvent, BoardEventBody, BoxSide, MoveDirection, UnitRef } from "./types.ts";

/*
 * The board editor's state and its reducer, kept free of React so it can be
 * tested alone. Cells are one byte each, row by row, 0 for empty (spec 5.5).
 * Notes are one 16-bit mask per cell: bit v-1 is candidate v.
 */

/** Most undo steps kept. Older ones are dropped. */
export const HISTORY_LIMIT = 500;

/** A board as it was before or after one step, and the cell that step changed. */
type HistoryEntry = { cells: Uint8Array; notes: Uint16Array; focus: number | null };

/** The editor's whole state. */
export type EditorState = {
  boxSide: BoxSide;
  cells: Uint8Array;
  notes: Uint16Array;
  /** Givens that cannot change: non-zero where locked. Null when nothing is locked. */
  locked: Uint8Array | null;
  selected: number | null;
  /** The last selected cell: where the grid's tab stop sits and moves start from. */
  anchor: number;
  notesMode: boolean;
  past: HistoryEntry[];
  future: HistoryEntry[];
  /** Group of the last step; a later edit of the same group joins it as one undo step. */
  group: string | null;
  event: BoardEvent | null;
  seq: number;
  /** The `boxSide` and `givens` options this state was last built from. */
  source: { boxSide: BoxSide; givens: Uint8Array | null };
};

/** Every change the reducer understands. */
export type EditorAction =
  | { type: "set"; index: number; value: number; group?: string | undefined }
  | { type: "clear-cell"; index: number }
  | { type: "toggle-note"; index: number; value: number; group?: string | undefined }
  | { type: "select"; index: number | null }
  | { type: "move"; direction: MoveDirection; toEmpty: boolean }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "clear" }
  | { type: "fill"; cells: ArrayLike<number>; animate: boolean }
  | {
      type: "load";
      boxSide: BoxSide;
      cells: ArrayLike<number>;
      givens: ArrayLike<number> | null;
      animate: boolean;
    }
  | { type: "notes-mode"; on: boolean | "toggle" }
  | {
      type: "sync";
      boxSide: BoxSide;
      givens: ArrayLike<number> | null;
      initial: ArrayLike<number> | null;
    };

/** Options the state is first built from. */
export type EditorInit = {
  boxSide: BoxSide;
  givens?: ArrayLike<number> | undefined;
  initial?: ArrayLike<number> | undefined;
};

/** A copy of `values` as cells of this size: wrong length gives null; out-of-range values become 0. */
export function toCells(
  values: ArrayLike<number> | null | undefined,
  boxSide: BoxSide,
): Uint8Array | null {
  const side = sideOf(boxSide);
  if (!values || values.length !== side * side) return null;
  const out = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = values[i] ?? 0;
    out[i] = Number.isInteger(v) && v >= 0 && v <= side ? v : 0;
  }
  return out;
}

/** Whether two byte arrays hold the same values; two absent arrays are equal. */
export function sameBytes(
  a: ArrayLike<number> | null | undefined,
  b: ArrayLike<number> | null | undefined,
): boolean {
  if (!a || !b) return !a && !b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function startingBoard(
  boxSide: BoxSide,
  givens: ArrayLike<number> | null | undefined,
  initial: ArrayLike<number> | null | undefined,
): { cells: Uint8Array; locked: Uint8Array | null } {
  const side = sideOf(boxSide);
  const locked = toCells(givens, boxSide);
  const cells = toCells(initial, boxSide) ?? new Uint8Array(side * side);
  if (locked) {
    for (let i = 0; i < cells.length; i++) if (locked[i]) cells[i] = locked[i] ?? 0;
  }
  return { cells, locked };
}

/** The state for a fresh board. */
export function createEditorState({ boxSide, givens, initial }: EditorInit): EditorState {
  const { cells, locked } = startingBoard(boxSide, givens, initial);
  return {
    boxSide,
    cells,
    notes: new Uint16Array(cells.length),
    locked,
    selected: null,
    anchor: 0,
    notesMode: false,
    past: [],
    future: [],
    group: null,
    event: null,
    seq: 0,
    source: { boxSide, givens: locked },
  };
}

function withEvent(state: EditorState, body: BoardEventBody): EditorState {
  const seq = state.seq + 1;
  return { ...state, seq, event: { ...body, seq } as BoardEvent };
}

/** Records a step: the previous board goes on the undo stack, unless it joins the last step's group. */
function commit(
  state: EditorState,
  cells: Uint8Array,
  notes: Uint16Array,
  focus: number | null,
  group: string | null,
  body: BoardEventBody,
): EditorState {
  const joins = group !== null && group === state.group && state.past.length > 0;
  let past = state.past;
  if (!joins) {
    past = [...state.past, { cells: state.cells, notes: state.notes, focus }];
    if (past.length > HISTORY_LIMIT) past = past.slice(past.length - HISTORY_LIMIT);
  }
  return withEvent({ ...state, cells, notes, past, future: [], group }, body);
}

function isLocked(state: EditorState, index: number): boolean {
  return Boolean(state.locked?.[index]);
}

function inRange(state: EditorState, index: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < state.cells.length;
}

function validValue(state: EditorState, value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= sideOf(state.boxSide);
}

/** Units of `index` that are complete in `after` and were not in `before`. */
function newlyCompleted(
  before: Uint8Array,
  after: Uint8Array,
  boxSide: BoxSide,
  index: number,
): UnitRef[] {
  const g = geometry(boxSide);
  return unitsOfCell(g, index).filter(
    (unit) => unitIsComplete(after, g, unit) && !unitIsComplete(before, g, unit),
  );
}

function setValue(
  state: EditorState,
  index: number,
  value: number,
  group: string | null,
): EditorState {
  const previous = state.cells[index] ?? 0;
  if (previous === value && !state.notes[index]) return state;
  const cells = state.cells.slice();
  cells[index] = value;
  let notes = state.notes;
  if (notes[index]) {
    notes = notes.slice();
    notes[index] = 0;
  }
  const g = geometry(state.boxSide);
  const completed = value ? newlyCompleted(state.cells, cells, state.boxSide, index) : [];
  const solved = value !== 0 && boardIsSolved(cells, g) && !boardIsSolved(state.cells, g);
  return commit(state, cells, notes, index, group, {
    kind: "edit",
    index,
    value,
    previous,
    completed,
    solved,
  });
}

function fresh(
  state: EditorState,
  boxSide: BoxSide,
  cells: Uint8Array,
  locked: Uint8Array | null,
): EditorState {
  return {
    ...state,
    boxSide,
    cells,
    notes: new Uint16Array(cells.length),
    locked,
    selected: null,
    anchor: 0,
    past: [],
    future: [],
    group: null,
  };
}

/** The editor's reducer. Pure: the same state and action always give the same result. */
export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case "set": {
      const { index, value } = action;
      if (!inRange(state, index) || !validValue(state, value)) return state;
      if (isLocked(state, index)) return withEvent(state, { kind: "locked", index });
      return setValue(state, index, value, action.group ?? null);
    }

    case "clear-cell": {
      const { index } = action;
      if (!inRange(state, index)) return state;
      if (isLocked(state, index)) return withEvent(state, { kind: "locked", index });
      if (state.cells[index]) return setValue(state, index, 0, null);
      if (state.notes[index]) {
        const notes = state.notes.slice();
        notes[index] = 0;
        return commit(state, state.cells, notes, index, null, { kind: "notes-cleared", index });
      }
      return state;
    }

    case "toggle-note": {
      const { index, value } = action;
      if (!inRange(state, index) || !validValue(state, value)) return state;
      if (isLocked(state, index)) return withEvent(state, { kind: "locked", index });
      // A filled cell shows its value, not candidates: notes there are ignored.
      if (state.cells[index]) return state;
      const notes = state.notes.slice();
      const bit = 1 << (value - 1);
      notes[index] = (notes[index] ?? 0) ^ bit;
      const on = ((notes[index] ?? 0) & bit) !== 0;
      return commit(state, state.cells, notes, index, action.group ?? null, {
        kind: "note",
        index,
        value,
        on,
      });
    }

    case "select": {
      const { index } = action;
      if (index !== null && !inRange(state, index)) return state;
      if (index === state.selected) return state;
      return { ...state, selected: index, anchor: index ?? state.anchor };
    }

    case "move": {
      const from = state.selected ?? state.anchor;
      const g = geometry(state.boxSide);
      const to = moveTarget(g, from, action.direction, action.toEmpty, state.cells);
      if (to === state.selected) return state;
      return { ...state, selected: to, anchor: to, group: null };
    }

    case "undo": {
      const entry = state.past.at(-1);
      if (!entry) return state;
      const future = [
        ...state.future,
        { cells: state.cells, notes: state.notes, focus: entry.focus },
      ];
      const selected = entry.focus ?? state.selected;
      return withEvent(
        {
          ...state,
          cells: entry.cells,
          notes: entry.notes,
          past: state.past.slice(0, -1),
          future,
          group: null,
          selected,
          anchor: selected ?? state.anchor,
        },
        { kind: "undo", index: entry.focus },
      );
    }

    case "redo": {
      const entry = state.future.at(-1);
      if (!entry) return state;
      const past = [...state.past, { cells: state.cells, notes: state.notes, focus: entry.focus }];
      const selected = entry.focus ?? state.selected;
      return withEvent(
        {
          ...state,
          cells: entry.cells,
          notes: entry.notes,
          past,
          future: state.future.slice(0, -1),
          group: null,
          selected,
          anchor: selected ?? state.anchor,
        },
        { kind: "redo", index: entry.focus },
      );
    }

    case "clear": {
      const cells = state.locked ? state.locked.slice() : new Uint8Array(state.cells.length);
      const notesEmpty = state.notes.every((mask) => mask === 0);
      if (notesEmpty && sameBytes(cells, state.cells)) return state;
      return commit(state, cells, new Uint16Array(state.cells.length), null, null, {
        kind: "clear",
      });
    }

    case "fill": {
      // A board of another size is ignored: it can arrive late, after the size changed.
      const incoming = toCells(action.cells, state.boxSide);
      if (!incoming) return state;
      const cells = incoming;
      if (state.locked) {
        for (let i = 0; i < cells.length; i++) if (state.locked[i]) cells[i] = state.locked[i] ?? 0;
      }
      const changed: number[] = [];
      for (let i = 0; i < cells.length; i++) if (cells[i] !== state.cells[i]) changed.push(i);
      const notesEmpty = state.notes.every((mask) => mask === 0);
      if (changed.length === 0 && notesEmpty) return state;
      const solved = boardIsSolved(cells, geometry(state.boxSide));
      return commit(state, cells, new Uint16Array(cells.length), null, null, {
        kind: "fill",
        animate: action.animate,
        changed,
        solved,
      });
    }

    case "load": {
      if (!isBoxSide(action.boxSide) || !toCells(action.cells, action.boxSide)) return state;
      const { cells, locked } = startingBoard(action.boxSide, action.givens, action.cells);
      return withEvent(fresh(state, action.boxSide, cells, locked), {
        kind: "load",
        boxSide: action.boxSide,
        animate: action.animate,
      });
    }

    case "notes-mode": {
      const on = action.on === "toggle" ? !state.notesMode : action.on;
      if (on === state.notesMode) return state;
      return withEvent({ ...state, notesMode: on }, { kind: "notes-mode", on });
    }

    case "sync": {
      const givens = toCells(action.givens, action.boxSide);
      const source = { boxSide: action.boxSide, givens };
      const sameBoard = state.boxSide === action.boxSide && sameBytes(givens, state.locked);
      if (sameBoard) return { ...state, source };
      const board = startingBoard(action.boxSide, givens, action.initial);
      return withEvent(
        { ...fresh(state, action.boxSide, board.cells, board.locked), source },
        { kind: "load", boxSide: action.boxSide, animate: false },
      );
    }
  }
}
