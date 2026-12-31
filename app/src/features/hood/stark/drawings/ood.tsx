/**
 * The out-of-domain point: ζ comes out of the transcript, lands outside both
 * the trace domain and the extension's coset, and the committed polynomials
 * are read there. The constraint equation must hold at ζ.
 */

import { type HoodHint, Part } from "../../draw/hints.tsx";
import type { OutOfDomainCheck } from "../protocol.ts";
import { STARK_TITLES } from "../titles.ts";
import type { StarkOutOfDomainView } from "../types.ts";
import { RibbonRow, useRibbonFrame } from "./commitment.tsx";
import { DLOG, easeInOut, easeOut, n2, onCircle, span, stagger } from "./geometry.ts";
import {
  CheckMark,
  CrossMark,
  Eyebrow,
  Label,
  modeFor,
  Para,
  type RibbonItem,
  ribbonFor,
  STARK,
  StarkSvg,
  textAt,
  textWidth,
  transcriptHints,
  useNarrow,
  usePanelScale,
  wrapText,
  X0,
  X1,
} from "./kit.tsx";
import { type StarkDrawingProps, shownProgress } from "./props.ts";

const CX = 108;
const CY = 146;
const R = 62;
const turnsOf = (d: number) => d / 256;

export function describeOutOfDomain(props: StarkDrawingProps): string {
  const o = props.run?.prover?.outOfDomain;
  if (!o) {
    if (props.run) return "Not reached: the browser stopped at the trace.";
    return "A point ζ is drawn from the transcript, outside the trace domain and the extension's coset, and the committed polynomials are evaluated there; the constraint equation must hold at ζ. Drawn, not computed.";
  }
  const c = o.check;
  return `On a ring of the field's 256 non-zero elements, H's 16 points and the coset's 64. The transcript gives ζ = ${o.zeta}, which is in neither; the openings also use ${o.points
    .slice(1)
    .map((pt) => `${pt.label} = ${pt.value}`)
    .join(
      ", ",
    )}. The prover reads ${c.values.length} values there: ${c.values.map((v) => `${v.label} = ${v.value}`).join(", ")}. From the trace values, C(ζ) = ${c.composition}; from the quotient chunks, Q(ζ)·(ζ¹⁶ − 1) = ${c.quotient}·${c.vanishing} = ${c.expected}. ${c.holds ? "They agree." : "They differ."} The values are absorbed into the transcript.`;
}

/** The out-of-domain hints: the two domains, ζ and its shifts, the values read there and the check. */
function outOfDomainHints(
  o: StarkOutOfDomainView | null,
  ribbon: readonly RibbonItem[],
): HoodHint[] {
  return [
    {
      id: "h",
      name: "Trace points",
      text: "The points the trace rows sit on. There the rules make C zero.",
    },
    {
      id: "coset",
      name: "Extended points",
      text: "The points the curves were committed on. The queries will open values here.",
    },
    {
      id: "zeta",
      name: "Point ζ",
      text: "A random point drawn after both commitments. It is neither a trace point nor an extended point, so ζ¹⁶ − 1 is not zero and no query can land on it.",
      links: ["tx-zeta", "shifts"],
    },
    {
      id: "shifts",
      name: "Shifts of ζ",
      text: "ζ moved one or more rows on, ζ times powers of ω. The rules also read later rows, so those values are read too.",
      links: ["zeta"],
    },
    ...(o
      ? [
          {
            id: "trace-values",
            name: "Trace values",
            text: "The trace columns' curves read at ζ and its shifts. They are what the rules need to work out C(ζ).",
            links: ["check"],
          },
          {
            id: "quotient-values",
            name: "Quotient values",
            text: "Each part of Q read at ζ. Added as Q₀ + ζ¹⁶·Q₁ + ζ³²·Q₂ they give Q(ζ).",
            links: ["check"],
          },
          {
            id: "check",
            name: "Check at ζ",
            text: o.check.holds
              ? `C(ζ) from the trace values equals Q(ζ)·(ζ¹⁶ − 1) from the quotient's: ${o.check.composition} on both sides, with toy parameters.`
              : "C(ζ) from the trace values differs from Q(ζ)·(ζ¹⁶ − 1) from the quotient's, with toy parameters.",
            links: ["trace-values", "quotient-values"],
          },
        ]
      : []),
    ...transcriptHints(ribbon, {
      "tx-zeta": ["zeta"],
      "tx-ood": ["trace-values", "quotient-values"],
    }),
  ];
}

export function OutOfDomainDrawing(props: StarkDrawingProps) {
  const { run, frame } = props;
  const p = shownProgress(props);
  const o = run?.prover?.outOfDomain ?? null;
  const mode = modeFor(run, o !== null);
  const ring = span(p, 0, 0.18);
  const draw = easeInOut(span(p, 0.2, 0.45));
  const shifts = span(p, 0.45, 0.55);
  const read = span(p, 0.55, 0.76);
  const equation = span(p, 0.76, 0.88);
  const zetaD = o ? (DLOG[o.zeta] ?? 0) : 37;
  // The marker spins once and a bit, then lands on ζ.
  const markerTurns = turnsOf(zetaD) - (1 - draw) * 1.25;
  const marker = onCircle(CX, CY, R, markerTurns);
  const events = run?.prover?.transcript ?? [];
  const ribbon = ribbonFor(events.slice(0, 8), (e) => e.index === 6 || e.index === 7, 2);
  const narrow = useNarrow();
  // The values' layout at the size their text renders.
  const valuesScale = usePanelScale(VALUES_BOX);
  const values = o ? valuesLayout(o.check, valuesScale) : null;
  // Wide, the ribbon moves down when the values reach below its chips' tops.
  const ribbonDrop = !narrow && values ? Math.max(0, values.bottom + 4 - VALUES_BOX[3]) : 0;
  const ribbonFrame = useRibbonFrame(ribbonDrop);

  const head = (
    <g>
      <Eyebrow x={X0} y={30}>
        Out-of-domain point
      </Eyebrow>
      <Para
        x={X0}
        y={48}
        width={narrow ? 290 : X1 - X0}
        size={9.5}
        className="fill-ink-muted"
        opacity={span(p, 0, 0.08)}
      >
        ζ comes from the transcript; every committed curve is read there
      </Para>
    </g>
  );

  const ringNode = (
    <g>
      {/* The multiplicative group as a ring, by discrete log. */}
      <g opacity={n2(easeOut(ring))}>
        <Part>
          <circle cx={CX} cy={CY} r={R} fill="none" strokeWidth={0.8} className="stroke-line" />
        </Part>
        <Part hint="coset" shown={ring > 0}>
          {/* An unpainted band along the ring, so the small coset points are easy to point at. */}
          <circle cx={CX} cy={CY} r={R} fill="none" stroke="transparent" strokeWidth={8} />
          {Array.from({ length: 64 }, (_, j) => {
            const [x, y] = onCircle(CX, CY, R, turnsOf(1 + 4 * j));
            return (
              <circle
                // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
                key={`c${j}`}
                cx={n2(x)}
                cy={n2(y)}
                r={1.7}
                className={STARK.fill}
                opacity={0.55}
              />
            );
          })}
        </Part>
        <Part hint="h" shown={ring > 0}>
          {Array.from({ length: 16 }, (_, i) => {
            const [x, y] = onCircle(CX, CY, R, turnsOf(16 * i));
            // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
            return <circle key={`h${i}`} cx={n2(x)} cy={n2(y)} r={2.8} className="fill-ink" />;
          })}
        </Part>
      </g>
      <g opacity={n2(span(ring, 0.5, 1))}>
        <Part
          hint="h"
          shown={span(ring, 0.5, 1) > 0}
          hit={{ x: CX - 40, y: CY - 13, width: 66, height: 14 }}
        >
          <circle cx={CX - 34} cy={CY - 6} r={2.8} className="fill-ink" />
          <Label x={CX - 27} y={CY - 2.5} size={9.5} className="fill-ink-muted">
            {o ? "Trace, 16" : "Trace"}
          </Label>
        </Part>
        <Part
          hint="coset"
          shown={span(ring, 0.5, 1) > 0}
          hit={{ x: CX - 40, y: CY + 3, width: 90, height: 14 }}
        >
          <circle cx={CX - 34} cy={CY + 10} r={1.7} className={STARK.fill} />
          <Label x={CX - 27} y={CY + 13.5} size={9.5} className="fill-ink-muted">
            {o ? "Extended, 64" : "Extended"}
          </Label>
        </Part>
      </g>
      {draw > 0 ? (
        <Part hint="zeta">
          <circle cx={n2(marker[0])} cy={n2(marker[1])} r={5} className={STARK.fill} />
          <circle
            cx={n2(marker[0])}
            cy={n2(marker[1])}
            r={8.5}
            fill="none"
            strokeWidth={1}
            className={STARK.stroke}
          />
          {draw >= 1 ? <ZetaLabel d={zetaD} text={o ? `ζ = ${o.zeta}` : "ζ"} strong /> : null}
        </Part>
      ) : null}
      {(
        o?.points ?? [
          { label: "ζω", shift: 1 },
          { label: "ζω³", shift: 3 },
          { label: "ζω⁴", shift: 4 },
        ]
      ).map((pt, k) => {
        if (pt.shift === 0) return null;
        const t = easeOut(stagger(shifts, k, 4, 0, 1));
        if (t <= 0) return null;
        const d = zetaD + 16 * pt.shift;
        const [x, y] = onCircle(CX, CY, R, turnsOf(d));
        return (
          <Part key={pt.label} hint="shifts">
            <g opacity={t < 1 ? n2(t) : undefined}>
              <circle
                cx={n2(x)}
                cy={n2(y)}
                r={3.4}
                fill="none"
                strokeWidth={1.2}
                className={STARK.stroke}
              />
              <ZetaLabel d={d} text={pt.label} />
            </g>
          </Part>
        );
      })}
      <Part hint="shifts" shown={span(p, 0.5, 0.6) > 0}>
        <Label
          x={CX}
          y={CY + R + 44}
          size={9.5}
          anchor="middle"
          className="fill-ink-faint"
          opacity={span(p, 0.5, 0.6)}
        >
          ζ and its shifts: none of these points
        </Label>
      </Part>
    </g>
  );

  /* The values read at ζ. */
  const valuesNode =
    values && o ? (
      <OpenedValues layout={values} o={o} read={read} equation={equation} p={p} />
    ) : mode === "not-reached" ? null : (
      <Part>
        <Para x={TRACE_X} y={120} width={X1 - TRACE_X}>
          The stub draws no ζ: drawn, not computed.
        </Para>
      </Part>
    );

  const ribbonNode = <RibbonRow items={ribbon} t={p} at={[0.38, 0.88]} shift={ribbonDrop} />;

  return (
    <StarkSvg
      stage="out-of-domain"
      status={frame.status}
      title={STARK_TITLES["out-of-domain"]}
      desc={describeOutOfDomain(props)}
      mode={mode}
      hints={outOfDomainHints(o, ribbon)}
      height={ribbonFrame.height}
      panels={[
        { key: "head", box: [16, 18, 320, 66], node: head },
        { key: "ring", box: [2, 54, 214, 258], node: ringNode },
        ...(valuesNode
          ? [
              {
                key: "values",
                box: [
                  VALUES_BOX[0],
                  VALUES_BOX[1],
                  VALUES_BOX[2],
                  Math.max(VALUES_BOX[3], Math.ceil((values?.bottom ?? 0) + 4)),
                ] as const,
                node: valuesNode,
              },
            ]
          : []),
        ribbonFrame.panel(ribbonNode),
      ]}
    >
      {head}
      {ringNode}
      {valuesNode}
      {ribbonNode}
    </StarkSvg>
  );
}

/** A label just outside the ring at discrete log d. */
function ZetaLabel({ d, text, strong = false }: { d: number; text: string; strong?: boolean }) {
  const [x, y] = onCircle(CX, CY, R + (strong ? 20 : 15), turnsOf(d));
  const anchor = x > CX + 8 ? "start" : x < CX - 8 ? "end" : "middle";
  return (
    <Label
      x={x + (anchor === "start" ? -4 : anchor === "end" ? 4 : 0)}
      y={y + 3.5}
      size={strong ? 10.5 : 9.5}
      anchor={anchor}
      className={strong ? "fill-ink" : "fill-ink-muted"}
      mono
      weight={strong ? "medium" : undefined}
    >
      {text}
    </Label>
  );
}

/** The values panel as drawn wide; its foot moves down when the values need the room. */
const VALUES_BOX = [222, 54, 462, 258] as const;
const TRACE_X = 230;
const QUOTIENT_X = 358;
const TOP = 84;
const HOLDS = "At ζ the constraints hold:";
const NOTES = ["C(ζ): from the 8 trace values", "and the columns built from the givens"];
const QUOTIENT_SUM = "Q(ζ) = Q₀(ζ) + ζ¹⁶·Q₁(ζ) + ζ³²·Q₂(ζ)";

interface ValuesLayout {
  readonly label: number;
  readonly value: number;
  readonly pitch: number;
  /** Where each column's values end. */
  readonly traceValueX: number;
  readonly quotientValueX: number;
  readonly holds: readonly { readonly text: string; readonly y: number }[];
  readonly equation: readonly { readonly text: string; readonly y: number }[];
  readonly notes: readonly { readonly text: string; readonly y: number }[];
  readonly bottom: number;
}

/**
 * The two columns of opened values, the equation under the quotient's and the
 * notes under both, laid out from the sizes the text renders at, the fonts'
 * measured widths, and the scale `pxPerUnit`.
 */
function valuesLayout(c: OutOfDomainCheck, pxPerUnit: number): ValuesLayout {
  const label = textAt(9.5, pxPerUnit);
  const value = textAt(10, pxPerUnit);
  const mono = { mono: true } as const;
  const trace = c.values.slice(0, 8);
  const quotient = c.values.slice(8);
  const columnWidth = (vs: typeof trace) =>
    Math.max(0, ...vs.map((v) => textWidth(v.label, label, mono))) +
    6 +
    Math.max(0, ...vs.map((v) => textWidth(String(v.value), value, mono)));
  const traceValueX =
    TRACE_X + Math.min(QUOTIENT_X - 8 - TRACE_X, Math.max(94, columnWidth(trace)));
  const quotientValueX =
    QUOTIENT_X + Math.min(X1 - QUOTIENT_X, Math.max(94, columnWidth(quotient)));
  const pitch = Math.max(17, value * 1.4);
  const lineGap = label * 1.25;
  const right = X1 - QUOTIENT_X;
  // The equation's heading wraps to the quotient's column, and starts early enough
  // to keep its last line where a one-line heading sits.
  const holdsLines = wrapText(HOLDS, label, right);
  const lastChunk = TOP + (quotient.length - 1) * pitch;
  const holdsY = Math.max(lastChunk + label * 1.6, 154 - (holdsLines.length - 1) * lineGap);
  const holds = holdsLines.map((text, k) => ({ text, y: holdsY + k * lineGap }));
  const product = `= ${c.quotient}·${c.vanishing} = ${c.expected}`;
  const eqLines = [
    `C(ζ) = ${c.composition}`,
    "Q(ζ)·(ζ¹⁶−1)",
    ...(textWidth(product, value, mono) <= right
      ? [product]
      : [`= ${c.quotient}·${c.vanishing}`, `= ${c.expected}`]),
  ];
  const eqY = holdsY + (holdsLines.length - 1) * lineGap + Math.max(18, value * 1.5);
  const equation = eqLines.map((text, k) => ({ text, y: eqY + k * pitch }));
  const traceBottom = TOP + (trace.length - 1) * pitch;
  const eqBottom = eqY + (eqLines.length - 1) * pitch;
  const notesGap = label * 1.37;
  const noteLines = [...NOTES, QUOTIENT_SUM].flatMap((n) => wrapText(n, label, X1 - TRACE_X));
  const notesY = Math.max(traceBottom, eqBottom) + Math.max(21, label * 2);
  const notes = noteLines.map((text, k) => ({ text, y: notesY + k * notesGap }));
  return {
    label,
    value,
    pitch,
    traceValueX,
    quotientValueX,
    holds,
    equation,
    notes,
    bottom: notesY + (noteLines.length - 1) * notesGap + label * 0.3,
  };
}

function OpenedValues({
  layout,
  o,
  read,
  equation,
  p,
}: {
  layout: ValuesLayout;
  o: StarkOutOfDomainView;
  read: number;
  equation: number;
  p: number;
}) {
  const trace = o.check.values.slice(0, 8);
  const quotient = o.check.values.slice(8);
  const first = layout.equation[0]?.y ?? 0;
  return (
    <g>
      <Part
        hint="trace-values"
        shown={read > 0}
        hit={{
          x: TRACE_X - 2,
          y: 56,
          width: layout.traceValueX - TRACE_X + 4,
          height: TOP + (trace.length - 1) * layout.pitch + 5 - 56,
        }}
      >
        <Label
          x={TRACE_X}
          y={66}
          size={9.5}
          className="fill-ink-faint"
          opacity={span(read, 0, 0.1)}
        >
          Trace values
        </Label>
        {trace.map((v, k) => (
          <ValueRow
            key={v.label}
            x={TRACE_X}
            valueX={layout.traceValueX}
            y={TOP + k * layout.pitch}
            label={v.label}
            value={v.value}
            t={stagger(read, k, 11, 0, 1)}
          />
        ))}
      </Part>
      <Part
        hint="quotient-values"
        shown={span(read, 0.6, 0.7) > 0}
        hit={{
          x: QUOTIENT_X - 2,
          y: 56,
          width: layout.quotientValueX - QUOTIENT_X + 4,
          height: TOP + (quotient.length - 1) * layout.pitch + 5 - 56,
        }}
      >
        <Label
          x={QUOTIENT_X}
          y={66}
          size={9.5}
          className="fill-ink-faint"
          opacity={span(read, 0.6, 0.7)}
        >
          Quotient parts
        </Label>
        {quotient.map((v, k) => (
          <ValueRow
            key={v.label}
            x={QUOTIENT_X}
            valueX={layout.quotientValueX}
            y={TOP + k * layout.pitch}
            label={v.label}
            value={v.value}
            t={stagger(read, 8 + k, 11, 0, 1)}
          />
        ))}
      </Part>
      <Part hint="check" shown={equation > 0}>
        <g opacity={n2(equation)}>
          {layout.holds.map((line) => (
            <Label key={line.text} x={QUOTIENT_X} y={line.y} size={9.5} className="fill-ink-faint">
              {line.text}
            </Label>
          ))}
          {layout.equation.map((line) => (
            <Label key={line.text} x={QUOTIENT_X} y={line.y} size={10} className="fill-ink" mono>
              {line.text}
            </Label>
          ))}
          {/* The mark beside C(ζ), the equation's shortest line. */}
          {o.check.holds ? (
            <CheckMark
              x={X1 - 8}
              y={first - layout.value * 0.35}
              s={12}
              t={span(p, 0.84, 0.9)}
              className="stroke-success"
            />
          ) : (
            <CrossMark
              x={X1 - 8}
              y={first - layout.value * 0.35}
              s={11}
              t={span(p, 0.84, 0.9)}
              className="stroke-danger"
            />
          )}
        </g>
      </Part>
      <Part tags={["check"]}>
        {layout.notes.map((line) => (
          <Label
            key={line.text}
            x={TRACE_X}
            y={line.y}
            size={9.5}
            className="fill-ink-faint"
            opacity={equation}
          >
            {line.text}
          </Label>
        ))}
      </Part>
    </g>
  );
}

function ValueRow({
  x,
  valueX,
  y,
  label,
  value,
  t,
}: {
  x: number;
  valueX: number;
  y: number;
  label: string;
  value: number;
  t: number;
}) {
  if (t <= 0) return null;
  return (
    <g opacity={t < 1 ? n2(easeOut(t)) : undefined}>
      <Label x={x} y={y} size={9.5} className="fill-ink-muted" mono>
        {label}
      </Label>
      <Label x={valueX} y={y} size={10} anchor="end" className="fill-ink" mono>
        {String(value)}
      </Label>
    </g>
  );
}
