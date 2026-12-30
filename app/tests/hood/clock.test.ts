/**
 * The lab's clock (spec 8, "Proof lab"): play, pause, a step forward and back,
 * a speed, a restart and a jump to any stage; and the plan of each variation:
 * which stages the run visits, which fails, which are never reached.
 */

import { describe, expect, it } from "vitest";
import {
  createClock,
  framesFromClock,
  HOLD_MS,
  labPlan,
  planDurations,
  reduceClock,
  stageProgress,
} from "../../src/features/hood/clock.ts";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";

const track = groth16Track;
const ids = track.stages.map((s) => s.id);
const N = ids.length;
const idx = (id: string) => ids.indexOf(id);

describe("the plan of each variation", () => {
  it("the honest run visits every stage and none fails", () => {
    const plan = labPlan(track, "valid");
    expect(plan.path).toEqual(ids.map((_, i) => i));
    expect(plan.failing).toBeNull();
    expect(plan.notReached).toEqual([]);
    expect(plan.fails).toBe(false);
    expect(ids[plan.verdict]).toBe("verdict");
  });

  it("a wrong solution stops at the witness: the stages between it and the verdict are not reached", () => {
    const plan = labPlan(track, "wrong-solution");
    expect(plan.failing).toBe(idx("witness"));
    expect(plan.path.map((i) => ids[i])).toEqual(["statement", "witness", "verdict"]);
    expect(plan.notReached.map((i) => ids[i])).toEqual([
      "constraints",
      "polynomials",
      "proof",
      "delivery",
      "public-inputs",
      "pairing",
    ]);
    expect(plan.fails).toBe(true);
  });

  it("a copied proof plays every stage up to the pairing check, where it fails", () => {
    const plan = labPlan(track, "copied-proof");
    expect(plan.failing).toBe(idx("pairing"));
    expect(plan.path.map((i) => ids[i])).toEqual(ids);
    expect(plan.notReached).toEqual([]);
    expect(plan.fails).toBe(true);
  });

  it("each stage plays for its own time, in order of the path", () => {
    const plan = labPlan(track, "wrong-solution");
    const d = planDurations(track, plan);
    expect(d).toEqual(plan.path.map((i) => track.stages[i]?.labMs));
    expect(d.every((ms) => ms > 0)).toBe(true);
  });
});

describe("the clock", () => {
  const D = [1_000, 2_000, 3_000];
  const fresh = (playing = false, still = false) => createClock(D, { playing, still });

  it("starts at the first stage, not playing unless told to, at 1×", () => {
    const s = fresh();
    expect(s).toMatchObject({ pos: 0, elapsed: 0, playing: false, speed: 1, ended: false });
  });

  it("play and pause, and toggle between them", () => {
    let s = reduceClock(fresh(), { type: "play" });
    expect(s.playing).toBe(true);
    s = reduceClock(s, { type: "pause" });
    expect(s.playing).toBe(false);
    s = reduceClock(s, { type: "toggle" });
    expect(s.playing).toBe(true);
    s = reduceClock(s, { type: "toggle" });
    expect(s.playing).toBe(false);
  });

  it("a paused clock does not move on a tick", () => {
    const s = fresh();
    expect(reduceClock(s, { type: "tick", ms: 50_000 })).toBe(s);
  });

  it("a stage plays for its time, rests, then the next begins", () => {
    let s = reduceClock(fresh(), { type: "play" });
    s = reduceClock(s, { type: "tick", ms: 999 });
    expect(s).toMatchObject({ pos: 0, elapsed: 999 });
    // Still on the first stage while it rests.
    s = reduceClock(s, { type: "tick", ms: HOLD_MS });
    expect(s.pos).toBe(0);
    s = reduceClock(s, { type: "tick", ms: 1 });
    expect(s.pos).toBe(1);
    expect(s.elapsed).toBe(0);
  });

  it("at 2× a stage takes half the time; at ½× twice as long", () => {
    const fast = reduceClock(reduceClock(fresh(), { type: "speed", speed: 2 }), { type: "play" });
    const slow = reduceClock(reduceClock(fresh(), { type: "speed", speed: 0.5 }), { type: "play" });
    const ms = (1_000 + HOLD_MS) / 2;
    expect(reduceClock(fast, { type: "tick", ms }).pos).toBe(1);
    expect(reduceClock(slow, { type: "tick", ms }).pos).toBe(0);
    expect(reduceClock(slow, { type: "tick", ms: (1_000 + HOLD_MS) * 2 }).pos).toBe(1);
  });

  it("changing the speed keeps the place", () => {
    let s = reduceClock(fresh(true), { type: "tick", ms: 400 });
    s = reduceClock(s, { type: "speed", speed: 2 });
    expect(s).toMatchObject({ pos: 0, elapsed: 400, playing: true, speed: 2 });
  });

  it("playing to the end stops the clock on the last stage, finished", () => {
    let s = fresh(true);
    s = reduceClock(s, { type: "tick", ms: 1_000_000 });
    expect(s).toMatchObject({ pos: 2, playing: false, ended: true, elapsed: 3_000 });
  });

  it("play after the end starts again from the first stage", () => {
    let s = reduceClock(fresh(true), { type: "tick", ms: 1_000_000 });
    s = reduceClock(s, { type: "play" });
    expect(s).toMatchObject({ pos: 0, elapsed: 0, playing: true, ended: false });
  });

  it("a step while paused lands on the next stage at its beginning and plays it to its end", () => {
    let s = reduceClock(fresh(), { type: "forward" });
    expect(s).toMatchObject({ pos: 1, elapsed: 0, playing: false, animating: true });
    s = reduceClock(s, { type: "tick", ms: 500 });
    expect(s).toMatchObject({ pos: 1, elapsed: 500, animating: true });
    s = reduceClock(s, { type: "tick", ms: 10_000 });
    expect(s).toMatchObject({ pos: 1, elapsed: 2_000, playing: false, animating: false });
    s = reduceClock(s, { type: "back" });
    expect(s).toMatchObject({ pos: 0, elapsed: 0, animating: true });
    s = reduceClock(s, { type: "back" });
    expect(s.pos).toBe(0);
  });

  it("with reduced motion a paused step shows the whole stage at once", () => {
    const s = reduceClock(fresh(false, true), { type: "forward" });
    expect(s).toMatchObject({ pos: 1, elapsed: 2_000, playing: false, animating: false });
  });

  it("pausing freezes the drawing where it is, and play continues it", () => {
    let s = reduceClock(fresh(true), { type: "tick", ms: 400 });
    s = reduceClock(s, { type: "pause" });
    expect(s).toMatchObject({ playing: false, animating: false, elapsed: 400 });
    expect(reduceClock(s, { type: "tick", ms: 300 })).toBe(s);
    s = reduceClock(s, { type: "play" });
    expect(s).toMatchObject({ playing: true, elapsed: 400 });
  });

  it("a jump, paused or playing, pauses the run and loops the landed stage from its beginning (spec 8)", () => {
    for (const playing of [false, true]) {
      const s = reduceClock(fresh(playing), { type: "jump", pos: 2 });
      expect(s).toMatchObject({
        pos: 2,
        elapsed: 0,
        playing: false,
        animating: true,
        looping: true,
      });
    }
  });

  it("restart plays from the first stage even when paused", () => {
    const s = reduceClock(reduceClock(fresh(), { type: "jump", pos: 2 }), { type: "restart" });
    expect(s).toMatchObject({ pos: 0, elapsed: 0, playing: true, animating: false, ended: false });
  });

  it("the stage action pauses a playing run and stops its drawing", () => {
    let s = reduceClock(fresh(true), { type: "tick", ms: 400 });
    s = reduceClock(s, { type: "stage" });
    expect(s).toMatchObject({ pos: 0, elapsed: 400, playing: false, animating: false });
  });

  it("the stage action stops a moving drawing, continues a stopped one and replays an ended one", () => {
    let s = reduceClock(fresh(), { type: "forward" });
    s = reduceClock(s, { type: "tick", ms: 700 });
    s = reduceClock(s, { type: "stage" });
    expect(s).toMatchObject({ pos: 1, elapsed: 700, animating: false, playing: false });
    s = reduceClock(s, { type: "stage" });
    expect(s).toMatchObject({ pos: 1, elapsed: 700, animating: true });
    s = reduceClock(s, { type: "tick", ms: 100_000 });
    expect(s).toMatchObject({ pos: 1, elapsed: 2_000, animating: false });
    s = reduceClock(s, { type: "stage" });
    expect(s).toMatchObject({ pos: 1, elapsed: 0, animating: true, playing: false });
  });

  it("the stage action never moves to another stage", () => {
    let s = reduceClock(fresh(), { type: "jump", pos: 1 });
    for (let i = 0; i < 6; i++) {
      s = reduceClock(s, { type: "stage" });
      s = reduceClock(s, { type: "tick", ms: 100_000 });
      expect(s.pos).toBe(1);
    }
  });

  it("with reduced motion the stage action shows the stage whole", () => {
    const s = reduceClock(fresh(false, true), { type: "stage" });
    expect(s).toMatchObject({ elapsed: 1_000, animating: false, playing: false });
  });

  it("the still action sets reduced motion and nothing else", () => {
    const s = fresh();
    expect(reduceClock(s, { type: "still", still: true })).toEqual({ ...s, still: true });
  });

  it("stageProgress is the share of the stage's drawing played, 0 to 1", () => {
    let s = fresh(true);
    expect(stageProgress(s)).toBe(0);
    s = reduceClock(s, { type: "tick", ms: 500 });
    expect(stageProgress(s)).toBeCloseTo(0.5, 5);
    s = reduceClock(s, { type: "tick", ms: 100_000 });
    expect(stageProgress(s)).toBe(1);
    expect(stageProgress(createClock([0]))).toBe(1);
  });

  it("an animating stage ticks without the run playing, and speed scales it", () => {
    let s = reduceClock(reduceClock(fresh(), { type: "speed", speed: 2 }), { type: "forward" });
    s = reduceClock(s, { type: "tick", ms: 250 });
    expect(s).toMatchObject({ pos: 1, elapsed: 500, playing: false, animating: true });
  });

  it("a jump pauses a playing run and loops the stage: from its beginning, animating, looping", () => {
    const s = reduceClock(reduceClock(fresh(true), { type: "tick", ms: 300 }), {
      type: "jump",
      pos: 1,
    });
    expect(s).toMatchObject({
      pos: 1,
      elapsed: 0,
      playing: false,
      animating: true,
      looping: true,
      ended: false,
    });
  });

  it("a looping stage plays to its end, rests, and starts again, never moving to another stage", () => {
    let s = reduceClock(fresh(), { type: "jump", pos: 1 });
    s = reduceClock(s, { type: "tick", ms: 1_999 });
    expect(s).toMatchObject({ pos: 1, elapsed: 1_999, animating: true });
    s = reduceClock(s, { type: "tick", ms: 1 });
    expect(s.elapsed).toBe(2_000);
    s = reduceClock(s, { type: "tick", ms: HOLD_MS - 1 });
    expect(s).toMatchObject({ pos: 1, animating: true, looping: true });
    expect(s.elapsed).toBeGreaterThanOrEqual(2_000);
    s = reduceClock(s, { type: "tick", ms: 1 });
    expect(s).toMatchObject({ pos: 1, elapsed: 0 });
    s = reduceClock(s, { type: "tick", ms: (2_000 + HOLD_MS) * 7 + 500 });
    expect(s).toMatchObject({ pos: 1, elapsed: 500, animating: true, looping: true, ended: false });
  });

  it("a jump to the looping stage starts it again from its beginning", () => {
    let s = reduceClock(fresh(), { type: "jump", pos: 1 });
    s = reduceClock(s, { type: "tick", ms: 1_200 });
    s = reduceClock(s, { type: "jump", pos: 1 });
    expect(s).toMatchObject({ pos: 1, elapsed: 0, looping: true, animating: true });
  });

  it("play, restart, a step and a jump elsewhere end the loop; pause does too", () => {
    const looping = () => reduceClock(fresh(), { type: "jump", pos: 1 });
    expect(reduceClock(looping(), { type: "play" })).toMatchObject({
      looping: false,
      playing: true,
    });
    expect(reduceClock(looping(), { type: "restart" })).toMatchObject({
      looping: false,
      pos: 0,
      playing: true,
    });
    expect(reduceClock(looping(), { type: "forward" })).toMatchObject({
      looping: false,
      pos: 2,
      animating: true,
    });
    expect(reduceClock(looping(), { type: "back" })).toMatchObject({
      looping: false,
      pos: 0,
      animating: true,
    });
    expect(reduceClock(looping(), { type: "pause" })).toMatchObject({
      looping: false,
      animating: false,
    });
    expect(reduceClock(looping(), { type: "jump", pos: 2 })).toMatchObject({
      looping: true,
      pos: 2,
      elapsed: 0,
    });
  });

  it("a step from a loop plays the stage to its end and stops", () => {
    let s = reduceClock(reduceClock(fresh(), { type: "jump", pos: 0 }), { type: "forward" });
    s = reduceClock(s, { type: "tick", ms: 100_000 });
    expect(s).toMatchObject({
      pos: 1,
      elapsed: 2_000,
      animating: false,
      playing: false,
      looping: false,
    });
  });

  it("the stage action pauses a loop, in its rest too, and continued or replayed it goes on looping", () => {
    let s = reduceClock(fresh(), { type: "jump", pos: 1 });
    s = reduceClock(s, { type: "tick", ms: 800 });
    s = reduceClock(s, { type: "stage" });
    expect(s).toMatchObject({ animating: false, elapsed: 800, looping: true });
    s = reduceClock(s, { type: "stage" });
    expect(s).toMatchObject({ animating: true, looping: true });
    // In the rest.
    s = reduceClock(s, { type: "tick", ms: 1_500 });
    expect(s.elapsed).toBeGreaterThanOrEqual(2_000);
    s = reduceClock(s, { type: "stage" });
    expect(s).toMatchObject({ animating: false, looping: true, pos: 1 });
    expect(stageProgress(s)).toBe(1);
    // Replayed from its beginning: it goes on looping.
    s = reduceClock(s, { type: "stage" });
    expect(s).toMatchObject({ animating: true, looping: true, elapsed: 0 });
    s = reduceClock(s, { type: "tick", ms: (2_000 + HOLD_MS) * 3 + 100 });
    expect(s).toMatchObject({ pos: 1, elapsed: 100, animating: true });
  });

  it("with reduced motion a jump shows the stage whole at once, with no loop and the run paused", () => {
    const s = reduceClock(fresh(true, true), { type: "jump", pos: 2 });
    expect(s).toMatchObject({
      pos: 2,
      elapsed: 3_000,
      playing: false,
      animating: false,
      looping: false,
    });
    expect(reduceClock(s, { type: "tick", ms: 100_000 }).elapsed).toBe(3_000);
  });

  it("reduced motion turned on while a loop runs shows the stage whole", () => {
    let s = reduceClock(fresh(), { type: "jump", pos: 1 });
    s = reduceClock(s, { type: "still", still: true });
    expect(s).toMatchObject({ animating: false, elapsed: 2_000, pos: 1 });
  });

  it("a step while playing starts the stage from its beginning and keeps playing", () => {
    const s = reduceClock(fresh(true), { type: "forward" });
    expect(s).toMatchObject({ pos: 1, elapsed: 0, playing: true });
  });

  it("a step forward from the last stage finishes it and does not go past it", () => {
    let s = reduceClock(fresh(), { type: "jump", pos: 2 });
    s = reduceClock(s, { type: "forward" });
    expect(s).toMatchObject({ pos: 2, ended: true, playing: false });
  });

  it("a jump goes to the stage asked for, kept inside the run", () => {
    expect(reduceClock(fresh(), { type: "jump", pos: 2 }).pos).toBe(2);
    expect(reduceClock(fresh(), { type: "jump", pos: 99 }).pos).toBe(2);
    expect(reduceClock(fresh(), { type: "jump", pos: -4 }).pos).toBe(0);
  });

  it("a restart goes back to the beginning and plays", () => {
    const s = reduceClock(reduceClock(fresh(), { type: "jump", pos: 2 }), { type: "restart" });
    expect(s).toMatchObject({ pos: 0, elapsed: 0, playing: true, ended: false });
  });
});

describe("frames of the stages from the clock", () => {
  it("the stage the clock is on is active while it plays, those before are done, those after upcoming", () => {
    const plan = labPlan(track, "valid");
    let s = createClock(planDurations(track, plan), { playing: true });
    s = { ...s, pos: 3, elapsed: 100 };
    const f = framesFromClock(plan, s, N);
    expect(f.map((x) => x.status)).toEqual([
      "done",
      "done",
      "done",
      "active",
      "upcoming",
      "upcoming",
      "upcoming",
      "upcoming",
      "upcoming",
    ]);
    expect(f[3]?.progress).toBeGreaterThan(0);
    expect(f[3]?.progress).toBeLessThan(1);
  });

  it("a stage that has played to its end is done even while it rests", () => {
    const plan = labPlan(track, "valid");
    const d = planDurations(track, plan);
    const s = { ...createClock(d, { playing: true }), pos: 1, elapsed: (d[1] ?? 0) + 10 };
    expect(framesFromClock(plan, s, N)[1]).toMatchObject({ status: "done", progress: 1 });
  });

  it("in a wrong-solution run the witness fails, and the skipped stages are not reached once the clock is past them", () => {
    const plan = labPlan(track, "wrong-solution");
    const d = planDurations(track, plan);
    // On the witness, finished: it has failed, the stages after it are not yet marked.
    let s = { ...createClock(d), pos: 1, elapsed: d[1] ?? 0 };
    let f = framesFromClock(plan, s, N);
    expect(f[idx("witness")]?.status).toBe("failed");
    expect(f[idx("constraints")]?.status).toBe("upcoming");
    // On the verdict: marked not reached, and the verdict fails.
    s = { ...createClock(d), pos: 2, elapsed: d[2] ?? 0 };
    f = framesFromClock(plan, s, N);
    expect(f.map((x) => x.status)).toEqual([
      "done",
      "failed",
      "not-reached",
      "not-reached",
      "not-reached",
      "not-reached",
      "not-reached",
      "not-reached",
      "failed",
    ]);
  });

  it("in a copied-proof run every stage before the pairing check is done, and the pairing check and the verdict fail", () => {
    const plan = labPlan(track, "copied-proof");
    const d = planDurations(track, plan);
    const s = { ...createClock(d), pos: N - 1, elapsed: d[N - 1] ?? 0 };
    const f = framesFromClock(plan, s, N).map((x) => x.status);
    expect(f.slice(0, idx("pairing"))).toEqual(Array(idx("pairing")).fill("done"));
    expect(f[idx("pairing")]).toBe("failed");
    expect(f[idx("verdict")]).toBe("failed");
  });
});

describe("a plan with stages that are not known (a live run whose outcome is not known, spec 8)", () => {
  const V = idx("verdict");
  const open = idx("pairing");
  const never = idx("pairing") - 1;
  // The run reached the first two stages; the pairing check is of the transaction in question, the stage
  // before it was never reached, the verdict is not known.
  const plan = {
    path: [0, 1, V],
    failing: null,
    notReached: [never],
    notKnown: [open, V],
    verdict: V,
    fails: false,
  };
  const d = [1_000, 1_000, 1_000];
  const at = (pos: number, elapsed: number) => ({ ...createClock(d), pos, elapsed });

  it("a stage that is listed as not known shows as not known once the clock is past it, and not before", () => {
    expect(framesFromClock(plan, at(1, 1_000), N)[open]?.status).toBe("upcoming");
    const f = framesFromClock(plan, at(2, 0), N);
    expect(f[open]?.status).toBe("unknown");
    expect(f[never]?.status).toBe("not-reached");
  });

  it("the verdict plays and ends as not known, never done and never failed", () => {
    const playing = framesFromClock(plan, at(2, 500), N)[V];
    expect(playing?.status).toBe("active");
    const ended = framesFromClock(plan, at(2, 1_000), N);
    expect(ended[V]).toMatchObject({ status: "unknown", progress: 1 });
    expect(ended.map((f) => f.status)).not.toContain("failed");
    // The stages it did reach keep their state.
    expect(ended[0]?.status).toBe("done");
    expect(ended[1]?.status).toBe("done");
  });

  it("a stage on the path that is listed as not known ends as not known, and is active while it plays", () => {
    const own = { ...plan, path: [0, 1, 2, V], notKnown: [2, V], notReached: [] };
    const dd = [1_000, 1_000, 1_000, 1_000];
    const state = (pos: number, elapsed: number) => ({ ...createClock(dd), pos, elapsed });
    expect(framesFromClock(own, state(2, 400), N)[2]?.status).toBe("active");
    expect(framesFromClock(own, state(2, 1_000), N)[2]?.status).toBe("unknown");
    expect(framesFromClock(own, state(1, 1_000), N)[2]?.status).toBe("upcoming");
    expect(framesFromClock(own, state(3, 1_000), N)[2]?.status).toBe("unknown");
  });

  it("a plan without stages that are not known has none, and the lab's plans list none", () => {
    for (const v of ["valid", "wrong-solution", "copied-proof"] as const)
      expect(labPlan(track, v).notKnown).toEqual([]);
    const without = { ...plan, notKnown: [], notReached: [] };
    const f = framesFromClock(without, at(2, 1_000), N);
    expect(f.map((x) => x.status)).not.toContain("unknown");
    expect(f[V]?.status).toBe("done");
  });
});
