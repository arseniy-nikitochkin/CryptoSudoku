/**
 * A jump from the list of stages loops its stage (spec 8, "Proof lab"): it pauses the run and plays
 * the chosen stage from its beginning to its end, a rest, and again, until the run is played or
 * restarted or another stage is stepped or jumped to; a jump to the looping stage starts it again;
 * the stage control is Pause stage during the rest too, and a stage continued or replayed goes on
 * looping; with reduced motion a jump shows the stage whole, without a loop; the bar's tooltips
 * open below it.
 *
 * Time is the fake frame clock, moved by hand. The drawings' wording is not asserted.
 */

import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOLD_MS } from "../../src/features/hood/clock.ts";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";
import { act, mountApp } from "../helpers/app.tsx";
import {
  advance,
  control,
  fakeFrames,
  railButton,
  setReducedMotion,
  shownStage,
  shownStatus,
  waitFor,
} from "./helpers.tsx";

vi.setConfig({ testTimeout: 60_000 });

const stages = groth16Track.stages;
const ids = stages.map((s) => s.id);
const ms = (id: string) => stages.find((s) => s.id === id)?.labMs ?? 0;
const ROUND = (id: string) => ms(id) + HOLD_MS;

beforeEach(() => {
  setReducedMotion(false);
  fakeFrames();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

async function open(): Promise<void> {
  await mountApp("/lab?system=groth16");
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
  });
}
const click = async (el: Element | null) => {
  if (!el) throw new Error("no such control");
  await act(async () => {
    fireEvent.click(el);
  });
};
const jump = (id: string) => click(railButton(id));
const stageControl = () =>
  document.querySelector<HTMLButtonElement>("[data-hood-stage-control]") as HTMLButtonElement;
const stageState = () => stageControl()?.dataset.hoodStageControl;
const playing = () => control("Pause") !== null;
const drawing = () =>
  document.querySelector("[data-hood-stage-view] > div:not([aria-hidden=true])")?.innerHTML ?? "";
/** How far the drawing has played, 0 to 1, read from the ring of the stage control. */
const progress = () => {
  const ring = [...stageControl().querySelectorAll("circle")].at(-1) as SVGCircleElement;
  const length = Number(ring.getAttribute("stroke-dasharray"));
  return 1 - Number(ring.getAttribute("stroke-dashoffset")) / length;
};
const section = () => document.querySelector<HTMLElement>("[data-hood-system]") as HTMLElement;
async function key(target: Element | Document, k: string) {
  await act(async () => {
    fireEvent.keyDown(target, { key: k });
  });
}

const ID = "witness";

describe("a jump from the list", () => {
  it("pauses a playing run and plays the chosen stage from its beginning, looking like the run's own state: paused", async () => {
    await open();
    expect(playing()).toBe(true);
    await advance(2_000);
    await jump("constraints");
    expect(playing()).toBe(false);
    expect(control("Play")).not.toBeNull();
    expect(shownStage()).toBe("constraints");
    expect(shownStatus()).toBe("active");
    expect(stageState()).toBe("moving");
  });

  it("loops the stage: to its end, a rest, and again, over and over, never moving on to another stage", async () => {
    await open();
    await jump(ID);
    expect(progress()).toBe(0);
    await advance(ms(ID) / 2);
    expect(progress()).toBeGreaterThan(0.3);
    expect(shownStatus()).toBe("active");
    await advance(ms(ID) / 2 + 200);
    expect(shownStatus()).toBe("done");
    expect(stageState()).toBe("moving");
    // The rest, then again from its beginning.
    await advance(HOLD_MS);
    expect(shownStatus()).toBe("active");
    expect(shownStage()).toBe(ID);
    await advance(ROUND(ID) * 5 + 300);
    expect(shownStage()).toBe(ID);
    expect(stageState()).toBe("moving");
    expect(playing()).toBe(false);
    expect(progress()).toBeLessThan(1);
  });

  it("a jump to the stage that is looping starts its loop again from its beginning", async () => {
    await open();
    await jump(ID);
    await advance(ms(ID) * 0.6);
    expect(progress()).toBeGreaterThan(0.4);
    await jump(ID);
    expect(progress()).toBe(0);
    expect(shownStatus()).toBe("active");
    await advance(ms(ID) * 0.5);
    expect(shownStatus()).toBe("active");
  });

  it("a jump to another stage loops that one instead", async () => {
    await open();
    await jump(ID);
    await advance(ROUND(ID) * 2);
    await jump("pairing");
    expect(shownStage()).toBe("pairing");
    expect(shownStatus()).toBe("active");
    await advance(ROUND("pairing") * 3 + 100);
    expect(shownStage()).toBe("pairing");
    expect(stageState()).toBe("moving");
  });

  it("the loop ends on Play: the run goes on from the looping stage, through the next ones", async () => {
    await open();
    await jump(ID);
    await advance(ROUND(ID) + 500);
    await click(control("Play"));
    expect(playing()).toBe(true);
    expect(shownStage()).toBe(ID);
    await advance(ROUND(ID) + 500);
    expect(shownStage()).toBe(ids[ids.indexOf(ID) + 1]);
  });

  it("the loop ends on Restart: the run plays from the first stage", async () => {
    await open();
    await jump(ID);
    await advance(3_000);
    await click(control("Restart"));
    expect(shownStage()).toBe("statement");
    expect(playing()).toBe(true);
    await advance(ROUND("statement") + 100);
    expect(shownStage()).toBe("witness");
  });

  it("the loop ends on a step: the stepped-to stage plays to its end and stops, and does not loop", async () => {
    await open();
    await jump(ID);
    await advance(1_000);
    await click(control("Next stage"));
    expect(shownStage()).toBe(ids[ids.indexOf(ID) + 1]);
    expect(playing()).toBe(false);
    const next = ids[ids.indexOf(ID) + 1] as string;
    await advance(ms(next) + 500);
    expect(stageState()).toBe("ended");
    await advance(ROUND(next) * 4);
    expect(stageState()).toBe("ended");
    expect(shownStage()).toBe(next);
    expect(shownStatus()).toBe("done");
  });

  it("a step while a stage loops, back too, plays that stage to its end and stops (spec 9)", async () => {
    await open();
    await jump(ids[3] as string);
    await advance(500);
    await click(control("Previous stage"));
    expect(shownStage()).toBe(ids[2]);
    await advance(ms(ids[2] as string) + 500);
    expect(stageState()).toBe("ended");
    await advance(ROUND(ids[2] as string) * 3);
    expect(stageState()).toBe("ended");
  });

  it("the keys end it as the buttons do: Space plays the run, an arrow steps, Home restarts", async () => {
    await open();
    await jump(ID);
    await key(document.body, " ");
    expect(playing()).toBe(true);
    await jump(ID);
    await key(document.body, "ArrowRight");
    expect(shownStage()).toBe(ids[ids.indexOf(ID) + 1]);
    expect(playing()).toBe(false);
    await advance(ms(ids[ids.indexOf(ID) + 1] as string) + 500);
    expect(stageState()).toBe("ended");
    await jump(ID);
    await key(document.body, "Home");
    expect(shownStage()).toBe("statement");
    expect(playing()).toBe(true);
  });
});

describe("the stage control during a loop", () => {
  it("is Pause stage while the stage moves, and during the rest too", async () => {
    await open();
    await jump(ID);
    expect(stageControl().getAttribute("aria-label")).toBe("Pause stage");
    await advance(ms(ID) + 300);
    expect(shownStatus()).toBe("done");
    expect(stageControl().getAttribute("aria-label")).toBe("Pause stage");
    expect(stageState()).toBe("moving");
  });

  it("stops the drawing where it is, in the middle of the stage", async () => {
    await open();
    await jump(ID);
    await advance(ms(ID) * 0.4);
    await click(stageControl());
    expect(stageState()).toBe("paused");
    expect(stageControl().getAttribute("aria-label")).toBe("Play stage");
    const frozen = drawing();
    await advance(ROUND(ID) * 3);
    expect(drawing()).toBe(frozen);
    expect(shownStage()).toBe(ID);
    expect(playing()).toBe(false);
  });

  it("stops the drawing in the rest, with the stage shown whole, and nothing moves on", async () => {
    await open();
    await jump(ID);
    await advance(ms(ID) + 300);
    await click(stageControl());
    expect(stageState()).toBe("ended");
    expect(stageControl().getAttribute("aria-label")).toBe("Replay stage");
    expect(shownStatus()).toBe("done");
    const frozen = drawing();
    await advance(ROUND(ID) * 3);
    expect(drawing()).toBe(frozen);
    expect(shownStage()).toBe(ID);
  });

  it("continued, a stopped stage plays to its end and goes on looping", async () => {
    await open();
    await jump(ID);
    await advance(ms(ID) * 0.4);
    await click(stageControl());
    await click(stageControl());
    expect(stageState()).toBe("moving");
    await advance(ms(ID) * 0.6 + 300);
    expect(shownStatus()).toBe("done");
    expect(stageState()).toBe("moving");
    await advance(HOLD_MS);
    expect(shownStatus()).toBe("active");
    await advance(ROUND(ID) * 4);
    expect(stageState()).toBe("moving");
    expect(shownStage()).toBe(ID);
    expect(playing()).toBe(false);
  });

  it("replayed, a stage that reached its end plays from its beginning and goes on looping", async () => {
    await open();
    await jump(ID);
    await advance(ms(ID) + 300);
    await click(stageControl());
    expect(stageState()).toBe("ended");
    await click(stageControl());
    expect(stageState()).toBe("moving");
    expect(shownStatus()).toBe("active");
    await advance(ROUND(ID) * 4 + 200);
    expect(stageState()).toBe("moving");
    expect(shownStage()).toBe(ID);
  });

  it("R acts the same: it stops the loop, and again continues it", async () => {
    await open();
    await jump(ID);
    await advance(1_000);
    section().focus();
    await key(section(), "r");
    expect(stageState()).toBe("paused");
    await key(section(), "r");
    expect(stageState()).toBe("moving");
  });
});

describe("with reduced motion", () => {
  beforeEach(() => setReducedMotion(true));

  it("a jump pauses the run and shows the chosen stage whole, without a loop", async () => {
    await open();
    await jump("pairing");
    expect(shownStage()).toBe("pairing");
    expect(shownStatus()).toBe("done");
    expect(playing()).toBe(false);
    expect(document.querySelector("[data-hood-stage-control]")).toBeNull();
    const whole = drawing();
    await advance(ROUND("pairing") * 4);
    expect(drawing()).toBe(whole);
    expect(shownStatus()).toBe("done");
    expect(shownStage()).toBe("pairing");
  });
});

describe("the bar's tooltips", () => {
  it("open below the bar: the play control, the stage control, the steps, restart and the speed button", async () => {
    await open();
    const bar = document.querySelector("[data-hood-bar]") as HTMLElement;
    const tips = [...bar.querySelectorAll<HTMLElement>('[role="tooltip"]')];
    // Restart, previous, play, next, the stage control and the speed button each have one.
    expect(tips.length).toBeGreaterThanOrEqual(6);
    for (const tip of tips) {
      expect(tip.className).toMatch(/position-area:bottom/);
      expect(tip.className).not.toMatch(/position-area:top/);
    }
  });
});
