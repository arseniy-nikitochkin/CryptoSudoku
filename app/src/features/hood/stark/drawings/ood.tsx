/**
 * The out-of-domain point: ζ comes out of the transcript, lands outside both
 * the trace domain and the extension's coset, and the committed polynomials
 * are read there. The constraint equation must hold at ζ.
 */

import { STARK_TITLES } from "../titles.ts";
import { RIBBON_HEIGHT, RibbonRow, ribbonPanel } from "./commitment.tsx";
import { DLOG, easeInOut, easeOut, n2, onCircle, span, stagger } from "./geometry.ts";
import {
  CheckMark,
  CrossMark,
  Eyebrow,
  Label,
  modeFor,
  Para,
  ribbonFor,
  STARK,
  StarkSvg,
  useNarrow,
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
    if (props.run) return "Not reached: the prover stopped at the trace.";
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
  const trace = o?.check.values.slice(0, 8) ?? [];
  const quotient = o?.check.values.slice(8) ?? [];
  const narrow = useNarrow();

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
        ζ comes from the transcript; the prover reads every committed polynomial there
      </Para>
    </g>
  );

  const ringNode = (
    <g>
      {/* The multiplicative group as a ring, by discrete log. */}
      <g opacity={n2(easeOut(ring))}>
        <circle cx={CX} cy={CY} r={R} fill="none" strokeWidth={0.8} className="stroke-line" />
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
        {Array.from({ length: 16 }, (_, i) => {
          const [x, y] = onCircle(CX, CY, R, turnsOf(16 * i));
          // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
          return <circle key={`h${i}`} cx={n2(x)} cy={n2(y)} r={2.8} className="fill-ink" />;
        })}
      </g>
      <g opacity={n2(span(ring, 0.5, 1))}>
        <circle cx={CX - 34} cy={CY - 6} r={2.8} className="fill-ink" />
        <Label x={CX - 27} y={CY - 2.5} size={9.5} className="fill-ink-muted">
          H, 16
        </Label>
        <circle cx={CX - 34} cy={CY + 10} r={1.7} className={STARK.fill} />
        <Label x={CX - 27} y={CY + 13.5} size={9.5} className="fill-ink-muted">
          coset, 64
        </Label>
      </g>
      {draw > 0 ? (
        <g>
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
        </g>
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
          <g key={pt.label} opacity={t < 1 ? n2(t) : undefined}>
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
        );
      })}
      <Label
        x={CX}
        y={CY + R + 44}
        size={9.5}
        anchor="middle"
        className="fill-ink-faint"
        opacity={span(p, 0.5, 0.6)}
      >
        ζ and its shifts: in neither domain
      </Label>
    </g>
  );

  /* The values read at ζ. */
  const valuesNode = o ? (
    <g>
      <Label x={230} y={66} size={9.5} className="fill-ink-faint" opacity={span(read, 0, 0.1)}>
        Trace, opened
      </Label>
      {trace.map((v, k) => (
        <ValueRow
          key={v.label}
          x={230}
          y={84 + k * 17}
          label={v.label}
          value={v.value}
          t={stagger(read, k, 11, 0, 1)}
        />
      ))}
      <Label x={358} y={66} size={9.5} className="fill-ink-faint" opacity={span(read, 0.6, 0.7)}>
        Quotient chunks
      </Label>
      {quotient.map((v, k) => (
        <ValueRow
          key={v.label}
          x={358}
          y={84 + k * 17}
          label={v.label}
          value={v.value}
          t={stagger(read, 8 + k, 11, 0, 1)}
        />
      ))}
      <g opacity={n2(equation)}>
        <Label x={358} y={154} size={9.5} className="fill-ink-faint">
          At ζ the constraints hold:
        </Label>
        <Label x={358} y={172} size={10} className="fill-ink" mono>
          {`C(ζ) = ${o.check.composition}`}
        </Label>
        <Label x={358} y={189} size={10} className="fill-ink" mono>
          {`Q(ζ)·(ζ¹⁶−1)`}
        </Label>
        <Label x={358} y={205} size={10} className="fill-ink" mono>
          {`= ${o.check.quotient}·${o.check.vanishing} = ${o.check.expected}`}
        </Label>
        {o.check.holds ? (
          <CheckMark x={X1 - 8} y={186} s={12} t={span(p, 0.84, 0.9)} className="stroke-success" />
        ) : (
          <CrossMark x={X1 - 8} y={186} s={11} t={span(p, 0.84, 0.9)} className="stroke-danger" />
        )}
      </g>
      <Label x={230} y={226} size={9.5} className="fill-ink-faint" opacity={equation}>
        C(ζ): from the 8 trace values
      </Label>
      <Label x={230} y={239} size={9.5} className="fill-ink-faint" opacity={equation}>
        and the public columns
      </Label>
      <Label x={230} y={252} size={9.5} className="fill-ink-faint" opacity={equation}>
        {"Q(ζ) = Q₀(ζ) + ζ¹⁶·Q₁(ζ) + ζ³²·Q₂(ζ)"}
      </Label>
    </g>
  ) : mode === "not-reached" ? null : (
    <Para x={230} y={120} width={X1 - 230}>
      The stub draws no ζ: drawn, not computed.
    </Para>
  );

  const ribbonNode = <RibbonRow items={ribbon} t={p} at={[0.38, 0.88]} />;

  return (
    <StarkSvg
      stage="out-of-domain"
      status={frame.status}
      title={STARK_TITLES["out-of-domain"]}
      desc={describeOutOfDomain(props)}
      mode={mode}
      height={RIBBON_HEIGHT}
      panels={[
        { key: "head", box: [16, 18, 320, 66], node: head },
        { key: "ring", box: [2, 54, 214, 258], node: ringNode },
        ...(valuesNode
          ? [{ key: "values", box: [222, 54, 462, 258] as const, node: valuesNode }]
          : []),
        ribbonPanel(ribbonNode),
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

function ValueRow({
  x,
  y,
  label,
  value,
  t,
}: {
  x: number;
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
      <Label x={x + 94} y={y} size={10} anchor="end" className="fill-ink" mono>
        {String(value)}
      </Label>
    </g>
  );
}
