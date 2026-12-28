import { describe, expect, it } from "vitest";
import {
  type BoardFormat,
  formatBoard,
  parseBoard,
  symbolOf,
  symbolsFor,
  valueForKey,
} from "../../src/sudoku/index.ts";
import { cellsOf, n, PUZZLE_9, SIDES, solved, subset } from "../helpers/boards.ts";

describe("parseBoard", () => {
  it("reads one character per cell, with . and 0 as empty, and infers the size", () => {
    const four = parseBoard("1.3.0000.2...4.1");
    expect(four).toMatchObject({ ok: true, boxSide: 2, format: "characters" });
    if (four.ok) expect([...four.cells]).toEqual([1, 0, 3, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 4, 0, 1]);
    const nine = parseBoard(PUZZLE_9);
    expect(nine).toMatchObject({ ok: true, boxSide: 3 });
    if (nine.ok) expect(nine.cells[0]).toBe(5);
    expect(parseBoard(".".repeat(256))).toMatchObject({ ok: true, boxSide: 4 });
  });

  it("reads A to G (any case) as 10 to 16 on 16x16", () => {
    const text = `ABCDEFG${".".repeat(249)}`;
    const result = parseBoard(text);
    expect(result).toMatchObject({ ok: true, boxSide: 4 });
    if (result.ok) expect([...result.cells.slice(0, 7)]).toEqual([10, 11, 12, 13, 14, 15, 16]);
    const lower = parseBoard(text.toLowerCase());
    expect(lower.ok && [...lower.cells.slice(0, 7)]).toEqual([10, 11, 12, 13, 14, 15, 16]);
  });

  it("reads comma, semicolon and space separated numbers, including two digits", () => {
    const cells = Array.from({ length: 256 }, (_, i) => i % 17);
    const asCommas = parseBoard(cells.join(","));
    expect(asCommas).toMatchObject({ ok: true, boxSide: 4, format: "tokens" });
    if (asCommas.ok) expect([...asCommas.cells]).toEqual(cells);
    const asSpaces = parseBoard(cells.join(" "));
    expect(asSpaces).toMatchObject({ ok: true, boxSide: 4 });
    const asSemis = parseBoard(cells.join(";"));
    expect(asSemis).toMatchObject({ ok: true, boxSide: 4 });
  });

  it("ignores grid decoration and whitespace", () => {
    const grid = formatBoard(
      3,
      new Uint8Array(PUZZLE_9.length).map((_, i) => Number(PUZZLE_9[i])),
      "grid",
    );
    const result = parseBoard(grid);
    expect(result).toMatchObject({ ok: true, boxSide: 3 });
    if (result.ok) expect([...result.cells].join("")).toBe(PUZZLE_9);
  });

  it("fails on empty input", () => {
    expect(parseBoard("")).toEqual({ ok: false, reason: "empty" });
    expect(parseBoard("  \n ")).toEqual({ ok: false, reason: "empty" });
  });

  it("fails with cell-count for a size that is not 16, 81 or 256", () => {
    for (const count of [1, 15, 17, 80, 82, 255, 257]) {
      expect(parseBoard(".".repeat(count))).toMatchObject({
        ok: false,
        reason: "cell-count",
        count,
      });
    }
  });

  it("fails with cell-count when a required size is given and the count differs", () => {
    expect(parseBoard(".".repeat(81), { boxSide: 2 })).toMatchObject({
      ok: false,
      reason: "cell-count",
      count: 81,
      expected: [16],
    });
  });

  it("fails with symbol on a character that is no cell symbol, naming it and its position", () => {
    const text = `12x${".".repeat(13)}`;
    expect(parseBoard(text)).toMatchObject({ ok: false, reason: "symbol", symbol: "x", cell: 2 });
    expect(parseBoard(`1,2,z,${"0,".repeat(12)}0`)).toMatchObject({
      ok: false,
      reason: "symbol",
      symbol: "z",
      cell: 2,
    });
  });

  it("fails with out-of-range when a value exceeds the side", () => {
    // 4x4 with a 5.
    expect(parseBoard(`5${".".repeat(15)}`)).toMatchObject({
      ok: false,
      reason: "out-of-range",
      cell: 0,
      value: 5,
      max: 4,
    });
    // 9x9 with an A.
    expect(parseBoard(`A${".".repeat(80)}`)).toMatchObject({
      ok: false,
      reason: "out-of-range",
      value: 10,
      max: 9,
    });
    // 16x16 token 17.
    const tokens = ["17", ...Array.from({ length: 255 }, () => "0")].join(",");
    expect(parseBoard(tokens)).toMatchObject({
      ok: false,
      reason: "out-of-range",
      value: 17,
      max: 16,
    });
  });
});

describe("formatBoard and parseBoard round trips", () => {
  const formats: BoardFormat[] = ["compact", "grid", "tokens"];
  for (const box of SIDES) {
    for (const format of formats) {
      it(`${n(box)}x${n(box)} as ${format}`, () => {
        for (let seed = 0; seed < 4; seed++) {
          const cells =
            seed === 0 ? new Uint8Array(cellsOf(box)) : subset(solved(box, seed), 0.6, seed);
          const text = formatBoard(box, cells, format);
          const back = parseBoard(text);
          expect(back.ok).toBe(true);
          if (back.ok) {
            expect(back.boxSide).toBe(box);
            expect([...back.cells]).toEqual([...cells]);
          }
          const forced = parseBoard(text, { boxSide: box });
          expect(forced.ok && [...forced.cells]).toEqual([...cells]);
        }
      });
    }
  }

  it("compact 16x16 uses A to G and . for empty", () => {
    const cells = new Uint8Array(256);
    cells.set([1, 9, 10, 16], 0);
    expect(formatBoard(4, cells, "compact").slice(0, 5)).toBe("19AG.");
  });

  it("tokens use plain numbers and 0 for empty", () => {
    expect(formatBoard(2, Uint8Array.from([1, 0, 3, 4, ...new Array(12).fill(0)]), "tokens")).toBe(
      "1,0,3,4,0,0,0,0,0,0,0,0,0,0,0,0",
    );
  });
});

describe("symbols and keys", () => {
  it("symbolOf maps 1..9 to digits, 10..16 to A..G and empty to nothing", () => {
    expect(symbolOf(0)).toBe("");
    expect([1, 5, 9].map(symbolOf)).toEqual(["1", "5", "9"]);
    expect([10, 11, 12, 13, 14, 15, 16].map(symbolOf)).toEqual(["A", "B", "C", "D", "E", "F", "G"]);
  });

  it("symbolsFor lists n symbols", () => {
    expect(symbolsFor(2)).toEqual(["1", "2", "3", "4"]);
    expect(symbolsFor(3)).toHaveLength(9);
    expect(symbolsFor(4).slice(9)).toEqual(["A", "B", "C", "D", "E", "F", "G"]);
  });

  it("valueForKey accepts values up to n, clears on 0 . Backspace Delete space, else null", () => {
    expect(valueForKey(2, "4")).toBe(4);
    expect(valueForKey(2, "5")).toBeNull();
    expect(valueForKey(3, "9")).toBe(9);
    expect(valueForKey(3, "a")).toBeNull();
    expect(valueForKey(4, "a")).toBe(10);
    expect(valueForKey(4, "G")).toBe(16);
    expect(valueForKey(4, "H")).toBeNull();
    for (const key of ["0", ".", "Backspace", "Delete", " "]) expect(valueForKey(3, key)).toBe(0);
    expect(valueForKey(3, "Enter")).toBeNull();
    expect(valueForKey(3, "ArrowUp")).toBeNull();
  });
});
