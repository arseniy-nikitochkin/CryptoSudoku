/**
 * The low-degree extension: each trace column is interpolated on the 16
 * points of H and evaluated on 64 points of a coset that misses H. The curve
 * is a picture over the real numbers; the bars below are the computed values.
 */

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
import { Chip, DrawPath, Eyebrow, Label, modeFor, STARK, StarkSvg, share, X0, X1 } from "./kit.tsx";
import { type StarkDrawingProps, shownProgress } from "./props.ts";

/** Values the picture uses when nothing is computed. */
const SCHEMATIC_V = [2, 3, 1, 4, 3, 1, 4, 2, 4, 2, 3, 1, 1, 4, 2, 3];
const AXIS_Y = 150;
const BAR_BASE = 238;
const BAR_H = 42;

/** x of the element with discrete log d: the multiplicative group unrolled. */
const xOf = (d: number) => X0 + 6 + (d / 256) * (X1 - X0 - 12);
const yOf = (v: number) => AXIS_Y - 14 - v * 18;

export function describeExtension(props: StarkDrawingProps): string {
  const lde = props.run?.prover?.lde;
  if (!lde) {
    if (props.run) return "Not reached: the prover stopped at the trace, so nothing was extended.";
    const n = (props.live?.boxSide ?? 2) ** 4;
    return `Each trace column, ${n} values, is interpolated into one polynomial and evaluated at ${BLOWUP} times as many points of a coset that misses the trace domain. Drawn, not computed.`;
  }
  const v = lde.columns[0];
  const row = lde.rows[0];
  return `Each of the 4 trace columns is interpolated on the trace domain H, ${TRACE_LENGTH} points, into a polynomial of degree at most ${TRACE_LENGTH - 1}; v's has degree ${v?.degree}. Each is then evaluated at the ${LDE_SIZE} points of the coset ${lde.ldeDomain.shift}·⟨${lde.ldeDomain.generator}⟩, which share no point with H: blowup ${BLOWUP}. The curve is a picture over the real numbers; in the field the values look scattered, from ${v?.onLde.slice(0, 4).join(", ")} on. Extended row 0, at x = ${row?.x}, is (${row?.values.join(", ")}) with salt ${row?.salt}: ${lde.salt.label}`;
}

export function ExtensionDrawing(props: StarkDrawingProps) {
  const { run, frame } = props;
  const p = shownProgress(props);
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

  return (
    <StarkSvg
      stage="lde"
      status={frame.status}
      title={STARK_TITLES.lde}
      desc={describeExtension(props)}
      mode={mode}
    >
      <Eyebrow x={X0} y={30}>
        {run
          ? `Low-degree extension · ${n} points to ${n * BLOWUP}, blowup ${BLOWUP}`
          : `Low-degree extension · blowup ${BLOWUP}`}
      </Eyebrow>
      <Label x={X0} y={48} size={9.5} className="fill-ink-faint">
        A picture over the real numbers, not to scale
      </Label>
      <g opacity={n2(span(p, 0, 0.1))}>
        <circle cx={X1 - 152} cy={44.5} r={3} className="fill-ink" />
        <Label x={X1 - 145} y={48} size={9.5} className="fill-ink-muted">
          {run ? `H, ${n} points` : "H, the trace rows"}
        </Label>
        <circle cx={X1 - 80} cy={44.5} r={2.4} className={STARK.fill} />
        <Label x={X1 - 73} y={48} size={9.5} className="fill-ink-muted">
          {run ? `coset, ${n * BLOWUP}` : `coset, ${BLOWUP}×`}
        </Label>
      </g>

      {/* Axis: the group unrolled, H every 16th element, the coset between. */}
      <path d={`M${X0} ${AXIS_Y}H${X1}`} strokeWidth={1} className="stroke-line-strong" />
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
      <DrawPath d={linePath(curve)} t={draw} strokeWidth={1.4} className={STARK.stroke} />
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

      {/* The computed values: the same polynomial, in the field. */}
      {lde ? (
        <g>
          <Label
            x={X0}
            y={186}
            size={9.5}
            className="fill-ink-faint"
            opacity={span(sample, 0, 0.1)}
          >
            {`v at the ${LDE_SIZE} coset points, computed in F₂₅₇: in a finite field the values look scattered`}
          </Label>
          <path d={`M${X0} ${BAR_BASE}H${X1}`} strokeWidth={0.8} className="stroke-line" />
          {ldeV.map((v, j) => {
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
          })}
          <ExtendedRow
            t={row}
            x={lde.rows[0]?.x ?? 0}
            values={lde.rows[0]?.values ?? []}
            salt={lde.rows[0]?.salt ?? ""}
          />
        </g>
      ) : (
        <g>
          <path d={`M${X0} ${BAR_BASE}H${X1}`} strokeWidth={0.8} className="stroke-line" />
          {Array.from({ length: LDE_SIZE }, (_, j) =>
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
          {mode === "drawn" ? (
            <Label x={X0} y={268} size={10.5} className="fill-ink-faint">
              The stub extends nothing: the points and bars are drawn, not computed.
            </Label>
          ) : null}
        </g>
      )}
    </StarkSvg>
  );
}

function ExtendedRow({
  t,
  x,
  values,
  salt,
}: {
  t: number;
  x: number;
  values: readonly number[];
  salt: string;
}) {
  if (t <= 0) return null;
  const o = easeOut(t);
  return (
    <g opacity={o < 1 ? n2(o) : undefined}>
      <Label x={X0} y={266} size={10.5} className="fill-ink-muted">
        Extended row 0
      </Label>
      <Label x={X0 + 84} y={266} size={10} className="fill-ink-faint" mono>
        {`x = ${x}`}
      </Label>
      {values.map((v, k) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
        <Chip key={`${k}-${v}`} x={X0 + 128 + k * 36} y={254} w={32} h={17} size={9.5}>
          {String(v)}
        </Chip>
      ))}
      <Chip
        x={X0 + 278}
        y={254}
        w={96}
        h={17}
        size={9.5}
        box={`${STARK.soft} ${STARK.stroke}`}
        text="fill-ink"
      >
        {`salt ${salt}`}
      </Chip>
      <Label x={X1} y={266} size={10} anchor="end" className="fill-ink-faint">
        → leaf 0
      </Label>
      <Label x={X0} y={290} size={9.5} className="fill-ink-faint">
        The salt, 4 bytes per leaf from a fixed seed, stands in for the hiding mode's randomness.
      </Label>
    </g>
  );
}
