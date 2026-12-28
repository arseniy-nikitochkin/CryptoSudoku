/**
 * `SudokuBoard` with `useBoardEditor` under Testing Library (spec 8 "Board
 * input"): keyboard, mouse and touch, 16x16 two-digit entry and the letters A
 * to G, notes, locked givens in solve mode, and conflicts marking both cells.
 */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type BoardEditor,
  SudokuBoard,
  TWO_DIGIT_MS,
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
  onPasteText?: (t: string) => void;
}) {
  const editor = useBoardEditor({
    boxSide: props.boxSide,
    givens: props.givens,
    initial: props.initial,
    computeConflicts: (box, cells) => findConflicts(box, cells),
  });
  editorRef.current = editor;
  return (
    <SudokuBoard
      editor={editor}
      mode={props.givens ? "solve" : "givens"}
      label="Puzzle"
      readOnly={props.readOnly}
      onPasteText={props.onPasteText}
    />
  );
}

const cell = (index: number): HTMLElement => {
  const el = document.querySelector<HTMLElement>(`[data-cell="${index}"]`);
  if (!el) throw new Error(`no cell ${index}`);
  return el;
};
const cellsNow = () => [...(editorRef.current as BoardEditor).cells];
const selected = () => (editorRef.current as BoardEditor).selected;

function press(index: number, key: string, init: KeyboardEventInit = {}) {
  const code = /^[0-9]$/.test(key)
    ? `Digit${key}`
    : /^[a-z]$/i.test(key)
      ? `Key${key.toUpperCase()}`
      : key;
  fireEvent.keyDown(cell(index), { key, code, ...init });
}

beforeEach(() => {
  editorRef = { current: null };
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("structure", () => {
  it("renders an ARIA grid with n x n cells and one tab stop", () => {
    for (const [box, n] of [
      [2, 4],
      [3, 9],
      [4, 16],
    ] as const) {
      render(<Harness boxSide={box} />);
      expect(screen.getByRole("grid", { name: "Puzzle" })).toBeTruthy();
      expect(document.querySelectorAll("[data-cell]")).toHaveLength(n * n);
      expect(document.querySelectorAll('[data-cell][tabindex="0"]')).toHaveLength(1);
      cleanup();
    }
  });

  it("renders no style attribute in its markup (the CSP blocks them)", () => {
    const { container } = render(
      <Harness boxSide={3} initial={new Array(81).fill(0).map((_, i) => (i % 9) + 1)} />,
    );
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
  });
});

describe("selecting with the mouse and touch", () => {
  it("clicking a cell selects it, and only that cell", () => {
    render(<Harness boxSide={3} />);
    fireEvent.click(cell(40));
    expect(selected()).toBe(40);
    expect(cell(40).getAttribute("aria-selected")).toBe("true");
    expect(document.querySelectorAll('[aria-selected="true"]')).toHaveLength(1);
    fireEvent.click(cell(3));
    expect(selected()).toBe(3);
    expect(cell(40).getAttribute("aria-selected")).toBe("false");
  });
});

describe("keyboard: arrows and the edges", () => {
  it("arrows move the selection and stop at the edges without wrapping", () => {
    render(<Harness boxSide={3} />);
    fireEvent.click(cell(0));
    press(0, "ArrowUp");
    press(0, "ArrowLeft");
    expect(selected()).toBe(0);
    press(0, "ArrowRight");
    expect(selected()).toBe(1);
    press(1, "ArrowDown");
    expect(selected()).toBe(10);
    press(10, "ArrowLeft");
    press(9, "ArrowLeft");
    expect(selected()).toBe(9);
    fireEvent.click(cell(80));
    press(80, "ArrowDown");
    press(80, "ArrowRight");
    expect(selected()).toBe(80);
    fireEvent.click(cell(8));
    press(8, "ArrowRight");
    expect(selected()).toBe(8);
  });

  it("Shift with an arrow jumps to the next empty cell", () => {
    const initial = new Array(16).fill(0);
    initial[1] = 2;
    initial[2] = 3;
    render(<Harness boxSide={2} initial={initial} />);
    fireEvent.click(cell(0));
    press(0, "ArrowRight", { shiftKey: true });
    expect(selected()).toBe(3);
  });

  it("Escape deselects", () => {
    render(<Harness boxSide={2} />);
    fireEvent.click(cell(2));
    press(2, "Escape");
    expect(selected()).toBeNull();
  });
});

describe("keyboard: digits, clear, undo and redo", () => {
  it("a digit fills the selected cell and a digit key does nothing without a selection", () => {
    render(<Harness boxSide={3} />);
    press(5, "7");
    expect(cellsNow()[5]).toBe(0);
    fireEvent.click(cell(5));
    press(5, "7");
    expect(cellsNow()[5]).toBe(7);
    expect(cell(5).textContent).toContain("7");
  });

  it("digits above the side are ignored: 5 on 4x4, nothing from 0", () => {
    render(<Harness boxSide={2} />);
    fireEvent.click(cell(0));
    press(0, "5");
    expect(cellsNow()[0]).toBe(0);
    press(0, "4");
    expect(cellsNow()[0]).toBe(4);
  });

  it("Backspace, Delete, 0 and Space clear the cell", () => {
    for (const key of ["Backspace", "Delete", "0", " "]) {
      render(
        <Harness boxSide={3} initial={[...new Array(40).fill(0), 6, ...new Array(40).fill(0)]} />,
      );
      fireEvent.click(cell(40));
      expect(cellsNow()[40]).toBe(6);
      press(40, key, key === " " ? { code: "Space" } : {});
      expect(cellsNow()[40], `key ${JSON.stringify(key)}`).toBe(0);
      cleanup();
    }
  });

  it("Ctrl+Z undoes, Ctrl+Shift+Z and Ctrl+Y redo, and Cmd+Z works", () => {
    render(<Harness boxSide={3} />);
    fireEvent.click(cell(0));
    press(0, "3");
    press(0, "ArrowRight");
    press(1, "4");
    expect(cellsNow().slice(0, 2)).toEqual([3, 4]);
    press(1, "z", { ctrlKey: true });
    expect(cellsNow().slice(0, 2)).toEqual([3, 0]);
    press(1, "z", { metaKey: true });
    expect(cellsNow().slice(0, 2)).toEqual([0, 0]);
    press(0, "z", { ctrlKey: true, shiftKey: true });
    expect(cellsNow().slice(0, 2)).toEqual([3, 0]);
    press(0, "y", { ctrlKey: true });
    expect(cellsNow().slice(0, 2)).toEqual([3, 4]);
  });

  it("an arrow key is not typed into the cell, and Tab is left to the browser", () => {
    render(<Harness boxSide={2} />);
    fireEvent.click(cell(0));
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    act(() => {
      cell(0).dispatchEvent(tab);
    });
    expect(tab.defaultPrevented).toBe(false);
    const arrow = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      code: "ArrowRight",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      cell(0).dispatchEvent(arrow);
    });
    expect(arrow.defaultPrevented).toBe(true);
  });

  it("read-only boards move the selection but take no edits", () => {
    render(<Harness boxSide={2} readOnly />);
    fireEvent.click(cell(0));
    press(0, "2");
    expect(cellsNow()[0]).toBe(0);
    press(0, "ArrowRight");
    expect(selected()).toBe(1);
  });
});

describe("16x16: two digits and the letters A to G", () => {
  it("1 then 0 to 6 within the window is 10 to 16", () => {
    for (const second of [0, 1, 2, 3, 4, 5, 6]) {
      render(<Harness boxSide={4} />);
      fireEvent.click(cell(0));
      press(0, "1");
      expect(cellsNow()[0]).toBe(1);
      press(0, String(second));
      expect(cellsNow()[0], `1 then ${second}`).toBe(10 + second);
      cleanup();
    }
  });

  it("a second digit after the window starts over: 1 then 5 is 5", () => {
    render(<Harness boxSide={4} />);
    fireEvent.click(cell(0));
    press(0, "1");
    vi.setSystemTime(Date.now() + TWO_DIGIT_MS + 50);
    press(0, "5");
    expect(cellsNow()[0]).toBe(5);
  });

  it("1 then 7 is not 17: it is 1, then 7", () => {
    render(<Harness boxSide={4} />);
    fireEvent.click(cell(0));
    press(0, "1");
    press(0, "7");
    expect(cellsNow()[0]).toBe(7);
  });

  it("a two-digit value is one undo step", () => {
    render(<Harness boxSide={4} />);
    fireEvent.click(cell(0));
    press(0, "1");
    press(0, "2");
    expect(cellsNow()[0]).toBe(12);
    press(0, "z", { ctrlKey: true });
    expect(cellsNow()[0]).toBe(0);
  });

  it("the letters A to G (either case) enter 10 to 16", () => {
    render(<Harness boxSide={4} />);
    fireEvent.click(cell(0));
    "ABCDEFG".split("").forEach((letter, i) => {
      press(0, letter);
      expect(cellsNow()[0]).toBe(10 + i);
      press(0, letter.toLowerCase());
      expect(cellsNow()[0]).toBe(10 + i);
    });
    // H is not a value.
    press(0, "h");
    expect(cellsNow()[0]).toBe(16);
  });

  it("letters are not values on 9x9", () => {
    render(<Harness boxSide={3} />);
    fireEvent.click(cell(0));
    press(0, "a");
    expect(cellsNow()[0]).toBe(0);
  });
});

describe("notes", () => {
  it("N switches notes mode, and digits then toggle candidates", () => {
    render(<Harness boxSide={3} />);
    fireEvent.click(cell(0));
    press(0, "n");
    expect(editorRef.current?.notesMode).toBe(true);
    press(0, "3");
    press(0, "5");
    expect(cellsNow()[0]).toBe(0);
    expect(editorRef.current?.notes[0]).toBe((1 << 2) | (1 << 4));
    press(0, "3");
    expect(editorRef.current?.notes[0]).toBe(1 << 4);
    expect(cell(0).getAttribute("aria-label")).toContain("note 5");
  });

  it("Shift with a digit toggles a note without notes mode", () => {
    render(<Harness boxSide={3} />);
    fireEvent.click(cell(0));
    press(0, "2", { shiftKey: true });
    expect(editorRef.current?.notes[0]).toBe(1 << 1);
    expect(cellsNow()[0]).toBe(0);
    expect(editorRef.current?.notesMode).toBe(false);
  });

  it("entering a value clears the notes of the cell, and Escape leaves notes mode first", () => {
    render(<Harness boxSide={3} />);
    fireEvent.click(cell(0));
    press(0, "2", { shiftKey: true });
    press(0, "4");
    expect(cellsNow()[0]).toBe(4);
    expect(editorRef.current?.notes[0]).toBe(0);
    press(0, "n");
    press(0, "Escape");
    expect(editorRef.current?.notesMode).toBe(false);
    expect(selected()).toBe(0);
  });

  it("notes of a 16x16 board accept the letters", () => {
    render(<Harness boxSide={4} />);
    fireEvent.click(cell(0));
    press(0, "b", { shiftKey: true });
    expect(editorRef.current?.notes[0]).toBe(1 << 10);
  });
});

describe("locked givens in solve mode", () => {
  const givens = new Array(81).fill(0);
  givens[0] = 5;

  it("a given cannot be changed by digit, clear or note, and the board says it is locked", () => {
    render(<Harness boxSide={3} givens={givens} />);
    fireEvent.click(cell(0));
    press(0, "7");
    expect(cellsNow()[0]).toBe(5);
    press(0, "Backspace");
    expect(cellsNow()[0]).toBe(5);
    press(0, "3", { shiftKey: true });
    expect(cellsNow()[0]).toBe(5);
    expect(editorRef.current?.notes[0]).toBe(0);
    expect(editorRef.current?.event).toMatchObject({ kind: "locked", index: 0 });
    expect(cell(0).getAttribute("aria-label")).toContain("given");
    expect(cell(0).getAttribute("aria-readonly")).toBe("true");
    expect(cell(0).getAttribute("data-given")).toBe("true");
  });

  it("a given can be selected, and the other cells stay editable", () => {
    render(<Harness boxSide={3} givens={givens} />);
    fireEvent.click(cell(0));
    expect(selected()).toBe(0);
    fireEvent.click(cell(1));
    press(1, "9");
    expect(cellsNow()[1]).toBe(9);
    expect(cell(1).getAttribute("data-given")).toBeNull();
  });

  it("clear keeps the givens and undo cannot remove them", () => {
    render(<Harness boxSide={3} givens={givens} />);
    fireEvent.click(cell(1));
    press(1, "9");
    act(() => editorRef.current?.clear());
    expect(cellsNow()[0]).toBe(5);
    expect(cellsNow()[1]).toBe(0);
    for (let i = 0; i < 5; i++) act(() => editorRef.current?.undo());
    expect(cellsNow()[0]).toBe(5);
  });

  it("a creator's board (givens mode) shows typed values as givens and every cell is editable", () => {
    render(<Harness boxSide={3} />);
    fireEvent.click(cell(0));
    press(0, "5");
    expect(cell(0).getAttribute("data-given")).toBe("true");
    press(0, "6");
    expect(cellsNow()[0]).toBe(6);
  });
});

describe("conflicts mark both cells", () => {
  it("two equal values in a row, a column and a box each mark both cells", () => {
    const cases: Array<[number, number]> = [
      [0, 8], // row
      [0, 72], // column
      [0, 20], // box
    ];
    for (const [a, b] of cases) {
      render(<Harness boxSide={3} />);
      fireEvent.click(cell(a));
      press(a, "5");
      expect(editorRef.current?.conflicts.size).toBe(0);
      fireEvent.click(cell(b));
      press(b, "5");
      expect([...(editorRef.current?.conflicts ?? [])].sort((x, y) => x - y)).toEqual([a, b]);
      expect(cell(a).getAttribute("data-conflict")).toBe("true");
      expect(cell(b).getAttribute("data-conflict")).toBe("true");
      expect(cell(a).getAttribute("aria-label")).toContain("conflict");
      expect(cell(b).getAttribute("aria-label")).toContain("conflict");
      // Fixing one clears both marks.
      press(b, "6");
      expect(cell(a).getAttribute("data-conflict")).toBeNull();
      expect(cell(b).getAttribute("data-conflict")).toBeNull();
      cleanup();
    }
  });

  it("cells that share no unit do not conflict", () => {
    render(<Harness boxSide={3} />);
    fireEvent.click(cell(0));
    press(0, "5");
    fireEvent.click(cell(40));
    press(40, "5");
    expect(editorRef.current?.conflicts.size).toBe(0);
  });

  it("a conflict with a locked given marks the given too", () => {
    const givens = new Array(81).fill(0);
    givens[0] = 5;
    render(<Harness boxSide={3} givens={givens} />);
    fireEvent.click(cell(1));
    press(1, "5");
    expect(cell(0).getAttribute("data-conflict")).toBe("true");
    expect(cell(1).getAttribute("data-conflict")).toBe("true");
  });
});

describe("paste", () => {
  it("hands the clipboard's text to the caller, once, and prevents the default", () => {
    const seen: string[] = [];
    render(<Harness boxSide={3} onPasteText={(t) => seen.push(t)} />);
    fireEvent.click(cell(0));
    fireEvent.paste(cell(0), {
      clipboardData: { getData: (type: string) => (type === "text/plain" ? "53..7...." : "") },
    });
    expect(seen).toEqual(["53..7...."]);
  });

  it("a read-only board ignores paste", () => {
    const seen: string[] = [];
    render(<Harness boxSide={3} readOnly onPasteText={(t) => seen.push(t)} />);
    fireEvent.paste(cell(0), { clipboardData: { getData: () => "x" } });
    expect(seen).toEqual([]);
  });
});
