/**
 * The Proof lab's theatre (spec 8, "Proof lab"): a track played on the fixed
 * sample, with play, pause, steps, a speed, a restart and the stage list to
 * jump to. Its own chunk: the lab page loads it after hydration, and warms it
 * while idle and on intent. It reads no wallet, no simulated world and no RPC.
 */

import { useEffect, useMemo, useReducer, useState } from "react";
import {
  createClock,
  framesFromClock,
  labPlan,
  planDurations,
  reduceClock,
  stageProgress,
} from "./clock.ts";
import {
  failureReason,
  type HoodContext,
  type HoodOutcome,
  type HoodSystem,
  type HoodTrack,
  type HoodVariation,
} from "./model.ts";
import { useFrames, useReducedMotion } from "./motion.ts";
import { ProofTheatre } from "./ProofTheatre.tsx";
import { loadHoodTrack } from "./registry.ts";
import { labInput } from "./sample.ts";
import { TheatreSkeleton } from "./TheatreSkeleton.tsx";

/** Props of {@link LabTheatre}. */
export type LabTheatreProps = {
  system: HoodSystem;
  variation: HoodVariation;
};

type Prepared = {
  readonly track: HoodTrack<unknown>;
  readonly variation: HoodVariation;
  readonly data: unknown;
};

/** The lab's theatre for one system and variation. */
export default function LabTheatre({ system, variation }: LabTheatreProps) {
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let live = true;
    setError(false);
    (async () => {
      const track = await loadHoodTrack(system);
      if (!track) return;
      const data = await track.prepare(labInput(variation));
      if (live) setPrepared({ track, variation, data });
    })().catch(() => {
      if (live) setError(true);
    });
    return () => {
      live = false;
    };
  }, [system, variation]);

  if (error)
    return (
      <p role="alert" className="text-danger text-sm">
        The lab could not load this proof system. Reload the page to try again.
      </p>
    );
  // The previous variation stays on screen until the next one is ready, so the page does not jump.
  if (!prepared || prepared.track.system !== system) return <TheatreSkeleton />;
  return <LabRun key={`${prepared.track.system}:${prepared.variation}`} {...prepared} />;
}

function LabRun({ track, variation, data }: Prepared) {
  const reducedMotion = useReducedMotion();
  const plan = useMemo(() => labPlan(track, variation), [track, variation]);
  const [clock, dispatch] = useReducer(reduceClock, planDurations(track, plan), (durations) =>
    createClock(durations, { playing: false, still: reducedMotion }),
  );
  // With reduced motion a step or a replay shows the whole stage at once.
  useEffect(() => {
    dispatch({ type: "still", still: reducedMotion });
  }, [reducedMotion]);
  // Plays on its own unless the person asked for reduced motion; then it waits for play or a step.
  // Read once: a change of the setting later does not restart the run.
  const [startReduced] = useState(reducedMotion);
  useEffect(() => {
    // With reduced motion the first stage shows whole, as a step would show it.
    dispatch(startReduced ? { type: "jump", pos: 0 } : { type: "play" });
  }, [startReduced]);
  useFrames((clock.playing || clock.animating) && !clock.ended, (ms) =>
    dispatch({ type: "tick", ms }),
  );

  const ctx = useMemo((): HoodContext<unknown> => {
    const input = labInput(variation);
    const base: HoodContext<unknown> = {
      system: track.system,
      mode: "lab",
      input,
      data,
      scheme: null,
      live: null,
      outcome: { failedStage: null, failure: null, reason: null },
    };
    if (variation === "valid") return base;
    const outcome: HoodOutcome = {
      failedStage: track.failsAt[variation],
      failure: variation,
      reason: failureReason(track, variation, base),
    };
    return { ...base, outcome };
  }, [track, variation, data]);

  const frames = framesFromClock(plan, clock, track.stages.length);
  const current = plan.path[clock.pos] ?? 0;
  return (
    <ProofTheatre
      track={track}
      ctx={ctx}
      frames={frames}
      current={current}
      reducedMotion={reducedMotion}
      controls={{
        playing: clock.playing,
        speed: clock.speed,
        pos: clock.pos,
        length: plan.path.length,
        stageMoving: clock.playing || clock.animating,
        stageProgress: stageProgress(clock),
        onStage: () => dispatch({ type: "stage" }),
        onToggle: () => dispatch({ type: "toggle" }),
        onBack: () => dispatch({ type: "back" }),
        onForward: () => dispatch({ type: "forward" }),
        onRestart: () => dispatch({ type: "restart" }),
        onSpeed: (speed) => dispatch({ type: "speed", speed }),
      }}
      onJump={(stage) => {
        const pos = plan.path.indexOf(stage);
        if (pos >= 0) dispatch({ type: "jump", pos });
      }}
      canJump={(stage) => plan.path.includes(stage)}
    />
  );
}
