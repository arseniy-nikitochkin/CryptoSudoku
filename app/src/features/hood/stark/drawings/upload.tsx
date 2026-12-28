/**
 * The chunked upload: the proof is cut into chunks of at most 960 bytes, each
 * written to a buffer account by its own transaction. The lab computes the
 * chunks of the toy proof and draws the transactions; a live run follows the
 * stub's real transactions.
 */

import { formatInteger } from "../../../../lib/format.ts";
import { type ProofSegment, proofAnatomy, uploadChunks } from "../proof.ts";
import { STARK_TITLES } from "../titles.ts";
import { anatomyFor, segmentClass } from "./anatomy.tsx";
import { countIn, easeInOut, easeOut, n2, span } from "./geometry.ts";
import { CheckMark, Eyebrow, Label, Para, STARK, StarkSvg, useNarrow, X0, X1 } from "./kit.tsx";
import type { LiveChunk } from "./props.ts";
import { STUB_CHUNK_BYTES, type StarkDrawingProps, shownProgress } from "./props.ts";

const BAR_Y = 54;
const BAR_H = 14;
const CARD_Y = 92;
const CARD_H = 86;
const BUFFER_Y = 208;
const BUFFER_H = 22;
/** Narrow: the drawing is this wide, with the chunk cards two by two, and stacks as one panel. */
const NARROW_W = 290;
const CARD_GAP = 8;

/** The drawing's width and how chunk cards are laid out. */
interface Frame {
  readonly narrow: boolean;
  readonly w: number;
  readonly right: number;
}
const SUB = ["₀", "₁", "₂", "₃"];

interface ChunkView {
  readonly index: number;
  readonly offset: number;
  readonly length: number;
}

/** What one chunk carries, in a few short lines. */
export function chunkCarries(segments: readonly ProofSegment[], chunk: ChunkView): string[] {
  const end = chunk.offset + chunk.length;
  const inside = segments.filter((s) => s.offset < end && s.offset + s.length > chunk.offset);
  const lines: string[] = [];
  const head = inside.filter((s) => s.query === null).reduce((sum, s) => sum + s.length, 0);
  if (head > 0) lines.push(`header, ${head} B`);
  for (let q = 0; q < 4; q++) {
    const mine = segments.filter((s) => s.query === q);
    const here = inside.filter((s) => s.query === q);
    if (here.length === 0) continue;
    const name = (s: ProofSegment) => (s.opening === "fri" ? `FRI ${s.round}` : (s.opening ?? ""));
    const first = here[0] as ProofSegment;
    const last = here[here.length - 1] as ProofSegment;
    lines.push(
      here.length === mine.length
        ? `q${SUB[q]} all 6 openings`
        : `q${SUB[q]} ${name(first)} → ${name(last)}`,
    );
  }
  return lines;
}

export function describeUpload(props: StarkDrawingProps): string {
  const { run, live } = props;
  if (run) {
    if (!run.proof || !run.upload) return "Not reached: there is no proof to upload.";
    const chunks = run.upload.chunks;
    const segs = run.proof.anatomy.segments;
    return `The ${formatInteger(run.proof.size)}-byte toy proof is cut into ${chunks.length} chunks of at most ${run.upload.chunkBytes} bytes, each written to a buffer account bound to the signer by its own transaction: ${chunks.map((c) => `chunk ${c.index + 1}, bytes ${c.offset} to ${c.offset + c.length - 1}, carries ${chunkCarries(segs, c).join(", ")}`).join("; ")}. The lab draws these transactions; nothing is sent.`;
  }
  const chunks = live?.chunks ?? [];
  const confirmed = chunks.filter((c) => c.stage === "confirmed").length;
  return `The stub's ${formatInteger(live?.proofBytes ?? 0)} placeholder bytes go to the buffer account in ${chunks.length} chunks of at most ${live?.chunkBytes ?? 0} bytes, one transaction each: ${confirmed} confirmed so far. What each chunk carries is drawn from the toy proof's proportions.`;
}

export function UploadDrawing(props: StarkDrawingProps) {
  const { run, frame, live } = props;
  const p = shownProgress(props);
  const own = anatomyFor(props);
  // Not reached: the fixed layout's chunks, faded under the reason.
  const a = own ?? proofAnatomy();
  const total = a.total;
  const narrow = useNarrow();
  const fr: Frame = {
    narrow,
    w: narrow ? NARROW_W : X1 - X0,
    right: X0 + (narrow ? NARROW_W : X1 - X0),
  };
  const xOf = (offset: number) => X0 + (offset / total) * fr.w;
  const lab = run !== null;
  const chunks: readonly ChunkView[] = lab
    ? (run.upload?.chunks ?? uploadChunks(total, STUB_CHUNK_BYTES))
    : (live?.chunks ?? []).map((c) => ({ index: c.index, offset: c.offset, length: c.bytes }));
  const mode = lab ? (run.upload ? "computed" : "not-reached") : "drawn";
  const tag = lab ? (run.upload ? "transactions drawn" : undefined) : "placeholder proportions";
  const bar = easeOut(span(p, 0, 0.12));
  const cut = span(p, 0.1, 0.22);

  const chunkBytes = lab ? (run.upload?.chunkBytes ?? 960) : (live?.chunkBytes ?? 960);
  const caption = lab
    ? `the proof, ${formatInteger(total)} B`
    : narrow
      ? `the stub's proof, ${formatInteger(total)} B`
      : `the stub's proof, ${formatInteger(total)} placeholder B`;
  const height = lab && narrow ? labNarrowHeight(chunks.length) : 300;

  const body = (
    <g>
      <Eyebrow x={X0} y={30}>
        {`Chunked upload · ${chunks.length} transactions`}
      </Eyebrow>
      {chunks.length > 0 ? (
        <g>
          <Label x={X0} y={BAR_Y - 6} size={9.5} className="fill-ink-faint">
            {`${caption}, cut every ${formatInteger(chunkBytes)} B`}
          </Label>
          <g opacity={bar < 1 ? n2(bar) : undefined}>
            <rect x={X0} y={BAR_Y} width={fr.w} height={BAR_H} rx={2} className="fill-sunken" />
            {a.segments.map((s) => {
              const look = segmentClass(s);
              return (
                <rect
                  key={s.key}
                  x={n2(xOf(s.offset))}
                  y={BAR_Y}
                  width={n2(Math.max(0.4, xOf(s.offset + s.length) - xOf(s.offset)))}
                  height={BAR_H}
                  opacity={look.opacity}
                  className={look.className}
                />
              );
            })}
          </g>
          {chunks.slice(1).map((c) => {
            const t = span(cut, (c.index - 1) / chunks.length, c.index / chunks.length);
            if (t <= 0) return null;
            return (
              <path
                key={`cut${c.index}`}
                d={`M${n2(xOf(c.offset))} ${BAR_Y - 4}V${n2(BAR_Y + BAR_H + (lab ? 4 + t * 14 : 3))}`}
                strokeWidth={lab ? 1 : 0.7}
                className="stroke-ink"
              />
            );
          })}
          {lab ? (
            <LabChunks
              chunks={chunks}
              segments={a.segments}
              xOf={xOf}
              p={run.upload ? p : Math.min(p, 0.34)}
              fr={fr}
            />
          ) : (
            <LiveChunks chunks={live?.chunks ?? []} xOf={xOf} p={p} fr={fr} />
          )}
        </g>
      ) : (
        <Label x={X0} y={120} size={10.5} className="fill-ink-muted">
          The stub's proof does not exist yet.
        </Label>
      )}
    </g>
  );

  return (
    <StarkSvg
      stage="upload"
      status={frame.status}
      title={STARK_TITLES.upload}
      desc={describeUpload(props)}
      mode={mode}
      tag={tag}
      reason="Not reached: there is no proof to upload."
      height={height}
      panels={[
        {
          key: "upload",
          box: [16, 18, X0 + NARROW_W + 8, (narrow ? height : 300) - 4],
          node: body,
        },
      ]}
    >
      {body}
    </StarkSvg>
  );
}

/** Where a chunk's card sits: in one row, or two by two when narrow. */
function cardBox(c: ChunkView, xOf: (o: number) => number, fr: Frame) {
  if (!fr.narrow) {
    const x0 = xOf(c.offset) + 3;
    const x1 = xOf(c.offset + c.length) - 3;
    return { x0, x1, y: CARD_Y };
  }
  const w = (fr.w - CARD_GAP) / 2;
  const x0 = X0 + (c.index % 2) * (w + CARD_GAP);
  return { x0, x1: x0 + w, y: CARD_Y + Math.floor(c.index / 2) * (CARD_H + CARD_GAP) };
}

/** The buffer's y: under the cards. */
function bufferY(n: number, fr: Frame): number {
  return fr.narrow ? CARD_Y + Math.ceil(n / 2) * (CARD_H + CARD_GAP) + 22 : BUFFER_Y;
}

/** The lab drawing's height when narrow: cards two by two, and the notes wrapped. */
function labNarrowHeight(n: number): number {
  return CARD_Y + Math.ceil(n / 2) * (CARD_H + CARD_GAP) + 22 + BUFFER_H + 14 + 76;
}

function LabChunks({
  chunks,
  segments,
  xOf,
  p,
  fr,
}: {
  chunks: readonly ChunkView[];
  segments: readonly ProofSegment[];
  xOf: (o: number) => number;
  p: number;
  fr: Frame;
}) {
  const bufY = bufferY(chunks.length, fr);
  const cards = span(p, 0.2, 0.34);
  const n = chunks.length;
  const sendAt = (i: number) => 0.34 + (i * 0.6) / n;
  const written = chunks.filter((c) => span(p, sendAt(c.index), sendAt(c.index) + 0.6 / n) >= 1);
  const bytes = written.reduce((sum, c) => sum + c.length, 0);
  const totalBytes = chunks.reduce((sum, c) => sum + c.length, 0);
  return (
    <g>
      {chunks.map((c) => {
        const { x0, x1, y: cardY } = cardBox(c, xOf, fr);
        const w = x1 - x0;
        const appear = easeOut(span(cards, c.index / n, (c.index + 1) / n));
        const send = span(p, sendAt(c.index), sendAt(c.index) + 0.6 / n);
        const travel = easeInOut(span(send, 0, 0.7));
        const done = send >= 1;
        if (appear <= 0) return null;
        const carried = chunkCarries(segments, c);
        const local = (o: number) => x0 + 8 + ((o - c.offset) / c.length) * (w - 16);
        return (
          <g key={c.index} opacity={appear < 1 ? n2(appear) : undefined}>
            <rect
              x={n2(x0)}
              y={cardY}
              width={n2(w)}
              height={CARD_H}
              rx={8}
              strokeWidth={1}
              className={done ? `fill-surface ${STARK.stroke}` : "fill-surface stroke-line-strong"}
            />
            <Label x={x0 + 8} y={cardY + 16} size={10.5} className="fill-ink" weight="medium">
              {`Chunk ${c.index + 1}`}
            </Label>
            {done ? (
              <CheckMark
                x={x1 - 12}
                y={cardY + 12}
                s={9}
                t={span(send, 0.85, 1) * 1.2}
                className="stroke-success"
              />
            ) : null}
            <Label x={x0 + 8} y={cardY + 29} size={8.5} className="fill-ink-faint" mono>
              {`${c.offset}–${c.offset + c.length - 1} · ${c.length} B`}
            </Label>
            {segments
              .filter((s) => s.offset < c.offset + c.length && s.offset + s.length > c.offset)
              .map((s) => {
                const look = segmentClass(s);
                const a = local(Math.max(s.offset, c.offset));
                const b = local(Math.min(s.offset + s.length, c.offset + c.length));
                return (
                  <rect
                    key={s.key}
                    x={n2(a)}
                    y={cardY + 36}
                    width={n2(Math.max(0.4, b - a))}
                    height={7}
                    opacity={look.opacity}
                    className={look.className}
                  />
                );
              })}
            {carried.slice(0, 3).map((line, k) => (
              <Label
                key={line}
                x={x0 + 8}
                y={cardY + 56 + k * 11}
                size={8.5}
                className="fill-ink-muted"
                mono
              >
                {line}
              </Label>
            ))}
            {send > 0 && !done ? (
              <rect
                x={n2(x0 + w / 2 - 14)}
                y={n2(cardY + CARD_H + 2 + travel * (bufY - cardY - CARD_H - 10))}
                width={28}
                height={8}
                rx={2}
                className={STARK.fill}
                opacity={n2(1 - span(send, 0.7, 1))}
              />
            ) : null}
          </g>
        );
      })}
      <Label x={X0} y={bufY + BUFFER_H + 14} size={9.5} className="fill-ink-muted">
        {fr.narrow ? "Buffer account" : "Buffer account, bound to the signer"}
      </Label>
      <Label
        x={fr.right}
        y={bufY + BUFFER_H + 14}
        size={9.5}
        anchor="end"
        className="fill-ink-muted"
        mono
      >
        {`${formatInteger(bytes)} of ${formatInteger(totalBytes)} B`}
      </Label>
      <rect
        x={X0}
        y={bufY}
        width={fr.w}
        height={BUFFER_H}
        rx={4}
        strokeWidth={1}
        className="fill-sunken stroke-line-strong"
      />
      {written.map((c) => (
        <rect
          key={`w${c.index}`}
          x={n2(xOf(c.offset) + 1)}
          y={bufY + 3}
          width={n2(xOf(c.offset + c.length) - xOf(c.offset) - 2)}
          height={BUFFER_H - 6}
          rx={2}
          className={STARK.fill}
          opacity={0.85}
        />
      ))}
      {fr.narrow ? (
        <g>
          <Para x={X0} y={bufY + BUFFER_H + 34} width={fr.w} size={9.5}>
            One transaction per chunk; the lab computes the chunks and draws the transactions,
            nothing is sent.
          </Para>
          <Para x={X0} y={bufY + BUFFER_H + 68} width={fr.w} size={9.5}>
            Verification then reads the proof from the buffer, in 8 steps.
          </Para>
        </g>
      ) : (
        <g>
          <Label x={X0} y={270} size={9.5} className="fill-ink-faint">
            One transaction per chunk; the lab computes the chunks and draws the transactions,
            nothing is sent.
          </Label>
          <Label x={X0} y={285} size={9.5} className="fill-ink-faint">
            Verification then reads the proof from the buffer, in 8 steps.
          </Label>
        </g>
      )}
    </g>
  );
}

const STAGE_CLASS: Record<LiveChunk["stage"], string> = {
  queued: "fill-none stroke-line-strong",
  sending: `${STARK.soft} ${STARK.stroke}`,
  written: `${STARK.fill} stroke-none`,
  confirmed: `${STARK.fill} stroke-none`,
  failed: "fill-danger stroke-none",
};

function LiveChunks({
  chunks,
  xOf,
  p,
  fr,
}: {
  chunks: readonly LiveChunk[];
  xOf: (o: number) => number;
  p: number;
  fr: Frame;
}) {
  const shown = countIn(span(p, 0.15, 0.4), chunks.length, 0, 1);
  const count = (stage: LiveChunk["stage"]) => chunks.filter((c) => c.stage === stage).length;
  const landed = chunks.filter((c) => c.stage === "written" || c.stage === "confirmed");
  const totalBytes = chunks.reduce((sum, c) => sum + c.bytes, 0);
  const landedBytes = landed.reduce((sum, c) => sum + c.bytes, 0);
  return (
    <g>
      <Label x={X0} y={CARD_Y - 4} size={9.5} className="fill-ink-faint">
        one transaction per chunk
      </Label>
      {chunks.map((c) => {
        if (c.index >= shown) return null;
        const x0 = xOf(c.offset) + 1;
        const x1 = xOf(c.offset + c.bytes) - 1;
        return (
          <rect
            key={c.index}
            x={n2(x0)}
            y={CARD_Y + 4}
            width={n2(Math.max(1, x1 - x0))}
            height={28}
            rx={3}
            strokeWidth={1}
            strokeDasharray={c.stage === "queued" ? "2 2" : undefined}
            opacity={c.stage === "written" ? 0.6 : undefined}
            className={STAGE_CLASS[c.stage]}
          />
        );
      })}
      <Label x={X0} y={CARD_Y + 50} size={10} className="fill-ink" mono>
        {`${count("confirmed")} of ${chunks.length} confirmed`}
      </Label>
      <Label
        x={fr.narrow ? X0 : X0 + 150}
        y={CARD_Y + (fr.narrow ? 66 : 50)}
        size={10}
        className="fill-ink-muted"
        mono
      >
        {[
          count("sending") ? `${count("sending")} sending` : "",
          count("written") ? `${count("written")} written` : "",
          count("failed") ? `${count("failed")} failed` : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      </Label>
      <Label x={X0} y={BUFFER_Y + BUFFER_H + 14} size={9.5} className="fill-ink-muted">
        {fr.narrow ? "Buffer account" : "Buffer account, bound to the signer"}
      </Label>
      <Label
        x={fr.right}
        y={BUFFER_Y + BUFFER_H + 14}
        size={9.5}
        anchor="end"
        className="fill-ink-muted"
        mono
      >
        {`${formatInteger(landedBytes)} of ${formatInteger(totalBytes)} B`}
      </Label>
      <rect
        x={X0}
        y={BUFFER_Y}
        width={fr.w}
        height={BUFFER_H}
        rx={4}
        strokeWidth={1}
        className="fill-sunken stroke-line-strong"
      />
      {landed.map((c) => (
        <rect
          key={`w${c.index}`}
          x={n2(xOf(c.offset) + 1)}
          y={BUFFER_Y + 3}
          width={n2(Math.max(1, xOf(c.offset + c.bytes) - xOf(c.offset) - 2))}
          height={BUFFER_H - 6}
          rx={2}
          className={STARK.fill}
          opacity={c.stage === "written" ? 0.55 : 0.85}
        />
      ))}
      {fr.narrow ? (
        <Para x={X0} y={262} width={fr.w} size={9.5}>
          The chunks are real transactions; the bytes are the stub's random placeholder, drawn in
          the toy proof's proportions.
        </Para>
      ) : (
        <g>
          <Label x={X0} y={270} size={9.5} className="fill-ink-faint">
            The chunks are real transactions; the bytes are the stub's random placeholder.
          </Label>
          <Label x={X0} y={285} size={9.5} className="fill-ink-faint">
            The segments above are the toy proof's parts scaled to that size, not a measurement.
          </Label>
        </g>
      )}
    </g>
  );
}
