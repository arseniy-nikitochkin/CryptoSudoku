/**
 * The board editor's pure reducer (spec 8 "Board input"): digits, clear, undo
 * and redo, notes, locked givens, and moving the selection.
 */

import { describe, expect, it } from "vitest";
import {
  createEditorState,
  type EditorAction,
  type EditorState,
  editorReducer,
  HISTORY_LIMIT,
} from "../../src/features/board/index.ts";

type Box = 2 | 3 | 4;

function run(state: EditorState, ...actions: EditorAction[]): EditorState {
  return actions.reduce(editorReducer, state);
}
const fresh = (boxSide: Box = 3, givens?: number[]) => createEditorState({ boxSide, givens });

describe("entering and clearing values", () => {
  it("sets a value, and the event says what changed", () => {
    const s = run(fresh(), { type: "set", index: 4, value: 7 });
    expect(s.cells[4]).toBe(7);
    expect(s.event).toMatchObject({ kind: "edit", index: 4, value: 7, previous: 0 });
  });

  it("accepts 1 to n and ignores 0, n + 1, fractions and negatives", () => {
    for (const [box, n] of [
      [2, 4],
      [3, 9],
      [4, 16],
    ] as const) {
      const s0 = fresh(box);
      expect(run(s0, { type: "set", index: 0, value: n }).cells[0]).toBe(n);
      expect(run(s0, { type: "set", index: 0, value: 1 }).cells[0]).toBe(1);
      for (const value of [0, n + 1, -1, 1.5, Number.NaN]) {
        expect(run(s0, { type: "set", index: 0, value }).cells[0]).toBe(0);
      }
    }
  });

  it("ignores a cell outside the board", () => {
    const s0 = fresh(2);
    for (const index of [-1, 16, 100, 1.5])
      expect(run(s0, { type: "set", index, value: 1 })).toBe(s0);
  });

  it("replaces a value and clears a cell", () => {
    let s = run(fresh(), { type: "set", index: 0, value: 3 }, { type: "set", index: 0, value: 5 });
    expect(s.cells[0]).toBe(5);
    s = run(s, { type: "clear-cell", index: 0 });
    expect(s.cells[0]).toBe(0);
    expect(s.event).toMatchObject({ kind: "edit", value: 0, previous: 5 });
  });

  it("does not change cells when a value is set twice (no new history step)", () => {
    const s = run(fresh(), { type: "set", index: 0, value: 3 });
    const again = run(s, { type: "set", index: 0, value: 3 });
    expect(again).toBe(s);
  });

  it("clear empties every cell but not the givens, as one undo step", () => {
    const givens = new Array(81).fill(0);
    givens[0] = 5;
    let s = run(
      fresh(3, givens),
      { type: "set", index: 1, value: 2 },
      { type: "set", index: 2, value: 3 },
      { type: "clear" },
    );
    expect(s.cells[0]).toBe(5);
    expect(s.cells[1]).toBe(0);
    expect(s.cells[2]).toBe(0);
    s = run(s, { type: "undo" });
    expect(s.cells[1]).toBe(2);
    expect(s.cells[2]).toBe(3);
  });

  it("reports solved when the last cell completes a valid board", () => {
    const solution =
      "534678912672195348198342567859761423426853791713924856961537284287419635345286179";
    const cells = [...solution].map(Number);
    let s = fresh(3);
    for (let i = 0; i < 81; i++) s = run(s, { type: "set", index: i, value: cells[i] as number });
    expect(s.event).toMatchObject({ kind: "edit", solved: true });
  });

  it("an entry that completes a row names the row", () => {
    let s = fresh(2);
    for (const [i, v] of [
      [0, 1],
      [1, 2],
      [2, 3],
    ] as const)
      s = run(s, { type: "set", index: i, value: v });
    expect(s.event).toMatchObject({ kind: "edit", completed: [] });
    s = run(s, { type: "set", index: 3, value: 4 });
    expect(s.event).toMatchObject({ kind: "edit", completed: [{ kind: "row", index: 0 }] });
  });
});

describe("locked givens (solve mode)", () => {
  const givens = new Array(16).fill(0);
  givens[5] = 3;

  it("start on the board, and refuse every change with a locked event", () => {
    const s0 = fresh(2, givens);
    expect(s0.cells[5]).toBe(3);
    for (const action of [
      { type: "set", index: 5, value: 1 },
      { type: "clear-cell", index: 5 },
      { type: "toggle-note", index: 5, value: 1 },
    ] as EditorAction[]) {
      const s = run(s0, action);
      expect(s.cells[5]).toBe(3);
      expect(s.event).toMatchObject({ kind: "locked", index: 5 });
      expect(s.past).toHaveLength(0);
    }
  });

  it("a fill and a load cannot overwrite them", () => {
    const s0 = fresh(2, givens);
    const filled = run(s0, { type: "fill", cells: new Array(16).fill(1), animate: false });
    expect(filled.cells[5]).toBe(3);
    expect(filled.cells[0]).toBe(1);
  });

  it("other cells stay editable", () => {
    expect(run(fresh(2, givens), { type: "set", index: 6, value: 1 }).cells[6]).toBe(1);
  });
});

describe("undo and redo", () => {
  it("undo restores the previous board and selects the cell; redo reapplies", () => {
    let s = run(fresh(), { type: "set", index: 3, value: 4 }, { type: "set", index: 8, value: 9 });
    s = run(s, { type: "undo" });
    expect(s.cells[8]).toBe(0);
    expect(s.cells[3]).toBe(4);
    expect(s.selected).toBe(8);
    expect(s.event).toMatchObject({ kind: "undo", index: 8 });
    s = run(s, { type: "undo" });
    expect(s.cells[3]).toBe(0);
    s = run(s, { type: "redo" });
    expect(s.cells[3]).toBe(4);
    s = run(s, { type: "redo" });
    expect(s.cells[8]).toBe(9);
    expect(s.event).toMatchObject({ kind: "redo" });
  });

  it("undo and redo with nothing to do change nothing", () => {
    const s = fresh();
    expect(run(s, { type: "undo" })).toBe(s);
    expect(run(s, { type: "redo" })).toBe(s);
  });

  it("a new edit after undo drops the redo history", () => {
    let s = run(fresh(), { type: "set", index: 0, value: 1 }, { type: "undo" });
    expect(s.future).toHaveLength(1);
    s = run(s, { type: "set", index: 1, value: 2 });
    expect(s.future).toHaveLength(0);
    expect(run(s, { type: "redo" })).toBe(s);
  });

  it("edits of the same group are one undo step", () => {
    let s = run(
      fresh(4),
      { type: "set", index: 0, value: 1, group: "g" },
      { type: "set", index: 0, value: 12, group: "g" },
    );
    expect(s.cells[0]).toBe(12);
    s = run(s, { type: "undo" });
    expect(s.cells[0]).toBe(0);
  });

  it("keeps at most the history limit", () => {
    let s = fresh(4);
    for (let i = 0; i < HISTORY_LIMIT + 20; i++)
      s = run(
        s,
        { type: "set", index: i % 256, value: (i % 16) + 1 },
        { type: "clear-cell", index: i % 256 },
      );
    expect(s.past.length).toBeLessThanOrEqual(HISTORY_LIMIT);
  });
});

describe("notes", () => {
  it("toggle a candidate on and off, in an empty cell only", () => {
    let s = run(fresh(), { type: "toggle-note", index: 0, value: 4 });
    expect(s.notes[0]).toBe(1 << 3);
    expect(s.event).toMatchObject({ kind: "note", on: true, value: 4 });
    s = run(s, { type: "toggle-note", index: 0, value: 4 });
    expect(s.notes[0]).toBe(0);
    expect(s.event).toMatchObject({ kind: "note", on: false });
    const filled = run(fresh(), { type: "set", index: 1, value: 2 });
    expect(run(filled, { type: "toggle-note", index: 1, value: 3 }).notes[1]).toBe(0);
  });

  it("entering a value clears the cell's notes; clear-cell on a note-only cell clears the notes", () => {
    let s = run(
      fresh(),
      { type: "toggle-note", index: 0, value: 1 },
      { type: "toggle-note", index: 0, value: 2 },
    );
    expect(s.notes[0]).toBe(0b11);
    s = run(s, { type: "clear-cell", index: 0 });
    expect(s.notes[0]).toBe(0);
    expect(s.event).toMatchObject({ kind: "notes-cleared" });
    s = run(s, { type: "toggle-note", index: 0, value: 5 }, { type: "set", index: 0, value: 6 });
    expect(s.notes[0]).toBe(0);
    expect(s.cells[0]).toBe(6);
  });

  it("notes mode toggles, and notes are undoable", () => {
    let s = run(fresh(), { type: "notes-mode", on: "toggle" });
    expect(s.notesMode).toBe(true);
    s = run(s, { type: "notes-mode", on: "toggle" });
    expect(s.notesMode).toBe(false);
    s = run(s, { type: "toggle-note", index: 2, value: 3 }, { type: "undo" });
    expect(s.notes[2]).toBe(0);
  });

  it("rejects a note value outside 1 to n", () => {
    const s0 = fresh(2);
    expect(run(s0, { type: "toggle-note", index: 0, value: 5 })).toBe(s0);
    expect(run(s0, { type: "toggle-note", index: 0, value: 0 })).toBe(s0);
  });
});

describe("moving the selection: arrows and the edges", () => {
  const at = (s: EditorState, index: number) => run(s, { type: "select", index });

  it("arrows move one cell and stay put at every edge", () => {
    for (const [box, n] of [
      [2, 4],
      [3, 9],
      [4, 16],
    ] as const) {
      const s = fresh(box);
      const mv = (state: EditorState, direction: "up" | "down" | "left" | "right") =>
        run(state, { type: "move", direction, toEmpty: false });
      // From the top-left corner: up and left do nothing.
      expect(mv(at(s, 0), "up").selected).toBe(0);
      expect(mv(at(s, 0), "left").selected).toBe(0);
      expect(mv(at(s, 0), "right").selected).toBe(1);
      expect(mv(at(s, 0), "down").selected).toBe(n);
      // From the bottom-right corner: down and right do nothing.
      const last = n * n - 1;
      expect(mv(at(s, last), "down").selected).toBe(last);
      expect(mv(at(s, last), "right").selected).toBe(last);
      expect(mv(at(s, last), "up").selected).toBe(last - n);
      expect(mv(at(s, last), "left").selected).toBe(last - 1);
      // Right edge does not wrap to the next row; left edge not to the previous.
      expect(mv(at(s, n - 1), "right").selected).toBe(n - 1);
      expect(mv(at(s, n), "left").selected).toBe(n);
    }
  });

  it("Home and End go to the start and end of the row; first and last to the corners", () => {
    const s = at(fresh(3), 13); // row 1, column 4
    expect(run(s, { type: "move", direction: "row-start", toEmpty: false }).selected).toBe(9);
    expect(run(s, { type: "move", direction: "row-end", toEmpty: false }).selected).toBe(17);
    expect(run(s, { type: "move", direction: "first", toEmpty: false }).selected).toBe(0);
    expect(run(s, { type: "move", direction: "last", toEmpty: false }).selected).toBe(80);
  });

  it("with Shift an arrow skips filled cells to the next empty one, or stays when none", () => {
    let s = fresh(3);
    for (const i of [1, 2, 3]) s = run(s, { type: "set", index: i, value: i });
    s = at(s, 0);
    expect(run(s, { type: "move", direction: "right", toEmpty: true }).selected).toBe(4);
    let full = fresh(2);
    for (let i = 0; i < 4; i++) full = run(full, { type: "set", index: i, value: i + 1 });
    expect(run(at(full, 0), { type: "move", direction: "right", toEmpty: true }).selected).toBe(0);
  });

  it("with nothing selected a move starts from the anchor", () => {
    expect(run(fresh(2), { type: "move", direction: "right", toEmpty: false }).selected).toBe(1);
  });

  it("selecting out of range is ignored, null deselects", () => {
    const s = at(fresh(2), 3);
    expect(run(s, { type: "select", index: 99 })).toBe(s);
    expect(run(s, { type: "select", index: null }).selected).toBeNull();
    expect(run(s, { type: "select", index: null }).anchor).toBe(3);
  });
});

describe("loading and filling", () => {
  it("load starts a new board of any size with no history", () => {
    let s = run(fresh(3), { type: "set", index: 0, value: 1 });
    s = run(s, {
      type: "load",
      boxSide: 4,
      cells: new Array(256).fill(0),
      givens: null,
      animate: false,
    });
    expect(s.boxSide).toBe(4);
    expect(s.cells).toHaveLength(256);
    expect(s.past).toHaveLength(0);
    expect(s.event).toMatchObject({ kind: "load", boxSide: 4 });
  });

  it("load with the wrong number of cells is ignored", () => {
    const s0 = fresh(3);
    expect(
      run(s0, {
        type: "load",
        boxSide: 3,
        cells: new Array(80).fill(0),
        givens: null,
        animate: false,
      }),
    ).toBe(s0);
  });

  it("fill of another size is ignored; a fill is one undo step", () => {
    const s0 = fresh(2);
    expect(run(s0, { type: "fill", cells: new Array(81).fill(1), animate: false })).toBe(s0);
    const s1 = run(s0, { type: "fill", cells: new Array(16).fill(2), animate: false });
    expect(s1.cells.every((v) => v === 2)).toBe(true);
    expect(run(s1, { type: "undo" }).cells.every((v) => v === 0)).toBe(true);
  });
});
