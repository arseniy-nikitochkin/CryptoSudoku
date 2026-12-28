/**
 * The trace commitment: the 64 salted extended rows hashed up to one root,
 * which goes into the transcript; the constraint challenge α comes out.
 */

import { LDE_SIZE } from "../params.ts";
import { STARK_TITLES } from "../titles.ts";
import { easeOut, n2, span } from "./geometry.ts";
import {
  Chip,
  Eyebrow,
  Label,
  modeFor,
  ribbonFor,
  STARK,
  StarkSvg,
  shortHex,
  TranscriptRibbon,
  X0,
  X1,
} from "./kit.tsx";
import { levelY, MerkleTreeFigure, type TreeLayout } from "./merkle.tsx";
import { type StarkDrawingProps, shownProgress } from "./props.ts";

/** Height of drawings that carry the transcript ribbon, and the ribbon's line. */
export const RIBBON_HEIGHT = 308;
export const RIBBON_Y = 280;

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
  const pr = run?.prover ?? null;
  const mode = modeFor(run, pr !== null);
  const tree = pr?.traceCommitment ?? null;
  const rootT = easeOut(span(p, 0.8, 0.88));
  const events = pr?.transcript ?? [];
  const ribbon = ribbonFor(events.slice(0, 5), (e) => e.index === 3 || e.index === 4, 2);
  const rootY = levelY(LAYOUT, 6);
  return (
    <StarkSvg
      stage="trace-commitment"
      status={frame.status}
      title={STARK_TITLES["trace-commitment"]}
      desc={describeTraceCommitment(props)}
      mode={mode}
      height={RIBBON_HEIGHT}
    >
      <Eyebrow x={X0} y={30}>
        {`Merkle commitment · extended trace, ${LDE_SIZE} leaves`}
      </Eyebrow>
      <MerkleTreeFigure
        layout={LAYOUT}
        tree={tree}
        leaves={LDE_SIZE}
        rows={span(p, 0, 0.16)}
        hash={span(p, 0.16, 0.8)}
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
        >
          64 salted rows
        </Label>
      ) : null}
      <Label x={X0} y={251} size={9} className="fill-ink-faint" mono opacity={span(p, 0.16, 0.26)}>
        leaf = SHA-256(0x00 ‖ salt ‖ row) · node = SHA-256(0x01 ‖ left ‖ right)
      </Label>
      {mode === "drawn" ? (
        <Label x={X0} y={RIBBON_Y} size={10.5} className="fill-ink-faint">
          The stub commits to nothing: the tree is drawn, not computed.
        </Label>
      ) : null}
      {ribbon.length > 0 ? (
        <TranscriptRibbon items={ribbon} y={RIBBON_Y} t={span(p, 0.86, 1)} />
      ) : null}
    </StarkSvg>
  );
}
