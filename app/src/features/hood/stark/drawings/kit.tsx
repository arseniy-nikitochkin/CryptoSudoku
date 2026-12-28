/**
 * Drawing primitives of the STARK track: the frame with its accessible name,
 * text, chips, marks, the honesty note and the transcript ribbon. Geometry is
 * given through SVG attributes and colours through classes: the content
 * security policy refuses style attributes.
 *
 * Text never renders below the engine's smallest size: each size grows when
 * the drawing is small, labels marked `minor` are left out when it is narrow,
 * and a narrow drawing stacks its panels, each scaled to the width (the
 * engine's `HoodPanel`, as `HoodSvg` does). Boxes and lines are laid out from
 * the size the text actually renders at, with the fonts' measured widths.
 */

import { type ReactNode, useId } from "react";
import { cn } from "../../../../lib/cn.ts";
import { textWidth, wrapText } from "../../draw/measure.ts";
import { type HoodPanel, HoodViewProvider, MIN_TEXT_PX, useHoodView } from "../../draw/svg.tsx";
import type { TranscriptEvent } from "../transcript.ts";
import { clamp01, easeOut, n2, span } from "./geometry.ts";
import type { StarkStageStatus } from "./props.ts";

/** Width of every drawing's view box: the engine's. */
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

/** A font size in view-box units, raised so it renders at the smallest text size or more. */
export function useText(size: number): number {
  return textAt(size, useHoodView().pxPerUnit);
}

/** A font size in view-box units at the scale `pxPerUnit`: {@link useText} for a layout worked out ahead. */
export function textAt(size: number, pxPerUnit: number): number {
  return Math.max(size, MIN_TEXT_PX / pxPerUnit);
}

/**
 * The scale a region's text renders at: the drawing's when it is wide, the
 * stacked panel's when it is narrow, for a layout worked out at the top of a drawing.
 */
export function usePanelScale(box: HoodPanel["box"]): number {
  const view = useHoodView();
  return view.narrow ? view.pxPerUnit * panelScale({ key: "", box, node: null }) : view.pxPerUnit;
}

/** Where a {@link Para}'s last line ends: its first baseline `y`, its lines, and their descent. */
export function paraBottom(
  text: string,
  y: number,
  width: number,
  size: number,
  lineHeight = 1.32,
): number {
  return y + (wrapText(text, size, width).length - 1) * size * lineHeight + size * 0.3;
}

/** The first letter in capitals: labels in the drawings start with a capital. */
export function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export { textWidth, wrapText };

/** Whether the drawing is narrow: its panels stack and minor labels are left out. */
export function useNarrow(): boolean {
  return useHoodView().narrow;
}

/** A region of a drawing for a narrow drawing; `clip` keeps what lies outside its box out. */
export interface StarkPanel extends HoodPanel {
  readonly clip?: boolean;
}

/** The scale a panel takes when a narrow drawing stacks it. */
export function panelScale(panel: HoodPanel): number {
  const [x0, , x1] = panel.box;
  // Two decimals, rounded down, as the transform writes it: text scaled by more
  // than it renders at could fall under the smallest size.
  return Math.floor(Math.min(panel.maxScale ?? 1.6, (W - 12) / Math.max(1, x1 - x0)) * 100) / 100;
}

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
  /**
   * The drawing's regions for a narrow drawing: they stack one under another,
   * under the honesty tag, each scaled up to the width, in place of `children`.
   */
  readonly panels?: readonly StarkPanel[] | undefined;
  readonly children: ReactNode;
}

/** Gap between stacked panels, in view-box units. */
const PANEL_GAP = 18;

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
  panels,
  children,
}: StarkSvgProps) {
  const id = useId();
  const view = useHoodView();
  const tagSize = useText(9.5);
  const reasonSize = useText(11);
  const tagH = Math.max(17, tagSize * 1.75);
  let body: ReactNode = children;
  let viewHeight = height;
  if (view.narrow && panels && panels.length > 0) {
    let y = 8 + tagH + 12;
    body = panels.map((panel) => {
      const [x0, y0, x1, y1] = panel.box;
      const w = Math.max(1, x1 - x0);
      const k = panelScale(panel);
      const at = y;
      y += (y1 - y0) * k + PANEL_GAP;
      const clipId = `${id}-${panel.key}`;
      return (
        <g
          key={panel.key}
          transform={`translate(${n2((W - w * k) / 2)} ${n2(at)}) scale(${n2(k)}) translate(${n2(-x0)} ${n2(-y0)})`}
        >
          {panel.clip ? (
            <clipPath id={clipId}>
              <rect x={x0} y={y0} width={w} height={y1 - y0} />
            </clipPath>
          ) : null}
          <g clipPath={panel.clip ? `url(#${clipId})` : undefined}>
            <HoodViewProvider value={{ pxPerUnit: view.pxPerUnit * k, narrow: true }}>
              {panel.node}
            </HoodViewProvider>
          </g>
        </g>
      );
    });
    viewHeight = Math.ceil(y - PANEL_GAP + 6);
  }
  // The reason sits on a plain backdrop over the faded drawing, wrapped to the width.
  const reasonLines = wrapText(reason, reasonSize, W - 48);
  const reasonW = Math.max(...reasonLines.map((l) => textWidth(l, reasonSize))) + 28;
  const reasonPitch = reasonSize * 1.3;
  const reasonH = (reasonLines.length - 1) * reasonPitch + reasonSize * 2.2;
  return (
    <svg
      role="img"
      aria-labelledby={`${id}-t ${id}-d`}
      viewBox={`0 0 ${W} ${viewHeight}`}
      data-hood-drawing=""
      data-stark-drawing={stage}
      data-status={status}
      data-mode={mode}
      data-narrow={view.narrow ? "" : undefined}
      // In the engine's crossfade, the outgoing drawing's text leaves at once, so it
      // never reads through the incoming drawing's text; shapes still fade.
      className="block h-auto w-full select-none overflow-visible [.hood-out_&_text]:opacity-0"
    >
      <title id={`${id}-t`}>{title}</title>
      <desc id={`${id}-d`}>{desc}</desc>
      <g opacity={mode === "not-reached" ? 0.32 : undefined}>{body}</g>
      {mode === "not-reached" ? (
        <g>
          <rect
            x={n2(Math.max(4, W / 2 - reasonW / 2))}
            y={n2(viewHeight / 2 - reasonH / 2)}
            width={n2(Math.min(W - 8, reasonW))}
            height={n2(reasonH)}
            rx={6}
            className="fill-canvas"
          />
          {reasonLines.map((line, k) => (
            <text
              key={line}
              x={W / 2}
              y={n2(viewHeight / 2 + (k - (reasonLines.length - 1) / 2) * reasonPitch)}
              dy="0.35em"
              textAnchor="middle"
              fontSize={n2(reasonSize)}
              className="fill-ink-muted font-sans"
            >
              {line}
            </text>
          ))}
        </g>
      ) : null}
      <HonestyTag
        mode={mode}
        text={tag}
        size={tagSize}
        // Narrow, the tag has its own band over the stacked panels. Wide, it sits over
        // the band of the eyebrow (baseline 30), clear of it at any size.
        baseline={view.narrow ? 8 + tagH / 2 + 0.35 * tagSize : 27 - tagSize}
      />
    </svg>
  );
}

/** The note of how the values were made, top right: quiet text, not a control. */
function HonestyTag({
  mode,
  text,
  size,
  baseline,
}: {
  mode: DrawMode;
  text: string | undefined;
  size: number;
  baseline: number;
}) {
  const words = capital(
    text ??
      (mode === "computed"
        ? "toy parameters"
        : mode === "drawn"
          ? "drawn, not computed"
          : "not reached"),
  );
  return (
    <text
      x={X1}
      y={n2(baseline)}
      textAnchor="end"
      fontSize={n2(size)}
      data-stark-honesty={mode}
      className={cn("font-sans", mode === "not-reached" ? "fill-ink-muted" : "fill-ink-faint")}
    >
      {words}
    </text>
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
  minor = false,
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
  /** Left out of a narrow drawing: a label the drawing reads without. */
  minor?: boolean;
}) {
  const narrow = useNarrow();
  const fontSize = useText(size);
  if (opacity <= 0 || (minor && narrow)) return null;
  return (
    <text
      x={n2(x)}
      y={n2(y)}
      fontSize={n2(fontSize)}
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
  minor = false,
}: {
  x: number;
  y: number;
  children: ReactNode;
  anchor?: "start" | "middle" | "end";
  opacity?: number;
  /** Left out of a narrow drawing. */
  minor?: boolean;
}) {
  const narrow = useNarrow();
  const fontSize = useText(9.5);
  if (opacity <= 0 || (minor && narrow)) return null;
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

/** A rounded box with one line of text. Its box grows around its centre when its text grows. */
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
  minor = false,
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
  /** Left out of a narrow drawing. */
  minor?: boolean;
}) {
  const narrow = useNarrow();
  const fontSize = useText(size);
  if (opacity <= 0 || (minor && narrow)) return null;
  const needed = typeof children === "string" ? textWidth(children, fontSize, { mono }) + 12 : 0;
  const width = Math.max(w, needed);
  const height = Math.max(h, fontSize * 1.6);
  const left = x - (width - w) / 2;
  const top = y - (height - h) / 2;
  return (
    <g opacity={opacity < 1 ? n2(opacity) : undefined}>
      <rect
        x={n2(left)}
        y={n2(top)}
        width={n2(width)}
        height={n2(height)}
        rx={n2(height / 2)}
        strokeWidth={1}
        strokeDasharray={dashed ? "2 3" : undefined}
        className={box}
      />
      <text
        x={n2(left + width / 2)}
        y={n2(top + height / 2)}
        dy="0.35em"
        textAnchor="middle"
        fontSize={n2(fontSize)}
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
  x = X0,
  minor = false,
}: {
  y: number;
  children: ReactNode;
  opacity?: number;
  className?: string;
  x?: number;
  minor?: boolean;
}) {
  return (
    <Label x={x} y={y} size={10.5} className={className} opacity={opacity} minor={minor}>
      {children}
    </Label>
  );
}

/** Words broken into lines of at most `chars` characters. */
export function wrapWords(text: string, chars: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > chars) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Lines `text` takes in a box `width` wide at font `size`. */
export function lineCount(text: string, width: number, size: number, mono = false): number {
  return wrapText(text, size, width, { mono }).length;
}

/** A paragraph wrapped to `width`, at the size its text renders. */
export function Para({
  x,
  y,
  width,
  children,
  size = 10.5,
  lineHeight = 1.32,
  className = "fill-ink-faint",
  mono = false,
  opacity = 1,
  minor = false,
}: {
  x: number;
  y: number;
  width: number;
  children: string;
  size?: number;
  lineHeight?: number;
  className?: string;
  mono?: boolean;
  opacity?: number;
  minor?: boolean;
}) {
  const narrow = useNarrow();
  const fontSize = useText(size);
  if (opacity <= 0 || (minor && narrow)) return null;
  const lines = wrapText(children, fontSize, width, { mono });
  return (
    <text
      x={n2(x)}
      y={n2(y)}
      fontSize={n2(fontSize)}
      opacity={opacity < 1 ? n2(opacity) : undefined}
      className={cn(mono ? "font-mono tabular-nums" : "font-sans", className)}
    >
      {lines.map((line, k) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a paragraph's lines are positional
        <tspan key={`${k}-${line}`} x={n2(x)} dy={k === 0 ? undefined : n2(fontSize * lineHeight)}>
          {line}
        </tspan>
      ))}
    </text>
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

/** Short words for an event in the ribbon: a label with a capital, or a challenge's symbol and value. */
function ribbonWords(e: TranscriptEvent): { top: string; bottom: string } {
  if (e.kind === "squeeze") return { top: e.symbol ?? "", bottom: String(e.value ?? "") };
  if (e.kind === "grind") return { top: "Grind", bottom: `${e.value ?? 0} bits` };
  if (e.kind === "start") return { top: "Start", bottom: "domain" };
  const l = e.label.replace(" (public input)", "");
  const short: Record<string, string> = {
    "trace root": "Trace root",
    "quotient root": "Quot. root",
    "out-of-domain values": "OOD values",
    "final layer": "Final",
    "grinding nonce": "Nonce",
  };
  const top = short[l] ?? (l.startsWith("FRI round") ? `FRI ${l.split(" ")[2]} root` : capital(l));
  return { top, bottom: e.data ? shortHex(e.data, 3, 3) : "" };
}

/** The words a ribbon chip shows. */
function ribbonText(e: TranscriptEvent): string {
  const words = ribbonWords(e);
  return e.kind === "squeeze" ? `${words.top} = ${words.bottom}` : words.top;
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
  // Chips grow with their text, so a small drawing shows fewer of them.
  const fs = useText(9);
  const c = fs / 9;
  // Every chip is as wide as the widest text it may show, at the size it renders.
  const widest = Math.max(
    0,
    ...items.map((i) => textWidth(ribbonText(i.event), fs, { mono: true })),
  );
  const chipW = Math.max(RIBBON_CHIP * c, widest + 8);
  const chipH = 17 * c;
  const gap = RIBBON_GAP * c;
  const labelW = Math.max(RIBBON_LABEL * c, textWidth("Transcript", fs) + 10);
  const fit = Math.max(1, Math.floor((width - labelW + gap) / (chipW + gap)));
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
  const left = x + labelW;
  return (
    <g>
      <path
        d={`M${n2(left - 6)} ${y}H${n2(x + width)}`}
        strokeWidth={1}
        className="stroke-line-strong"
      />
      <Label x={x} y={y + 3} size={9} className="fill-ink-faint">
        Transcript
      </Label>
      {shown.map((item, k) => {
        const cx = left + k * (chipW + gap);
        const appear = appearing[from + k] ?? 0;
        if (appear <= 0) return null;
        const squeeze = item.event.kind === "squeeze";
        const refused = squeeze && !item.event.accepted;
        const dy = squeeze ? (1 - appear) * -8 : (1 - appear) * -10;
        const top = squeeze ? y + 6 : y - 5 - chipH;
        return (
          <g
            key={item.event.index}
            opacity={item.own ? (appear < 1 ? n2(appear) : undefined) : 0.45}
            transform={`translate(0 ${n2(dy)})`}
          >
            <path
              d={squeeze ? `M${n2(cx + chipW / 2)} ${y}v5` : `M${n2(cx + chipW / 2)} ${y - 5}v5`}
              strokeWidth={1}
              className="stroke-line-strong"
            />
            <rect
              x={n2(cx)}
              y={n2(top)}
              width={n2(chipW)}
              height={n2(chipH)}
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
              x={n2(cx + chipW / 2)}
              y={n2(top + chipH / 2)}
              dy="0.35em"
              textAnchor="middle"
              fontSize={n2(fs)}
              className={cn("font-mono", squeeze && !refused ? "fill-canvas" : "fill-ink-muted")}
            >
              {ribbonText(item.event)}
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
