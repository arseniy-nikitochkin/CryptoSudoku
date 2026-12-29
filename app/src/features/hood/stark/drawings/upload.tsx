/**
 * The chunked upload: the proof is cut into chunks of at most 960 bytes, each
 * written to a buffer account by its own transaction. The lab computes the
 * chunks of the toy proof and draws the transactions; a live run follows the
 * stub's real transactions.
 */

import { formatInteger } from "../../../../lib/format.ts";
import { type HoodHint, Part } from "../../draw/hints.tsx";
import { type ProofSegment, proofAnatomy, uploadChunks } from "../proof.ts";
import { STARK_TITLES } from "../titles.ts";
import { anatomyFor, segmentClass } from "./anatomy.tsx";
import { countIn, easeInOut, easeOut, n2, span } from "./geometry.ts";
import {
  CheckMark,
  Eyebrow,
  Label,
  Para,
  STARK,
  StarkSvg,
  textAt,
  textWidth,
  useNarrow,
  usePanelScale,
  useText,
  wrapText,
  X0,
  X1,
} from "./kit.tsx";
import type { LiveChunk } from "./props.ts";
import { STUB_CHUNK_BYTES, type StarkDrawingProps, shownProgress } from "./props.ts";

const BAR_Y = 54;
const BAR_H = 14;
const CARD_Y = 92;
const BUFFER_Y = 208;
const BUFFER_H = 22;
/** Narrow: the drawing is this wide and stacks as one panel. */
const NARROW_W = 290;
/** The narrow drawing's one panel, for its scale: its width fixes it. */
const NARROW_PANEL = [16, 18, X0 + NARROW_W + 8, 300] as const;
const CARD_GAP = 8;
/** Inner padding of a chunk card. */
const PAD = 8;

/** The drawing's width, and the sizes its text renders at. */
interface Frame {
  readonly narrow: boolean;
  readonly w: number;
  readonly right: number;
  readonly title: number;
  readonly small: number;
  readonly note: number;
  readonly label: number;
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
  if (head > 0) lines.push(`Header, ${head} B`);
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

const LAB_NOTES = [
  "One transaction per chunk; the lab computes the chunks and draws the transactions, nothing is sent.",
  "Verification then reads the proof from the buffer, in 8 steps.",
];
const LIVE_NOTES = [
  "The chunks are real transactions; the bytes are the stub's random placeholder.",
  "The segments above are the toy proof's parts scaled to that size, not a measurement.",
];

/** Where the chunk cards go: one row under the bar, or a grid when a row cannot hold them. */
interface CardLayout {
  readonly boxes: readonly { readonly x0: number; readonly x1: number; readonly y: number }[];
  readonly cardH: number;
  readonly titleY: number;
  readonly rangeY: number;
  readonly stripY: number;
  readonly firstLineY: number;
  readonly linePitch: number;
  readonly bottom: number;
}

/** A chunk card's lines under its title: its byte range, then what it carries. */
function cardLines(segments: readonly ProofSegment[], c: ChunkView): string[] {
  return [
    `${c.offset}–${c.offset + c.length - 1} · ${c.length} B`,
    ...chunkCarries(segments, c).slice(0, 3),
  ];
}

/**
 * The cards' layout from the size their text renders at: each card is as wide
 * as its widest line. One row, each card under its chunk of the bar, when every
 * card fits there; otherwise two columns, or one when two cannot hold them.
 */
function cardLayout(
  chunks: readonly ChunkView[],
  segments: readonly ProofSegment[],
  xOf: (o: number) => number,
  fr: Frame,
): CardLayout {
  const need = chunks.map((c) => {
    const title = textWidth(`Chunk ${c.index + 1}`, fr.title) + 22;
    const lines = cardLines(segments, c).map((l) => textWidth(l, fr.small, { mono: true }));
    return 2 * PAD + Math.max(title, ...lines);
  });
  const titleY = PAD + 0.8 * fr.title;
  const rangeY = titleY + 1.35 * fr.small + 1;
  const stripY = rangeY + 0.5 * fr.small;
  const firstLineY = stripY + 7 + 3 + 0.85 * fr.small;
  const linePitch = 1.3 * fr.small;
  const most = Math.max(1, ...chunks.map((c) => cardLines(segments, c).length - 1));
  const cardH = firstLineY + (most - 1) * linePitch + 0.35 * fr.small + 6;
  const row = chunks.map((c) => ({
    x0: xOf(c.offset) + 3,
    x1: xOf(c.offset + c.length) - 3,
    y: CARD_Y,
  }));
  const rowFits = row.every((b, i) => b.x1 - b.x0 >= (need[i] ?? 0));
  const widest = Math.max(0, ...need);
  const cols = rowFits ? chunks.length : (fr.w - CARD_GAP) / 2 >= widest ? 2 : 1;
  const w = (fr.w - (cols - 1) * CARD_GAP) / cols;
  const boxes = rowFits
    ? row
    : chunks.map((c) => {
        const x0 = X0 + (c.index % cols) * (w + CARD_GAP);
        return { x0, x1: x0 + w, y: CARD_Y + Math.floor(c.index / cols) * (cardH + CARD_GAP) };
      });
  const rows = rowFits ? 1 : Math.ceil(chunks.length / cols);
  return {
    boxes,
    cardH,
    titleY,
    rangeY,
    stripY,
    firstLineY,
    linePitch,
    bottom: CARD_Y + rows * cardH + (rows - 1) * CARD_GAP,
  };
}

/** Lines of notes at the foot, wrapped at the size they render, and where each starts. */
function notesLayout(notes: readonly string[], fr: Frame, y: number) {
  const pitch = fr.note * 1.32;
  let at = y;
  const placed = notes.map((text) => {
    const top = at;
    at += wrapText(text, fr.note, fr.w).length * pitch;
    return { text, y: top };
  });
  return { placed, bottom: at - pitch + 0.35 * fr.note };
}

/** The buffer's caption: the long one when it fits beside the byte count. */
function bufferCaption(bytes: string, fr: Frame): string {
  const long = "Buffer account, bound to the signer";
  return textWidth(long, fr.label) + textWidth(bytes, fr.label, { mono: true }) + 16 <= fr.w
    ? long
    : "Buffer account";
}

/** The upload's hints: the proof's bytes, each chunk's transaction (or all of a live run's), and the buffer. */
function uploadHints(lab: boolean, chunks: readonly ChunkView[]): HoodHint[] {
  return [
    {
      id: "proof-bar",
      name: lab ? "The proof" : "The stub's proof",
      text: lab
        ? "The toy proof's bytes in order, coloured by part and cut into chunks that each fit in one transaction."
        : "The stub's placeholder bytes, coloured with the toy proof's parts scaled to that size, and cut into chunks.",
      links: ["cuts"],
    },
    ...(lab
      ? chunks.map(
          (c): HoodHint => ({
            id: `chunk-${c.index}`,
            name: `Chunk ${c.index + 1}`,
            text: "One transaction writes these bytes at their offset in the buffer. The card lists the parts of the proof they carry.",
            links: [`written-${c.index}`],
          }),
        )
      : [
          {
            id: "chunks",
            name: "Chunk transactions",
            text: "One box per upload transaction of the stub's bytes. Dashed while queued, filled once written, red if it failed.",
            links: ["buffer"],
          },
        ]),
    {
      id: "buffer",
      name: "Buffer account",
      text: "An account bound to the signer that collects the chunks. The verification steps then read the proof from it.",
    },
  ];
}

export function UploadDrawing(props: StarkDrawingProps) {
  const { run, frame, live } = props;
  const p = shownProgress(props);
  const own = anatomyFor(props);
  // Not reached: the fixed layout's chunks, faded under the reason.
  const a = own ?? proofAnatomy();
  const total = a.total;
  const narrow = useNarrow();
  // The sizes the text renders at: the drawing's when it is wide, its panel's when narrow.
  const scale = usePanelScale(NARROW_PANEL);
  const fr: Frame = {
    narrow,
    w: narrow ? NARROW_W : X1 - X0,
    right: X0 + (narrow ? NARROW_W : X1 - X0),
    title: textAt(10.5, scale),
    small: textAt(8.5, scale),
    note: textAt(9.5, scale),
    label: textAt(9.5, scale),
  };
  const xOf = (offset: number) => X0 + (offset / total) * fr.w;
  const lab = run !== null;
  const chunks: readonly ChunkView[] = lab
    ? (run.upload?.chunks ?? uploadChunks(total, STUB_CHUNK_BYTES))
    : (live?.chunks ?? []).map((c) => ({ index: c.index, offset: c.offset, length: c.bytes }));
  const mode = lab ? (run.upload ? "computed" : "not-reached") : "drawn";
  const tag = lab ? (run.upload ? "Transactions drawn" : undefined) : "Placeholder proportions";
  const bar = easeOut(span(p, 0, 0.12));
  const cut = span(p, 0.1, 0.22);

  const chunkBytes = lab ? (run.upload?.chunkBytes ?? 960) : (live?.chunkBytes ?? 960);
  const caption = lab
    ? `The proof, ${formatInteger(total)} B`
    : narrow
      ? `The stub's proof, ${formatInteger(total)} B`
      : `The stub's proof, ${formatInteger(total)} placeholder B`;

  const cards = cardLayout(chunks, a.segments, xOf, fr);
  const bufY = lab ? cards.bottom + 22 : BUFFER_Y;
  const notes = notesLayout(lab ? LAB_NOTES : LIVE_NOTES, fr, bufY + BUFFER_H + 14 + fr.note * 1.9);
  const height = Math.max(300, Math.ceil(notes.bottom + 8));

  const body = (
    <g>
      <Eyebrow x={X0} y={30}>
        {`Chunked upload · ${chunks.length} transactions`}
      </Eyebrow>
      {chunks.length > 0 ? (
        <g>
          <Part hint="proof-bar">
            <Para x={X0} y={BAR_Y - 6} width={fr.w} size={9.5}>
              {`${caption}, cut every ${formatInteger(chunkBytes)} B`}
            </Para>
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
          </Part>
          <Part tags={["cuts"]}>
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
          </Part>
          {lab ? (
            <LabChunks
              chunks={chunks}
              segments={a.segments}
              xOf={xOf}
              p={run.upload ? p : Math.min(p, 0.34)}
              fr={fr}
              cards={cards}
              bufY={bufY}
            />
          ) : (
            <LiveChunks chunks={live?.chunks ?? []} xOf={xOf} p={p} fr={fr} />
          )}
          <Part>
            {notes.placed.map((n) => (
              <Para key={n.text} x={X0} y={n.y} width={fr.w} size={9.5}>
                {n.text}
              </Para>
            ))}
          </Part>
        </g>
      ) : (
        <Part>
          <Label x={X0} y={120} size={10.5} className="fill-ink-muted">
            The stub's proof does not exist yet.
          </Label>
        </Part>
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
      hints={uploadHints(lab, chunks)}
      tag={tag}
      reason="Not reached: there is no proof to upload."
      height={height}
      panels={[
        {
          key: "upload",
          box: [16, 18, X0 + NARROW_W + 8, height - 4],
          node: body,
        },
      ]}
    >
      {body}
    </StarkSvg>
  );
}

function LabChunks({
  chunks,
  segments,
  xOf,
  p,
  fr,
  cards,
  bufY,
}: {
  chunks: readonly ChunkView[];
  segments: readonly ProofSegment[];
  xOf: (o: number) => number;
  p: number;
  fr: Frame;
  cards: CardLayout;
  bufY: number;
}) {
  const shown = span(p, 0.2, 0.34);
  const n = chunks.length;
  const sendAt = (i: number) => 0.34 + (i * 0.6) / n;
  const written = chunks.filter((c) => span(p, sendAt(c.index), sendAt(c.index) + 0.6 / n) >= 1);
  const bytes = written.reduce((sum, c) => sum + c.length, 0);
  const totalBytes = chunks.reduce((sum, c) => sum + c.length, 0);
  const count = `${formatInteger(bytes)} of ${formatInteger(totalBytes)} B`;
  const { cardH } = cards;
  return (
    <g>
      {chunks.map((c) => {
        const box = cards.boxes[c.index];
        if (!box) return null;
        const { x0, x1, y: cardY } = box;
        const w = x1 - x0;
        const appear = easeOut(span(shown, c.index / n, (c.index + 1) / n));
        const send = span(p, sendAt(c.index), sendAt(c.index) + 0.6 / n);
        const travel = easeInOut(span(send, 0, 0.7));
        const done = send >= 1;
        if (appear <= 0) return null;
        const [range = "", ...carried] = cardLines(segments, c);
        const local = (o: number) => x0 + PAD + ((o - c.offset) / c.length) * (w - 2 * PAD);
        return (
          <Part key={c.index} hint={`chunk-${c.index}`}>
            <g opacity={appear < 1 ? n2(appear) : undefined}>
              <rect
                x={n2(x0)}
                y={cardY}
                width={n2(w)}
                height={n2(cardH)}
                rx={8}
                strokeWidth={1}
                className={
                  done ? `fill-surface ${STARK.stroke}` : "fill-surface stroke-line-strong"
                }
              />
              <Label
                x={x0 + PAD}
                y={cardY + cards.titleY}
                size={10.5}
                className="fill-ink"
                weight="medium"
              >
                {`Chunk ${c.index + 1}`}
              </Label>
              {done ? (
                <CheckMark
                  x={x1 - 12}
                  y={cardY + cards.titleY - 0.35 * fr.title}
                  s={9}
                  t={span(send, 0.85, 1) * 1.2}
                  className="stroke-success"
                />
              ) : null}
              <Label
                x={x0 + PAD}
                y={cardY + cards.rangeY}
                size={8.5}
                className="fill-ink-faint"
                mono
              >
                {range}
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
                      y={n2(cardY + cards.stripY)}
                      width={n2(Math.max(0.4, b - a))}
                      height={7}
                      opacity={look.opacity}
                      className={look.className}
                    />
                  );
                })}
              {carried.map((line, k) => (
                <Label
                  key={line}
                  x={x0 + PAD}
                  y={cardY + cards.firstLineY + k * cards.linePitch}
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
                  y={n2(cardY + cardH + 2 + travel * (bufY - cardY - cardH - 10))}
                  width={28}
                  height={8}
                  rx={2}
                  className={STARK.fill}
                  opacity={n2(1 - span(send, 0.7, 1))}
                />
              ) : null}
            </g>
          </Part>
        );
      })}
      <Part hint="buffer">
        <Label x={X0} y={bufY + BUFFER_H + 14} size={9.5} className="fill-ink-muted">
          {bufferCaption(count, fr)}
        </Label>
        <Label
          x={fr.right}
          y={bufY + BUFFER_H + 14}
          size={9.5}
          anchor="end"
          className="fill-ink-muted"
          mono
        >
          {count}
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
      </Part>
      {written.map((c) => (
        <Part key={`w${c.index}`} hint="buffer" tags={[`written-${c.index}`]}>
          <rect
            x={n2(xOf(c.offset) + 1)}
            y={bufY + 3}
            width={n2(xOf(c.offset + c.length) - xOf(c.offset) - 2)}
            height={BUFFER_H - 6}
            rx={2}
            className={STARK.fill}
            opacity={0.85}
          />
        </Part>
      ))}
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
  const confirmed = `${count("confirmed")} of ${chunks.length} confirmed`;
  const others = [
    count("sending") ? `${count("sending")} sending` : "",
    count("written") ? `${count("written")} written` : "",
    count("failed") ? `${count("failed")} failed` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const counts = useText(10);
  // The other counts follow on the same line when it holds them, else on the next.
  const othersX = X0 + textWidth(confirmed, counts, { mono: true }) + 2 * counts;
  const beside = othersX + textWidth(others, counts, { mono: true }) <= fr.right;
  const bytes = `${formatInteger(landedBytes)} of ${formatInteger(totalBytes)} B`;
  return (
    <g>
      <Part hint="chunks">
        <Label x={X0} y={CARD_Y - 4} size={9.5} className="fill-ink-faint">
          One transaction per chunk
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
          {confirmed}
        </Label>
        <Label
          x={beside ? othersX : X0}
          y={CARD_Y + (beside ? 50 : 50 + 1.5 * counts)}
          size={10}
          className="fill-ink-muted"
          mono
        >
          {others}
        </Label>
      </Part>
      <Part hint="buffer">
        <Label x={X0} y={BUFFER_Y + BUFFER_H + 14} size={9.5} className="fill-ink-muted">
          {bufferCaption(bytes, fr)}
        </Label>
        <Label
          x={fr.right}
          y={BUFFER_Y + BUFFER_H + 14}
          size={9.5}
          anchor="end"
          className="fill-ink-muted"
          mono
        >
          {bytes}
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
      </Part>
    </g>
  );
}
