/**
 * Hints in every stage's drawing (spec 8, "Under the hood"): the parts that hold a value or stand for a
 * step respond to the pointer and to a tap, bring themselves and the parts linked to them forward, fade
 * the rest and show a hint with the part's name and what it holds or does. Only a part already drawn
 * responds, pointing does not pause the run, and the highlight clears on pointing away, a second tap,
 * a tap outside the parts, Escape, a change of stage, or the drawing starting again. The text equivalent
 * gives every part's hint; the hint itself is hidden from screen readers and no part is focusable.
 *
 * Stages are shown whole through reduced motion where a test needs every part drawn. Time is the fake
 * frame clock; the grace before a highlight clears is a real 140 ms timer, awaited by the wall clock.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOLD_MS } from "../../src/features/hood/clock.ts";
import { starkTrack } from "../../src/features/hood/stark/track.ts";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";
import { plonkTrack } from "../../src/features/hood/tracks/plonk/track.ts";
import { act, mountApp } from "../helpers/app.tsx";
import {
  advance,
  control,
  drawingText,
  fakeFrames,
  jumpAndHold,
  railButton,
  setReducedMotion,
  shownStage,
  shownSvg,
  waitFor,
} from "./helpers.tsx";

vi.setConfig({ testTimeout: 180_000 });

const SYSTEMS = [
  { system: "groth16", track: groth16Track },
  { system: "plonk", track: plonkTrack },
  { system: "stark", track: starkTrack },
] as const;

beforeEach(() => {
  setReducedMotion(false);
  fakeFrames();
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.showPopover ??= () => {};
  proto.hidePopover ??= () => {};
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

async function openLab(system: string): Promise<void> {
  await mountApp(`/lab?system=${system}`);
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
const svg = () => shownSvg() as SVGElement;
const hintParts = () => [...svg().querySelectorAll<SVGElement>("[data-hint]")];
const tip = () => document.querySelector<HTMLElement>("[data-hood-hint]");
const ids = (els: SVGElement[]) => [...new Set(els.map((e) => e.dataset.hint as string))];
const part = (id: string) => svg().querySelector(`[data-hint="${id}"]`) as SVGElement;

async function mouseOver(el: Element): Promise<void> {
  await act(async () => {
    fireEvent.pointerOver(el, { pointerType: "mouse", bubbles: true });
  });
}
async function mouseOut(el: Element): Promise<void> {
  await act(async () => {
    fireEvent.pointerOut(el, { pointerType: "mouse", bubbles: true });
  });
}
async function tap(el: Element): Promise<void> {
  await act(async () => {
    fireEvent.pointerDown(el, { pointerType: "touch", bubbles: true });
  });
}
async function cleared(): Promise<void> {
  await waitFor(() => {
    if (tip() !== null) throw new Error("the hint is still shown");
  }, 3_000);
}
const active = () => svg().hasAttribute("data-hint-active");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.each(SYSTEMS)("hints in the stages of $system", ({ system, track }) => {
  it("every stage's drawing has parts that respond, and its text equivalent gives each part's hint", async () => {
    setReducedMotion(true);
    await openLab(system);
    for (const stage of track.stages) {
      if (shownStage() !== stage.id) await click(railButton(stage.id));
      expect(shownStage()).toBe(stage.id);
      const found = ids(hintParts());
      expect(found.length, `${stage.id} has parts with a hint`).toBeGreaterThan(0);
      for (const id of found) {
        await mouseOver(part(id));
        const shown = tip();
        expect(shown, `${stage.id}/${id} shows a hint`).not.toBeNull();
        const name = shown?.children[0]?.textContent ?? "";
        const text = shown?.children[1]?.textContent ?? "";
        expect(name.length, `${stage.id}/${id} has a name`).toBeGreaterThan(0);
        expect(text.length, `${stage.id}/${id} has a text`).toBeGreaterThan(0);
        expect(drawingText()?.desc, `${stage.id}/${id} is in the text equivalent`).toContain(
          `${name}: ${text}`,
        );
        await mouseOut(part(id));
      }
      await cleared();
    }
  });

  it("no part of a drawing is focusable", async () => {
    setReducedMotion(true);
    await openLab(system);
    for (const stage of track.stages) {
      if (shownStage() !== stage.id) await click(railButton(stage.id));
      const root = svg();
      expect(root.querySelectorAll("[tabindex], a, button, input, select, textarea").length).toBe(
        0,
      );
      for (const p of root.querySelectorAll("[data-part], [data-hint]"))
        expect(p.getAttribute("tabindex"), stage.id).toBeNull();
    }
  });
});

describe("pointing and tapping", () => {
  const first = async () => {
    setReducedMotion(true);
    await openLab("groth16");
    await click(railButton("witness"));
    return ids(hintParts());
  };

  it("pointing at a part with a mouse brings it forward and shows the hint in an aria-hidden popover", async () => {
    const [id] = await first();
    if (!id) throw new Error("no part");
    expect(tip()).toBeNull();
    expect(active()).toBe(false);
    await mouseOver(part(id));
    const shown = tip() as HTMLElement;
    expect(shown.getAttribute("aria-hidden")).toBe("true");
    expect(shown.hasAttribute("popover")).toBe(true);
    expect(shown.dataset.hoodHint).toBe(id);
    expect(active()).toBe(true);
    expect(part(id).hasAttribute("data-on")).toBe(true);
    // The rest of the drawing is not on: it fades (app.css).
    const on = svg().querySelectorAll("[data-part][data-on]").length;
    expect(svg().querySelectorAll("[data-part]").length).toBeGreaterThan(on);
  });

  it("a part's linked parts come forward with it, and only those", async () => {
    await first();
    // Over all the parts of the stage, at least one part brings others forward with it.
    let linked = false;
    for (const id of ids(hintParts())) {
      await mouseOver(part(id));
      const onIds = [...svg().querySelectorAll("[data-part][data-on]")];
      if (onIds.length > 1) linked = true;
      expect(svg().querySelectorAll("[data-part]").length).toBeGreaterThan(onIds.length);
      await mouseOut(part(id));
    }
    expect(linked).toBe(true);
  });

  it("a touch tap shows the hint, and pointing over with a touch pointer does not", async () => {
    const [id] = await first();
    if (!id) throw new Error("no part");
    await act(async () => {
      fireEvent.pointerOver(part(id), { pointerType: "touch", bubbles: true });
    });
    expect(tip()).toBeNull();
    await tap(part(id));
    expect(tip()?.dataset.hoodHint).toBe(id);
    expect(active()).toBe(true);
    expect(part(id).hasAttribute("data-on")).toBe(true);
    // The hint stays after the finger lifts: pointing out with touch does not clear it.
    await act(async () => {
      fireEvent.pointerOut(part(id), { pointerType: "touch", bubbles: true });
    });
    await sleep(250);
    expect(tip()).not.toBeNull();
  });

  it("a second tap on the part clears it", async () => {
    const [id] = await first();
    if (!id) throw new Error("no part");
    await tap(part(id));
    expect(tip()).not.toBeNull();
    await tap(part(id));
    expect(tip()).toBeNull();
    expect(active()).toBe(false);
  });

  it("a tap on another part moves the hint there", async () => {
    const all = await first();
    const [a, b] = all;
    if (!a || !b) throw new Error("two parts are needed");
    await tap(part(a));
    await tap(part(b));
    expect(tip()?.dataset.hoodHint).toBe(b);
  });

  it("a tap outside its parts clears it, and a tap on the hint does not", async () => {
    const [id] = await first();
    if (!id) throw new Error("no part");
    await tap(part(id));
    await act(async () => {
      fireEvent.pointerDown(tip() as HTMLElement, { pointerType: "touch", bubbles: true });
    });
    expect(tip()).not.toBeNull();
    await act(async () => {
      fireEvent.pointerDown(document.body, { pointerType: "touch", bubbles: true });
    });
    expect(tip()).toBeNull();
    expect(active()).toBe(false);
  });

  it("Escape clears it", async () => {
    const [id] = await first();
    if (!id) throw new Error("no part");
    await mouseOver(part(id));
    expect(tip()).not.toBeNull();
    await act(async () => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(tip()).toBeNull();
    expect(active()).toBe(false);
  });

  it("a change of stage clears it", async () => {
    const [id] = await first();
    if (!id) throw new Error("no part");
    await mouseOver(part(id));
    expect(tip()).not.toBeNull();
    await click(control("Next stage"));
    expect(tip()).toBeNull();
  });
});

describe("pointing away", () => {
  const first = async () => {
    setReducedMotion(true);
    await openLab("groth16");
    await click(railButton("witness"));
    return ids(hintParts());
  };

  it("clears after a grace of about 140 ms, not at once", async () => {
    const [id] = await first();
    if (!id) throw new Error("no part");
    await mouseOver(part(id));
    const spy = vi.spyOn(window, "setTimeout");
    await mouseOut(part(id));
    // The highlight waits a grace of 140 ms for the pointer to reach another part or the hint.
    expect(spy.mock.calls.some((c) => c[1] === 140)).toBe(true);
    spy.mockRestore();
    expect(tip()).not.toBeNull();
    await cleared();
    expect(active()).toBe(false);
  });

  it("stays when the pointer reaches another part, and shows that part's hint", async () => {
    const all = await first();
    const [a, b] = all;
    if (!a || !b) throw new Error("two parts are needed");
    await mouseOver(part(a));
    await mouseOut(part(a));
    await mouseOver(part(b));
    await sleep(350);
    expect(tip()?.dataset.hoodHint).toBe(b);
  });

  it("stays while the pointer is on the hint itself", async () => {
    const [id] = await first();
    if (!id) throw new Error("no part");
    await mouseOver(part(id));
    await mouseOut(part(id));
    await act(async () => {
      fireEvent.pointerOver(tip() as HTMLElement, { pointerType: "mouse", bubbles: true });
    });
    await sleep(350);
    expect(tip()).not.toBeNull();
    // Leaving the hint clears it.
    await act(async () => {
      fireEvent.pointerOut(tip() as HTMLElement, { pointerType: "mouse", bubbles: true });
      fireEvent.pointerLeave(tip() as HTMLElement, { pointerType: "mouse" });
    });
    await cleared();
  });
});

describe("what responds", () => {
  it("only a part already drawn responds: a stage at its beginning has fewer parts than when whole", async () => {
    let fewer = 0;
    for (const { system, track } of SYSTEMS) {
      cleanup();
      setReducedMotion(false);
      fakeFrames();
      await openLab(system);
      // Step to a stage: it starts at its beginning, nothing drawn yet.
      const start = new Map<string, number>();
      for (let i = 0; i < Math.min(5, track.stages.length - 1); i++) {
        await click(control("Next stage"));
        start.set(shownStage() as string, hintParts().length);
      }
      cleanup();
      setReducedMotion(true);
      await openLab(system);
      for (const [id, count] of start) {
        await click(railButton(id));
        const whole = hintParts().length;
        expect(count, `${id} at its beginning has no more parts than whole`).toBeLessThanOrEqual(
          whole,
        );
        if (count < whole) fewer++;
      }
    }
    expect(fewer).toBeGreaterThan(0);
  });

  it("pointing does not pause the run", async () => {
    await openLab("groth16");
    if (control("Play")) await click(control("Play"));
    expect(control("Pause")).not.toBeNull();
    await advance(300);
    const part0 = hintParts()[0];
    if (part0) {
      await mouseOver(part0);
      expect(tip()).not.toBeNull();
    }
    expect(control("Pause")).not.toBeNull();
    await advance(500);
    expect(control("Pause")).not.toBeNull();
  });

  it("the drawing starting again from its beginning clears it", async () => {
    await openLab("groth16");
    // A jump loops the stage: whole during its rest, then again from its beginning.
    await jumpAndHold("witness");
    const stageControl = () =>
      document.querySelector<HTMLButtonElement>("[data-hood-stage-control]");
    await click(stageControl());
    // Run the stage on to its rest.
    let id: string | undefined;
    for (let i = 0; i < 80 && !id; i++) {
      await advance(250);
      id = ids(hintParts())[0];
      const status = document.querySelector<HTMLElement>("[data-hood-stage-view]")?.dataset.status;
      if (status !== "done" && status !== "failed") id = undefined;
    }
    if (!id) throw new Error("the stage did not reach its rest");
    await mouseOver(part(id));
    expect(tip()).not.toBeNull();
    // The rest ends, the loop starts again from its beginning: the highlight clears.
    for (let i = 0; i < 10 && tip() !== null; i++) await advance(HOLD_MS / 2);
    expect(tip()).toBeNull();
    expect(active()).toBe(false);
  });
});

describe("reduced motion", () => {
  it("the highlight changes without transition", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/app.css"), "utf8");
    const block =
      css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([^}]*\{[^}]*\}[^}]*)\}/g) ?? [];
    expect(block.some((b) => /\[data-part\]\s*\{\s*transition:\s*none/.test(b))).toBe(true);
  });
});
