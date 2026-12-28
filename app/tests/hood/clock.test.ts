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
  const fresh = (playing = false) => createClock(D, { playing });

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

  it("a step forward and back moves one stage, and a stage stepped to shows whole when paused", () => {
    let s = reduceClock(fresh(), { type: "forward" });
    expect(s).toMatchObject({ pos: 1, elapsed: 2_000, playing: false });
    s = reduceClock(s, { type: "forward" });
    expect(s.pos).toBe(2);
    s = reduceClock(s, { type: "back" });
    expect(s).toMatchObject({ pos: 1, elapsed: 2_000 });
    s = reduceClock(s, { type: "back" });
    s = reduceClock(s, { type: "back" });
    expect(s.pos).toBe(0);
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
