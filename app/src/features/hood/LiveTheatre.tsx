/**
 * The theatre in step with a live run (spec 8, "In a live run"): the solver
 * page's proof from the "Prove with" menu and the How it works page. The
 * frames follow the operation's events through `liveFrames`; once the run
 * has ended its stages can be stepped through again. Its own chunk.
 */

import { useEffect, useMemo, useState } from "react";
import { type SchemeInfo, schemeById } from "../../chain/schemes.ts";
import { Badge } from "../../ui/Badge.tsx";
import type { OperationView } from "../activity/model.ts";
import {
  type ClockAction,
  type ClockState,
  createClock,
  framesFromClock,
  planDurations,
  reduceClock,
  stageProgress,
} from "./clock.ts";
import { liveFrames } from "./live.ts";
import {
  failureReason,
  type HoodContext,
  type HoodInput,
  type HoodTrack,
  type HoodVariation,
  type LiveBoard,
} from "./model.ts";
import { useFrames, useReducedMotion } from "./motion.ts";
import { ProofTheatre } from "./ProofTheatre.tsx";
import { loadHoodTrack } from "./registry.ts";
import { labInput, SAMPLE_WRONG_SOLUTION } from "./sample.ts";
import { TheatreSkeleton } from "./TheatreSkeleton.tsx";

/** Props of {@link LiveTheatre}. */
export type LiveTheatreProps = {
  op: OperationView;
  board?: LiveBoard | null;
  className?: string;
};

/** The live theatre of one "prove and submit" operation. */
export default function LiveTheatre({ op, board = null, className }: LiveTheatreProps) {
  const scheme = op.proof?.scheme != null ? schemeById(op.proof.scheme) : null;
  const system = scheme?.system ?? null;
  const [track, setTrack] = useState<HoodTrack<unknown> | null>(null);
  useEffect(() => {
    if (!system) return;
    let live = true;
    loadHoodTrack(system).then(
      (t) => {
        if (live) setTrack(t);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [system]);
  if (!scheme || !track || track.system !== scheme.system)
    return <TheatreSkeleton className={className} label="Loading the stages of this proof" />;
  return (
    <LiveRun
      key={op.id}
      track={track}
      op={op}
      scheme={scheme}
      board={board}
      className={className}
    />
  );
}

/** What the drawings compute from in a live run: the person's board, or the lab's sample for other sizes. */
function liveInput(
  track: HoodTrack<unknown>,
  op: OperationView,
  board: LiveBoard | null,
  variation: HoodVariation,
): HoodInput {
  const wallet = op.info?.actor.address ?? labInput("valid").prover;
  if (board && track.boxSides.includes(board.boxSide)) {
    return {
      boxSide: board.boxSide,
      givens: board.givens,
      solution: board.solution,
      prover: wallet,
      sender: wallet,
      variation,
      sample: false,
    };
  }
  const sample = labInput("valid");
  return {
    ...sample,
    solution: variation === "wrong-solution" ? SAMPLE_WRONG_SOLUTION : sample.solution,
    prover: wallet,
    sender: wallet,
    variation,
  };
}

function LiveRun({
  track,
  op,
  scheme,
  board,
  className,
}: {
  track: HoodTrack<unknown>;
  op: OperationView;
  scheme: SchemeInfo;
  board: LiveBoard | null;
  className: string | undefined;
}) {
  const reducedMotion = useReducedMotion();
  // Render reads no clock: the first frame is drawn at the operation's last event, then effects move it.
  const [now, setNow] = useState(op.lastAt);
  const result = liveFrames(track, op, scheme, now);
  useFrames(result.moving, () => setNow(Date.now()));
  useEffect(() => {
    // A new event, or a run that is already over when shown: draw it at the present.
    setNow(Math.max(Date.now(), op.lastAt));
  }, [op.lastAt]);

  // The person's board, or the sample, with the variation the run has shown so far.
  const variation = result.variation;
  const input = liveInput(track, op, board, variation);
  const inputKey = `${variation}|${input.boxSide}|${input.givens.join("")}|${input.solution.join("")}|${input.prover}`;
  const [prepared, setPrepared] = useState<{ input: HoodInput; data: unknown } | null>(null);
  // The input is rebuilt on every render; its key holds everything it is made of.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by inputKey, not by the input's identity
  useEffect(() => {
    let live = true;
    track.prepare(input).then(
      (data) => {
        if (live) setPrepared({ input, data });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [track, inputKey]);

  // After the run: a clock over the stages it reached, resting on the verdict until the person moves it.
  const plan = result.plan;
  const durations = useMemo(() => planDurations(track, plan), [track, plan]);
  const [review, setReview] = useState<ClockState | null>(null);
  const atEnd = useMemo(
    () =>
      reduceClock(createClock(durations), {
        type: "load",
        durations,
        playing: false,
        pos: durations.length - 1,
        finished: true,
      }),
    [durations],
  );
  const clock = review ?? atEnd;
  // With reduced motion a step or a replay shows the whole stage at once.
  const act = (action: ClockAction) =>
    setReview(reduceClock({ ...clock, still: reducedMotion }, action));
  useFrames(result.ended && (clock.playing || clock.animating) && !clock.ended, (ms) =>
    setReview((s) => (s ? reduceClock(s, { type: "tick", ms }) : s)),
  );

  if (!prepared) return <TheatreSkeleton className={className} stages={track.stages.length} />;

  const base: HoodContext<unknown> = {
    system: track.system,
    mode: "live",
    // The input its data was computed from, which lags the run by a moment when the variation changes.
    input: prepared.input,
    data: prepared.data,
    scheme,
    live: result.facts,
    outcome: result.outcome,
  };
  // A broken witness is named from the board's own data once that data is the wrong solution's.
  const ctx: HoodContext<unknown> =
    result.outcome.failure === "wrong-solution" && prepared.input.variation === "wrong-solution"
      ? {
          ...base,
          outcome: { ...result.outcome, reason: failureReason(track, "wrong-solution", base) },
        }
      : base;
  const frames = result.ended ? framesFromClock(plan, clock, track.stages.length) : result.frames;
  const current = result.ended ? (plan.path[clock.pos] ?? result.focus) : result.focus;
  const verdict = track.stages.findLastIndex((s) => s.side === "verdict");
  const verifierRunning =
    !result.ended &&
    result.facts.result === null &&
    track.stages.some((s, i) => s.side === "verifier" && result.frames[i]?.status !== "upcoming");
  const inline = track.delivery === "inline";

  return (
    <ProofTheatre
      className={className}
      track={track}
      ctx={ctx}
      frames={frames}
      current={current}
      reducedMotion={reducedMotion}
      controls={
        result.ended
          ? {
              playing: clock.playing,
              speed: clock.speed,
              pos: clock.pos,
              length: plan.path.length,
              stageMoving: clock.playing || clock.animating,
              stageProgress: stageProgress(clock),
              onStage: () => act({ type: "stage" }),
              onToggle: () => act({ type: "toggle" }),
              onBack: () => act({ type: "back" }),
              onForward: () => act({ type: "forward" }),
              onRestart: () => act({ type: "restart" }),
              onSpeed: (speed) => act({ type: "speed", speed }),
            }
          : null
      }
      onJump={
        result.ended
          ? (stage) => {
              const pos = plan.path.indexOf(stage);
              if (pos >= 0) act({ type: "jump", pos });
            }
          : null
      }
      canJump={(stage) => plan.path.includes(stage)}
      badges={
        op.simulated ? (
          <>
            {scheme.built ? null : (
              <Badge appearance="outline" className="h-5 px-2 text-2xs">
                Preview
              </Badge>
            )}
            <Badge appearance="outline" className="h-5 px-2 text-2xs">
              Stub prover
            </Badge>
          </>
        ) : (
          <Badge appearance="outline" className="h-5 px-2 text-2xs">
            Real proof
          </Badge>
        )
      }
      status={
        verifierRunning && inline && result.frames[verdict]?.status === "upcoming" ? (
          <span data-hood-waiting="">Waiting for the transaction's result.</span>
        ) : null
      }
      footer={
        <>
          {op.simulated ? (
            <p data-hood-live-honesty="">
              In a live run the stages are drawn, not computed: the stub prover and the stub
              verifier perform none of them. How the proving time divides among the prover's stages
              is a placeholder.
            </p>
          ) : (
            <p data-hood-live-honesty="">
              The proof is really made in this browser and checked by the program. The stages are
              drawn, not computed: they illustrate what happens without showing the real proof's
              values. The prover reports only when it starts and ends, so how its time divides among
              its stages is a placeholder, a share of the time measured for this board size.
            </p>
          )}
          {inline ? (
            <p data-hood-one-transaction="" className="mt-1.5">
              On-chain, the verifier's stages all happen inside one transaction, the one that also
              records the winner and pays.
            </p>
          ) : (
            <p data-hood-chunked="" className="mt-1.5">
              On-chain, the upload and each verification step are transactions of their own.
            </p>
          )}
          {!prepared.input.sample ? null : (
            <p className="mt-1.5">This board size is drawn on the lab's 4x4 sample.</p>
          )}
        </>
      }
    />
  );
}
