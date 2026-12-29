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
 *
 * Each drawing names its parts in a table of hints (draw/hints.tsx), built
 * from the context alone so the text equivalent does not change as the
 * drawing plays. Parts are siblings, never nested, so a faded part fades once.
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
import { type HoodHint, Part } from "../../draw/hints.tsx";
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

/** The hint of a transcript row: the first is the transcript's own, the others `tx-1` to `tx-5`. */
const rowHint = (row: number) => (row === 0 ? "transcript" : `tx-${row}`);

/** What each row after the first holds and draws, in the hints. */
const ROW_HINTS: readonly { name: string; text: string }[] = [
  {
    name: "Fiat–Shamir transcript",
    text: "A running hash of the key, the public inputs and every round's output; challenges are read from it, not chosen by the prover.",
  },
  {
    name: "[a] [b] [c] in, β and γ out",
    text: "The wire commitments are hashed in, then β and γ are read out, once the prover is bound to its wires.",
  },
  {
    name: "[z] in, α out",
    text: "The grand product's commitment is hashed in, then α is read out, so α is fixed only once z is.",
  },
  {
    name: "Quotient in, ζ out",
    text: "The three parts of t are hashed in, then ζ is read out, so the prover cannot aim t at a chosen point.",
  },
  {
    name: "Evaluations in, v out",
    text: "The six evaluations are hashed in, then v is read out to fold the openings at ζ together.",
  },
  {
    name: "Opening proofs in",
    text: "[W_ζ] and [W_ζω] are hashed in last; the prover draws nothing more, and the verifier draws u from them.",
  },
];

/** What each challenge the prover draws is for. */
const CHALLENGE_HINTS: Readonly<
  Record<Exclude<ChallengeName, "u">, { name: string; text: string }>
> = {
  beta: {
    name: "Challenge β",
    text: "A random number from the hash; in the grand product it ties each wire's value to its position, w + β·id + γ.",
  },
  gamma: {
    name: "Challenge γ",
    text: "A random shift from the hash; with β it lets z come back to 1 only if every copy constraint holds.",
  },
  alpha: {
    name: "Challenge α",
    text: "A random weight; it adds the permutation check to the gate check, so a failure in one cannot cancel the other.",
  },
  zeta: {
    name: "Challenge ζ",
    text: "A random point from the hash; every polynomial is opened there, and a false identity holds there only by rare chance.",
  },
  v: {
    name: "Challenge v",
    text: "A random number from the hash; its powers fold the polynomials opened at ζ into one opening proof.",
  },
};

/**
 * The transcript's hints in a prover round: the transcript, each row up to
 * the round's, and the challenges the round draws. The round's row is linked
 * to `commit`, the part of the round's drawing it absorbs.
 */
function transcriptHints(round: number, commit: string): HoodHint[] {
  const draws = (ROWS[round]?.draws ?? []).filter(
    (n): n is Exclude<ChallengeName, "u"> => n !== "u",
  );
  const out: HoodHint[] = [];
  for (let k = 0; k <= round; k++) {
    const words = ROW_HINTS[k];
    if (!words) continue;
    out.push({
      id: rowHint(k),
      ...words,
      ...(k === round && k > 0 ? { links: [commit, ...draws.map((n) => `ch-${n}`)] } : {}),
    });
  }
  for (const n of draws)
    out.push({ id: `ch-${n}`, ...CHALLENGE_HINTS[n], links: [rowHint(round), commit] });
  return out;
}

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
      <Part hint="transcript">
        <Eyebrow x={TX.x0} y={TX.y0}>
          Transcript
        </Eyebrow>
        <Label x={TX.x0 + 148} y={hashY} size={9.5} anchor="end" className="fill-ink-faint" mono>
          Toy SHA-256
        </Label>
      </Part>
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
        // Rows after the round's hold nothing yet: they only fade.
        const hint = i <= round ? rowHint(i) : undefined;
        return (
          <g key={row.absorbs}>
            <Part
              hint={hint}
              shown={shown > 0}
              hit={{ x: TX.x0 - 4, y: y - 9, width: VIEW_W - TX.x0, height: proverU ? 36 : 17 }}
            >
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
              ) : null}
            </Part>
            {proverU
              ? null
              : row.draws.map((name, k) => (
                  // The round's own challenges have their hints; earlier ones show their row's.
                  <Part
                    key={name}
                    hint={active ? `ch-${name}` : hint}
                    tags={active ? [rowHint(i)] : undefined}
                    shown={chips > 0}
                  >
                    <Chip
                      x={TX.x0 + 16 + k * 68}
                      y={y + 10}
                      w={62}
                      h={17}
                      fontSize={9.5}
                      opacity={chips}
                      box={
                        active ? `${tone.soft} ${tone.stroke}` : "fill-surface stroke-line-strong"
                      }
                      text="fill-ink"
                    >
                      {challengeText(name, c)}
                    </Chip>
                  </Part>
                ))}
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
      <Part hint="transcript">
        <Eyebrow x={STRIP.x0} y={STRIP.y0}>
          Transcript · toy SHA-256
        </Eyebrow>
      </Part>
      {names.map((name, i) => {
        const at = ROWS.findIndex((r) => r.draws.includes(name));
        const done = at < round;
        const active = at === round;
        const hashing = active && hash > 0 && hash < 1;
        const filled = done ? 1 : active ? drawn : 0;
        const x = STRIP.x0 + i * slot;
        // As in the column: the round's challenges have their own hints, earlier ones their row's.
        return (
          <Part
            key={name}
            hint={done ? rowHint(at) : active ? `ch-${name}` : undefined}
            tags={active ? [rowHint(at)] : undefined}
            shown={filled > 0}
            hit={{ x, y: STRIP.y0 + 10, width: slot - 6, height: 24 }}
          >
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
          </Part>
        );
      })}
      {row ? (
        <Part hint={rowHint(round)} shown={absorb > 0}>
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
        </Part>
      ) : null}
    </g>
  );
}

/**
 * A prover round's drawing: the round's own picture and the transcript, column
 * or strip. `hints` are the picture's; the transcript's are added, its round's
 * row linked to `commit`, the picture's part that the row absorbs.
 */
function RoundSvg({
  title,
  desc,
  main,
  flights,
  transcript,
  hints,
  commit,
}: {
  title: string;
  desc: string;
  main: ReactNode;
  flights?: ReactNode;
  transcript: TranscriptProps;
  hints: readonly HoodHint[];
  commit: string;
}) {
  return (
    <HoodSvg
      title={title}
      desc={desc}
      hints={[...hints, ...transcriptHints(transcript.round, commit)]}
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
  /** Boxes that respond for the wires and for the copy constraints' arcs, drawn thin. */
  readonly wiresBox: Box;
  readonly arcsBox: Box;
}

type Box = { x: number; y: number; width: number; height: number };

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
  wiresBox: { x: 332, y: 32, width: 26, height: 242 },
  arcsBox: { x: 358, y: 30, width: 112, height: 246 },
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
  wiresBox: { x: 15, y: 372, width: 452, height: 22 },
  arcsBox: { x: 15, y: 324, width: 452, height: 47 },
};

function WireGrid({
  ctx,
  layout,
  done,
  broken,
  links,
  current,
}: {
  ctx: Ctx;
  layout: WireLayout;
  done: number;
  broken: number | null;
  /** The copy constraints' progress: all of them, faint, then the highlighted one. */
  links: number;
  /** The gate being checked, whose wires come forward with it; null before the first. */
  current: number | null;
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
  // The current gate's three wires are drawn in a part of their own, after the others.
  const wires: ReactNode[] = [];
  const currentWires: ReactNode[] = [];
  for (let pos = 0; pos < 3 * n; pos++) {
    const row = pos % n;
    // The padding's wires are empty and not drawn.
    if (row >= rows) continue;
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
    (row === current ? currentWires : wires).push(
      <rect
        // A wire is its position in the table.
        key={pos}
        x={n2(c.x)}
        y={n2(c.y)}
        width={c.w}
        height={c.h}
        className={cls}
        opacity={row < done || bad ? 1 : 0.7}
      />,
    );
  }
  return (
    <g>
      <Part hint="copy-arcs" shown={links > 0}>
        <Eyebrow x={narrow ? 14 : 330} y={narrow ? 316 : 18}>
          Copy constraints
        </Eyebrow>
      </Part>
      <Part hint="wire-grid" hit={layout.wiresBox}>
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
        {wires}
      </Part>
      <Part hint="wire-grid" tags={["gate-current"]}>
        {currentWires}
      </Part>
      {links > 0 ? (
        <Part hint="copy-arcs" hit={layout.arcsBox}>
          <path
            d={faint.join("")}
            fill="none"
            strokeWidth={0.5}
            className="stroke-ink-faint"
            opacity={n2(span(links, 0, 0.4) * 0.45)}
          />
        </Part>
      ) : null}
      {lit > 0 && cycle ? (
        <Part hint="cycle">
          {shown.slice(1).map((pos, k) => {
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
          })}
          {shown.map((pos) => {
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
          })}
        </Part>
      ) : null}
      {cycle ? (
        <Part hint="cycle" shown={lit > 0}>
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
        </Part>
      ) : null}
    </g>
  );
}

function gatesHints(ctx: Ctx): HoodHint[] {
  const broken = ctx.data.firstBroken !== null;
  return [
    {
      id: "gate-current",
      name: "Gate being checked",
      text: "The row the prover has reached, also named at the top; its equation is written out below with the row's values.",
    },
    {
      id: "gate-index",
      name: "Gate number",
      text: "Each row of the table is one gate, numbered in the order the prover fills and checks them.",
    },
    {
      id: "selectors",
      name: "Selectors q_L, q_R, q_O, q_M, q_C",
      text: "Fixed by the circuit, the same for every solver: they make a row an addition, a multiplication, a constant or a public input.",
    },
    {
      id: "wires",
      name: "Wires a, b, c",
      text: "The values this gate reads: solution cells, the wallet, or numbers worked out from them; the prover never sends them.",
    },
    {
      id: "pi",
      name: "Public input term",
      text: "Nonzero only in a public input row, where it pins a wire to a given or to the wallet that the verifier supplies.",
    },
    {
      id: "check",
      name: "Gate holds",
      text: "With this row's values the equation comes to 0, so the gate holds; every gate must hold for a proof to exist.",
    },
    {
      id: "equation",
      name: "Gate equation",
      text: "The current row's equation, first in symbols, then with its values; a gate holds when it comes to 0.",
      links: ["gate-current"],
    },
    ...(broken
      ? [
          {
            id: "broken",
            name: "Broken gate",
            text: "This row's equation is not 0: the solution breaks a rule, so no valid witness exists and the prover stops.",
            links: ["gate-current"],
          },
        ]
      : []),
    {
      id: "wire-grid",
      name: "Every wire of the table",
      text: "Three wires per gate, a, b and c, in table order; each fills in once its gate has been checked.",
    },
    ...(broken
      ? []
      : [
          {
            id: "copy-arcs",
            name: "Copy constraints, σ",
            text: "Each arc links two wires that must hold the same value, such as one cell read by several gates.",
          },
          {
            id: "cycle",
            name: "One cell's cycle",
            text: "Every wire holding this one cell's value, linked in a cycle: σ maps each to the next, so all must be equal.",
          },
        ]),
  ];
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
  const count = span(p, 0.62, 0.7);

  const table = (
    <g>
      <Part hint="gate-current" shown={done > 0}>
        <Eyebrow x={16} y={18}>
          {current ? `Gate ${cur + 1} of ${total} · ${current.where}` : `${total} gates`}
        </Eyebrow>
      </Part>
      <g opacity={n2(header)}>
        <Part hint="selectors" shown={header > 0}>
          <Eyebrow x={SEL_X[0] - 8} y={38}>
            Selectors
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
        </Part>
        <Part hint="wires" shown={header > 0}>
          <Eyebrow x={WIRE_X[0] - 8} y={38}>
            Wires
          </Eyebrow>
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
        </Part>
        <Part hint="pi" shown={header > 0}>
          <Eyebrow x={PI_X} y={38} anchor="middle">
            PI
          </Eyebrow>
        </Part>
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
        // A cell shows its column's hint; in the current row it shows the row's, and
        // still comes forward with its column.
        const of = (column: string) =>
          isCurrent ? { hint: "gate-current", tags: [column] } : { hint: column };
        const cell = (x: number, width: number) => ({ x, y: y - 12, width, height: 17 });
        return (
          <g key={g.index} opacity={n2(o * header)}>
            {isCurrent ? (
              <Part hint="gate-current" shown={header > 0}>
                <rect
                  x={14}
                  y={y - 13}
                  width={300}
                  height={18}
                  rx={4}
                  className={bad ? "fill-danger-soft" : tone.soft}
                />
              </Part>
            ) : null}
            <Part {...of("gate-index")} shown={header > 0} hit={cell(16, 28)}>
              <Label x={30} y={y} size={9.5} anchor="middle" className="fill-ink-faint" mono>
                {String(g.index + 1).padStart(3, "0")}
              </Label>
            </Part>
            <Part {...of("selectors")} shown={header > 0} hit={cell(40, 120)}>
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
            </Part>
            <Part {...of("wires")} shown={header > 0} hit={cell(172, 84)}>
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
            </Part>
            <Part {...of("pi")} shown={header > 0} hit={cell(260, 28)}>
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
            </Part>
            {checked ? (
              <Part
                hint={bad ? "broken" : "check"}
                tags={isCurrent ? ["gate-current"] : undefined}
                hit={cell(291, 18)}
              >
                {bad ? (
                  <CrossMark x={CHECK_X} y={y - 4} s={8} t={1} className="stroke-danger" />
                ) : (
                  <CheckMark x={CHECK_X} y={y - 4} s={9} t={1} className="stroke-success" />
                )}
              </Part>
            ) : null}
          </g>
        );
      })}
      {current && done > 0 ? (
        <g>
          <Part hint="equation" tags={["gate-current"]}>
            <Label x={16} y={226} size={11} className="fill-ink-muted" mono>
              {current.symbolic}
            </Label>
            <Label x={16} y={252} size={15} className={stopped ? "fill-danger" : "fill-ink"} mono>
              {current.numeric}
            </Label>
          </Part>
          {stopped ? (
            <Part hint="broken" tags={["gate-current"]}>
              <Label x={312} y={252} size={13} anchor="end" className="fill-danger" mono>
                ≠ 0
              </Label>
            </Part>
          ) : null}
        </g>
      ) : null}
      {stopped ? (
        <Part hint="broken">
          <Label x={16} y={276} size={11} className="fill-danger">
            {`Stops at gate ${(broken ?? 0) + 1} of ${total}: no valid witness.`}
          </Label>
          <Label x={16} y={292} size={11} className="fill-danger">
            No proof is made.
          </Label>
        </Part>
      ) : (
        <Part hint="check" shown={count > 0}>
          <Label x={16} y={284} size={10.5} className="fill-ink-faint" opacity={count}>
            {`${done} of ${total} gates hold`}
          </Label>
        </Part>
      )}
    </g>
  );

  const wireGrid = (layout: WireLayout) => (
    <WireGrid
      ctx={ctx}
      layout={layout}
      done={done}
      broken={stopped ? broken : null}
      links={links}
      current={done > 0 ? cur : null}
    />
  );
  return (
    <HoodSvg
      title="Gate table and copy constraints"
      desc={describe.gates(ctx)}
      hints={gatesHints(ctx)}
      panels={[
        { key: "table", box: [8, 4, 316, 298], node: table },
        {
          key: "wires",
          box: [8, 304, 472, 396],
          node: wireGrid(WIRES_NARROW),
          maxScale: 1.02,
        },
      ]}
    >
      {table}
      {wireGrid(WIRES_WIDE)}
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

function round1Hints(): HoodHint[] {
  const lane = (name: string): HoodHint => ({
    id: `lane-${name}`,
    name: `Wire polynomial ${name}(X)`,
    text: `Wire ${name}'s value on each row, as dots; the faint curve passes through them, the coloured one is that curve blinded.`,
  });
  return [
    lane("a"),
    lane("b"),
    lane("c"),
    {
      id: "commitments",
      name: "Commitments [a], [b], [c]",
      text: "Each blinded curve's value at τ, hidden in a curve point (drawn, not computed); it binds the prover to the polynomial.",
      links: ["tx-1"],
    },
    {
      id: "tau",
      name: "τ, the setup's secret",
      text: "A secret point from the setup; nobody knows it, yet anyone can commit to a polynomial's value there as a curve point.",
    },
    {
      id: "blinding",
      name: "Blinding",
      text: "Adds a random multiple of Z_H, which is zero on every row, so the values stay and the rest of the curve hides them.",
      links: ["lane-a", "lane-b", "lane-c"],
    },
  ];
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
            <Part
              hint={`lane-${lane.name}`}
              hit={{ x: 14, y: lane.center - 36, width: 286, height: 64 }}
            >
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
            </Part>
            {commitT > 0 ? (
              <Part hint="commitments" tags={[`lane-${lane.name}`]}>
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
              </Part>
            ) : null}
          </g>
        );
      })}
      <Part hint="tau" shown={tauT > 0} hit={{ x: TAU_X - 9, y: 22, width: 18, height: 16 }}>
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
      </Part>
      <Part hint="blinding" shown={blindT > 0}>
        <Label x={16} y={266} size={10.5} className="fill-ink-muted" opacity={blindT} mono>
          + (b₁X + b₂)·Z_H(X): zero on every row
        </Label>
      </Part>
      <Part hint="tau" shown={commitT > 0}>
        <Label x={16} y={284} size={10.5} className="fill-ink-faint" opacity={commitT}>
          τ is the setup's secret: [a] = a(τ)·G₁, a curve point
        </Label>
      </Part>
    </g>
  );
  const flights = (
    <Part tags={["commitments", "tx-1"]}>
      {lanes.map((lane, k) => (
        <Flight
          key={lane.name}
          a={crossing(lane.blinded, TAU_X)}
          b={rowAnchor(1)}
          t={stagger(p, k, 3, 0.64, 0.8, 0.5)}
          className={tone.fill}
        />
      ))}
    </Part>
  );
  return (
    <RoundSvg
      title="Round 1 · Wire commitments"
      desc={describe.round1(ctx)}
      main={main}
      flights={flights}
      hints={round1Hints()}
      commit="commitments"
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

function round2Hints(): HoodHint[] {
  return [
    {
      id: "ring",
      name: "The toy field, as a ring",
      text: "Every value of the toy field around a circle, 1 at the top; z's value moves around it row by row.",
    },
    {
      id: "walk",
      name: "Steps of z",
      text: "Each line is one row's step, z times that row's factor; the dot is where z is now.",
      links: ["z-value"],
    },
    {
      id: "z-value",
      name: "Current z",
      text: "The running product after the rows walked so far; valid copy constraints bring it back to 1 after the last row.",
    },
    {
      id: "home",
      name: "Start and end at 1",
      text: "z starts at 1, and comes back to 1 after the last row only if every wire equals the wires σ links it to.",
    },
    {
      id: "factor",
      name: "One row's factor",
      text: "Per wire, w + β·id + γ over w + β·σ(id) + γ; across the table these cancel when σ only links equal values.",
      links: ["tx-1"],
    },
    {
      id: "commit-z",
      name: "Commitment [z]",
      text: "z's polynomial committed with KZG, a curve point drawn, not computed; hashing it into the transcript draws α.",
      links: ["tx-2"],
    },
  ];
}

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
  const factor = span(p, 0.04, 0.14);
  // The inner disc, where the steps cross; the ring's ticks lie outside it.
  const inner = r * 0.72;
  const main = (
    <g>
      <Eyebrow x={16} y={18}>
        Grand product, in a toy field
      </Eyebrow>
      <Part
        hint="ring"
        hit={{ x: cx - r - 10, y: cy - r - 10, width: 2 * r + 20, height: 2 * r + 20 }}
      >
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
      </Part>
      <Part hint="home">
        <Label x={cx} y={cy - r - 14} size={11} anchor="middle" className="fill-ink" mono>
          1
        </Label>
      </Part>
      <Part hint="walk" hit={{ x: cx - inner, y: cy - inner, width: 2 * inner, height: 2 * inner }}>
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
      </Part>
      {home ? (
        <Part hint="home">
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
        </Part>
      ) : null}
      <Part hint="z-value" hit={{ x: cx - 56, y: cy - 24, width: 112, height: 46 }}>
        <Label x={cx} y={cy - 10} size={10.5} anchor="middle" className="fill-ink-faint" mono>
          {home ? `After row ${steps}` : `Row ${k}`}
        </Label>
        <Label x={cx} y={cy + 14} size={18} anchor="middle" className="fill-ink font-light" mono>
          {`z = ${value}`}
        </Label>
      </Part>
      <Part hint="factor" shown={factor > 0}>
        <Label x={16} y={284} size={10.5} className="fill-ink-muted" opacity={factor} mono>
          z · (w + β·id + γ) / (w + β·σ(id) + γ)
        </Label>
      </Part>
      {commit > 0 ? (
        <Part hint="commit-z">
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
        </Part>
      ) : null}
    </g>
  );
  return (
    <RoundSvg
      title="Round 2 · Grand product z"
      desc={describe.round2(ctx)}
      main={main}
      flights={
        <Part tags={["commit-z", "tx-2"]}>
          <Flight a={at(1)} b={rowAnchor(2)} t={span(p, 0.84, 0.92)} className={tone.fill} />
        </Part>
      }
      hints={round2Hints()}
      commit="commit-z"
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

/** The hints of the three terms, in the order of {@link TERMS}. */
const TERM_HINTS = ["term-gates", "term-perm", "term-start"] as const;

function round3Hints(): HoodHint[] {
  return [
    {
      id: "term-gates",
      name: "Gate checks",
      text: "Every gate's equation as one polynomial over the rows; it is zero on each row because every gate holds.",
    },
    {
      id: "term-perm",
      name: "α · permutation",
      text: "z's step rule from round 2 as a polynomial, weighted by α; zero on each row when z steps correctly.",
      links: ["tx-2"],
    },
    {
      id: "term-start",
      name: "α² · z starts at 1",
      text: "L₁·(z − 1), weighted by α²: zero on every row exactly when z is 1 at the first one.",
      links: ["tx-2"],
    },
    {
      id: "sum",
      name: "Sum, zero on H",
      text: "The three checks added up; it is zero at every point of the domain H, the dots, so Z_H divides it.",
      links: [...TERM_HINTS],
    },
    {
      id: "divide",
      name: "Division by Z_H",
      text: "Z_H is zero exactly on the domain; it divides the sum with no remainder only if every check holds on every row.",
      links: ["sum"],
    },
    {
      id: "quotient",
      name: "Quotient t",
      text: "The division's result, by its coefficients, their heights drawn, not computed; too long for one commitment, it is cut in three.",
    },
    {
      id: "t-parts",
      name: "t_lo, t_mid, t_hi",
      text: "The quotient's three parts, each committed with KZG as a curve point, drawn, not computed; hashing them draws ζ.",
      links: ["tx-3"],
    },
  ];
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
  // The coefficients, by part: each third responds where it is, in the strip or in its row.
  const bars: ReactNode[][] = [[], [], []];
  q.forEach((h, i) => {
    const shown = span(strip, i / q.length - 0.05, i / q.length + 0.05);
    if (shown <= 0) return;
    const part = Math.min(2, Math.floor(i / per));
    const local = i - part * per;
    const xStrip = x0 + (i * width) / q.length;
    const xRow = x0 + (local * third) / per;
    const x = lerp(xStrip, xRow, apart);
    const y = lerp(stripY, rowY(part), apart);
    const hh = Math.abs(h) * (16 - apart * 6);
    bars[part]?.push(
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
      />,
    );
  });
  const barsBox = (part: number) =>
    apart < 0.5
      ? { x: x0 + part * third, y: stripY - 18, width: third, height: 36 }
      : { x: x0, y: rowY(part) - 13, width: third, height: 26 };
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
            <Part
              hint={TERM_HINTS[k]}
              shown={shown > 0}
              hit={{ x: 14, y: y - 12, width: 286, height: 26 }}
            >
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
            </Part>
          </g>
        );
      })}
      {merge > 0 ? (
        <Part hint="sum" hit={{ x: 14, y: sumY - 16, width: 286, height: 22 }}>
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
        </Part>
      ) : null}
      {divide > 0 ? (
        <Part hint="divide">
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
        </Part>
      ) : null}
      {strip > 0 ? (
        <Part hint="quotient">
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
        </Part>
      ) : null}
      {bars.map((list, part) =>
        list.length > 0 ? (
          <Part
            // A part of t is its place.
            // biome-ignore lint/suspicious/noArrayIndexKey: the three parts in order
            key={part}
            hint="quotient"
            tags={["t-parts"]}
            hit={barsBox(part)}
          >
            {list}
          </Part>
        ) : null,
      )}
      {cut > 0 && apart < 1 ? (
        <Part hint="quotient">
          {[1, 2].map((k) => (
            <path
              key={k}
              d={`M${n2(x0 + k * third)} ${stripY - 18}V${stripY + 18}`}
              strokeWidth={1}
              strokeDasharray="2 3"
              opacity={n2(cut * (1 - apart))}
              className="stroke-ink"
            />
          ))}
        </Part>
      ) : null}
      {partNames.map((name, k) => (
        <g key={name} opacity={n2(apart)}>
          <Part hint="t-parts" shown={apart > 0}>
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
          </Part>
        </g>
      ))}
    </g>
  );
  return (
    <RoundSvg
      title="Round 3 · Quotient t"
      desc={describe.round3(ctx)}
      main={main}
      flights={
        <Part tags={["t-parts", "tx-3"]}>
          {partNames.map((name, k) => (
            <Flight
              key={name}
              a={[x0 + third + 10, rowY(k)]}
              b={rowAnchor(3)}
              t={stagger(p, k, 3, 0.8, 0.9, 0.5)}
              className={tone.fill}
            />
          ))}
        </Part>
      }
      hints={round3Hints()}
      commit="t-parts"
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

/** The hint of an evaluation's lane: the wires, the permutation's two, and z. */
function evalHint(key: (typeof EVAL_LANES)[number]["key"]): string {
  return key === "z" ? "eval-z" : key === "s1" || key === "s2" ? "eval-sigma" : "eval-wires";
}

function round4Hints(): HoodHint[] {
  return [
    {
      id: "eval-wires",
      name: "a(ζ), b(ζ), c(ζ)",
      text: "The three wire polynomials at ζ; with them the verifier checks the gate equation at that one point.",
      links: ["zeta"],
    },
    {
      id: "eval-sigma",
      name: "σ₁(ζ), σ₂(ζ)",
      text: "Two of the permutation's polynomials at ζ, for the copy-constraint check; the third enters through its commitment.",
      links: ["zeta"],
    },
    {
      id: "eval-z",
      name: "z(ζω)",
      text: "The grand product one row on, at ζ·ω, so the verifier can check z's step from one row to the next.",
      links: ["zeta"],
    },
    {
      id: "zeta",
      name: "The point ζ",
      text: "Drawn from the transcript once t was committed: a random point off the domain, where every polynomial is read.",
      links: ["tx-3"],
    },
    {
      id: "six",
      name: "Six evaluations",
      text: "These six numbers go into the proof and are hashed into the transcript, which draws v.",
    },
  ];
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
  const zetaW = lineX + (ZETA_W_X - ZETA_X) * sweep;
  const zetaChip = span(p, 0.2, 0.3);
  const six = span(p, 0.6, 0.7);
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
            <Part
              hint={evalHint(lane.key)}
              tags={["six"]}
              shown={shown > 0}
              hit={{ x: 14, y: y0 - 16, width: 290, height: 32 }}
            >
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
            </Part>
          </g>
        );
      })}
      {sweep > 0 ? (
        <g>
          <Part hint="zeta" hit={{ x: lineX - 9, y: 16, width: 18, height: 16 }}>
            <path
              d={`M${n2(lineX)} 30V${laneY(4) + 16}`}
              strokeWidth={1}
              strokeDasharray="3 4"
              className="stroke-ink-muted"
            />
            <Label x={lineX} y={28} size={12} anchor="middle" className="fill-ink" mono>
              ζ
            </Label>
          </Part>
          <Part hint="zeta" hit={{ x: zetaW - 12, y: laneY(5) + 18, width: 24, height: 16 }}>
            <path
              d={`M${n2(zetaW)} ${laneY(5) - 16}V${laneY(5) + 16}`}
              strokeWidth={1}
              strokeDasharray="3 4"
              className="stroke-ink-muted"
            />
            <Label x={zetaW} y={laneY(5) + 30} size={11} anchor="middle" className="fill-ink" mono>
              ζω
            </Label>
          </Part>
        </g>
      ) : null}
      <Part hint="zeta" shown={zetaChip > 0}>
        <Chip x={16} y={262} w={84} h={18} fontSize={10} opacity={zetaChip} text="fill-ink-muted">
          {`ζ = ${ctx.data.prover.zeta}`}
        </Chip>
      </Part>
      <Part hint="six" shown={six > 0}>
        <Label x={112} y={275} size={10} className="fill-ink-faint" opacity={six}>
          Six numbers, toy field values
        </Label>
      </Part>
    </g>
  );
  return (
    <RoundSvg
      title="Round 4 · Evaluations at ζ"
      desc={describe.round4(ctx)}
      main={main}
      flights={
        <Part tags={["six", "tx-4"]}>
          {points.map(({ lane, y0 }, i) => (
            <Flight
              key={lane.key}
              a={[272, y0]}
              b={rowAnchor(4)}
              t={stagger(p, i, 6, 0.62, 0.82, 0.6)}
              className={tone.fill}
            />
          ))}
        </Part>
      }
      hints={round4Hints()}
      commit="six"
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

function round5Hints(): HoodHint[] {
  return [
    {
      id: "open-zeta",
      name: "Opening at ζ",
      text: "Here f is the polynomials opened at ζ, folded with powers of v; minus its claimed value, it is zero at ζ.",
      links: ["tx-4"],
    },
    {
      id: "open-zetaw",
      name: "Opening at ζω",
      text: "z minus its claimed value z(ζω) is zero at ζω, so X − ζω divides it with no remainder.",
    },
    {
      id: "claim",
      name: "Claimed value",
      text: "The value the proof states at the point; subtracting it moves the curve's crossing there down to zero.",
    },
    {
      id: "w-commit",
      name: "Opening proofs [W_ζ], [W_ζω]",
      text: "Each quotient's commitment at τ, a curve point drawn, not computed; a valid one exists only if the claim is right.",
      links: ["tx-5"],
    },
    {
      id: "divides",
      name: "Exact division",
      text: "Were the claimed value wrong, X − point would leave a remainder, and no valid opening proof would exist.",
    },
  ];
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
  const divides = span(p, 0.3, 0.45);
  const main = (
    <g>
      <Eyebrow x={16} y={18}>
        KZG opening proofs
      </Eyebrow>
      {shapes.map(({ lane, pts, mid, zx, claimY, hit }) => {
        const own = lane.key === "wzeta" ? "open-zeta" : "open-zetaw";
        return (
          <g key={lane.key}>
            <Part hint={own} hit={{ x: 14, y: lane.top - 10, width: 286, height: 110 }}>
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
            </Part>
            {claim > 0 && divide < 1 ? (
              <Part hint="claim" tags={[own]}>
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
              </Part>
            ) : null}
            {commit > 0 ? (
              <Part hint="w-commit" tags={[own]}>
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
              </Part>
            ) : null}
          </g>
        );
      })}
      <Part hint="divides" shown={divides > 0}>
        <Label x={16} y={290} size={10.5} className="fill-ink-faint" opacity={divides}>
          f(X) − f(point) divides by (X − point) exactly
        </Label>
      </Part>
    </g>
  );
  return (
    <RoundSvg
      title="Round 5 · Opening proofs"
      desc={describe.round5()}
      main={main}
      flights={
        <Part tags={["w-commit", "tx-5"]}>
          {shapes.map(({ lane, hit }, k) => (
            <Flight
              key={lane.key}
              a={hit}
              b={rowAnchor(5)}
              t={stagger(p, k, 2, 0.7, 0.85, 0.5)}
              className={tone.fill}
            />
          ))}
        </Part>
      }
      hints={round5Hints()}
      commit="w-commit"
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

function proofHints(): HoodHint[] {
  return [
    {
      id: "points",
      name: "Nine commitments in G1",
      text: "[a], [b], [c], [z], the three parts of t and the two opening proofs: curve points, drawn, not computed.",
    },
    {
      id: "evals",
      name: "Six evaluations",
      text: "The claimed values at ζ and ζω, field elements the verifier checks against the commitments.",
    },
    {
      id: "uncompressed",
      name: "snarkjs layout, uncompressed",
      text: "Each point as its two coordinates, 64 bytes, then the six values of 32 bytes: 768 bytes in all.",
    },
    {
      id: "compressed",
      name: "Compressed, 480 bytes",
      text: "Each point in 32 bytes, its x coordinate with one bit for y, and the values unchanged: 480 bytes.",
    },
    {
      id: "estimate",
      name: "Spec estimate",
      text: "Spec 15.4 estimates a PLONK proof at under 1 KB; the points in this drawing are drawn, not computed.",
    },
  ];
}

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
  /** A segment of the strip comes forward with its kind's chips. */
  const kind = (point: boolean) => [point ? "points" : "evals"];
  const pointsNode = (
    <g>
      <Part hint="points">
        <Eyebrow x={24} y={20}>
          9 points in G1
        </Eyebrow>
      </Part>
      {POINT_CHIPS.map((label, i) => {
        const [x, y] = chipXY(i);
        const o = stagger(p, i, 9, 0, 0.3, 0.6);
        return (
          <Part key={label} hint="points" shown={o > 0}>
            <Chip
              x={x}
              y={y}
              w={66}
              h={22}
              fontSize={10.5}
              opacity={o}
              box={`${tone.soft} ${tone.stroke}`}
            >
              {label}
            </Chip>
          </Part>
        );
      })}
    </g>
  );
  const evalsNode = (
    <g>
      <Part hint="evals">
        <Eyebrow x={256} y={20}>
          6 field elements
        </Eyebrow>
      </Part>
      {EVAL_CHIPS.map((c, i) => {
        const [x, y] = evalXY(i);
        const o = stagger(p, i, 6, 0.1, 0.36, 0.6);
        return (
          <Part key={c.label} hint="evals" shown={o > 0}>
            <Chip
              x={x}
              y={y}
              w={102}
              h={22}
              fontSize={10.5}
              opacity={o}
              box="fill-surface stroke-line-strong"
            >
              {`${c.label} ${e[c.key]}`}
            </Chip>
          </Part>
        );
      })}
    </g>
  );
  const pointBytes = 9 * 64 * k;
  const layout = span(p, 0.34, 0.44);
  const stripNode = (
    <g>
      <Part hint="uncompressed" shown={layout > 0}>
        <Eyebrow x={x0} y={150} opacity={layout}>
          snarkjs layout
        </Eyebrow>
      </Part>
      <g opacity={n2(layout)}>
        {segments.map((s, i) => {
          const x = big[i] ?? x0;
          const w = s.bytes * k;
          const filled = stagger(pack, i, segments.length, 0, 1, 0.7);
          return (
            <Part key={s.key} hint="uncompressed" tags={kind(s.point)} shown={layout > 0}>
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
            </Part>
          );
        })}
        <Part hint="uncompressed" tags={kind(true)} shown={layout > 0}>
          <path
            d={`M${x0} 190V196H${n2(x0 + pointBytes - 2)}V190`}
            fill="none"
            strokeWidth={0.8}
            className="stroke-line-strong"
          />
        </Part>
        <Part hint="uncompressed" tags={kind(false)} shown={layout > 0}>
          <path
            d={`M${n2(x0 + pointBytes + 2)} 190V196H${n2(x0 + 432)}V190`}
            fill="none"
            strokeWidth={0.8}
            className="stroke-line-strong"
          />
        </Part>
        <Part hint="uncompressed" tags={kind(true)} shown={layout > 0}>
          <Label x={x0} y={210} size={10.5} className="fill-ink-muted" mono>
            9 × 64 B
          </Label>
        </Part>
        <Part hint="uncompressed" tags={kind(false)} shown={layout > 0}>
          <Label x={x0 + pointBytes + 2} y={210} size={10.5} className="fill-ink-muted" mono>
            6 × 32 B
          </Label>
        </Part>
        <Part hint="uncompressed" shown={layout > 0}>
          <Label x={x0 + 432} y={150} size={12} anchor="end" className="fill-ink" mono>
            768 B
          </Label>
        </Part>
      </g>
      <g opacity={n2(small)}>
        {segments.map((s, i) => (
          <Part
            key={`c${s.key}`}
            hint="compressed"
            tags={kind(s.point)}
            shown={small > 0}
            hit={{ x: (compact[i] ?? x0) + 0.5, y: 232, width: s.small * k - 1, height: 16 }}
          >
            <rect
              x={n2((compact[i] ?? x0) + 0.5)}
              y={232}
              width={n2(s.small * k - 1)}
              height={16}
              rx={2.5}
              strokeWidth={1}
              className={`fill-none ${s.point ? tone.stroke : "stroke-ink-faint"}`}
            />
          </Part>
        ))}
        <Part hint="compressed" shown={small > 0}>
          <Label x={x0 + 480 * k + 10} y={244} size={11} className="fill-ink-muted" mono>
            480 B compressed
          </Label>
        </Part>
      </g>
      <Part hint="estimate" shown={span(p, 0.9, 1) > 0}>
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
      </Part>
    </g>
  );
  const flights = segments.map((s, i) => {
    const t = stagger(pack, i, segments.length, 0, 1, 0.7);
    if (t <= 0 || t >= 1) return null;
    const to: Pt = [(big[i] ?? x0) + (s.bytes * k) / 2, 171];
    const from: Pt = [s.from[0] + (s.point ? 33 : 51), s.from[1] + 11];
    const q = easeInOut(t);
    return (
      <Part key={`f${s.key}`} tags={kind(s.point)}>
        <circle
          cx={n2(lerp(from[0], to[0], q))}
          cy={n2(lerp(from[1], to[1], q))}
          r={3.5}
          className={s.point ? tone.fill : "fill-ink-muted"}
        />
      </Part>
    );
  });
  return (
    <HoodSvg
      title="Commitments and evaluations"
      desc={describe.proof()}
      hints={proofHints()}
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

/** The hint of a replayed challenge: β and γ come from one row, so they share theirs. */
function replayHint(name: ChallengeName): string {
  return name === "beta" || name === "gamma" ? "re-bg" : `re-${name}`;
}

function transcriptReplayHints(ctx: Ctx): HoodHint[] {
  const copied = copiedOf(ctx);
  const live = ctx.mode === "live";
  return [
    {
      id: "givens",
      name: "Givens",
      text: "The bounty's givens, which the program supplies itself; a proof made for another puzzle would not pass.",
      links: ["re-bg", "pi"],
    },
    copied
      ? {
          id: "wallet",
          name: live ? "Signer's wallet" : "Wallet B, the signer",
          text: live
            ? "Not the wallet this proof was made for; absorbing it changes every challenge drawn after it."
            : "The signer is wallet B, but the proof was made for A; absorbing B changes every challenge drawn after it.",
          links: ["re-bg", "pi"],
        }
      : {
          id: "wallet",
          name: "Signer's wallet",
          text: "The program puts the transaction's signer here, so a proof only works when sent from the wallet it was made for.",
          links: ["re-bg", "pi"],
        },
    {
      id: "from-proof",
      name: "From the proof",
      text: "The proof's nine commitments and six evaluations, absorbed in the same order the prover added them.",
      links: ["re-bg", "re-alpha", "re-zeta", "re-v", "re-u"],
    },
    {
      id: "re-bg",
      name: "β and γ",
      text: copied
        ? "Hashed from public inputs with another wallet, so they differ from the β and γ the proof was made with."
        : "Hashed from the key, the public inputs and [a], [b], [c]: the same β and γ the prover drew in round 1.",
      links: ["givens", "wallet", "from-proof"],
    },
    {
      id: "re-alpha",
      name: "α",
      text: copied
        ? "Drawn after β and γ, which already differ, so α differs too."
        : "Drawn after [z], as in round 2; it weights the permutation check against the gate check.",
      links: ["from-proof"],
    },
    {
      id: "re-zeta",
      name: "ζ",
      text: copied
        ? "Drawn after a different α, so the program checks at another point than the openings were made for."
        : "Drawn after the quotient's three commitments: the point where the program checks every identity.",
      links: ["from-proof", "zh-l1", "pi"],
    },
    {
      id: "re-v",
      name: "v",
      text: copied
        ? "Drawn after a different ζ, so v differs too."
        : "Drawn after the six evaluations; it folds the openings at ζ into one.",
      links: ["from-proof"],
    },
    {
      id: "re-u",
      name: "u",
      text: copied
        ? "Hashed only from the two opening proofs, which are unchanged, so u equals the proof's own."
        : "Drawn from the two opening proofs only; it merges the two openings into one pairing check.",
      links: ["from-proof"],
    },
    copied
      ? {
          id: "prover-col",
          name: live ? "The proof's challenges" : "Made for wallet A",
          text: "The challenges the proof was made with, shown to compare; the program never sees them, it only replays.",
        }
      : {
          id: "match",
          name: "Same as the prover's",
          text: "Same proof, same public inputs, same hash: the replayed challenges equal the prover's with no message back.",
          links: ["re-bg", "re-alpha", "re-zeta", "re-v", "re-u"],
        },
    {
      id: "zh-l1",
      name: "Z_H(ζ) and L₁(ζ)",
      text: "The vanishing polynomial and the first Lagrange polynomial at ζ, which the program evaluates itself for the checks.",
      links: ["re-zeta"],
    },
    {
      id: "pi",
      name: "PI(ζ)",
      text: !copied
        ? "The public inputs' polynomial at ζ, −Σ xᵢ·Lᵢ(ζ); it brings the givens and the wallet into the gate check."
        : live
          ? "Built from other inputs than the proof's, so it differs from the value its openings fit."
          : "Built with wallet B, so it differs from the value for A that the proof's openings fit.",
      links: ["givens", "wallet", "re-zeta"],
    },
  ];
}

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
  const proofT = chipT(givens.length + 1);
  const inputs = (
    <g>
      <Eyebrow x={16} y={18}>
        Built by the program
      </Eyebrow>
      {givens.map((g, i) => (
        <Part key={g.label} hint="givens" shown={chipT(i) > 0}>
          <Chip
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
        </Part>
      ))}
      <Part hint="wallet" shown={chipT(givens.length) > 0}>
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
      </Part>
      {copied ? (
        <Part hint="wallet" shown={span(p, 0.2, 0.3) > 0}>
          <Label
            x={16}
            y={30 + Math.ceil(givens.length / 2) * 28 + 38}
            size={10.5}
            className="fill-danger"
            opacity={span(p, 0.2, 0.3)}
          >
            {live ? "Not the proof's inputs" : "The signer is wallet B"}
          </Label>
        </Part>
      ) : null}
      <Part hint="from-proof" shown={proofT > 0}>
        <Eyebrow x={16} y={206} opacity={proofT}>
          From the proof
        </Eyebrow>
        <Chip
          x={16}
          y={216}
          w={82}
          h={22}
          fontSize={10.5}
          opacity={proofT}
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
          opacity={proofT}
          box="fill-surface stroke-line-strong"
        >
          6 values
        </Chip>
      </Part>
    </g>
  );
  // The values sit just past the one-character symbols, in both variations.
  const colX = 234;
  const proverX = colX + 118;
  const table = (
    <g>
      <Eyebrow x={214} y={18}>
        Challenges, replayed
      </Eyebrow>
      {copied ? (
        <Part hint="prover-col">
          <Label x={proverX + 44} y={33} size={9.5} anchor="middle" className="fill-ink-faint">
            {live ? "The proof's" : "Made for A"}
          </Label>
        </Part>
      ) : null}
      {CHALLENGE_NAMES.map((name, i) => {
        const y = 46 + i * 24;
        const t = rowT(i);
        const differs = pr[name] !== v[name];
        const hint = replayHint(name);
        return (
          <g key={name} opacity={n2(t)}>
            <Part
              hint={hint}
              shown={t > 0}
              hit={{ x: 212, y: y - 10, width: colX + 120 - 212, height: 20 }}
            >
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
                  copied && differs
                    ? "fill-danger-soft stroke-danger"
                    : `${tone.soft} ${tone.stroke}`
                }
              >
                {String(v[name])}
              </Chip>
              {copied ? (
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
              ) : (
                <CheckMark x={colX + 108} y={y} s={9} t={t} className="stroke-success" />
              )}
            </Part>
            {copied ? (
              <Part hint="prover-col" tags={[hint]} shown={t > 0}>
                <Chip
                  x={proverX}
                  y={y - 9}
                  w={88}
                  h={18}
                  fontSize={10.5}
                  text="fill-ink-muted"
                  box="fill-surface stroke-line"
                >
                  {String(pr[name])}
                </Chip>
              </Part>
            ) : null}
          </g>
        );
      })}
      <Part hint={copied ? "re-u" : "match"} shown={rowT(5) > 0}>
        <Label x={214} y={196} size={10} className="fill-ink-faint" opacity={rowT(5)}>
          {copied ? "u hashes only the two openings" : "The same as the prover's"}
        </Label>
      </Part>
    </g>
  );
  const piNode = (
    <g opacity={n2(piT)}>
      <Eyebrow x={214} y={222}>
        Evaluated by the program
      </Eyebrow>
      <Part hint="zh-l1" shown={piT > 0}>
        <Chip x={214} y={232} w={120} h={20} fontSize={10} text="fill-ink-muted">
          {`Z_H(ζ) ${d.atZeta.verifier.zh}`}
        </Chip>
      </Part>
      <Part hint="zh-l1" shown={piT > 0}>
        <Chip x={342} y={232} w={120} h={20} fontSize={10} text="fill-ink-muted">
          {`L₁(ζ) ${d.atZeta.verifier.l1}`}
        </Chip>
      </Part>
      <Part hint="pi" shown={piT > 0}>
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
      </Part>
      <Part hint="pi" shown={piT > 0}>
        <Label x={342} y={275} size={10} className={copied ? "fill-danger" : "fill-ink-faint"} mono>
          {copied ? `${live ? "The proof's" : "For A"}: ${d.atZeta.prover.pi}` : "−Σ xᵢ·Lᵢ(ζ)"}
        </Label>
      </Part>
    </g>
  );
  const flights = d.publicInputs.map((g, i) => {
    const from: Pt = [16 + (i % 2) * 90 + 41, 41 + Math.floor(i / 2) * 28];
    const wallet = i === d.publicInputs.length - 1;
    return (
      <Part key={`f${g.label}`} tags={[wallet ? "wallet" : "givens", "re-bg"]}>
        <Flight
          a={from}
          b={[218, 50]}
          t={stagger(p, i, d.publicInputs.length, 0.18, 0.36, 0.5)}
          className={wallet && copied ? "fill-danger" : tone.fill}
        />
      </Part>
    );
  });
  return (
    <HoodSvg
      title="Transcript replayed"
      desc={describe.transcript(ctx)}
      hints={transcriptReplayHints(ctx)}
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

/**
 * A transparent band along a thin line, so a part drawn as an arrow is easy to
 * point at; `trim` leaves that share of each end to the parts drawn there.
 */
function LineHit({ from, to, trim = 0 }: { from: Pt; to: Pt; trim?: number }) {
  const a: Pt = [lerp(from[0], to[0], trim), lerp(from[1], to[1], trim)];
  const b: Pt = [lerp(to[0], from[0], trim), lerp(to[1], from[1], trim)];
  return (
    <path
      d={linePath([a, b])}
      fill="none"
      stroke="transparent"
      strokeWidth={10}
      strokeLinecap="round"
    />
  );
}

function combineHints(ctx: Ctx): HoodHint[] {
  const copied = copiedOf(ctx);
  return [
    {
      id: "d-terms",
      name: "[D], the linearisation",
      text: "Key and proof commitments, each scaled by numbers from the evaluations and challenges, added into one point; drawn, not computed.",
    },
    {
      id: "f-terms",
      name: "[F]",
      text: "[D] plus the wire and permutation commitments times powers of v: one point for one opening check; drawn, not computed.",
      links: ["d-terms"],
    },
    {
      id: "e-point",
      name: "[E]",
      text: "The generator times one number built from the claimed evaluations, u and PI(ζ); drawn, not computed.",
    },
    {
      id: "fe",
      name: "F − E",
      text: copied
        ? "With the replayed challenges and PI(ζ), it lands away from where the proof's openings expect it; drawn, not computed."
        : "Committed minus claimed: the point the opening proofs must account for in the pairing check; drawn, not computed.",
      links: ["f-terms", "e-point"],
    },
    ...(copied
      ? [
          {
            id: "expected",
            name: ctx.mode === "live" ? "Expected" : "For wallet A",
            text: "Where F − E would land with the challenges the proof was made with, the only place its openings fit; drawn, not computed.",
            links: ["fe"],
          },
        ]
      : []),
  ];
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
  const ghostT = span(p, 0.84, 0.96);
  const fLine = span(p, 0.42, 0.52);
  return (
    <HoodSvg title="Commitments combined" desc={describe.combine(ctx)} hints={combineHints(ctx)}>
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
        <Part hint="expected" shown={ghostT > 0}>
          <g opacity={n2(ghostT * 0.9)}>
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
        </Part>
      ) : null}
      {pts.slice(1).map((to, i) => {
        const from = pts[i] ?? to;
        const t = termT(i);
        const isD = i < nD;
        const label = isD ? D_TERMS[i] : F_TERMS[i - nD];
        const mid: Pt = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
        return (
          <Part
            // A term is its position in the sum.
            // biome-ignore lint/suspicious/noArrayIndexKey: positional terms
            key={`t${i}`}
            hint={isD ? "d-terms" : "f-terms"}
            shown={t > 0}
          >
            {t > 0 ? <LineHit from={from} to={to} /> : null}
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
          </Part>
        );
      })}
      <Part tags={["d-terms", "e-point"]}>
        <circle cx={n2(O[0])} cy={n2(O[1])} r={2.5} className="fill-ink-faint" />
      </Part>
      {termT(nD - 1) >= 1 ? (
        <Part hint="d-terms">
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
        </Part>
      ) : null}
      {termT(pts.length - 2) >= 1 ? (
        <Part hint="f-terms">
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
        </Part>
      ) : null}
      <Part hint="e-point" shown={eT > 0}>
        {eT > 0 ? <LineHit from={O} to={E} /> : null}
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
      </Part>
      {fe > 0 ? (
        <Part hint="fe">
          <LineHit from={E} to={F} trim={0.15} />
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
        </Part>
      ) : null}
      <Part hint="f-terms" shown={fLine > 0}>
        <Label x={24} y={266} size={10} className="fill-ink-muted" opacity={fLine} mono>
          {narrow
            ? "[F] = [D] + v·[a] + … + v⁵·[σ₂]"
            : "[F] = [D] + v·[a] + v²·[b] + v³·[c] + v⁴·[σ₁] + v⁵·[σ₂]"}
        </Label>
      </Part>
      <Part hint="e-point" shown={eT > 0}>
        <Label x={24} y={284} size={10} className="fill-ink-muted" opacity={eT} mono>
          {narrow
            ? "[E] = e·[1]₁, with PI(ζ) in e"
            : "[E] = e·[1]₁, e from the evaluations, u and PI(ζ)"}
        </Label>
      </Part>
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

function pairingHints(ctx: Ctx): HoodHint[] {
  const copied = copiedOf(ctx);
  return [
    {
      id: "left",
      name: "Left pairing",
      text: "e(W_ζ + u·W_ζω, [x]₂): both opening proofs, merged with u, paired with τ in G2; drawn, not computed.",
    },
    {
      id: "right",
      name: "Right pairing",
      text: copied
        ? "Its G1 point is built with the replayed challenges, so it is another point than the proof needs; drawn, not computed."
        : "The openings moved to their points, ζ and ζω, plus F − E, paired with G2's generator; drawn, not computed.",
    },
    {
      id: "g1-side",
      name: "The G1 side",
      text: "The point being paired, added up from its terms like vectors; drawn, not computed.",
    },
    {
      id: "dial",
      name: "Pairing value, as an angle",
      text: "A pairing's value is an element of a large group; here it is drawn as an angle, not computed.",
      links: ["compare"],
    },
    {
      id: "compare",
      name: "Both sides, overlaid",
      text: copied
        ? "The two needles on one face point apart: the pairings differ, so the program rejects the proof."
        : "The two needles on one face point the same way: the pairings are equal, so the check holds.",
      links: ["dial"],
    },
  ];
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
        <Part hint={tile.key} shown={shown > 0}>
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
        </Part>
        <Part hint="g1-side" tags={[tile.key]} shown={sumT > 0}>
          {arrows.map((a) => (
            <g key={a.name}>
              {a.t > 0 ? <LineHit from={a.from} to={a.to} /> : null}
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
        </Part>
        <Part hint={tile.key} shown={shown > 0}>
          <Label x={tile.x + 14} y={186} size={9.5} className="fill-ink-faint" minor>
            {tile.g2}
          </Label>
        </Part>
        <Part
          hint="dial"
          tags={[tile.key]}
          shown={shown > 0}
          hit={{ x: cx - 32, y: 98, width: 64, height: 64 }}
        >
          <Dial
            cx={cx}
            cy={130}
            r={30}
            angle={tile.angle}
            shown={needles}
            className={bad ? "stroke-danger" : tone.stroke}
          />
        </Part>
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
      <Part hint="compare" shown={overlay > 0}>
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
      </Part>
    </g>
  );
  return (
    <HoodSvg
      title="Pairing check"
      desc={describe.pairing(ctx)}
      hints={pairingHints(ctx)}
      panels={[
        { key: "left", box: [10, 22, 236, 204], node: tileNodes[0] },
        { key: "right", box: [244, 22, 470, 204], node: tileNodes[1] },
        { key: "compare", box: [40, 204, 420, 292], node: compare },
      ]}
    >
      {tileNodes}
      <Part hint="compare" shown={overlay > 0}>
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
      </Part>
      {compare}
    </HoodSvg>
  );
}
