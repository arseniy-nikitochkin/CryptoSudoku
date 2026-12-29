/**
 * The proof's anatomy: its bytes as segments, part by part. In the lab, the
 * toy proof's own 3,770 bytes; in a live run, the same parts scaled to the
 * stub's placeholder size, labelled as placeholder proportions.
 */

import { formatInteger } from "../../../../lib/format.ts";
import { type HoodHint, Part } from "../../draw/hints.tsx";
import {
  type ProofAnatomy,
  type ProofSegment,
  proofAnatomy,
  type ScaledProofAnatomy,
  scaledProofAnatomy,
} from "../proof.ts";
import { STARK_TITLES } from "../titles.ts";
import { easeOut, n2, span } from "./geometry.ts";
import {
  Eyebrow,
  Label,
  Para,
  STARK,
  StarkSvg,
  useNarrow,
  useText,
  wrapText,
  X0,
  X1,
} from "./kit.tsx";
import { STUB_PROOF_BYTES, type StarkDrawingProps, shownProgress } from "./props.ts";

const BAR_Y = 62;
const BAR_H = 22;
const ZOOM_Y = 128;
const ZOOM_H = 18;
/** Narrow: the drawing is this wide, and stacks as one panel scaled up. */
const NARROW_W = 290;
const OPENINGS_CAPTION =
  "4 queries × (trace row, quotient row, a pair in each of 4 FRI rounds), each with its Merkle path";

/** A segment's colour: roots strong, values mid, salts faint, paths soft. */
export function segmentClass(s: ProofSegment): { className: string; opacity?: number } {
  if (s.part === "commitments") return { className: STARK.fill };
  if (s.part === "fri-roots") return { className: STARK.fill, opacity: 0.6 };
  if (s.part === "evaluations") return { className: "fill-ink-muted" };
  if (s.part === "final-polynomial") return { className: "fill-ink" };
  if (s.part === "nonce") return { className: "fill-ink-faint" };
  if (s.kind === "values") return { className: STARK.fill, opacity: 0.85 };
  if (s.kind === "salt") return { className: "fill-ink-faint" };
  return { className: STARK.soft };
}

/** The anatomy a drawing shows: the toy proof's, or the placeholder one for a live run. */
export function anatomyFor(props: StarkDrawingProps): ProofAnatomy | ScaledProofAnatomy | null {
  if (props.run) return props.run.proof?.anatomy ?? null;
  return scaledProofAnatomy(props.live?.proofBytes ?? STUB_PROOF_BYTES);
}

const SHORT: Record<string, string> = {
  "trace-root": "Trace",
  "quotient-root": "Quotient",
  "ood-values": "OOD",
  "fri-0-root": "FRI 0",
  "fri-1-root": "FRI 1",
  "fri-2-root": "FRI 2",
  "fri-3-root": "FRI 3",
  "final-layer": "Final",
  nonce: "Nonce",
};

/** The hint id of a proof part, shared by the upload's drawing of the same bytes. */
export const partHint = (part: ProofSegment["part"]) => `part-${part}`;

/** Hints of the proof's parts, by part: what each holds and why the verifier needs it. */
export const PART_HINTS: readonly HoodHint[] = [
  {
    id: partHint("commitments"),
    name: "Trace and quotient commitments",
    text: "The two Merkle roots. The verifier replays the transcript from them and checks every opened row against them.",
  },
  {
    id: partHint("evaluations"),
    name: "Out-of-domain evaluations",
    text: "The committed curves' values at ζ and its shifts, for the check C(ζ) = Q(ζ)·(ζ¹⁶ − 1).",
  },
  {
    id: partHint("fri-roots"),
    name: "FRI round commitments",
    text: "One Merkle root per folding round. Each fixes its layer before that round's β is drawn.",
  },
  {
    id: partHint("final-polynomial"),
    name: "Final polynomial",
    text: "The last FRI layer, sent whole so that the verifier can check it is a constant.",
  },
  {
    id: partHint("nonce"),
    name: "Grinding nonce",
    text: "The nonce whose hash meets the zero-bit target. The verifier checks it with one hash.",
  },
  {
    id: partHint("query-openings"),
    name: "Query openings",
    text: "For each query: the trace row, the quotient row and one pair per FRI round, with their salts and Merkle paths.",
    links: ["kind-values", "kind-salts", "kind-paths"],
  },
];

/** The anatomy's hints: the bar, each part, the query boundaries, the header and the openings' kinds. */
function anatomyHints(placeholder: boolean): HoodHint[] {
  return [
    {
      id: "bar",
      name: placeholder ? "The stub's proof" : "The proof",
      text: placeholder
        ? "The stub's random placeholder bytes, drawn with the toy proof's parts scaled to that size. Not a measurement."
        : "Every byte of the toy proof in order, computed with toy parameters and coloured by part.",
    },
    ...PART_HINTS,
    {
      id: "query-bounds",
      name: "Query boundaries",
      text: "Where each query's openings begin. Every query carries the same kinds of openings.",
      links: [partHint("query-openings")],
    },
    {
      id: "header",
      name: "Header, magnified",
      text: "The proof's first bytes, before the openings: the roots, the out-of-domain values, the final layer and the nonce.",
      links: (
        ["commitments", "evaluations", "fri-roots", "final-polynomial", "nonce"] as const
      ).map(partHint),
    },
    {
      id: "kind-values",
      name: "Opened values",
      text: "The opened rows and FRI pairs. From them the verifier recomputes the leaves' hashes, D(x) and the folds.",
    },
    {
      id: "kind-salts",
      name: "Salts",
      text: "The salt of each opened leaf, needed to recompute its hash. It stands in for the hiding mode's randomness.",
    },
    {
      id: "kind-paths",
      name: "Merkle paths",
      text: "The sibling hashes from each opened leaf up to its root. They are most of a STARK proof's bytes.",
      links: [partHint("query-openings")],
    },
  ];
}

export function describeAnatomy(props: StarkDrawingProps): string {
  const a = anatomyFor(props);
  if (!a) return "Not reached: the prover made no proof.";
  const parts = a.parts.map((part) => `${part.label}, ${formatInteger(part.bytes)} B`).join("; ");
  if (a.placeholder)
    return `Placeholder proportions: the stub sends ${formatInteger(a.total)} random bytes. Drawn with the toy proof's parts scaled to that size: ${parts}. ${a.note}`;
  const q = a.queryOpenings;
  return `The toy proof is ${formatInteger(a.total)} bytes in a fixed layout: ${parts}. The query openings hold ${formatInteger(q.values)} B of values, ${formatInteger(q.salts)} B of salts and ${formatInteger(q.paths)} B of Merkle path hashes, so paths are most of the proof.`;
}

export function AnatomyDrawing(props: StarkDrawingProps) {
  const { run, frame } = props;
  const p = shownProgress(props);
  const own = anatomyFor(props);
  const mode = run ? (own ? "computed" : "not-reached") : "drawn";
  // Not reached: the fixed layout's shape alone, faded under the reason.
  const a = own ?? proofAnatomy();
  const quiet = own === null;
  const narrow = useNarrow();
  const W = narrow ? NARROW_W : X1 - X0;
  const right = X0 + W;
  // Narrow: one more line for the small parts. The openings' caption wraps at the
  // size it renders, and the rows under it move down by its extra lines.
  const smallExtra = narrow ? 14 : 0;
  const captionSize = useText(9.5);
  const captionLines = wrapText(OPENINGS_CAPTION, captionSize, W).length;
  const dy = smallExtra + (captionLines - 1) * captionSize * 1.32;
  const fill = easeOut(span(p, 0, 0.45));
  const zoom = easeOut(span(p, 0.45, 0.7));
  const inside = easeOut(span(p, 0.7, 1));
  const total = a.total;
  const header = a.segments.filter((s) => s.part !== "query-openings");
  const headerBytes = header.reduce((sum, s) => sum + s.length, 0);
  const queryBytes = a.parts.find((x) => x.key === "query-openings")?.bytes ?? 0;
  const xOf = (offset: number) => X0 + (offset / total) * W;
  const zoomX = (offset: number) => X0 + (offset / Math.max(1, headerBytes)) * W;
  const shownBytes = Math.round(fill * total);
  const kinds = a.placeholder ? null : a.queryOpenings;
  const scaledKinds = (["values", "salt", "path"] as const).map((kind) =>
    a.segments
      .filter((s) => s.part === "query-openings" && s.kind === kind)
      .reduce((sum, s) => sum + s.length, 0),
  );

  const body = (
    <g>
      <Eyebrow x={X0} y={30}>
        {quiet
          ? "The proof"
          : a.placeholder
            ? `${narrow ? "The proof" : "The stub's proof"} · ${formatInteger(total)} placeholder bytes`
            : `The proof · ${formatInteger(total)} bytes`}
      </Eyebrow>
      {!quiet ? (
        <g>
          <Part hint="bar">
            <Label x={right} y={BAR_Y - 8} size={10} anchor="end" className="fill-ink-muted" mono>
              {`${formatInteger(shownBytes)} B`}
            </Label>
            <Label x={X0} y={BAR_Y - 8} size={9.5} className="fill-ink-faint">
              {a.placeholder
                ? narrow
                  ? "Parts scaled, not measured"
                  : "The toy proof's parts, scaled: not a measurement"
                : "Every byte, in order"}
            </Label>
            <rect x={X0} y={BAR_Y} width={W} height={BAR_H} rx={3} className="fill-sunken" />
          </Part>
          {a.segments.map((s) => {
            if (xOf(s.offset) - X0 > fill * W) return null;
            const right = Math.min(xOf(s.offset + s.length), X0 + fill * W);
            const look = segmentClass(s);
            return (
              <Part key={s.key} hint={partHint(s.part)}>
                <rect
                  x={n2(xOf(s.offset))}
                  y={BAR_Y}
                  width={n2(Math.max(0.4, right - xOf(s.offset)))}
                  height={BAR_H}
                  opacity={look.opacity}
                  className={look.className}
                />
              </Part>
            );
          })}
          {/* Query boundaries. */}
          {[0, 1, 2, 3].map((q) => {
            const first = a.segments.find((s) => s.query === q);
            if (!first || xOf(first.offset) - X0 > fill * W) return null;
            return (
              <Part key={`q${q}`} hint="query-bounds">
                <path
                  d={`M${n2(xOf(first.offset))} ${BAR_Y - 3}V${BAR_Y + BAR_H + 3}`}
                  strokeWidth={1}
                  className="stroke-ink-muted"
                />
                <Label
                  x={xOf(first.offset) + 4}
                  y={BAR_Y + BAR_H + 12}
                  size={9}
                  className="fill-ink-faint"
                  mono
                >
                  {`q${["₀", "₁", "₂", "₃"][q]}`}
                </Label>
              </Part>
            );
          })}

          {/* The header, magnified. */}
          {zoom > 0 ? (
            <g opacity={zoom < 1 ? n2(zoom) : undefined}>
              <Part hint="header">
                <path
                  d={`M${X0} ${BAR_Y + BAR_H}L${X0} ${ZOOM_Y}M${n2(xOf(headerBytes))} ${BAR_Y + BAR_H}L${right} ${ZOOM_Y}`}
                  strokeWidth={0.8}
                  strokeDasharray="2 3"
                  className="stroke-line-strong"
                />
                <Label x={X0} y={ZOOM_Y - 8} size={9.5} className="fill-ink-faint">
                  {narrow
                    ? `The first ${formatInteger(headerBytes)} B, magnified`
                    : `The first ${formatInteger(headerBytes)} B, magnified: roots, out-of-domain values, final layer, nonce`}
                </Label>
              </Part>
              {header.map((s) => {
                const look = segmentClass(s);
                const x = zoomX(s.offset);
                const w = zoomX(s.offset + s.length) - x;
                return (
                  <Part key={`z${s.key}`} hint={partHint(s.part)}>
                    <rect
                      x={n2(x)}
                      y={ZOOM_Y}
                      width={n2(Math.max(0.6, w - 1))}
                      height={ZOOM_H}
                      rx={2}
                      opacity={look.opacity}
                      className={look.className}
                    />
                    {w > labelRoom(SHORT[s.key] ?? s.label, narrow) ? (
                      <>
                        <Label
                          x={x + w / 2}
                          y={ZOOM_Y + 30}
                          size={8.5}
                          anchor="middle"
                          className="fill-ink-muted"
                          mono
                        >
                          {SHORT[s.key] ?? s.label}
                        </Label>
                        <Label
                          x={x + w / 2}
                          y={ZOOM_Y + 41}
                          size={8.5}
                          anchor="middle"
                          className="fill-ink-faint"
                          mono
                        >
                          {`${s.length} B`}
                        </Label>
                      </>
                    ) : null}
                  </Part>
                );
              })}
              {(() => {
                const small = header.filter(
                  (s) =>
                    zoomX(s.offset + s.length) - zoomX(s.offset) <=
                    labelRoom(SHORT[s.key] ?? s.label, narrow),
                );
                if (small.length === 0) return null;
                const last = small[small.length - 1] as ProofSegment;
                const xEnd = zoomX(last.offset + last.length);
                return (
                  <Part tags={small.map((s) => partHint(s.part))}>
                    <path
                      d={`M${n2(xEnd - 6)} ${ZOOM_Y + ZOOM_H + 2}V${ZOOM_Y + ZOOM_H + 26}`}
                      strokeWidth={0.8}
                      className="stroke-line-strong"
                    />
                    {narrow ? (
                      <Para
                        x={X0}
                        y={ZOOM_Y + 52}
                        width={W}
                        size={8.5}
                        lineHeight={1.4}
                        className="fill-ink-muted"
                        mono
                      >
                        {small.map((s) => `${SHORT[s.key] ?? s.label} ${s.length} B`).join(" · ")}
                      </Para>
                    ) : (
                      <Label
                        x={X1}
                        y={ZOOM_Y + 52}
                        size={8.5}
                        anchor="end"
                        className="fill-ink-muted"
                        mono
                      >
                        {small.map((s) => `${SHORT[s.key] ?? s.label} ${s.length} B`).join(" · ")}
                      </Label>
                    )}
                  </Part>
                );
              })()}
            </g>
          ) : null}

          {/* Inside the query openings. */}
          {inside > 0 ? (
            <g opacity={inside < 1 ? n2(inside) : undefined}>
              <Part hint={partHint("query-openings")}>
                <Label x={X0} y={214 + smallExtra} size={10.5} className="fill-ink">
                  {`Query openings · ${formatInteger(queryBytes)} B, ${Math.round((queryBytes / total) * 100)}%`}
                </Label>
                <Para x={X0} y={229 + smallExtra} width={W} size={9.5}>
                  {OPENINGS_CAPTION}
                </Para>
              </Part>
              {(() => {
                const [values = 0, salts = 0, paths = 0] = kinds
                  ? [kinds.values, kinds.salts, kinds.paths]
                  : scaledKinds;
                const sum = Math.max(1, values + salts + paths);
                const parts = [
                  {
                    key: "values",
                    label: "Values",
                    bytes: values,
                    look: { className: STARK.fill, opacity: 0.85 },
                  },
                  {
                    key: "salts",
                    label: "Salts",
                    bytes: salts,
                    look: { className: "fill-ink-faint", opacity: undefined },
                  },
                  {
                    key: "paths",
                    label: "Merkle paths",
                    bytes: paths,
                    look: { className: STARK.soft, opacity: undefined },
                  },
                ];
                let x = X0;
                return parts.map((part) => {
                  const w = (part.bytes / sum) * W * inside;
                  const at = x;
                  x += (part.bytes / sum) * W;
                  return (
                    <Part key={part.key} hint={`kind-${part.key}`}>
                      <rect
                        x={n2(at)}
                        y={240 + dy}
                        width={n2(Math.max(0.6, w - 1))}
                        height={14}
                        rx={2}
                        opacity={part.look.opacity}
                        className={part.look.className}
                      />
                      <Label
                        x={part.key === "paths" ? right : at + (part.key === "salts" ? 30 : 0)}
                        y={dy + (part.key === "salts" ? 280 : 268)}
                        size={9}
                        anchor={part.key === "paths" ? "end" : "start"}
                        className="fill-ink-muted"
                        mono
                      >
                        {`${part.label} ${formatInteger(part.bytes)} B`}
                      </Label>
                    </Part>
                  );
                });
              })()}
            </g>
          ) : null}
        </g>
      ) : (
        <g>
          <rect x={X0} y={BAR_Y} width={W} height={BAR_H} rx={3} className="fill-sunken" />
          {a.segments.map((s) => (
            <rect
              key={s.key}
              x={n2(xOf(s.offset))}
              y={BAR_Y}
              width={n2(Math.max(0.4, xOf(s.offset + s.length) - xOf(s.offset)))}
              height={BAR_H}
              className="fill-line-strong"
            />
          ))}
        </g>
      )}
    </g>
  );

  return (
    <StarkSvg
      stage="proof"
      status={frame.status}
      title={STARK_TITLES.proof}
      desc={describeAnatomy(props)}
      mode={mode}
      hints={anatomyHints(a.placeholder)}
      tag={a.placeholder ? "Placeholder proportions" : undefined}
      reason="Not reached: the prover made no proof."
      height={300 + dy}
      panels={[{ key: "proof", box: [16, 18, X0 + NARROW_W + 8, 290 + dy], node: body }]}
    >
      {body}
    </StarkSvg>
  );
}

/** Room a zoomed segment needs for its label, in view-box units. */
function labelRoom(label: string, narrow: boolean): number {
  return Math.max(30, label.length * (narrow ? 6.2 : 5.2) + 4);
}
