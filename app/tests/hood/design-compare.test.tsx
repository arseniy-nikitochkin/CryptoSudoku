/**
 * The lab's temporary comparison of two design choices (spec 8, "Proof lab"): where the bar's
 * playback controls sit (centred, before the speed control, or after it, in that DOM order), and
 * how value chips are drawn (rounded, or flat with square corners and a mark at the left), in the
 * lab and in a live run's view after the run. The choices are kept in this browser and sent
 * nowhere; with nothing stored, or storage refused, the controls are centred and the chips
 * rounded; the server renders these defaults.
 */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_DESIGN,
  DESIGN_STORAGE_KEY,
  resetDesignCache,
  setDesign,
  useDesign,
} from "../../src/features/hood/design-compare.ts";
import LiveTheatre from "../../src/features/hood/LiveTheatre.tsx";
import { act, mountApp } from "../helpers/app.tsx";
import {
  control,
  fakeFrames,
  lastProveOp,
  type ProofRun,
  proofRun,
  railButton,
  setReducedMotion,
  waitFor,
} from "./helpers.tsx";

vi.setConfig({ testTimeout: 60_000 });

let good: ProofRun;
beforeAll(async () => {
  good = await proofRun("groth16-arkworks");
}, 60_000);

beforeEach(() => {
  setReducedMotion(true);
  fakeFrames();
  // happy-dom measures every figure as 0 px wide, which gives the drawings no size: with nothing
  // to measure they draw at full size, as the server renders them.
  vi.stubGlobal("ResizeObserver", undefined);
  window.localStorage.clear();
  resetDesignCache();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  for (const spy of refused.splice(0)) spy.mockRestore();
  vi.restoreAllMocks();
  window.localStorage.clear();
  resetDesignCache();
});

function Shown() {
  const d = useDesign();
  return <p data-controls={d.controls} data-chips={d.chips} />;
}
/** Spies that refuse storage, put back after each test. */
const refused: Array<{ mockRestore: () => void }> = [];
/** The design the probe last read. */
let seen = DEFAULT_DESIGN;
function Probe() {
  seen = useDesign();
  return null;
}

async function openLab(): Promise<void> {
  await mountApp("/lab?system=groth16");
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
  });
}
const fieldset = () =>
  document.querySelector<HTMLElement>('fieldset[aria-label="Playback"]') as HTMLElement;
const follows = (a: Node, b: Node) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const speed = () =>
  (fieldset().querySelector('button[aria-label^="Speed "]') ??
    fieldset().querySelector('[role="radiogroup"][aria-label="Speed"]')) as HTMLElement;
/** The view's name at the left of the bar (spec 8), the first thing in the playback fieldset. */
const counter = () => fieldset().querySelector("[data-hood-bar-name]") as HTMLElement;
const panel = () => document.querySelector("[data-design-compare]") as HTMLElement;
async function choose(group: RegExp, name: string) {
  const g = within(panel()).getByRole("radiogroup", { name: group });
  await act(async () => {
    fireEvent.click(within(g).getByRole("radio", { name }));
  });
}

/** The value chips of the shown drawing: each a text "x = v" in a group with the box drawn behind it. */
function chips() {
  const svg = document.querySelector("[data-hood-stage-view] svg[role=img]") as SVGElement;
  return [...svg.querySelectorAll("text")]
    .filter((t) => /^\S+ = /.test(t.textContent ?? ""))
    .flatMap((t) => {
      const group = t.parentElement as Element;
      const rect = group.querySelector("rect");
      return rect ? [{ group, rect, hasMark: group.querySelector("path") !== null }] : [];
    });
}
async function showChips() {
  await act(async () => {
    fireEvent.click(railButton("public-inputs") as HTMLElement);
  });
  await waitFor(() => {
    if (chips().length === 0) throw new Error("no chips drawn");
  });
}
const isRounded = (c: ReturnType<typeof chips>[number]) => {
  const h = Number(c.rect.getAttribute("height"));
  return Math.abs(Number(c.rect.getAttribute("rx")) - h / 2) < 0.1;
};
const isFlat = (c: ReturnType<typeof chips>[number]) =>
  Number(c.rect.getAttribute("rx")) <= 3 && c.hasMark;

describe("the defaults", () => {
  it("with nothing stored, the controls are centred and the chips rounded", () => {
    expect(DEFAULT_DESIGN).toEqual({ controls: "center", chips: "capsule" });
    seen = DEFAULT_DESIGN;
    render(<Probe />);
    expect(seen).toEqual({ controls: "center", chips: "capsule" });
  });

  it("with storage refused, they are the same, and a choice still shows in this tab", async () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("refused");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("refused");
    });
    refused.push(get, set);
    resetDesignCache();
    seen = DEFAULT_DESIGN;
    render(<Probe />);
    expect(seen).toEqual(DEFAULT_DESIGN);
    await act(async () => {
      setDesign({ chips: "flat" });
    });
    expect(seen.chips).toBe("flat");
    expect(seen.controls).toBe("center");
  });

  it("the lab, with nothing stored, shows the controls centred and the chips rounded", async () => {
    await openLab();
    expect(fieldset().dataset.hoodControls).toBe("center");
    await showChips();
    for (const c of chips()) expect(isRounded(c)).toBe(true);
  });

  it("the server renders the defaults even where a choice is stored", () => {
    window.localStorage.setItem(
      DESIGN_STORAGE_KEY,
      JSON.stringify({ controls: "right-after-speed", chips: "flat" }),
    );
    resetDesignCache();
    const html = renderToString(<Shown />);
    expect(html).toContain('data-controls="center"');
    expect(html).toContain('data-chips="capsule"');
  });

  it("a malformed stored value gives the defaults", () => {
    window.localStorage.setItem(DESIGN_STORAGE_KEY, "{not json");
    resetDesignCache();
    seen = DEFAULT_DESIGN;
    render(<Probe />);
    expect(seen).toEqual(DEFAULT_DESIGN);
  });
});

describe("the placement of the playback controls", () => {
  it("centred: the view's name, then the transport, then the speed control", async () => {
    await openLab();
    const restart = control("Restart") as HTMLElement;
    expect(fieldset().dataset.hoodControls).toBe("center");
    expect(follows(counter(), restart)).toBe(true);
    expect(follows(restart, speed())).toBe(true);
    expect(follows(control("Next stage") as HTMLElement, speed())).toBe(true);
  });

  it("before the speed control: the counter, the transport, then the speed control", async () => {
    await openLab();
    await choose(/Playback controls/, "Before speed");
    expect(fieldset().dataset.hoodControls).toBe("right-before-speed");
    const restart = control("Restart") as HTMLElement;
    expect(follows(counter(), restart)).toBe(true);
    expect(follows(restart, speed())).toBe(true);
    expect(follows(control("Next stage") as HTMLElement, speed())).toBe(true);
  });

  it("after the speed control: the speed control, the stage control, then restart, previous, play, next (spec 8)", async () => {
    setReducedMotion(false);
    await openLab();
    await choose(/Playback controls/, "After speed");
    expect(fieldset().dataset.hoodControls).toBe("right-after-speed");
    const stage = document.querySelector<HTMLElement>("[data-hood-stage-control]") as HTMLElement;
    const order = [
      speed(),
      stage,
      control("Restart") as HTMLElement,
      control("Previous stage") as HTMLElement,
      (control("Pause") ?? control("Play")) as HTMLElement,
      control("Next stage") as HTMLElement,
    ];
    expect(counter()).not.toBeNull();
    expect(follows(counter(), speed())).toBe(true);
    for (let i = 0; i + 1 < order.length; i++)
      expect(follows(order[i] as HTMLElement, order[i + 1] as HTMLElement), `step ${i}`).toBe(true);
  });

  it("the stage control, play and the steps move with the controls: all stay together", async () => {
    setReducedMotion(false);
    await openLab();
    for (const [name, attr] of [
      ["After speed", "right-after-speed"],
      ["Before speed", "right-before-speed"],
      ["Centred", "center"],
    ] as const) {
      await choose(/Playback controls/, name);
      expect(fieldset().dataset.hoodControls).toBe(attr);
      for (const n of ["Restart", "Previous stage", "Next stage"])
        expect(fieldset().contains(control(n)), n).toBe(true);
      expect(fieldset().querySelector("[data-hood-stage-control]")).not.toBeNull();
      expect(control("Pause") ?? control("Play")).not.toBeNull();
    }
  });

  it("a live run's view, after the run, follows the choice too", async () => {
    setReducedMotion(false);
    setDesign({ controls: "right-after-speed" });
    fakeFrames();
    render(<LiveTheatre op={lastProveOp(good.events)} board={good.board} />);
    await waitFor(() => {
      if (!document.querySelector('fieldset[aria-label="Playback"]'))
        throw new Error("no controls");
    });
    expect(fieldset().dataset.hoodControls).toBe("right-after-speed");
    const stage = document.querySelector<HTMLElement>("[data-hood-stage-control]") as HTMLElement;
    expect(follows(speed(), stage)).toBe(true);
    expect(follows(stage, control("Restart") as HTMLElement)).toBe(true);
  });
});

describe("the chips", () => {
  it("rounded: a capsule, its corners half its height, with no mark at the left", async () => {
    await openLab();
    await choose(/Value chips/, "Rounded");
    await showChips();
    for (const c of chips()) {
      expect(isRounded(c)).toBe(true);
      expect(c.hasMark).toBe(false);
    }
  });

  it("flat: square corners, a mark at the left, and no outline", async () => {
    await openLab();
    await choose(/Value chips/, "Flat");
    await showChips();
    const all = chips();
    expect(all.length).toBeGreaterThan(0);
    for (const c of all) {
      expect(isFlat(c)).toBe(true);
      expect(c.rect.getAttribute("stroke-width")).toBeNull();
      expect(c.group.querySelector("path")?.getAttribute("stroke-width")).toBe("2");
    }
  });

  it("the choice applies to every stage with chips and goes back when changed back", async () => {
    await openLab();
    await choose(/Value chips/, "Flat");
    await showChips();
    expect(chips().every(isFlat)).toBe(true);
    await choose(/Value chips/, "Rounded");
    expect(chips().every(isRounded)).toBe(true);
  });

  it("a live run's view after the run draws the chips in the chosen style", async () => {
    for (const style of ["flat", "capsule"] as const) {
      cleanup();
      // The lab's page loads the drawings lazily, after `mountApp` has reset the modules: the
      // store and the view are taken fresh together, so they share one store.
      vi.resetModules();
      const store = await import("../../src/features/hood/design-compare.ts");
      const { default: Live } = await import("../../src/features/hood/LiveTheatre.tsx");
      store.resetDesignCache();
      store.setDesign({ chips: style });
      fakeFrames();
      render(<Live op={lastProveOp(good.events)} board={good.board} />);
      await waitFor(() => {
        if (!railButton("public-inputs")) throw new Error("not drawn yet");
      });
      await act(async () => {
        fireEvent.click(railButton("public-inputs") as HTMLElement);
      });
      const all = chips();
      expect(all.length, style).toBeGreaterThan(0);
      expect(
        all.map((c) => (isFlat(c) ? "flat" : isRounded(c) ? "capsule" : "other")),
        style,
      ).toEqual(all.map(() => style));
    }
  });
});

describe("the choices are kept in this browser and sent nowhere", () => {
  it("a choice is stored under its key, and survives a reload: the cache is forgotten and the page reads it", async () => {
    await openLab();
    await choose(/Playback controls/, "After speed");
    await choose(/Value chips/, "Flat");
    expect(JSON.parse(window.localStorage.getItem(DESIGN_STORAGE_KEY) ?? "null")).toEqual({
      controls: "right-after-speed",
      chips: "flat",
    });
    cleanup();
    resetDesignCache();
    await openLab();
    expect(fieldset().dataset.hoodControls).toBe("right-after-speed");
    await showChips();
    expect(chips().every(isFlat)).toBe(true);
  });

  it("choosing and drawing send no request", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("no request expected")));
    vi.stubGlobal("fetch", fetchSpy);
    const beacon = vi.fn(() => true);
    Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });
    const open = vi.spyOn(XMLHttpRequest.prototype, "open");
    await openLab();
    const baseline = fetchSpy.mock.calls.length;
    await choose(/Playback controls/, "Before speed");
    await choose(/Value chips/, "Flat");
    await showChips();
    expect(fetchSpy.mock.calls.length).toBe(baseline);
    expect(beacon).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("the panel offers the two choices and says they stay in this browser", async () => {
    await openLab();
    expect(panel()).not.toBeNull();
    expect(within(panel()).getAllByRole("radiogroup")).toHaveLength(2);
    expect(panel().textContent).toMatch(/sent nowhere/);
    expect(screen.getAllByRole("radio", { name: "Centred" })).toHaveLength(1);
  });
});
