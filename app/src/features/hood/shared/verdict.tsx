/**
 * The verdict (spec 8), shared by every track: accepted, or the check that
 * failed. In a live run it waits for the transaction's result, and names what
 * ended a run in which no check failed. When it is not known whether a
 * transaction landed, it is neither accepted nor failed.
 */

import { shortenAddress } from "../../../lib/format.ts";
import {
  bezier,
  bezierPath,
  easeInOut,
  easeOut,
  n2,
  polar,
  span,
  stagger,
  wire,
} from "../draw/geometry.ts";
import { type HoodHint, Part } from "../draw/hints.tsx";
import {
  Board,
  CheckMark,
  CrossMark,
  DrawPath,
  Eyebrow,
  HoodSvg,
  Label,
  TONE,
} from "../draw/svg.tsx";
import type { DrawingProps, HoodContext, HoodStage } from "../model.ts";

type Kind =
  | "accepted"
  | "no-proof"
  | "rejected"
  | "refused"
  | "refused-after"
  | "declined"
  | "cancelled"
  | "not-landed"
  | "stopped"
  | "unknown"
  | "unknown-step"
  | "waiting";

function kindOf(ctx: HoodContext<unknown>, failed: boolean, waiting: boolean): Kind {
  if (waiting) return "waiting";
  const f = ctx.outcome.failure;
  if (!failed && f === null) return "accepted";
  if (f === "wrong-solution") return "no-proof";
  if (f === "copied-proof") return "rejected";
  // Any other ending: the drawing must not blame the verifier.
  return f === null || f === "other" ? "stopped" : f;
}

const HEADLINE: Readonly<Record<Kind, string>> = {
  accepted: "Accepted",
  "no-proof": "No proof",
  rejected: "Rejected",
  refused: "Refused before the verifier",
  "refused-after": "Refused after the verifier",
  declined: "Not signed",
  cancelled: "Cancelled",
  "not-landed": "Transaction expired",
  stopped: "Not completed",
  unknown: "Outcome not known",
  "unknown-step": "Outcome not known",
  waiting: "Waiting for the result",
};

/** Whether this frame is a live run's verdict still waiting for the transaction's result. */
function isWaiting(ctx: HoodContext<unknown>, status: string): boolean {
  return (
    ctx.mode === "live" && ctx.live?.result === null && status !== "done" && status !== "failed"
  );
}

/** The line under the headline. */
const SUBLINE: Readonly<Record<Kind, string>> = {
  accepted: "Recorded and paid in the same transaction",
  "no-proof": "Nothing is sent and no fee is paid",
  rejected: "The verifier did not accept the proof",
  refused: "The program stopped before the verifier",
  "refused-after": "The proof passed, but a later check failed",
  declined: "The wallet declined to sign the transaction",
  cancelled: "The run was cancelled before it finished",
  "not-landed": "It did not land on-chain in time",
  stopped: "The run ended before a winner was recorded",
  unknown: "Not known whether the transaction landed",
  "unknown-step": "Not known whether the upload landed",
  waiting: "The verdict follows the transaction's result",
};

/** Neither accepted nor failed: it is not known whether a transaction landed. */
const isUnknown = (kind: Kind) => kind === "unknown" || kind === "unknown-step";

/** The endings in which the proof reached the program. */
const REACHED: ReadonlySet<Kind> = new Set(["accepted", "rejected", "refused", "refused-after"]);

const BOARD = { x: 24, y: 74, size: 112 } as const;
const SEAL = { x: 240, y: 130, r: 38, ticks: 54 } as const;
const CARD = { x: 334, w: 130, h: 52 } as const;
const WINNER_Y = 74;
const PRIZE_Y = 134;
const TICKS = 48;

const PROOF_WIRE = wire([BOARD.x + BOARD.size + 6, SEAL.y], [SEAL.x - SEAL.ticks - 10, SEAL.y]);
const effectWire = (y: number) =>
  wire([SEAL.x + SEAL.ticks + 8, SEAL.y], [CARD.x - 6, y + CARD.h / 2]);

/**
 * The finale: the puzzle with its solution still hidden, the verdict as a seal,
 * and what the program does because of it, the winner record and the prize.
 */
function VerdictDrawing({ ctx, frame }: DrawingProps<unknown>) {
  const waiting = isWaiting(ctx, frame.status);
  const failed =
    frame.status === "failed" || (frame.status === "active" && ctx.outcome.failure !== null);
  const kind = kindOf(ctx, failed, waiting);
  const ok = kind === "accepted";
  const unknown = isUnknown(kind);
  const tone = TONE[ctx.system];
  const p = waiting ? 0 : frame.progress;
  const { givens } = ctx.input;

  const tiles = waiting ? 1 : span(p, 0, 0.2);
  const travel = easeInOut(span(p, 0.12, 0.32));
  const ring = easeOut(span(p, 0.3, 0.55));
  const mark = span(p, 0.45, 0.65);
  const words = waiting ? 1 : span(p, 0.52, 0.68);
  const pulse = span(p, 0.55, 0.9);
  const toWinner = span(p, 0.6, 0.74);
  const toPrize = span(p, 0.7, 0.84);
  const stroke = ok ? "stroke-success" : unknown ? "stroke-warning" : "stroke-danger";

  // The puzzle: its givens, and a closed tile over every cell of the solution.
  const side = Math.round(Math.sqrt(givens.length));
  const cell = BOARD.size / side;
  const inset = Math.min(3, cell * 0.14);
  const hidden = Array.from(givens, (v, i) => (v ? -1 : i)).filter((i) => i >= 0);
  const puzzle = (
    <Part hint="puzzle" shown={tiles > 0}>
      <Eyebrow x={BOARD.x} y={58}>
        Puzzle
      </Eyebrow>
      {hidden.map((i, k) => (
        <rect
          key={i}
          x={n2(BOARD.x + (i % side) * cell + inset)}
          y={n2(BOARD.y + Math.floor(i / side) * cell + inset)}
          width={n2(cell - 2 * inset)}
          height={n2(cell - 2 * inset)}
          rx={n2(Math.min(4, cell * 0.16))}
          className={tone.soft}
          opacity={n2(stagger(tiles, k, hidden.length, 0, 1, 0.6))}
        />
      ))}
      <Board
        x={BOARD.x}
        y={BOARD.y}
        size={BOARD.size}
        cells={givens}
        givens={givens}
        reveal={() => 1}
      />
      <Label x={BOARD.x} y={204} size={10.5} className="fill-ink-faint">
        Solution hidden
      </Label>
    </Part>
  );

  // The proof on its way to the program, or a dashed line when it never got there.
  const reached = REACHED.has(kind);
  const token = bezier(...PROOF_WIRE, travel);
  const proof = (
    <Part tags={["puzzle"]}>
      <DrawPath
        d={bezierPath(PROOF_WIRE)}
        t={reached ? travel : 1}
        dashed={!reached}
        strokeWidth={1.1}
        className={reached ? tone.stroke : "stroke-line-strong"}
      />
      {reached && travel > 0 && ring < 1 ? (
        <circle
          cx={n2(token[0])}
          cy={n2(token[1])}
          r={4}
          className={tone.fill}
          opacity={n2(1 - ring)}
        />
      ) : null}
    </Part>
  );

  const lit = Math.round(ring * TICKS);
  const seal = (
    <Part hint="verdict" shown={waiting || ring > 0}>
      {ok && pulse > 0 && pulse < 1 ? (
        <circle
          cx={SEAL.x}
          cy={SEAL.y}
          r={n2(SEAL.ticks + 22 * easeOut(pulse))}
          fill="none"
          strokeWidth={1.2}
          className="stroke-success"
          opacity={n2(0.5 * (1 - pulse))}
        />
      ) : null}
      <g className={waiting ? "hood-spin-slow" : undefined}>
        {Array.from({ length: TICKS }, (_, i) => {
          const major = i % 4 === 0;
          const angle = -90 + (i * 360) / TICKS;
          const a = polar(SEAL.x, SEAL.y, SEAL.ticks - (major ? 6 : 3.5), angle);
          const b = polar(SEAL.x, SEAL.y, SEAL.ticks, angle);
          return (
            <path
              // biome-ignore lint/suspicious/noArrayIndexKey: a tick is its place on the dial
              key={i}
              d={`M${n2(a[0])} ${n2(a[1])}L${n2(b[0])} ${n2(b[1])}`}
              strokeWidth={1.4}
              strokeLinecap="round"
              className={i < lit ? stroke : "stroke-line-strong"}
            />
          );
        })}
      </g>
      <circle
        cx={SEAL.x}
        cy={SEAL.y}
        r={SEAL.r}
        data-verdict-seal={
          waiting || ring <= 0 ? "open" : ok ? "accepted" : unknown ? "unknown" : "failed"
        }
        strokeWidth={1.2}
        className={
          waiting || ring <= 0
            ? "fill-sunken stroke-line-strong"
            : ok
              ? "fill-success-soft stroke-success"
              : unknown
                ? "fill-warning-soft stroke-warning"
                : "fill-danger-soft stroke-danger"
        }
      />
      {waiting ? (
        <g data-verdict-mark="waiting">
          {[0, 1, 2].map((i) => (
            <circle
              key={i}
              cx={SEAL.x - 13 + i * 13}
              cy={SEAL.y}
              r={3}
              className={`fill-ink-faint hood-blink hood-blink-${i}`}
            />
          ))}
        </g>
      ) : mark > 0 ? (
        <g data-verdict-mark={ok ? "check" : unknown ? "question" : "cross"}>
          {ok ? (
            <CheckMark x={SEAL.x} y={SEAL.y} s={32} t={mark} className="stroke-success" />
          ) : unknown ? (
            <QuestionMark x={SEAL.x} y={SEAL.y} t={mark} />
          ) : (
            <CrossMark x={SEAL.x} y={SEAL.y} s={24} t={mark} className="stroke-danger" />
          )}
        </g>
      ) : null}
      <Label
        x={SEAL.x}
        y={238}
        size={22}
        anchor="middle"
        className="fill-ink font-medium"
        opacity={words}
      >
        {HEADLINE[kind]}
      </Label>
      <Label
        x={SEAL.x}
        y={261}
        size={12}
        anchor="middle"
        className="fill-ink-muted"
        opacity={words}
      >
        {SUBLINE[kind]}
      </Label>
    </Part>
  );

  const effect = (y: number, hint: string, name: string, detail: string, t: number) => {
    const o = waiting ? 1 : ok ? span(t, 0.6, 1) : words;
    const top = y + CARD.h / 2;
    return (
      <Part hint={hint} shown={o > 0}>
        <g opacity={o < 1 ? n2(o) : undefined}>
          <rect
            x={CARD.x}
            y={y}
            width={CARD.w}
            height={CARD.h}
            rx={10}
            strokeWidth={1.1}
            strokeDasharray={ok ? undefined : "4 4"}
            className={ok ? "fill-surface stroke-line-strong" : "fill-sunken stroke-line"}
          />
          <circle
            cx={CARD.x + 21}
            cy={top}
            r={9}
            className={ok ? "fill-success-soft" : "fill-surface"}
          />
          {ok ? (
            <CheckMark
              x={CARD.x + 21}
              y={top}
              s={9}
              t={span(t, 0.7, 1)}
              className="stroke-success"
            />
          ) : (
            <path
              d={`M${CARD.x + 17.5} ${top}H${CARD.x + 24.5}`}
              strokeWidth={1.5}
              strokeLinecap="round"
              className="stroke-ink-faint"
            />
          )}
          <Label
            x={CARD.x + 38}
            y={top - 4}
            size={11.5}
            className={ok ? "fill-ink font-medium" : "fill-ink-muted"}
          >
            {name}
          </Label>
          <Label x={CARD.x + 38} y={top + 12} size={10} className="fill-ink-faint" mono={ok}>
            {detail}
          </Label>
        </g>
      </Part>
    );
  };
  const effects = (
    <g>
      <Eyebrow x={CARD.x} y={58}>
        On-chain
      </Eyebrow>
      {effect(
        WINNER_Y,
        "winner",
        "Winner record",
        ok
          ? shortenAddress(ctx.input.sender, 4)
          : waiting
            ? "Pending"
            : kind === "unknown"
              ? "Not known"
              : "Not created",
        toWinner,
      )}
      {effect(
        PRIZE_Y,
        "prize",
        "Prize",
        ok ? "1 share paid" : waiting ? "Pending" : kind === "unknown" ? "Not known" : "Not paid",
        toPrize,
      )}
    </g>
  );
  const effectWires = [
    { hint: "winner", y: WINNER_Y, t: toWinner },
    { hint: "prize", y: PRIZE_Y, t: toPrize },
  ].map(({ hint, y, t }) => (
    <Part key={hint} tags={[hint]}>
      <DrawPath
        d={bezierPath(effectWire(y))}
        t={ok ? t * 1.5 : waiting ? 1 : words}
        dashed={!ok}
        strokeWidth={1.1}
        className={ok ? "stroke-success" : "stroke-line-strong"}
      />
    </Part>
  ));

  return (
    <HoodSvg
      title="The verdict"
      desc={verdictDescribe(ctx, kind)}
      hints={verdictHints(kind)}
      panels={[
        { key: "puzzle", box: [18, 46, 142, 210], node: puzzle, maxScale: 1.3 },
        { key: "verdict", box: [100, 70, 380, 270], node: seal },
        { key: "effects", box: [328, 46, 470, 190], node: effects, maxScale: 1.5 },
      ]}
    >
      {puzzle}
      {proof}
      {effectWires}
      {seal}
      {effects}
    </HoodSvg>
  );
}

/** A question mark, drawn stroke by stroke like the check and the cross. */
function QuestionMark({ x, y, t }: { x: number; y: number; t: number }) {
  return (
    <>
      <DrawPath
        d={`M${n2(x - 8)} ${n2(y - 6)}A8 8 0 1 1 ${n2(x + 3.5)} ${n2(y + 1.2)}Q${n2(x)} ${n2(y + 3)} ${n2(x)} ${n2(y + 7)}`}
        t={t * 1.25}
        strokeWidth={3}
        className="stroke-warning"
      />
      {t > 0.8 ? <circle cx={n2(x)} cy={n2(y + 13.5)} r={2} className="fill-warning" /> : null}
    </>
  );
}

function verdictHints(kind: Kind): readonly HoodHint[] {
  const ok = kind === "accepted";
  const waiting = kind === "waiting";
  const unknown = kind === "unknown";
  return [
    {
      id: "puzzle",
      name: "The puzzle",
      text: "Its givens are public. A closed tile covers each cell of the solution, which the program never sees.",
    },
    {
      id: "verdict",
      name: HEADLINE[kind],
      text: waiting
        ? "The result shows here once the transaction's result is known."
        : ok
          ? "The proof was accepted, so the program records the winner and pays."
          : unknown
            ? "The transaction was signed, but the network has not said whether it landed."
            : kind === "unknown-step"
              ? "A transaction of the upload was signed, but the network has not said whether it landed. The one that checks the proof and pays was never signed, so nobody is paid."
              : "Nothing is recorded and nobody is paid.",
      links: ["winner", "prize"],
    },
    {
      id: "winner",
      name: "Winner record",
      text: ok
        ? "A small account that marks this solver as one of the bounty's winners, so the same wallet cannot win twice."
        : waiting
          ? "Created only if the proof is accepted."
          : unknown
            ? "Not known. It exists only if the transaction landed and the proof was accepted."
            : "Not created. Only an accepted proof makes its sender a winner.",
    },
    {
      id: "prize",
      name: "Prize",
      text: ok
        ? "One winner's share of the prize pool, paid in the same transaction."
        : waiting
          ? "Paid only if the proof is accepted."
          : unknown
            ? "Not known. It was paid only if the transaction landed and the proof was accepted."
            : "Not paid. The share stays in the bounty.",
    },
  ];
}

function verdictDescribe(ctx: HoodContext<unknown>, kind: Kind): string {
  switch (kind) {
    case "waiting":
      return "The puzzle, its solution hidden, beside a turning dial: the verdict waits for the transaction's result. The winner record and the prize are pending.";
    case "accepted":
      return `The puzzle, its solution hidden, beside a seal with a check mark: accepted. The winner record is created for ${shortenAddress(ctx.input.sender, 4)} and one prize is paid, in the same transaction.`;
    case "unknown":
      return "The puzzle, its solution hidden, beside a seal with a question mark: outcome not known. The transaction was signed, but the network has not said whether it landed. It is not known whether the winner record was created or the prize paid.";
    case "unknown-step":
      return "The puzzle, its solution hidden, beside a seal with a question mark: outcome not known. A transaction of the upload was signed, but the network has not said whether it landed. The one that checks the proof and pays was never signed, so no winner record is created and no prize is paid.";
    default:
      return `The puzzle, its solution hidden, beside a seal with a cross: ${HEADLINE[kind].toLowerCase()}. ${ctx.outcome.reason ?? ""} No winner record is created and no prize is paid.`;
  }
}

/** The verdict stage, shared by every track. */
export function verdictStage<D>(): HoodStage<D> {
  return {
    id: "verdict",
    side: "verdict",
    title: "The verdict",
    summary: (ctx) => {
      if (isWaiting(ctx, "active"))
        return "The verdict appears once the transaction's result is known.";
      if (ctx.outcome.failure === null)
        return "Accepted. In the same transaction, the program records the solver as a winner and pays one prize.";
      if (ctx.outcome.failure === "unknown")
        return "The outcome is not known. The transaction was signed, but the network has not said whether it landed. The program may or may not have recorded the solver as a winner and paid the prize.";
      if (ctx.outcome.failure === "unknown-step")
        return "The outcome is not known. One of the transactions before the last was signed, but the network has not said whether it landed. The last one, which records the winner and pays, was never signed.";
      return ctx.outcome.reason ?? "The run failed.";
    },
    describe: (ctx) =>
      verdictDescribe(
        ctx,
        isWaiting(ctx, "active") ? "waiting" : kindOf(ctx, ctx.outcome.failure !== null, false),
      ),
    honesty: (ctx) =>
      ctx.mode === "live" && ctx.live?.stub !== false ? [{ kind: "stub" }] : [{ kind: "drawn" }],
    labMs: 3_400,
    Drawing: VerdictDrawing,
  };
}
