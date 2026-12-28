/**
 * The execution trace: one row per cell, four columns, and every constraint
 * checked on the rows it applies to. A wrong solution stops at the first
 * broken constraint: no valid trace, so no valid proof can exist.
 */

import type { ReactNode } from "react";
import { type CellPosition, type ConstraintKey, cellOf } from "../air.ts";
import { STARK_TITLES } from "../titles.ts";
import type { StarkTraceView } from "../types.ts";
import { MiniBoard } from "./board.tsx";
import { easeOut, n2, span } from "./geometry.ts";
import { Eyebrow, Label, STARK, StarkSvg, useNarrow, X0, X1 } from "./kit.tsx";
import { type StarkDrawingProps, type StarkStageStatus, shownProgress } from "./props.ts";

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
    const failed =
      props.frame.status === "failed"
        ? " The prover stops at the first constraint the solution breaks: this solution has no valid witness, so no valid proof can exist."
        : "";
    return `A table with one row per cell, ${n * n} rows, and four columns: the cell's value and running products for its row, column and box. Constraint marks beside each row show the rules checked there: value in range, equals the given, and each row, column and box holding every value once. Drawn, not computed.${failed}`;
  }
  const head = `A table of 16 rows, one per cell in reading order, with four columns: v, the cell's value, and z_row, z_col and z_box, running products of (γ − v) with γ fixed at ${t.permutation.gamma}. Beside each row, marks for the ${t.constraints.length} constraints that apply to it.`;
  if (t.firstFailure) {
    const c = t.constraints.find((k) => k.key === t.firstFailure?.constraint);
    const changed = props.run?.statement.changedCells ?? [];
    const where =
      changed.length > 0
        ? ` The wrong board changes ${changed.map((i) => `the cell at row ${cellOf(i).row + 1}, column ${cellOf(i).column + 1}`).join(" and ")}, marked on the board.`
        : "";
    return `${head}${where} The prover checks row by row and stops at trace row ${t.firstFailure.row}: "${c?.label}", ${c?.formula}, gives ${t.firstFailure.residual} instead of 0. This solution has no valid witness, so no valid proof can exist.`;
  }
  return `${head} All ${t.checks.length} checks hold: every value is in 1..4, every given is kept, and every row, column and box multiplies out to T = ${t.permutation.target}.`;
}

/** The regions a narrow drawing stacks: board, value table, constraint marks, foot. */
const BOARD_BOX = [16, 18, 200, 254] as const;
const TABLE_BOX = [128, 30, 276, TOP + 15 * PITCH + 8] as const;
const MARKS_BOX = [264, 30, 462, TOP + 15 * PITCH + 8] as const;
const FOOT_Y = TOP + 16 * PITCH;

interface TraceNodes {
  readonly board: ReactNode;
  readonly table: ReactNode;
  readonly marks: ReactNode;
  readonly foot: ReactNode;
  /** Height of the foot's region. */
  readonly footHeight: number;
  /** Bottom of the board's region. */
  readonly boardBottom: number;
}

export function TraceDrawing(props: StarkDrawingProps) {
  const { run, frame } = props;
  const p = shownProgress(props);
  const narrow = useNarrow();
  const t = run?.trace ?? null;
  const nodes = t
    ? computedTrace(t, p, narrow, run?.statement.changedCells ?? [])
    : schematicTrace(p, (props.live?.boxSide ?? 2) ** 2, narrow, frame.status);
  return (
    <StarkSvg
      stage="trace"
      status={frame.status}
      title={STARK_TITLES.trace}
      desc={describeTrace(props)}
      mode={t ? "computed" : "drawn"}
      height={312}
      panels={[
        {
          key: "board",
          box: [BOARD_BOX[0], BOARD_BOX[1], BOARD_BOX[2], nodes.boardBottom],
          node: nodes.board,
          maxScale: 1.4,
        },
        { key: "table", box: TABLE_BOX, node: nodes.table },
        { key: "marks", box: MARKS_BOX, node: nodes.marks },
        { key: "foot", box: [16, FOOT_Y, 342, FOOT_Y + nodes.footHeight], node: nodes.foot },
      ]}
    >
      {nodes.board}
      {nodes.table}
      {nodes.marks}
      {nodes.foot}
    </StarkSvg>
  );
}

/** The value columns' header: row, v and the running products. */
function TableHeader({ opacity }: { opacity: number }) {
  return (
    <g opacity={n2(opacity)}>
      {(
        [
          ["row", COL.row, "end"],
          ["v", COL.v, "middle"],
          ["row", COL.zRow, "middle"],
          ["col", COL.zColumn, "middle"],
          ["box", COL.zBox, "middle"],
        ] as const
      ).map(([w, x, a]) => (
        <Label key={x} x={x} y={TOP - 13} size={9.5} anchor={a} className="fill-ink-faint" mono>
          {w}
        </Label>
      ))}
      <Label x={COL.zColumn} y={TOP - 29} size={9} anchor="middle" className="fill-ink-faint">
        running products z
      </Label>
      <path
        d={`M${COL.zRow - 10} ${TOP - 24}H${COL.zBox + 10}`}
        strokeWidth={0.8}
        className="stroke-line-strong"
      />
    </g>
  );
}

/** The constraint marks' header: the rule, the caption and the five groups. */
function MarksHeader({ opacity, narrow }: { opacity: number; narrow: boolean }) {
  return (
    <g opacity={n2(opacity)}>
      {narrow ? null : (
        <path
          d={`M${RULE_X} ${TOP - 22}V${TOP + 15 * PITCH + 4}`}
          strokeWidth={0.8}
          className="stroke-line"
        />
      )}
      <Label x={X1 - 4} y={TOP - 29} size={9} anchor="end" className="fill-ink-faint">
        constraints checked on each row
      </Label>
      {GROUPS.map((g) => {
        const first = MARK_KEYS.indexOf(g.keys[0] as ConstraintKey);
        const last = first + g.keys.length - 1;
        const x = (markX(first) + markX(last)) / 2;
        return (
          <g key={g.label}>
            <Label x={x} y={TOP - 13} size={9} anchor="middle" className="fill-ink-faint">
              {g.label}
            </Label>
            {g.keys.length > 1 ? (
              <path
                d={`M${n2(markX(first) - 3)} ${TOP - 9}H${n2(markX(last) + 3)}`}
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

/** A row's index; the marks repeat it when they stack apart from the table. */
function RowIndex({
  x,
  y,
  index,
  opacity = 1,
}: {
  x: number;
  y: number;
  index: number;
  opacity?: number;
}) {
  return (
    <Label x={x} y={y} size={9.5} anchor="end" className="fill-ink-faint" mono opacity={opacity}>
      {String(index)}
    </Label>
  );
}

/** A highlighted row, across the table and the marks, or one of them when they stack. */
function RowWash({
  y,
  part,
  narrow,
  className,
}: {
  y: number;
  part: "table" | "marks";
  narrow: boolean;
  className: string;
}) {
  if (!narrow && part === "marks") return null;
  const x0 = part === "marks" ? RULE_X : COL.row - 18;
  const x1 = narrow && part === "table" ? RULE_X - 4 : X1 + 4;
  return <rect x={x0} y={y - 9} width={x1 - x0} height={PITCH} rx={3} className={className} />;
}

function computedTrace(
  t: StarkTraceView,
  p: number,
  narrow: boolean,
  changed: readonly number[],
): TraceNodes {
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
  const cellSize = 25;
  const showChanged = changed.length > 0 && span(p, 0, 0.12) > 0;

  const board = (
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
      {showChanged
        ? changed.map((i) => {
            // A corner flag on each cell the wrong board changes.
            const cx = X0 + (i % 4) * cellSize + cellSize;
            const cy = TOP - 14 + Math.floor(i / 4) * cellSize;
            return (
              <path
                key={i}
                d={`M${cx - 9} ${cy + 1}H${cx - 1}V${cy + 9}Z`}
                className="fill-danger"
              />
            );
          })
        : null}
      <g opacity={n2(span(p, 0, 0.12))}>
        {changed.length > 0 ? (
          <g>
            <path d={`M${X0} ${TOP + 90}h8v8Z`} className="fill-danger" />
            <Label x={X0 + 13} y={TOP + 98} size={9.5} className="fill-ink-faint">
              changed cell
            </Label>
          </g>
        ) : null}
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
          <Label key={line} x={X0} y={TOP + 146 + k * 12.5} size={9.5} className="fill-ink-faint">
            {line}
          </Label>
        ))}
      </g>
    </g>
  );

  const rowState = (index: number) => {
    const shown =
      index < rowsShown ? 1 : index === current && fill > index ? easeOut(fill - index) : 0;
    const notReached = fail !== null && index >= reached;
    const failing = stopped && fail?.row === index;
    const moving = index === current && fill > 0 && fill < reached;
    return { shown, notReached, failing, moving };
  };

  const table = (
    <g>
      <TableHeader opacity={span(p, 0, 0.06)} />
      {t.rows.map((r) => {
        const y = TOP + r.index * PITCH;
        const { shown, notReached, failing, moving } = rowState(r.index);
        return (
          <g key={r.index}>
            {failing ? (
              <RowWash y={y} part="table" narrow={narrow} className="fill-danger-soft" />
            ) : moving ? (
              <RowWash y={y} part="table" narrow={narrow} className={STARK.soft} />
            ) : null}
            <RowIndex x={COL.row} y={y} index={r.index} opacity={notReached ? 0.5 : 1} />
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
          </g>
        );
      })}
    </g>
  );

  const marks = (
    <g>
      <MarksHeader opacity={span(p, 0, 0.06)} narrow={narrow} />
      {t.rows.map((r) => {
        const y = TOP + r.index * PITCH;
        const { shown, notReached, failing, moving } = rowState(r.index);
        return (
          <g key={r.index}>
            {failing ? (
              <RowWash y={y} part="marks" narrow={narrow} className="fill-danger-soft" />
            ) : moving ? (
              <RowWash y={y} part="marks" narrow={narrow} className={STARK.soft} />
            ) : null}
            {narrow ? (
              <RowIndex x={RULE_X + 6} y={y} index={r.index} opacity={notReached ? 0.5 : 1} />
            ) : null}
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
    </g>
  );

  let foot: ReactNode;
  let footHeight = 36;
  if (stopped && fail && failInfo) {
    footHeight = narrow ? 54 : 36;
    foot = (
      <g>
        <Label x={X0} y={FOOT_Y + 14} size={11.5} className="fill-danger" weight="medium">
          {`Stops at trace row ${fail.row}: “${failInfo.label}” fails`}
        </Label>
        <Label x={X0} y={FOOT_Y + 30} size={10.5} className="fill-ink-muted" mono>
          {`${failInfo.formula} gives ${fail.residual}, not 0`}
        </Label>
        <Label
          x={narrow ? X0 : X1}
          y={FOOT_Y + (narrow ? 46 : 30)}
          size={10.5}
          anchor={narrow ? "start" : "end"}
          className="fill-danger"
        >
          no valid proof can exist
        </Label>
      </g>
    );
  } else {
    foot = (
      <Label
        x={X0}
        y={FOOT_Y + 22}
        size={10.5}
        className="fill-ink-faint"
        opacity={span(p, 0.1, 0.2)}
      >
        {`${Math.round((t.checks.length * Math.min(rowsShown, 16)) / 16)} of ${t.checks.length} checks hold${rowsShown >= 16 ? ": a valid trace" : ""}`}
      </Label>
    );
  }
  return { board, table, marks, foot, footHeight, boardBottom: BOARD_BOX[3] };
}

function schematicTrace(
  p: number,
  side: number,
  narrow: boolean,
  status: StarkStageStatus,
): TraceNodes {
  const cells = side * side;
  const visible = Math.min(16, cells);
  const elided = cells > 16;
  const fill = span(p, 0.05, 0.84) * visible;
  const failed = status === "failed";
  const rowIndex = (k: number) => (elided && k === visible - 1 ? cells - 1 : k);
  const gap = (k: number) => elided && k === visible - 2;

  const board = (
    <g>
      <Eyebrow x={X0} y={30}>
        {`Execution trace · ${cells} rows`}
      </Eyebrow>
      <MiniBoard x={X0} y={TOP - 14} size={100} side={side} dots />
      <Label x={X0} y={TOP + 112} size={10} className="fill-ink-faint">
        one row per cell
      </Label>
    </g>
  );

  const table = (
    <g>
      <TableHeader opacity={1} />
      {Array.from({ length: visible }, (_, k) => {
        const y = TOP + k * PITCH;
        if (gap(k)) {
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
          <g key={rowIndex(k)} opacity={n2(k < fill ? 1 : 0.3)}>
            <RowIndex x={COL.row} y={y} index={rowIndex(k)} />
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
          </g>
        );
      })}
    </g>
  );

  const marks = (
    <g>
      <MarksHeader opacity={1} narrow={narrow} />
      {Array.from({ length: visible }, (_, k) => {
        const y = TOP + k * PITCH;
        if (gap(k)) {
          return narrow ? (
            <Label
              key="gap"
              x={RULE_X + 6}
              y={y}
              size={11}
              anchor="end"
              className="fill-ink-faint"
              mono
            >
              ⋮
            </Label>
          ) : null;
        }
        return (
          <g key={rowIndex(k)} opacity={n2(k < fill ? 1 : 0.3)}>
            {narrow ? <RowIndex x={RULE_X + 6} y={y} index={rowIndex(k)} /> : null}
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
    </g>
  );

  const lines = failed
    ? narrow
      ? ["The prover stops at the first broken", "constraint: no valid proof can exist."]
      : ["The prover stops at the first constraint the solution breaks: no valid proof can exist."]
    : narrow
      ? ["The stub builds no trace: the rows and", "marks are drawn, not computed."]
      : ["The stub builds no trace: the rows and marks are drawn, not computed."];
  const foot = (
    <g>
      {lines.map((line, k) => (
        <Label
          key={line}
          x={X0}
          y={FOOT_Y + 22 + k * 15}
          size={10.5}
          className={failed ? "fill-danger" : "fill-ink-faint"}
        >
          {line}
        </Label>
      ))}
    </g>
  );
  return { board, table, marks, foot, footHeight: 22 + lines.length * 15, boardBottom: TOP + 120 };
}
