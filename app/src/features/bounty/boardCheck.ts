import { useState } from "react";
import { checkSolution, type SolutionCheck } from "../../sudoku/rules.ts";
import type { BoardEditor, BoardHighlight, BoxSide } from "../board/index.ts";

/** What is wrong with a solution, in words, and where on the board. */
export type BoardProblem = {
  readonly message: string;
  readonly highlight: BoardHighlight;
  /** The cells it was found in. It applies only while the board is still this one. */
  readonly forCells: Uint8Array;
};

function where(cell: number, side: number): string {
  return `row ${Math.floor(cell / side) + 1}, column ${(cell % side) + 1}`;
}

/** Says why a solution failed the check of spec 5.5, and points at the cells. */
export function describeSolutionCheck(
  result: Exclude<SolutionCheck, { ok: true }>,
  solution: Uint8Array,
  side: number,
): { message: string; highlight: BoardHighlight } {
  if (result.error === "InvalidBoard") {
    return {
      message: "This board has an unsupported size.",
      highlight: { kind: "cells", cells: [], tone: "fail" },
    };
  }
  switch (result.reason) {
    case "empty": {
      const empty: number[] = [];
      for (let i = 0; i < solution.length; i++) if (solution[i] === 0) empty.push(i);
      return {
        message:
          empty.length === 1
            ? `One cell is still empty, at ${where(result.cell, side)}.`
            : `${empty.length} cells are still empty. The first is at ${where(result.cell, side)}.`,
        highlight: { kind: "cells", cells: empty, tone: "fail" },
      };
    }
    case "repeat":
      return {
        message: `The ${result.unit.kind} ${result.unit.index + 1} has ${result.value} twice, at ${where(result.firstCell, side)} and ${where(result.cell, side)}.`,
        highlight: { kind: result.unit.kind, index: result.unit.index, tone: "fail" },
      };
    case "out-of-range":
      return {
        message: `The value ${result.value} at ${where(result.cell, side)} is above ${result.max}.`,
        highlight: { kind: "cells", cells: [result.cell], tone: "fail" },
      };
    case "given-mismatch":
      return {
        message: `The given at ${where(result.cell, side)} was changed.`,
        highlight: { kind: "cells", cells: [result.cell], tone: "fail" },
      };
    case "length":
      return {
        message: "The board does not have the right number of cells.",
        highlight: { kind: "cells", cells: [], tone: "fail" },
      };
  }
}

/**
 * Checks the board in this browser before anything is sent (spec 8, solver
 * mode). `check()` returns a copy of the solution when it passes, and otherwise
 * records what is wrong; the problem goes away when the board changes.
 */
export function useBoardCheck(boxSide: BoxSide, givens: Uint8Array, editor: BoardEditor) {
  const [found, setFound] = useState<BoardProblem | null>(null);
  const problem = found !== null && found.forCells === editor.cells ? found : null;

  const check = (): Uint8Array | null => {
    const solution = editor.cells.slice();
    const result = checkSolution(boxSide, givens, solution);
    if (result.ok) {
      setFound(null);
      return solution;
    }
    setFound({
      ...describeSolutionCheck(result, solution, editor.side),
      forCells: editor.cells,
    });
    return null;
  };

  return { problem, check };
}
