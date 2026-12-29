/**
 * The Groth16 track's drawings (spec 8, "Under the hood"). Each is a pure
 * function of its frame's progress, so the lab can pause, step and jump, and
 * the server and the browser draw the same frame. Values from the toy
 * computation are drawn as they are; curve points and pairings are drawn,
 * not computed, from seeded values.
 */

import {
  bezier,
  bezierPath,
  easeInOut,
  easeOut,
  lerp,
  linePath,
  n2,
  type Pt,
  polar,
  scale,
  smoothPath,
  span,
  stagger,
  wire,
} from "../../draw/geometry.ts";
import { Part } from "../../draw/hints.tsx";
import { textWidth } from "../../draw/measure.ts";
import {
  Board,
  CheckMark,
  Chip,
  DrawPath,
  Eyebrow,
  HoodSvg,
  Label,
  shortHex,
  TONE,
  useHoodView,
  useTextSize,
  VIEW_W,
} from "../../draw/svg.tsx";
import type { DrawingProps } from "../../model.ts";
import { evaluate, type Groth16Data, hex, type WitnessGroup } from "./math.ts";
import {
  constraintsHints,
  describe,
  pairingHints,
  polynomialsHints,
  proofHints,
  vkxHints,
  WITNESS_HINT,
  witnessHints,
} from "./words.ts";

type G = DrawingProps<Groth16Data>;

/** A box around an eyebrow's text, for pointing at it: its letters are small and thin. */
function eyebrowHit(
  x: number,
  y: number,
  text: string,
  size: number,
): { x: number; y: number; width: number; height: number } {
  const width = text.length * 0.08 * size + textWidth(text.toUpperCase(), size);
  return { x: x - 2, y: y - size - 2, width: width + 4, height: size + 6 };
}

/** A wide, unseen stroke along a thin line, so the line is easy to point at. */
function HitLine({ d }: { d: string }) {
  return <path d={d} fill="none" stroke="transparent" strokeWidth={10} strokeLinecap="round" />;
}

// ---------------------------------------------------------------- witness

const COLS = 9;
const SLOT = 20;
const PITCH = 23;
const GRID_X = 250;
const GRID_Y = 34;

function slotXY(index: number): Pt {
  return [GRID_X + (index % COLS) * PITCH, GRID_Y + Math.floor(index / COLS) * PITCH];
}

const SLOT_BOX: Readonly<Record<WitnessGroup, string>> = {
  one: "fill-ink stroke-ink",
  public: "fill-surface stroke-ink-faint",
  cell: "",
  range: "fill-sunken stroke-line-strong",
  product: "fill-sunken stroke-line-strong",
  wallet: "fill-sunken stroke-line-strong",
};

const SLOT_TEXT: Readonly<Record<WitnessGroup, string>> = {
  one: "fill-canvas",
  public: "fill-ink",
  cell: "",
  range: "fill-ink-muted",
  product: "fill-ink-muted",
  wallet: "fill-ink-muted",
};

function slotText(group: WitnessGroup, label: string, value: bigint): string {
  if (group === "wallet") return "w²";
  if (group === "public" && label === "w") return "w";
  const s = value.toString();
  return s.length > 3 ? "…" : s;
}

/** The repeated cells of a unit, for a broken constraint. */
function repeats(cells: readonly number[], solution: Uint8Array): number[] {
  const seen = new Map<number, number>();
  for (const i of cells) seen.set(solution[i] ?? 0, (seen.get(solution[i] ?? 0) ?? 0) + 1);
  return cells.filter((i) => (seen.get(solution[i] ?? 0) ?? 0) > 1);
}

/** Constraints evaluated by `p` in the witness and constraint drawings: slow at first, then faster. */
function evaluated(p: number, total: number, from: number, to: number): number {
  const t = span(p, from, to);
  return t <= 0 ? 0 : Math.min(total, Math.floor(total * t ** 1.8) + 1);
}

export function WitnessDrawing({ ctx, frame }: G) {
  const p = frame.progress;
  const { narrow } = useHoodView();
  const d = ctx.data;
  const tone = TONE[ctx.system];
  const { solution, givens } = ctx.input;
  const total = d.rows.length;
  const broken = d.firstBroken;
  const done = Math.min(evaluated(p, total, 0.5, 0.95), broken === null ? total : broken + 1);
  const stopped = broken !== null && done > broken;
  const brokenRow = broken === null ? null : d.rows[broken];
  const side = d.side;
  const boardX = 20;
  const boardY = 40;
  const boardSize = 132;
  const cell = boardSize / side;
  const cellSlots = d.witness.filter((w) => w.group === "cell");
  const publics = d.witness.filter((w) => w.group === "one" || w.group === "public");

  const wash = new Map<number, string>();
  const ring = new Map<number, string>();
  if (stopped && brokenRow) {
    for (const i of brokenRow.cells) wash.set(i, "fill-danger-soft");
    for (const i of repeats(brokenRow.cells, solution)) ring.set(i, "stroke-danger");
  }

  const tick = 430 / total;
  const legendSize = useTextSize(10.5);
  const eyebrowSize = useTextSize(9.5);
  const gridEyebrow = `Witness z · ${d.witness.length} values`;
  const wires = cellSlots.map((w, k) => {
    const i = w.cell ?? 0;
    const from: Pt = [
      boardX + (i % side) * cell + cell / 2,
      boardY + Math.floor(i / side) * cell + cell / 2,
    ];
    const [sx, sy] = slotXY(w.index);
    const to: Pt = [sx, sy + SLOT / 2];
    const curve = wire(from, to, 0.55);
    const t = stagger(p, k, cellSlots.length, 0.12, 0.5, 0.78);
    const arrived = t >= 1;
    const at = bezier(...curve, easeInOut(t));
    return (
      <g key={w.index}>
        <DrawPath
          d={bezierPath(curve)}
          t={Math.min(1, t * 1.6)}
          strokeWidth={0.8}
          className="stroke-line-strong"
        />
        {t > 0 && !arrived ? (
          <g transform={`translate(${n2(at[0])} ${n2(at[1])})`}>
            <circle r={7} className={tone.fill} />
            <Label x={0} y={3.2} size={9} anchor="middle" className="fill-canvas" mono>
              {String(solution[i] ?? "")}
            </Label>
          </g>
        ) : null}
      </g>
    );
  });
  const legend = span(p, 0.04, 0.2);
  const boardNode = (
    <g>
      <Part hint="solution" hit={{ x: boardX, y: boardY, width: boardSize, height: boardSize }}>
        <Eyebrow x={boardX} y={28}>
          Solution
        </Eyebrow>
        <Board
          x={boardX}
          y={boardY}
          size={boardSize}
          cells={solution}
          givens={givens}
          valueClass={tone.fill}
          wash={wash}
          ring={ring}
        />
      </Part>
      {/* Legend. */}
      <g opacity={n2(legend)}>
        {(
          [
            ["fill-ink stroke-ink", "The constant 1", "one"],
            ["fill-surface stroke-ink-faint", "Public: givens, wallet", "public"],
            [`${tone.soft} ${tone.stroke}`, "Private: the cells", "cell"],
            ["fill-sunken stroke-line-strong", "Computed from them", "range"],
          ] as const
        ).map(([cls, words, group], k) => (
          <g key={words} transform={`translate(${boardX} ${194 + k * 16})`}>
            <Part
              hint={WITNESS_HINT[group]}
              shown={legend > 0}
              hit={{
                x: -2,
                y: -2,
                width: 20 + textWidth(words, legendSize),
                height: Math.max(14, legendSize + 3),
              }}
            >
              <rect width={10} height={10} rx={2.5} strokeWidth={0.8} className={cls} />
              <Label x={16} y={9} size={10.5}>
                {words}
              </Label>
            </Part>
          </g>
        ))}
      </g>
    </g>
  );
  const gridNode = (
    <g>
      <Part hint="witness" hit={eyebrowHit(GRID_X, 24, gridEyebrow, eyebrowSize)}>
        <Eyebrow x={GRID_X} y={24}>
          {gridEyebrow}
        </Eyebrow>
      </Part>
      {d.witness.map((w) => {
        const [x, y] = slotXY(w.index);
        let shown = 0;
        if (w.group === "one" || w.group === "public")
          shown = stagger(p, publics.indexOf(w), publics.length, 0.02, 0.14, 0.5);
        else if (w.group === "cell") {
          shown = stagger(p, cellSlots.indexOf(w), cellSlots.length, 0.12, 0.5, 0.78) >= 1 ? 1 : 0;
        } else shown = w.definedBy !== null && w.definedBy < done ? 1 : 0;
        const cls = w.group === "cell" ? `${tone.soft} ${tone.stroke}` : SLOT_BOX[w.group];
        const text = w.group === "cell" ? tone.fill : SLOT_TEXT[w.group];
        const hollow = shown <= 0;
        return (
          <Part key={w.index} hint={WITNESS_HINT[w.group]} shown={!hollow || stopped}>
            <rect
              x={x + 0.5}
              y={y + 0.5}
              width={SLOT - 1}
              height={SLOT - 1}
              rx={4}
              strokeWidth={0.8}
              strokeDasharray={hollow ? "2 3" : undefined}
              className={
                hollow ? (stopped ? "fill-none stroke-line" : "fill-none stroke-line-strong") : cls
              }
              opacity={hollow ? 0.8 : n2(Math.max(0.2, shown))}
            />
            {!hollow ? (
              <Label
                x={x + SLOT / 2}
                y={y + SLOT / 2 + 3.4}
                size={w.group === "one" ? 10 : 9.5}
                anchor="middle"
                opacity={shown}
                className={text}
                mono
              >
                {slotText(w.group, w.label, w.value)}
              </Label>
            ) : null}
          </Part>
        );
      })}
    </g>
  );
  const stripNode = (
    <g>
      {/* Constraints checked as the values are computed. */}
      <Part hint="checks" hit={{ x: 22, y: 250, width: 436, height: 26 }}>
        {d.rows.map((r) => {
          const lit = r.index < done;
          const bad = stopped && r.index === broken;
          const x = 25 + r.index * tick;
          const rect = (
            <rect
              key={r.index}
              x={n2(x)}
              y={bad ? 254 : 258}
              width={n2(Math.max(1, tick - 0.9))}
              height={bad ? 18 : 10}
              rx={0.8}
              className={bad ? "fill-danger" : lit ? tone.fill : "fill-line"}
              opacity={lit || bad ? 1 : 0.9}
            />
          );
          return bad ? (
            <Part
              key={r.index}
              hint="broken"
              hit={{ x: x + tick / 2 - 6, y: 250, width: 12, height: 26 }}
            >
              {rect}
            </Part>
          ) : (
            rect
          );
        })}
        {stopped && brokenRow ? null : (
          <Label x={25} y={290} size={10.5} className="fill-ink-faint" opacity={span(p, 0.5, 0.6)}>
            {narrow
              ? `Each value checked · ${done} of ${total}`
              : `Each computed value checked against its constraint · ${done} of ${total}`}
          </Label>
        )}
      </Part>
      {stopped && brokenRow ? (
        <Part hint="broken">
          {narrow ? (
            <>
              <Label x={25} y={290} size={11} className="fill-danger">
                {`Stops at constraint ${broken + 1} of ${total}, ${brokenRow.where}:`}
              </Label>
              <Label x={25} y={308} size={11} className="fill-danger" mono>
                {`${brokenRow.numeric}, not ${brokenRow.c}`}
              </Label>
            </>
          ) : (
            <Label x={25} y={290} size={11} className="fill-danger">
              {`Stops at constraint ${broken + 1} of ${total}, ${brokenRow.where}: ${brokenRow.numeric}, not ${brokenRow.c}`}
            </Label>
          )}
        </Part>
      ) : null}
    </g>
  );
  return (
    <HoodSvg
      title="Witness"
      desc={describe.witness(ctx)}
      hints={witnessHints(ctx, stopped)}
      panels={[
        { key: "board", box: [12, 14, 214, 262], node: boardNode, maxScale: 1.25 },
        { key: "witness", box: [244, 10, 470, 244], node: gridNode, maxScale: 1.45 },
        { key: "strip", box: [16, 248, 464, stopped ? 314 : 296], node: stripNode },
      ]}
    >
      <Part tags={["cell"]}>{wires}</Part>
      {boardNode}
      {gridNode}
      {stripNode}
    </HoodSvg>
  );
}

// ---------------------------------------------------------------- constraints

function clipText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function valueText(v: bigint): string {
  const s = v < 0n ? `−${-v}` : v.toString();
  return s.length > 7 ? shortHex(hex(v < 0n ? -v : v), 3, 3) : s;
}

/** Width of a sans character, as a share of the font size, for laying labels out without measuring. */
const LABEL_CHAR = 0.53;

/**
 * The ticks and labels under the constraint strip: one per section, the givens
 * and the wallet together. Labels are laid out from the right end leftwards, so
 * short sections never make two labels overlap. When they do not fit in one
 * line, as with the larger type of a narrow drawing, every other label drops
 * to a second line.
 */
function sectionMarks(
  sections: Groth16Data["sections"],
  tick: number,
  fontSize: number,
): { key: string; tick: number; x: number; label: string; line: number }[] {
  const one = layoutMarks(sections, tick, fontSize, () => true);
  if ((one[0]?.x ?? 0) >= 14) return one.map((m) => ({ ...m, line: 0 }));
  const even = layoutMarks(sections, tick, fontSize, (i) => i % 2 === 0);
  const odd = layoutMarks(sections, tick, fontSize, (i) => i % 2 === 1);
  return [...even.map((m) => ({ ...m, line: 0 })), ...odd.map((m) => ({ ...m, line: 1 }))];
}

function layoutMarks(
  sections: Groth16Data["sections"],
  tick: number,
  fontSize: number,
  keep: (index: number) => boolean,
): { key: string; tick: number; x: number; label: string }[] {
  const merged: { key: string; start: number; label: string }[] = [];
  sections.forEach((s, k) => {
    if (k === sections.length - 1 && k > 0) return;
    const tail = k === sections.length - 2;
    merged.push({
      key: s.group,
      start: s.start,
      label: tail
        ? `Givens, wallet ${s.count + (sections[k + 1]?.count ?? 0)}`
        : `${s.label.charAt(0).toUpperCase()}${s.label.slice(1)} ${s.count}`,
    });
  });
  let limit = 455;
  const out = merged
    .filter((_, i) => keep(i))
    .map((m) => ({ ...m, tick: 25 + m.start * tick, x: 0 }));
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (!m) continue;
    const width = m.label.length * LABEL_CHAR * fontSize;
    m.x = Math.min(m.tick + 3, limit - width);
    limit = m.x - 8;
  }
  return out.map(({ key, tick: t, x, label }) => ({ key, tick: t, x, label }));
}

/** The narrowest box, in view-box units, a group of the constraint strip responds in. */
const SECTION_HIT = 6;

export function ConstraintsDrawing({ ctx, frame }: G) {
  const p = frame.progress;
  const markSize = useTextSize(10);
  const d = ctx.data;
  const tone = TONE[ctx.system];
  const total = d.rows.length;
  const done = evaluated(p, total, 0.02, 0.94);
  const current = d.rows[Math.max(0, done - 1)] ?? d.rows[0];
  const tick = 430 / total;
  const boxes: Array<{ x: number; label: string; value: bigint }> = current
    ? [
        { x: 36, label: "a", value: current.a },
        { x: 176, label: "b", value: current.b },
        { x: 316, label: "c", value: current.c },
      ]
    : [];
  const recent = d.rows.slice(Math.max(0, done - 5), Math.max(0, done - 1));
  const eyebrowSize = useTextSize(9.5);
  const eyebrow = `Constraint ${Math.max(1, done)} of ${total}${current ? ` · ${current.where}` : ""}`;
  return (
    <HoodSvg
      title="Rank-1 constraints"
      desc={describe.constraints(ctx)}
      hints={constraintsHints(ctx)}
    >
      <Part hint="current" hit={eyebrowHit(36, 26, eyebrow, eyebrowSize)}>
        <Eyebrow x={36} y={26}>
          {eyebrow}
        </Eyebrow>
      </Part>
      {boxes.map((b, k) => (
        <Part key={b.label} hint={b.label}>
          <rect
            x={b.x}
            y={38}
            width={124}
            height={50}
            rx={10}
            strokeWidth={1}
            className="fill-surface stroke-line-strong"
          />
          <Label x={b.x + 10} y={52} size={9.5} className="fill-ink-faint" mono>
            {b.label}
          </Label>
          <text
            x={b.x + 62}
            y={66}
            dy="0.36em"
            textAnchor="middle"
            fontSize={20}
            className={`font-light font-mono tabular-nums ${k === 2 ? tone.fill : "fill-ink"}`}
          >
            {valueText(b.value)}
          </text>
        </Part>
      ))}
      <Part tags={["a", "b", "c"]}>
        <Label x={168} y={70} size={18} anchor="middle" className="fill-ink-faint" mono>
          ·
        </Label>
        <Label x={308} y={70} size={16} anchor="middle" className="fill-ink-faint" mono>
          =
        </Label>
      </Part>
      {current ? (
        <>
          <Part hint="current">
            <Label x={240} y={110} size={12} anchor="middle" className="fill-ink-muted" mono>
              {clipText(current.symbolic, 52)}
            </Label>
          </Part>
          <Part hint="current" shown={done > 0} hit={{ x: 440, y: 51, width: 24, height: 24 }}>
            <CheckMark
              x={452}
              y={63}
              s={14}
              t={done > 0 ? 1 : 0}
              className={current.ok ? "stroke-success" : "stroke-danger"}
            />
          </Part>
        </>
      ) : null}

      {/* The last few constraints, as a ledger. */}
      <Part
        hint="ledger"
        shown={recent.length > 0}
        hit={{ x: 30, y: 127, width: 428, height: recent.length * 19 + 2 }}
      >
        {recent.map((r, k) => {
          const y = 140 + k * 19;
          const age = recent.length - 1 - k;
          return (
            <g key={r.index} opacity={n2(1 - age * 0.2)}>
              <Label x={36} y={y} size={10.5} className="fill-ink-faint" mono>
                {String(r.index + 1).padStart(3, "0")}
              </Label>
              <Label x={70} y={y} size={10.5} className="fill-ink-faint">
                {r.where}
              </Label>
              <Label x={150} y={y} size={11} className="fill-ink" mono>
                {clipText(r.numeric, 36)}
              </Label>
              <CheckMark x={448} y={y - 4} s={9} t={1} className="stroke-success" />
            </g>
          );
        })}
      </Part>

      {/* Every constraint, by group. */}
      {d.sections.map((sec) => (
        <Part
          key={sec.group}
          hint={sec.group}
          hit={{
            x: 25 + sec.start * tick,
            y: 226,
            width: Math.max(SECTION_HIT, sec.count * tick),
            height: 26,
          }}
        >
          {d.rows.slice(sec.start, sec.start + sec.count).map((r) => (
            <rect
              key={r.index}
              x={n2(25 + r.index * tick)}
              y={r.index === done - 1 ? 228 : 232}
              width={n2(Math.max(1, tick - 0.9))}
              height={r.index === done - 1 ? 22 : 14}
              rx={0.8}
              className={r.index < done ? tone.fill : "fill-line"}
            />
          ))}
        </Part>
      ))}
      {sectionMarks(d.sections, tick, markSize).map((m) => (
        // The givens' mark is also the wallet's: "Givens, wallet".
        <Part key={m.key} hint={m.key} tags={m.key === "given" ? ["wallet"] : undefined}>
          <path
            d={`M${n2(m.tick)} 254V${262 + m.line * (markSize + 4)}`}
            strokeWidth={0.8}
            className="stroke-line-strong"
          />
          <Label x={m.x} y={274 + m.line * (markSize + 4)} size={10} className="fill-ink-faint">
            {m.label}
          </Label>
        </Part>
      ))}
      <Part>
        <Label
          x={455}
          y={292}
          size={10}
          anchor="end"
          className="fill-ink-faint"
          opacity={span(p, 0.9, 1)}
          minor
        >
          {`${total} of ${total} hold`}
        </Label>
      </Part>
    </HoodSvg>
  );
}

// ---------------------------------------------------------------- polynomials

/** A signed square root: keeps zeros and signs, and shows small wiggles beside large swings. */
const squash = (v: number) => Math.sign(v) * Math.sqrt(Math.abs(v));

function samples(poly: readonly number[], from: number, to: number, count: number) {
  return Array.from({ length: count + 1 }, (_, i) => {
    const x = from + ((to - from) * i) / count;
    return [x, evaluate(poly, x)] as const;
  });
}

export function PolynomialsDrawing({ ctx, frame }: G) {
  const p = frame.progress;
  const q = ctx.data.qap;
  const tone = TONE[ctx.system];
  const X0 = 0.7;
  const X1 = q.xs.length + 0.3;
  const px = (x: number) => scale(x, X0, X1, 64, 452);
  const bottom = { y0: 148, y1: 262 };
  const S = 140;
  const curves = [q.A, q.B, q.C].map((poly) => samples(poly, X0, X1, S));
  // A, B and C each in a lane of its own, each lane scaled to its own curve.
  const laneY = [38, 76, 114] as const;
  const laneH = 13;
  // At narrow widths the text grows, so the label row and the footnote spread.
  const noteLine = useTextSize(10) * 1.3;
  const zX = Math.max(90, 16 + 7 * useTextSize(11) * 0.64 + 18);
  const lanes = curves.map((c, k) => {
    const max = Math.max(1, ...c.map(([, v]) => Math.abs(squash(v))));
    const y0 = laneY[k] ?? 0;
    return (v: number) => y0 - (squash(v) / max) * laneH;
  });
  const P = samples(q.P, X0, X1, S);
  const Z = samples(q.Z, X0, X1, S);
  const hz = P;
  const botMax = Math.max(
    1,
    ...P.map(([, v]) => Math.abs(squash(v))),
    ...Z.map(([, v]) => Math.abs(squash(v)) * 0.5),
  );
  const by = (v: number) => scale(squash(v), -botMax, botMax, bottom.y1, bottom.y0);
  const zy = (v: number) => by(v * 0.25);
  const mid = (bottom.y0 + bottom.y1) / 2;
  const dots = span(p, 0.02, 0.14);
  const pt = span(p, 0.45, 0.66);
  const zt = span(p, 0.68, 0.8);
  const ht = span(p, 0.82, 0.97);
  const names = ["A", "B", "C"] as const;
  const values = [q.a, q.b, q.c];
  const eyebrowSize = useTextSize(9.5);
  const eyebrow = `${q.xs.length} constraints, one point each`;
  const footSize = useTextSize(10);
  const zPath = smoothPath(
    Z.map(([x, v]) => [px(x), zy(v)] as Pt),
    1,
  );
  const pPath = smoothPath(
    P.map(([x, v]) => [px(x), by(v)] as Pt),
    1,
  );
  const hPath = smoothPath(
    hz.map(([x, v]) => [px(x), by(v)] as Pt),
    1,
  );
  return (
    <HoodSvg
      title="Polynomials and the quotient h"
      desc={describe.polynomials(ctx)}
      hints={polynomialsHints(ctx)}
    >
      <Part hint="guides" hit={eyebrowHit(16, 14, eyebrow, eyebrowSize)}>
        <Eyebrow x={16} y={14}>
          {eyebrow}
        </Eyebrow>
        {/* Each constraint's point, through every lane and down to the axis below. */}
        {q.xs.map((x) => (
          <path
            key={`g${x}`}
            d={`M${n2(px(x))} ${(laneY[0] ?? 0) - laneH - 4}V${mid}`}
            strokeWidth={0.6}
            strokeDasharray="1 3"
            opacity={n2(dots)}
            className="stroke-line-strong"
          />
        ))}
      </Part>
      {curves.map((c, k) => {
        const ly = lanes[k] ?? ((v: number) => v);
        const y0 = laneY[k] ?? 0;
        const abc = stagger(p, k, 3, 0.14, 0.42, 0.5);
        return (
          <Part
            key={names[k]}
            hint={names[k]}
            hit={{ x: 12, y: y0 - laneH - 4, width: 444, height: laneH * 2 + 8 }}
          >
            <path d={`M64 ${y0}H452`} strokeWidth={0.8} className="stroke-line" />
            <Label x={16} y={y0 + 4} size={11} className="fill-ink-muted" mono>
              {`${names[k]}(x)`}
            </Label>
            <DrawPath
              d={smoothPath(
                c.map(([x, v]) => [px(x), ly(v)] as Pt),
                1,
              )}
              t={abc}
              strokeWidth={k === 0 ? 1.5 : 1.2}
              className={k === 0 ? tone.stroke : "stroke-ink-muted"}
            />
            {(values[k] ?? []).map((v, i) => (
              <circle
                // A point is its constraint's position.
                // biome-ignore lint/suspicious/noArrayIndexKey: positional points
                key={`${names[k]}${i}`}
                cx={n2(px(q.xs[i] ?? 0))}
                cy={n2(ly(v))}
                r={2.6}
                opacity={n2(dots)}
                className={k === 0 ? tone.fill : "fill-ink-muted"}
              />
            ))}
          </Part>
        );
      })}

      {/* A·B − C, zero at every constraint, and h·Z over it. */}
      <path d={`M64 ${mid}H452`} strokeWidth={0.8} className="stroke-line-strong" />
      <Part tags={["zeros", "guides"]}>
        {q.xs.map((x) => (
          <g key={x}>
            <path
              d={`M${n2(px(x))} ${mid - 3}V${mid + 3}`}
              strokeWidth={0.8}
              className="stroke-ink-faint"
            />
            <Label x={px(x)} y={mid + 16} size={10} anchor="middle" className="fill-ink-faint" mono>
              {String(x)}
            </Label>
          </g>
        ))}
      </Part>
      <Part hint="Z" shown={zt > 0}>
        {zt > 0 ? <HitLine d={zPath} /> : null}
        <DrawPath d={zPath} t={zt} strokeWidth={1} className="stroke-ink-faint" />
        <Label x={zX} y={bottom.y0 - 6} size={11} className="fill-ink-faint" opacity={zt} mono>
          Z(x)
        </Label>
      </Part>
      <Part hint="P" shown={pt > 0}>
        {pt > 0 ? <HitLine d={pPath} /> : null}
        <DrawPath d={pPath} t={pt} strokeWidth={1.8} className={tone.stroke} />
        <Label x={16} y={bottom.y0 - 6} size={11} className="fill-ink" opacity={pt} mono>
          A·B − C
        </Label>
      </Part>
      <Part hint="h" shown={ht > 0}>
        <g opacity={n2(ht)}>
          <path
            d={hPath}
            fill="none"
            strokeWidth={1.2}
            strokeDasharray="2 4"
            className="stroke-ink"
          />
        </g>
        <Label
          x={452}
          y={bottom.y0 - 6}
          size={11}
          anchor="end"
          className="fill-ink"
          opacity={ht}
          mono
        >
          {`= h·Z, deg h = ${q.H.length - 1}`}
        </Label>
      </Part>
      <Part hint="zeros" shown={span(p, 0.6, 0.7) > 0}>
        {q.xs.map((x) => (
          <g key={`z${x}`}>
            {span(p, 0.6, 0.7) > 0 ? (
              <circle cx={n2(px(x))} cy={mid} r={7} fill="transparent" />
            ) : null}
            <circle
              cx={n2(px(x))}
              cy={mid}
              r={3}
              opacity={n2(span(p, 0.6, 0.7))}
              className={`${tone.fill} hood-pulse`}
            />
          </g>
        ))}
      </Part>
      <Part
        hint="note"
        shown={span(p, 0.5, 0.6) > 0}
        hit={{ x: 12, y: 297 - noteLine - footSize, width: 380, height: noteLine + footSize + 4 }}
      >
        <g opacity={n2(span(p, 0.5, 0.6))}>
          <Label x={16} y={297 - noteLine} size={10} className="fill-ink-faint">
            Drawn over the real numbers, height compressed.
          </Label>
          <Label x={16} y={297} size={10} className="fill-ink-faint">
            A prover uses every constraint, over BLS12-381's scalar field.
          </Label>
        </g>
      </Part>
    </HoodSvg>
  );
}

// ---------------------------------------------------------------- proof

const G1_BOX = { x0: 24, x1: 220, y0: 40, y1: 186 };
const G2_BOX = { x0: 260, x1: 456, y0: 40, y1: 186 };

/** A point on the drawn curve y² = x³ + k, by y, mapped into a box. */
function curvePoint(box: typeof G1_BOX, k: number, y: number, skew = 0): Pt {
  const x = Math.cbrt(y * y - k) + skew * y;
  return [scale(x, -2, 2.6, box.x0, box.x1), scale(y, -4.2, 4.2, box.y1, box.y0)];
}

function curvePath(box: typeof G1_BOX, k: number, skew = 0): string {
  const pts: Pt[] = [];
  for (let i = 0; i <= 80; i++) pts.push(curvePoint(box, k, -3.9 + (7.8 * i) / 80, skew));
  return smoothPath(pts, 1);
}

/** The proof's bytes over BLS12-381, not compressed: A 96, B 192 and C 96 (spec 15.4). */
const PROOF_BYTES = 384;

export function ProofDrawing({ ctx, frame }: G) {
  const p = frame.progress;
  const dr = ctx.data.drawn;
  const tone = TONE[ctx.system];
  const curves = easeOut(span(p, 0, 0.22));
  const gy = -3.2;
  const yA = 0.8 + dr.ax * 1.4;
  const yC = -1.2 - dr.cx * 0.9;
  const yB = lerp(-2.4, 2.8, dr.bt);
  const travel = (from: number, to: number, a: number, b: number) =>
    lerp(from, to, easeInOut(span(p, a, b)));
  const A = curvePoint(G1_BOX, 4, travel(gy, yA, 0.18, 0.44));
  const Aplain = curvePoint(G1_BOX, 4, yA - 0.9);
  const B = curvePoint(G2_BOX, 1.4, travel(gy, yB, 0.24, 0.5), 0.12);
  const Bplain = curvePoint(G2_BOX, 1.4, yB - 0.8, 0.12);
  const C = curvePoint(G1_BOX, 4, travel(gy, yC, 0.44, 0.6));
  const blind = span(p, 0.32, 0.46);
  const pack = span(p, 0.62, 0.82);
  const strips = span(p, 0.6, 0.7);
  const { narrow } = useHoodView();
  const sx = 36;
  // The strip leaves room for its total beside it, at the size the total renders.
  const totalSize = useTextSize(11);
  const k = Math.min(
    1.6,
    (VIEW_W - 16 - sx - 8 - textWidth(`${PROOF_BYTES} B`, totalSize, { mono: true })) / PROOF_BYTES,
  );
  // BLS12-381: a G1 point is 96 bytes, 48 compressed; a G2 point twice that (spec 15.4).
  const parts = [
    { name: "A", big: 96, small: 48, from: A },
    { name: "B", big: 192, small: 96, from: B },
    { name: "C", big: 96, small: 48, from: C },
  ];
  let ax = sx;
  let cxs = sx;
  const big = parts.map((s) => {
    const x = ax;
    ax += s.big * k;
    return x;
  });
  const small = parts.map((s) => {
    const x = cxs;
    cxs += s.small * k;
    return x;
  });
  const point = (pt: Pt, label: string, shown: number, ghost?: Pt) =>
    shown > 0 ? (
      <Part hint={label} hit={{ x: pt[0] - 10, y: pt[1] - 10, width: 20, height: 20 }}>
        <g opacity={n2(shown)}>
          {ghost && blind > 0 ? (
            <>
              <circle
                cx={n2(ghost[0])}
                cy={n2(ghost[1])}
                r={4}
                strokeWidth={1}
                strokeDasharray="2 2"
                className="fill-none stroke-ink-faint"
                opacity={n2(blind)}
              />
              <path
                d={linePath([ghost, pt])}
                strokeWidth={1}
                strokeDasharray="2 3"
                className="stroke-ink-faint"
                opacity={n2(blind)}
              />
            </>
          ) : null}
          <circle cx={n2(pt[0])} cy={n2(pt[1])} r={5.5} className={tone.fill} />
          <Label x={pt[0] + 9} y={pt[1] - 7} size={13} className="fill-ink font-medium" mono>
            {label}
          </Label>
        </g>
      </Part>
    ) : null;
  const G = curvePoint(G1_BOX, 4, gy);
  const eyebrowSize = useTextSize(9.5);
  const g1Eyebrow = "G1 · y² = x³ + 4";
  const g2Eyebrow = narrow ? "G2" : "G2 · over a field extension";
  const g1Path = curvePath(G1_BOX, 4);
  const g2Path = curvePath(G2_BOX, 1.4, 0.12);
  return (
    <HoodSvg title="Three curve points" desc={describe.proof(ctx)} hints={proofHints()}>
      <Part hint="g1" shown={curves > 0} hit={eyebrowHit(G1_BOX.x0, 28, g1Eyebrow, eyebrowSize)}>
        <Eyebrow x={G1_BOX.x0} y={28}>
          {g1Eyebrow}
        </Eyebrow>
        {curves > 0 ? <HitLine d={g1Path} /> : null}
        <path
          d={g1Path}
          fill="none"
          pathLength={1}
          strokeDasharray="1 1"
          strokeDashoffset={n2(1 - curves)}
          strokeWidth={1.2}
          className="stroke-line-strong"
        />
      </Part>
      <Part hint="g2" shown={curves > 0} hit={eyebrowHit(G2_BOX.x0, 28, g2Eyebrow, eyebrowSize)}>
        <Eyebrow x={G2_BOX.x0} y={28}>
          {g2Eyebrow}
        </Eyebrow>
        {curves > 0 ? <HitLine d={g2Path} /> : null}
        <path
          d={g2Path}
          fill="none"
          pathLength={1}
          strokeDasharray="1 1"
          strokeDashoffset={n2(1 - curves)}
          strokeWidth={1.2}
          className="stroke-line-strong"
        />
      </Part>
      <Part
        hint="gen"
        shown={span(p, 0.12, 0.2) > 0}
        hit={{ x: G[0] - 8, y: G[1] - 8, width: 28, height: 16 }}
      >
        <g opacity={n2(span(p, 0.12, 0.2))}>
          <circle cx={n2(G[0])} cy={n2(G[1])} r={3} className="fill-ink-faint" />
          <Label x={G[0] + 7} y={G[1] + 4} size={10.5} className="fill-ink-faint" mono>
            G
          </Label>
        </g>
      </Part>
      {point(A, "A", span(p, 0.18, 0.22), Aplain)}
      {point(B, "B", span(p, 0.24, 0.28), Bplain)}
      {point(C, "C", span(p, 0.44, 0.48))}
      <g opacity={n2(blind)}>
        <Part hint="r" shown={blind > 0}>
          <Chip
            x={G1_BOX.x0}
            y={196}
            w={118}
            h={20}
            fontSize={10}
            box="fill-surface stroke-line-strong"
            text="fill-ink-muted"
          >
            {`r = 0x${dr.r}…`}
          </Chip>
        </Part>
        <Part hint="s" shown={blind > 0}>
          <Chip
            x={G1_BOX.x0 + (narrow ? 160 : 128)}
            y={196}
            w={118}
            h={20}
            fontSize={10}
            box="fill-surface stroke-line-strong"
            text="fill-ink-muted"
          >
            {`s = 0x${dr.s}…`}
          </Chip>
        </Part>
        <Part tags={["r", "s"]}>
          <Label x={G1_BOX.x0 + 258} y={210} size={10} className="fill-ink-faint" minor>
            Blinding, fresh for every proof
          </Label>
        </Part>
      </g>

      {/* The proof's bytes, uncompressed and compressed. */}
      <g opacity={n2(strips)}>
        {parts.map((s, i) => {
          const x = big[i] ?? sx;
          return (
            <Part key={s.name} hint="full" tags={[s.name]} shown={strips > 0}>
              <rect
                x={x + 0.5}
                y={234}
                width={s.big * k - 1}
                height={20}
                rx={3}
                className={tone.soft}
              />
              <rect
                x={x + 0.5}
                y={234}
                width={n2((s.big * k - 1) * pack)}
                height={20}
                rx={3}
                className={tone.fill}
              />
              <Label
                x={x + 6}
                y={248}
                size={10}
                className={pack > 0.5 ? "fill-canvas" : "fill-ink-muted"}
                mono
              >
                {`${s.name} · ${s.big} B`}
              </Label>
            </Part>
          );
        })}
        <Part hint="full" shown={strips > 0}>
          <Label x={sx + PROOF_BYTES * k + 8} y={248} size={11} className="fill-ink" mono>
            {`${PROOF_BYTES} B`}
          </Label>
        </Part>
        {parts.map((s, i) => {
          const x = small[i] ?? sx;
          return (
            <Part
              key={`c${s.name}`}
              hint="compressed"
              tags={[s.name]}
              shown={span(p, 0.82, 0.95) > 0}
            >
              <g opacity={n2(span(p, 0.82, 0.95))}>
                <rect
                  x={x + 0.5}
                  y={262}
                  width={s.small * k - 1}
                  height={16}
                  rx={3}
                  strokeWidth={1}
                  className={`fill-none ${tone.stroke}`}
                />
                <Label x={x + 5} y={274} size={9.5} className="fill-ink-muted" mono>
                  {`${s.small} B`}
                </Label>
              </g>
            </Part>
          );
        })}
        <Part hint="compressed" shown={span(p, 0.82, 0.95) > 0}>
          <Label
            x={sx + (PROOF_BYTES / 2) * k + 8}
            y={274}
            size={11}
            className="fill-ink-muted"
            opacity={span(p, 0.82, 0.95)}
            mono
          >
            {`${PROOF_BYTES / 2} B compressed`}
          </Label>
        </Part>
      </g>
      {parts.map((s, i) => {
        const t = stagger(pack, i, 3, 0, 1, 0.4);
        if (t <= 0 || t >= 1) return null;
        const target: Pt = [(big[i] ?? sx) + (s.big * k) / 2, 244];
        const at: Pt = [
          lerp(s.from[0], target[0], easeInOut(t)),
          lerp(s.from[1], target[1], easeInOut(t)),
        ];
        return (
          <Part key={`f${s.name}`} tags={[s.name]}>
            <circle cx={n2(at[0])} cy={n2(at[1])} r={4} className={tone.fill} />
          </Part>
        );
      })}
      <Part>
        <Label
          x={456}
          y={296}
          size={10}
          anchor="end"
          className="fill-ink-faint"
          opacity={span(p, 0.9, 1)}
        >
          Drawn, not computed
        </Label>
      </Part>
    </HoodSvg>
  );
}

// ---------------------------------------------------------------- vk_x

const PLANE = { x0: 150, x1: 456, y0: 36, y1: 262 };
const EYEBROW = "Verifying key: IC vectors";
const FORMULA = "vk_x = IC₀ + Σ xᵢ · ICᵢ";
/** The proof's points: A and C in G1, B in G2, each checked on chain before any pairing (spec 8, 15.4). */
const POINT_ROWS = [
  { name: "A", group: "G1" },
  { name: "B", group: "G2" },
  { name: "C", group: "G1" },
] as const;
const CHECK_LABELS = ["On its curve", "In its subgroup"] as const;
const CHECK_SHORT = ["Curve", "Subgroup"] as const;
const CARD_TITLE = "The proof's points, checked first";
const CARD_TITLE_SHORT = "Points checked first";
const CHECKED_NOTE = "A, B and C checked";

/** The walk IC₀ + Σ xᵢ·ICᵢ as points, for the given wallet's direction. */
function walk(d: Groth16Data, walletAngle: number): Pt[] {
  const pts: Pt[] = [[0, 0]];
  let x = 0;
  let y = 0;
  const step = (angle: number, length: number) => {
    const a = (angle * Math.PI) / 180;
    x += Math.cos(a) * length;
    y += Math.sin(a) * length;
    pts.push([x, y]);
  };
  step(d.drawn.icAngles[0] ?? 0, 46);
  d.publicInputs.forEach((pi, i) => {
    if (pi.label === "w") step(walletAngle, 58);
    else step(d.drawn.icAngles[i + 1] ?? 90, 14 + Number(pi.value) * 7);
  });
  return pts;
}

export function VkxDrawing({ ctx, frame }: G) {
  const p = frame.progress;
  const { narrow } = useHoodView();
  const d = ctx.data;
  const tone = TONE[ctx.system];
  const copied = ctx.input.variation === "copied-proof";
  const mine = walk(d, d.drawn.walletAngle);
  const theirs = walk(d, d.drawn.senderAngle);
  const all = copied ? [...mine, ...theirs] : mine;
  const xs = all.map(([x]) => x);
  const ys = all.map(([, y]) => y);
  const [minX, maxX, minY, maxY] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys),
  ];
  const k = Math.min(
    (PLANE.x1 - PLANE.x0 - 70) / Math.max(1, maxX - minX),
    (PLANE.y1 - PLANE.y0 - 50) / Math.max(1, maxY - minY),
  );
  // Centred across the plane, so a label fits on either side of the sum.
  const ox = (PLANE.x0 + PLANE.x1) / 2 - ((minX + maxX) / 2) * k;
  const oy = PLANE.y1 - 20 + minY * k;
  const map = ([x, y]: Pt): Pt => [ox + x * k, oy - y * k];
  const used = (copied ? theirs : mine).map(map);
  const ghost = mine.map(map);
  const terms = used.length - 1;
  const chips = d.publicInputs;
  const chipY = (i: number) => 50 + i * 27;
  // First the proof's three points are checked, then the public inputs fold into vk_x (spec 8).
  const check = span(p, 0, 0.26);
  const cardOut = span(p, 0.26, 0.32);
  const termT = (i: number) => stagger(p, i, terms, 0.32, 0.86, 0.25);
  const end = used[used.length - 1] ?? [0, 0];
  const ghostEnd = ghost[ghost.length - 1] ?? [0, 0];
  // The two labels sit on opposite sides, so they never cover each other.
  const ghostRight = ghostEnd[0] >= end[0];
  const endLabel = copied
    ? ({ x: ghostRight ? end[0] - 12 : end[0] + 12, anchor: ghostRight ? "end" : "start" } as const)
    : ({ x: end[0] + 12, anchor: "start" } as const);
  const ghostLabel = {
    x: ghostRight ? ghostEnd[0] + 12 : ghostEnd[0] - 12,
    anchor: ghostRight ? "start" : "end",
  } as const;
  const settled = span(p, 0.86, 0.96);
  // The card of point checks, laid out at the size its text renders.
  const rowSize = useTextSize(10.5);
  const titleSize = useTextSize(11);
  const noteSize = useTextSize(10);
  const eyebrowSize = useTextSize(9.5);
  const formulaSize = useTextSize(11);
  const nameW = textWidth("A · G1", rowSize, { mono: true });
  const fits = (labels: readonly [string, string]) => {
    const c1 = PLANE.x0 + 20 + nameW + 18;
    const c2 = c1 + 14 + textWidth(labels[0], rowSize) + 18;
    const right = c2 + 14 + textWidth(labels[1], rowSize);
    return { c1, c2, right, ok: right <= PLANE.x1 - 14 };
  };
  const long = fits(CHECK_LABELS);
  const cols = long.ok ? long : fits(CHECK_SHORT);
  const labels = long.ok ? CHECK_LABELS : CHECK_SHORT;
  const title =
    PLANE.x0 + 20 + textWidth(CARD_TITLE, titleSize) <= PLANE.x1 - 14
      ? CARD_TITLE
      : CARD_TITLE_SHORT;
  const cardX0 = PLANE.x0 + 6;
  const cardX1 = PLANE.x1;
  const markT = (j: number) => stagger(check, j, 6, 0.1, 1, 0.35);
  // Once the card goes, a note keeps the check in view: beside the eyebrow, or under the plane.
  const noteW = 14 + textWidth(CHECKED_NOTE, noteSize);
  const eyebrowW =
    (EYEBROW.length * 0.08 + 0) * eyebrowSize + textWidth(EYEBROW.toUpperCase(), eyebrowSize);
  const formulaW = textWidth(FORMULA, formulaSize, { mono: true });
  const noteAt: Pt | null =
    PLANE.x0 + eyebrowW + 16 + noteW <= PLANE.x1
      ? [PLANE.x1 - noteW, 34]
      : PLANE.x0 + noteW + 12 <= 456 - formulaW
        ? [PLANE.x0, 292]
        : null;
  const checkedNote = (x: number, y: number) => (
    <Part
      hint="card"
      shown={cardOut > 0}
      hit={{ x, y: y - noteSize - 1, width: noteW + 2, height: noteSize + 5 }}
    >
      <g opacity={n2(cardOut)}>
        <CheckMark x={x + 5} y={y - 3.5} s={9} t={cardOut} className="stroke-success" />
        <Label x={x + 14} y={y} size={10} className="fill-ink-muted">
          {CHECKED_NOTE}
        </Label>
      </g>
    </Part>
  );
  // Narrow, the inputs sit in rows above the plane instead of a column beside it.
  const chipAt = (i: number): Pt =>
    narrow ? [18 + (i % 4) * 112, 50 + Math.floor(i / 4) * 30] : [18, chipY(i)];
  const chipRows = Math.ceil(chips.length / 4);
  // Where the plane has no room for the note, it goes under the inputs.
  const noteInInputs = noteAt === null;
  const noteY = narrow
    ? 50 + chipRows * 30 + (copied ? 32 : 10)
    : chipY(chips.length) + (copied ? 30 : 10);
  const chipsNode = (
    <g>
      <Eyebrow x={18} y={34}>
        Public inputs
      </Eyebrow>
      {chips.map((c, i) => {
        const t = termT(i + 1);
        const wallet = c.label === "w";
        const value = wallet
          ? shortHex(hex(copied ? d.senderWallet : d.wallet), 3, 3)
          : String(c.value);
        const active = t > 0 && t < 1;
        const [x, y] = chipAt(i);
        // No hit box here: a chip's own box is the part, and its tests read the rectangles beside its text.
        return (
          <Part key={c.label} hint={wallet ? "wallet-in" : "givens"}>
            <Chip
              x={x}
              y={y}
              w={wallet ? 120 : 92}
              h={22}
              fontSize={10.5}
              box={
                wallet && copied
                  ? "fill-danger-soft stroke-danger"
                  : active
                    ? `${tone.soft} ${tone.stroke}`
                    : t >= 1
                      ? "fill-surface stroke-line-strong"
                      : "fill-surface stroke-line"
              }
              text={t > 0 ? "fill-ink" : "fill-ink-muted"}
            >
              {`${c.label} = ${value}`}
            </Chip>
          </Part>
        );
      })}
      {copied ? (
        <Part hint="wallet-in" shown={span(p, 0.6, 0.8) > 0}>
          <Label
            x={18}
            y={narrow ? 50 + chipRows * 30 + 10 : chipY(chips.length) + 10}
            size={10.5}
            className="fill-danger"
            opacity={span(p, 0.6, 0.8)}
          >
            {ctx.mode === "live"
              ? "Not the inputs the proof was made for"
              : "The signer is wallet B"}
          </Label>
        </Part>
      ) : null}
      {noteInInputs ? checkedNote(18, noteY) : null}
    </g>
  );
  const planeNode = (
    <g>
      <Part hint="key" hit={eyebrowHit(PLANE.x0, 34, EYEBROW, eyebrowSize)}>
        <Eyebrow x={PLANE.x0} y={34}>
          {EYEBROW}
        </Eyebrow>
        {/* A faint dot grid for the plane. */}
        {Array.from({ length: 8 }, (_, r) =>
          Array.from({ length: 12 }, (_, c) => (
            <circle
              // A grid dot is its position.
              // biome-ignore lint/suspicious/noArrayIndexKey: positional grid
              key={`${r}-${c}`}
              cx={PLANE.x0 + 10 + c * 26}
              cy={PLANE.y0 + 14 + r * 30}
              r={0.9}
              className="fill-line-strong"
            />
          )),
        )}
      </Part>

      {/* The proof's own vk_x, for wallet A, as a ghost. */}
      {copied ? (
        <Part
          hint="ghost"
          shown={settled > 0}
          hit={{ x: ghostEnd[0] - 11, y: ghostEnd[1] - 11, width: 22, height: 22 }}
        >
          {settled > 0 ? <HitLine d={linePath(ghost)} /> : null}
          <g opacity={n2(settled * 0.9)}>
            <path
              d={linePath(ghost)}
              fill="none"
              strokeWidth={1}
              strokeDasharray="2 4"
              className="stroke-ink-faint"
            />
            <circle
              cx={n2(ghostEnd[0])}
              cy={n2(ghostEnd[1])}
              r={8}
              fill="none"
              strokeWidth={1.2}
              strokeDasharray="2 2"
              className="stroke-ink-muted"
            />
            <Label
              x={ghostLabel.x}
              y={ghostEnd[1] + 4}
              anchor={ghostLabel.anchor}
              size={10.5}
              className="fill-ink-muted"
              mono
            >
              {ctx.mode === "live" ? "The proof's vk_x" : "vk_x for wallet A"}
            </Label>
          </g>
        </Part>
      ) : null}

      {used.slice(1).map((to, i) => {
        const from = used[i] ?? to;
        const t = easeOut(termT(i));
        if (t <= 0) return null;
        const tip: Pt = [lerp(from[0], to[0], t), lerp(from[1], to[1], t)];
        const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
        const head = (s: number): string => {
          const l = 6;
          const a1 = angle + Math.PI - 0.45 * s;
          const a2 = angle + Math.PI + 0.45 * s;
          return `M${n2(tip[0] + Math.cos(a1) * l)} ${n2(tip[1] + Math.sin(a1) * l)}L${n2(tip[0])} ${n2(tip[1])}L${n2(tip[0] + Math.cos(a2) * l)} ${n2(tip[1] + Math.sin(a2) * l)}`;
        };
        const isWallet = i === terms - 1;
        const cls =
          isWallet && copied ? "stroke-danger" : i === 0 ? "stroke-ink-muted" : tone.stroke;
        return (
          // A term is its input's position in the sum.
          // biome-ignore lint/suspicious/noArrayIndexKey: positional terms
          <Part key={`t${i}`} hint={i === 0 ? "ic0" : isWallet ? "wallet-in" : "givens"}>
            <HitLine d={linePath([from, tip])} />
            <path
              d={linePath([from, tip])}
              strokeWidth={1.4}
              strokeLinecap="round"
              className={cls}
            />
            <path
              d={head(1)}
              fill="none"
              strokeWidth={1.4}
              strokeLinecap="round"
              strokeLinejoin="round"
              className={cls}
            />
            {i === 0 && t >= 1 ? (
              <Label
                x={(from[0] + to[0]) / 2 - 4}
                y={(from[1] + to[1]) / 2 + 16}
                size={10}
                className="fill-ink-faint"
                mono
              >
                IC₀
              </Label>
            ) : null}
          </Part>
        );
      })}
      <Part tags={["ic0"]}>
        <circle
          cx={n2(used[0]?.[0] ?? 0)}
          cy={n2(used[0]?.[1] ?? 0)}
          r={2.5}
          className="fill-ink-faint"
        />
      </Part>
      <Part
        hint="vkx"
        shown={settled > 0}
        hit={{ x: end[0] - 11, y: end[1] - 11, width: 22, height: 22 }}
      >
        <g opacity={n2(settled)}>
          <circle
            cx={n2(end[0])}
            cy={n2(end[1])}
            r={8}
            fill="none"
            strokeWidth={1.6}
            className={copied ? "stroke-danger" : tone.stroke}
          />
          <circle
            cx={n2(end[0])}
            cy={n2(end[1])}
            r={3}
            className={copied ? "fill-danger" : tone.fill}
          />
          <Label
            x={endLabel.x}
            y={end[1] + (copied ? 4 : -8)}
            anchor={endLabel.anchor}
            size={12}
            className="fill-ink font-medium"
            mono
          >
            {copied
              ? ctx.mode === "live"
                ? "vk_x from the signer"
                : "vk_x from wallet B"
              : "vk_x"}
          </Label>
        </g>
      </Part>
      {/* No hit box: its text starts like a chip's, "vk_x = …", which the tests read beside rectangles. */}
      <Part hint="formula" shown={span(p, 0.88, 1) > 0}>
        <Label
          x={456}
          y={292}
          size={11}
          anchor="end"
          className="fill-ink-muted"
          opacity={span(p, 0.88, 1)}
          mono
        >
          {FORMULA}
        </Label>
      </Part>

      {/* The note that the points passed, once the card has gone. */}
      {noteAt ? checkedNote(noteAt[0], noteAt[1]) : null}

      {/* The point checks, on a card over the plane, before anything is folded. */}
      {cardOut < 1 ? (
        <Part hint="card">
          <g opacity={n2(1 - cardOut)} data-hood-point-checks="">
            <rect
              x={cardX0}
              y={56}
              width={cardX1 - cardX0}
              height={142}
              rx={6}
              strokeWidth={1}
              className="fill-surface stroke-line-strong"
            />
            <Label x={cardX0 + 14} y={80} size={11} className="fill-ink font-medium">
              {title}
            </Label>
            {POINT_ROWS.map((row, i) => {
              const y = 112 + i * 30;
              return (
                <g key={row.name}>
                  <Label x={cardX0 + 14} y={y} size={10.5} className="fill-ink" mono>
                    {`${row.name} · ${row.group}`}
                  </Label>
                  {labels.map((label, c) => {
                    const t = markT(i * 2 + c);
                    const x = c === 0 ? cols.c1 : cols.c2;
                    return (
                      <Part
                        key={label}
                        hint={c === 0 ? "on-curve" : "subgroup"}
                        hit={{
                          x: x - 8,
                          y: y - 12,
                          width: 22 + textWidth(label, rowSize),
                          height: 17,
                        }}
                      >
                        <circle
                          cx={n2(x)}
                          cy={n2(y - 3.5)}
                          r={6}
                          fill="none"
                          strokeWidth={1}
                          className={t >= 1 ? "stroke-success" : "stroke-line-strong"}
                        />
                        <CheckMark x={x} y={y - 3.5} s={7.5} t={t} className="stroke-success" />
                        <Label
                          x={x + 12}
                          y={y}
                          size={10.5}
                          className={t >= 1 ? "fill-ink" : "fill-ink-muted"}
                        >
                          {label}
                        </Label>
                      </Part>
                    );
                  })}
                </g>
              );
            })}
          </g>
        </Part>
      ) : null}
    </g>
  );
  return (
    <HoodSvg
      title="Point checks and vk_x"
      desc={describe.vkx(ctx)}
      hints={vkxHints(ctx)}
      panels={[
        {
          key: "inputs",
          box: [10, 22, 470, 50 + chipRows * 30 + (copied ? 22 : 0) + (noteInInputs ? 22 : 0)],
          node: chipsNode,
          maxScale: 1,
        },
        { key: "plane", box: [140, 22, 470, 300], node: planeNode, maxScale: 1.3 },
      ]}
    >
      {chipsNode}
      {planeNode}
    </HoodSvg>
  );
}

// ---------------------------------------------------------------- pairing

const TILES = [
  { pair: "e(−A, B)", from: "The proof", short: "Proof", hint: "e-ab" },
  { pair: "e(α, β)", from: "The key", short: "Key", hint: "e-alpha-beta" },
  { pair: "e(vk_x, γ)", from: "Inputs and key", short: "Inputs, key", hint: "e-vkx-gamma" },
  { pair: "e(C, δ)", from: "Proof and key", short: "Proof, key", hint: "e-c-delta" },
] as const;

const EQUATION = "e(−A, B) · e(α, β) · e(vk_x, γ) · e(C, δ) = 1 ?";

function Needle({
  cx,
  cy,
  r,
  angle,
  className,
  width = 1.6,
}: {
  cx: number;
  cy: number;
  r: number;
  angle: number;
  className: string;
  width?: number;
}) {
  const [x, y] = polar(cx, cy, r, angle);
  return (
    <path
      d={`M${n2(cx)} ${n2(cy)}L${n2(x)} ${n2(y)}`}
      strokeWidth={width}
      strokeLinecap="round"
      className={className}
    />
  );
}

export function PairingDrawing({ ctx, frame }: G) {
  const p = frame.progress;
  const { narrow } = useHoodView();
  const tone = TONE[ctx.system];
  const copied = ctx.input.variation === "copied-proof";
  const base = ctx.data.drawn.pairing;
  const angles = base.map((a, i) => (copied && i === 2 ? a + ctx.data.drawn.copiedShift : a));
  const sum = angles.reduce((a, b) => a + b, 0);
  const finished = frame.status === "done" || frame.status === "failed";
  const fails = frame.status === "failed" || (copied && finished);
  const combine = span(p, 0.46, 0.9);
  let acc = 0;
  angles.forEach((a, i) => {
    acc += a * easeInOut(stagger(combine, i, 4, 0, 1, 0.1));
  });
  const productAngle = finished ? sum : acc;
  const pcx = 240;
  const pcy = 222;
  const eqSize = useTextSize(10.5);
  const eqW = textWidth(EQUATION, eqSize, { mono: true });
  return (
    <HoodSvg
      title="Pairing check"
      desc={describe.pairing(ctx)}
      hints={pairingHints(ctx, finished, fails)}
    >
      {TILES.map((tile, i) => {
        const x = 22 + i * 112;
        const shown = easeOut(stagger(p, i, 4, 0, 0.42, 0.35));
        const added = stagger(combine, i, 4, 0, 1, 0.1);
        const cx = x + 50;
        const cy = 100;
        const bad = copied && i === 2;
        const flow = added > 0 && added < 1;
        const dot = bezier(
          [cx, cy + 34],
          [cx, cy + 80],
          [pcx, pcy - 70],
          [pcx, pcy - 36],
          easeInOut(added),
        );
        return (
          <Part key={tile.pair} hint={tile.hint} shown={shown > 0}>
            <g opacity={n2(Math.max(0.001, shown))}>
              <rect
                x={x}
                y={36}
                width={100}
                height={118}
                rx={12}
                strokeWidth={1}
                className={
                  bad
                    ? "fill-danger-soft stroke-danger"
                    : added >= 1
                      ? `fill-surface ${tone.stroke}`
                      : "fill-surface stroke-line-strong"
                }
              />
              <Label x={cx} y={56} size={11.5} anchor="middle" className="fill-ink" mono>
                {tile.pair}
              </Label>
              <circle
                cx={cx}
                cy={cy}
                r={24}
                fill="none"
                strokeWidth={1}
                className="stroke-line-strong"
              />
              <circle cx={cx} cy={cy - 24} r={1.5} className="fill-ink-faint" />
              <Needle
                cx={cx}
                cy={cy}
                r={20}
                angle={(angles[i] ?? 0) * shown}
                className={bad ? "stroke-danger" : tone.stroke}
              />
              <circle cx={cx} cy={cy} r={2.4} className={bad ? "fill-danger" : tone.fill} />
              <Label
                x={cx}
                y={144}
                size={10}
                anchor="middle"
                className={bad ? "fill-danger" : "fill-ink-faint"}
              >
                {bad
                  ? ctx.mode === "live"
                    ? "Other inputs"
                    : narrow
                      ? "Wallet B"
                      : "Wallet B's inputs"
                  : narrow
                    ? tile.short
                    : tile.from}
              </Label>
              {flow ? (
                <circle
                  cx={n2(dot[0])}
                  cy={n2(dot[1])}
                  r={3.5}
                  className={bad ? "fill-danger" : tone.fill}
                />
              ) : null}
            </g>
          </Part>
        );
      })}

      {/* The product of the four, in G_T. */}
      <Part hint="product" shown={span(p, 0.4, 0.5) > 0}>
        <g opacity={n2(span(p, 0.4, 0.5))}>
          <circle
            cx={pcx}
            cy={pcy}
            r={46}
            className={
              finished ? (fails ? "fill-danger-soft" : "fill-success-soft") : "fill-sunken"
            }
          />
          <circle
            cx={pcx}
            cy={pcy}
            r={34}
            fill="none"
            strokeWidth={1.2}
            className={
              finished ? (fails ? "stroke-danger" : "stroke-success") : "stroke-line-strong"
            }
          />
          <path
            d={`M${pcx} ${pcy - 40}V${pcy - 30}`}
            strokeWidth={1.4}
            className="stroke-ink-faint"
          />
          <Needle
            cx={pcx}
            cy={pcy}
            r={28}
            angle={productAngle}
            width={2}
            className={finished ? (fails ? "stroke-danger" : "stroke-success") : "stroke-ink"}
          />
          <circle
            cx={pcx}
            cy={pcy}
            r={3}
            className={finished ? (fails ? "fill-danger" : "fill-success") : "fill-ink"}
          />
          <Label
            x={pcx + 58}
            y={pcy + 6}
            size={20}
            className={finished ? (fails ? "fill-danger" : "fill-success") : "fill-ink-faint"}
            mono
          >
            {finished ? (fails ? "≠ 1" : "= 1") : p >= 0.9 ? "…" : ""}
          </Label>
          <Label x={pcx - 58} y={pcy - 4} size={10} anchor="end" className="fill-ink-faint">
            The product in G_T,
          </Label>
          <Label x={pcx - 58} y={pcy + 10} size={10} anchor="end" className="fill-ink-faint">
            drawn as angles that add
          </Label>
        </g>
      </Part>
      <Part
        hint="equation"
        shown={span(p, 0.3, 0.45) > 0}
        hit={{ x: 240 - eqW / 2 - 4, y: 292 - eqSize - 1, width: eqW + 8, height: eqSize + 5 }}
      >
        <Label
          x={240}
          y={292}
          size={10.5}
          anchor="middle"
          className="fill-ink-muted"
          opacity={span(p, 0.3, 0.45)}
          mono
        >
          {EQUATION}
        </Label>
      </Part>
    </HoodSvg>
  );
}
