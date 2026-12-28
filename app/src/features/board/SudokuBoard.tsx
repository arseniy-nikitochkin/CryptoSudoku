import {
  type ClipboardEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type PointerEvent,
  type Ref,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { cn } from "../../lib/cn.ts";
import { cellLabel, describeEvent, noteValues, useAnnouncer } from "./announce.ts";
import { boardIsSolved, geometry, unitCells } from "./geometry.ts";
import { interpretKey, type KeyCommand, TWO_DIGIT_MS } from "./keyboard.ts";
import { cascade, drawLines, popEntry, shakeCell, sweepUnit, waveFrom } from "./motion.ts";
import type {
  BoardEvent,
  BoardHighlight,
  BoardMode,
  BoardSide,
  BoxSide,
  HighlightTone,
} from "./types.ts";
import type { BoardEditor } from "./useBoardEditor.ts";

/*
 * The board input: a CSS grid of cells with ARIA grid semantics and one tab
 * stop. State lives in the editor hook; this component renders it, reads the
 * keyboard, mouse and touch, and plays the motion.
 *
 * Speed: cells are memoised and take primitive props, so an entry re-renders
 * the cells whose look changes, not all 256. Highlights are data attributes
 * styled in CSS. Hover bands, the selection frame and the highlight ring are
 * three overlay elements moved by custom properties set through the CSSOM, so
 * the pointer moving over the board renders nothing.
 *
 * The server renders the whole board at its final size. No markup it renders
 * carries a style attribute: the content security policy blocks them.
 */

/** Props of {@link SudokuBoard}. */
export type SudokuBoardProps = {
  /** The state from {@link useBoardEditor}. */
  editor: BoardEditor;
  /** "givens": a creator types the puzzle. "solve": a solver fills in around locked givens. */
  mode: BoardMode;
  /** Shows the board and allows moving the selection, but no edits. */
  readOnly?: boolean | undefined;
  /** Accessible name of the grid, such as "Puzzle" or "Solution". */
  label: string;
  /** A row, column, box or set of cells to mark from outside, such as a check on chain. */
  highlight?: BoardHighlight | null | undefined;
  /**
   * Values drawn faintly in the empty cells, such as a puzzle's solution shown by the
   * testing aid. They are not part of the board and cannot be edited.
   */
  ghost?: Uint8Array | null | undefined;
  /** Called with the clipboard's text when a board is pasted onto the grid. The caller parses it. */
  onPasteText?: ((text: string) => void) | undefined;
  className?: string | undefined;
};

type SizeStyle = {
  root: string;
  grid: string;
  digit: string;
  given: string;
  entry: string;
  notes: string;
  note: string;
};

// Literal class names per size, so Tailwind sees them. --n is the side, --b the box side,
// --cell one cell's width in container units of the board.
const SIZE: Record<BoardSide, SizeStyle> = {
  4: {
    root: "[--n:4] [--b:2]",
    grid: "grid-cols-4 grid-rows-4",
    digit: "text-[length:calc(var(--cell)*0.4)] tracking-[-0.02em]",
    given: "font-normal",
    entry: "font-light",
    notes: "grid-cols-2 grid-rows-2 p-[12%]",
    note: "text-[length:calc(var(--cell)*0.16)]",
  },
  9: {
    root: "[--n:9] [--b:3]",
    grid: "grid-cols-9 grid-rows-9",
    digit: "text-[length:calc(var(--cell)*0.5)]",
    given: "font-medium",
    entry: "font-normal",
    notes: "grid-cols-3 grid-rows-3 p-[9%]",
    note: "text-[length:calc(var(--cell)*0.235)]",
  },
  16: {
    root: "[--n:16] [--b:4]",
    grid: "grid-cols-16 grid-rows-16",
    digit: "text-[length:calc(var(--cell)*0.46)] tracking-[-0.05em]",
    given: "font-medium",
    entry: "font-normal",
    // Unused: 16x16 notes flow (FLOWING_NOTES).
    notes: "",
    note: "",
  },
};

const HELP: Record<BoardSide, string> = {
  4: "Arrow keys move; Shift with an arrow jumps to the next empty cell. Type 1 to 4 to fill a cell; Backspace, Delete, 0 or Space clears it. N switches notes; Shift with a digit toggles a note. Ctrl or Command with Z undoes.",
  9: "Arrow keys move; Shift with an arrow jumps to the next empty cell. Type 1 to 9 to fill a cell; Backspace, Delete, 0 or Space clears it. N switches notes; Shift with a digit toggles a note. Ctrl or Command with Z undoes.",
  16: "Arrow keys move; Shift with an arrow jumps to the next empty cell. Type 1 to 16: two digits in quick succession, or the letters A to G for 10 to 16. Backspace, Delete or Space clears a cell. N switches notes; Shift with a digit toggles a note. Ctrl or Command with Z undoes.",
};

/** Stroke widths of the grid lines, in screen pixels: box lines are drawn twice as heavy. */
const CELL_STROKE = 1;
const BOX_STROKE = 2;

type CellWash = "conflict" | HighlightTone | "selected" | "same" | "peer";

type CellProps = {
  index: number;
  row: number;
  col: number;
  box: number;
  side: BoardSide;
  value: number;
  notes: number;
  /** The selected cell's value when this cell has it as a candidate, otherwise 0. */
  noteMark: number;
  /** A faint value shown while the cell is empty, otherwise 0. */
  ghost: number;
  given: boolean;
  conflict: boolean;
  selected: boolean;
  peer: boolean;
  same: boolean;
  highlight: HighlightTone | undefined;
  tabbable: boolean;
  mode: BoardMode;
  readOnly: boolean;
};

// Cell styles sit once on the grid, as descendant rules, rather than on each of up to 256
// cells: the server-rendered page stays small. Washes and ink are keyed by data attributes.
const CELLS_CLASS = cn(
  "**:data-cell:relative **:data-cell:flex **:data-cell:items-center **:data-cell:justify-center **:data-cell:overflow-hidden **:data-cell:outline-none",
  "**:data-cell:transition-[background-color,color] **:data-cell:duration-(--dur-quick) **:data-cell:ease-out",
  "**:data-[wash=peer]:bg-(--peer) **:data-[wash=same]:bg-accent-soft/55 **:data-[wash=selected]:bg-accent-soft",
  "**:data-[wash=conflict]:bg-danger-soft **:data-[wash=check]:bg-accent-soft",
  "**:data-[wash=pass]:bg-success-soft **:data-[wash=fail]:bg-danger-soft",
  "**:data-[ink=given]:text-ink **:data-[ink=entry]:text-accent **:data-[ink=conflict]:text-danger",
  "**:data-fx:pointer-events-none **:data-fx:absolute **:data-fx:inset-0 **:data-fx:bg-accent-soft **:data-fx:opacity-0",
);

/** One cell. Memoised on primitive props, so only cells whose look changes re-render. */
const Cell = memo(function Cell(props: CellProps) {
  const { index, row, col, box, side, value, notes, given, conflict, selected } = props;
  const style = SIZE[side];
  const wash: CellWash | undefined = conflict
    ? "conflict"
    : (props.highlight ??
      (selected ? "selected" : props.same ? "same" : props.peer ? "peer" : undefined));
  return (
    // The ARIA grid pattern on a CSS grid: table elements whose display is changed lose their
    // semantics in some browsers, so rows and cells are divs with roles.
    // biome-ignore lint/a11y/useSemanticElements: see above
    <div
      role="gridcell"
      tabIndex={props.tabbable ? 0 : -1}
      aria-selected={selected}
      aria-readonly={props.readOnly || (given && props.mode === "solve") || undefined}
      aria-label={
        cellLabel(row, col, value, notes, { given, conflict, mode: props.mode }) +
        (!value && props.ghost ? `, solution ${props.ghost}` : "")
      }
      data-cell={index}
      data-row={row}
      data-col={col}
      data-box={box}
      data-value={value || undefined}
      data-given={given || undefined}
      data-selected={selected || undefined}
      data-peer={props.peer || undefined}
      data-same={props.same || undefined}
      data-conflict={conflict || undefined}
      data-highlight={props.highlight}
      data-wash={wash}
      data-ink={conflict ? "conflict" : given ? "given" : "entry"}
    >
      <span data-fx="" aria-hidden="true" />
      {value ? (
        <span
          data-digit=""
          aria-hidden="true"
          className={cn(
            "relative tabular leading-none",
            style.digit,
            given ? style.given : style.entry,
            props.same && "font-semibold",
          )}
        >
          {value}
        </span>
      ) : props.ghost ? (
        <span
          data-ghost=""
          aria-hidden="true"
          className={cn(
            "relative tabular leading-none text-ink-faint transition-opacity duration-(--dur-gentle) ease-out starting:opacity-0",
            style.digit,
            style.entry,
          )}
        >
          {props.ghost}
        </span>
      ) : notes ? (
        <NoteMarks mask={notes} mark={props.noteMark} side={side} />
      ) : null}
    </div>
  );
});

// On 16x16 a fixed slot per candidate leaves each two-digit note too small to read, so the
// candidates are set as a short centred list instead, larger the fewer there are.
const FLOWING_NOTES = [
  { upTo: 1, cols: "grid-cols-[auto]", font: "text-[length:calc(var(--cell)*0.27)]" },
  { upTo: 4, cols: "grid-cols-[auto_auto]", font: "text-[length:calc(var(--cell)*0.27)]" },
  { upTo: 9, cols: "grid-cols-[repeat(3,auto)]", font: "text-[length:calc(var(--cell)*0.21)]" },
  { upTo: 16, cols: "grid-cols-[repeat(4,auto)]", font: "text-[length:calc(var(--cell)*0.16)]" },
] as const;

function NoteMarks({ mask, mark, side }: { mask: number; mark: number; side: BoardSide }) {
  const style = SIZE[side];
  if (side === 16) {
    const values = noteValues(mask);
    const flow = FLOWING_NOTES.find((f) => values.length <= f.upTo) ?? FLOWING_NOTES[3];
    return (
      <span
        data-notes=""
        aria-hidden="true"
        className={cn(
          "relative grid size-full place-content-center gap-x-[0.32em] tabular leading-[1.05] tracking-[-0.06em]",
          flow.cols,
          flow.font,
        )}
      >
        {values.map((v) => (
          <span
            key={v}
            className={cn(
              "text-center",
              v === mark ? "font-semibold text-accent" : "text-ink-muted",
            )}
          >
            {v}
          </span>
        ))}
      </span>
    );
  }
  const slots = [];
  for (let v = 1; v <= side; v++) {
    const on = (mask & (1 << (v - 1))) !== 0;
    slots.push(
      <span
        key={v}
        className={cn(
          "flex items-center justify-center tabular leading-none",
          style.note,
          v === mark ? "font-semibold text-accent" : "text-ink-muted",
        )}
      >
        {on ? v : null}
      </span>,
    );
  }
  return (
    <span data-notes="" aria-hidden="true" className={cn("relative grid size-full", style.notes)}>
      {slots}
    </span>
  );
}

/** Grid lines as two layers, vertical and horizontal, so they can draw in when the size changes. */
function GridLines({
  side,
  boxSide,
  verticalRef,
  horizontalRef,
}: {
  side: BoardSide;
  boxSide: BoxSide;
  verticalRef: Ref<SVGSVGElement>;
  horizontalRef: Ref<SVGSVGElement>;
}) {
  let vCells = "";
  let vBoxes = "";
  let hCells = "";
  let hBoxes = "";
  for (let i = 1; i < side; i++) {
    const v = `M${i} 0V${side}`;
    const h = `M0 ${i}H${side}`;
    if (i % boxSide === 0) {
      vBoxes += v;
      hBoxes += h;
    } else {
      vCells += v;
      hCells += h;
    }
  }
  const layer = "pointer-events-none absolute inset-0 size-full overflow-visible";
  return (
    <>
      {[
        { ref: verticalRef, cells: vCells, boxes: vBoxes, origin: "origin-top" },
        { ref: horizontalRef, cells: hCells, boxes: hBoxes, origin: "origin-left" },
      ].map((lines) => (
        <svg
          key={lines.origin}
          ref={lines.ref}
          aria-hidden="true"
          viewBox={`0 0 ${side} ${side}`}
          preserveAspectRatio="none"
          shapeRendering="crispEdges"
          className={cn(layer, lines.origin)}
        >
          <path
            d={lines.cells}
            className="stroke-line"
            strokeWidth={CELL_STROKE}
            vectorEffect="non-scaling-stroke"
            fill="none"
          />
          <path
            d={lines.boxes}
            className="stroke-line-strong"
            strokeWidth={BOX_STROKE}
            vectorEffect="non-scaling-stroke"
            fill="none"
          />
        </svg>
      ))}
    </>
  );
}

/** The cell element of an index, if it is rendered. */
function cellAt(grid: HTMLElement | null, index: number): HTMLElement | null {
  return grid?.querySelector<HTMLElement>(`[data-cell="${index}"]`) ?? null;
}

/** Every cell element, in index order. */
function allCells(grid: HTMLElement | null): HTMLElement[] {
  return grid ? Array.from(grid.querySelectorAll<HTMLElement>("[data-cell]")) : [];
}

/** The index of the cell an event happened in, or -1. */
function cellIndexOf(grid: HTMLElement | null, target: EventTarget | null): number {
  const el = target instanceof Element ? target.closest<HTMLElement>("[data-cell]") : null;
  if (!el || !grid?.contains(el)) return -1;
  return Number(el.dataset.cell);
}

/**
 * Moves an overlay by setting custom properties on the board. An overlay that
 * was hidden appears in place instead of gliding from where it last was.
 */
function place(root: HTMLElement, overlay: HTMLElement, vars: Record<string, number>): void {
  const appearing = overlay.dataset.on === undefined;
  if (appearing) overlay.dataset.instant = "";
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, String(value));
  if (appearing) {
    // Reading layout applies the new position while transitions are off.
    overlay.getBoundingClientRect();
    delete overlay.dataset.instant;
  }
  overlay.dataset.on = "";
}

/** A first digit 1 on 16x16, waiting for a second. */
type Pending = { index: number; note: boolean; at: number; group: string };

/**
 * The sudoku board: one tab stop, arrow keys inside (Tab leaves), digits,
 * notes, undo and paste; click or tap to select, right-click to clear; hover
 * shows the peers. See `docs/spec.md` 8, "Board input".
 */
export function SudokuBoard({
  editor,
  mode,
  readOnly = false,
  label,
  highlight,
  ghost,
  onPasteText,
  className,
}: SudokuBoardProps) {
  const { boxSide, side, cells, notes, givens, selected, anchor, conflicts, event, notesMode } =
    editor;
  const g = geometry(boxSide);
  const style = SIZE[side];

  const rootRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const bandsRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLSpanElement>(null);
  const ringRef = useRef<HTMLSpanElement>(null);
  const verticalRef = useRef<SVGSVGElement>(null);
  const horizontalRef = useRef<SVGSVGElement>(null);
  const liveRef = useRef<HTMLDivElement>(null);
  const pending = useRef<Pending | null>(null);
  const groupSeq = useRef(0);
  const pointer = useRef({ type: "", button: -1, ctrl: false, at: 0 });
  const hovered = useRef(-1);
  const seenSeq = useRef(event?.seq ?? 0);
  const drawnSide = useRef<BoardSide | null>(null);
  const helpId = useId();
  const announce = useAnnouncer(liveRef);

  const highlightCells = useMemo(() => {
    if (!highlight) return null;
    return new Set(highlight.kind === "cells" ? highlight.cells : unitCells(g, highlight));
  }, [highlight, g]);
  const solved = useMemo(() => boardIsSolved(cells, g), [cells, g]);
  // Digits typed here that a reload would lose: read by the stale-build reload (lib/staleBuild.ts).
  const unsaved = useMemo(
    () => !readOnly && cells.some((v, i) => v !== 0 && !(givens && givens[i] !== 0)),
    [cells, givens, readOnly],
  );

  // ---------------------------------------------------------------- input --

  const isLockedCell = (index: number) => Boolean(givens?.[index]);

  const enter = (value: number, note: boolean, group?: string) => {
    if (selected === null) return;
    if (note) editor.toggleNote(selected, value, { group });
    else editor.setCell(selected, value, { group });
  };

  const enterDigit = (digit: number, note: boolean) => {
    if (selected === null) return;
    const now = Date.now();
    const first = pending.current;
    pending.current = null;
    if (
      side === 16 &&
      first &&
      first.index === selected &&
      first.note === note &&
      now - first.at <= TWO_DIGIT_MS &&
      digit <= 6
    ) {
      // 1 then 0..6 is 10..16, in the same undo step as the first digit.
      if (note) editor.toggleNote(selected, 1, { group: first.group });
      enter(10 + digit, note, first.group);
      return;
    }
    if (digit === 0) {
      editor.clearCell(selected);
      return;
    }
    if (digit > side) return;
    if (side === 16 && digit === 1 && !isLockedCell(selected)) {
      groupSeq.current += 1;
      const group = `two-digit-${groupSeq.current}`;
      pending.current = { index: selected, note, at: now, group };
      enter(1, note, group);
      return;
    }
    enter(digit, note);
  };

  const run = (command: KeyCommand) => {
    if (command.type !== "digit") pending.current = null;
    switch (command.type) {
      case "move":
        editor.move(command.direction, { toEmpty: command.toEmpty });
        return;
      case "escape":
        return;
      case "undo":
        if (!readOnly) editor.undo();
        return;
      case "redo":
        if (!readOnly) editor.redo();
        return;
    }
    if (readOnly || selected === null) return;
    switch (command.type) {
      case "notes-mode":
        editor.toggleNotesMode();
        return;
      case "clear":
        editor.clearCell(selected);
        return;
      case "backspace":
        if (!cells[selected] && !notes[selected] && !isLockedCell(selected)) {
          editor.move("previous");
        } else {
          editor.clearCell(selected);
        }
        return;
      case "digit":
        enterDigit(command.digit, command.note || notesMode);
        return;
      case "value":
        if (command.value <= side) enter(command.value, command.note || notesMode);
        return;
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || cellIndexOf(gridRef.current, e.target) < 0) return;
    const command = interpretKey(e, side);
    if (!command) return;
    if (command.type === "escape") {
      pending.current = null;
      if (notesMode) editor.setNotesMode(false);
      else if (selected !== null) editor.select(null);
      // Nothing to leave: Escape goes on to whatever contains the board.
      else return;
      e.preventDefault();
      return;
    }
    e.preventDefault();
    const typing =
      command.type === "digit" || command.type === "value" || command.type === "notes-mode";
    if (e.repeat && typing) return;
    run(command);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    pointer.current = { type: e.pointerType, button: e.button, ctrl: e.ctrlKey, at: Date.now() };
    // Touch and pen select on the tap (click), so a swipe that scrolls the page selects nothing.
    if (e.pointerType !== "mouse" || (e.button !== 0 && e.button !== 2)) return;
    const index = cellIndexOf(gridRef.current, e.target);
    if (index < 0) return;
    pending.current = null;
    editor.select(index);
  };

  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const index = cellIndexOf(gridRef.current, e.target);
    if (index < 0) return;
    pending.current = null;
    editor.select(index);
    // Keeps a hardware keyboard on the grid after a tap. A cell is not a text field,
    // so no on-screen keyboard opens and the page does not scroll.
    cellAt(gridRef.current, index)?.focus({ preventScroll: true });
  };

  const onContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    const index = cellIndexOf(gridRef.current, e.target);
    if (index < 0) return;
    e.preventDefault();
    const p = pointer.current;
    // Only a mouse right-click (or Control-click) clears: a long press on a touch screen
    // and the keyboard's menu key also open a context menu, and must not erase.
    const fromMouse = p.type === "mouse" && (p.button === 2 || p.ctrl) && Date.now() - p.at < 1500;
    if (!fromMouse || readOnly) return;
    pending.current = null;
    editor.select(index);
    editor.clearCell(index);
  };

  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    const index = cellIndexOf(gridRef.current, e.target);
    if (index >= 0 && index !== selected) editor.select(index);
  };

  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (!onPasteText || readOnly) return;
    e.preventDefault();
    onPasteText(e.clipboardData.getData("text/plain") || e.clipboardData.getData("text"));
  };

  const showHover = (index: number) => {
    const root = rootRef.current;
    const bands = bandsRef.current;
    if (!root || !bands) return;
    const r = g.rowOf[index] ?? 0;
    const c = g.colOf[index] ?? 0;
    place(root, bands, {
      "--hr": r,
      "--hc": c,
      "--hbr": Math.floor(r / boxSide),
      "--hbc": Math.floor(c / boxSide),
    });
  };

  const onPointerOver = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse") return;
    const index = cellIndexOf(gridRef.current, e.target);
    if (index < 0 || index === hovered.current) return;
    hovered.current = index;
    showHover(index);
  };

  const onPointerLeave = () => {
    hovered.current = -1;
    if (bandsRef.current) delete bandsRef.current.dataset.on;
  };

  // --------------------------------------------------------------- effects --

  // Focus follows the selection while the grid has focus, without scrolling the page.
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (selected === null || !grid || !grid.contains(document.activeElement)) return;
    const cell = cellAt(grid, selected);
    if (cell && cell !== document.activeElement) cell.focus({ preventScroll: true });
  }, [selected]);

  // The selection frame glides to the selected cell.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const frame = frameRef.current;
    if (!root || !frame) return;
    if (selected === null) {
      delete frame.dataset.on;
      return;
    }
    const geo = geometry(boxSide);
    place(root, frame, { "--sr": geo.rowOf[selected] ?? 0, "--sc": geo.colOf[selected] ?? 0 });
  }, [selected, boxSide]);

  // The ring around a highlighted row, column or box.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const ring = ringRef.current;
    if (!root || !ring) return;
    if (!highlight || highlight.kind === "cells") {
      delete ring.dataset.on;
      return;
    }
    const n = boxSide * boxSide;
    const { kind, index } = highlight;
    const rect =
      kind === "row"
        ? { r: index, c: 0, h: 1, w: n }
        : kind === "column"
          ? { r: 0, c: index, h: n, w: 1 }
          : {
              r: Math.floor(index / boxSide) * boxSide,
              c: (index % boxSide) * boxSide,
              h: boxSide,
              w: boxSide,
            };
    ring.dataset.tone = highlight.tone;
    place(root, ring, { "--xr": rect.r, "--xc": rect.c, "--xh": rect.h, "--xw": rect.w });
  }, [highlight, boxSide]);

  // A new size: the lines draw in, and hover starts over.
  useLayoutEffect(() => {
    if (drawnSide.current !== null && drawnSide.current !== side) {
      drawLines(verticalRef.current, horizontalRef.current);
    }
    drawnSide.current = side;
    hovered.current = -1;
    if (bandsRef.current) delete bandsRef.current.dataset.on;
  }, [side]);

  const onBoardEvent = useEffectEvent((next: BoardEvent) => {
    const grid = gridRef.current;
    if (!grid) return;
    announce(describeEvent(next, g, cells, conflicts));
    const els = allCells(grid);
    switch (next.kind) {
      case "edit":
        if (next.value) popEntry(els[next.index]);
        if (next.solved) waveFrom(els, g, next.index);
        else for (const unit of next.completed) sweepUnit(els, g, unit, next.index);
        return;
      case "locked":
        shakeCell(els[next.index]);
        return;
      case "fill":
        if (next.animate) cascade(els, g, next.changed);
        return;
      case "load":
        if (next.animate) {
          const filled: number[] = [];
          for (let i = 0; i < cells.length; i++) if (cells[i]) filled.push(i);
          cascade(els, g, filled);
        }
        return;
    }
  });

  // Animate and announce each new event once, before the browser paints it.
  useLayoutEffect(() => {
    if (!event || event.seq <= seenSeq.current) return;
    seenSeq.current = event.seq;
    onBoardEvent(event);
  }, [event]);

  // ---------------------------------------------------------------- render --

  const selValue = selected !== null ? (cells[selected] ?? 0) : 0;
  const selRow = selected !== null ? (g.rowOf[selected] ?? -1) : -1;
  const selCol = selected !== null ? (g.colOf[selected] ?? -1) : -1;
  const selBox = selected !== null ? (g.boxOf[selected] ?? -1) : -1;
  const tabStop = selected ?? anchor;
  const tone = highlight?.tone;

  const rows = [];
  for (let r = 0; r < side; r++) {
    const row = [];
    for (let c = 0; c < side; c++) {
      const i = r * side + c;
      const value = cells[i] ?? 0;
      const box = g.boxOf[i] ?? 0;
      const mask = notes[i] ?? 0;
      const isSelected = i === selected;
      row.push(
        <Cell
          key={i}
          index={i}
          row={r}
          col={c}
          box={box}
          side={side}
          value={value}
          notes={mask}
          noteMark={selValue && mask & (1 << (selValue - 1)) ? selValue : 0}
          ghost={value ? 0 : (ghost?.[i] ?? 0)}
          given={Boolean(givens?.[i]) || (mode === "givens" && value !== 0)}
          conflict={conflicts.has(i)}
          selected={isSelected}
          peer={
            selected !== null && !isSelected && (r === selRow || c === selCol || box === selBox)
          }
          same={selValue !== 0 && !isSelected && value === selValue}
          highlight={highlightCells?.has(i) ? tone : undefined}
          tabbable={i === tabStop}
          mode={mode}
          readOnly={readOnly}
        />,
      );
    }
    rows.push(
      // A row of the ARIA grid: the cells take focus, rows do not (see Cell).
      // biome-ignore lint/a11y/useSemanticElements: see Cell
      // biome-ignore lint/a11y/useFocusableInteractive: the grid's cells are the focus targets
      <div key={r} role="row" className="contents">
        {row}
      </div>,
    );
  }

  const band =
    "absolute top-0 left-0 bg-(--peer)/70 transition-[translate] duration-(--dur-quick) ease-out motion-reduce:transition-none group-data-instant/bands:transition-none";

  return (
    <div
      ref={rootRef}
      data-board=""
      data-size={side}
      data-mode={mode}
      data-notes-mode={notesMode || undefined}
      data-readonly={readOnly || undefined}
      data-solved={solved || undefined}
      data-unsaved={unsaved || undefined}
      className={cn(
        "group/board @container relative isolate aspect-square w-full touch-manipulation select-none overflow-hidden rounded-lg border border-line-strong bg-surface [-webkit-touch-callout:none]",
        // The peer wash: sunken in light; in dark, sunken reads as a hole, so it is mixed halfway back.
        "[--peer:light-dark(var(--color-sunken),color-mix(in_oklab,var(--color-sunken)_55%,var(--color-surface)))]",
        "[--cell:calc(100cqi/var(--n))]",
        style.root,
        className,
      )}
    >
      {/* Faint peers of the hovered cell, under the cells. */}
      <div
        ref={bandsRef}
        aria-hidden="true"
        className="group/bands pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-(--dur-base) ease-out data-instant:transition-none data-on:opacity-100"
      >
        <span className={cn(band, "h-(--cell) w-full translate-y-[calc(var(--hr)*var(--cell))]")} />
        <span className={cn(band, "h-full w-(--cell) translate-x-[calc(var(--hc)*var(--cell))]")} />
        <span
          className={cn(
            band,
            "size-[calc(var(--cell)*var(--b))] translate-x-[calc(var(--hbc)*var(--b)*var(--cell))] translate-y-[calc(var(--hbr)*var(--b)*var(--cell))]",
          )}
        />
      </div>

      {/* biome-ignore lint/a11y/useSemanticElements: the ARIA grid pattern on a CSS grid, see Cell */}
      <div
        key={side}
        ref={gridRef}
        role="grid"
        aria-label={label}
        aria-describedby={helpId}
        aria-readonly={readOnly || undefined}
        className={cn("absolute inset-0 grid", style.grid, CELLS_CLASS)}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onClick={onClick}
        onContextMenu={onContextMenu}
        onPointerOver={onPointerOver}
        onPointerLeave={onPointerLeave}
        onFocus={onFocus}
        onPaste={onPaste}
      >
        {rows}
      </div>

      <GridLines
        side={side}
        boxSide={boxSide}
        verticalRef={verticalRef}
        horizontalRef={horizontalRef}
      />

      {/* The selection: accent while the grid has focus, dashed in notes mode. */}
      <span
        ref={frameRef}
        aria-hidden="true"
        data-selection-frame=""
        className={cn(
          "pointer-events-none absolute top-0 left-0 size-(--cell) rounded-[3px] border-2 border-accent-line opacity-0",
          "translate-x-[calc(var(--sc)*var(--cell))] translate-y-[calc(var(--sr)*var(--cell))]",
          "transition-[translate,opacity,border-color] duration-(--dur-quick) ease-out motion-reduce:transition-[opacity,border-color]",
          "data-instant:transition-none data-on:opacity-100",
          "group-focus-within/board:border-accent group-data-notes-mode/board:border-dashed",
        )}
      />

      {/* An external highlight of a row, column or box. */}
      <span
        ref={ringRef}
        aria-hidden="true"
        data-highlight-ring=""
        className={cn(
          "pointer-events-none absolute top-0 left-0 rounded-[4px] border-2 opacity-0",
          "h-[calc(var(--xh)*var(--cell))] w-[calc(var(--xw)*var(--cell))] translate-x-[calc(var(--xc)*var(--cell))] translate-y-[calc(var(--xr)*var(--cell))]",
          "transition-[translate,width,height,opacity,border-color] duration-(--dur-gentle) ease-out motion-reduce:transition-[opacity,border-color]",
          "data-instant:transition-none data-on:opacity-100",
          "data-[tone=check]:border-accent data-[tone=fail]:border-danger data-[tone=pass]:border-success",
        )}
      />

      <p id={helpId} className="sr-only">
        {HELP[side]}
      </p>
      <div ref={liveRef} role="status" aria-live="polite" aria-atomic="true" className="sr-only" />
    </div>
  );
}
