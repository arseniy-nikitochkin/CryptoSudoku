/**
 * The execution trace: one row per cell, four columns, and every constraint
 * checked on the rows it applies to. A wrong solution stops at the first
 * broken constraint: no valid trace, so no valid proof can exist.
 */

import type { ReactNode } from "react";
import { type HoodHint, Part } from "../../draw/hints.tsx";
import { type CellPosition, type ConstraintKey, cellOf } from "../air.ts";
import { STARK_TITLES } from "../titles.ts";
import type { StarkTraceView } from "../types.ts";
import { MiniBoard } from "./board.tsx";
import { easeOut, n2, span } from "./geometry.ts";
import {
  Eyebrow,
  Label,
  Para,
  STARK,
  StarkSvg,
  textWidth,
  useNarrow,
  useText,
  wrapText,
  X0,
  X1,
} from "./kit.tsx";
import { type StarkDrawingProps, type StarkStageStatus, shownProgress } from "./props.ts";

const GROUPS: readonly { label: string; keys: readonly ConstraintKey[] }[] = [
  { label: "Range", keys: ["range"] },
  { label: "Given", keys: ["given"] },
  { label: "Row", keys: ["row-start", "row-step", "row-end"] },
  { label: "Col", keys: ["column-start", "column-step", "column-end"] },
  { label: "Box", keys: ["box-start", "box-step-right", "box-step-wrap", "box-end"] },
];
const MARK_KEYS: readonly ConstraintKey[] = GROUPS.flatMap((g) => g.keys);

/** The tag of a constraint's marks: its group's, so a group's hint brings its marks forward. */
const markTag = (key: ConstraintKey) =>
  `marks-${(GROUPS.find((g) => g.keys.includes(key))?.label ?? "").toLowerCase()}`;

/**
 * The trace's hints: the board, the columns, γ and T, the constraint marks by
 * group, and how the checks ended. `side` is the board's: the lab's 4, or a
 * live board's, whose values are drawn, not computed.
 */
function traceHints(t: StarkTraceView | null, side: number, failed: boolean): HoodHint[] {
  const lab = t !== null;
  const fail = t?.firstFailure ?? null;
  const info = fail ? t?.constraints.find((c) => c.key === fail.constraint) : null;
  const group = (label: string, name: string, text: string): HoodHint => ({
    id: `group-${label.toLowerCase()}`,
    name,
    text,
    links: [`marks-${label.toLowerCase()}`],
  });
  return [
    {
      id: "board",
      name: "The board, as the trace",
      text: lab
        ? "Trace row i holds cell i, reading the board left to right and top to bottom. So the solution's values run down column v."
        : "One trace row per cell, in reading order. The stub builds no trace, so the rows are drawn, not computed.",
      links: ["col-v"],
    },
    ...(lab && (t?.rows.length ?? 0) > 0 && failed
      ? [
          {
            id: "changed",
            name: "Changed cells",
            text: "The cells where this wrong board differs from the sample's solution.",
          },
        ]
      : []),
    ...(lab
      ? [
          {
            id: "gamma",
            name: "γ and T",
            text: "For each row, column and box, the product of (γ − v) over its cells must equal T, the product for the values 1 to 4. A real STARK draws γ from the transcript.",
            links: ["col-z"],
          },
        ]
      : []),
    {
      id: "col-v",
      name: "Column v",
      text: "Each cell's value, one row per cell. This is the private solution written down the trace.",
      links: ["board"],
    },
    {
      id: "col-z",
      name: "Running products z",
      text: lab
        ? "For the cell's row, column and box: the product of (γ − v) over the cells that came before it, starting at 1."
        : "Running products for the cell's row, column and box. They show that each of them holds every value once.",
      links: lab ? ["gamma"] : [],
    },
    {
      id: "marks",
      name: "Constraint marks",
      text: "One dot for each rule that applies on the row. It fills in once the browser has checked that the rule holds there.",
    },
    group(
      "Range",
      "Value in range",
      lab
        ? "Each value must be 1 to 4. The product (v−1)(v−2)(v−3)(v−4) is zero only for those values."
        : `Each value must be 1 to ${side}. A product of (v − k) terms is zero only for those values.`,
    ),
    group(
      "Given",
      "Equals the given",
      "On the rows of the puzzle's given cells, v must equal the given. So the solution keeps every given.",
    ),
    group(
      "Row",
      "Row products",
      lab
        ? "The product starts at 1, takes one factor (γ − v) per cell going right, and must reach T at the end of the row."
        : "A running product along each row. It ends at the right value only if the row holds every value once.",
    ),
    group(
      "Col",
      "Column products",
      lab
        ? "The product starts at 1, steps down four trace rows at a time, and must reach T at the end of the column."
        : "A running product down each column. It ends at the right value only if the column holds every value once.",
    ),
    group(
      "Box",
      "Box products",
      lab
        ? "The product steps through the box's cells, right and then down a row, and must reach T at the end of the box."
        : "A running product through each box. It ends at the right value only if the box holds every value once.",
    ),
    ...(fail && info
      ? [
          {
            id: "failure",
            name: `Stops at trace row ${fail.row}`,
            text: `The rule “${info.label}” fails here: ${info.formula} gives ${fail.residual}, not 0, with toy parameters. So no valid trace exists, and no proof.`,
            links: ["fail-row", "fail-mark", "fail-cells"],
          },
          {
            id: "unreached",
            name: "Rows not checked",
            text: "The browser stops at the first broken rule, so it never reaches these rows.",
          },
        ]
      : lab
        ? [
            {
              id: "checks",
              name: "Checks",
              text: "Every rule, on every row it applies to. Once they all hold, the trace is valid and the browser goes on.",
              links: ["marks"],
            },
          ]
        : failed
          ? [
              {
                id: "failure",
                name: "No valid trace",
                text: "A wrong solution breaks some rule, so no valid trace exists and no valid proof can be made.",
              },
            ]
          : []),
  ];
}

const TOP = 64;
const PITCH = 13.4;
const COL = { row: 150, v: 170, zRow: 200, zColumn: 230, zBox: 260 } as const;
/** The rule between the trace columns and the constraint marks. */
const RULE_X = 278;
/** Distance between the marks of one group, as drawn full size. */
const MARK_STEP = 10;

/** The sizes the trace's text renders at, measured once by the drawing. */
interface TraceSizes {
  /** The eyebrow. */
  readonly eyebrow: number;
  /** Captions over the columns and the marks' group labels. */
  readonly caption: number;
  /** Column headers and row indexes. */
  readonly head: number;
  readonly foot: number;
  readonly note: number;
}

/**
 * Centres of the twelve mark columns (range, given, then the row, column and
 * box groups), laid out from the group labels' widths at the size they render,
 * so that no two labels meet. Narrow, the row index takes the first place.
 */
function markLayout(sizes: TraceSizes, narrow: boolean): number[] {
  const start = narrow ? RULE_X + 10 : RULE_X + 8;
  const avail = X1 - start;
  const groups = (step: number) =>
    GROUPS.map((g) => {
      const span = (g.keys.length - 1) * step;
      return { span, width: Math.max(span + 6, textWidth(g.label, sizes.caption)) };
    });
  let step = MARK_STEP;
  let laid = groups(step);
  const sum = () => laid.reduce((a, g) => a + g.width, 0);
  if (sum() + 4 * 2 > avail) {
    step = 8;
    laid = groups(step);
  }
  const gap = Math.max(2, Math.min(10, (avail - sum()) / (GROUPS.length - 1)));
  const xs: number[] = [];
  let x = start;
  for (const g of laid) {
    const first = x + g.width / 2 - g.span / 2;
    for (let k = 0; k * step <= g.span; k++) xs.push(first + k * step);
    x += g.width + gap;
  }
  return xs;
}

/** The marks' caption: the longest wording that fits between `left` and the right margin. */
function marksCaption(size: number, left: number): string {
  const words = ["Constraints checked on each row", "Constraints on each row", "Checks per row"];
  return words.find((w) => X1 - 4 - textWidth(w, size) >= left) ?? (words[2] as string);
}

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

/** What the drawing measured, for the parts it builds. */
interface TraceLayout {
  readonly sizes: TraceSizes;
  readonly xs: readonly number[];
  readonly eyebrow: string;
  readonly eyebrowY: number;
}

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
  const sizes: TraceSizes = {
    eyebrow: useText(9.5),
    caption: useText(9),
    head: useText(9.5),
    foot: useText(10.5),
    note: useText(9.5),
  };
  const cells = t ? 16 : ((props.live?.boxSide ?? 2) ** 2) ** 2;
  const eyebrow = `Execution trace · ${cells} rows`;
  // Wide, the eyebrow shares its band with the captions over the columns; when the
  // two meet at the size they render, the eyebrow rises clear of the captions.
  const eyebrowRight = X0 + textWidth(eyebrow, sizes.eyebrow, { upper: true, tracking: 0.08 }) + 8;
  const captionLeft = COL.zColumn - textWidth("Running products z", sizes.caption) / 2;
  const eyebrowY =
    !narrow && eyebrowRight > captionLeft
      ? Math.min(30, TOP - 29 - 0.75 * sizes.caption - 0.25 * sizes.eyebrow - 3)
      : 30;
  const layout = { sizes, xs: markLayout(sizes, narrow), eyebrow, eyebrowY };
  const nodes = t
    ? computedTrace(t, p, narrow, run?.statement.changedCells ?? [], layout)
    : schematicTrace(p, (props.live?.boxSide ?? 2) ** 2, narrow, frame.status, layout);
  return (
    <StarkSvg
      stage="trace"
      status={frame.status}
      title={STARK_TITLES.trace}
      desc={describeTrace(props)}
      mode={t ? "computed" : "drawn"}
      hints={traceHints(
        t,
        (props.live?.boxSide ?? 2) ** 2,
        t ? t.firstFailure !== null : frame.status === "failed",
      )}
      height={Math.ceil(Math.max(312, FOOT_Y + nodes.footHeight + 6))}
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
  const shown = opacity > 0;
  return (
    <g opacity={n2(opacity)}>
      <Part>
        <Label x={COL.row} y={TOP - 13} size={9.5} anchor="end" className="fill-ink-faint" mono>
          Row
        </Label>
      </Part>
      <Part hint="col-v" shown={shown} hit={{ x: COL.v - 9, y: TOP - 24, width: 18, height: 16 }}>
        <Label x={COL.v} y={TOP - 13} size={9.5} anchor="middle" className="fill-ink-faint" mono>
          v
        </Label>
      </Part>
      <Part
        hint="col-z"
        shown={shown}
        hit={{ x: COL.zRow - 12, y: TOP - 40, width: COL.zBox - COL.zRow + 24, height: 32 }}
      >
        {(
          [
            ["Row", COL.zRow],
            ["Col", COL.zColumn],
            ["Box", COL.zBox],
          ] as const
        ).map(([w, x]) => (
          <Label
            key={x}
            x={x}
            y={TOP - 13}
            size={9.5}
            anchor="middle"
            className="fill-ink-faint"
            mono
          >
            {w}
          </Label>
        ))}
        <Label x={COL.zColumn} y={TOP - 29} size={9} anchor="middle" className="fill-ink-faint">
          Running products z
        </Label>
        <path
          d={`M${COL.zRow - 10} ${TOP - 24}H${COL.zBox + 10}`}
          strokeWidth={0.8}
          className="stroke-line-strong"
        />
      </Part>
    </g>
  );
}

/** The constraint marks' header: the rule, the caption and the five groups. */
function MarksHeader({
  opacity,
  narrow,
  xs,
  sizes,
}: {
  opacity: number;
  narrow: boolean;
  xs: readonly number[];
  sizes: TraceSizes;
}) {
  const markX = (k: number) => xs[k] ?? 0;
  const left = narrow
    ? RULE_X - 10
    : COL.zColumn + textWidth("Running products z", sizes.caption) / 2 + 10;
  const shown = opacity > 0;
  const caption = marksCaption(sizes.caption, left);
  const captionW = textWidth(caption, sizes.caption);
  return (
    <g opacity={n2(opacity)}>
      {narrow ? null : (
        <Part tags={["marks"]}>
          <path
            d={`M${RULE_X} ${TOP - 22}V${TOP + 15 * PITCH + 4}`}
            strokeWidth={0.8}
            className="stroke-line"
          />
        </Part>
      )}
      <Part
        hint="marks"
        shown={shown}
        hit={{
          x: X1 - 4 - captionW,
          y: TOP - 29 - sizes.caption,
          width: captionW,
          height: sizes.caption + 4,
        }}
      >
        <Label x={X1 - 4} y={TOP - 29} size={9} anchor="end" className="fill-ink-faint">
          {caption}
        </Label>
      </Part>
      {GROUPS.map((g) => {
        const first = MARK_KEYS.indexOf(g.keys[0] as ConstraintKey);
        const last = first + g.keys.length - 1;
        const x = (markX(first) + markX(last)) / 2;
        const w = Math.max(markX(last) - markX(first) + 8, textWidth(g.label, sizes.caption) + 4);
        return (
          <Part
            key={g.label}
            hint={`group-${g.label.toLowerCase()}`}
            shown={shown}
            hit={{ x: x - w / 2, y: TOP - 13 - sizes.caption, width: w, height: sizes.caption + 7 }}
          >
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
          </Part>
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
    <Part>
      <Label x={x} y={y} size={9.5} anchor="end" className="fill-ink-faint" mono opacity={opacity}>
        {String(index)}
      </Label>
    </Part>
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
  return (
    <Part tags={className === "fill-danger-soft" ? ["fail-row"] : []}>
      <rect x={x0} y={y - 9} width={x1 - x0} height={PITCH} rx={3} className={className} />
    </Part>
  );
}

function computedTrace(
  t: StarkTraceView,
  p: number,
  narrow: boolean,
  changed: readonly number[],
  layout: TraceLayout,
): TraceNodes {
  const { sizes, xs } = layout;
  const markX = (k: number) => xs[k] ?? 0;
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
      <Eyebrow x={X0} y={layout.eyebrowY}>
        {layout.eyebrow}
      </Eyebrow>
      <Part hint="board" tags={stopped ? ["fail-cells"] : []}>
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
      </Part>
      <Part hint="changed" shown={showChanged}>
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
      </Part>
      <g opacity={n2(span(p, 0, 0.12))}>
        {changed.length > 0 ? (
          <Part hint="changed" shown={span(p, 0, 0.12) > 0}>
            <path d={`M${X0} ${TOP + 90}h8v8Z`} className="fill-danger" />
            <Label x={X0 + 13} y={TOP + 98} size={9.5} className="fill-ink-faint">
              Changed cell
            </Label>
          </Part>
        ) : null}
        <Part hint="gamma" shown={span(p, 0, 0.12) > 0}>
          <Label x={X0} y={TOP + 112} size={10} className="fill-ink-muted" mono>
            {`γ = ${t.permutation.gamma}, fixed`}
          </Label>
          <Label x={X0} y={TOP + 127} size={10} className="fill-ink-muted" mono>
            {`T = ∏(γ−k) = ${t.permutation.target}`}
          </Label>
          <Para x={X0} y={TOP + 146} width={COL.row - 18 - X0 - 6} size={9.5} lineHeight={1.25}>
            z multiplies (γ−v) over a row, column or box. It ends at T only for 1, 2, 3, 4
          </Para>
        </Part>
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
              <Part
                hint="unreached"
                hit={{ x: COL.v - 8, y: y - 9, width: COL.zBox + 22 - COL.v, height: PITCH }}
              >
                <path
                  d={`M${COL.v - 8} ${y - 3}H${COL.zBox + 14}`}
                  strokeWidth={0.8}
                  strokeDasharray="2 3"
                  className="stroke-line-strong"
                />
              </Part>
            ) : (
              <g opacity={shown < 1 ? n2(shown) : undefined}>
                <Part tags={failing ? ["col-v", "fail-row"] : ["col-v"]}>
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
                </Part>
                <Part tags={failing ? ["col-z", "fail-row"] : ["col-z"]}>
                  <Label
                    x={COL.zRow}
                    y={y}
                    size={10}
                    anchor="middle"
                    mono
                    className="fill-ink-muted"
                  >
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
                  <Label
                    x={COL.zBox}
                    y={y}
                    size={10}
                    anchor="middle"
                    mono
                    className="fill-ink-muted"
                  >
                    {String(r.values.zBox)}
                  </Label>
                </Part>
              </g>
            )}
          </g>
        );
      })}
    </g>
  );

  const marks = (
    <g>
      <MarksHeader opacity={span(p, 0, 0.06)} narrow={narrow} xs={xs} sizes={sizes} />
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
                  <Part key={key} hint="failure" tags={[markTag(key), "fail-mark"]}>
                    <circle cx={n2(cx)} cy={y - 3.5} r={5.5} className="fill-danger" />
                    <circle
                      cx={n2(cx)}
                      cy={y - 3.5}
                      r={8.5}
                      fill="none"
                      strokeWidth={1}
                      className="stroke-danger"
                    />
                  </Part>
                );
              }
              return (
                <Part key={key} tags={[markTag(key), "marks"]}>
                  <circle
                    cx={n2(cx)}
                    cy={y - 3.5}
                    r={lit ? 3 : 2.4}
                    strokeWidth={0.9}
                    strokeDasharray={notReached ? "1.5 1.5" : undefined}
                    className={lit ? STARK.fill : "fill-none stroke-line-strong"}
                  />
                </Part>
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
    const formula = `${failInfo.formula} gives ${fail.residual}, not 0`;
    const beside =
      !narrow &&
      X0 + textWidth(formula, sizes.foot, { mono: true }) + 16 <=
        X1 - textWidth("No valid proof can exist", sizes.foot);
    footHeight = beside ? 36 : 20 + 2 * sizes.foot * 1.5;
    foot = (
      <Part hint="failure">
        <Label x={X0} y={FOOT_Y + 14} size={11.5} className="fill-danger" weight="medium">
          {`Stops at trace row ${fail.row}: “${failInfo.label}” fails`}
        </Label>
        <Label x={X0} y={FOOT_Y + 30} size={10.5} className="fill-ink-muted" mono>
          {formula}
        </Label>
        <Label
          x={beside ? X1 : X0}
          y={beside ? FOOT_Y + 30 : FOOT_Y + 30 + sizes.foot * 1.5}
          size={10.5}
          anchor={beside ? "end" : "start"}
          className="fill-danger"
        >
          No valid proof can exist
        </Label>
      </Part>
    );
  } else {
    foot = (
      <Part hint="checks" shown={span(p, 0.1, 0.2) > 0}>
        <Label
          x={X0}
          y={FOOT_Y + 22}
          size={10.5}
          className="fill-ink-faint"
          opacity={span(p, 0.1, 0.2)}
        >
          {`${Math.round((t.checks.length * Math.min(rowsShown, 16)) / 16)} of ${t.checks.length} checks hold${rowsShown >= 16 ? ": a valid trace" : ""}`}
        </Label>
      </Part>
    );
  }
  return { board, table, marks, foot, footHeight, boardBottom: BOARD_BOX[3] };
}

function schematicTrace(
  p: number,
  side: number,
  narrow: boolean,
  status: StarkStageStatus,
  layout: TraceLayout,
): TraceNodes {
  const { sizes, xs } = layout;
  const markX = (k: number) => xs[k] ?? 0;
  const cells = side * side;
  const visible = Math.min(16, cells);
  const elided = cells > 16;
  const fill = span(p, 0.05, 0.84) * visible;
  const failed = status === "failed";
  const rowIndex = (k: number) => (elided && k === visible - 1 ? cells - 1 : k);
  const gap = (k: number) => elided && k === visible - 2;

  const board = (
    <g>
      <Eyebrow x={X0} y={layout.eyebrowY}>
        {layout.eyebrow}
      </Eyebrow>
      <Part hint="board">
        <MiniBoard x={X0} y={TOP - 14} size={100} side={side} dots />
        <Label x={X0} y={TOP + 112} size={10} className="fill-ink-faint">
          One row per cell
        </Label>
      </Part>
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
              <Part key={x} tags={[x === COL.v ? "col-v" : "col-z"]}>
                <rect x={x - 9} y={y - 7} width={18} height={6} rx={3} className="fill-line" />
              </Part>
            ))}
          </g>
        );
      })}
    </g>
  );

  const marks = (
    <g>
      <MarksHeader opacity={1} narrow={narrow} xs={xs} sizes={sizes} />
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
              <Part key={key} tags={[markTag(key), "marks"]}>
                <circle
                  cx={n2(markX(j))}
                  cy={y - 3.5}
                  r={2.4}
                  strokeWidth={0.9}
                  className={k < fill ? STARK.fill : "fill-none stroke-line-strong"}
                />
              </Part>
            ))}
          </g>
        );
      })}
    </g>
  );

  const lines = wrapText(
    failed
      ? "The browser stops at the first constraint the solution breaks: no valid proof can exist."
      : "The stub builds no trace: the rows and marks are drawn, not computed.",
    sizes.foot,
    (narrow ? 342 : X1) - X0,
  );
  const foot = (
    <Part hint={failed ? "failure" : undefined}>
      {lines.map((line, k) => (
        <Label
          key={line}
          x={X0}
          y={FOOT_Y + 22 + k * sizes.foot * 1.4}
          size={10.5}
          className={failed ? "fill-danger" : "fill-ink-faint"}
        >
          {line}
        </Label>
      ))}
    </Part>
  );
  return {
    board,
    table,
    marks,
    foot,
    footHeight: 22 + lines.length * sizes.foot * 1.4,
    boardBottom: TOP + 120,
  };
}
