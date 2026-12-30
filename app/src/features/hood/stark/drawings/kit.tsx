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
import {
  describeWithHints,
  HintTable,
  type HoodHint,
  Part,
  useShownHint,
} from "../../draw/hints.tsx";
import { textWidth, wrapText } from "../../draw/measure.ts";
import {
  ChipBox,
  type HoodPanel,
  HoodViewProvider,
  MIN_TEXT_PX,
  useHoodView,
} from "../../draw/svg.tsx";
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
  /**
   * The parts that respond to the pointer and a tap, each named in a `Part`
   * (draw/hints.tsx). Appended to the text equivalent. A drawing that was not
   * reached has one part instead, its reason, whatever the drawing passes.
   */
  readonly hints?: readonly HoodHint[] | undefined;
  readonly children: ReactNode;
}

/** A drawing without hints. */
const NO_HINTS: readonly HoodHint[] = [];

/** What a not-reached drawing's reason means, by the reason's words. */
const NOT_REACHED_TEXT: Readonly<Record<string, string>> = {
  "Not reached: the browser stopped at the trace.":
    "A wrong solution breaks a rule in the trace. The browser has no valid trace, so it never gets this far.",
  "Not reached: the browser made no proof.":
    "A wrong solution breaks a rule in the trace, so the browser stops before any proof exists.",
  "Not reached: there is no proof to upload.":
    "The browser made no proof, so nothing is uploaded and no transaction is sent.",
  "Not reached: there is no proof to verify.":
    "The browser made no proof, so no verification transaction is sent.",
  "Not reached: an earlier step failed.":
    "An earlier verification step failed. The program stops there, and this step's transaction is never sent.",
  "Not reached: the proof was not accepted.":
    "The proof was not accepted, so the program records no winner and pays nothing.",
};

/** The one hint of a drawing that was not reached: its reason. */
function notReachedHint(reason: string): HoodHint {
  return {
    id: "not-reached",
    name: "Not reached",
    text: NOT_REACHED_TEXT[reason] ?? capital(reason.replace(/^Not reached: /, "")),
  };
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
  hints,
  children,
}: StarkSvgProps) {
  const id = useId();
  const view = useHoodView();
  const notReached = mode === "not-reached";
  const table = notReached ? [notReachedHint(reason)] : (hints ?? NO_HINTS);
  const shown = useShownHint();
  const hinting = shown !== null && table.some((h) => h.id === shown);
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
      data-hint-active={hinting ? "" : undefined}
      // In the engine's crossfade, the outgoing drawing's text leaves at once, so it
      // never reads through the incoming drawing's text; shapes still fade.
      className="block h-auto w-full select-none overflow-visible [.hood-out_&_text]:opacity-0"
    >
      <title id={`${id}-t`}>{title}</title>
      <desc id={`${id}-d`}>{describeWithHints(desc, table)}</desc>
      <HintTable hints={table}>
        <g opacity={notReached ? 0.32 : undefined}>{body}</g>
        {notReached ? (
          <Part hint="not-reached">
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
          </Part>
        ) : null}
      </HintTable>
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
  hint,
  tags,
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
  /** The hint the chip shows, by id in the drawing's table (draw/hints.tsx). */
  hint?: string | undefined;
  /** Keys the chip comes forward for: hint ids or tags named in a hint's links. */
  tags?: readonly string[] | undefined;
}) {
  const narrow = useNarrow();
  const fontSize = useText(size);
  if (opacity <= 0 || (minor && narrow)) return null;
  const needed = typeof children === "string" ? textWidth(children, fontSize, { mono }) + 12 : 0;
  const width = Math.max(w, needed);
  const height = Math.max(h, fontSize * 1.6);
  const left = x - (width - w) / 2;
  const top = y - (height - h) / 2;
  const chip = (
    <g opacity={opacity < 1 ? n2(opacity) : undefined}>
      <ChipBox x={left} y={top} width={width} height={height} box={box} dashed={dashed} />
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
  if (hint === undefined && tags === undefined) return chip;
  return (
    <Part hint={hint} tags={tags}>
      {chip}
    </Part>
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
export const NOT_REACHED_REASON = "Not reached: the browser stopped at the trace.";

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

/** Subscript digits, as the transcript writes them in "β₀" and "q₃". */
const SUB_DIGITS = "₀₁₂₃₄₅₆₇₈₉";
const subscriptOf = (n: number) => String(n).replace(/\d/g, (d) => SUB_DIGITS[Number(d)] ?? d);
const unsubscript = (text: string) => text.replace(/[₀-₉]/g, (d) => String(SUB_DIGITS.indexOf(d)));

/** The hint id of a transcript event: "tx-givens", "tx-alpha", "tx-beta-2", "tx-q-0". */
export function eventKey(e: TranscriptEvent): string {
  let key: string;
  if (e.kind === "start") key = "tx-start";
  else if (e.kind === "grind") key = "tx-grind";
  else if (e.kind === "squeeze") {
    const symbol = e.symbol ?? "";
    if (symbol === "α") key = "tx-alpha";
    else if (symbol === "ζ") key = "tx-zeta";
    else if (symbol === "λ") key = "tx-lambda";
    else if (symbol.startsWith("β")) key = `tx-beta-${unsubscript(symbol.slice(1))}`;
    else if (symbol.startsWith("q")) key = `tx-q-${unsubscript(symbol.slice(1))}`;
    else key = `tx-${e.index}`;
    if (!e.accepted) key = `${key}-redraw-${e.index}`;
  } else {
    const l = e.label.replace(" (public input)", "");
    const fri = /^FRI round (\d+) root$/.exec(l);
    const named: Record<string, string> = {
      givens: "tx-givens",
      wallet: "tx-wallet",
      "trace root": "tx-trace-root",
      "quotient root": "tx-quotient-root",
      "out-of-domain values": "tx-ood",
      "final layer": "tx-final",
      "grinding nonce": "tx-nonce",
    };
    key = fri ? `tx-fri-root-${fri[1]}` : (named[l] ?? `tx-${e.index}`);
  }
  return key;
}

/** The hint of the transcript itself: its line and its name. */
export const TRANSCRIPT_HINT: HoodHint = {
  id: "transcript",
  name: "Fiat–Shamir transcript",
  text: "A running hash of everything the browser has sent so far. Every challenge is read from it, so the browser cannot choose one.",
};

/** A transcript event's hint by its key, for an accepted event. */
export function eventHint(key: string): HoodHint {
  const fixed: Record<string, readonly [string, string]> = {
    "tx-start": [
      "Transcript start",
      "The transcript begins with a fixed label, so its challenges belong to this protocol alone.",
    ],
    "tx-givens": [
      "Givens absorbed",
      "The public givens are hashed in first. Every challenge after this depends on this exact board.",
    ],
    "tx-wallet": [
      "Wallet absorbed",
      "The solver's wallet is hashed in next. Another wallet replays different challenges, so a copied proof fails.",
    ],
    "tx-trace-root": [
      "Trace root absorbed",
      "The trace's root is hashed in before α is drawn. The trace is fixed before any challenge depends on it.",
    ],
    "tx-alpha": [
      "Challenge α",
      "A random number drawn after the trace root. Its powers weight the rules inside C, so one broken rule cannot hide behind another.",
    ],
    "tx-quotient-root": [
      "Quotient root absorbed",
      "The quotient's root is hashed in before ζ is drawn. The browser cannot shape Q to pass at a point it already knows.",
    ],
    "tx-zeta": [
      "Point ζ",
      "A random point drawn after both roots. It is neither a trace point nor an extended point, and every committed curve is read there.",
    ],
    "tx-ood": [
      "Out-of-domain values absorbed",
      "The values at ζ are hashed in before λ is drawn. They are fixed before the stage that tests them.",
    ],
    "tx-lambda": [
      "Challenge λ",
      "A random number whose powers weight the claims inside D, so one wrong value cannot cancel another.",
    ],
    "tx-final": [
      "Final layer absorbed",
      "The last FRI values are hashed in whole. That closes the folding before the grinding.",
    ],
    "tx-grind": [
      "Grinding check",
      "The hash of the transcript state and the nonce. It must start with the required zero bits.",
    ],
    "tx-nonce": [
      "Nonce absorbed",
      "The nonce is hashed in. The query positions drawn next depend on that work.",
    ],
  };
  const known = fixed[key];
  if (known) return { id: key, name: known[0], text: known[1] };
  const root = /^tx-fri-root-(\d+)$/.exec(key);
  if (root)
    return {
      id: key,
      name: `FRI round ${root[1]} root absorbed`,
      text: "This round's root is hashed in before its folding challenge is drawn.",
    };
  const beta = /^tx-beta-(\d+)$/.exec(key);
  if (beta)
    return {
      id: key,
      name: `Folding challenge β${subscriptOf(Number(beta[1]))}`,
      text: "A random number drawn after the round's root. It folds each pair of the round's values into one value of the next round.",
    };
  const query = /^tx-q-(\d+)$/.exec(key);
  if (query)
    return {
      id: key,
      name: `Query position q${subscriptOf(Number(query[1]))}`,
      text: "Drawn last, after the grinding. The browser cannot know beforehand where it must open its commitments.",
    };
  return { id: key, name: "Transcript event", text: "One step of the transcript." };
}

/**
 * The hints of a ribbon: the transcript, then each event it shows, with any
 * extra links by event key. A refused draw says why it was drawn again.
 */
export function transcriptHints(
  items: readonly RibbonItem[],
  links: Readonly<Record<string, readonly string[]>> = {},
): HoodHint[] {
  const out: HoodHint[] = [];
  if (items.length > 0) out.push(TRANSCRIPT_HINT);
  for (const { event } of items) {
    const key = eventKey(event);
    let hint: HoodHint;
    if (event.kind === "squeeze" && !event.accepted) {
      const why = capital((event.note ?? "refused").replace(/; drawn again$/, ""));
      hint = {
        id: key,
        name: `Refused draw of ${event.symbol ?? "a challenge"}`,
        text: `${why}, so the transcript draws ${event.symbol ?? "it"} again.`,
      };
    } else hint = eventHint(key);
    const extra = links[key];
    out.push(extra ? { ...hint, links: [...(hint.links ?? []), ...extra] } : hint);
  }
  return out;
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
    "out-of-domain values": "Values at ζ",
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
      <Part hint="transcript" hit={{ x, y: y - 6, width: labelW, height: 12 }}>
        <path
          d={`M${n2(left - 6)} ${y}H${n2(x + width)}`}
          strokeWidth={1}
          className="stroke-line-strong"
        />
        <Label x={x} y={y + 3} size={9} className="fill-ink-faint">
          Transcript
        </Label>
      </Part>
      {shown.map((item, k) => {
        const cx = left + k * (chipW + gap);
        const appear = appearing[from + k] ?? 0;
        if (appear <= 0) return null;
        const squeeze = item.event.kind === "squeeze";
        const refused = squeeze && !item.event.accepted;
        const dy = squeeze ? (1 - appear) * -8 : (1 - appear) * -10;
        const top = squeeze ? y + 6 : y - 5 - chipH;
        return (
          <Part key={item.event.index} hint={eventKey(item.event)}>
            <g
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
          </Part>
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
