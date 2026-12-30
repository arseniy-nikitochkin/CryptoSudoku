/**
 * The DEEP combination, FRI's first step: every opened value is tied back to
 * its committed polynomial by a quotient (f(x) − f(z)) / (x − z), and the
 * eleven are combined with powers of λ into one polynomial D of degree below 16.
 */

import { type HoodHint, Part } from "../../draw/hints.tsx";
import { STARK_TITLES } from "../titles.ts";
import { RibbonRow, useRibbonFrame } from "./commitment.tsx";
import { bezierPath, easeOut, n2, span, stagger, wire } from "./geometry.ts";
import {
  Chip,
  DrawPath,
  Eyebrow,
  Label,
  modeFor,
  Para,
  paraBottom,
  type RibbonItem,
  ribbonFor,
  STARK,
  StarkSvg,
  share,
  textAt,
  textWidth,
  transcriptHints,
  useNarrow,
  usePanelScale,
  X0,
  X1,
} from "./kit.tsx";
import { type StarkDrawingProps, shownProgress } from "./props.ts";

const CHIP_X = X0;
const CHIP_W = 112;
const ROW0 = 62;
const PITCH = 17;
const SUM: readonly [number, number] = [284, 150];
/** The openings' and the combination's regions as drawn wide; their feet move down when text needs room. */
const TERMS_BOX = [16, 52, 320, 240] as const;
const D_BOX = [318, 104, 462, 258] as const;
const NOTE_X = SUM[0] + 40;
const NOTE_Y = SUM[1] + 62;
const NOTE_W = X1 - 4 - NOTE_X;
const DEEP_NOTE =
  "If a claimed value were wrong, its division would leave a remainder, and FRI would catch it.";

/**
 * The openings' chips at the size their text renders: as wide as the widest,
 * as tall as their text needs, spaced by their height, starting under the
 * formula, with each weight and wire after the chip.
 */
function termRows(texts: readonly string[], pxPerUnit: number) {
  const size = textAt(9, pxPerUnit);
  const mono = { mono: true } as const;
  const chipW = Math.max(CHIP_W, ...texts.map((t) => textWidth(t, size, mono) + 12));
  const chipH = Math.max(14, size * 1.6);
  const pitch = Math.max(PITCH, chipH + 2);
  const wireX = CHIP_X + chipW + 6 + textWidth("λ¹⁰", size, mono) + 6;
  const row0 = Math.max(ROW0, 48 + textAt(9.5, pxPerUnit) * 0.3 + 3 + chipH / 2);
  return {
    chipW,
    chipH,
    pitch,
    wireX,
    row0,
    bottom: row0 + (texts.length - 1) * pitch + chipH / 2,
  };
}

const SUPER = ["⁰", "¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹", "¹⁰"];
const SCHEMATIC_LABELS = [
  "v(ζ)",
  "zRow(ζ)",
  "zRow(ζω)",
  "zColumn(ζ)",
  "zColumn(ζω⁴)",
  "zBox(ζ)",
  "zBox(ζω)",
  "zBox(ζω³)",
  "q0(ζ)",
  "q1(ζ)",
  "q2(ζ)",
];

export function describeDeep(props: StarkDrawingProps): string {
  const deep = props.run?.prover?.deep;
  if (!deep) {
    if (props.run) return "Not reached: the browser stopped at the trace.";
    return "Every opened value is tied to its committed polynomial by a quotient (f(x) − f(z)) / (x − z), and the quotients are combined with powers of a challenge into one polynomial for FRI. Drawn, not computed.";
  }
  return `FRI starts by combining. With λ = ${deep.lambda} from the transcript, ${deep.formula}, over the ${deep.terms.length} openings: ${deep.terms.map((t) => `${t.label} = ${t.opened} with weight ${t.coefficient}`).join("; ")}. Each quotient is a polynomial only if the opened value is right, so D has degree ${deep.polynomial.degree}, below ${deep.polynomial.degreeBound}, and FRI tests that degree on its ${deep.polynomial.onLde.length} values.`;
}

/** The DEEP hints: the formula, the opened values, their weights, the sum and D. */
function deepHints(computed: boolean, ribbon: readonly RibbonItem[]): HoodHint[] {
  return [
    {
      id: "formula",
      name: "DEEP combination",
      text: "Each claimed value f(z) is turned into a division, (f(x) − f(z)) / (x − z). The results are added up, weighted by powers of λ.",
      links: ["openings", "weights", "d"],
    },
    {
      id: "openings",
      name: "Claimed values",
      text: computed
        ? "The values claimed at ζ and its shifts, computed with toy parameters. A division ties each one back to its committed curve."
        : "The values claimed at ζ and its shifts, drawn, not computed. A division ties each one back to its committed curve.",
      links: ["weights"],
    },
    {
      id: "weights",
      name: "Powers of λ",
      text: "Each division gets its own power of λ, so that one wrong value cannot be cancelled by another.",
      links: ["tx-lambda", "sum"],
    },
    {
      id: "sum",
      name: "Sum",
      text: "The weighted divisions added into one curve, D.",
      links: ["weights", "d"],
    },
    {
      id: "d",
      name: "Polynomial D",
      text: "D has a degree below the trace length only if every claimed value is true. FRI then tests this one curve.",
      links: ["sum"],
    },
    ...transcriptHints(ribbon, { "tx-lambda": ["weights"] }),
  ];
}

export function DeepDrawing(props: StarkDrawingProps) {
  const { run, frame } = props;
  const p = shownProgress(props);
  const deep = run?.prover?.deep ?? null;
  const mode = modeFor(run, deep !== null);
  const terms =
    deep?.terms ??
    SCHEMATIC_LABELS.map((label) => ({ label, opened: 0, coefficient: 0, point: 0 }));
  const rows = termRows(
    terms.map((t) => (deep ? `${t.label} = ${t.opened}` : t.label)),
    usePanelScale(TERMS_BOX),
  );
  const noteEnd = paraBottom(DEEP_NOTE, NOTE_Y, NOTE_W, textAt(9.5, usePanelScale(D_BOX)), 1.3);
  // Wide, the ribbon moves down when the chips or the note reach below its chips' tops.
  const ribbonDrop = useNarrow() ? 0 : Math.max(0, rows.bottom + 4 - 258, noteEnd + 4 - 258);
  const ribbonFrame = useRibbonFrame(ribbonDrop);
  const chips = span(p, 0.06, 0.3);
  const wires = span(p, 0.3, 0.6);
  const sum = easeOut(span(p, 0.56, 0.66));
  const out = span(p, 0.64, 0.86);
  const events = run?.prover?.transcript ?? [];
  const ribbon = ribbonFor(events.slice(0, 9), (e) => e.index === 8, 3);
  const coefficients = deep
    ? deep.polynomial.coefficients.slice(0, 16)
    : Array.from({ length: 15 }, (_, k) => 50 + ((k * 89) % 160));

  const head = (
    <g>
      <Eyebrow x={X0} y={30}>
        FRI, first step · combine the claims
      </Eyebrow>
      <Part hint="formula" shown={span(p, 0, 0.08) > 0}>
        <Label x={X0} y={48} size={9.5} className="fill-ink-muted" mono opacity={span(p, 0, 0.08)}>
          {`D(x) = Σₖ λᵏ · (fₖ(x) − fₖ(zₖ)) / (x − zₖ)${deep ? `, λ = ${deep.lambda}` : ""}`}
        </Label>
      </Part>
    </g>
  );

  const termsNode = (
    <g>
      {terms.map((t, k) => {
        const y = rows.row0 + k * rows.pitch;
        const c = easeOut(stagger(chips, k, terms.length, 0, 1));
        const w = stagger(wires, k, terms.length, 0, 1, 0.8);
        return (
          <g key={t.label}>
            <Chip
              x={CHIP_X}
              y={y - rows.chipH / 2}
              w={rows.chipW}
              h={rows.chipH}
              size={9}
              opacity={c}
              box="fill-surface stroke-line"
              text="fill-ink"
              hint="openings"
            >
              {deep ? `${t.label} = ${t.opened}` : t.label}
            </Chip>
            <Part
              hint="weights"
              shown={span(w, 0, 0.3) > 0}
              hit={{
                x: CHIP_X + rows.chipW + 4,
                y: y - 7,
                width: rows.wireX - CHIP_X - rows.chipW - 4,
                height: 14,
              }}
            >
              <Label
                x={CHIP_X + rows.chipW + 6}
                y={y + 3}
                size={9}
                className="fill-ink-faint"
                mono
                opacity={span(w, 0, 0.3)}
              >
                {`λ${SUPER[k] ?? ""}`}
              </Label>
            </Part>
            <Part tags={["weights"]}>
              <DrawPath
                d={bezierPath(wire([rows.wireX, y], [SUM[0] - 13, SUM[1]], 0.6))}
                t={w}
                strokeWidth={0.8}
                className={deep ? STARK.stroke : "stroke-line-strong"}
              />
            </Part>
          </g>
        );
      })}
      {sum > 0 ? (
        <Part hint="sum">
          <g opacity={sum < 1 ? n2(sum) : undefined}>
            <circle
              cx={SUM[0]}
              cy={SUM[1]}
              r={13}
              className={deep ? `${STARK.soft} ${STARK.stroke}` : "fill-surface stroke-line-strong"}
              strokeWidth={1}
            />
            <text
              x={SUM[0]}
              y={SUM[1]}
              dy="0.36em"
              textAnchor="middle"
              fontSize={13}
              className="fill-ink font-mono"
            >
              Σ
            </text>
          </g>
        </Part>
      ) : null}
      <Part tags={["sum"]}>
        <DrawPath
          d={`M${SUM[0] + 13} ${SUM[1]}H${SUM[0] + 34}`}
          t={span(out, 0, 0.2)}
          strokeWidth={1}
          className="stroke-line-strong"
        />
      </Part>
    </g>
  );

  const dNode = (
    <Part hint="d" shown={span(out, 0.1, 0.3) > 0}>
      {/* D: one polynomial, degree below 16. */}
      <g opacity={n2(span(out, 0.1, 0.3))}>
        <Label x={SUM[0] + 40} y={SUM[1] - 34} size={11.5} className="fill-ink" weight="medium">
          D(x)
        </Label>
        <Label x={SUM[0] + 40} y={SUM[1] - 20} size={9.5} className="fill-ink-faint">
          {deep ? `Degree ${deep.polynomial.degree}, below 16` : "Degree below the trace length"}
        </Label>
      </g>
      <path
        d={`M${SUM[0] + 40} ${SUM[1] + 22}H${SUM[0] + 40 + 16 * 7}`}
        strokeWidth={0.7}
        className="stroke-line"
        opacity={n2(span(out, 0.2, 0.3))}
      />
      {Array.from({ length: 16 }, (_, k) => {
        const t = easeOut(stagger(span(out, 0.2, 1), k, 16, 0, 1));
        const v = coefficients[k] ?? 0;
        const x = SUM[0] + 40 + k * 7;
        if (t <= 0) return null;
        if (k >= coefficients.length || (deep && k > deep.polynomial.degree)) {
          return (
            <rect
              key={`d${x}`}
              x={x}
              y={SUM[1] + 4}
              width={4.6}
              height={18}
              rx={1}
              fill="none"
              strokeWidth={0.7}
              strokeDasharray="1.5 1.5"
              className="stroke-line-strong"
              opacity={n2(t)}
            />
          );
        }
        const h = Math.max(1.5, share(v) * 18 * t);
        return (
          <rect
            key={`d${x}`}
            x={x}
            y={n2(SUM[1] + 22 - h)}
            width={4.6}
            height={n2(h)}
            rx={1}
            className={deep ? STARK.fill : "fill-line-strong"}
          />
        );
      })}
      <Label
        x={SUM[0] + 40}
        y={SUM[1] + 38}
        size={9.5}
        className="fill-ink-faint"
        opacity={span(out, 0.7, 1)}
      >
        {deep ? "16 numbers define D" : "Numbers that define D"}
      </Label>
      <Para
        x={NOTE_X}
        y={NOTE_Y}
        width={NOTE_W}
        size={9.5}
        lineHeight={1.3}
        className="fill-ink-muted"
        opacity={span(p, 0.86, 0.96)}
      >
        {DEEP_NOTE}
      </Para>
    </Part>
  );

  const ribbonNode = (
    <RibbonRow
      items={ribbon}
      t={p}
      at={[0.0]}
      shift={ribbonDrop}
      drawn={mode === "drawn" ? "The stub combines nothing: drawn, not computed." : null}
    />
  );

  return (
    <StarkSvg
      stage="deep"
      status={frame.status}
      title={STARK_TITLES.deep}
      desc={describeDeep(props)}
      mode={mode}
      hints={deepHints(deep !== null, ribbon)}
      height={ribbonFrame.height}
      panels={[
        { key: "head", box: [16, 18, 320, 54], node: head },
        {
          key: "terms",
          box: [16, 52, 320, Math.max(TERMS_BOX[3], Math.ceil(rows.bottom + 4))],
          node: termsNode,
        },
        { key: "d", box: [318, 104, 462, Math.max(D_BOX[3], Math.ceil(noteEnd + 4))], node: dNode },
        ribbonFrame.panel(ribbonNode),
      ]}
    >
      {head}
      {termsNode}
      {dNode}
      {ribbonNode}
    </StarkSvg>
  );
}
