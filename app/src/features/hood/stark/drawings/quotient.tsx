/**
 * Composition and quotient: the constraints combined with powers of α into
 * C(x), which is zero on every point of H; divided by x¹⁶ − 1 into Q(x), of
 * degree 44, split into three chunks of degree below 16 and committed.
 */

import { type HoodHint, Part } from "../../draw/hints.tsx";
import { QUOTIENT_CHUNKS, TRACE_LENGTH } from "../params.ts";
import { STARK_TITLES } from "../titles.ts";
import { RibbonRow, useRibbonFrame } from "./commitment.tsx";
import { countIn, easeInOut, easeOut, lerp, n2, span } from "./geometry.ts";
import {
  Chip,
  Eyebrow,
  Label,
  modeFor,
  type RibbonItem,
  ribbonFor,
  STARK,
  StarkSvg,
  share,
  shortHex,
  transcriptHints,
  useNarrow,
  X0,
  X1,
} from "./kit.tsx";
import { type StarkDrawingProps, shownProgress } from "./props.ts";

const AXIS_Y = 106;
const xOf = (d: number) => X0 + 6 + (d / 256) * (X1 - X0 - 12);
const PITCH = 3.3;
const C_X = X0;
const Q_X = 300;
const STRIP_BASE = 170;
const STRIP_H = 26;
const CHUNK_BASE = [204, 222, 240] as const;
const CHUNK_H = 13;

/** Pseudo-coefficients for a drawing without values: a fixed, even texture. */
const schematic = (n: number) => Array.from({ length: n }, (_, k) => 60 + ((k * 97) % 150));

export function describeQuotient(props: StarkDrawingProps): string {
  const q = props.run?.prover?.quotient;
  if (!q) {
    if (props.run)
      return "Not reached: the browser stopped at the trace, so there is no composition or quotient.";
    return "The constraints are combined with powers of a challenge into one composition polynomial, zero on the trace domain; divided by the trace domain's vanishing polynomial, it gives the quotient, which is split into chunks and committed. Drawn, not computed.";
  }
  return `With α = ${q.alpha} from the transcript, the ${q.coefficients.length} constraints combine into C(x) = Σ αʲ · selectorⱼ(x) · ruleⱼ(x), of degree ${q.composition.degree}. Every constraint holds, so C is zero at all ${TRACE_LENGTH} points of H, and C divided by ${q.vanishing.formula} leaves remainder zero: the quotient Q has degree ${q.quotient.degree}. Q is split into ${q.chunks.length} chunks of degrees ${q.chunks.map((c) => c.degree).join(", ")}, so that Q(x) = Q₀(x) + x¹⁶·Q₁(x) + x³²·Q₂(x). The 64 rows of chunk values, salted, are committed under the root ${q.tree.root}, which is absorbed into the transcript.`;
}

/** The quotient's hints: C and its zeros on H, the division, Q and its chunks, and their commitment. */
function quotientHints(computed: boolean, ribbon: readonly RibbonItem[]): HoodHint[] {
  return [
    {
      id: "composition",
      name: "Composition C",
      text: "All the rules added into one curve, weighted by powers of α. A selector switches each rule on only on the rows where it applies.",
      links: ["c-values", "c-coefficients", "tx-alpha"],
    },
    {
      id: "zeros",
      name: "Zeros at the trace points",
      text: "Where every rule holds, C is zero at each trace point. That is what lets it divide evenly by x¹⁶ − 1.",
      links: ["vanishing"],
    },
    {
      id: "c-values",
      name: "C at the extended points",
      text: "C's values at the extended points, away from the trace points. Nothing makes them zero there.",
      links: ["composition"],
    },
    {
      id: "c-coefficients",
      name: "C's degree",
      text: "C has a high degree because the rules multiply columns together. The division brings it down.",
      links: ["composition"],
    },
    {
      id: "vanishing",
      name: "The divisor x¹⁶ − 1",
      text: "x¹⁶ − 1 is zero at exactly the trace points. C divides by it with no remainder only if C is zero there too.",
      links: ["zeros", "quotient"],
    },
    {
      id: "quotient",
      name: "Quotient Q",
      text: "C divided by x¹⁶ − 1. It is a polynomial only for a valid trace, and a later stage, FRI, tests its degree.",
      links: ["vanishing", "chunks"],
    },
    ...(computed
      ? [
          {
            id: "remainder",
            name: "Remainder",
            text: "Zero, with toy parameters. Every rule holds on its rows, so the division comes out even.",
          },
        ]
      : []),
    {
      id: "chunks",
      name: "Quotient parts",
      text: "Q cut into shorter parts, so that each can be committed like a trace column.",
      links: ["quotient", "quotient-root"],
    },
    {
      id: "quotient-root",
      name: "Quotient root",
      text: "A Merkle root over the parts' values at the extended points, salted like the trace. It is committed before ζ is drawn.",
      links: ["chunks", "tx-quotient-root"],
    },
    ...transcriptHints(ribbon, {
      "tx-alpha": ["composition"],
      "tx-quotient-root": ["quotient-root"],
    }),
  ];
}

export function QuotientDrawing(props: StarkDrawingProps) {
  const { run, frame } = props;
  const p = shownProgress(props);
  const ribbonFrame = useRibbonFrame();
  const q = run?.prover?.quotient ?? null;
  const mode = modeFor(run, q !== null);
  const cLde = q?.composition.onLde ?? schematic(64);
  const cCoef = q ? q.composition.coefficients.slice(0, q.composition.degree + 1) : schematic(61);
  const qCoef = q ? q.quotient.coefficients.slice(0, q.quotient.degree + 1) : schematic(45);
  const a = span(p, 0, 0.25);
  const b = span(p, 0.25, 0.55);
  const c = easeInOut(span(p, 0.55, 0.78));
  const d = easeOut(span(p, 0.78, 0.9));
  const events = run?.prover?.transcript ?? [];
  const ribbon = ribbonFor(events.slice(0, 6), (e) => e.index === 5, 3);
  const cShown = countIn(span(b, 0, 0.5), cCoef.length, 0, 1);
  const qShown = countIn(span(b, 0.5, 1), qCoef.length, 0, 1);
  const values = mode !== "drawn" && q !== null;
  const narrow = useNarrow();

  const head = (
    <g>
      <Eyebrow x={X0} y={30}>
        Composition and quotient
      </Eyebrow>
      <Part hint="composition" shown={span(p, 0, 0.08) > 0}>
        <Label x={X0} y={48} size={9.5} className="fill-ink-muted" mono opacity={span(p, 0, 0.08)}>
          {`C(x) = Σⱼ αʲ · selⱼ(x) · ruleⱼ(x)${q ? `, α = ${q.alpha}` : ""}`}
        </Label>
      </Part>
    </g>
  );

  const chart = (
    <g>
      {/* C on the group unrolled: zero on H, anything on the coset. */}
      <path d={`M${X0} ${AXIS_Y}H${X1}`} strokeWidth={1} className="stroke-line-strong" />
      <Part hint="c-values" shown={a > 0}>
        {cLde.map((v, j) => {
          if (j >= countIn(span(a, 0, 0.7), 64, 0, 1)) return null;
          const x = xOf(1 + 4 * j);
          const h = Math.max(1, share(v) * 36);
          return (
            <rect
              key={`c${x}`}
              x={n2(x - 1.6)}
              y={n2(AXIS_Y - h)}
              width={3.2}
              height={n2(h)}
              rx={0.8}
              className={values ? "fill-line-strong" : "fill-line"}
            />
          );
        })}
      </Part>
      <Part hint="zeros" shown={span(a, 0.5, 0.8) > 0}>
        {Array.from({ length: TRACE_LENGTH }, (_, i) => {
          const t = easeOut(span(a, 0.5 + i * 0.02, 0.8 + i * 0.02));
          if (t <= 0) return null;
          const x = xOf(16 * i);
          return (
            <g key={`z${x}`} opacity={t < 1 ? n2(t) : undefined}>
              <circle cx={n2(x)} cy={AXIS_Y} r={2.6} className={STARK.fill} />
              <circle
                cx={n2(x)}
                cy={AXIS_Y}
                r={n2(2.6 + 3 * t)}
                fill="none"
                strokeWidth={0.8}
                className={STARK.stroke}
              />
            </g>
          );
        })}
      </Part>
    </g>
  );

  const chartLabels = (
    <g>
      <Part hint="zeros" shown={span(a, 0.85, 1) > 0}>
        <Label x={X0} y={AXIS_Y + 16} size={9.5} className={STARK.fill} opacity={span(a, 0.85, 1)}>
          {q ? `C = 0 at all ${TRACE_LENGTH} trace points` : "C = 0 at every trace point"}
        </Label>
      </Part>
      <Part hint="c-values" shown={span(a, 0.85, 1) > 0}>
        <Label
          x={narrow ? X0 : X1}
          y={AXIS_Y + (narrow ? 30 : 16)}
          size={9.5}
          anchor={narrow ? "start" : "end"}
          className="fill-ink-faint"
          opacity={span(a, 0.85, 1)}
        >
          {q ? "Bars: C at the 64 extended points" : "Bars: C at the extended points"}
        </Label>
      </Part>
    </g>
  );

  const cStrip = (
    <Part hint="c-coefficients" shown={b > 0}>
      {/* Coefficients: C, then C ÷ (x¹⁶ − 1) = Q. */}
      <Label
        x={C_X}
        y={STRIP_BASE - STRIP_H - 6}
        size={9.5}
        className="fill-ink-muted"
        opacity={span(b, 0, 0.1)}
      >
        {`C · degree ${q ? q.composition.degree : "≈ 4n"}`}
      </Label>
      <path
        d={`M${C_X} ${STRIP_BASE}H${C_X + 61 * PITCH}`}
        strokeWidth={0.7}
        className="stroke-line"
        opacity={n2(span(b, 0, 0.1))}
      />
      {cCoef.map((v, k) => {
        if (k >= cShown) return null;
        const h = Math.max(1, share(v) * STRIP_H);
        return (
          <rect
            // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
            key={`cc${k}`}
            x={n2(C_X + k * PITCH)}
            y={n2(STRIP_BASE - h)}
            width={2.3}
            height={n2(h)}
            rx={0.6}
            className={values ? "fill-ink-muted" : "fill-line-strong"}
          />
        );
      })}
    </Part>
  );

  const qPart = (
    <g>
      <Part hint="vanishing" shown={span(b, 0.4, 0.55) > 0}>
        <Label
          x={(C_X + 61 * PITCH + Q_X) / 2}
          y={STRIP_BASE - 8}
          size={10.5}
          anchor="middle"
          className="fill-ink"
          mono
          opacity={span(b, 0.4, 0.55)}
        >
          ÷ (x¹⁶ − 1)
        </Label>
      </Part>
      <Part hint="quotient" shown={span(b, 0.5, 0.6) > 0}>
        <Label
          x={Q_X}
          y={STRIP_BASE - STRIP_H - 6}
          size={9.5}
          className="fill-ink-muted"
          opacity={span(b, 0.5, 0.6)}
        >
          {`Q · degree ${q ? q.quotient.degree : "≈ 3n"}`}
        </Label>
      </Part>
      {q ? (
        <Part hint="remainder" shown={span(b, 0.8, 1) > 0}>
          <Label
            x={X1}
            y={STRIP_BASE - STRIP_H - 6}
            size={9.5}
            anchor="end"
            className="fill-ink-faint"
            opacity={span(b, 0.8, 1)}
          >
            {`Remainder ${q.remainder.every((r) => r === 0) ? "0" : "≠ 0"}`}
          </Label>
        </Part>
      ) : null}
      <Part hint={c > 0.5 ? "chunks" : "quotient"} shown={qShown > 0}>
        {qCoef.map((v, k) => {
          if (k >= qShown) return null;
          const chunk = Math.min(QUOTIENT_CHUNKS - 1, Math.floor(k / 16));
          const slot = k % 16;
          const x = lerp(Q_X + k * PITCH, Q_X + slot * PITCH, c);
          const base = lerp(STRIP_BASE, CHUNK_BASE[chunk] ?? STRIP_BASE, c);
          const h = Math.max(1, share(v) * lerp(STRIP_H, CHUNK_H, c));
          return (
            <rect
              // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
              key={`q${k}`}
              x={n2(x)}
              y={n2(base - h)}
              width={2.3}
              height={n2(h)}
              rx={0.6}
              className={values ? STARK.fill : "fill-line-strong"}
            />
          );
        })}
      </Part>
      <Part hint="chunks" shown={c > 0}>
        {c > 0
          ? (q?.chunks ?? [null, null, null]).map((chunk, k) => (
              <Label
                key={`l${CHUNK_BASE[k]}`}
                x={Q_X + 16 * PITCH + 10}
                y={(CHUNK_BASE[k] ?? 0) - 1}
                size={9.5}
                className="fill-ink-muted"
                mono
                opacity={c}
              >
                {`Q${["₀", "₁", "₂"][k]}${chunk ? ` · degree ${chunk.degree}` : ""}`}
              </Label>
            ))
          : null}
        <Label
          x={X1}
          y={CHUNK_BASE[2] + 14}
          size={9}
          anchor="end"
          className="fill-ink-faint"
          mono
          opacity={c}
        >
          Q = Q₀ + x¹⁶·Q₁ + x³²·Q₂
        </Label>
      </Part>
    </g>
  );

  const commit =
    d > 0 ? (
      <Part hint="quotient-root">
        <g opacity={d < 1 ? n2(d) : undefined}>
          <path
            d={`M${X0 + 8} 246L${X0 + 52} 200L${X0 + 96} 246Z`}
            fill="none"
            strokeWidth={0.9}
            className={values ? STARK.stroke : "stroke-line-strong"}
          />
          {Array.from({ length: 16 }, (_, k) => (
            <path
              // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
              key={k}
              d={`M${n2(X0 + 10 + k * 5.6)} 249v3`}
              strokeWidth={0.8}
              className="stroke-line-strong"
            />
          ))}
          <circle
            cx={X0 + 52}
            cy={200}
            r={3}
            className={values ? STARK.fill : "fill-line-strong"}
          />
          <Label x={X0 + 108} y={216} size={9.5} className="fill-ink-muted">
            {q ? "64 salted rows (Q₀, Q₁, Q₂)(x)" : "Salted rows (Q₀, Q₁, Q₂)(x)"}
          </Label>
          <Chip
            x={X0 + 106}
            y={224}
            w={150}
            h={18}
            size={9.5}
            box={`${STARK.soft} ${STARK.stroke}`}
          >
            {q ? `Root ${shortHex(q.tree.root, 6, 4)}` : "Quotient root"}
          </Chip>
        </g>
      </Part>
    ) : null;

  const ribbonNode = (
    <RibbonRow
      items={ribbon}
      t={span(p, 0.88, 1)}
      drawn={
        mode === "drawn" ? "The stub composes nothing: the shapes are drawn, not computed." : null
      }
    />
  );

  return (
    <StarkSvg
      stage="quotient"
      status={frame.status}
      title={STARK_TITLES.quotient}
      desc={describeQuotient(props)}
      mode={mode}
      hints={quotientHints(q !== null, ribbon)}
      height={ribbonFrame.height}
      panels={[
        { key: "head", box: [16, 18, 300, 54], node: head },
        { key: "chart", box: [18, 62, 462, 112], node: chart },
        { key: "chart-labels", box: [16, 110, 300, 142], node: chartLabels },
        { key: "c", box: [16, 126, 232, 174], node: cStrip },
        { key: "q", box: [226, 126, 462, 258], node: qPart },
        ...(commit ? [{ key: "commit", box: [16, 194, 262, 254] as const, node: commit }] : []),
        ribbonFrame.panel(ribbonNode),
      ]}
    >
      {head}
      {chart}
      {chartLabels}
      {cStrip}
      {qPart}
      {commit}
      {ribbonNode}
    </StarkSvg>
  );
}
