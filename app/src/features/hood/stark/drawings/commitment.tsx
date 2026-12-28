/**
 * The trace commitment: the 64 salted extended rows hashed up to one root,
 * which goes into the transcript; the constraint challenge α comes out.
 */

import type { ReactNode } from "react";
import { LDE_SIZE } from "../params.ts";
import { STARK_TITLES } from "../titles.ts";
import { easeOut, n2, span } from "./geometry.ts";
import {
  Chip,
  Eyebrow,
  Label,
  modeFor,
  Para,
  type RibbonItem,
  ribbonFor,
  STARK,
  type StarkPanel,
  StarkSvg,
  shortHex,
  TranscriptRibbon,
  useNarrow,
  X0,
  X1,
} from "./kit.tsx";
import { levelY, MerkleTreeFigure, type TreeLayout } from "./merkle.tsx";
import { type StarkDrawingProps, shownProgress } from "./props.ts";

/** Height of drawings that carry the transcript ribbon, and the ribbon's line. */
export const RIBBON_HEIGHT = 308;
export const RIBBON_Y = 280;
/** The ribbon's width when a narrow drawing stacks it on its own. */
const RIBBON_NARROW_W = 290;

/** The ribbon at the foot of a drawing, or a live run's line in its place. */
export function RibbonRow({
  items,
  t,
  at,
  drawn = null,
}: {
  items: readonly RibbonItem[];
  t: number;
  at?: readonly number[];
  /** Said where the ribbon would be when there is none: a live run's honesty line. */
  drawn?: string | null;
}) {
  const narrow = useNarrow();
  const width = narrow ? RIBBON_NARROW_W : X1 - X0;
  if (items.length > 0)
    return (
      <TranscriptRibbon items={items} y={RIBBON_Y} t={t} width={width} {...(at ? { at } : {})} />
    );
  if (drawn)
    return (
      <Para x={X0} y={RIBBON_Y} width={width}>
        {drawn}
      </Para>
    );
  return null;
}

/** The ribbon's region, for a narrow drawing's panels. */
export function ribbonPanel(node: ReactNode): StarkPanel {
  return { key: "ribbon", box: [16, 252, 322, 308], node };
}

const LAYOUT: TreeLayout = { x0: X0 + 4, x1: X1 - 4, leafY: 190, gap: 20 };

export function describeTraceCommitment(props: StarkDrawingProps): string {
  const pr = props.run?.prover;
  if (!pr) {
    if (props.run) return "Not reached: the prover stopped at the trace, so nothing was committed.";
    return "The extended trace's rows, each with a salt, are hashed in pairs up to one Merkle root, which is absorbed into the transcript. Drawn, not computed.";
  }
  const t = pr.traceCommitment;
  const leaf = t.leaves[0];
  return `The ${t.leaves.length} extended rows are the leaves. Leaf 0 is SHA-256 of 0x00, its salt ${leaf?.salt} and its row (${leaf?.values.join(", ")}); each node is SHA-256 of 0x01 and its two children. ${t.levels.length} levels lead to the root ${t.root}. The root is absorbed into the transcript, which then gives the constraint challenge α = ${pr.challenges.alpha}.`;
}

export function TraceCommitmentDrawing(props: StarkDrawingProps) {
  const { run, frame } = props;
  const p = shownProgress(props);
  const narrow = useNarrow();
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
        ? `Merkle commitment · ${LDE_SIZE} leaves`
        : `Merkle commitment · extended trace, ${LDE_SIZE} leaves`}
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
      />
      {rootT > 0 ? (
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
            {tree ? `root ${shortHex(tree.root, 8, 6)}` : "root"}
          </Chip>
        </g>
      ) : null}
    </g>
  );
  const notes = (
    <g>
      {tree ? (
        <Label x={X0} y={236} size={9.5} className="fill-ink-muted" opacity={span(p, 0.08, 0.16)}>
          {`leaf 0: row (${tree.leaves[0]?.values.join(", ")}), salt ${tree.leaves[0]?.salt}`}
        </Label>
      ) : null}
      {tree ? (
        <Label
          x={X1}
          y={236}
          size={9.5}
          anchor="end"
          className="fill-ink-faint"
          opacity={span(p, 0.08, 0.16)}
          minor
        >
          64 salted rows
        </Label>
      ) : null}
      {narrow ? (
        <g opacity={n2(span(p, 0.16, 0.26))}>
          <Label x={X0} y={251} size={9} className="fill-ink-faint" mono>
            leaf = SHA-256(0x00 ‖ salt ‖ row)
          </Label>
          <Label x={X0} y={264} size={9} className="fill-ink-faint" mono>
            node = SHA-256(0x01 ‖ left ‖ right)
          </Label>
        </g>
      ) : (
        <Label
          x={X0}
          y={251}
          size={9}
          className="fill-ink-faint"
          mono
          opacity={span(p, 0.16, 0.26)}
        >
          leaf = SHA-256(0x00 ‖ salt ‖ row) · node = SHA-256(0x01 ‖ left ‖ right)
        </Label>
      )}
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
      height={RIBBON_HEIGHT}
      panels={[
        { key: "head", box: [16, 18, 320, 36], node: head },
        { key: "tree", box: [20, 34, 460, 222], node: treeNode },
        { key: "notes", box: [16, 224, 320, 270], node: notes },
        ribbonPanel(ribbonNode),
      ]}
    >
      {head}
      {treeNode}
      {notes}
      {ribbonNode}
    </StarkSvg>
  );
}
