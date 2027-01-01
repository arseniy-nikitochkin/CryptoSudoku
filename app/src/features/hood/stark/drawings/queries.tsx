/**
 * Queries: four positions come out of the transcript. At each, the prover
 * opens the extended trace row, the quotient row and one pair in every FRI
 * round, each with the authentication path that climbs to its root.
 */

import { type HoodHint, Part } from "../../draw/hints.tsx";
import { LDE_SIZE, QUERY_COUNT } from "../params.ts";
import { STARK_TITLES } from "../titles.ts";
import { RibbonRow, useRibbonFrame } from "./commitment.tsx";
import { easeOut, linePath, n2, type Pt, span, stagger } from "./geometry.ts";
import {
  Chip,
  DrawPath,
  Eyebrow,
  Label,
  modeFor,
  type RibbonItem,
  ribbonFor,
  STARK,
  StarkSvg,
  transcriptHints,
  useNarrow,
  X0,
  X1,
} from "./kit.tsx";
import { type StarkDrawingProps, shownProgress } from "./props.ts";

const STRIP_Y = 92;
const TREE_BASE = 226;
const LEVEL = 15;
const TREE_W = 62;
const TREE_GAP = (X1 - X0 - 6 * TREE_W) / 5;
const SUB = ["₀", "₁", "₂", "₃"];
const SCHEMATIC_POSITIONS = [12, 29, 41, 55];

const stripX = (i: number) => X0 + 4 + ((i + 0.5) * (X1 - X0 - 8)) / LDE_SIZE;

interface TreeSpec {
  readonly label: string;
  readonly leaves: number;
  readonly root: string | null;
  /** Each query's leaf in this tree. */
  readonly leafOf: (q: number) => number;
}

/** Raises a position's chip above a neighbour it would overlap. */
function chipLevels(positions: readonly number[]): number[] {
  const levels = positions.map(() => 0);
  const order = positions.map((pos, q) => ({ pos, q })).sort((a, b) => a.pos - b.pos);
  order.forEach(({ pos, q }, k) => {
    for (let j = 0; j < k; j++) {
      const other = order[j];
      if (other && Math.abs(stripX(other.pos) - stripX(pos)) < 46 && levels[other.q] === levels[q])
        levels[q] = (levels[q] ?? 0) + 1;
    }
  });
  return levels;
}

export function describeQueries(props: StarkDrawingProps): string {
  const pr = props.run?.prover;
  if (!pr) {
    if (props.run) return "Not reached: the browser stopped at the trace.";
    return "Query positions are drawn from the transcript; at each, the prover opens every committed tree with its authentication path. Drawn, not computed.";
  }
  const q = pr.queries;
  return `After the grinding nonce, the transcript gives ${q.length} query positions among the ${LDE_SIZE} extended points: ${q.map((x) => x.position).join(", ")}. At each, the prover opens the extended trace row and the quotient row, ${q[0]?.trace.path.siblings.length} siblings each, and in every FRI round the pair holding the point, with a path one level shorter per round. Every path climbs to its tree's root, which the verifier already has from the transcript.`;
}

/** The queries' hints: the extended points, each query and its paths, and each tree. */
function queriesHints(
  computed: boolean,
  trees: readonly TreeSpec[],
  ribbon: readonly RibbonItem[],
): HoodHint[] {
  const queries = Array.from(
    { length: QUERY_COUNT },
    (_, q): HoodHint => ({
      id: `query-${q}`,
      name: `Query q${SUB[q]}`,
      text: computed
        ? "A position drawn from the transcript, computed with toy parameters. The browser opens every commitment there, with the paths up to the roots."
        : "A position drawn from the transcript. The browser opens every commitment there, with the paths up to the roots.",
      links: [`path-${q}`, `tx-q-${q}`],
    }),
  );
  const treeHints = trees.map(
    (tree, k): HoodHint => ({
      id: `tree-${k}`,
      name: `${tree.label} tree`,
      text:
        k === 0
          ? "The trace commitment. Each query opens one salted extended row, with the sibling hashes up to the root."
          : k === 1
            ? "The quotient commitment. Each query opens the parts' salted row at the same position, with its path."
            : k === 2
              ? "FRI round 0's commitment. Each query opens the pair (f(x), f(−x)) that holds its point, with its path."
              : `FRI round ${k - 2}'s commitment. Each query opens the pair that holds its point, with a path one level shorter than in the round before.`,
      links: [`paths-${k}`],
    }),
  );
  return [
    {
      id: "strip",
      name: "Extended points",
      text: "Every extended point, by index. The queries pick a few, and every commitment is opened there.",
    },
    ...queries,
    ...treeHints,
    ...transcriptHints(
      ribbon,
      Object.fromEntries(
        Array.from({ length: QUERY_COUNT }, (_, q) => [`tx-q-${q}`, [`query-${q}`, `path-${q}`]]),
      ),
    ),
  ];
}

export function QueriesDrawing(props: StarkDrawingProps) {
  const { run, frame } = props;
  const p = shownProgress(props);
  const ribbonFrame = useRibbonFrame();
  const pr = run?.prover ?? null;
  const mode = modeFor(run, pr !== null);
  const positions = pr?.challenges.queryPositions ?? SCHEMATIC_POSITIONS;
  const drop = span(p, 0.04, 0.32);
  const climb = span(p, 0.34, 0.9);
  const trees: TreeSpec[] = [
    {
      label: "Trace",
      leaves: 64,
      root: pr?.traceCommitment.root ?? null,
      leafOf: (q) => positions[q] ?? 0,
    },
    {
      label: "Quotient",
      leaves: 64,
      root: pr?.quotient.tree.root ?? null,
      leafOf: (q) => positions[q] ?? 0,
    },
    ...[0, 1, 2, 3].map((r) => ({
      label: `FRI ${r}`,
      leaves: 32 >> r,
      root: pr?.fri.rounds[r]?.tree.root ?? null,
      leafOf: (q: number) =>
        pr?.queries[q]?.rounds[r]?.leafIndex ?? (positions[q] ?? 0) % (32 >> r),
    })),
  ];
  const levels = chipLevels(positions);
  const events = run?.prover?.transcript ?? [];
  const ribbon = ribbonFor(events.slice(0, 24), (e) => e.index >= 20 && e.index <= 23, 2);

  const narrow = useNarrow();
  const maxLevel = Math.max(0, ...levels);

  const head = (
    <Eyebrow x={X0} y={30}>
      {`Queries · ${run ? `${QUERY_COUNT} ` : ""}positions from the transcript`}
    </Eyebrow>
  );

  const strip = (
    <g>
      {/* The 64 extended points, and the four drawn. */}
      <Part
        hint="strip"
        shown={span(p, 0, 0.06) > 0}
        hit={{ x: X0, y: STRIP_Y - 2, width: X1 - X0, height: 22 }}
      >
        <g opacity={n2(span(p, 0, 0.06))}>
          {Array.from({ length: LDE_SIZE }, (_, i) => (
            <path
              // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
              key={i}
              d={`M${n2(stripX(i))} ${STRIP_Y}v6`}
              strokeWidth={0.8}
              className={positions.includes(i) && drop > 0 ? STARK.stroke : "stroke-line-strong"}
            />
          ))}
          <Label x={X0} y={STRIP_Y + 18} size={9} className="fill-ink-faint">
            0
          </Label>
          {pr ? (
            <Label x={X1} y={STRIP_Y + 18} size={9} anchor="end" className="fill-ink-faint">
              {LDE_SIZE - 1}
            </Label>
          ) : null}
        </g>
      </Part>
      {positions.map((pos, q) => {
        const t = easeOut(stagger(drop, q, QUERY_COUNT, 0, 1));
        if (t <= 0) return null;
        const x = stripX(pos);
        const lift = (levels[q] ?? 0) * 18;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
          <Part key={`q${q}`} hint={`query-${q}`}>
            <g opacity={t < 1 ? n2(t) : undefined} transform={`translate(0 ${n2((1 - t) * -10)})`}>
              <Chip
                x={x - 21}
                y={STRIP_Y - 26 - lift}
                w={42}
                h={15}
                size={9}
                box={`${STARK.fill} ${STARK.stroke}`}
                text="fill-canvas"
              >
                {pr && !narrow ? `q${SUB[q]}=${pos}` : `q${SUB[q]}`}
              </Chip>
              <path
                d={`M${n2(x)} ${STRIP_Y - 11 - lift}V${STRIP_Y - 1}`}
                strokeWidth={1}
                className={STARK.stroke}
              />
            </g>
          </Part>
        );
      })}
      {narrow && pr ? (
        <Part tags={positions.map((_, q) => `query-${q}`)}>
          <Label x={X0} y={STRIP_Y + 36} size={9.5} className="fill-ink-muted" mono opacity={drop}>
            {positions.map((pos, q) => `q${SUB[q]} = ${pos}`).join(" · ")}
          </Label>
        </Part>
      ) : null}
    </g>
  );

  /* Every tree, with the four paths climbing to its root. */
  const treeNodes = trees.map((tree, k) => {
    const depth = Math.round(Math.log2(tree.leaves));
    const x0 = X0 + k * (TREE_W + TREE_GAP);
    const apex: Pt = [x0 + TREE_W / 2, TREE_BASE - depth * LEVEL];
    const t = span(climb, k * 0.1, k * 0.1 + 0.5);
    const nodeX = (level: number, i: number) =>
      x0 + ((i + 0.5) * TREE_W * 2 ** level) / tree.leaves;
    const shown = span(p, 0.2, 0.34) > 0;
    return (
      <g key={tree.label}>
        <Part hint={`tree-${k}`} shown={shown}>
          <path
            d={`M${n2(x0)} ${TREE_BASE}L${n2(apex[0])} ${n2(apex[1])}L${n2(x0 + TREE_W)} ${TREE_BASE}Z`}
            strokeWidth={0.8}
            className={pr ? `${STARK.softStroke} fill-sunken` : "stroke-line fill-sunken"}
            opacity={n2(span(p, 0.2, 0.34))}
          />
        </Part>
        {positions.map((_, q) => {
          const leaf = tree.leafOf(q);
          const points: Pt[] = [];
          for (let level = 0; level <= depth; level++)
            points.push([nodeX(level, leaf >> level), TREE_BASE - level * LEVEL]);
          const siblings = points.slice(0, -1).map((pt, level) => {
            const sib = (leaf >> level) ^ 1;
            return [nodeX(level, sib), pt[1]] as Pt;
          });
          const qt = stagger(t, q, QUERY_COUNT, 0, 1, 0.8);
          const reached = Math.floor(qt * depth + 1e-9);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
            <Part key={`p${q}`} hint={`query-${q}`} tags={[`path-${q}`, `paths-${k}`]}>
              <DrawPath
                d={linePath(points)}
                t={qt}
                strokeWidth={1.1}
                className={pr ? STARK.stroke : "stroke-ink-faint"}
              />
              {siblings.map((s, level) =>
                level < reached ? (
                  <circle
                    // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
                    key={`s${level}`}
                    cx={n2(s[0])}
                    cy={n2(s[1])}
                    r={1.7}
                    fill="none"
                    strokeWidth={0.8}
                    className="stroke-ink-muted"
                  />
                ) : null,
              )}
              {qt > 0 ? (
                <circle
                  cx={n2(points[0]?.[0] ?? 0)}
                  cy={TREE_BASE}
                  r={2}
                  className={pr ? STARK.fill : "fill-ink-faint"}
                />
              ) : null}
            </Part>
          );
        })}
        <Part hint={`tree-${k}`} shown={shown}>
          <circle
            cx={n2(apex[0])}
            cy={n2(apex[1])}
            r={3}
            className={t >= 1 ? STARK.fill : "fill-line-strong"}
            opacity={n2(span(p, 0.2, 0.34))}
          />
          {tree.root ? (
            <Label
              x={apex[0]}
              y={apex[1] - 8}
              size={8.5}
              anchor="middle"
              className="fill-ink-faint"
              mono
              opacity={span(p, 0.25, 0.34)}
            >
              {tree.root.slice(0, 4)}
            </Label>
          ) : null}
          <Label
            x={x0 + TREE_W / 2}
            y={TREE_BASE + 14}
            size={9.5}
            anchor="middle"
            className="fill-ink-muted"
            opacity={span(p, 0.2, 0.34)}
          >
            {tree.label}
          </Label>
          {pr ? (
            <Label
              x={x0 + TREE_W / 2}
              y={TREE_BASE + 26}
              size={8.5}
              anchor="middle"
              className="fill-ink-faint"
              mono
              opacity={span(p, 0.2, 0.34)}
            >
              {`${tree.leaves} leaves`}
            </Label>
          ) : null}
        </Part>
      </g>
    );
  });

  const ribbonNode = <RibbonRow items={ribbon} t={p} at={[0.04, 0.11, 0.18, 0.25]} />;
  const half = X0 + 3 * TREE_W + 2.5 * TREE_GAP;

  return (
    <StarkSvg
      stage="queries"
      status={frame.status}
      title={STARK_TITLES.queries}
      desc={describeQueries(props)}
      mode={mode}
      hints={queriesHints(pr !== null, trees, ribbon)}
      height={ribbonFrame.height}
      panels={[
        { key: "head", box: [16, 18, 330, 36], node: head },
        {
          key: "strip",
          box: [16, STRIP_Y - 30 - maxLevel * 18, 464, STRIP_Y + (narrow && pr ? 42 : 22)],
          node: strip,
        },
        { key: "trees-1", box: [X0 - 6, 116, half, 256], node: treeNodes.slice(0, 3) },
        { key: "trees-2", box: [half, 116, X1 + 6, 256], node: treeNodes.slice(3) },
        ribbonFrame.panel(ribbonNode),
      ]}
    >
      {head}
      {strip}
      {treeNodes}
      {ribbonNode}
    </StarkSvg>
  );
}
