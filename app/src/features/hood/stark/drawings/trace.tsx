/**
 * The execution trace: one row per cell, four columns, and every constraint
 * checked on the rows it applies to. A wrong solution stops at the first
 * broken constraint: no valid trace, so no valid proof can exist.
 */

import { type CellPosition, type ConstraintKey, cellOf } from "../air.ts";
import { STARK_TITLES } from "../titles.ts";
import type { StarkTraceView } from "../types.ts";
import { MiniBoard } from "./board.tsx";
import { easeOut, n2, span } from "./geometry.ts";
import { Eyebrow, Label, STARK, StarkSvg, X0, X1 } from "./kit.tsx";
import { type StarkDrawingProps, shownProgress } from "./props.ts";

const GROUPS: readonly { label: string; keys: readonly ConstraintKey[] }[] = [
  { label: "range", keys: ["range"] },
  { label: "given", keys: ["given"] },
  { label: "row", keys: ["row-start", "row-step", "row-end"] },
  { label: "col", keys: ["column-start", "column-step", "column-end"] },
  { label: "box", keys: ["box-start", "box-step-right", "box-step-wrap", "box-end"] },
];
const MARK_KEYS: readonly ConstraintKey[] = GROUPS.flatMap((g) => g.keys);

const TOP = 64;
const PITCH = 13.4;
const COL = { row: 150, v: 170, zRow: 200, zColumn: 230, zBox: 260 } as const;
/** The rule between the trace columns and the constraint marks. */
const RULE_X = 278;
/** Centres of the twelve mark columns: range, given, then row, column and box groups. */
const MARK_XS: readonly number[] = [294, 320, 344, 354, 364, 380, 390, 400, 416, 426, 436, 446];
const markX = (k: number) => MARK_XS[k] ?? 0;

/** Cells of the unit a constraint checks, on the 4x4 board. */
function unitCells(
  unit: "cell" | "row" | "column" | "box",
  at: CellPosition,
  row: number,
): number[] {
  const all = Array.from({ length: 16 }, (_, i) => i);
  if (unit === "cell") return [row];
  if (unit === "row") return all.filter((i) => cellOf(i).row === at.row);
  if (unit === "column") return all.filter((i) => cellOf(i).column === at.column);
  return all.filter((i) => cellOf(i).box === at.box);
}

export function describeTrace(props: StarkDrawingProps): string {
  const t = props.run?.trace;
  if (!t) {
    const n = (props.live?.boxSide ?? 2) ** 2;
    return `A table with one row per cell, ${n * n} rows, and four columns: the cell's value and running products for its row, column and box. Constraint marks beside each row show the rules checked there: value in range, equals the given, and each row, column and box holding every value once. Drawn, not computed.`;
  }
  const head = `A table of 16 rows, one per cell in reading order, with four columns: v, the cell's value, and z_row, z_col and z_box, running products of (γ − v) with γ fixed at ${t.permutation.gamma}. Beside each row, marks for the ${t.constraints.length} constraints that apply to it.`;
  if (t.firstFailure) {
    const c = t.constraints.find((k) => k.key === t.firstFailure?.constraint);
    return `${head} The prover checks row by row and stops at trace row ${t.firstFailure.row}: "${c?.label}", ${c?.formula}, gives ${t.firstFailure.residual} instead of 0. A wrong solution has no valid trace, so no valid proof can exist.`;
  }
  return `${head} All ${t.checks.length} checks hold: every value is in 1..4, every given is kept, and every row, column and box multiplies out to T = ${t.permutation.target}.`;
}

export function TraceDrawing(props: StarkDrawingProps) {
  const { run, frame } = props;
  const p = shownProgress(props);
  const t = run?.trace ?? null;
  return (
    <StarkSvg
      stage="trace"
      status={frame.status}
      title={STARK_TITLES.trace}
      desc={describeTrace(props)}
      mode={t ? "computed" : "drawn"}
      height={312}
    >
      {t ? (
        <ComputedTrace t={t} p={p} />
      ) : (
        <SchematicTrace p={p} side={(props.live?.boxSide ?? 2) ** 2} />
      )}
    </StarkSvg>
  );
}

function Header({ opacity }: { opacity: number }) {
  return (
    <g opacity={n2(opacity)}>
      <path
        d={`M${RULE_X} ${TOP - 20}V${TOP + 15 * PITCH + 4}`}
        strokeWidth={0.8}
        className="stroke-line"
      />
      <Label x={X1 - 4} y={TOP - 26} size={9} anchor="end" className="fill-ink-faint">
        constraints checked on each row
      </Label>
      {(
        [
          ["row", COL.row, "end"],
          ["v", COL.v, "middle"],
          ["row", COL.zRow, "middle"],
          ["col", COL.zColumn, "middle"],
          ["box", COL.zBox, "middle"],
        ] as const
      ).map(([w, x, a]) => (
        <Label key={x} x={x} y={TOP - 10} size={9.5} anchor={a} className="fill-ink-faint" mono>
          {w}
        </Label>
      ))}
      <Label x={COL.zColumn} y={TOP - 26} size={9} anchor="middle" className="fill-ink-faint">
        running products z
      </Label>
      <path
        d={`M${COL.zRow - 10} ${TOP - 21}H${COL.zBox + 10}`}
        strokeWidth={0.8}
        className="stroke-line-strong"
      />
      {GROUPS.map((g) => {
        const first = MARK_KEYS.indexOf(g.keys[0] as ConstraintKey);
        const last = first + g.keys.length - 1;
        const x = (markX(first) + markX(last)) / 2;
        return (
          <g key={g.label}>
            <Label x={x} y={TOP - 10} size={9} anchor="middle" className="fill-ink-faint">
              {g.label}
            </Label>
            {g.keys.length > 1 ? (
              <path
                d={`M${n2(markX(first) - 3)} ${TOP - 6}H${n2(markX(last) + 3)}`}
                strokeWidth={0.8}
                className="stroke-line-strong"
              />
            ) : null}
          </g>
        );
      })}
    </g>
  );
}

function ComputedTrace({ t, p }: { t: StarkTraceView; p: number }) {
  const fail = t.firstFailure;
  const reached = fail ? fail.row + 1 : 16;
  const fill = span(p, 0.05, 0.84) * reached;
  const rowsShown = Math.min(reached, Math.floor(fill + 1e-9));
  const current = Math.min(reached - 1, Math.floor(fill));
  const stopped = fail !== null && fill >= reached - 0.25;
  const checked = new Map<string, boolean>();
  for (const c of t.checks) checked.set(`${c.row}:${c.constraint}`, c.ok);
  const failInfo = fail ? t.constraints.find((c) => c.key === fail.constraint) : null;
  const wash = new Map<number, string>();
  const ring = new Map<number, string>();
  if (stopped && fail && failInfo) {
    for (const i of unitCells(failInfo.unit, cellOf(fail.row), fail.row))
      wash.set(i, "fill-danger-soft");
    ring.set(fail.row, "stroke-danger");
  } else if (fill > 0 && fill < 16) {
    ring.set(current, STARK.stroke);
  }
  const v = t.columns.find((c) => c.key === "v")?.values ?? [];
  return (
    <g>
      <Eyebrow x={X0} y={30}>
        Execution trace · 16 rows
      </Eyebrow>
      <MiniBoard
        x={X0}
        y={TOP - 14}
        size={100}
        side={4}
        cells={v}
        givens={t.rows.map((r) => r.given)}
        valueClass={STARK.fill}
        wash={wash}
        ring={ring}
        reveal={(i) => (i < rowsShown || (i === current && fill > i) ? 1 : 0.18)}
      />
      <g opacity={n2(span(p, 0, 0.12))}>
        <Label x={X0} y={TOP + 112} size={10} className="fill-ink-muted" mono>
          {`γ = ${t.permutation.gamma}, fixed`}
        </Label>
        <Label x={X0} y={TOP + 127} size={10} className="fill-ink-muted" mono>
          {`T = ∏(γ−k) = ${t.permutation.target}`}
        </Label>
        {[
          "z multiplies (γ − v)",
          "along each unit and",
          "ends at T only if the",
          "unit holds 1..4",
        ].map((line, k) => (
          <Label key={line} x={X0} y={TOP + 146 + k * 12} size={9.5} className="fill-ink-faint">
            {line}
          </Label>
        ))}
      </g>
      <Header opacity={span(p, 0, 0.06)} />
      {t.rows.map((r) => {
        const y = TOP + r.index * PITCH;
        const shown =
          r.index < rowsShown
            ? 1
            : r.index === current && fill > r.index
              ? easeOut(fill - r.index)
              : 0;
        const notReached = fail !== null && r.index >= reached;
        const failing = stopped && fail?.row === r.index;
        return (
          <g key={r.index}>
            {failing ? (
              <rect
                x={COL.row - 18}
                y={y - 9}
                width={X1 - COL.row + 22}
                height={PITCH}
                rx={3}
                className="fill-danger-soft"
              />
            ) : r.index === current && fill > 0 && fill < reached ? (
              <rect
                x={COL.row - 18}
                y={y - 9}
                width={X1 - COL.row + 22}
                height={PITCH}
                rx={3}
                className={STARK.soft}
              />
            ) : null}
            <Label
              x={COL.row}
              y={y}
              size={9.5}
              anchor="end"
              className="fill-ink-faint"
              mono
              opacity={notReached ? 0.5 : 1}
            >
              {String(r.index)}
            </Label>
            {notReached ? (
              <path
                d={`M${COL.v - 8} ${y - 3}H${COL.zBox + 14}`}
                strokeWidth={0.8}
                strokeDasharray="2 3"
                className="stroke-line-strong"
              />
            ) : (
              <g opacity={shown < 1 ? n2(shown) : undefined}>
                <Label
                  x={COL.v}
                  y={y}
                  size={10}
                  anchor="middle"
                  mono
                  className={r.given ? "fill-ink" : STARK.fill}
                  weight={r.given ? "medium" : undefined}
                >
                  {String(r.values.v)}
                </Label>
                <Label x={COL.zRow} y={y} size={10} anchor="middle" mono className="fill-ink-muted">
                  {String(r.values.zRow)}
                </Label>
                <Label
                  x={COL.zColumn}
                  y={y}
                  size={10}
                  anchor="middle"
                  mono
                  className="fill-ink-muted"
                >
                  {String(r.values.zColumn)}
                </Label>
                <Label x={COL.zBox} y={y} size={10} anchor="middle" mono className="fill-ink-muted">
                  {String(r.values.zBox)}
                </Label>
              </g>
            )}
            {MARK_KEYS.map((key, k) => {
              if (!r.constraints.includes(key)) return null;
              const ok = checked.get(`${r.index}:${key}`);
              const lit = ok !== undefined && shown >= 1;
              const cx = markX(k);
              if (lit && ok === false) {
                return (
                  <g key={key}>
                    <circle cx={n2(cx)} cy={y - 3.5} r={5.5} className="fill-danger" />
                    <circle
                      cx={n2(cx)}
                      cy={y - 3.5}
                      r={8.5}
                      fill="none"
                      strokeWidth={1}
                      className="stroke-danger"
                    />
                  </g>
                );
              }
              return (
                <circle
                  key={key}
                  cx={n2(cx)}
                  cy={y - 3.5}
                  r={lit ? 3 : 2.4}
                  strokeWidth={0.9}
                  strokeDasharray={notReached ? "1.5 1.5" : undefined}
                  className={lit ? STARK.fill : "fill-none stroke-line-strong"}
                />
              );
            })}
          </g>
        );
      })}
      {stopped && fail && failInfo ? (
        <g>
          <Label
            x={X0}
            y={TOP + 16 * PITCH + 14}
            size={11.5}
            className="fill-danger"
            weight="medium"
          >
            {`Stops at trace row ${fail.row}: “${failInfo.label}” fails`}
          </Label>
          <Label x={X0} y={TOP + 16 * PITCH + 30} size={10.5} className="fill-ink-muted" mono>
            {`${failInfo.formula} gives ${fail.residual}, not 0`}
          </Label>
          <Label x={X1} y={TOP + 16 * PITCH + 30} size={10.5} anchor="end" className="fill-danger">
            no valid proof can exist
          </Label>
        </g>
      ) : (
        <Label
          x={X0}
          y={TOP + 16 * PITCH + 22}
          size={10.5}
          className="fill-ink-faint"
          opacity={span(p, 0.1, 0.2)}
        >
          {`${Math.round((t.checks.length * Math.min(rowsShown, 16)) / 16)} of ${t.checks.length} checks hold${rowsShown >= 16 ? ": a valid trace" : ""}`}
        </Label>
      )}
    </g>
  );
}

function SchematicTrace({ p, side }: { p: number; side: number }) {
  const cells = side * side;
  const visible = Math.min(16, cells);
  const elided = cells > 16;
  const fill = span(p, 0.05, 0.84) * visible;
  return (
    <g>
      <Eyebrow x={X0} y={30}>
        {`Execution trace · ${cells} rows`}
      </Eyebrow>
      <MiniBoard x={X0} y={TOP - 14} size={100} side={side} dots />
      <Label x={X0} y={TOP + 112} size={10} className="fill-ink-faint">
        one row per cell
      </Label>
      <Header opacity={1} />
      {Array.from({ length: visible }, (_, k) => {
        const index = elided && k === visible - 1 ? cells - 1 : k;
        const y = TOP + k * PITCH;
        const shown = k < fill ? 1 : 0.3;
        if (elided && k === visible - 2) {
          return (
            <Label
              key="gap"
              x={COL.zRow}
              y={y}
              size={11}
              anchor="middle"
              className="fill-ink-faint"
              mono
            >
              ⋮
            </Label>
          );
        }
        return (
          <g key={index} opacity={n2(shown)}>
            <Label x={COL.row} y={y} size={9.5} anchor="end" className="fill-ink-faint" mono>
              {String(index)}
            </Label>
            {[COL.v, COL.zRow, COL.zColumn, COL.zBox].map((x) => (
              <rect
                key={x}
                x={x - 9}
                y={y - 7}
                width={18}
                height={6}
                rx={3}
                className="fill-line"
              />
            ))}
            {MARK_KEYS.map((key, j) => (
              <circle
                key={key}
                cx={n2(markX(j))}
                cy={y - 3.5}
                r={2.4}
                strokeWidth={0.9}
                className={k < fill ? STARK.fill : "fill-none stroke-line-strong"}
              />
            ))}
          </g>
        );
      })}
      <Label x={X0} y={TOP + 16 * PITCH + 22} size={10.5} className="fill-ink-faint">
        The stub builds no trace: the rows and marks are drawn, not computed.
      </Label>
    </g>
  );
}
