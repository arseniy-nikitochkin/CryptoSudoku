/**
 * Drawing primitives shared by every track: the drawing's frame with its
 * accessible name, a line that draws itself in, a board, a chip and a label.
 * Geometry is given through SVG attributes and colours through classes: the
 * content security policy refuses style attributes in server-rendered markup.
 */

import { createContext, type ReactNode, useContext, useId } from "react";
import { cn } from "../../../lib/cn.ts";
import { symbolOf } from "../../../sudoku/format.ts";
import { useDesign } from "../design-compare.ts";
import type { HoodSystem } from "../model.ts";
import { clamp01, n2 } from "./geometry.ts";
import { describeWithHints, HintTable, type HoodHint, Part, useShownHint } from "./hints.tsx";
import { textWidth } from "./measure.ts";

/** The width of every drawing's view box; heights vary. */
export const VIEW_W = 480;

/** Literal class names per proof system, so Tailwind sees them. */
export const TONE: Readonly<
  Record<
    HoodSystem,
    {
      readonly stroke: string;
      readonly fill: string;
      readonly soft: string;
      readonly text: string;
      readonly bg: string;
      readonly bgSoft: string;
      readonly border: string;
      /** A soft ring of the tone, for a hovered filled control. */
      readonly ring: string;
    }
  >
> = {
  groth16: {
    stroke: "stroke-proof-groth16",
    fill: "fill-proof-groth16",
    soft: "fill-proof-groth16-soft",
    text: "text-proof-groth16",
    bg: "bg-proof-groth16",
    bgSoft: "bg-proof-groth16-soft",
    border: "border-proof-groth16",
    ring: "ring-proof-groth16/30",
  },
  plonk: {
    stroke: "stroke-proof-plonk",
    fill: "fill-proof-plonk",
    soft: "fill-proof-plonk-soft",
    text: "text-proof-plonk",
    bg: "bg-proof-plonk",
    bgSoft: "bg-proof-plonk-soft",
    border: "border-proof-plonk",
    ring: "ring-proof-plonk/30",
  },
  stark: {
    stroke: "stroke-proof-stark",
    fill: "fill-proof-stark",
    soft: "fill-proof-stark-soft",
    text: "text-proof-stark",
    bg: "bg-proof-stark",
    bgSoft: "bg-proof-stark-soft",
    border: "border-proof-stark",
    ring: "ring-proof-stark/30",
  },
};

/**
 * How large the drawing is on screen. Text never renders below
 * {@link MIN_TEXT_PX}: each label grows to that size when the drawing is
 * small, and labels marked `minor` are left out when it is narrow.
 */
export interface HoodView {
  /** Screen pixels per view-box unit, inside the current panel. */
  readonly pxPerUnit: number;
  /** The drawing is narrow: panels stack and minor labels are left out. */
  readonly narrow: boolean;
}

/** Below this many screen pixels per unit (a figure under 400 px), a drawing is narrow. */
export const NARROW_PX_PER_UNIT = 400 / 480;

/** The smallest text a drawing renders, in screen pixels. */
export const MIN_TEXT_PX = 10;

/** The server's view, and a drawing's before it is measured: full size. */
const WIDE_VIEW: HoodView = { pxPerUnit: 1.2, narrow: false };

const ViewContext = createContext<HoodView>(WIDE_VIEW);

/** Provides the measured view to the drawings below. */
export const HoodViewProvider = ViewContext.Provider;

/** The view: how large a unit is on screen, and whether the drawing is narrow. */
export function useHoodView(): HoodView {
  return useContext(ViewContext);
}

/** A font size in view-box units, raised so it renders at {@link MIN_TEXT_PX} or more. */
export function useTextSize(size: number): number {
  const { pxPerUnit } = useContext(ViewContext);
  return Math.max(size, MIN_TEXT_PX / pxPerUnit);
}

/** A region of a drawing, in view-box units, that keeps together when a narrow drawing stacks. */
export interface HoodPanel {
  readonly key: string;
  /** x0, y0, x1, y1 of the region as drawn wide. */
  readonly box: readonly [number, number, number, number];
  readonly node: ReactNode;
  /** The largest scale the region may take when it stacks; 1.6 by default. */
  readonly maxScale?: number;
}

/** Props of {@link HoodSvg}. */
export type HoodSvgProps = {
  /** The drawing's name: the stage's title. */
  title: string;
  /** The text equivalent: the stage's `describe(ctx)`. */
  desc: string;
  /** Height of the view box; its width is {@link VIEW_W}. */
  height?: number;
  className?: string;
  /**
   * The drawing's regions for a narrow drawing: they stack one under another,
   * each scaled up to the width, in place of `children`. Without them a
   * narrow drawing keeps its layout and only its text grows.
   */
  panels?: readonly HoodPanel[];
  /**
   * The parts that respond to the pointer and a tap, each named in a {@link Part}
   * (draw/hints.tsx). Appended to the text equivalent, so a hint never says what
   * a screen reader misses.
   */
  hints?: readonly HoodHint[];
  children: ReactNode;
};

/** A drawing without hints. */
const NO_HINTS: readonly HoodHint[] = [];

/** Gap between stacked panels, in view-box units. */
const PANEL_GAP = 18;

/** A stage drawing: an image named by its title and described by its text equivalent. */
export function HoodSvg({
  title,
  desc,
  height = 300,
  className,
  panels,
  hints,
  children,
}: HoodSvgProps) {
  const id = useId();
  const shown = useShownHint();
  const hinting = shown !== null && (hints?.some((h) => h.id === shown) ?? false);
  const view = useContext(ViewContext);
  let body: ReactNode = children;
  let viewHeight = height;
  if (view.narrow && panels && panels.length > 0) {
    let y = 6;
    body = panels.map((panel) => {
      const [x0, y0, x1, y1] = panel.box;
      const w = Math.max(1, x1 - x0);
      // Two decimals, rounded down, as the transform writes it: text scaled by
      // more than it renders at could fall under the smallest size.
      const k = Math.floor(Math.min(panel.maxScale ?? 1.6, (VIEW_W - 12) / w) * 100) / 100;
      const at = y;
      y += (y1 - y0) * k + PANEL_GAP;
      return (
        <g
          key={panel.key}
          transform={`translate(${n2((VIEW_W - w * k) / 2)} ${n2(at)}) scale(${n2(k)}) translate(${n2(-x0)} ${n2(-y0)})`}
        >
          <ViewContext.Provider value={{ pxPerUnit: view.pxPerUnit * k, narrow: true }}>
            {panel.node}
          </ViewContext.Provider>
        </g>
      );
    });
    viewHeight = Math.ceil(y - PANEL_GAP + 6);
  }
  return (
    <svg
      role="img"
      aria-labelledby={`${id}-t ${id}-d`}
      viewBox={`0 0 ${VIEW_W} ${viewHeight}`}
      data-hood-drawing=""
      data-narrow={view.narrow ? "" : undefined}
      data-hint-active={hinting ? "" : undefined}
      className={cn("block h-auto w-full select-none overflow-visible", className)}
    >
      <title id={`${id}-t`}>{title}</title>
      <desc id={`${id}-d`}>{describeWithHints(desc, hints)}</desc>
      <HintTable hints={hints ?? NO_HINTS}>{body}</HintTable>
    </svg>
  );
}

/** Props of {@link DrawPath}. */
export type DrawPathProps = {
  d: string;
  /** How much of the line is drawn, from 0 to 1. */
  t: number;
  className?: string;
  strokeWidth?: number;
  dashed?: boolean;
};

/** A line that draws itself from its start as `t` goes from 0 to 1. */
export function DrawPath({ d, t, className, strokeWidth = 1.25, dashed = false }: DrawPathProps) {
  const k = clamp01(t);
  if (k <= 0) return null;
  if (dashed) {
    // A dashed line cannot use the dash array to draw in: it fades in instead.
    return (
      <path
        d={d}
        fill="none"
        strokeWidth={strokeWidth}
        strokeDasharray="3 4"
        strokeLinecap="round"
        opacity={k}
        className={className}
      />
    );
  }
  return (
    <path
      d={d}
      fill="none"
      pathLength={1}
      strokeDasharray="1 1"
      strokeDashoffset={n2(1 - k)}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    />
  );
}

/** Props of {@link Board}. */
export type BoardProps = {
  x: number;
  y: number;
  /** Width and height of the whole board. */
  size: number;
  /** Values row-major; 0 is empty. */
  cells: Uint8Array;
  givens?: Uint8Array | null;
  /** Each cell's value opacity, from 0 to 1; all shown by default. */
  reveal?: (cell: number) => number;
  /** Cells washed in a colour class, such as a failing row. */
  wash?: ReadonlyMap<number, string>;
  /** Cells outlined in a stroke class. */
  ring?: ReadonlyMap<number, string>;
  /** Class of the values that are not givens. */
  valueClass?: string;
  /** Opacity of the grid lines. */
  lines?: number;
  fontScale?: number;
};

/** A board's grid and values. Givens are drawn heavier. */
export function Board({
  x,
  y,
  size,
  cells,
  givens = null,
  reveal,
  wash,
  ring,
  valueClass = "fill-ink-muted",
  lines = 1,
  fontScale = 0.5,
}: BoardProps) {
  const side = Math.round(Math.sqrt(cells.length));
  const box = Math.round(Math.sqrt(side));
  const cell = size / side;
  const digit = useTextSize(cell * fontScale);
  const grid: ReactNode[] = [];
  for (let i = 1; i < side; i++) {
    const heavy = i % box === 0;
    const p = i * cell;
    grid.push(
      <path
        key={i}
        d={`M${n2(x + p)} ${n2(y)}V${n2(y + size)}M${n2(x)} ${n2(y + p)}H${n2(x + size)}`}
        className={heavy ? "stroke-line-strong" : "stroke-line"}
        strokeWidth={heavy ? 1.1 : 0.8}
        fill="none"
      />,
    );
  }
  return (
    <g>
      {wash
        ? [...wash].map(([i, cls]) => (
            <rect
              key={`w${i}`}
              x={x + (i % side) * cell + 1}
              y={y + Math.floor(i / side) * cell + 1}
              width={cell - 2}
              height={cell - 2}
              rx={3}
              className={cls}
            />
          ))
        : null}
      <g opacity={lines}>
        {grid}
        <rect
          x={x}
          y={y}
          width={size}
          height={size}
          rx={6}
          fill="none"
          strokeWidth={1.2}
          className="stroke-line-strong"
        />
      </g>
      {ring
        ? [...ring].map(([i, cls]) => (
            <rect
              key={`r${i}`}
              x={x + (i % side) * cell + 2.5}
              y={y + Math.floor(i / side) * cell + 2.5}
              width={cell - 5}
              height={cell - 5}
              rx={3}
              fill="none"
              strokeWidth={1.4}
              className={cls}
            />
          ))
        : null}
      {Array.from(cells, (v, i) => {
        if (!v) return null;
        const o = reveal ? clamp01(reveal(i)) : 1;
        if (o <= 0) return null;
        const given = (givens?.[i] ?? 0) !== 0;
        return (
          <text
            // A cell is its index: positions never move.
            // biome-ignore lint/suspicious/noArrayIndexKey: a cell is its index
            key={i}
            x={n2(x + (i % side) * cell + cell / 2)}
            y={n2(y + Math.floor(i / side) * cell + cell / 2)}
            dy="0.36em"
            textAnchor="middle"
            fontSize={n2(Math.min(digit, cell * 0.8))}
            opacity={o < 1 ? n2(o) : undefined}
            className={cn("font-mono", given ? "fill-ink font-medium" : valueClass)}
          >
            {symbolOf(v)}
          </text>
        );
      })}
    </g>
  );
}

/** Props of {@link Chip}. */
export type ChipProps = {
  x: number;
  y: number;
  w: number;
  h?: number;
  children: ReactNode;
  /** Classes of the rectangle. */
  box?: string;
  /** Classes of the text. */
  text?: string;
  opacity?: number;
  fontSize?: number;
  anchor?: "start" | "middle";
  /** Left out of a narrow drawing. */
  minor?: boolean;
};

/** Width of a monospaced character, as a share of the font size. */
const MONO_CHAR = 0.6;

/**
 * A value chip's box, in the design the lab's comparison has chosen (spec 8): a
 * capsule, or flat, with square corners, its tint and no outline, and a mark at
 * its left in the colour the outline had, so an active or refused chip still shows.
 */
export function ChipBox({
  x,
  y,
  width,
  height,
  box,
  dashed = false,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  /** The capsule's classes: a fill and a stroke. */
  box: string;
  dashed?: boolean;
}) {
  const { chips } = useDesign();
  const dash = dashed ? "2 3" : undefined;
  if (chips === "capsule")
    return (
      <rect
        x={n2(x)}
        y={n2(y)}
        width={n2(width)}
        height={n2(height)}
        rx={n2(height / 2)}
        strokeWidth={1}
        strokeDasharray={dash}
        className={box}
      />
    );
  const classes = box.split(/\s+/).filter(Boolean);
  // A surface fill vanishes without its outline, so flat chips sit on the sunken tint.
  const fill = classes
    .filter((c) => !c.startsWith("stroke-"))
    .map((c) => (c === "fill-surface" ? "fill-sunken" : c));
  const stroke = classes.filter((c) => c.startsWith("stroke-"));
  return (
    <g>
      <rect
        x={n2(x)}
        y={n2(y)}
        width={n2(width)}
        height={n2(height)}
        rx={2}
        className={fill.join(" ")}
      />
      <path
        d={`M${n2(x + 1.5)} ${n2(y + 3)}V${n2(y + height - 3)}`}
        strokeWidth={2}
        strokeDasharray={dash}
        className={stroke.join(" ")}
      />
    </g>
  );
}

/** A small rounded box with a line of text. Its box grows with its text when the drawing is small. */
export function Chip({
  x,
  y,
  w,
  h = 22,
  children,
  box = "fill-surface stroke-line-strong",
  text = "fill-ink",
  opacity = 1,
  fontSize = 11,
  anchor = "middle",
  minor = false,
}: ChipProps) {
  const view = useHoodView();
  const size = useTextSize(fontSize);
  if (opacity <= 0 || (minor && view.narrow)) return null;
  const chars = typeof children === "string" ? children.length : 0;
  const width = Math.max(w, chars * size * MONO_CHAR + 14);
  const height = Math.max(h, size * 1.7);
  const top = y - (height - h) / 2;
  const left = anchor === "middle" ? x - (width - w) / 2 : x;
  return (
    <g opacity={opacity < 1 ? n2(opacity) : undefined}>
      <ChipBox x={left} y={top} width={width} height={height} box={box} />
      <text
        x={n2(anchor === "middle" ? left + width / 2 : left + 10)}
        y={n2(top + height / 2)}
        dy="0.36em"
        textAnchor={anchor}
        fontSize={n2(size)}
        className={cn("font-mono", text)}
      >
        {children}
      </text>
    </g>
  );
}

/** Props of {@link Label}. */
export type LabelProps = {
  x: number;
  y: number;
  children: ReactNode;
  size?: number;
  anchor?: "start" | "middle" | "end";
  className?: string;
  opacity?: number;
  mono?: boolean;
  /** Left out of a narrow drawing: a label the drawing reads without. */
  minor?: boolean;
};

/** A line of text in the drawing: sans by default, mono for numbers and hex. */
export function Label({
  x,
  y,
  children,
  size = 11,
  anchor = "start",
  className = "fill-ink-muted",
  opacity = 1,
  mono = false,
  minor = false,
}: LabelProps) {
  const view = useHoodView();
  const fontSize = useTextSize(size);
  if (opacity <= 0 || (minor && view.narrow)) return null;
  return (
    <text
      x={n2(x)}
      y={n2(y)}
      fontSize={n2(fontSize)}
      textAnchor={anchor}
      opacity={opacity < 1 ? n2(opacity) : undefined}
      className={cn(mono ? "font-mono" : "font-sans", className)}
    >
      {children}
    </text>
  );
}

/** A small eyebrow label: uppercase, spaced, faint. */
export function Eyebrow({
  x,
  y,
  children,
  anchor = "start",
  opacity = 1,
  minor = false,
}: LabelProps) {
  const view = useHoodView();
  const fontSize = useTextSize(9.5);
  if (opacity <= 0 || (minor && view.narrow)) return null;
  return (
    <text
      x={n2(x)}
      y={n2(y)}
      fontSize={n2(fontSize)}
      letterSpacing="0.08em"
      textAnchor={anchor}
      opacity={opacity < 1 ? n2(opacity) : undefined}
      className="fill-ink-faint font-medium font-sans uppercase"
    >
      {children}
    </text>
  );
}

/** A check mark of size `s` centred on (x, y), drawn in by `t`. */
export function CheckMark({
  x,
  y,
  s,
  t,
  className,
}: {
  x: number;
  y: number;
  s: number;
  t: number;
  className: string;
}) {
  const d = `M${n2(x - s * 0.5)} ${n2(y + s * 0.02)}L${n2(x - s * 0.14)} ${n2(y + s * 0.36)}L${n2(x + s * 0.52)} ${n2(y - s * 0.34)}`;
  return <DrawPath d={d} t={t} strokeWidth={Math.max(1.6, s / 9)} className={className} />;
}

/** A cross of size `s` centred on (x, y), drawn in by `t`. */
export function CrossMark({
  x,
  y,
  s,
  t,
  className,
}: {
  x: number;
  y: number;
  s: number;
  t: number;
  className: string;
}) {
  const h = s / 2;
  return (
    <>
      <DrawPath
        d={`M${n2(x - h)} ${n2(y - h)}L${n2(x + h)} ${n2(y + h)}`}
        t={t * 2}
        strokeWidth={Math.max(1.6, s / 9)}
        className={className}
      />
      <DrawPath
        d={`M${n2(x + h)} ${n2(y - h)}L${n2(x - h)} ${n2(y + h)}`}
        t={t * 2 - 1}
        strokeWidth={Math.max(1.6, s / 9)}
        className={className}
      />
    </>
  );
}

/** How an item of a drawn list stands. */
export type ListMark = "done" | "failed" | "not-reached";

/** The mark's width and the gap after it, as shares of the font size. */
const LIST_MARK = 0.8;
const LIST_GAP = 0.55;

/** Width of a list row whose text is set at `size`. */
export function listRowWidth(text: string, size: number): number {
  return size * (LIST_MARK + LIST_GAP) + textWidth(text, size);
}

/** Props of {@link StatusList}. */
export type StatusListProps = {
  /** Left edge, or centre of the widest row when `anchor` is "middle". */
  x: number;
  /** Baseline of the first row. */
  y: number;
  /** Each row; a row with `hint` is a part that shows that hint (draw/hints.tsx). */
  items: ReadonlyArray<{ readonly mark: ListMark; readonly text: string; readonly hint?: string }>;
  size?: number;
  anchor?: "start" | "middle";
  className?: string;
  /** How far the marks have drawn in, from 0 to 1. */
  t?: number;
  opacity?: number;
};

/**
 * Items drawn as a list: each row is a small status mark (a check for done, a
 * cross for failed, a dash for not reached) and its text. No box and no
 * outline: a list, not a control.
 */
export function StatusList({
  x,
  y,
  items,
  size = 11,
  anchor = "start",
  className = "fill-ink",
  t = 1,
  opacity = 1,
}: StatusListProps) {
  const fs = useTextSize(size);
  if (opacity <= 0 || items.length === 0) return null;
  const widest = Math.max(...items.map((i) => listRowWidth(i.text, fs)));
  const left = anchor === "middle" ? x - widest / 2 : x;
  const s = fs * LIST_MARK;
  const pitch = fs * 1.6;
  return (
    <g opacity={opacity < 1 ? n2(opacity) : undefined}>
      {items.map((item, k) => {
        const base = y + k * pitch;
        const cx = left + s / 2;
        const cy = base - fs * 0.34;
        return (
          <Part
            key={item.text}
            hint={item.hint}
            shown={t > 0}
            hit={{ x: left, y: base - fs, width: widest, height: pitch }}
          >
            {item.mark === "done" ? (
              <CheckMark x={cx} y={cy} s={s} t={t} className="stroke-success" />
            ) : item.mark === "failed" ? (
              <CrossMark x={cx} y={cy} s={s * 0.75} t={t} className="stroke-danger" />
            ) : (
              <path
                d={`M${n2(cx - s * 0.35)} ${n2(cy)}H${n2(cx + s * 0.35)}`}
                strokeWidth={1.5}
                strokeLinecap="round"
                className="stroke-ink-faint"
              />
            )}
            <text
              x={n2(left + s + fs * LIST_GAP)}
              y={n2(base)}
              fontSize={n2(fs)}
              className={cn("font-sans", className)}
            >
              {item.text}
            </text>
          </Part>
        );
      })}
    </g>
  );
}

/** Hex shortened for a drawing: "0x3f9a…c2e1". */
export function shortHex(hex: string, head = 4, tail = 4): string {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (h.length <= head + tail + 1) return `0x${h}`;
  return `0x${h.slice(0, head)}…${h.slice(-tail)}`;
}
