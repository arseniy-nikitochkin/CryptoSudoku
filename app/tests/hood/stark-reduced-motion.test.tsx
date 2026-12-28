/**
 * Reduced motion on the STARK track (spec 8, "Proof lab", last sentence of
 * "Under the hood"): with `prefers-reduced-motion: reduce`, the stages change
 * without movement, the lab does not play on its own, and each of the 17
 * stages can still be stepped through. Each test has a twin with motion
 * allowed, so what it asserts is known to be what the setting changes.
 */

import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, mountApp } from "../helpers/app.tsx";
import {
  advance,
  control,
  fakeFrames,
  railButton,
  railStatuses,
  setReducedMotion,
  shownStage,
  shownStatus,
  shownSvg,
  waitFor,
} from "./helpers.tsx";

// A loaded machine is slow to mount the whole app: the time is not what is tested.
vi.setConfig({ testTimeout: 60_000 });

const ids = [
  "statement",
  "trace",
  "lde",
  "trace-commitment",
  "quotient",
  "out-of-domain",
  "deep",
  "fri",
  "grinding",
  "queries",
  "proof",
  "upload",
  "verify-transcript",
  "verify-queries",
  "verify-final",
  "final-transaction",
  "verdict",
];
let animate: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fakeFrames();
  // Anything that moves an element with the Web Animations API goes through here.
  animate = vi.fn();
  (Element.prototype as unknown as { animate: unknown }).animate = animate;
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  delete (Element.prototype as unknown as { animate?: unknown }).animate;
});

async function openLab() {
  const m = await mountApp("/lab?system=stark");
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
  });
  return m;
}

/**
 * Gets the run playing on a stage: restarts it and steps forward to the stage, the run still
 * playing (a jump pauses the run, spec 8, so it cannot be used for a stage that is playing).
 */
async function playStage(id: string) {
  await click(control("Restart"));
  for (let i = 0; i < ids.indexOf(id); i++) await click(control("Next stage"));
}
const click = async (el: HTMLElement | null) => {
  if (!el) throw new Error("no such control");
  await act(async () => {
    fireEvent.click(el);
  });
};

/**
 * The drawing's markup without its ids and without its `data-status`, which says whether the stage
 * is playing or done and is not drawn: what is compared is what a person would see.
 */
const svgMarkup = () =>
  (shownSvg()?.outerHTML ?? "").replace(
    /id="[^"]*"|aria-labelledby="[^"]*"|data-status="[^"]*"/g,
    "",
  );

describe("the STARK lab with reduced motion", () => {
  it("does not play on its own: the first stage waits, shown whole, and time passing changes nothing", async () => {
    setReducedMotion(true);
    await openLab();
    expect(control("Play")).not.toBeNull();
    expect(control("Pause")).toBeNull();
    expect(shownStage()).toBe("statement");
    expect(shownStatus()).toBe("done");
    const before = railStatuses();
    await advance(600_000);
    expect(shownStage()).toBe("statement");
    expect(railStatuses()).toEqual(before);
  });

  it("with motion allowed, the same lab plays on its own, through all 17 stages to the verdict", async () => {
    setReducedMotion(false);
    await openLab();
    expect(control("Pause")).not.toBeNull();
    expect(shownStatus()).toBe("active");
    await advance(600_000);
    expect(shownStage()).toBe("verdict");
    expect(Object.values(railStatuses())).toEqual(Array(17).fill("done"));
  });

  it("each of the 17 stages can still be stepped through, with the next-stage control, back with the previous-stage control, and with the list", async () => {
    setReducedMotion(true);
    await openLab();
    const seen = [shownStage()];
    for (let i = 1; i < ids.length; i++) {
      await click(control("Next stage"));
      seen.push(shownStage());
      expect(shownStatus()).toBe("done");
    }
    expect(seen).toEqual(ids);
    for (let i = ids.length - 2; i >= 0; i--) {
      await click(control("Previous stage"));
      expect(shownStage()).toBe(ids[i]);
    }
    for (const id of ids) {
      await click(railButton(id));
      expect(shownStage()).toBe(id);
    }
  });

  it("a step changes the stage without a crossfade: the previous drawing is not kept beside it, and nothing is animated", async () => {
    setReducedMotion(true);
    await openLab();
    await click(control("Next stage"));
    await click(control("Next stage"));
    expect(document.querySelector(".hood-out")).toBeNull();
    expect(animate).not.toHaveBeenCalled();
    expect(document.querySelectorAll("[data-hood-stage-view] svg[role=img]")).toHaveLength(1);
  });

  it("with motion allowed, a step keeps the previous drawing for a crossfade", async () => {
    setReducedMotion(false);
    await openLab();
    await click(control("Pause"));
    await click(control("Next stage"));
    expect(document.querySelector(".hood-out")).not.toBeNull();
  });

  it("a stage that is playing does not draw itself in: its drawing is the same at its start and near its end, and as when stepped to", async () => {
    setReducedMotion(true);
    await openLab();
    // A stage of the trace, whose drawing is built up row by row when motion is allowed.
    await playStage("trace");
    await advance(100);
    expect(shownStage()).toBe("trace");
    expect(shownStatus()).toBe("active");
    const early = svgMarkup();
    await advance(3_000);
    expect(shownStage()).toBe("trace");
    expect(shownStatus()).toBe("active");
    expect(svgMarkup()).toBe(early);
    await click(control("Pause"));
    await click(control("Next stage"));
    await click(control("Previous stage"));
    expect(shownStage()).toBe("trace");
    expect(shownStatus()).toBe("done");
    expect(svgMarkup()).toBe(early);
  });

  it("with motion allowed, the same stage draws itself in as it plays", async () => {
    setReducedMotion(false);
    await openLab();
    await click(railButton("trace"));
    await click(control("Restart"));
    await click(railButton("trace"));
    await advance(100);
    expect(shownStatus()).toBe("active");
    const early = svgMarkup();
    await advance(3_000);
    expect(shownStage()).toBe("trace");
    expect(svgMarkup()).not.toBe(early);
  });

  it("every stage, played with reduced motion, has the same drawing near its start as near its end: time moves nothing", async () => {
    // Spec 8: "With reduced motion, the stages change without movement". A drawing that grows a bar
    // or turns a dot into a tick as time passes moves; one that changes only when its state does
    // (a step sending, then confirmed) does not. A stage's state is the same while it plays.
    setReducedMotion(true);
    await openLab();
    const moving: string[] = [];
    // The last stage is the verdict, where playing starts again from the first: it is not played here.
    for (const id of ids.slice(0, -1)) {
      await playStage(id);
      await advance(100);
      expect(shownStage(), id).toBe(id);
      expect(shownStatus(), id).toBe("active");
      const early = svgMarkup();
      await advance(2_500);
      expect(shownStage(), id).toBe(id);
      expect(shownStatus(), id).toBe("active");
      if (svgMarkup() !== early) moving.push(id);
      await click(control("Pause"));
    }
    expect(moving, "stages whose drawing changes as time passes").toEqual([]);
    expect(animate).not.toHaveBeenCalled();
  });

  it("with motion allowed, the same stages do change as time passes", async () => {
    setReducedMotion(false);
    await openLab();
    const moving: string[] = [];
    for (const id of ids.slice(0, -1)) {
      if (control("Play")) await playStage(id);
      await advance(100);
      const early = svgMarkup();
      await advance(2_500);
      if (svgMarkup() !== early) moving.push(id);
      await click(control("Pause"));
    }
    // Every stage draws itself in: the twin of the test above is able to fail.
    expect(moving).toEqual(ids.slice(0, -1));
  });

  it("the stages change when told to, with the speed and restart controls still there", async () => {
    setReducedMotion(true);
    await openLab();
    await click(control("Play"));
    await advance(600_000);
    expect(shownStage()).toBe("verdict");
    await click(control("Restart"));
    expect(shownStage()).toBe("statement");
    expect(animate).not.toHaveBeenCalled();
  });
});
