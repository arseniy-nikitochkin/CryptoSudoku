import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  BoardShortcuts,
  BoardToolbar,
  type BoxSide,
  type Difficulty,
  type GenerateStatus,
  NumberPad,
  SudokuBoard,
  TestingAid,
  useBoardEditor,
} from "../features/board/index.ts";
import { CreateForm } from "../features/bounty/CreateForm.tsx";
import { Page, PageHeader, Section, Split } from "../layout/Page.tsx";
import { pageHead } from "../lib/head.ts";
import { intentHandlers, usePreloadOnIdle } from "../lib/preload.ts";
import { cellsEqual } from "../sudoku/board.ts";
import { EngineCancelledError, getSudokuEngine } from "../sudoku/engine-client.ts";
import { formatBoard, type ParseResult, parseBoard } from "../sudoku/format.ts";
import { findConflicts } from "../sudoku/rules.ts";
import { BOARD_FIT } from "../ui/BoardSkeleton.tsx";
import { SegmentedControl, type SegmentedOption } from "../ui/SegmentedControl.tsx";

export const Route = createFileRoute("/create")({
  head: () => pageHead({ title: "Create a bounty", path: "/create" }),
  component: CreateBounty,
});

type Size = "4" | "9" | "16";

const SIZE_OPTIONS: ReadonlyArray<SegmentedOption<Size>> = [
  { value: "4", label: "4×4" },
  { value: "9", label: "9×9" },
  { value: "16", label: "16×16" },
];

const BOX_SIDES: Record<Size, BoxSide> = { "4": 2, "9": 3, "16": 4 };
const SIZE_OF: Record<BoxSide, Size> = { 2: "4", 3: "9", 4: "16" };

/** How long a paste result stays under the toolbar, in ms. */
const NOTICE_MS = 4000;

/** Starts the engine's worker, so Generate answers at once. */
const prewarmEngine = async () => getSudokuEngine().prewarm();

/** A puzzle's solution, valid while the board still holds exactly these givens. */
type KnownSolution = { boxSide: BoxSide; givens: Uint8Array; solution: Uint8Array };

/** What a paste that is not a board says. */
const PASTE_FAILURES: Record<Exclude<ParseResult, { ok: true }>["reason"], string> = {
  empty: "The pasted text is empty.",
  "cell-count": "No 4×4, 9×9 or 16×16 board found in the pasted text.",
  symbol: "The pasted text has characters that are not digits, letters A–G, dots or zeros.",
  "out-of-range": "The pasted board has a value too large for its size.",
};

/**
 * The creator form's layout (spec 8, creator mode): the board as the focal
 * element, and the admission mode, prize and schedule in the quiet column. The
 * generator and the submission replace the placeholders.
 */
function CreateBounty() {
  const [size, setSize] = useState<Size>("9");
  const editor = useBoardEditor({ boxSide: BOX_SIDES[size], computeConflicts: findConflicts });
  usePreloadOnIdle(prewarmEngine);
  // The generation in flight, cancelled when the board changes size or is replaced.
  const generation = useRef<AbortController | null>(null);
  useEffect(() => () => generation.current?.abort(), []);
  // The testing aid's solution: from the generator, or from the solver for a typed board.
  const [known, setKnown] = useState<KnownSolution | null>(null);
  const [showSolution, setShowSolution] = useState(false);
  const [solving, setSolving] = useState(false);
  const solveRun = useRef<AbortController | null>(null);
  useEffect(() => () => solveRun.current?.abort(), []);
  // Any edit to the givens makes a known solution stale, and hides it.
  const solution =
    known && known.boxSide === editor.boxSide && cellsEqual(known.givens, editor.cells)
      ? known.solution
      : null;
  const boardEmpty = editor.cells.every((value) => value === 0);
  // The board typed at each size, so switching sizes and back loses nothing.
  const drafts = useRef<Partial<Record<Size, Uint8Array>>>({});
  const [generateStatus, setGenerateStatus] = useState<GenerateStatus>({ state: "idle" });
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);

  const say = (message: string) => {
    setNotice(message);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), NOTICE_MS);
  };

  const cancelGeneration = () => {
    generation.current?.abort();
    generation.current = null;
    solveRun.current?.abort();
    solveRun.current = null;
    setSolving(false);
  };

  const changeSize = (next: Size) => {
    if (next === size) return;
    cancelGeneration();
    drafts.current[size] = editor.cells;
    const draft = drafts.current[next];
    if (draft) editor.load(BOX_SIDES[next], draft);
    setSize(next);
    setGenerateStatus({ state: "idle" });
  };

  const pasteBoard = (text: string) => {
    const board = parseBoard(text);
    if (!board.ok) {
      say(PASTE_FAILURES[board.reason]);
      return;
    }
    cancelGeneration();
    const n = board.boxSide * board.boxSide;
    if (board.boxSide === editor.boxSide) {
      editor.fill(board.cells, { animate: true });
    } else {
      drafts.current[size] = editor.cells;
      editor.load(board.boxSide, board.cells, { animate: true });
      setSize(SIZE_OF[board.boxSide]);
    }
    setGenerateStatus({ state: "idle" });
    say(`Pasted a ${n}×${n} board.`);
  };

  // Runs in the engine's worker; a 16x16 puzzle reports when uniqueness was not proved (spec 8).
  const generate = async (difficulty: Difficulty) => {
    cancelGeneration();
    const controller = new AbortController();
    generation.current = controller;
    setGenerateStatus({ state: "working" });
    try {
      const puzzle = await getSudokuEngine().generate(
        { boxSide: editor.boxSide, difficulty },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      editor.fill(puzzle.givens, { animate: true });
      setKnown({ boxSide: puzzle.boxSide, givens: puzzle.givens, solution: puzzle.solution });
      setGenerateStatus({ state: "done", unique: puzzle.uniqueness === "proved" });
    } catch (error) {
      if (controller.signal.aborted || error instanceof EngineCancelledError) return;
      setGenerateStatus({ state: "failed", message: "The generator stopped. Try again." });
    } finally {
      if (generation.current === controller) generation.current = null;
    }
  };

  /** The board's solution: the known one, or one the solver finds within 10 s (spec 8). */
  const findSolution = async (): Promise<Uint8Array | null> => {
    if (solution) return solution;
    solveRun.current?.abort();
    const controller = new AbortController();
    solveRun.current = controller;
    const boxSide = editor.boxSide;
    const givens = editor.cells;
    setSolving(true);
    try {
      const result = await getSudokuEngine().solve(boxSide, givens, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return null;
      switch (result.status) {
        case "solved":
          setKnown({ boxSide, givens, solution: result.solution });
          return result.solution;
        case "no-solution":
          say("This puzzle has no solution.");
          return null;
        case "gave-up":
          say("The solver gave up after 10 seconds. Add more givens and try again.");
          return null;
        case "invalid-givens":
          say("The puzzle breaks the rules. Fix the cells marked in red first.");
          return null;
      }
    } catch (error) {
      if (!controller.signal.aborted && !(error instanceof EngineCancelledError)) {
        say("The solver stopped. Try again.");
      }
      return null;
    } finally {
      if (solveRun.current === controller) {
        solveRun.current = null;
        setSolving(false);
      }
    }
  };

  const toggleSolution = async () => {
    if (showSolution && solution) {
      setShowSolution(false);
      return;
    }
    if (await findSolution()) setShowSolution(true);
  };

  const copySolution = async () => {
    const found = await findSolution();
    if (!found) return;
    try {
      await navigator.clipboard.writeText(formatBoard(editor.boxSide, found));
      say("Solution copied. Paste it onto the board on the bounty's page.");
    } catch {
      say("The browser did not allow copying to the clipboard.");
    }
  };

  return (
    <Page>
      <PageHeader
        eyebrow="Create"
        title="New bounty"
        description="Enter a puzzle, fund the prize and set the schedule. The prize is deposited when the bounty is created, and only the program pays it out."
      />
      <Split
        main={
          <Section
            title="Puzzle"
            description="Type the givens, paste a board, or generate one with a single solution."
            className={BOARD_FIT}
          >
            <BoardToolbar
              editor={editor}
              onPasteText={pasteBoard}
              notice={notice}
              start={
                <SegmentedControl
                  aria-label="Board size"
                  size="sm"
                  options={SIZE_OPTIONS}
                  value={size}
                  onChange={changeSize}
                />
              }
            />
            <div className="flex flex-col gap-3">
              <SudokuBoard
                editor={editor}
                mode="givens"
                label="Puzzle"
                ghost={showSolution ? solution : null}
                onPasteText={pasteBoard}
              />
              <NumberPad editor={editor} mode="givens" />
            </div>
            <div className="flex flex-col gap-5">
              <div {...intentHandlers(prewarmEngine)}>
                <TestingAid
                  onGenerate={generate}
                  generateStatus={generateStatus}
                  onToggleSolution={toggleSolution}
                  solutionShown={showSolution && solution !== null}
                  solutionBusy={solving}
                  onCopySolution={copySolution}
                  solutionDisabled={boardEmpty}
                />
              </div>
              <BoardShortcuts side={editor.side} />
            </div>
          </Section>
        }
        aside={<CreateForm boxSide={editor.boxSide} cells={editor.cells} />}
      />
    </Page>
  );
}
