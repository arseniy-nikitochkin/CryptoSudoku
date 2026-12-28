import { type PointerEvent, useEffect, useMemo, useRef } from "react";
import { cn } from "../../lib/cn.ts";
import { IconErase, IconPencil } from "./icons.tsx";
import { tick } from "./motion.ts";
import type { BoardMode, BoardSide, BoxSide } from "./types.ts";
import type { BoardEditor } from "./useBoardEditor.ts";

/** Holding a pad digit this long on a touch screen toggles it as a note. */
export const LONG_PRESS_MS = 450;

/** Props of {@link NumberPad}. */
export type NumberPadProps = {
  /** The state from {@link useBoardEditor}. */
  editor: BoardEditor;
  /** In "solve" mode each digit shows how many are left to place. */
  mode?: BoardMode | undefined;
  readOnly?: boolean | undefined;
  /**
   * On screens with the tab bar (below 1024 px), stick to the bottom while the
   * board is in view. Place the pad right after the board, in one container.
   */
  sticky?: boolean | undefined;
  className?: string | undefined;
};

// Literal classes per size. Narrow pads use six columns (four, two or three rows);
// from 30rem a 9x9 pad is one row and a 16x16 pad two rows.
const GRID: Record<BoardSide, string> = {
  4: "grid-cols-6",
  9: "grid-cols-6 @[30rem]/pad:grid-cols-11",
  16: "grid-cols-6 @[30rem]/pad:grid-cols-9",
};
const ERASE_SPAN: Record<BoardSide, string> = {
  4: "",
  9: "col-span-2 @[30rem]/pad:col-span-1",
  16: "",
};

// In notes mode each digit slides to its place in a cell's candidate grid (4x4 and 9x9).
const NOTE_X: Record<2 | 3, string[]> = {
  2: ["translate-x-[-16cqw]", "translate-x-[16cqw]"],
  3: ["translate-x-[-25cqw]", "translate-x-0", "translate-x-[25cqw]"],
};
const NOTE_Y: Record<2 | 3, string[]> = {
  2: ["translate-y-[-17cqh]", "translate-y-[17cqh]"],
  3: ["translate-y-[-24cqh]", "translate-y-0", "translate-y-[24cqh]"],
};

const KEY = cn(
  "relative grid h-10 min-w-0 touch-manipulation select-none place-items-center overflow-hidden rounded-md border border-line bg-surface text-ink [-webkit-touch-callout:none] pointer-coarse:h-12",
  "transition-[background-color,border-color,color,translate] duration-(--dur-quick) ease-out",
  "not-aria-disabled:hover:border-line-strong not-aria-disabled:hover:bg-sunken",
  "not-aria-disabled:active:translate-y-px not-aria-disabled:active:border-accent-line not-aria-disabled:active:bg-accent-soft",
  "aria-disabled:cursor-not-allowed aria-disabled:text-ink-faint",
);

type DigitKeyProps = {
  digit: number;
  boxSide: BoxSide;
  notesMode: boolean;
  complete: boolean;
  /** Left to place, or null when not shown. */
  left: number | null;
  disabled: boolean;
  onPress: (digit: number, touch: boolean) => void;
  onHold: (digit: number) => void;
};

function DigitKey({
  digit,
  boxSide,
  notesMode,
  complete,
  left,
  disabled,
  onPress,
  onHold,
}: DigitKeyProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const held = useRef(false);
  const touch = useRef(false);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const stopHolding = () => {
    window.clearTimeout(timer.current);
    if (ref.current) delete ref.current.dataset.holding;
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    held.current = false;
    touch.current = e.pointerType !== "mouse";
    if (e.pointerType === "mouse" || disabled) return;
    if (ref.current) ref.current.dataset.holding = "";
    timer.current = window.setTimeout(() => {
      held.current = true;
      if (ref.current) delete ref.current.dataset.holding;
      onHold(digit);
    }, LONG_PRESS_MS);
  };

  const slot = digit - 1;
  const label = complete
    ? `${digit}, all placed`
    : left !== null
      ? `${digit}, ${left} left`
      : String(digit);

  return (
    <button
      ref={ref}
      type="button"
      data-digit={digit}
      data-complete={complete || undefined}
      aria-label={label}
      aria-disabled={disabled || undefined}
      className={cn(
        KEY,
        "[container-type:size] data-complete:bg-transparent data-complete:text-ink-faint",
      )}
      // Keeps focus, and so the keyboard, on the board while the pad is used with a mouse.
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={onPointerDown}
      onPointerUp={stopHolding}
      onPointerLeave={stopHolding}
      onPointerCancel={stopHolding}
      onClick={() => {
        if (held.current) {
          held.current = false;
          return;
        }
        if (!disabled) onPress(digit, touch.current);
        touch.current = false;
      }}
    >
      <span
        aria-hidden="true"
        className={cn(
          "tabular font-normal text-lg leading-none tracking-[-0.02em]",
          "transition-[translate,scale,color] duration-(--dur-gentle) ease-out motion-reduce:transition-none",
          notesMode &&
            cn(
              "scale-[0.6] text-ink-muted",
              // 16x16 notes flow in the cell rather than keep a slot, so its keys only shrink.
              boxSide !== 4 && NOTE_X[boxSide][slot % boxSide],
              boxSide !== 4 && NOTE_Y[boxSide][Math.floor(slot / boxSide)],
            ),
        )}
      >
        {digit}
      </span>
      {left !== null && left > 0 && !notesMode ? (
        <span
          aria-hidden="true"
          className="absolute top-1 right-1.5 tabular text-[0.625rem] text-ink-faint leading-none"
        >
          {left}
        </span>
      ) : null}
      {/* A line that draws along the bottom while the key is held. */}
      <span
        aria-hidden="true"
        className="absolute inset-x-1.5 bottom-1 h-0.5 origin-left scale-x-0 rounded-full bg-accent transition-[scale] duration-(--dur-quick) ease-out in-data-holding:scale-x-100 in-data-holding:duration-[450ms] in-data-holding:ease-linear motion-reduce:hidden"
      />
    </button>
  );
}

/**
 * Digits 1 to n, a notes switch and an eraser, for mouse and touch. Keys are
 * at least 44 px tall on touch screens; a long press on a digit toggles it as
 * a note. A digit dims once all n of it are placed.
 */
export function NumberPad({
  editor,
  mode = "givens",
  readOnly = false,
  sticky = true,
  className,
}: NumberPadProps) {
  const { side, boxSide, cells, selected, notesMode } = editor;
  const counts = useMemo(() => {
    const out = new Array<number>(side + 1).fill(0);
    for (const v of cells) out[v] = (out[v] ?? 0) + 1;
    return out;
  }, [cells, side]);

  const idle = readOnly || selected === null;

  const press = (digit: number, touch: boolean) => {
    if (selected === null || readOnly) return;
    if (notesMode) editor.toggleNote(selected, digit);
    else editor.setCell(selected, digit);
    if (touch) tick();
  };

  const hold = (digit: number) => {
    if (selected === null || readOnly) return;
    editor.toggleNote(selected, digit);
    tick();
  };

  const digits = [];
  for (let d = 1; d <= side; d++) {
    const placed = counts[d] ?? 0;
    digits.push(
      <DigitKey
        key={d}
        digit={d}
        boxSide={boxSide}
        notesMode={notesMode}
        complete={placed >= side}
        left={mode === "solve" ? Math.max(0, side - placed) : null}
        disabled={idle}
        onPress={press}
        onHold={hold}
      />,
    );
  }

  return (
    <div
      data-number-pad=""
      data-notes-mode={notesMode || undefined}
      className={cn(
        "relative",
        sticky &&
          "max-lg:sticky max-lg:bottom-[calc(var(--tabbar-h)+env(safe-area-inset-bottom))] max-lg:z-10 max-lg:-mx-1 max-lg:bg-canvas max-lg:px-1 max-lg:py-2 max-lg:[container-type:scroll-state]",
        className,
      )}
    >
      {/* A hairline above the pad while it is stuck, where the browser can tell. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-line opacity-0 transition-opacity duration-(--dur-base) [@container_scroll-state(stuck:bottom)]:opacity-100"
      />
      <fieldset aria-label="Number pad" className="@container/pad min-w-0">
        <div className={cn("grid gap-1.5", GRID[side])}>
          {digits}
          <button
            type="button"
            aria-pressed={notesMode}
            aria-disabled={readOnly || undefined}
            aria-keyshortcuts="N"
            data-pad-notes=""
            className={cn(
              KEY,
              "aria-pressed:border-accent-line aria-pressed:bg-accent-soft aria-pressed:text-accent",
            )}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (!readOnly) editor.toggleNotesMode();
            }}
          >
            <span className="flex flex-col items-center gap-0.5">
              <IconPencil size={17} />
              <span className="text-[0.625rem] leading-none">Notes</span>
            </span>
          </button>
          <button
            type="button"
            aria-label="Erase"
            aria-disabled={idle || undefined}
            aria-keyshortcuts="Backspace Delete"
            data-pad-erase=""
            className={cn(KEY, ERASE_SPAN[side])}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (!idle && selected !== null) editor.clearCell(selected);
            }}
          >
            <span className="flex flex-col items-center gap-0.5">
              <IconErase size={17} />
              <span aria-hidden="true" className="text-[0.625rem] leading-none">
                Erase
              </span>
            </span>
          </button>
        </div>
      </fieldset>
    </div>
  );
}
