/**
 * The PLONK track's drawings (spec 8, "Under the hood"). Each is a pure
 * function of its frame's progress, so the lab can pause, step and jump, and
 * the server and the browser draw the same frame. The gate table, the grand
 * product, the challenges and the evaluations are the toy computation's
 * values; curve points, commitments and pairings are drawn, not computed.
 *
 * Wide, the prover's rounds put the Fiat–Shamir transcript in a column on
 * the right. Narrow, the drawing stacks into panels and the transcript
 * becomes a strip under the round.
 */

import type { ReactNode } from "react";
import {
  bezier,
  easeInOut,
  easeOut,
  lerp,
  linePath,
  n2,
  type Pt,
  polar,
  smoothPath,
  span,
  stagger,
} from "../../draw/geometry.ts";
import { textWidth } from "../../draw/measure.ts";
import {
  CheckMark,
  Chip,
  CrossMark,
  DrawPath,
  Eyebrow,
  type HoodPanel,
  HoodSvg,
  Label,
  shortHex,
  TONE,
  useHoodView,
  useTextSize,
  VIEW_W,
} from "../../draw/svg.tsx";
import type { DrawingProps, HoodContext } from "../../model.ts";
import { hashString, seeded } from "../../seed.ts";
import { hex } from "../groth16/math.ts";
import {
  CHALLENGE_NAMES,
  CHALLENGE_SYMBOL,
  type ChallengeName,
  type Challenges,
  type Gate,
  type PlonkData,
  TOY_P,
} from "./math.ts";
import { describe, shownCycle } from "./words.ts";

type P = DrawingProps<PlonkData>;
type Ctx = HoodContext<PlonkData>;

/** Gates checked by `p`: slow at first, then faster. */
function evaluated(p: number, total: number, from: number, to: number): number {
  const t = span(p, from, to);
  return t <= 0 ? 0 : Math.min(total, Math.floor(total * t ** 1.8) + 1);
}

const copiedOf = (ctx: Ctx) => ctx.input.variation === "copied-proof";

/** A dot that travels from `a` to `b` while `t` runs from 0 to 1; nothing before or after. */
function Flight({ a, b, t, className }: { a: Pt; b: Pt; t: number; className: string }) {
  if (t <= 0 || t >= 1) return null;
  const k = easeInOut(t);
  const lift = Math.min(60, Math.abs(b[0] - a[0]) * 0.25);
  const at = bezier(a, [lerp(a[0], b[0], 0.35), a[1] - lift], [b[0], b[1] - lift * 0.4], b, k);
  return <circle cx={n2(at[0])} cy={n2(at[1])} r={3.5} className={className} />;
}

// ---------------------------------------------------------------- the transcript

/** What each row of the transcript absorbs and which challenges it then draws. */
const ROWS: readonly { absorbs: string; short: string; draws: readonly ChallengeName[] }[] = [
  { absorbs: "vk, public inputs", short: "vk, inputs", draws: [] },
  { absorbs: "[a] [b] [c]", short: "[a] [b] [c]", draws: ["beta", "gamma"] },
  { absorbs: "[z]", short: "[z]", draws: ["alpha"] },
  { absorbs: "[t_lo] [t_mid] [t_hi]", short: "[t] × 3", draws: ["zeta"] },
  { absorbs: "6 evaluations", short: "6 evaluations", draws: ["v"] },
  { absorbs: "[W_ζ] [W_ζω]", short: "[W_ζ] [W_ζω]", draws: ["u"] },
];

/** Where the transcript column sits, wide. */
const TX = { x0: 320, y0: 20, row: 40 };

/** The point a round's commitments fly to: its row in the column. */
function rowAnchor(round: number): Pt {
  return [TX.x0 + 5, TX.y0 + 26 + round * TX.row];
}

type TranscriptProps = {
  ctx: Ctx;
  /** The round drawn now, 1 to 5; rows before it are done. */
  round: number;
  /** The round's phases, each from 0 to 1: absorb, hash, its challenges drawn. */
  absorb: number;
  hash: number;
  drawn: number;
  /** The prover never draws u: the verifier does. */
  prover?: boolean;
  challenges?: Challenges;
};

function challengeText(name: ChallengeName, c: Challenges): string {
  return `${CHALLENGE_SYMBOL[name]} ${c[name]}`;
}

/** The transcript as a column: one row per round, its challenges under it. */
function TranscriptColumn({
  ctx,
  round,
  absorb,
  hash,
  drawn,
  prover = true,
  challenges,
}: TranscriptProps) {
  const tone = TONE[ctx.system];
  const c = challenges ?? ctx.data.prover;
  const last = TX.y0 + 26 + (ROWS.length - 1) * TX.row;
  // The hash's name shares the heading's line when both fit, and goes under it when not.
  const headSize = useTextSize(9.5);
  const headRoom =
    TX.x0 +
    textWidth("Transcript", headSize, { upper: true, tracking: 0.08 }) +
    8 +
    textWidth("Toy SHA-256", headSize, { mono: true });
  const hashY = headRoom <= TX.x0 + 148 ? TX.y0 : TX.y0 + headSize * 1.2;
  // A row's commitments in full when they fit the drawing, else in short.
  const rowSize = useTextSize(10);
  const absorbFits = (text: string) =>
    TX.x0 + 16 + textWidth(text, rowSize, { mono: true }) <= VIEW_W - 4;
  return (
    <g>
      <Eyebrow x={TX.x0} y={TX.y0}>
        Transcript
      </Eyebrow>
      <Label x={TX.x0 + 148} y={hashY} size={9.5} anchor="end" className="fill-ink-faint" mono>
        Toy SHA-256
      </Label>
      <path
        d={`M${TX.x0 + 5} ${TX.y0 + 14}V${last}`}
        strokeWidth={1}
        className="stroke-line-strong"
      />
      {ROWS.map((row, i) => {
        const [, y] = rowAnchor(i);
        const done = i < round || (i === 0 && round >= 1);
        const active = i === round;
        const shown = done ? 1 : active ? absorb : 0;
        const hashing = active && hash > 0 && hash < 1;
        const chips = done ? 1 : active ? drawn : 0;
        const proverU = prover && row.draws.includes("u");
        return (
          <g key={row.absorbs}>
            {hashing ? (
              <g className="hood-spin-slow">
                <circle
                  cx={TX.x0 + 5}
                  cy={y}
                  r={8}
                  fill="none"
                  strokeWidth={1.2}
                  strokeDasharray="3 3"
                  className={tone.stroke}
                />
              </g>
            ) : null}
            <circle
              cx={TX.x0 + 5}
              cy={y}
              r={3.5}
              strokeWidth={1}
              className={
                active
                  ? `${tone.fill} ${tone.stroke}`
                  : done
                    ? "fill-ink-faint stroke-ink-faint"
                    : "fill-surface stroke-line-strong"
              }
            />
            <Label
              x={TX.x0 + 16}
              y={y + 4}
              size={10}
              className={active ? "fill-ink" : "fill-ink-muted"}
              opacity={shown}
              mono
            >
              {absorbFits(row.absorbs) ? row.absorbs : row.short}
            </Label>
            {proverU ? (
              <Label
                x={TX.x0 + 16}
                y={y + 22}
                size={9.5}
                className="fill-ink-faint"
                opacity={shown}
              >
                u: drawn by the verifier
              </Label>
            ) : (
              row.draws.map((name, k) => (
                <Chip
                  key={name}
                  x={TX.x0 + 16 + k * 68}
                  y={y + 10}
                  w={62}
                  h={17}
                  fontSize={9.5}
                  opacity={chips}
                  box={active ? `${tone.soft} ${tone.stroke}` : "fill-surface stroke-line-strong"}
                  text="fill-ink"
                >
                  {challengeText(name, c)}
                </Chip>
              ))
            )}
          </g>
        );
      })}
    </g>
  );
}

/** Where the transcript strip sits, narrow: under the round. */
const STRIP = { x0: 14, y0: 312 };
const STRIP_BOX: HoodPanel["box"] = [8, 300, 472, 372];

/** The transcript as a strip: six challenge slots and what the round absorbs. */
function TranscriptStrip({
  ctx,
  round,
  absorb,
  hash,
  drawn,
  prover = true,
  challenges,
}: TranscriptProps) {
  const tone = TONE[ctx.system];
  const c = challenges ?? ctx.data.prover;
  const row = ROWS[round];
  // The prover never draws u: its strip has five slots, the verifier's six.
  const names = prover ? CHALLENGE_NAMES.filter((n) => n !== "u") : CHALLENGE_NAMES;
  const slot = 456 / names.length;
  return (
    <g>
      <Eyebrow x={STRIP.x0} y={STRIP.y0}>
        Transcript · toy SHA-256
      </Eyebrow>
      {names.map((name, i) => {
        const at = ROWS.findIndex((r) => r.draws.includes(name));
        const done = at < round;
        const active = at === round;
        const hashing = active && hash > 0 && hash < 1;
        const filled = done ? 1 : active ? drawn : 0;
        const x = STRIP.x0 + i * slot;
        return (
          <g key={name}>
            <rect
              x={x}
              y={STRIP.y0 + 10}
              width={slot - 6}
              height={24}
              rx={12}
              strokeWidth={1}
              strokeDasharray={filled > 0 ? undefined : "3 3"}
              className={
                hashing
                  ? `fill-none ${tone.stroke} hood-pulse`
                  : filled > 0
                    ? active
                      ? `${tone.soft} ${tone.stroke}`
                      : "fill-surface stroke-line-strong"
                    : "fill-none stroke-line"
              }
            />
            <Label
              x={x + (slot - 6) / 2}
              y={STRIP.y0 + 26}
              size={10}
              anchor="middle"
              className={filled > 0 ? "fill-ink" : "fill-ink-faint"}
              mono
            >
              {filled > 0 ? challengeText(name, c) : CHALLENGE_SYMBOL[name]}
            </Label>
          </g>
        );
      })}
      {row ? (
        <Label
          x={STRIP.x0}
          y={STRIP.y0 + 54}
          size={10.5}
          className="fill-ink-muted"
          opacity={absorb}
          mono
        >
          {`Absorbs ${row.short}`}
        </Label>
      ) : null}
    </g>
  );
}

/** A prover round's drawing: the round's own picture and the transcript, column or strip. */
function RoundSvg({
  title,
  desc,
  main,
  flights,
  transcript,
}: {
  title: string;
  desc: string;
  main: ReactNode;
  flights?: ReactNode;
  transcript: TranscriptProps;
}) {
  return (
    <HoodSvg
      title={title}
      desc={desc}
      panels={[
        { key: "main", box: [8, 6, 306, 296], node: main },
        {
          key: "transcript",
          box: STRIP_BOX,
          node: <TranscriptStrip {...transcript} />,
          maxScale: 1.05,
        },
      ]}
    >
      {main}
      <TranscriptColumn {...transcript} />
      {flights}
    </HoodSvg>
  );
}

// ---------------------------------------------------------------- gates

const SEL_X = [52, 76, 100, 124, 148] as const;
const SEL_NAMES = ["L", "R", "O", "M", "C"] as const;
const WIRE_X = [186, 214, 242] as const;
const PI_X = 274;
const CHECK_X = 300;
const ROW_Y0 = 74;
const ROW_H = 20;
const VISIBLE = 7;

function selText(k: number): string {
  return k === 0 ? "·" : k < 0 ? `−${-k}` : String(k);
}

function wireText(g: Gate, col: 0 | 1 | 2): string {
  const name = g.names[col];
  if (!name) return "·";
  if (name === "w" || name === "w²") return name;
  return String(col === 0 ? g.a : col === 1 ? g.b : g.c);
}

function piText(g: Gate): string {
  if (g.pi === 0n) return "·";
  return g.kind === "public" && g.where === "wallet" ? "−w" : `−${-g.pi}`;
}

/** Wire grid geometry: rows down a column (wide) or along a strip (narrow). */
/**
 * Where the wires go. A position is `column · n + row` for a domain of n rows;
 * the grid spreads the board's `rows` gates over its length and leaves out the
 * empty padding after them.
 */
interface WireLayout {
  cell(pos: number, n: number, rows: number): { x: number; y: number; w: number; h: number };
  /** Where a wire position's link leaves the grid. */
  port(pos: number, n: number, rows: number): Pt;
  arc(a: Pt, b: Pt): string;
}

/** The grid's length, in drawing units, along its rows. */
const WIRES_WIDE_SPAN = 238;
const WIRES_NARROW_SPAN = 448;

const WIRES_WIDE: WireLayout = {
  cell(pos, n, rows) {
    const col = Math.floor(pos / n);
    const step = WIRES_WIDE_SPAN / rows;
    return { x: 334 + col * 8, y: 34 + (pos % n) * step, w: 6, h: step * 0.7 };
  },
  port(pos, n, rows) {
    const step = WIRES_WIDE_SPAN / rows;
    return [358, 34 + (pos % n) * step + step * 0.35];
  },
  arc([x1, y1], [, y2]) {
    const bulge = Math.min(106, 7 + Math.abs(y2 - y1) * 0.5);
    return `M${n2(x1)} ${n2(y1)}C${n2(x1 + bulge)} ${n2(y1)} ${n2(x1 + bulge)} ${n2(y2)} ${n2(x1)} ${n2(y2)}`;
  },
};

const WIRES_NARROW: WireLayout = {
  cell(pos, n, rows) {
    const col = Math.floor(pos / n);
    const step = WIRES_NARROW_SPAN / rows;
    return { x: 17 + (pos % n) * step, y: 374 + col * 7, w: step * 0.74, h: 5 };
  },
  port(pos, n, rows) {
    const step = WIRES_NARROW_SPAN / rows;
    return [17 + (pos % n) * step + step * 0.37, 371];
  },
  arc([x1, y1], [x2]) {
    const bulge = Math.min(44, 5 + Math.abs(x2 - x1) * 0.26);
    return `M${n2(x1)} ${n2(y1)}C${n2(x1)} ${n2(y1 - bulge)} ${n2(x2)} ${n2(y1 - bulge)} ${n2(x2)} ${n2(y1)}`;
  },
};

function WireGrid({
  ctx,
  layout,
  done,
  broken,
  links,
}: {
  ctx: Ctx;
  layout: WireLayout;
  done: number;
  broken: number | null;
  /** The copy constraints' progress: all of them, faint, then the highlighted one. */
  links: number;
}) {
  const d = ctx.data;
  const tone = TONE[ctx.system];
  const n = d.gates.length;
  const rows = d.rows;
  const narrow = layout === WIRES_NARROW;
  const cycle = shownCycle(d);
  const faint: string[] = [];
  for (const c of d.cycles) {
    for (let k = 1; k < c.positions.length; k++) {
      faint.push(
        layout.arc(
          layout.port(c.positions[k - 1] ?? 0, n, rows),
          layout.port(c.positions[k] ?? 0, n, rows),
        ),
      );
    }
  }
  const shown = cycle?.positions ?? [];
  const lit = span(links, 0.35, 1);
  return (
    <g>
      <Eyebrow x={narrow ? 14 : 330} y={narrow ? 316 : 18}>
        Copy constraints
      </Eyebrow>
      {narrow
        ? null
        : (["a", "b", "c"] as const).map((name, col) => (
            <Label
              key={name}
              x={337 + col * 8}
              y={30}
              size={8}
              anchor="middle"
              className="fill-ink-faint"
              mono
              minor
            >
              {name}
            </Label>
          ))}
      {Array.from({ length: 3 * n }, (_, pos) => {
        const row = pos % n;
        // The padding's wires are empty and not drawn.
        if (row >= rows) return null;
        const name = d.gates[row]?.names[Math.floor(pos / n)] ?? "";
        const c = layout.cell(pos, n, rows);
        const bad = broken !== null && row === broken;
        const cls = bad
          ? "fill-danger"
          : row < done
            ? name
              ? tone.fill
              : "fill-line-strong"
            : "fill-line";
        return (
          <rect
            // A wire is its position in the table.
            // biome-ignore lint/suspicious/noArrayIndexKey: positional wires
            key={pos}
            x={n2(c.x)}
            y={n2(c.y)}
            width={c.w}
            height={c.h}
            className={cls}
            opacity={row < done || bad ? 1 : 0.7}
          />
        );
      })}
      {links > 0 ? (
        <path
          d={faint.join("")}
          fill="none"
          strokeWidth={0.5}
          className="stroke-ink-faint"
          opacity={n2(span(links, 0, 0.4) * 0.45)}
        />
      ) : null}
      {lit > 0 && cycle
        ? shown.slice(1).map((pos, k) => {
            const from = shown[k] ?? pos;
            const a = layout.port(from, n, rows);
            const b = layout.port(pos, n, rows);
            const t = stagger(lit, k, shown.length - 1, 0, 0.9, 0.5);
            return (
              <DrawPath
                key={`${from}-${pos}`}
                d={layout.arc(a, b)}
                t={t}
                strokeWidth={1.3}
                className={tone.stroke}
              />
            );
          })
        : null}
      {lit > 0 && cycle
        ? shown.map((pos) => {
            const c = layout.cell(pos, n, rows);
            const [px, py] = layout.port(pos, n, rows);
            return (
              <g key={`p${pos}`} opacity={n2(lit)}>
                <path
                  d={
                    narrow
                      ? `M${n2(c.x + c.w / 2)} ${n2(c.y)}V${n2(py)}`
                      : `M${n2(c.x + c.w)} ${n2(c.y + c.h / 2)}H${n2(px)}`
                  }
                  strokeWidth={1}
                  className={tone.stroke}
                />
                <circle cx={n2(px)} cy={n2(py)} r={1.8} className={tone.fill} />
              </g>
            );
          })
        : null}
      {cycle ? (
        <Label
          x={narrow ? 466 : 468}
          y={narrow ? 316 : 292}
          size={10}
          anchor="end"
          className={TONE[ctx.system].fill}
          opacity={lit}
          mono
        >
          {`${cycle.name} on ${cycle.positions.length} wires`}
        </Label>
      ) : null}
    </g>
  );
}

export function GatesDrawing({ ctx, frame }: P) {
  const p = frame.progress;
  const d = ctx.data;
  const tone = TONE[ctx.system];
  // The scan covers the board's gates; the padding after them is empty.
  const total = d.rows;
  const broken = d.firstBroken;
  const done = Math.min(evaluated(p, total, 0.04, 0.66), broken === null ? total : broken + 1);
  const stopped = broken !== null && done > broken;
  const cur = Math.max(0, done - 1);
  const current = d.gates[cur];
  const start = Math.max(0, Math.min(cur - 4, total - VISIBLE));
  const links = broken === null ? span(p, 0.68, 0.98) : 0;
  const header = span(p, 0, 0.08);

  const table = (
    <g>
      <Eyebrow x={16} y={18}>
        {current ? `Gate ${cur + 1} of ${total} · ${current.where}` : `${total} gates`}
      </Eyebrow>
      <g opacity={n2(header)}>
        <Eyebrow x={SEL_X[0] - 8} y={38}>
          Selectors
        </Eyebrow>
        <Eyebrow x={WIRE_X[0] - 8} y={38}>
          Wires
        </Eyebrow>
        <Eyebrow x={PI_X} y={38} anchor="middle">
          PI
        </Eyebrow>
        {SEL_NAMES.map((name, k) => (
          <Label
            key={name}
            x={SEL_X[k] ?? 0}
            y={54}
            size={10}
            anchor="middle"
            className="fill-ink-faint"
            mono
          >
            {name}
          </Label>
        ))}
        {(["a", "b", "c"] as const).map((name, k) => (
          <Label
            key={name}
            x={WIRE_X[k] ?? 0}
            y={54}
            size={10}
            anchor="middle"
            className="fill-ink-faint"
            mono
          >
            {name}
          </Label>
        ))}
        <path d="M16 60H312" strokeWidth={0.8} className="stroke-line" />
        <path d="M166 30V200" strokeWidth={0.8} className="stroke-line" />
      </g>
      {Array.from({ length: VISIBLE }, (_, k) => {
        const g = d.gates[start + k];
        if (!g) return null;
        const y = ROW_Y0 + k * ROW_H;
        const checked = g.index < done;
        const isCurrent = g.index === cur && done > 0;
        const bad = stopped && g.index === broken;
        const o = checked ? 1 : 0.32;
        return (
          <g key={g.index} opacity={n2(o * header)}>
            {isCurrent ? (
              <rect
                x={14}
                y={y - 13}
                width={300}
                height={18}
                rx={4}
                className={bad ? "fill-danger-soft" : tone.soft}
              />
            ) : null}
            <Label x={30} y={y} size={9.5} anchor="middle" className="fill-ink-faint" mono>
              {String(g.index + 1).padStart(3, "0")}
            </Label>
            {SEL_NAMES.map((name, j) => {
              const v = g.q[name];
              return (
                <Label
                  key={name}
                  x={SEL_X[j] ?? 0}
                  y={y}
                  size={10.5}
                  anchor="middle"
                  className={v === 0 ? "fill-ink-faint" : "fill-ink"}
                  mono
                >
                  {selText(v)}
                </Label>
              );
            })}
            {([0, 1, 2] as const).map((col) => (
              <Label
                key={col}
                x={WIRE_X[col]}
                y={y}
                size={10.5}
                anchor="middle"
                className={g.names[col] ? (bad ? "fill-danger" : tone.fill) : "fill-ink-faint"}
                mono
              >
                {wireText(g, col)}
              </Label>
            ))}
            <Label
              x={PI_X}
              y={y}
              size={10.5}
              anchor="middle"
              className={g.pi === 0n ? "fill-ink-faint" : "fill-ink"}
              mono
            >
              {piText(g)}
            </Label>
            {checked ? (
              bad ? (
                <CrossMark x={CHECK_X} y={y - 4} s={8} t={1} className="stroke-danger" />
              ) : (
                <CheckMark x={CHECK_X} y={y - 4} s={9} t={1} className="stroke-success" />
              )
            ) : null}
          </g>
        );
      })}
      {current && done > 0 ? (
        <g>
          <Label x={16} y={226} size={11} className="fill-ink-muted" mono>
            {current.symbolic}
          </Label>
          <Label x={16} y={252} size={15} className={stopped ? "fill-danger" : "fill-ink"} mono>
            {current.numeric}
          </Label>
          {stopped ? (
            <Label x={312} y={252} size={13} anchor="end" className="fill-danger" mono>
              ≠ 0
            </Label>
          ) : null}
        </g>
      ) : null}
      {stopped ? (
        <g>
          <Label x={16} y={276} size={11} className="fill-danger">
            {`Stops at gate ${(broken ?? 0) + 1} of ${total}: no valid witness.`}
          </Label>
          <Label x={16} y={292} size={11} className="fill-danger">
            No proof is made.
          </Label>
        </g>
      ) : (
        <Label x={16} y={284} size={10.5} className="fill-ink-faint" opacity={span(p, 0.62, 0.7)}>
          {`${done} of ${total} gates hold`}
        </Label>
      )}
    </g>
  );

  return (
    <HoodSvg
      title="Gate table and copy constraints"
      desc={describe.gates(ctx)}
      panels={[
        { key: "table", box: [8, 4, 316, 298], node: table },
        {
          key: "wires",
          box: [8, 304, 472, 396],
          node: (
            <WireGrid
              ctx={ctx}
              layout={WIRES_NARROW}
              done={done}
              broken={stopped ? broken : null}
              links={links}
            />
          ),
          maxScale: 1.02,
        },
      ]}
    >
      {table}
      <WireGrid
        ctx={ctx}
        layout={WIRES_WIDE}
        done={done}
        broken={stopped ? broken : null}
        links={links}
      />
    </HoodSvg>
  );
}

// ---------------------------------------------------------------- round 1

const LANES = [70, 142, 214] as const;
const LANE_X0 = 48;
const LANE_X1 = 292;
const TAU_X = 262;

/** A wire value's height in its lane: a square root, so small values and large ones both show. */
function laneY(center: number, v: bigint): number {
  const x = v > 64n ? 64 : Number(v < 0n ? 0n : v);
  return center + 24 - (Math.sqrt(x) / 8) * 48;
}

/** The column's points, and the blinded curve's points: the same values, a wiggle between them. */
function lanePoints(ctx: Ctx, col: 0 | 1 | 2, center: number) {
  const gates = ctx.data.gates;
  const n = gates.length;
  const dots: Pt[] = gates.map((g, i) => [
    LANE_X0 + (i * (LANE_X1 - LANE_X0)) / (n - 1),
    laneY(center, col === 0 ? g.a : col === 1 ? g.b : g.c),
  ]);
  const wiggle = seeded(hashString(`plonk-blind:${col}:${ctx.input.prover}`));
  const amp = 2.5 + wiggle() * 2.5;
  const phase = wiggle() * 6;
  const blinded: Pt[] = [];
  dots.forEach((pt, i) => {
    blinded.push(pt);
    const next = dots[i + 1];
    if (!next) return;
    const mid = (pt[1] + next[1]) / 2 + amp * Math.sin(i * 0.41 + phase);
    blinded.push([(pt[0] + next[0]) / 2, Math.min(center + 30, Math.max(center - 30, mid))]);
  });
  return { dots, blinded };
}

/** Where a polyline crosses the vertical line at x. */
function crossing(points: readonly Pt[], x: number): Pt {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Pt;
    const b = points[i] as Pt;
    if (a[0] <= x && b[0] >= x) {
      const t = b[0] === a[0] ? 0 : (x - a[0]) / (b[0] - a[0]);
      return [x, lerp(a[1], b[1], t)];
    }
  }
  return points[points.length - 1] ?? [x, 0];
}

export function Round1Drawing({ ctx, frame }: P) {
  const p = frame.progress;
  const tone = TONE[ctx.system];
  const names = ["a", "b", "c"] as const;
  const blindT = span(p, 0.34, 0.5);
  const tauT = span(p, 0.48, 0.58);
  const commitT = span(p, 0.56, 0.64);
  const lanes = LANES.map((center, k) => ({
    center,
    name: names[k] ?? "a",
    ...lanePoints(ctx, k as 0 | 1 | 2, center),
  }));
  const main = (
    <g>
      <Eyebrow x={16} y={18}>
        Wire polynomials, committed with KZG
      </Eyebrow>
      {lanes.map((lane, k) => {
        const dotsT = stagger(p, k, 3, 0, 0.16, 0.4);
        const curveT = stagger(p, k, 3, 0.1, 0.34, 0.5);
        const hit = crossing(lane.blinded, TAU_X);
        return (
          <g key={lane.name}>
            <path
              d={`M${LANE_X0} ${lane.center + 24}H${LANE_X1}`}
              strokeWidth={0.8}
              className="stroke-line"
            />
            <Label x={16} y={lane.center + 4} size={11} className="fill-ink-muted" mono>
              {`${lane.name}(X)`}
            </Label>
            <g opacity={n2(dotsT)}>
              {lane.dots.map(([x, y], i) => (
                <circle
                  // A dot is its row.
                  // biome-ignore lint/suspicious/noArrayIndexKey: positional rows
                  key={i}
                  cx={n2(x)}
                  cy={n2(y)}
                  r={1}
                  className="fill-ink-muted"
                />
              ))}
            </g>
            <g opacity={n2(1 - blindT * 0.75)}>
              <DrawPath
                d={smoothPath(lane.dots, 0.6)}
                t={curveT}
                strokeWidth={1}
                dashed={blindT > 0}
                className="stroke-ink-faint"
              />
            </g>
            {blindT > 0 ? (
              <path
                d={smoothPath(lane.blinded, 0.6)}
                fill="none"
                strokeWidth={1.3}
                opacity={n2(blindT)}
                className={tone.stroke}
              />
            ) : null}
            {commitT > 0 ? (
              <g opacity={n2(commitT)}>
                <circle cx={n2(hit[0])} cy={n2(hit[1])} r={4.5} className={tone.fill} />
                <Label
                  x={TAU_X + 9}
                  y={lane.center - 14}
                  size={11}
                  className="fill-ink font-medium"
                  mono
                >
                  {`[${lane.name}]`}
                </Label>
              </g>
            ) : null}
          </g>
        );
      })}
      <g opacity={n2(tauT)}>
        <path
          d={`M${TAU_X} 40V244`}
          strokeWidth={1}
          strokeDasharray="3 4"
          className="stroke-ink-muted"
        />
        <Label x={TAU_X} y={34} size={12} anchor="middle" className="fill-ink" mono>
          τ
        </Label>
      </g>
      <Label x={16} y={266} size={10.5} className="fill-ink-muted" opacity={blindT} mono>
        + (b₁X + b₂)·Z_H(X): zero on every row
      </Label>
      <Label x={16} y={284} size={10.5} className="fill-ink-faint" opacity={commitT}>
        τ is the setup's secret: [a] = a(τ)·G₁, a curve point
      </Label>
    </g>
  );
  const flights = lanes.map((lane, k) => (
    <Flight
      key={lane.name}
      a={crossing(lane.blinded, TAU_X)}
      b={rowAnchor(1)}
      t={stagger(p, k, 3, 0.64, 0.8, 0.5)}
      className={tone.fill}
    />
  ));
  return (
    <RoundSvg
      title="Round 1 · Wire commitments"
      desc={describe.round1(ctx)}
      main={main}
      flights={flights}
      transcript={{
        ctx,
        round: 1,
        absorb: span(p, 0.66, 0.8),
        hash: span(p, 0.8, 0.88),
        drawn: span(p, 0.86, 0.98),
      }}
    />
  );
}

// ---------------------------------------------------------------- round 2

export function Round2Drawing({ ctx, frame }: P) {
  const p = frame.progress;
  const tone = TONE[ctx.system];
  const z = ctx.data.z;
  const steps = z.length - 1;
  const cx = 160;
  const cy = 160;
  const r = 98;
  const at = (v: number) => polar(cx, cy, r, (360 * v) / TOY_P);
  const walk = span(p, 0.08, 0.8) * steps;
  const k = Math.min(steps, Math.floor(walk));
  const frac = k >= steps ? 0 : walk - k;
  const from = at(z[k] ?? 1);
  const to = at(z[Math.min(steps, k + 1)] ?? 1);
  const dot: Pt = [lerp(from[0], to[0], easeInOut(frac)), lerp(from[1], to[1], easeInOut(frac))];
  const old: Pt[][] = [];
  const recent: { a: Pt; b: Pt; age: number }[] = [];
  for (let j = 1; j <= k; j++) {
    const a = at(z[j - 1] ?? 1);
    const b = at(z[j] ?? 1);
    const age = k - j;
    if (age < 14) recent.push({ a, b, age });
    else old.push([a, b]);
  }
  const home = k >= steps;
  const commit = span(p, 0.8, 0.86);
  const value = home ? 1 : (z[k] ?? 1);
  const main = (
    <g>
      <Eyebrow x={16} y={18}>
        Grand product, in a toy field
      </Eyebrow>
      {Array.from({ length: 72 }, (_, i) => {
        const [x1, y1] = polar(cx, cy, r + 3, i * 5);
        const [x2, y2] = polar(cx, cy, r + (i % 6 === 0 ? 8 : 5), i * 5);
        return (
          <path
            // A tick is its angle.
            // biome-ignore lint/suspicious/noArrayIndexKey: positional ticks
            key={i}
            d={`M${n2(x1)} ${n2(y1)}L${n2(x2)} ${n2(y2)}`}
            strokeWidth={0.8}
            className="stroke-line-strong"
          />
        );
      })}
      <circle cx={cx} cy={cy} r={r} fill="none" strokeWidth={1} className="stroke-line-strong" />
      <Label x={cx} y={cy - r - 14} size={11} anchor="middle" className="fill-ink" mono>
        1
      </Label>
      {old.length > 0 ? (
        <path
          d={old.map((seg) => linePath(seg)).join("")}
          fill="none"
          strokeWidth={0.6}
          opacity={0.18}
          className={tone.stroke}
        />
      ) : null}
      {recent.map(({ a, b, age }) => (
        <path
          key={`${age}`}
          d={linePath([a, b])}
          fill="none"
          strokeWidth={1}
          opacity={n2(Math.max(0.2, 0.85 - age * 0.05))}
          className={tone.stroke}
        />
      ))}
      {walk > 0 ? (
        <circle cx={n2(dot[0])} cy={n2(dot[1])} r={4.5} className={tone.fill} />
      ) : (
        <circle cx={n2(at(1)[0])} cy={n2(at(1)[1])} r={4.5} className={tone.fill} />
      )}
      {home ? (
        <g>
          <circle
            cx={n2(at(1)[0])}
            cy={n2(at(1)[1])}
            r={10}
            fill="none"
            strokeWidth={1.4}
            className={`${tone.stroke} hood-pulse`}
          />
          <Label x={cx + 18} y={cy - r - 14} size={11} className={tone.fill}>
            Back to 1
          </Label>
        </g>
      ) : null}
      <Label x={cx} y={cy - 10} size={10.5} anchor="middle" className="fill-ink-faint" mono>
        {home ? `After row ${steps}` : `Row ${k}`}
      </Label>
      <Label x={cx} y={cy + 14} size={18} anchor="middle" className="fill-ink font-light" mono>
        {`z = ${value}`}
      </Label>
      <Label
        x={16}
        y={284}
        size={10.5}
        className="fill-ink-muted"
        opacity={span(p, 0.04, 0.14)}
        mono
      >
        z · (w + β·id + γ) / (w + β·σ(id) + γ)
      </Label>
      {commit > 0 ? (
        <Label
          x={cx - 16}
          y={cy - r - 14}
          size={11}
          anchor="end"
          className="fill-ink font-medium"
          opacity={commit}
          mono
        >
          [z]
        </Label>
      ) : null}
    </g>
  );
  return (
    <RoundSvg
      title="Round 2 · Grand product z"
      desc={describe.round2(ctx)}
      main={main}
      flights={<Flight a={at(1)} b={rowAnchor(2)} t={span(p, 0.84, 0.92)} className={tone.fill} />}
      transcript={{
        ctx,
        round: 2,
        absorb: span(p, 0.84, 0.92),
        hash: span(p, 0.92, 0.96),
        drawn: span(p, 0.95, 1),
      }}
    />
  );
}

// ---------------------------------------------------------------- round 3

const TERMS = [
  { name: "Gate checks", amp: 9, env: 0.8 },
  { name: "α · permutation", amp: 7, env: 1.6 },
  { name: "α² · z starts at 1", amp: 5, env: 2.4 },
] as const;
const WAVE_X0 = 132;
const WAVE_X1 = 296;
const WAVE_STEP = (WAVE_X1 - WAVE_X0) / 8;

function wave(amp: number, env: number, y: number, k = 1): Pt[] {
  return Array.from({ length: 81 }, (_, i) => {
    const x = WAVE_X0 + ((WAVE_X1 - WAVE_X0) * i) / 80;
    const u = (x - WAVE_X0) / WAVE_STEP;
    return [x, y - k * amp * Math.sin(Math.PI * u) * (0.6 + 0.4 * Math.cos(u * env))] as Pt;
  });
}

export function Round3Drawing({ ctx, frame }: P) {
  const p = frame.progress;
  const tone = TONE[ctx.system];
  const q = ctx.data.drawn.quotient;
  const merge = easeInOut(span(p, 0.2, 0.32));
  const divide = span(p, 0.32, 0.4);
  const strip = span(p, 0.36, 0.54);
  const cut = span(p, 0.54, 0.62);
  const apart = easeInOut(span(p, 0.6, 0.74));
  const commit = easeInOut(span(p, 0.74, 0.8));
  const sumY = 132;
  const stripY = 184;
  const x0 = 16;
  const width = 280;
  const third = width / 3;
  const per = Math.ceil(q.length / 3);
  const partNames = ["t_lo", "t_mid", "t_hi"] as const;
  const rowY = (k: number) => 224 + k * 26;
  const termY = (k: number) => 44 + k * 26;
  const sum = TERMS.reduce<Pt[]>((acc, t, k) => {
    const w = wave(t.amp, t.env, 0);
    return w.map(([x, y], i) => [x, (acc[i]?.[1] ?? 0) + y + (k === 2 ? sumY : 0)] as Pt);
  }, []);
  const main = (
    <g>
      <Eyebrow x={16} y={18}>
        Quotient by the vanishing polynomial
      </Eyebrow>
      {TERMS.map((t, k) => {
        const y = termY(k);
        const shown = stagger(p, k, 3, 0, 0.18, 0.5);
        const yy = lerp(y, sumY, merge);
        return (
          <g key={t.name} opacity={n2(shown)}>
            <Label x={16} y={y + 4} size={10.5} className="fill-ink-muted">
              {t.name}
            </Label>
            <g opacity={n2(1 - merge * 0.55)}>
              <path d={`M${WAVE_X0} ${y}H${WAVE_X1}`} strokeWidth={0.6} className="stroke-line" />
              <path
                d={smoothPath(wave(t.amp, t.env, y))}
                fill="none"
                strokeWidth={1}
                className="stroke-ink-muted"
              />
            </g>
            {merge > 0 && merge < 1 ? (
              <path
                d={smoothPath(wave(t.amp, t.env, yy))}
                fill="none"
                strokeWidth={1}
                opacity={n2(1 - merge)}
                className="stroke-ink-muted"
              />
            ) : null}
          </g>
        );
      })}
      {merge > 0 ? (
        <g opacity={n2(merge)}>
          <path
            d={`M${WAVE_X0} ${sumY}H${WAVE_X1}`}
            strokeWidth={0.8}
            className="stroke-line-strong"
          />
          <path d={smoothPath(sum)} fill="none" strokeWidth={1.5} className={tone.stroke} />
          {Array.from({ length: 9 }, (_, i) => (
            <circle
              // A zero is its domain point.
              // biome-ignore lint/suspicious/noArrayIndexKey: positional zeros
              key={i}
              cx={n2(WAVE_X0 + i * WAVE_STEP)}
              cy={sumY}
              r={2}
              className={tone.fill}
            />
          ))}
          <Label x={16} y={sumY - 2} size={10.5} className="fill-ink">
            Sum: zero on H
          </Label>
        </g>
      ) : null}
      {divide > 0 ? (
        <Chip
          x={16}
          y={sumY + 8}
          w={76}
          h={18}
          fontSize={10}
          opacity={divide}
          box={`${tone.soft} ${tone.stroke}`}
        >
          ÷ Z_H(X)
        </Chip>
      ) : null}
      {strip > 0 ? (
        <Label
          x={296}
          y={stripY - 24}
          size={10}
          anchor="end"
          className="fill-ink-faint"
          opacity={strip}
          mono
        >
          {apart > 0 ? "3 parts, degree < n + 2 each" : `t: ${q.length} coefficients`}
        </Label>
      ) : null}
      {q.map((h, i) => {
        const shown = span(strip, i / q.length - 0.05, i / q.length + 0.05);
        if (shown <= 0) return null;
        const part = Math.min(2, Math.floor(i / per));
        const local = i - part * per;
        const xStrip = x0 + (i * width) / q.length;
        const xRow = x0 + (local * third) / per;
        const x = lerp(xStrip, xRow, apart);
        const y = lerp(stripY, rowY(part), apart);
        const hh = Math.abs(h) * (16 - apart * 6);
        return (
          <rect
            // A coefficient is its degree.
            // biome-ignore lint/suspicious/noArrayIndexKey: positional coefficients
            key={i}
            x={n2(x)}
            y={n2(h > 0 ? y - hh : y)}
            width={0.55}
            height={n2(Math.max(0.4, hh))}
            className={part === 1 ? tone.fill : "fill-ink-muted"}
            opacity={n2(shown * (part === 1 ? 0.9 : 0.75) * (1 - commit * 0.45))}
          />
        );
      })}
      {cut > 0 && apart < 1
        ? [1, 2].map((k) => (
            <path
              key={k}
              d={`M${n2(x0 + k * third)} ${stripY - 18}V${stripY + 18}`}
              strokeWidth={1}
              strokeDasharray="2 3"
              opacity={n2(cut * (1 - apart))}
              className="stroke-ink"
            />
          ))
        : null}
      {partNames.map((name, k) => (
        <g key={name} opacity={n2(apart)}>
          {commit > 0 ? (
            <circle
              cx={n2(x0 + third + 10)}
              cy={rowY(k)}
              r={4.5}
              opacity={n2(commit)}
              className={tone.fill}
            />
          ) : null}
          <Label
            x={x0 + third + 22}
            y={rowY(k) + 4}
            size={11}
            className={commit > 0.5 ? "fill-ink font-medium" : "fill-ink-muted"}
            mono
          >
            {commit > 0.5 ? `[${name}]` : name}
          </Label>
        </g>
      ))}
    </g>
  );
  return (
    <RoundSvg
      title="Round 3 · Quotient t"
      desc={describe.round3(ctx)}
      main={main}
      flights={partNames.map((name, k) => (
        <Flight
          key={name}
          a={[x0 + third + 10, rowY(k)]}
          b={rowAnchor(3)}
          t={stagger(p, k, 3, 0.8, 0.9, 0.5)}
          className={tone.fill}
        />
      ))}
      transcript={{
        ctx,
        round: 3,
        absorb: span(p, 0.8, 0.9),
        hash: span(p, 0.9, 0.95),
        drawn: span(p, 0.94, 1),
      }}
    />
  );
}

// ---------------------------------------------------------------- round 4

const EVAL_LANES = [
  { key: "a", label: "a", value: "a" },
  { key: "b", label: "b", value: "b" },
  { key: "c", label: "c", value: "c" },
  { key: "s1", label: "σ₁", value: "s1" },
  { key: "s2", label: "σ₂", value: "s2" },
  { key: "z", label: "z", value: "zw" },
] as const;
const ZETA_X = 176;
const ZETA_W_X = 202;
const CURVE_X0 = 40;
const CURVE_X1 = 236;

/** A seeded smooth curve for a lane, as a function of x. */
function laneCurve(seed: string): (x: number) => number {
  const next = seeded(hashString(seed));
  const parts = Array.from({ length: 3 }, (_, k) => ({
    a: (0.5 + next() * 0.5) / (k + 1),
    f: 1 + k * 1.4 + next(),
    ph: next() * 6.3,
  }));
  return (x: number) => {
    const u = (x - CURVE_X0) / (CURVE_X1 - CURVE_X0);
    return parts.reduce((s, q) => s + q.a * Math.sin(u * q.f * 3.14 + q.ph), 0) / 1.5;
  };
}

export function Round4Drawing({ ctx, frame }: P) {
  const p = frame.progress;
  const tone = TONE[ctx.system];
  const e = ctx.data.evaluations;
  const sweep = easeInOut(span(p, 0.18, 0.34));
  const lineX = lerp(CURVE_X0, ZETA_X, sweep);
  const laneY = (i: number) => 48 + i * 36;
  const points = EVAL_LANES.map((lane, i) => {
    const f = laneCurve(`plonk-eval:${lane.key}`);
    const y0 = laneY(i);
    const x = lane.key === "z" ? ZETA_W_X : ZETA_X;
    return { lane, f, y0, x, pt: [x, y0 - f(x) * 11] as Pt };
  });
  const main = (
    <g>
      <Eyebrow x={16} y={18}>
        Evaluations at one random point
      </Eyebrow>
      {points.map(({ lane, f, y0, pt }, i) => {
        const shown = stagger(p, i, 6, 0, 0.2, 0.6);
        const hit = stagger(p, i, 6, 0.34, 0.62, 0.4);
        const curve: Pt[] = Array.from({ length: 49 }, (_, k) => {
          const x = CURVE_X0 + ((CURVE_X1 - CURVE_X0) * k) / 48;
          return [x, y0 - f(x) * 11];
        });
        return (
          <g key={lane.key} opacity={n2(shown)}>
            <Label x={16} y={y0 + 4} size={11} className="fill-ink-muted" mono>
              {lane.label}
            </Label>
            <path
              d={smoothPath(curve)}
              fill="none"
              strokeWidth={1.1}
              className={hit > 0 ? "stroke-ink-muted" : "stroke-ink-faint"}
            />
            {hit > 0 ? (
              <g opacity={n2(hit)}>
                <circle cx={n2(pt[0])} cy={n2(pt[1])} r={3.5} className={tone.fill} />
                <Chip
                  x={244}
                  y={y0 - 9}
                  w={56}
                  h={18}
                  fontSize={10.5}
                  box={`${tone.soft} ${tone.stroke}`}
                >
                  {String(e[lane.value])}
                </Chip>
              </g>
            ) : null}
          </g>
        );
      })}
      {sweep > 0 ? (
        <g>
          <path
            d={`M${n2(lineX)} 30V${laneY(4) + 16}`}
            strokeWidth={1}
            strokeDasharray="3 4"
            className="stroke-ink-muted"
          />
          <Label x={lineX} y={28} size={12} anchor="middle" className="fill-ink" mono>
            ζ
          </Label>
          <path
            d={`M${n2(lineX + (ZETA_W_X - ZETA_X) * sweep)} ${laneY(5) - 16}V${laneY(5) + 16}`}
            strokeWidth={1}
            strokeDasharray="3 4"
            className="stroke-ink-muted"
          />
          <Label
            x={lineX + (ZETA_W_X - ZETA_X) * sweep}
            y={laneY(5) + 30}
            size={11}
            anchor="middle"
            className="fill-ink"
            mono
          >
            ζω
          </Label>
        </g>
      ) : null}
      <Chip
        x={16}
        y={262}
        w={84}
        h={18}
        fontSize={10}
        opacity={span(p, 0.2, 0.3)}
        text="fill-ink-muted"
      >
        {`ζ = ${ctx.data.prover.zeta}`}
      </Chip>
      <Label x={112} y={275} size={10} className="fill-ink-faint" opacity={span(p, 0.6, 0.7)}>
        Six numbers, toy field values
      </Label>
    </g>
  );
  return (
    <RoundSvg
      title="Round 4 · Evaluations at ζ"
      desc={describe.round4(ctx)}
      main={main}
      flights={points.map(({ lane, y0 }, i) => (
        <Flight
          key={lane.key}
          a={[272, y0]}
          b={rowAnchor(4)}
          t={stagger(p, i, 6, 0.62, 0.82, 0.6)}
          className={tone.fill}
        />
      ))}
      transcript={{
        ctx,
        round: 4,
        absorb: span(p, 0.64, 0.82),
        hash: span(p, 0.82, 0.9),
        drawn: span(p, 0.88, 0.98),
      }}
    />
  );
}

// ---------------------------------------------------------------- round 5

/** A seeded smooth function on [0, 1], its derivative, and its quotient by (u − u₀). */
function opening(seed: string, u0: number) {
  const next = seeded(hashString(seed));
  const parts = Array.from({ length: 3 }, (_, k) => ({
    a: (0.6 + next() * 0.4) / (k + 1),
    f: 1.2 + k * 1.3 + next() * 0.6,
    ph: next() * 6.3,
  }));
  const f = (u: number) => parts.reduce((s, q) => s + q.a * Math.sin(u * q.f * Math.PI + q.ph), 0);
  const df = (u: number) =>
    parts.reduce((s, q) => s + q.a * q.f * Math.PI * Math.cos(u * q.f * Math.PI + q.ph), 0);
  const q = (u: number) => (Math.abs(u - u0) < 1e-4 ? df(u0) : (f(u) - f(u0)) / (u - u0));
  return { f, q, f0: f(u0) };
}

export function Round5Drawing({ ctx, frame }: P) {
  const p = frame.progress;
  const tone = TONE[ctx.system];
  const draw = span(p, 0, 0.16);
  const claim = span(p, 0.12, 0.24);
  const shift = easeInOut(span(p, 0.24, 0.4));
  const divide = easeInOut(span(p, 0.4, 0.6));
  const commit = span(p, 0.6, 0.7);
  const X0 = 40;
  const X1 = 290;
  const tauU = 0.9;
  const tauX = lerp(X0, X1, tauU);
  const lanes = [
    { key: "wzeta", top: 44, u0: 0.58, point: "ζ", name: "W_ζ", poly: "f(X) − f(ζ)" },
    { key: "wzetaw", top: 168, u0: 0.72, point: "ζω", name: "W_ζω", poly: "z(X) − z(ζω)" },
  ] as const;
  const shapes = lanes.map((lane) => {
    const o = opening(`plonk-open:${lane.key}`, lane.u0);
    const S = 60;
    const us = Array.from({ length: S + 1 }, (_, i) => i / S);
    const fmax = Math.max(...us.map((u) => Math.abs(o.f(u) - o.f0)), Math.abs(o.f0), 1e-6);
    const qmax = Math.max(...us.map((u) => Math.abs(o.q(u))), 1e-6);
    const mid = lane.top + 42;
    const yAt = (u: number) =>
      lerp(mid - ((o.f(u) - o.f0 * shift) / fmax) * 30, mid - (o.q(u) / qmax) * 30, divide);
    const pts = us.map((u) => [lerp(X0, X1, u), yAt(u)] as Pt);
    const zx = lerp(X0, X1, lane.u0);
    const claimY = mid - ((o.f0 - o.f0 * shift) / fmax) * 30;
    // The commitment: the quotient's value at τ, hidden in a curve point, as in round 1.
    const hit: Pt = [tauX, yAt(tauU)];
    return { lane, pts, mid, zx, claimY, hit };
  });
  const main = (
    <g>
      <Eyebrow x={16} y={18}>
        KZG opening proofs
      </Eyebrow>
      {shapes.map(({ lane, pts, mid, zx, claimY, hit }) => (
        <g key={lane.key}>
          <Label x={16} y={lane.top + 4} size={11} className="fill-ink-muted" mono>
            {divide > 0.5 ? `(${lane.poly}) ÷ (X − ${lane.point})` : lane.poly}
          </Label>
          <path d={`M${X0} ${mid}H${X1}`} strokeWidth={0.8} className="stroke-line-strong" />
          <DrawPath
            d={smoothPath(pts)}
            t={draw}
            strokeWidth={1.4}
            className={divide > 0 ? tone.stroke : "stroke-ink-muted"}
          />
          {claim > 0 && divide < 1 ? (
            <g opacity={n2(claim * (1 - divide))}>
              <path
                d={`M${X0} ${n2(claimY)}H${X1}`}
                strokeWidth={1}
                strokeDasharray="3 4"
                className="stroke-ink-faint"
              />
              <path
                d={`M${n2(zx)} ${mid - 36}V${mid + 36}`}
                strokeWidth={0.8}
                className="stroke-line-strong"
              />
              <circle cx={n2(zx)} cy={n2(claimY)} r={3.5} className={tone.fill} />
              <Label x={zx} y={mid + 50} size={11} anchor="middle" className="fill-ink" mono>
                {lane.point}
              </Label>
            </g>
          ) : null}
          {commit > 0 ? (
            <g opacity={n2(commit)}>
              <path
                d={`M${n2(tauX)} ${mid - 38}V${mid + 38}`}
                strokeWidth={1}
                strokeDasharray="3 4"
                className="stroke-ink-muted"
              />
              <Label x={tauX} y={mid + 52} size={11} anchor="middle" className="fill-ink" mono>
                τ
              </Label>
              <circle cx={n2(hit[0])} cy={n2(hit[1])} r={4.5} className={tone.fill} />
              <Label
                x={tauX - 10}
                y={mid - 26}
                size={11}
                anchor="end"
                className="fill-ink font-medium"
                mono
              >
                {`[${lane.name}]`}
              </Label>
            </g>
          ) : null}
        </g>
      ))}
      <Label x={16} y={290} size={10.5} className="fill-ink-faint" opacity={span(p, 0.3, 0.45)}>
        f(X) − f(point) divides by (X − point) exactly
      </Label>
    </g>
  );
  return (
    <RoundSvg
      title="Round 5 · Opening proofs"
      desc={describe.round5()}
      main={main}
      flights={shapes.map(({ lane, hit }, k) => (
        <Flight
          key={lane.key}
          a={hit}
          b={rowAnchor(5)}
          t={stagger(p, k, 2, 0.7, 0.85, 0.5)}
          className={tone.fill}
        />
      ))}
      transcript={{
        ctx,
        round: 5,
        absorb: span(p, 0.72, 0.86),
        hash: 0,
        drawn: 0,
      }}
    />
  );
}

// ---------------------------------------------------------------- proof

const POINT_CHIPS = [
  "[a]",
  "[b]",
  "[c]",
  "[z]",
  "[t_lo]",
  "[t_mid]",
  "[t_hi]",
  "[W_ζ]",
  "[W_ζω]",
] as const;
const EVAL_CHIPS = [
  { label: "a(ζ)", key: "a" },
  { label: "b(ζ)", key: "b" },
  { label: "c(ζ)", key: "c" },
  { label: "σ₁(ζ)", key: "s1" },
  { label: "σ₂(ζ)", key: "s2" },
  { label: "z(ζω)", key: "zw" },
] as const;

export function ProofDrawing({ ctx, frame }: P) {
  const p = frame.progress;
  const tone = TONE[ctx.system];
  const e = ctx.data.evaluations;
  const pack = span(p, 0.36, 0.7);
  const small = span(p, 0.74, 0.9);
  const x0 = 24;
  const k = 432 / 768;
  const chipXY = (i: number): Pt => [24 + (i % 3) * 72, 34 + Math.floor(i / 3) * 30];
  const evalXY = (i: number): Pt => [256 + (i % 2) * 108, 34 + Math.floor(i / 2) * 30];
  const segments = [
    ...POINT_CHIPS.map((label, i) => ({
      key: label,
      bytes: 64,
      small: 32,
      from: chipXY(i),
      point: true,
    })),
    ...EVAL_CHIPS.map((c, i) => ({
      key: c.label,
      bytes: 32,
      small: 32,
      from: evalXY(i),
      point: false,
    })),
  ];
  let at = x0;
  const big = segments.map((s) => {
    const x = at;
    at += s.bytes * k;
    return x;
  });
  let at2 = x0;
  const compact = segments.map((s) => {
    const x = at2;
    at2 += s.small * k;
    return x;
  });
  const pointsNode = (
    <g>
      <Eyebrow x={24} y={20}>
        9 points in G1
      </Eyebrow>
      {POINT_CHIPS.map((label, i) => {
        const [x, y] = chipXY(i);
        return (
          <Chip
            key={label}
            x={x}
            y={y}
            w={66}
            h={22}
            fontSize={10.5}
            opacity={stagger(p, i, 9, 0, 0.3, 0.6)}
            box={`${tone.soft} ${tone.stroke}`}
          >
            {label}
          </Chip>
        );
      })}
    </g>
  );
  const evalsNode = (
    <g>
      <Eyebrow x={256} y={20}>
        6 field elements
      </Eyebrow>
      {EVAL_CHIPS.map((c, i) => {
        const [x, y] = evalXY(i);
        return (
          <Chip
            key={c.label}
            x={x}
            y={y}
            w={102}
            h={22}
            fontSize={10.5}
            opacity={stagger(p, i, 6, 0.1, 0.36, 0.6)}
            box="fill-surface stroke-line-strong"
          >
            {`${c.label} ${e[c.key]}`}
          </Chip>
        );
      })}
    </g>
  );
  const pointBytes = 9 * 64 * k;
  const stripNode = (
    <g>
      <Eyebrow x={x0} y={150} opacity={span(p, 0.34, 0.44)}>
        snarkjs layout
      </Eyebrow>
      <g opacity={n2(span(p, 0.34, 0.44))}>
        {segments.map((s, i) => {
          const x = big[i] ?? x0;
          const w = s.bytes * k;
          const filled = stagger(pack, i, segments.length, 0, 1, 0.7);
          return (
            <g key={s.key}>
              <rect
                x={n2(x + 0.5)}
                y={160}
                width={n2(w - 1)}
                height={22}
                rx={2.5}
                className={s.point ? tone.soft : "fill-sunken"}
              />
              <rect
                x={n2(x + 0.5)}
                y={160}
                width={n2(Math.max(0, (w - 1) * filled))}
                height={22}
                rx={2.5}
                className={s.point ? tone.fill : "fill-ink-muted"}
              />
            </g>
          );
        })}
        <path
          d={`M${x0} 190V196H${n2(x0 + pointBytes - 2)}V190`}
          fill="none"
          strokeWidth={0.8}
          className="stroke-line-strong"
        />
        <path
          d={`M${n2(x0 + pointBytes + 2)} 190V196H${n2(x0 + 432)}V190`}
          fill="none"
          strokeWidth={0.8}
          className="stroke-line-strong"
        />
        <Label x={x0} y={210} size={10.5} className="fill-ink-muted" mono>
          9 × 64 B
        </Label>
        <Label x={x0 + pointBytes + 2} y={210} size={10.5} className="fill-ink-muted" mono>
          6 × 32 B
        </Label>
        <Label x={x0 + 432} y={150} size={12} anchor="end" className="fill-ink" mono>
          768 B
        </Label>
      </g>
      <g opacity={n2(small)}>
        {segments.map((s, i) => (
          <rect
            key={`c${s.key}`}
            x={n2((compact[i] ?? x0) + 0.5)}
            y={232}
            width={n2(s.small * k - 1)}
            height={16}
            rx={2.5}
            strokeWidth={1}
            className={`fill-none ${s.point ? tone.stroke : "stroke-ink-faint"}`}
          />
        ))}
        <Label x={x0 + 480 * k + 10} y={244} size={11} className="fill-ink-muted" mono>
          480 B compressed
        </Label>
      </g>
      <Label
        x={456}
        y={284}
        size={10}
        anchor="end"
        className="fill-ink-faint"
        opacity={span(p, 0.9, 1)}
      >
        Points drawn, not computed · spec 15.4: under 1 KB
      </Label>
    </g>
  );
  const flights = segments.map((s, i) => {
    const t = stagger(pack, i, segments.length, 0, 1, 0.7);
    if (t <= 0 || t >= 1) return null;
    const to: Pt = [(big[i] ?? x0) + (s.bytes * k) / 2, 171];
    const from: Pt = [s.from[0] + (s.point ? 33 : 51), s.from[1] + 11];
    const q = easeInOut(t);
    return (
      <circle
        key={`f${s.key}`}
        cx={n2(lerp(from[0], to[0], q))}
        cy={n2(lerp(from[1], to[1], q))}
        r={3.5}
        className={s.point ? tone.fill : "fill-ink-muted"}
      />
    );
  });
  return (
    <HoodSvg
      title="Commitments and evaluations"
      desc={describe.proof()}
      panels={[
        { key: "points", box: [16, 6, 240, 128], node: pointsNode },
        { key: "evals", box: [248, 6, 470, 128], node: evalsNode },
        { key: "strip", box: [16, 138, 466, 292], node: stripNode },
      ]}
    >
      {pointsNode}
      {evalsNode}
      {stripNode}
      {flights}
    </HoodSvg>
  );
}

// ---------------------------------------------------------------- the transcript, replayed

export function TranscriptDrawing({ ctx, frame }: P) {
  const p = frame.progress;
  const d = ctx.data;
  const tone = TONE[ctx.system];
  const copied = copiedOf(ctx);
  const live = ctx.mode === "live";
  const givens = d.publicInputs.slice(0, -1);
  const chipT = (i: number) => stagger(p, i, d.publicInputs.length + 1, 0, 0.22, 0.6);
  const rowT = (i: number) => stagger(p, i, 6, 0.34, 0.72, 0.4);
  const piT = span(p, 0.74, 0.92);
  const v = d.verifier;
  const pr = d.prover;
  const walletHex = shortHex(hex(copied ? d.senderWallet : d.wallet), 3, 3);
  const inputs = (
    <g>
      <Eyebrow x={16} y={18}>
        Built by the program
      </Eyebrow>
      {givens.map((g, i) => (
        <Chip
          key={g.label}
          x={16 + (i % 2) * 90}
          y={30 + Math.floor(i / 2) * 28}
          w={82}
          h={22}
          fontSize={10.5}
          opacity={chipT(i)}
          box="fill-surface stroke-line-strong"
        >
          {`${g.label} = ${g.value}`}
        </Chip>
      ))}
      <Chip
        x={16}
        y={30 + Math.ceil(givens.length / 2) * 28}
        w={172}
        h={22}
        fontSize={10.5}
        opacity={chipT(givens.length)}
        box={copied ? "fill-danger-soft stroke-danger" : "fill-surface stroke-line-strong"}
      >
        {`w = ${walletHex}`}
      </Chip>
      {copied ? (
        <Label
          x={16}
          y={30 + Math.ceil(givens.length / 2) * 28 + 38}
          size={10.5}
          className="fill-danger"
          opacity={span(p, 0.2, 0.3)}
        >
          {live ? "Not the proof's inputs" : "The signer is wallet B"}
        </Label>
      ) : null}
      <Eyebrow x={16} y={206} opacity={chipT(givens.length + 1)}>
        From the proof
      </Eyebrow>
      <Chip
        x={16}
        y={216}
        w={82}
        h={22}
        fontSize={10.5}
        opacity={chipT(givens.length + 1)}
        box={`${tone.soft} ${tone.stroke}`}
      >
        9 points
      </Chip>
      <Chip
        x={106}
        y={216}
        w={82}
        h={22}
        fontSize={10.5}
        opacity={chipT(givens.length + 1)}
        box="fill-surface stroke-line-strong"
      >
        6 values
      </Chip>
    </g>
  );
  const colX = copied ? 248 : 264;
  const table = (
    <g>
      <Eyebrow x={214} y={18}>
        Challenges, replayed
      </Eyebrow>
      {copied ? (
        <Label x={420} y={36} size={9.5} anchor="middle" className="fill-ink-faint">
          {live ? "The proof's" : "Made for A"}
        </Label>
      ) : null}
      {CHALLENGE_NAMES.map((name, i) => {
        const y = 46 + i * 24;
        const t = rowT(i);
        const differs = pr[name] !== v[name];
        return (
          <g key={name} opacity={n2(t)}>
            <Label x={218} y={y + 4} size={12} className="fill-ink" mono>
              {CHALLENGE_SYMBOL[name]}
            </Label>
            <Chip
              x={colX}
              y={y - 9}
              w={90}
              h={18}
              fontSize={10.5}
              box={
                copied && differs ? "fill-danger-soft stroke-danger" : `${tone.soft} ${tone.stroke}`
              }
            >
              {String(v[name])}
            </Chip>
            {copied ? (
              <>
                <Label
                  x={colX + 104}
                  y={y + 4}
                  size={11}
                  anchor="middle"
                  className={differs ? "fill-danger" : "fill-ink-faint"}
                  mono
                >
                  {differs ? "≠" : "="}
                </Label>
                <Chip
                  x={376}
                  y={y - 9}
                  w={88}
                  h={18}
                  fontSize={10.5}
                  text="fill-ink-muted"
                  box="fill-surface stroke-line"
                >
                  {String(pr[name])}
                </Chip>
              </>
            ) : (
              <CheckMark x={colX + 108} y={y} s={9} t={t} className="stroke-success" />
            )}
          </g>
        );
      })}
      {copied ? (
        <Label x={214} y={196} size={10} className="fill-ink-faint" opacity={rowT(5)}>
          u hashes only the two openings
        </Label>
      ) : (
        <Label x={214} y={196} size={10} className="fill-ink-faint" opacity={rowT(5)}>
          The same as the prover's
        </Label>
      )}
    </g>
  );
  const piNode = (
    <g opacity={n2(piT)}>
      <Eyebrow x={214} y={222}>
        Evaluated by the program
      </Eyebrow>
      <Chip x={214} y={232} w={120} h={20} fontSize={10} text="fill-ink-muted">
        {`Z_H(ζ) ${d.atZeta.verifier.zh}`}
      </Chip>
      <Chip x={342} y={232} w={120} h={20} fontSize={10} text="fill-ink-muted">
        {`L₁(ζ) ${d.atZeta.verifier.l1}`}
      </Chip>
      <Chip
        x={214}
        y={260}
        w={120}
        h={22}
        fontSize={11}
        box={copied ? "fill-danger-soft stroke-danger" : `${tone.soft} ${tone.stroke}`}
      >
        {`PI(ζ) ${d.atZeta.verifier.pi}`}
      </Chip>
      <Label x={342} y={275} size={10} className={copied ? "fill-danger" : "fill-ink-faint"} mono>
        {copied ? `${live ? "The proof's" : "For A"}: ${d.atZeta.prover.pi}` : "−Σ xᵢ·Lᵢ(ζ)"}
      </Label>
    </g>
  );
  const flights = d.publicInputs.map((g, i) => {
    const from: Pt = [16 + (i % 2) * 90 + 41, 41 + Math.floor(i / 2) * 28];
    return (
      <Flight
        key={`f${g.label}`}
        a={from}
        b={[218, 50]}
        t={stagger(p, i, d.publicInputs.length, 0.18, 0.36, 0.5)}
        className={i === d.publicInputs.length - 1 && copied ? "fill-danger" : tone.fill}
      />
    );
  });
  return (
    <HoodSvg
      title="Transcript replayed"
      desc={describe.transcript(ctx)}
      panels={[
        { key: "inputs", box: [10, 6, 196, 244], node: inputs },
        { key: "table", box: [208, 6, 470, 202], node: table },
        { key: "pi", box: [208, 208, 470, 288], node: piNode },
      ]}
    >
      {inputs}
      {table}
      {piNode}
      {flights}
    </HoodSvg>
  );
}

// ---------------------------------------------------------------- commitments combined

const D_TERMS = [
  "[q_M]·ab",
  "[q_L]·a",
  "[q_R]·b",
  "[q_O]·c",
  "[q_C]",
  "[z]·…",
  "−[σ₃]·…",
  "−Z_H(ζ)·[t]",
];
const F_TERMS = ["v·[a]", "v²·[b]", "v³·[c]", "v⁴·[σ₁]", "v⁵·[σ₂]"];

/** The arrows into [D] then [F], their lengths set by the challenges, and [E]'s one arrow. */
function combineWalk(d: PlonkData, c: Challenges, pi: number) {
  const scalars = [
    c.alpha,
    c.beta,
    c.gamma,
    c.zeta,
    c.v,
    c.alpha ^ c.zeta,
    c.beta ^ c.v,
    c.zeta ^ c.gamma,
  ];
  const pts: Pt[] = [[0, 0]];
  let x = 0;
  let y = 0;
  [...D_TERMS, ...F_TERMS].forEach((_, i) => {
    const s = scalars[i % scalars.length] ?? 1;
    const len = 18 + 34 * (((s * (i + 3)) % TOY_P) / TOY_P);
    const angle = ((d.drawn.combine[i] ?? 0) * Math.PI) / 180;
    x += Math.cos(angle) * len;
    y += Math.sin(angle) * len;
    pts.push([x, y]);
  });
  const eLen = 50 + 50 * (pi / TOY_P);
  const eAngle = (200 * Math.PI) / 180;
  const E: Pt = [Math.cos(eAngle) * eLen, Math.sin(eAngle) * eLen];
  return { pts, E };
}

/** The unit normal to the left of the direction from a to b (in screen coordinates). */
function normal(a: Pt, b: Pt): Pt {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = Math.hypot(dx, dy) || 1;
  return [dy / l, -dx / l];
}

/**
 * Where the "F − E" label goes: beside the dashed line, at the spot farthest
 * from the other labels and the walk's points.
 */
function differenceLabel(
  e: Pt,
  f: Pt,
  avoid: readonly Pt[],
): { x: number; y: number; anchor: "start" | "end" } {
  const [nx, ny] = normal(e, f);
  let best = { x: 0, y: 0, anchor: "start" as "start" | "end", score: -1 };
  for (const t of [0.5, 0.35, 0.65, 0.2, 0.8]) {
    for (const side of [1, -1]) {
      const mx = e[0] + (f[0] - e[0]) * t + nx * 16 * side;
      const my = e[1] + (f[1] - e[1]) * t + ny * 16 * side;
      const anchor = nx * side < 0 ? "end" : "start";
      // The label is about 34 units wide; score it by its centre.
      const cx = mx + (anchor === "end" ? -17 : 17);
      const score = Math.min(...avoid.map(([ax, ay]) => Math.hypot(ax - cx, ay - my)));
      if (best.score < 0 || score > best.score + 4) best = { x: mx, y: my + 4, anchor, score };
    }
  }
  return { x: best.x, y: best.y, anchor: best.anchor };
}

function Arrow({
  from,
  to,
  t,
  className,
  width = 1.4,
}: {
  from: Pt;
  to: Pt;
  t: number;
  className: string;
  width?: number;
}) {
  const k = easeOut(t);
  if (k <= 0) return null;
  const tip: Pt = [lerp(from[0], to[0], k), lerp(from[1], to[1], k)];
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const l = 6;
  const a1 = angle + Math.PI - 0.45;
  const a2 = angle + Math.PI + 0.45;
  return (
    <g>
      <path
        d={linePath([from, tip])}
        strokeWidth={width}
        strokeLinecap="round"
        className={className}
      />
      <path
        d={`M${n2(tip[0] + Math.cos(a1) * l)} ${n2(tip[1] + Math.sin(a1) * l)}L${n2(tip[0])} ${n2(tip[1])}L${n2(tip[0] + Math.cos(a2) * l)} ${n2(tip[1] + Math.sin(a2) * l)}`}
        fill="none"
        strokeWidth={width}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
      />
    </g>
  );
}

export function CombineDrawing({ ctx, frame }: P) {
  const p = frame.progress;
  const d = ctx.data;
  const tone = TONE[ctx.system];
  const copied = copiedOf(ctx);
  const { narrow } = useHoodView();
  const mine = combineWalk(d, d.prover, d.atZeta.prover.pi);
  const theirs = combineWalk(d, d.verifier, d.atZeta.verifier.pi);
  const used = copied ? theirs : mine;
  const all = [...used.pts, used.E, ...(copied ? [...mine.pts, mine.E] : [])];
  const xs = all.map(([x]) => x);
  const ys = all.map(([, y]) => y);
  const [minX, maxX, minY, maxY] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys),
  ];
  const plane = { x0: 24, x1: 456, y0: 34, y1: 238 };
  const k = Math.min(
    (plane.x1 - plane.x0 - 120) / Math.max(1, maxX - minX),
    (plane.y1 - plane.y0 - 30) / Math.max(1, maxY - minY),
  );
  const ox = (plane.x0 + plane.x1) / 2 - ((minX + maxX) / 2) * k;
  const oy = (plane.y0 + plane.y1) / 2 - ((minY + maxY) / 2) * k;
  const map = ([x, y]: Pt): Pt => [ox + x * k, oy + y * k];
  const pts = used.pts.map(map);
  const ghost = mine.pts.map(map);
  const nD = D_TERMS.length;
  const termT = (i: number) =>
    i < nD
      ? stagger(p, i, nD, 0.04, 0.4, 0.35)
      : stagger(p, i - nD, F_TERMS.length, 0.42, 0.68, 0.35);
  // Only the term being added is named, so the walk stays readable.
  const terms = pts.length - 1;
  let latest = -1;
  for (let i = 0; i < terms; i++) if (termT(i) > 0) latest = i;
  if (span(p, 0.72, 0.82) > 0) latest = -1;
  const D = pts[nD] ?? [0, 0];
  const F = pts[pts.length - 1] ?? [0, 0];
  const O = map([0, 0]);
  const E = map(used.E);
  const ghostF = ghost[ghost.length - 1] ?? F;
  const ghostE = map(mine.E);
  // The two ends' labels sit on opposite sides, so they never cover each other.
  const ghostRight = ghostF[0] >= F[0];
  const eT = span(p, 0.72, 0.82);
  const fe = span(p, 0.84, 0.94);
  const bad = copied ? "stroke-danger" : tone.stroke;
  const feLabel = differenceLabel(E, F, [
    [D[0] - 22, D[1] - 14],
    [F[0] + (copied && ghostRight ? -22 : 22), F[1] - 12],
    [E[0] - 22, E[1] + 12],
    ...pts,
  ]);
  return (
    <HoodSvg title="Commitments combined" desc={describe.combine(ctx)}>
      <Eyebrow x={24} y={20}>
        {narrow ? "Linear combination" : "Linear combination of commitments"}
      </Eyebrow>
      {Array.from({ length: 7 }, (_, r) =>
        Array.from({ length: 16 }, (_, c) => (
          <circle
            // A grid dot is its position.
            // biome-ignore lint/suspicious/noArrayIndexKey: positional grid
            key={`${r}-${c}`}
            cx={34 + c * 28}
            cy={44 + r * 30}
            r={0.9}
            className="fill-line-strong"
          />
        )),
      )}
      {copied ? (
        <g opacity={n2(span(p, 0.84, 0.96) * 0.9)}>
          <path
            d={linePath(ghost)}
            fill="none"
            strokeWidth={1}
            strokeDasharray="2 4"
            className="stroke-ink-faint"
          />
          <path
            d={linePath([ghostE, ghostF])}
            fill="none"
            strokeWidth={1}
            strokeDasharray="2 4"
            className="stroke-ink-muted"
          />
          <circle
            cx={n2(ghostF[0])}
            cy={n2(ghostF[1])}
            r={7}
            fill="none"
            strokeWidth={1.2}
            strokeDasharray="2 2"
            className="stroke-ink-muted"
          />
          <Label
            x={ghostF[0] + (ghostRight ? 12 : -12)}
            y={ghostF[1] + 16}
            size={10.5}
            anchor={ghostRight ? "start" : "end"}
            className="fill-ink-muted"
            mono
          >
            {ctx.mode === "live" ? "Expected" : "For wallet A"}
          </Label>
        </g>
      ) : null}
      {pts.slice(1).map((to, i) => {
        const from = pts[i] ?? to;
        const t = termT(i);
        const isD = i < nD;
        const label = isD ? D_TERMS[i] : F_TERMS[i - nD];
        const mid: Pt = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
        return (
          // A term is its position in the sum.
          // biome-ignore lint/suspicious/noArrayIndexKey: positional terms
          <g key={`t${i}`}>
            <Arrow
              from={from}
              to={to}
              t={t}
              className={isD ? "stroke-ink-muted" : copied ? "stroke-danger" : tone.stroke}
            />
            {i === latest && label ? (
              <Label
                x={mid[0] + normal(from, to)[0] * 14}
                y={mid[1] + normal(from, to)[1] * 14 + 4}
                size={10.5}
                anchor={normal(from, to)[0] < 0 ? "end" : "start"}
                className={isD ? "fill-ink-muted" : copied ? "fill-danger" : TONE[ctx.system].fill}
                mono
              >
                {label}
              </Label>
            ) : null}
          </g>
        );
      })}
      <circle cx={n2(O[0])} cy={n2(O[1])} r={2.5} className="fill-ink-faint" />
      {termT(nD - 1) >= 1 ? (
        <g>
          <circle cx={n2(D[0])} cy={n2(D[1])} r={3.5} className="fill-ink" />
          <Label
            x={D[0] - 10}
            y={D[1] - 10}
            size={12}
            anchor="end"
            className="fill-ink font-medium"
            mono
          >
            [D]
          </Label>
        </g>
      ) : null}
      {termT(pts.length - 2) >= 1 ? (
        <g>
          <circle
            cx={n2(F[0])}
            cy={n2(F[1])}
            r={4}
            className={copied ? "fill-danger" : tone.fill}
          />
          <Label
            x={F[0] + (copied && ghostRight ? -10 : 10)}
            y={F[1] - 8}
            size={12}
            anchor={copied && ghostRight ? "end" : "start"}
            className="fill-ink font-medium"
            mono
          >
            [F]
          </Label>
        </g>
      ) : null}
      <Arrow from={O} to={E} t={eT} className="stroke-ink" width={1.6} />
      {eT >= 1 ? (
        <Label
          x={E[0] - 8}
          y={E[1] + 16}
          size={12}
          anchor="end"
          className="fill-ink font-medium"
          mono
        >
          [E]
        </Label>
      ) : null}
      {fe > 0 ? (
        <g opacity={n2(fe)}>
          <path
            d={linePath([E, F])}
            fill="none"
            strokeWidth={1.6}
            strokeDasharray="5 4"
            className={bad}
          />
          <Label
            x={feLabel.x}
            y={feLabel.y}
            size={11.5}
            anchor={feLabel.anchor}
            className={copied ? "fill-danger" : "fill-ink"}
            mono
          >
            F − E
          </Label>
        </g>
      ) : null}
      <Label x={24} y={266} size={10} className="fill-ink-muted" opacity={span(p, 0.42, 0.52)} mono>
        {narrow
          ? "[F] = [D] + v·[a] + … + v⁵·[σ₂]"
          : "[F] = [D] + v·[a] + v²·[b] + v³·[c] + v⁴·[σ₁] + v⁵·[σ₂]"}
      </Label>
      <Label x={24} y={284} size={10} className="fill-ink-muted" opacity={span(p, 0.72, 0.82)} mono>
        {narrow
          ? "[E] = e·[1]₁, with PI(ζ) in e"
          : "[E] = e·[1]₁, e from the evaluations, u and PI(ζ)"}
      </Label>
    </HoodSvg>
  );
}

// ---------------------------------------------------------------- pairing

function Dial({
  cx,
  cy,
  r,
  angle,
  className,
  shown,
}: {
  cx: number;
  cy: number;
  r: number;
  angle: number;
  className: string;
  shown: number;
}) {
  const [x, y] = polar(cx, cy, r - 4, angle * shown);
  return (
    <g>
      <circle cx={cx} cy={cy} r={r} fill="none" strokeWidth={1} className="stroke-line-strong" />
      <circle cx={cx} cy={cy - r} r={1.5} className="fill-ink-faint" />
      <path
        d={`M${cx} ${cy}L${n2(x)} ${n2(y)}`}
        strokeWidth={1.8}
        strokeLinecap="round"
        className={className}
      />
      <circle cx={cx} cy={cy} r={2.6} className={className.replace("stroke-", "fill-")} />
    </g>
  );
}

export function PairingDrawing({ ctx, frame }: P) {
  const p = frame.progress;
  const tone = TONE[ctx.system];
  const copied = copiedOf(ctx);
  const finished = frame.status === "done" || frame.status === "failed";
  const fails = frame.status === "failed" || (copied && finished);
  const base = ctx.data.drawn.pairing;
  const right = copied ? base + ctx.data.drawn.copiedShift : base;
  const needles = easeInOut(span(p, 0.42, 0.68));
  const overlay = span(p, 0.7, 0.88);
  const tiles = [
    {
      key: "left",
      x: 16,
      lines: ["e(W_ζ + u·W_ζω, [x]₂)"],
      vectors: ["W_ζ", "u·W_ζω"],
      g2: "[x]₂: the setup's τ, in G2",
      angle: base,
    },
    {
      key: "right",
      x: 250,
      lines: ["e(ζ·W_ζ + u·ζω·W_ζω", "  + F − E, [1]₂)"],
      vectors: ["ζ·W_ζ", "u·ζω·W_ζω", "F", "−E"],
      g2: "[1]₂: G2's generator",
      angle: right,
    },
  ] as const;
  const tileNodes = tiles.map((tile, i) => {
    const shown = easeOut(stagger(p, i, 2, 0, 0.3, 0.4));
    const bad = copied && i === 1;
    const sumT = stagger(p, i, 2, 0.2, 0.5, 0.4);
    const seedNext = seeded(hashString(`plonk-pair:${tile.key}`));
    let at: Pt = [tile.x + 18, 160];
    const arrows = tile.vectors.map((name, k) => {
      const angle = -62 + seedNext() * 30 + k * (tile.vectors.length === 2 ? 40 : 26);
      const len = (tile.vectors.length === 2 ? 44 : 28) + seedNext() * 8;
      const rad = (angle * Math.PI) / 180;
      const to: Pt = [at[0] + Math.cos(rad) * len, at[1] + Math.sin(rad) * len];
      const from = at;
      at = to;
      return { name, from, to, t: stagger(sumT, k, tile.vectors.length, 0, 1, 0.3) };
    });
    const cx = tile.x + 160;
    const startPt = arrows[0]?.from ?? at;
    return (
      <g key={tile.key} opacity={n2(Math.max(0.001, shown))}>
        <rect
          x={tile.x}
          y={28}
          width={214}
          height={170}
          rx={12}
          strokeWidth={1}
          className={
            bad && finished ? "fill-danger-soft stroke-danger" : "fill-surface stroke-line-strong"
          }
        />
        {tile.lines.map((line, k) => (
          <Label key={line} x={tile.x + 14} y={52 + k * 16} size={11} className="fill-ink" mono>
            {line}
          </Label>
        ))}
        {arrows.map((a) => (
          <g key={a.name}>
            <Arrow
              from={a.from}
              to={a.to}
              t={a.t}
              className={bad ? "stroke-danger" : tone.stroke}
              width={1.2}
            />
          </g>
        ))}
        {sumT >= 1 ? (
          <g>
            <path
              d={linePath([startPt, at])}
              strokeWidth={1}
              strokeDasharray="2 3"
              className="stroke-ink-faint"
            />
            <circle
              cx={n2(at[0])}
              cy={n2(at[1])}
              r={3.5}
              className={bad ? "fill-danger" : tone.fill}
            />
          </g>
        ) : null}
        <Label x={tile.x + 14} y={186} size={9.5} className="fill-ink-faint" minor>
          {tile.g2}
        </Label>
        <Dial
          cx={cx}
          cy={130}
          r={30}
          angle={tile.angle}
          shown={needles}
          className={bad ? "stroke-danger" : tone.stroke}
        />
      </g>
    );
  });
  const stroke = finished ? (fails ? "stroke-danger" : "stroke-success") : "stroke-line-strong";
  const ocx = 240;
  const ocy = 248;
  const [lx, ly] = polar(ocx, ocy, 26, base);
  const [rx, ry] = polar(ocx, ocy, 26, right);
  const compare = (
    <g opacity={n2(overlay)}>
      <circle
        cx={ocx}
        cy={ocy}
        r={38}
        className={finished ? (fails ? "fill-danger-soft" : "fill-success-soft") : "fill-sunken"}
      />
      <circle cx={ocx} cy={ocy} r={30} fill="none" strokeWidth={1.2} className={stroke} />
      <path
        d={`M${ocx} ${ocy}L${n2(lx)} ${n2(ly)}`}
        strokeWidth={2}
        strokeLinecap="round"
        className={tone.stroke}
      />
      <path
        d={`M${ocx} ${ocy}L${n2(rx)} ${n2(ry)}`}
        strokeWidth={2}
        strokeDasharray={copied ? undefined : "3 3"}
        strokeLinecap="round"
        className={copied ? "stroke-danger" : "stroke-ink"}
      />
      <circle cx={ocx} cy={ocy} r={3} className="fill-ink" />
      <Label
        x={ocx + 52}
        y={ocy + 6}
        size={18}
        className={finished ? (fails ? "fill-danger" : "fill-success") : "fill-ink-faint"}
        mono
      >
        {finished ? (fails ? "≠" : "=") : p >= 0.88 ? "…" : ""}
      </Label>
      <Label x={ocx - 50} y={ocy + 4} size={10.5} anchor="end" className="fill-ink-faint">
        Both sides, overlaid
      </Label>
    </g>
  );
  return (
    <HoodSvg
      title="Pairing check"
      desc={describe.pairing(ctx)}
      panels={[
        { key: "left", box: [10, 22, 236, 204], node: tileNodes[0] },
        { key: "right", box: [244, 22, 470, 204], node: tileNodes[1] },
        { key: "compare", box: [40, 204, 420, 292], node: compare },
      ]}
    >
      {tileNodes}
      <Label
        x={240}
        y={120}
        size={20}
        anchor="middle"
        className={finished && fails ? "fill-danger" : "fill-ink-faint"}
        mono
      >
        {finished && fails ? "≠" : "="}
      </Label>
      {compare}
    </HoodSvg>
  );
}
