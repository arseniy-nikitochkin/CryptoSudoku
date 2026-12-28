/**
 * Drawing primitives shared by every track: the drawing's frame with its
 * accessible name, a line that draws itself in, a board, a chip and a label.
 * Geometry is given through SVG attributes and colours through classes: the
 * content security policy refuses style attributes in server-rendered markup.
 */

import { type ReactNode, useId } from "react";
import { cn } from "../../../lib/cn.ts";
import { symbolOf } from "../../../sudoku/format.ts";
import type { HoodSystem } from "../model.ts";
import { clamp01, n2 } from "./geometry.ts";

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
  },
  plonk: {
    stroke: "stroke-proof-plonk",
    fill: "fill-proof-plonk",
    soft: "fill-proof-plonk-soft",
    text: "text-proof-plonk",
    bg: "bg-proof-plonk",
    bgSoft: "bg-proof-plonk-soft",
    border: "border-proof-plonk",
  },
  stark: {
    stroke: "stroke-proof-stark",
    fill: "fill-proof-stark",
    soft: "fill-proof-stark-soft",
    text: "text-proof-stark",
    bg: "bg-proof-stark",
    bgSoft: "bg-proof-stark-soft",
    border: "border-proof-stark",
  },
};

/** Props of {@link HoodSvg}. */
export type HoodSvgProps = {
  /** The drawing's name: the stage's title. */
  title: string;
  /** The text equivalent: the stage's `describe(ctx)`. */
  desc: string;
  /** Height of the view box; its width is {@link VIEW_W}. */
  height?: number;
  className?: string;
  children: ReactNode;
};

/** A stage drawing: an image named by its title and described by its text equivalent. */
export function HoodSvg({ title, desc, height = 300, className, children }: HoodSvgProps) {
  const id = useId();
  return (
    <svg
      role="img"
      aria-labelledby={`${id}-t ${id}-d`}
      viewBox={`0 0 ${VIEW_W} ${height}`}
      data-hood-drawing=""
      className={cn("block h-auto w-full select-none overflow-visible", className)}
    >
      <title id={`${id}-t`}>{title}</title>
      <desc id={`${id}-d`}>{desc}</desc>
      {children}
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
            fontSize={n2(cell * fontScale)}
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
};

/** A small rounded box with a line of text. */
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
}: ChipProps) {
  if (opacity <= 0) return null;
  return (
    <g opacity={opacity < 1 ? n2(opacity) : undefined}>
      <rect x={x} y={y} width={w} height={h} rx={h / 2} strokeWidth={1} className={box} />
      <text
        x={anchor === "middle" ? x + w / 2 : x + 10}
        y={y + h / 2}
        dy="0.36em"
        textAnchor={anchor}
        fontSize={fontSize}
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
}: LabelProps) {
  if (opacity <= 0) return null;
  return (
    <text
      x={n2(x)}
      y={n2(y)}
      fontSize={size}
      textAnchor={anchor}
      opacity={opacity < 1 ? n2(opacity) : undefined}
      className={cn(mono ? "font-mono" : "font-sans", className)}
    >
      {children}
    </text>
  );
}

/** A small eyebrow label: uppercase, spaced, faint. */
export function Eyebrow({ x, y, children, anchor = "start", opacity = 1 }: LabelProps) {
  if (opacity <= 0) return null;
  return (
    <text
      x={n2(x)}
      y={n2(y)}
      fontSize={9.5}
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

/** Hex shortened for a drawing: "0x3f9a…c2e1". */
export function shortHex(hex: string, head = 4, tail = 4): string {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (h.length <= head + tail + 1) return `0x${h}`;
  return `0x${h.slice(0, head)}…${h.slice(-tail)}`;
}
