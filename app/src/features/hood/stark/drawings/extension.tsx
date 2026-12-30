/**
 * The low-degree extension: each trace column is interpolated on the 16
 * points of H and evaluated on 64 points of a coset that misses H. The curve
 * is a picture over the real numbers; the bars below are the computed values.
 */

import { type HoodHint, Part } from "../../draw/hints.tsx";
import { BLOWUP, LDE_SIZE, TRACE_LENGTH } from "../params.ts";
import { STARK_TITLES } from "../titles.ts";
import {
  countIn,
  cyclicSpline,
  easeOut,
  linePath,
  n2,
  type Pt,
  span,
  stagger,
} from "./geometry.ts";
import {
  Chip,
  DrawPath,
  Eyebrow,
  Label,
  modeFor,
  Para,
  STARK,
  StarkSvg,
  share,
  textAt,
  textWidth,
  useNarrow,
  usePanelScale,
  useText,
  wrapText,
  X0,
  X1,
} from "./kit.tsx";
import { type StarkDrawingProps, shownProgress } from "./props.ts";

/** Values the picture uses when nothing is computed. */
const SCHEMATIC_V = [2, 3, 1, 4, 3, 1, 4, 2, 4, 2, 3, 1, 1, 4, 2, 3];
const AXIS_Y = 150;
const BAR_BASE = 238;
const BAR_H = 42;

const HEAD_BOX = [16, 18, 300, 70] as const;
const PICTURE_NOTE = "Drawn with ordinary numbers, not to scale";
const PICTURE_NOTE_SHORT = "Ordinary numbers, not to scale";

/** x of the element with discrete log d: the multiplicative group unrolled. */
const xOf = (d: number) => X0 + 6 + (d / 256) * (X1 - X0 - 12);
const yOf = (v: number) => AXIS_Y - 14 - v * 18;

export function describeExtension(props: StarkDrawingProps): string {
  const lde = props.run?.prover?.lde;
  if (!lde) {
    if (props.run) return "Not reached: the browser stopped at the trace, so nothing was extended.";
    const n = (props.live?.boxSide ?? 2) ** 4;
    return `Each trace column, ${n} values, is interpolated into one polynomial and evaluated at ${BLOWUP} times as many points of a coset that misses the trace domain. Drawn, not computed.`;
  }
  const v = lde.columns[0];
  const row = lde.rows[0];
  return `Each of the 4 trace columns is interpolated on the trace domain H, ${TRACE_LENGTH} points, into a polynomial of degree at most ${TRACE_LENGTH - 1}; v's has degree ${v?.degree}. Each is then evaluated at the ${LDE_SIZE} points of the coset ${lde.ldeDomain.shift}·⟨${lde.ldeDomain.generator}⟩, which share no point with H: blowup ${BLOWUP}. The curve is a picture over the real numbers; in the field the values look scattered, from ${v?.onLde.slice(0, 4).join(", ")} on. Extended row 0, at x = ${row?.x}, is (${row?.values.join(", ")}) with salt ${row?.salt}: ${lde.salt.label}`;
}

/** The extension's hints: H and the coset, the curve, the field's values, the extended row and its salt. */
function extensionHints(computed: boolean): HoodHint[] {
  return [
    {
      id: "h",
      name: "Trace points",
      text: "The points the trace rows sit on. A column's values at these points fix its curve.",
      links: ["curve"],
    },
    {
      id: "coset",
      name: "Extended points",
      text: "The new points, shifted so that none of them is a trace point. Each column's curve is read and committed here.",
      links: ["curve", "values"],
    },
    {
      id: "curve",
      name: "Column polynomial",
      text: "The one curve through column v's values at the trace points. It is drawn with ordinary numbers as a picture, not to scale.",
      links: ["h", "coset"],
    },
    {
      id: "values",
      name: computed ? "Values in the field" : "Extended values",
      text: computed
        ? "The same curve read at the extended points, computed with toy parameters in a field of 257 numbers. There the values look scattered."
        : "The curve's values at the extended points. The stub computes none, so the bars are drawn, not computed.",
      links: ["coset"],
    },
    ...(computed
      ? [
          {
            id: "row",
            name: "Extended row 0",
            text: "Every column's value at the first extended point. This one row of the extension becomes one Merkle leaf.",
            links: ["salt"],
          },
          {
            id: "salt",
            name: "Salt",
            text: "Bytes from the page's fixed seed, added to the row before it is hashed. They stand in for the hiding mode's randomness, which keeps a leaf's hash from revealing its row.",
            links: ["row"],
          },
        ]
      : []),
  ];
}

export function ExtensionDrawing(props: StarkDrawingProps) {
  const { run, frame } = props;
  const p = shownProgress(props);
  const narrow = useNarrow();
  const lde = run?.prover?.lde ?? null;
  const mode = modeFor(run, lde !== null);
  const traceV = lde ? (lde.columns[0]?.onTrace ?? SCHEMATIC_V) : SCHEMATIC_V;
  const ldeV = lde ? (lde.columns[0]?.onLde ?? []) : [];
  const rise = span(p, 0, 0.18);
  const draw = span(p, 0.18, 0.42);
  const sample = span(p, 0.42, 0.78);
  const row = span(p, 0.78, 1);
  const sampled = countIn(sample, LDE_SIZE, 0, 1);

  const curve: Pt[] = [];
  for (let d = 0; d <= 256; d += 2) curve.push([xOf(d), yOf(cyclicSpline(traceV, d / 16))]);
  const n = run ? TRACE_LENGTH : (props.live?.boxSide ?? 2) ** 4;
  // The legend: under the head when narrow; wide, at the right of the picture's
  // caption, which shortens when both do not fit on the line.
  const headSize = textAt(9.5, usePanelScale(HEAD_BOX));
  const hText = run ? `Trace points, ${n}` : "Trace points";
  const cText = run ? `Extended points, ${n * BLOWUP}` : `Extended points, ${BLOWUP}×`;
  const hW = textWidth(hText, headSize);
  const cW = textWidth(cText, headSize);
  const legendC = narrow ? X0 + 3 + 7 + hW + 14 + 2.4 : X1 - 7 - cW;
  const legend = {
    y: narrow ? 64 : 48,
    h: narrow ? X0 + 3 : legendC - 2.4 - 14 - hW - 7,
    c: legendC,
  };
  const pictureNote =
    narrow || X0 + textWidth(PICTURE_NOTE, headSize) + 12 <= legend.h - 3
      ? PICTURE_NOTE
      : PICTURE_NOTE_SHORT;

  const head = (
    <g>
      <Eyebrow x={X0} y={30}>
        {run && !narrow
          ? `Low-degree extension · from ${n} points to ${n * BLOWUP}`
          : `Low-degree extension · ${BLOWUP}× the points`}
      </Eyebrow>
      <Part tags={["curve"]}>
        <Label x={X0} y={48} size={9.5} className="fill-ink-faint">
          {pictureNote}
        </Label>
      </Part>
      <g opacity={n2(span(p, 0, 0.1))}>
        <Part
          hint="h"
          shown={span(p, 0, 0.1) > 0}
          hit={{ x: legend.h - 4, y: legend.y - 11, width: hW + 12, height: 15 }}
        >
          <circle cx={legend.h} cy={legend.y - 3.5} r={3} className="fill-ink" />
          <Label x={legend.h + 7} y={legend.y} size={9.5} className="fill-ink-muted">
            {hText}
          </Label>
        </Part>
        <Part
          hint="coset"
          shown={span(p, 0, 0.1) > 0}
          hit={{ x: legend.c - 4, y: legend.y - 11, width: cW + 12, height: 15 }}
        >
          <circle cx={legend.c} cy={legend.y - 3.5} r={2.4} className={STARK.fill} />
          <Label x={legend.c + 7} y={legend.y} size={9.5} className="fill-ink-muted">
            {cText}
          </Label>
        </Part>
      </g>
    </g>
  );

  const chart = (
    <g>
      {/* Axis: the group unrolled, H every 16th element, the coset between. */}
      <path d={`M${X0} ${AXIS_Y}H${X1}`} strokeWidth={1} className="stroke-line-strong" />
      <Part hint="h" shown={rise > 0}>
        {traceV.map((v, i) => {
          const x = xOf(16 * i);
          const t = easeOut(stagger(rise, i, TRACE_LENGTH, 0, 1));
          if (t <= 0) return null;
          const y = AXIS_Y + (yOf(v) - AXIS_Y) * t;
          return (
            <g key={`h${x}`}>
              <path d={`M${n2(x)} ${AXIS_Y}V${n2(y)}`} strokeWidth={0.8} className="stroke-line" />
              <circle cx={n2(x)} cy={n2(y)} r={3} className="fill-ink" />
              {lde ? (
                <Label
                  x={x}
                  y={AXIS_Y + 13}
                  size={9}
                  anchor="middle"
                  className="fill-ink-muted"
                  mono
                  opacity={t}
                >
                  {String(v)}
                </Label>
              ) : null}
            </g>
          );
        })}
      </Part>
      <Part hint="curve" shown={draw > 0}>
        <DrawPath d={linePath(curve)} t={draw} strokeWidth={1.4} className={STARK.stroke} />
      </Part>
      <Part hint="coset" shown={sampled > 0}>
        {Array.from({ length: LDE_SIZE }, (_, j) => {
          if (j >= sampled) return null;
          const d = 1 + 4 * j;
          const x = xOf(d);
          const y = yOf(cyclicSpline(traceV, d / 16));
          return (
            <g key={`c${x}`}>
              <path
                d={`M${n2(x)} ${AXIS_Y - 3}V${AXIS_Y + 3}`}
                strokeWidth={0.9}
                className={STARK.stroke}
              />
              <circle cx={n2(x)} cy={n2(y)} r={2} className={STARK.fill} />
            </g>
          );
        })}
      </Part>
    </g>
  );

  const caption = lde ? (
    <Part hint="values" shown={span(sample, 0, 0.1) > 0}>
      <Para x={X0} y={186} width={narrow ? 272 : X1 - X0} size={9.5} opacity={span(sample, 0, 0.1)}>
        {`v at the ${LDE_SIZE} extended points, computed in the toy field: there the values look scattered`}
      </Para>
    </Part>
  ) : null;

  const bars = (
    <Part hint="values" shown={sampled > 0}>
      <path d={`M${X0} ${BAR_BASE}H${X1}`} strokeWidth={0.8} className="stroke-line" />
      {lde
        ? ldeV.map((v, j) => {
            if (j >= sampled) return null;
            const x = xOf(1 + 4 * j);
            const h = Math.max(1, share(v) * BAR_H);
            return (
              <rect
                key={`b${x}`}
                x={n2(x - 2)}
                y={n2(BAR_BASE - h)}
                width={4}
                height={n2(h)}
                rx={1}
                className={STARK.fill}
              />
            );
          })
        : Array.from({ length: LDE_SIZE }, (_, j) =>
            j < sampled ? (
              <rect
                // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
                key={j}
                x={n2(xOf(1 + 4 * j) - 2)}
                y={BAR_BASE - 10}
                width={4}
                height={10}
                rx={1}
                className="fill-line"
              />
            ) : null,
          )}
    </Part>
  );

  const rowLayout = useRowLayout(
    narrow,
    lde?.rows[0]?.x ?? 0,
    lde?.rows[0]?.values ?? [],
    lde?.rows[0]?.salt ?? "",
  );
  const foot = lde ? (
    <ExtendedRow
      t={row}
      x={lde.rows[0]?.x ?? 0}
      values={lde.rows[0]?.values ?? []}
      salt={lde.rows[0]?.salt ?? ""}
      layout={rowLayout}
    />
  ) : mode === "drawn" ? (
    <Part tags={["values"]}>
      <Para x={X0} y={268} width={narrow ? 272 : X1 - X0}>
        The stub extends nothing: the points and bars are drawn, not computed.
      </Para>
    </Part>
  ) : null;

  const half = xOf(128);
  return (
    <StarkSvg
      stage="lde"
      status={frame.status}
      title={STARK_TITLES.lde}
      desc={describeExtension(props)}
      mode={mode}
      hints={extensionHints(lde !== null)}
      height={lde ? Math.max(300, Math.ceil(rowLayout.bottom + 6)) : 300}
      panels={[
        { key: "head", box: HEAD_BOX, node: head },
        { key: "chart-1", box: [18, 40, half - 8, 168], node: chart, clip: true },
        { key: "chart-2", box: [half - 8, 40, 462, 168], node: chart, clip: true },
        ...(caption ? [{ key: "caption", box: [16, 176, 304, 204] as const, node: caption }] : []),
        { key: "bars", box: [16, 194, 464, 242], node: bars },
        ...(foot
          ? [
              {
                key: "foot",
                box: [16, 252, narrow ? 320 : 464, lde ? rowLayout.bottom + 4 : 296] as const,
                node: foot,
              },
            ]
          : []),
      ]}
    >
      {head}
      {chart}
      {caption}
      {bars}
      {foot}
    </StarkSvg>
  );
}

const SALT_NOTE =
  "The salt, 4 bytes per leaf from a fixed seed, stands in for the hiding mode's randomness.";

/** Where the extended row's parts go, from the sizes their text renders at. */
interface RowLayout {
  readonly width: number;
  /** One line: label, values, salt and leaf; otherwise the label line, then the chips. */
  readonly oneLine: boolean;
  readonly xLabelX: number;
  readonly leaf: { readonly x: number; readonly y: number; readonly anchor: "start" | "end" };
  readonly chipsX: number;
  readonly chipsY: number;
  readonly chipW: number;
  readonly pitch: number;
  readonly saltW: number;
  readonly noteY: number;
  readonly noteSize: number;
  /** The lowest point of the row and its note. */
  readonly bottom: number;
}

function useRowLayout(
  narrow: boolean,
  x: number,
  values: readonly number[],
  salt: string,
): RowLayout {
  const label = useText(10.5);
  const mono = useText(10);
  const chip = useText(9.5);
  const noteSize = useText(9.5);
  const width = narrow ? 272 : X1 - X0;
  const xLabelX = X0 + textWidth("Extended row 0", label) + 0.6 * label;
  const xEnd = xLabelX + textWidth(`x = ${x}`, mono, { mono: true });
  const chipW = Math.max(32, textWidth("000", chip, { mono: true }) + 12);
  const pitch = chipW + 4;
  const saltW = Math.max(96, textWidth(`Salt ${salt}`, chip, { mono: true }) + 12);
  const leafW = textWidth("→ leaf 0", mono);
  const lineX = Math.max(X0 + 128, xEnd + 12);
  const oneLine = !narrow && lineX + values.length * pitch + saltW + 8 + leafW <= X0 + width;
  const chipsX = oneLine ? lineX : X0;
  const chipsY = oneLine ? 254 : 266 + 0.6 * label;
  const chipH = Math.max(17, chip * 1.6);
  const saltEnd = chipsX + values.length * pitch + saltW;
  const leafBeside = saltEnd + 8 + leafW <= X0 + width;
  const leaf = oneLine
    ? { x: X1, y: chipsY + chipH * 0.7, anchor: "end" as const }
    : leafBeside
      ? { x: saltEnd + 8, y: chipsY + chipH * 0.7, anchor: "start" as const }
      : { x: X0 + width, y: 266, anchor: "end" as const };
  const noteY = chipsY + chipH + 1.5 * noteSize;
  const lines = wrapText(SALT_NOTE, noteSize, width).length;
  return {
    width,
    oneLine,
    xLabelX,
    leaf,
    chipsX,
    chipsY,
    chipW,
    pitch,
    saltW,
    noteY,
    noteSize,
    bottom: noteY + (lines - 1) * noteSize * 1.32 + 0.3 * noteSize,
  };
}

function ExtendedRow({
  t,
  x,
  values,
  salt,
  layout,
}: {
  t: number;
  x: number;
  values: readonly number[];
  salt: string;
  layout: RowLayout;
}) {
  if (t <= 0) return null;
  const o = easeOut(t);
  const { chipsX, chipsY, pitch, chipW, saltW } = layout;
  const saltX = chipsX + values.length * pitch;
  return (
    <g opacity={o < 1 ? n2(o) : undefined}>
      <Part hint="row">
        <Label x={X0} y={266} size={10.5} className="fill-ink-muted">
          Extended row 0
        </Label>
        <Label x={layout.xLabelX} y={266} size={10} className="fill-ink-faint" mono>
          {`x = ${x}`}
        </Label>
        {values.map((v, k) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
          <Chip key={`${k}-${v}`} x={chipsX + k * pitch} y={chipsY} w={chipW} h={17} size={9.5}>
            {String(v)}
          </Chip>
        ))}
      </Part>
      <Chip
        hint="salt"
        x={saltX}
        y={chipsY}
        w={saltW}
        h={17}
        size={9.5}
        box={`${STARK.soft} ${STARK.stroke}`}
        text="fill-ink"
      >
        {`Salt ${salt}`}
      </Chip>
      <Part hint="row">
        <Label
          x={layout.leaf.x}
          y={layout.leaf.y}
          size={10}
          anchor={layout.leaf.anchor}
          className="fill-ink-faint"
        >
          → leaf 0
        </Label>
      </Part>
      <Part hint="salt">
        <Para x={X0} y={layout.noteY} width={layout.width} size={9.5}>
          {SALT_NOTE}
        </Para>
      </Part>
    </g>
  );
}
