/**
 * The name of the view at the left of the stages' bar (spec 8, "Under the hood" and "Proof lab"): the
 * proof system and "Under the hood", with the scheme in a live run, in the lab and in a live run, while
 * the bar shows the run's status line and after. While the bar is held under the site's header the
 * current stage's number, the number of stages and its name stand in its place, following the stage,
 * and the view's name returns once the bar is back in place. The view's name stays readable to screen
 * readers in both states; the stage's copy is for the eye only. With reduced motion nothing slides.
 *
 * happy-dom has no layout, so the bar's and the stages' positions are stubbed to drive the pinned
 * state, and the scroll that re-measures it is dispatched by hand. Narrow forms (container queries)
 * cannot be checked here.
 */

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import LiveTheatre from "../../src/features/hood/LiveTheatre.tsx";
import { starkTrack } from "../../src/features/hood/stark/track.ts";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";
import { plonkTrack } from "../../src/features/hood/tracks/plonk/track.ts";
import { act, mountApp } from "../helpers/app.tsx";
import {
  advance,
  control,
  fakeFrames,
  lastProveOp,
  type ProofRun,
  proofRun,
  setReducedMotion,
  stepStarted,
  through,
  waitFor,
} from "./helpers.tsx";

vi.setConfig({ testTimeout: 60_000 });

const SYSTEMS = [
  { system: "groth16", track: groth16Track, label: "Groth16" },
  { system: "plonk", track: plonkTrack, label: "PLONK" },
  { system: "stark", track: starkTrack, label: "STARK" },
] as const;

/** The header's height, where the bar sticks. */
const HEADER = 64;
const layout = { barTop: 300, rootTop: 250 };
const realRect = HTMLElement.prototype.getBoundingClientRect;
const realComputed = window.getComputedStyle.bind(window);

function stubLayout(): void {
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const box = (top: number, height: number) =>
      ({
        top,
        bottom: top + height,
        left: 0,
        right: 800,
        width: 800,
        height,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
    if (this.matches("[data-hood-bar]")) return box(layout.barTop, 56);
    if (this.matches("[data-hood-system]")) return box(layout.rootTop, 2000);
    return realRect.call(this);
  };
  vi.stubGlobal("getComputedStyle", (el: Element, pseudo?: string | null) => {
    const style = realComputed(el, pseudo);
    if (el instanceof HTMLElement && el.matches("[data-hood-bar]"))
      return new Proxy(style, {
        get: (t, k) => (k === "top" ? `${HEADER}px` : Reflect.get(t, k)),
      });
    return style;
  });
}

/** Scrolls: the stages' top has gone under the header and the bar sits at its sticky offset. */
async function pin(): Promise<void> {
  layout.barTop = HEADER;
  layout.rootTop = -400;
  await rescroll();
}
async function unpin(): Promise<void> {
  layout.barTop = 300;
  layout.rootTop = 250;
  await rescroll();
}
async function rescroll(): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new Event("scroll"));
  });
  await advance(100);
}

let good: ProofRun;
beforeAll(async () => {
  good = await proofRun("groth16-arkworks");
}, 60_000);

beforeEach(() => {
  setReducedMotion(false);
  layout.barTop = 300;
  layout.rootTop = 250;
  stubLayout();
  fakeFrames();
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.showPopover ??= () => {};
  proto.hidePopover ??= () => {};
});
afterEach(() => {
  HTMLElement.prototype.getBoundingClientRect = realRect;
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

const bar = () => document.querySelector<HTMLElement>("[data-hood-bar]") as HTMLElement;
const name = () => bar().querySelector<HTMLElement>("[data-hood-bar-name]") as HTMLElement;
const stageCopy = () => bar().querySelector<HTMLElement>("[data-hood-bar-stage]") as HTMLElement;
/** The part of the name that is read: everything that is not the stage's copy. */
const readText = () => {
  const clone = name().cloneNode(true) as HTMLElement;
  for (const el of clone.querySelectorAll("[aria-hidden=true]")) el.remove();
  return clone.textContent ?? "";
};
const num = (i: number, n: number) =>
  `${String(i + 1).padStart(2, "0")} / ${String(n).padStart(2, "0")}`;
const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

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

describe.each(SYSTEMS)("the bar's name in the lab, $system", ({ system, track, label }) => {
  const n = track.stages.length;

  it("names the view at the left of the bar: the proof system and Under the hood", async () => {
    await openLab(system);
    expect(name().dataset.hoodBarName).toBe("view");
    expect(readText()).toContain(label);
    expect(readText()).toContain("Under the hood");
    // At the left: before the playback controls.
    const fieldset = bar().querySelector('fieldset[aria-label="Playback"]') as HTMLElement;
    expect(fieldset.contains(name())).toBe(true);
    expect(
      Boolean(
        name().compareDocumentPosition(control("Restart") as Node) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
  });

  it("held under the header it gives the current stage's number, the number of stages and its name, aria-hidden, and the view's name stays readable", async () => {
    await openLab(system);
    expect(stageCopy().getAttribute("aria-hidden")).toBe("true");
    await pin();
    expect(bar().dataset.pinned).toBe("");
    expect(name().dataset.hoodBarName).toBe("stage");
    expect(squash(stageCopy().textContent)).toContain(num(0, n));
    expect(squash(stageCopy().textContent)).toContain(track.stages[0]?.title);
    expect(stageCopy().getAttribute("aria-hidden")).toBe("true");
    // The view's name is still in the accessibility tree.
    expect(readText()).toContain("Under the hood");
    expect(readText()).toContain(label);
    const layer = Array.from(name().children).find((c) => c !== stageCopy()) as HTMLElement;
    expect(layer.getAttribute("aria-hidden")).toBeNull();
    expect(layer.hidden).toBe(false);
  });

  it("follows the stage as it changes, and the view's name returns once back in place", async () => {
    await openLab(system);
    await pin();
    await click(control("Next stage"));
    expect(squash(stageCopy().textContent)).toContain(num(1, n));
    expect(squash(stageCopy().textContent)).toContain(track.stages[1]?.title);
    await click(control("Next stage"));
    expect(squash(stageCopy().textContent)).toContain(num(2, n));
    expect(squash(stageCopy().textContent)).toContain(track.stages[2]?.title);
    await unpin();
    expect(bar().dataset.pinned).toBeUndefined();
    expect(name().dataset.hoodBarName).toBe("view");
    expect(readText()).toContain("Under the hood");
  });

  it("is not pinned while the stages' top is in view, even with the bar at its offset", async () => {
    await openLab(system);
    layout.barTop = HEADER;
    layout.rootTop = HEADER;
    await rescroll();
    expect(name().dataset.hoodBarName).toBe("view");
  });

  it("with reduced motion the names change without sliding", async () => {
    setReducedMotion(true);
    await openLab(system);
    await pin();
    expect(name().dataset.hoodBarName).toBe("stage");
    for (const layer of Array.from(name().children))
      expect((layer as HTMLElement).className).toContain("motion-reduce:transition-none");
    expect(stageControlAbsent()).toBe(true);
  });
});

function stageControlAbsent(): boolean {
  return document.querySelector("[data-hood-stage-control]") === null;
}

describe("the bar's name in a live run", () => {
  const finished = () => render(<LiveTheatre op={lastProveOp(good.events)} board={good.board} />);
  const n = groth16Track.stages.length;

  async function ready() {
    await waitFor(() => {
      if (!document.querySelector("li[data-hood-stage]")) throw new Error("not drawn yet");
    });
  }

  it("names the view with its scheme beside the run's status line, before the controls", async () => {
    const events = through(good, stepStarted("prove"));
    fakeFrames({ date: lastProveOp(events).lastAt + 50 });
    render(<LiveTheatre op={lastProveOp(events)} board={good.board} />);
    await ready();
    expect(control("Previous stage")).toBeNull();
    expect(name().dataset.hoodBarName).toBe("view");
    expect(readText()).toContain("Groth16");
    expect(readText()).toContain("Under the hood");
    expect(readText()).toContain(good.scheme.label);
    expect(bar().textContent).toContain("Following the run");
  });

  it("while the bar is held under the header it names the stage in a run in progress", async () => {
    const events = through(good, stepStarted("prove"));
    fakeFrames({ date: lastProveOp(events).lastAt + 50 });
    render(<LiveTheatre op={lastProveOp(events)} board={good.board} />);
    await ready();
    await pin();
    expect(name().dataset.hoodBarName).toBe("stage");
    expect(squash(stageCopy().textContent)).toMatch(
      new RegExp(`\\d\\d / ${String(n).padStart(2, "0")}`),
    );
    expect(stageCopy().getAttribute("aria-hidden")).toBe("true");
    expect(readText()).toContain(good.scheme.label);
    await unpin();
    expect(name().dataset.hoodBarName).toBe("view");
  });

  it("after the run, beside the controls, names the view and then the stage it is on", async () => {
    finished();
    await ready();
    vi.setSystemTime(lastProveOp(good.events).lastAt + 10 * 60_000);
    for (let i = 0; i < 60 && !control("Previous stage"); i++) await advance(500);
    expect(control("Previous stage")).not.toBeNull();
    const fieldset = bar().querySelector('fieldset[aria-label="Playback"]') as HTMLElement;
    expect(fieldset.contains(name())).toBe(true);
    expect(readText()).toContain(good.scheme.label);
    expect(name().dataset.hoodBarName).toBe("view");
    await pin();
    expect(name().dataset.hoodBarName).toBe("stage");
    const before = squash(stageCopy().textContent);
    expect(before).toMatch(new RegExp(`\\d\\d / ${String(n).padStart(2, "0")}`));
    await click(control("Previous stage"));
    const after = squash(stageCopy().textContent);
    expect(after).not.toBe(before);
    expect(after).toContain(num(n - 2, n));
    await unpin();
    expect(name().dataset.hoodBarName).toBe("view");
  });
});
