/*
 * The board input (spec 8, "Board input"): a controlled, engine-agnostic grid
 * and the hook that holds its state. The engine's solver, generator and
 * conflict finder reach it through props and callbacks.
 */

/** Accessible names and announcements of the board, and their debounce. */
export { ANNOUNCE_DEBOUNCE_MS, cellLabel, noteValues } from "./announce.ts";
/** The keyboard map, folded under a disclosure; hidden on touch-only screens. */
export { BoardShortcuts } from "./BoardShortcuts.tsx";
/** The board's toolbar: undo, redo, paste, clear, and the testing aid when its callbacks are given. */
export {
  BoardToolbar,
  type BoardToolbarProps,
  TestingAid,
  type TestingAidProps,
} from "./BoardToolbar.tsx";
/** Pure state and reducer behind the hook, for tests and for code outside React. */
export {
  createEditorState,
  type EditorAction,
  type EditorState,
  editorReducer,
  HISTORY_LIMIT,
} from "./editorState.ts";
/** Rows, columns, boxes and peers of each board size. */
export {
  arePeers,
  boardIsSolved,
  boxSideOf,
  type Geometry,
  geometry,
  sideOf,
  unitCells,
} from "./geometry.ts";
/** Maps a key press to a board command; the two-digit window of 16x16. */
export { interpretKey, type KeyCommand, type KeyInput, TWO_DIGIT_MS } from "./keyboard.ts";
/** The number pad and its long-press time. */
export { LONG_PRESS_MS, NumberPad, type NumberPadProps } from "./NumberPad.tsx";
/** The board grid. */
export { SudokuBoard, type SudokuBoardProps } from "./SudokuBoard.tsx";
/** Shared types: sizes, modes, units, highlights, events and the testing aid's statuses. */
export type {
  AutofillStatus,
  BoardEvent,
  BoardHighlight,
  BoardMode,
  BoardSide,
  BoxSide,
  Difficulty,
  GenerateStatus,
  HighlightTone,
  MoveDirection,
  UnitKind,
  UnitRef,
} from "./types.ts";
/** The board's state and actions. */
export {
  type BoardEditor,
  type BoardEditorOptions,
  type ComputeConflicts,
  type EditOptions,
  type FillOptions,
  type MoveOptions,
  useBoardEditor,
} from "./useBoardEditor.ts";
