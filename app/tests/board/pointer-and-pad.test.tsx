/**
 * Pointer and touch input on the board and the number pad (spec 8 "Board
 * input": keyboard, mouse or touch, the same for a creator and a solver).
 * Locked givens refuse input from every source.
 */

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type BoardEditor,
  LONG_PRESS_MS,
  NumberPad,
  SudokuBoard,
  useBoardEditor,
} from "../../src/features/board/index.ts";
import { findConflicts } from "../../src/sudoku/index.ts";

type Box = 2 | 3 | 4;
let editorRef: { current: BoardEditor | null } = { current: null };

function Harness(props: {
  boxSide: Box;
  givens?: number[];
  initial?: number[];
  readOnly?: boolean;
}) {
  const editor = useBoardEditor({
    boxSide: props.boxSide,
    givens: props.givens,
    initial: props.initial,
    computeConflicts: (box, cells) => findConflicts(box, cells),
  });
  editorRef.current = editor;
  const mode = props.givens ? "solve" : "givens";
  return (
    <>
      <SudokuBoard editor={editor} mode={mode} label="Puzzle" readOnly={props.readOnly} />
      <NumberPad editor={editor} mode={mode} readOnly={props.readOnly} sticky={false} />
    </>
  );
}

const cell = (index: number): HTMLElement => {
  const el = document.querySelector<HTMLElement>(`[data-cell="${index}"]`);
  if (!el) throw new Error(`no cell ${index}`);
  return el;
};
const padKey = (digit: number): HTMLElement => {
  const el = document.querySelector<HTMLElement>(`[data-digit="${digit}"]`);
  if (!el) throw new Error(`no pad key ${digit}`);
  return el;
};
const erase = () => document.querySelector<HTMLElement>("[data-pad-erase]") as HTMLElement;
const notesSwitch = () => document.querySelector<HTMLElement>("[data-pad-notes]") as HTMLElement;
const editor = () => editorRef.current as BoardEditor;
const cellsNow = () => [...editor().cells];
const bit = (digit: number) => 1 << (digit - 1);

/** A tap with a pointer of `type`: pointerdown, pointerup, then the click the browser sends. */
function tap(el: HTMLElement, type: "mouse" | "touch" | "pen") {
  fireEvent.pointerDown(el, { pointerType: type, button: 0 });
  fireEvent.pointerUp(el, { pointerType: type, button: 0 });
  fireEvent.click(el);
}

beforeEach(() => {
  editorRef = { current: null };
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("selecting by pointer", () => {
  it("a mouse press selects at once, before any click", () => {
    render(<Harness boxSide={3} />);
    fireEvent.pointerDown(cell(20), { pointerType: "mouse", button: 0 });
    expect(editor().selected).toBe(20);
  });

  it("a touch or pen press alone selects nothing, so a scroll gesture does not select; the tap's click does", () => {
    for (const type of ["touch", "pen"] as const) {
      render(<Harness boxSide={3} />);
      fireEvent.pointerDown(cell(20), { pointerType: type, button: 0 });
      expect(editor().selected).toBeNull();
      fireEvent.click(cell(20));
      expect(editor().selected).toBe(20);
      cleanup();
    }
  });

  it("a tap of each pointer type selects that cell and only that cell", () => {
    render(<Harness boxSide={3} />);
    for (const [type, index] of [
      ["mouse", 5],
      ["touch", 44],
      ["pen", 70],
    ] as const) {
      tap(cell(index), type);
      expect(editor().selected).toBe(index);
      expect(document.querySelectorAll('[aria-selected="true"]')).toHaveLength(1);
    }
  });

  it("a mouse right-click clears the cell, and a touch long-press context menu does not", () => {
    render(
      <Harness boxSide={3} initial={new Array(81).fill(0).map((_, i) => (i === 7 ? 4 : 0))} />,
    );
    expect(cellsNow()[7]).toBe(4);
    fireEvent.pointerDown(cell(7), { pointerType: "touch", button: 0 });
    fireEvent.contextMenu(cell(7));
    expect(cellsNow()[7]).toBe(4);
    // Even a non-mouse pointer reporting the secondary button or Control does not erase.
    fireEvent.pointerDown(cell(7), { pointerType: "pen", button: 2 });
    fireEvent.contextMenu(cell(7));
    expect(cellsNow()[7]).toBe(4);
    fireEvent.pointerDown(cell(7), { pointerType: "touch", button: 0, ctrlKey: true });
    fireEvent.contextMenu(cell(7));
    expect(cellsNow()[7]).toBe(4);
    fireEvent.pointerDown(cell(7), { pointerType: "mouse", button: 2 });
    fireEvent.contextMenu(cell(7));
    expect(cellsNow()[7]).toBe(0);
  });
});

describe("the number pad", () => {
  it("renders one key per digit, a notes switch and an eraser", () => {
    for (const [box, side] of [
      [2, 4],
      [3, 9],
      [4, 16],
    ] as const) {
      render(<Harness boxSide={box} />);
      expect(document.querySelectorAll("[data-digit]")).toHaveLength(side);
      expect(notesSwitch()).toBeTruthy();
      expect(erase()).toBeTruthy();
      cleanup();
    }
  });

  it("with no cell selected, a digit and the eraser change nothing", () => {
    render(
      <Harness boxSide={3} initial={new Array(81).fill(0).map((_, i) => (i === 0 ? 2 : 0))} />,
    );
    expect(editor().selected).toBeNull();
    expect(padKey(5).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(padKey(5));
    fireEvent.click(erase());
    expect(cellsNow()[0]).toBe(2);
    expect(cellsNow().filter((v) => v !== 0)).toHaveLength(1);
  });

  it("a digit enters the value in the selected cell, replaces it, and the eraser empties it", () => {
    render(<Harness boxSide={3} />);
    tap(cell(10), "touch");
    fireEvent.click(padKey(7));
    expect(cellsNow()[10]).toBe(7);
    fireEvent.click(padKey(2));
    expect(cellsNow()[10]).toBe(2);
    expect(cellsNow().filter((v) => v !== 0)).toHaveLength(1);
    fireEvent.click(erase());
    expect(cellsNow()[10]).toBe(0);
  });

  it("works on every size: 16x16 enters digit 16", () => {
    render(<Harness boxSide={4} />);
    tap(cell(3), "mouse");
    fireEvent.click(padKey(16));
    expect(cellsNow()[3]).toBe(16);
  });

  it("the notes switch turns the digits into candidate toggles and leaves the value alone", () => {
    render(<Harness boxSide={3} />);
    tap(cell(10), "mouse");
    fireEvent.click(notesSwitch());
    expect(notesSwitch().getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(padKey(3));
    fireEvent.click(padKey(5));
    expect(cellsNow()[10]).toBe(0);
    expect(editor().notes[10]).toBe(bit(3) | bit(5));
    fireEvent.click(padKey(3));
    expect(editor().notes[10]).toBe(bit(5));
    fireEvent.click(notesSwitch());
    expect(notesSwitch().getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(padKey(9));
    expect(cellsNow()[10]).toBe(9);
  });

  it("holding a digit on a touch screen for the long-press time toggles it as a note, and the release is not also an entry", () => {
    render(<Harness boxSide={3} />);
    tap(cell(10), "touch");
    fireEvent.pointerDown(padKey(4), { pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(LONG_PRESS_MS - 1);
    });
    expect(editor().notes[10]).toBe(0);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(editor().notes[10]).toBe(bit(4));
    fireEvent.pointerUp(padKey(4), { pointerType: "touch" });
    fireEvent.click(padKey(4));
    expect(cellsNow()[10]).toBe(0);
    expect(editor().notes[10]).toBe(bit(4));
  });

  it("a touch tap shorter than the long-press time enters the value", () => {
    render(<Harness boxSide={3} />);
    tap(cell(10), "touch");
    fireEvent.pointerDown(padKey(4), { pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(LONG_PRESS_MS - 100);
    });
    fireEvent.pointerUp(padKey(4), { pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    fireEvent.click(padKey(4));
    expect(cellsNow()[10]).toBe(4);
    expect(editor().notes[10]).toBe(0);
  });

  it("a mouse never starts a long press", () => {
    render(<Harness boxSide={3} />);
    tap(cell(10), "mouse");
    fireEvent.pointerDown(padKey(4), { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    });
    expect(editor().notes[10]).toBe(0);
  });

  it("a read-only board refuses the pad, the cells' pointer and the notes switch", () => {
    render(
      <Harness
        boxSide={3}
        readOnly
        initial={new Array(81).fill(0).map((_, i) => (i === 10 ? 6 : 0))}
      />,
    );
    // Selection still works, so a reader can look; nothing changes.
    tap(cell(10), "mouse");
    fireEvent.click(padKey(1));
    fireEvent.click(erase());
    fireEvent.click(notesSwitch());
    fireEvent.pointerDown(padKey(2), { pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(LONG_PRESS_MS + 10);
    });
    fireEvent.pointerDown(cell(10), { pointerType: "mouse", button: 2 });
    fireEvent.contextMenu(cell(10));
    expect(cellsNow()[10]).toBe(6);
    expect(cellsNow().filter((v) => v !== 0)).toHaveLength(1);
    expect(editor().notes[10]).toBe(0);
    expect(editor().notesMode).toBe(false);
  });
});

describe("locked givens refuse input from every source", () => {
  const givens = new Array(81).fill(0);
  givens[0] = 5;
  givens[1] = 6;

  function lockedCellStays(index: number, value: number) {
    expect(cellsNow()[index]).toBe(value);
    expect(editor().notes[index]).toBe(0);
    expect(editor().event).toMatchObject({ kind: "locked", index });
  }

  it("pad digit", () => {
    render(<Harness boxSide={3} givens={givens} />);
    tap(cell(0), "mouse");
    fireEvent.click(padKey(9));
    lockedCellStays(0, 5);
  });

  it("pad eraser", () => {
    render(<Harness boxSide={3} givens={givens} />);
    tap(cell(0), "touch");
    fireEvent.click(erase());
    lockedCellStays(0, 5);
  });

  it("pad digit in notes mode", () => {
    render(<Harness boxSide={3} givens={givens} />);
    tap(cell(1), "mouse");
    fireEvent.click(notesSwitch());
    fireEvent.click(padKey(2));
    lockedCellStays(1, 6);
  });

  it("long press on a pad digit", () => {
    render(<Harness boxSide={3} givens={givens} />);
    tap(cell(1), "touch");
    fireEvent.pointerDown(padKey(2), { pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(LONG_PRESS_MS + 10);
    });
    fireEvent.pointerUp(padKey(2), { pointerType: "touch" });
    lockedCellStays(1, 6);
  });

  it("mouse right-click", () => {
    render(<Harness boxSide={3} givens={givens} />);
    fireEvent.pointerDown(cell(0), { pointerType: "mouse", button: 2 });
    fireEvent.contextMenu(cell(0));
    lockedCellStays(0, 5);
  });

  it("keyboard digit, note and Backspace", () => {
    render(<Harness boxSide={3} givens={givens} />);
    tap(cell(0), "mouse");
    fireEvent.keyDown(cell(0), { key: "7", code: "Digit7" });
    fireEvent.keyDown(cell(0), { key: "3", code: "Digit3", shiftKey: true });
    fireEvent.keyDown(cell(0), { key: "Backspace", code: "Backspace" });
    fireEvent.keyDown(cell(0), { key: "Delete", code: "Delete" });
    lockedCellStays(0, 5);
  });

  it("the editor's own actions", () => {
    render(<Harness boxSide={3} givens={givens} />);
    act(() => {
      editor().setCell(0, 8);
      editor().clearCell(0);
      editor().toggleNote(0, 3);
    });
    lockedCellStays(0, 5);
  });

  it("a given cell is still selectable by every pointer type and the neighbour stays editable", () => {
    render(<Harness boxSide={3} givens={givens} />);
    for (const type of ["mouse", "touch", "pen"] as const) {
      tap(cell(0), type);
      expect(editor().selected).toBe(0);
    }
    tap(cell(2), "touch");
    fireEvent.click(padKey(9));
    expect(cellsNow()[2]).toBe(9);
  });
});
