/**
 * The trace commitment: the 64 salted extended rows hashed up to one root,
 * which goes into the transcript; the constraint challenge α comes out.
 */

import type { ReactNode } from "react";
import { type HoodHint, Part } from "../../draw/hints.tsx";
import { useHoodView } from "../../draw/svg.tsx";
import { LDE_SIZE } from "../params.ts";
import { STARK_TITLES } from "../titles.ts";
import { easeOut, n2, span } from "./geometry.ts";
import {
  Chip,
  Eyebrow,
  Label,
  modeFor,
  Para,
  panelScale,
  type RibbonItem,
  ribbonFor,
  STARK,
  type StarkPanel,
  StarkSvg,
  shortHex,
  TranscriptRibbon,
  textAt,
  textWidth,
  transcriptHints,
  useNarrow,
  useText,
  X0,
  X1,
} from "./kit.tsx";
import { levelY, MERKLE_TAGS, MerkleTreeFigure, type TreeLayout } from "./merkle.tsx";
import { type StarkDrawingProps, shownProgress } from "./props.ts";

/** Height of drawings that carry the transcript ribbon, and the ribbon's line, at the smallest chips. */
export const RIBBON_HEIGHT = 308;
export const RIBBON_Y = 280;
/** The ribbon's width when a narrow drawing stacks it on its own. */
const RIBBON_NARROW_W = 290;
/** The ribbon's region, for a narrow drawing's panels, at the smallest chips. */
const RIBBON_BOX = [16, 252, 322, 308] as const;

/**
 * How far the ribbon moves down at a scale: its chips grow with their text, and
 * the ribbon moves by their growth, so the chips' tops stay at the same height
 * and the drawing above never meets them.
 */
function ribbonShift(pxPerUnit: number): number {
  const c = textAt(9, pxPerUnit) / 9;
  return 17 * (c - 1);
}

/** The ribbon's line at the scale it renders. */
function useRibbonY(): number {
  return RIBBON_Y + ribbonShift(useHoodView().pxPerUnit);
}

/** The ribbon at the foot of a drawing, or a live run's line in its place. */
export function RibbonRow({
  items,
  t,
  at,
  drawn = null,
  shift = 0,
}: {
  items: readonly RibbonItem[];
  t: number;
  at?: readonly number[];
  /** Said where the ribbon would be when there is none: a live run's honesty line. */
  drawn?: string | null;
  /** How much further down a wide drawing puts the ribbon, to clear what lies above. */
  shift?: number;
}) {
  const narrow = useNarrow();
  const y = useRibbonY() + (narrow ? 0 : shift);
  const width = narrow ? RIBBON_NARROW_W : X1 - X0;
  if (items.length > 0)
    return <TranscriptRibbon items={items} y={y} t={t} width={width} {...(at ? { at } : {})} />;
  if (drawn)
    return (
      <Part>
        <Para x={X0} y={y} width={width}>
          {drawn}
        </Para>
      </Part>
    );
  return null;
}

/**
 * The height of a drawing with the ribbon, and the ribbon's region for a narrow
 * drawing's panels: both grow by the chips' growth below and above the line,
 * and a wide drawing by the `shift` its ribbon takes.
 */
export function useRibbonFrame(shift = 0): {
  height: number;
  panel: (node: ReactNode) => StarkPanel;
} {
  const { pxPerUnit, narrow } = useHoodView();
  const stacked = ribbonShift(
    pxPerUnit * panelScale({ key: "ribbon", box: RIBBON_BOX, node: null }),
  );
  return {
    height: Math.ceil(RIBBON_HEIGHT + 2 * ribbonShift(pxPerUnit) + (narrow ? 0 : shift)),
    panel: (node) => ({
      key: "ribbon",
      box: [RIBBON_BOX[0], RIBBON_BOX[1], RIBBON_BOX[2], Math.ceil(RIBBON_BOX[3] + 2 * stacked)],
      node,
    }),
  };
}

const LAYOUT: TreeLayout = { x0: X0 + 4, x1: X1 - 4, leafY: 190, gap: 20 };

export function describeTraceCommitment(props: StarkDrawingProps): string {
  const pr = props.run?.prover;
  if (!pr) {
    if (props.run)
      return "Not reached: the browser stopped at the trace, so nothing was committed.";
    return "The extended trace's rows, each with a salt, are hashed in pairs up to one Merkle root, which is absorbed into the transcript. Drawn, not computed.";
  }
  const t = pr.traceCommitment;
  const leaf = t.leaves[0];
  return `The ${t.leaves.length} extended rows are the leaves. Leaf 0 is SHA-256 of 0x00, its salt ${leaf?.salt} and its row (${leaf?.values.join(", ")}); each node is SHA-256 of 0x01 and its two children. ${t.levels.length} levels lead to the root ${t.root}. The root is absorbed into the transcript, which then gives the constraint challenge α = ${pr.challenges.alpha}.`;
}

/** The hints of the trace commitment: the leaves, leaf 0 and its path, the levels, the root, the hash rule. */
function commitmentHints(computed: boolean, ribbon: readonly RibbonItem[]): HoodHint[] {
  return [
    {
      id: "leaves",
      name: "Leaves",
      text: "One leaf per extended row: the row's values hashed together with a salt, which stands in for the hiding mode's randomness.",
    },
    ...(computed
      ? [
          {
            id: "leaf-0",
            name: "Leaf 0",
            text: "Extended row 0 with its salt. To open it later, the browser also sends the sibling hashes on its path, and anyone can recompute the root from them.",
            links: [MERKLE_TAGS.path, MERKLE_TAGS.siblings, "root"],
          },
        ]
      : []),
    {
      id: "nodes",
      name: "Hash levels",
      text: "Each node is the hash of its two children. Change any leaf and the root changes too.",
    },
    {
      id: "root",
      name: "Trace root",
      text: "One hash that commits to every salted row. It goes into the transcript before any challenge is drawn.",
      links: ["tx-trace-root", MERKLE_TAGS.root],
    },
    {
      id: "hash-rule",
      name: "Hash rule",
      text: "Leaves and nodes are hashed with different prefixes, 0x00 and 0x01, so a leaf can never pass for a node.",
    },
    ...transcriptHints(ribbon, { "tx-trace-root": ["root"] }),
  ];
}

export function TraceCommitmentDrawing(props: StarkDrawingProps) {
  const { run, frame } = props;
  const p = shownProgress(props);
  const ribbonFrame = useRibbonFrame();
  const narrow = useNarrow();
  const formulaSize = useText(9);
  const noteSize = useText(9.5);
  const pr = run?.prover ?? null;
  const mode = modeFor(run, pr !== null);
  const tree = pr?.traceCommitment ?? null;
  const rootT = easeOut(span(p, 0.8, 0.88));
  const events = pr?.transcript ?? [];
  const ribbon = ribbonFor(events.slice(0, 5), (e) => e.index === 3 || e.index === 4, 2);
  const rootY = levelY(LAYOUT, 6);

  const head = (
    <Eyebrow x={X0} y={30}>
      {narrow
        ? tree
          ? `Merkle commitment · ${LDE_SIZE} leaves`
          : "Merkle commitment"
        : tree
          ? `Merkle commitment · extended trace, ${LDE_SIZE} leaves`
          : "Merkle commitment · extended trace"}
    </Eyebrow>
  );
  const treeNode = (
    <g>
      <MerkleTreeFigure
        layout={LAYOUT}
        tree={tree}
        leaves={LDE_SIZE}
        rows={span(p, 0, 0.16)}
        hash={span(p, 0.16, 0.8)}
        labelLevels={narrow ? 2 : 3}
        {...(tree ? { pathLeaf: 0 } : {})}
        hints={{ leaves: "leaves", leaf: tree ? "leaf-0" : undefined, nodes: "nodes" }}
      />
      {rootT > 0 ? (
        <Part hint="root">
          <g opacity={rootT < 1 ? n2(rootT) : undefined}>
            <path
              d={`M240 ${rootY - 5}V${rootY - 12}`}
              strokeWidth={0.8}
              className="stroke-line-strong"
            />
            <Chip
              x={156}
              y={rootY - 32}
              w={168}
              h={20}
              size={10}
              box={`${STARK.soft} ${STARK.stroke}`}
            >
              {tree ? `Root ${shortHex(tree.root, 8, 6)}` : "Root"}
            </Chip>
          </g>
        </Part>
      ) : null}
    </g>
  );
  // The notes end just over the ribbon. The formula takes two lines when one cannot
  // hold it at the size it renders, and the leaf's line moves up to make room.
  const leafLine = tree
    ? `Leaf 0: row (${tree.leaves[0]?.values.join(", ")}), salt ${tree.leaves[0]?.salt}`
    : "";
  const formula = ["leaf = SHA-256(0x00 ‖ salt ‖ row)", "node = SHA-256(0x01 ‖ left ‖ right)"];
  const formulaOne =
    !narrow && textWidth(formula.join(" · "), formulaSize, { mono: true }) <= X1 - X0;
  const formulaLines = formulaOne ? [formula.join(" · ")] : formula;
  const pitch = Math.max(13, formulaSize * 1.4);
  const leafY = 251 - formulaLines.length * pitch;
  const rowsBeside =
    X0 + textWidth(leafLine, noteSize) + 12 <= X1 - textWidth("64 salted rows", noteSize);
  const notes = (
    <g>
      {tree ? (
        <Part hint="leaf-0" shown={span(p, 0.08, 0.16) > 0}>
          <Label
            x={X0}
            y={leafY}
            size={9.5}
            className="fill-ink-muted"
            opacity={span(p, 0.08, 0.16)}
          >
            {leafLine}
          </Label>
        </Part>
      ) : null}
      {tree && rowsBeside ? (
        <Part tags={["leaves"]}>
          <Label
            x={X1}
            y={leafY}
            size={9.5}
            anchor="end"
            className="fill-ink-faint"
            opacity={span(p, 0.08, 0.16)}
            minor
          >
            64 salted rows
          </Label>
        </Part>
      ) : null}
      <Part hint="hash-rule" shown={span(p, 0.16, 0.26) > 0}>
        <g opacity={n2(span(p, 0.16, 0.26))}>
          {formulaLines.map((line, k) => (
            <Label
              key={line}
              x={X0}
              y={251 - (formulaLines.length - 1 - k) * pitch}
              size={9}
              className="fill-ink-faint"
              mono
            >
              {line}
            </Label>
          ))}
        </g>
      </Part>
    </g>
  );
  const ribbonNode = (
    <RibbonRow
      items={ribbon}
      t={span(p, 0.86, 1)}
      drawn={
        mode === "drawn" ? "The stub commits to nothing: the tree is drawn, not computed." : null
      }
    />
  );
  return (
    <StarkSvg
      stage="trace-commitment"
      status={frame.status}
      title={STARK_TITLES["trace-commitment"]}
      desc={describeTraceCommitment(props)}
      mode={mode}
      hints={commitmentHints(tree !== null, ribbon)}
      height={ribbonFrame.height}
      panels={[
        { key: "head", box: [16, 18, 320, 36], node: head },
        { key: "tree", box: [20, 34, 460, 222], node: treeNode },
        { key: "notes", box: [16, Math.min(224, leafY - 14), 320, 258], node: notes },
        ribbonFrame.panel(ribbonNode),
      ]}
    >
      {head}
      {treeNode}
      {notes}
      {ribbonNode}
    </StarkSvg>
  );
}
