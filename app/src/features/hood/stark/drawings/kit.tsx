/**
 * Drawing primitives of the STARK track: the frame with its accessible name,
 * text, chips, marks, the honesty tag and the transcript ribbon. Geometry is
 * given through SVG attributes and colours through classes: the content
 * security policy refuses style attributes.
 */

import { type ReactNode, useId } from "react";
import { cn } from "../../../../lib/cn.ts";
import type { TranscriptEvent } from "../transcript.ts";
import { clamp01, easeOut, n2, span } from "./geometry.ts";
import type { StarkStageStatus } from "./props.ts";

/** Width of every drawing's view box. */
export const W = 480;
/** Left and right margins. */
export const X0 = 24;
export const X1 = W - 24;

/** The STARK colour, as literal classes so Tailwind sees them. */
export const STARK = {
  stroke: "stroke-proof-stark",
  fill: "fill-proof-stark",
  soft: "fill-proof-stark-soft",
  softStroke: "stroke-proof-stark-soft",
} as const;

/** How a drawing shows its values. */
export type DrawMode = "computed" | "drawn" | "not-reached";

/** Props of {@link StarkSvg}. */
export interface StarkSvgProps {
  readonly stage: string;
  readonly status: StarkStageStatus;
  readonly title: string;
  readonly desc: string;
  readonly height?: number;
  readonly mode: DrawMode;
  /** Shown over a not-reached drawing. */
  readonly reason?: string | undefined;
  /** The honesty tag's words, instead of the mode's default. */
  readonly tag?: string | undefined;
  readonly children: ReactNode;
}

/** A stage drawing: an image named by its title and described by its text equivalent. */
export function StarkSvg({
  stage,
  status,
  title,
  desc,
  height = 300,
  mode,
  reason = NOT_REACHED_REASON,
  tag,
  children,
}: StarkSvgProps) {
  const id = useId();
  const reasonW = reason.length * 5.4 + 28;
  return (
    <svg
      role="img"
      aria-labelledby={`${id}-t ${id}-d`}
      viewBox={`0 0 ${W} ${height}`}
      data-hood-drawing=""
      data-stark-drawing={stage}
      data-status={status}
      data-mode={mode}
      className="block h-auto w-full select-none overflow-visible"
    >
      <title id={`${id}-t`}>{title}</title>
      <desc id={`${id}-d`}>{desc}</desc>
      <g opacity={mode === "not-reached" ? 0.32 : undefined}>{children}</g>
      {mode === "not-reached" ? (
        <g>
          <rect
            x={n2(W / 2 - reasonW / 2)}
            y={n2(height / 2 - 14)}
            width={n2(reasonW)}
            height={28}
            rx={14}
            strokeWidth={1}
            strokeDasharray="3 3"
            className="fill-canvas stroke-line-strong"
          />
          <text
            x={W / 2}
            y={n2(height / 2)}
            dy="0.35em"
            textAnchor="middle"
            fontSize={11}
            className="fill-ink-muted font-sans"
          >
            {reason}
          </text>
        </g>
      ) : null}
      <HonestyTag mode={mode} text={tag} />
    </svg>
  );
}

/** The label of how the values were made, top right. */
function HonestyTag({ mode, text }: { mode: DrawMode; text: string | undefined }) {
  const words =
    text ??
    (mode === "computed"
      ? "toy parameters"
      : mode === "drawn"
        ? "drawn, not computed"
        : "not reached");
  const w = words.length * 5.6 + 18;
  return (
    <g>
      <rect
        x={n2(X1 - w)}
        y={8}
        width={n2(w)}
        height={17}
        rx={8.5}
        strokeWidth={1}
        strokeDasharray={mode === "computed" ? undefined : "2 3"}
        className={
          mode === "not-reached" ? "fill-canvas stroke-line-strong" : "fill-canvas stroke-line"
        }
      />
      <text
        x={n2(X1 - w / 2)}
        y={16.5}
        dy="0.35em"
        textAnchor="middle"
        fontSize={9.5}
        className="fill-ink-faint font-sans"
      >
        {words}
      </text>
    </g>
  );
}

/** A line of text: sans by default, mono for numbers and hex. */
export function Label({
  x,
  y,
  children,
  size = 11,
  anchor = "start",
  className = "fill-ink-muted",
  opacity = 1,
  mono = false,
  weight,
}: {
  x: number;
  y: number;
  children: ReactNode;
  size?: number;
  anchor?: "start" | "middle" | "end";
  className?: string;
  opacity?: number;
  mono?: boolean;
  weight?: "medium" | "light" | undefined;
}) {
  if (opacity <= 0) return null;
  return (
    <text
      x={n2(x)}
      y={n2(y)}
      fontSize={size}
      textAnchor={anchor}
      opacity={opacity < 1 ? n2(opacity) : undefined}
      className={cn(
        mono ? "font-mono tabular-nums" : "font-sans",
        weight === "medium" && "font-medium",
        weight === "light" && "font-light",
        className,
      )}
    >
      {children}
    </text>
  );
}

/** A small uppercase label. */
export function Eyebrow({
  x,
  y,
  children,
  anchor = "start",
  opacity = 1,
}: {
  x: number;
  y: number;
  children: ReactNode;
  anchor?: "start" | "middle" | "end";
  opacity?: number;
}) {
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

/** A line that draws itself from its start as `t` goes from 0 to 1. */
export function DrawPath({
  d,
  t,
  className,
  strokeWidth = 1.2,
  dashed = false,
}: {
  d: string;
  t: number;
  className?: string;
  strokeWidth?: number;
  dashed?: boolean;
}) {
  const k = clamp01(t);
  if (k <= 0) return null;
  if (dashed) {
    return (
      <path
        d={d}
        fill="none"
        strokeWidth={strokeWidth}
        strokeDasharray="2 4"
        strokeLinecap="round"
        opacity={k < 1 ? n2(k) : undefined}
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

/** A rounded box with one line of text. */
export function Chip({
  x,
  y,
  w,
  h = 20,
  children,
  box = "fill-surface stroke-line-strong",
  text = "fill-ink",
  opacity = 1,
  size = 10.5,
  mono = true,
  dashed = false,
}: {
  x: number;
  y: number;
  w: number;
  h?: number;
  children: ReactNode;
  box?: string;
  text?: string;
  opacity?: number;
  size?: number;
  mono?: boolean;
  dashed?: boolean;
}) {
  if (opacity <= 0) return null;
  return (
    <g opacity={opacity < 1 ? n2(opacity) : undefined}>
      <rect
        x={n2(x)}
        y={n2(y)}
        width={n2(w)}
        height={h}
        rx={h / 2}
        strokeWidth={1}
        strokeDasharray={dashed ? "2 3" : undefined}
        className={box}
      />
      <text
        x={n2(x + w / 2)}
        y={n2(y + h / 2)}
        dy="0.35em"
        textAnchor="middle"
        fontSize={size}
        className={cn(mono ? "font-mono tabular-nums" : "font-sans", text)}
      >
        {children}
      </text>
    </g>
  );
}

/** A check mark centred on (x, y), drawn in by `t`. */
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
  return <DrawPath d={d} t={t} strokeWidth={Math.max(1.5, s / 8)} className={className} />;
}

/** A cross centred on (x, y), drawn in by `t`. */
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
  const w = Math.max(1.5, s / 8);
  return (
    <>
      <DrawPath
        d={`M${n2(x - h)} ${n2(y - h)}L${n2(x + h)} ${n2(y + h)}`}
        t={t * 2}
        strokeWidth={w}
        className={className}
      />
      <DrawPath
        d={`M${n2(x + h)} ${n2(y - h)}L${n2(x - h)} ${n2(y + h)}`}
        t={t * 2 - 1}
        strokeWidth={w}
        className={className}
      />
    </>
  );
}

/** Hex shortened for a drawing: "9168…27cf". */
export function shortHex(hex: string, head = 4, tail = 4): string {
  if (hex.length <= head + tail + 1) return hex;
  return `${hex.slice(0, head)}…${hex.slice(-tail)}`;
}

/** A field element's share of the field, for a bar's height. */
export function share(v: number): number {
  return clamp01(v / 256);
}

/** How a stage that needs the prover's values draws: computed, drawn for a live run, or not reached. */
export function modeFor(run: { readonly prover: unknown } | null, has: boolean): DrawMode {
  if (!run) return "drawn";
  return has ? "computed" : "not-reached";
}

/** Why a stage was not reached, by default. */
export const NOT_REACHED_REASON = "Not reached: the prover stopped at the trace.";

/** A thin note at the foot of a drawing. */
export function Foot({
  y,
  children,
  opacity = 1,
  className = "fill-ink-faint",
}: {
  y: number;
  children: ReactNode;
  opacity?: number;
  className?: string;
}) {
  return (
    <Label x={X0} y={y} size={10.5} className={className} opacity={opacity}>
      {children}
    </Label>
  );
}

/** One event of the transcript ribbon. */
export interface RibbonItem {
  readonly event: TranscriptEvent;
  /** Whether this stage adds it; the others are context. */
  readonly own: boolean;
}

const RIBBON_CHIP = 62;
/** Room for the word "transcript" at the ribbon's start. */
const RIBBON_LABEL = 52;
const RIBBON_GAP = 6;

/** Short words for an event in the ribbon. */
function ribbonWords(e: TranscriptEvent): { top: string; bottom: string } {
  if (e.kind === "squeeze") return { top: e.symbol ?? "", bottom: String(e.value ?? "") };
  if (e.kind === "grind") return { top: "grind", bottom: `${e.value ?? 0} bits` };
  if (e.kind === "start") return { top: "start", bottom: "domain" };
  const l = e.label.replace(" (public input)", "");
  const short: Record<string, string> = {
    "trace root": "trace root",
    "quotient root": "quot. root",
    "out-of-domain values": "OOD values",
    "final layer": "final",
    "grinding nonce": "nonce",
  };
  const top = short[l] ?? (l.startsWith("FRI round") ? `FRI ${l.split(" ")[2]} root` : l);
  return { top, bottom: e.data ? shortHex(e.data, 3, 3) : "" };
}

/**
 * The Fiat–Shamir transcript as a ribbon: absorbed values drop in from
 * above, challenges come out below, along one line of state. Context events
 * are faint; this stage's own appear in turn as `t` goes from 0 to 1.
 */
export function TranscriptRibbon({
  items,
  y,
  t,
  x = X0,
  width = X1 - X0,
  at,
}: {
  items: readonly RibbonItem[];
  y: number;
  t: number;
  x?: number;
  width?: number;
  /** When each own item appears, as values of `t`; evenly spread when absent. */
  at?: readonly number[];
}) {
  const fit = Math.max(
    1,
    Math.floor((width - RIBBON_LABEL + RIBBON_GAP) / (RIBBON_CHIP + RIBBON_GAP)),
  );
  const ownCount = Math.max(1, items.filter((i) => i.own).length);
  let seen = 0;
  const appearing = items.map((item) => {
    if (!item.own) return 1;
    const k = seen++;
    const start = at?.[k];
    if (start !== undefined) return easeOut(span(t, start, start + 0.05));
    return easeOut(span(t, k / ownCount, (k + 1) / ownCount));
  });
  let last = 0;
  appearing.forEach((a, k) => {
    if (a > 0) last = k;
  });
  const from = Math.max(0, last + 1 - fit);
  const shown = items.slice(from, last + 1);
  const left = x + RIBBON_LABEL;
  return (
    <g>
      <path
        d={`M${n2(x + RIBBON_LABEL - 6)} ${y}H${n2(x + width)}`}
        strokeWidth={1}
        className="stroke-line-strong"
      />
      <Label x={x} y={y + 3} size={9} className="fill-ink-faint">
        transcript
      </Label>
      {shown.map((item, k) => {
        const cx = left + k * (RIBBON_CHIP + RIBBON_GAP);
        const appear = appearing[from + k] ?? 0;
        if (appear <= 0) return null;
        const squeeze = item.event.kind === "squeeze";
        const refused = squeeze && !item.event.accepted;
        const words = ribbonWords(item.event);
        const dy = squeeze ? (1 - appear) * -8 : (1 - appear) * -10;
        const top = squeeze ? y + 6 : y - 22;
        return (
          <g
            key={item.event.index}
            opacity={item.own ? (appear < 1 ? n2(appear) : undefined) : 0.45}
            transform={`translate(0 ${n2(dy)})`}
          >
            <path
              d={
                squeeze
                  ? `M${n2(cx + RIBBON_CHIP / 2)} ${y}v5`
                  : `M${n2(cx + RIBBON_CHIP / 2)} ${y - 5}v5`
              }
              strokeWidth={1}
              className="stroke-line-strong"
            />
            <rect
              x={n2(cx)}
              y={top}
              width={RIBBON_CHIP}
              height={17}
              rx={4}
              strokeWidth={1}
              strokeDasharray={refused ? "2 2" : undefined}
              className={
                squeeze
                  ? refused
                    ? "fill-canvas stroke-line-strong"
                    : `${STARK.fill} ${STARK.stroke}`
                  : "fill-surface stroke-line-strong"
              }
            />
            <text
              x={n2(cx + RIBBON_CHIP / 2)}
              y={top + 8.5}
              dy="0.35em"
              textAnchor="middle"
              fontSize={9}
              className={cn("font-mono", squeeze && !refused ? "fill-canvas" : "fill-ink-muted")}
            >
              {squeeze ? `${words.top} = ${words.bottom}` : words.top}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/** Ribbon items for a stage: its own events, after the last few before them. */
export function ribbonFor(
  events: readonly TranscriptEvent[],
  isOwn: (e: TranscriptEvent) => boolean,
  context = 2,
): RibbonItem[] {
  const first = events.findIndex(isOwn);
  if (first < 0) return [];
  const last = events.length - 1 - [...events].reverse().findIndex(isOwn);
  return events
    .slice(Math.max(0, first - context), last + 1)
    .map((event) => ({ event, own: isOwn(event) }));
}
