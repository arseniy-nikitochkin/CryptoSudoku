/**
 * Reduced motion (spec 8, "Proof lab", last sentence of "Under the hood"):
 * with `prefers-reduced-motion: reduce`, the stages change without movement,
 * the lab does not play on its own, and each stage can still be stepped
 * through. Each test has a twin with motion allowed, so what it asserts is
 * known to be what the setting changes.
 */

import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";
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
vi.setConfig({ testTimeout: 30_000 });

const ids = groth16Track.stages.map((s) => s.id);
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
  const m = await mountApp("/lab?system=groth16");
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
  });
  return m;
}

const click = async (el: HTMLElement | null) => {
  if (!el) throw new Error("no such control");
  await act(async () => {
    fireEvent.click(el);
  });
};

const svgMarkup = () =>
  (shownSvg()?.outerHTML ?? "").replace(/id="[^"]*"|aria-labelledby="[^"]*"/g, "");

describe("the lab with reduced motion", () => {
  it("does not play on its own: the first stage waits, shown whole, and time passing changes nothing", async () => {
    setReducedMotion(true);
    await openLab();
    expect(control("Play")).not.toBeNull();
    expect(control("Pause")).toBeNull();
    expect(shownStage()).toBe("statement");
    expect(shownStatus()).toBe("done");
    const before = railStatuses();
    await advance(120_000);
    expect(shownStage()).toBe("statement");
    expect(railStatuses()).toEqual(before);
  });

  it("with motion allowed, the same lab plays on its own", async () => {
    setReducedMotion(false);
    await openLab();
    expect(control("Pause")).not.toBeNull();
    expect(shownStatus()).toBe("active");
    await advance(120_000);
    expect(shownStage()).toBe("verdict");
  });

  it("each stage can still be stepped through, with the next-stage control and with the list", async () => {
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
    await click(control("Restart"));
    expect(shownStage()).toBe("statement");
    await advance(100);
    expect(shownStatus()).toBe("active");
    const early = svgMarkup();
    await advance(3_000);
    expect(shownStage()).toBe("statement");
    expect(shownStatus()).toBe("active");
    expect(svgMarkup()).toBe(early);
    // Whole from the first frame: the same as the stage stepped to.
    await click(control("Pause"));
    await click(control("Next stage"));
    await click(control("Previous stage"));
    expect(shownStage()).toBe("statement");
    expect(shownStatus()).toBe("done");
    expect(svgMarkup()).toBe(early);
  });

  it("with motion allowed, the same stage draws itself in as it plays", async () => {
    setReducedMotion(false);
    await openLab();
    await click(control("Restart"));
    await advance(100);
    expect(shownStatus()).toBe("active");
    const early = svgMarkup();
    await advance(3_000);
    expect(shownStage()).toBe("statement");
    expect(svgMarkup()).not.toBe(early);
  });

  it("the stages change when told to, with the speed and restart controls still there", async () => {
    setReducedMotion(true);
    await openLab();
    await click(control("Play"));
    await advance(120_000);
    expect(shownStage()).toBe("verdict");
    await click(control("Restart"));
    expect(shownStage()).toBe("statement");
    expect(animate).not.toHaveBeenCalled();
  });
});
