/**
 * The verdict (spec 8), shared by every track: accepted, or the check that
 * failed. In a live run it waits for the transaction's result.
 */

import { easeOut, n2, polar, span } from "../draw/geometry.ts";
import { type HoodHint, Part } from "../draw/hints.tsx";
import { CheckMark, CrossMark, HoodSvg, Label, StatusList } from "../draw/svg.tsx";
import type { DrawingProps, HoodContext, HoodStage } from "../model.ts";

type Kind = "accepted" | "no-proof" | "rejected" | "refused" | "waiting";

function kindOf(ctx: HoodContext<unknown>, failed: boolean, waiting: boolean): Kind {
  if (waiting) return "waiting";
  const f = ctx.outcome.failure;
  if (!failed && f === null) return "accepted";
  if (f === "wrong-solution") return "no-proof";
  if (f === "refused") return "refused";
  return "rejected";
}

const HEADLINE: Readonly<Record<Kind, string>> = {
  accepted: "Accepted",
  "no-proof": "No proof",
  rejected: "Rejected",
  refused: "Refused before the verifier",
  waiting: "Waiting for the result",
};

/** Whether this frame is a live run's verdict still waiting for the transaction's result. */
function isWaiting(ctx: HoodContext<unknown>, status: string): boolean {
  return (
    ctx.mode === "live" && ctx.live?.result === null && status !== "done" && status !== "failed"
  );
}

function VerdictDrawing({ ctx, frame }: DrawingProps<unknown>) {
  const waiting = isWaiting(ctx, frame.status);
  const failed =
    frame.status === "failed" || (frame.status === "active" && ctx.outcome.failure !== null);
  const kind = kindOf(ctx, failed, waiting);
  const p = waiting ? 0 : frame.progress;
  const cx = 240;
  const cy = 118;
  const r = 52;
  const ring = easeOut(span(p, 0, 0.5));
  const mark = span(p, 0.3, 0.75);
  const words = span(p, 0.45, 0.8);
  const ok = kind === "accepted";
  const stroke = waiting ? "stroke-line-strong" : ok ? "stroke-success" : "stroke-danger";
  return (
    <HoodSvg title="The verdict" desc={verdictDescribe(ctx, kind)} hints={verdictHints(kind)}>
      <Part hint="verdict" shown={waiting || ring > 0}>
        <circle
          cx={cx}
          cy={cy}
          r={r + 14}
          className={ok ? "fill-success-soft" : waiting ? "fill-sunken" : "fill-danger-soft"}
          opacity={n2(ring)}
        />
        {waiting ? (
          <g className="hood-spin-slow">
            <circle
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              strokeWidth={1.5}
              strokeDasharray="4 7"
              className="stroke-line-strong"
            />
          </g>
        ) : (
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            strokeWidth={1.6}
            pathLength={1}
            strokeDasharray="1 1"
            strokeDashoffset={n2(1 - ring)}
            transform={`rotate(-90 ${cx} ${cy})`}
            className={stroke}
          />
        )}
        {waiting ? (
          <g>
            {[0, 1, 2].map((i) => {
              const [x, y] = polar(cx, cy, 0, 0);
              return (
                <circle
                  key={i}
                  cx={x - 14 + i * 14}
                  cy={y}
                  r={3}
                  className={`fill-ink-faint hood-blink hood-blink-${i}`}
                />
              );
            })}
          </g>
        ) : ok ? (
          <CheckMark x={cx} y={cy} s={44} t={mark} className="stroke-success" />
        ) : (
          <CrossMark x={cx} y={cy} s={34} t={mark} className="stroke-danger" />
        )}
        <Label
          x={cx}
          y={214}
          size={20}
          anchor="middle"
          className="fill-ink"
          opacity={waiting ? 1 : words}
        >
          {HEADLINE[kind]}
        </Label>
      </Part>
      {ok ? (
        <StatusList
          x={cx}
          y={250}
          anchor="middle"
          size={15}
          t={span(p, 0.7, 1)}
          opacity={span(p, 0.65, 0.95)}
          items={[
            { mark: "done", text: "Winner record created", hint: "winner" },
            { mark: "done", text: "One prize paid", hint: "prize" },
          ]}
        />
      ) : waiting ? (
        <Label x={cx} y={250} size={14} anchor="middle" className="fill-ink-muted">
          The verdict follows the transaction's result.
        </Label>
      ) : (
        <Label
          x={cx}
          y={250}
          size={14}
          anchor="middle"
          className="fill-ink-muted"
          opacity={span(p, 0.6, 0.9)}
        >
          {kind === "no-proof"
            ? "Nothing is sent and no fee is paid."
            : kind === "refused"
              ? "The program stopped before the verifier."
              : "The verifier did not accept the proof."}
        </Label>
      )}
    </HoodSvg>
  );
}

function verdictHints(kind: Kind): readonly HoodHint[] {
  const verdict: HoodHint = {
    id: "verdict",
    name: HEADLINE[kind],
    text:
      kind === "waiting"
        ? "The verdict follows the transaction's result."
        : kind === "accepted"
          ? "The verifier accepted the proof, so the program goes on to record and pay."
          : "Nothing is recorded and nothing is paid.",
  };
  if (kind !== "accepted") return [verdict];
  return [
    { ...verdict, links: ["winner", "prize"] },
    {
      id: "winner",
      name: "Winner record",
      text: "An account that marks this solver as one of the bounty's winners, so the same wallet cannot win twice.",
    },
    {
      id: "prize",
      name: "One prize",
      text: "One winner's share of the pool, paid in the same transaction through the settlement routine.",
    },
  ];
}

function verdictDescribe(ctx: HoodContext<unknown>, kind: Kind): string {
  switch (kind) {
    case "waiting":
      return "A dashed ring: the verdict waits for the transaction's result.";
    case "accepted":
      return "A check mark: accepted. The winner record is created and one prize is paid, in the same transaction.";
    default:
      return `A cross: ${HEADLINE[kind].toLowerCase()}. ${ctx.outcome.reason ?? ""}`.trim();
  }
}

/** The verdict stage, shared by every track. */
export function verdictStage<D>(): HoodStage<D> {
  return {
    id: "verdict",
    side: "verdict",
    title: "The verdict",
    summary: (ctx) => {
      if (isWaiting(ctx, "active")) return "The verdict waits for the transaction's result.";
      if (ctx.outcome.failure === null)
        return "Accepted. In the same transaction the program creates the winner record and pays one prize through its settlement routine.";
      return ctx.outcome.reason ?? "The run failed.";
    },
    describe: (ctx) =>
      verdictDescribe(
        ctx,
        isWaiting(ctx, "active") ? "waiting" : kindOf(ctx, ctx.outcome.failure !== null, false),
      ),
    honesty: (ctx) => (ctx.mode === "live" ? [{ kind: "stub" }] : [{ kind: "drawn" }]),
    labMs: 3_400,
    Drawing: VerdictDrawing,
  };
}
