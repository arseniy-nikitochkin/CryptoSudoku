/**
 * The design the developer kept (spec 8, "Proof lab"): in the bar the playback controls (restart, the
 * steps, play and pause, and the stage control) are centred, with the view's name at their left and the
, and value chips are rounded. There is no comparison panel and no
 * stored choice. The shortcuts leave the arrows, Home and Space to a radio group such as the speed, the
 * proof system or the variation.
 */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import LiveTheatre from "../../src/features/hood/LiveTheatre.tsx";
import { act, mountApp } from "../helpers/app.tsx";
import {
  advance,
  control,
  fakeFrames,
  lastProveOp,
  measureBar,
  type ProofRun,
  proofRun,
  railButton,
  setReducedMotion,
  shownStage,
  unmeasureBar,
  waitFor,
} from "./helpers.tsx";

vi.setConfig({ testTimeout: 60_000 });

let good: ProofRun;
beforeAll(async () => {
  good = await proofRun("groth16-arkworks");
}, 60_000);

beforeEach(() => {
  setReducedMotion(false);
  fakeFrames();
  // happy-dom measures every figure as 0 px wide: with nothing to measure the drawings draw at full size.
  vi.stubGlobal("ResizeObserver", undefined);
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.showPopover ??= () => {};
  proto.hidePopover ??= () => {};
  window.localStorage.clear();
});
afterEach(() => {
  unmeasureBar();
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

async function openLab(): Promise<void> {
  await mountApp("/lab?system=groth16");
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
  });
}
async function openLive(): Promise<void> {
  render(<LiveTheatre op={lastProveOp(good.events)} board={good.board} />);
  vi.setSystemTime(lastProveOp(good.events).lastAt + 10 * 60_000);
  for (let i = 0; i < 60 && !document.querySelector('fieldset[aria-label="Playback"]'); i++)
    await advance(500);
  if (!document.querySelector('fieldset[aria-label="Playback"]'))
    throw new Error("the controls have not arrived");
}
const fieldset = () =>
  document.querySelector<HTMLElement>('fieldset[aria-label="Playback"]') as HTMLElement;
const follows = (a: Node, b: Node) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const stageControl = () =>
  document.querySelector<HTMLElement>("[data-hood-stage-control]") as HTMLElement;
const speed = (root: ParentNode) =>
  (root.querySelector('button[aria-label^="Speed "]') ??
    root.querySelector('[role="radiogroup"][aria-label="Speed"]')) as HTMLElement;

/** The bar's three cells, in DOM order: the view's name, the transport, the speed control. */
function expectKeptDesign(): void {
  const cells = [...fieldset().children] as HTMLElement[];
  expect(cells).toHaveLength(3);
  const [lead, transport, speedCell] = cells as [HTMLElement, HTMLElement, HTMLElement];
  expect(lead.querySelector("[data-hood-bar-name]")).not.toBeNull();
  expect(speed(speedCell)).not.toBeNull();
  // The transport: restart, previous, play or pause, next, then the stage control.
  const order = [
    control("Restart"),
    control("Previous stage"),
    control("Pause") ?? control("Play"),
    control("Next stage"),
    stageControl(),
  ] as HTMLElement[];
  for (const el of order) expect(transport.contains(el)).toBe(true);
  for (let i = 0; i + 1 < order.length; i++)
    expect(follows(order[i] as Node, order[i + 1] as Node), `control ${i}`).toBe(true);
  expect(speed(transport)).toBeNull();
  expect(transport.contains(lead)).toBe(false);
  expect(follows(lead, transport)).toBe(true);
  expect(follows(transport, speedCell)).toBe(true);
  expect(fieldset().hasAttribute("data-hood-controls")).toBe(false);
}

describe("the bar", () => {
  it("puts the view's name, the playback controls and the speed control in that DOM order in the lab", async () => {
    await openLab();
    expectKeptDesign();
  });

  it("does the same in a live run's view after the run", async () => {
    await openLive();
    expectKeptDesign();
  });

  it("with reduced motion the stage control is not offered, and the transport ends at the next step", async () => {
    setReducedMotion(true);
    await openLab();
    expect(document.querySelector("[data-hood-stage-control]")).toBeNull();
    const [, transport] = [...fieldset().children] as HTMLElement[];
    expect(transport?.contains(control("Next stage"))).toBe(true);
  });
});

describe("no comparison", () => {
  it("the lab offers no comparison panel and no choice of placement or chips", async () => {
    await openLab();
    expect(document.querySelector("[data-design-compare]")).toBeNull();
    for (const name of [/Playback controls/, /Value chips/])
      expect(screen.queryByRole("radiogroup", { name })).toBeNull();
    for (const label of ["Centred", "Before speed", "After speed", "Rounded", "Flat"])
      expect(screen.queryByRole("radio", { name: label })).toBeNull();
  });
});

/** The value chips of the shown drawing: each a text "x = v" in a group with the box drawn behind it. */
function chips() {
  const svg = document.querySelector("[data-hood-stage-view] svg[role=img]") as SVGElement;
  return [...svg.querySelectorAll("text")]
    .filter((t) => /^\S+ = /.test(t.textContent ?? ""))
    .flatMap((t) => {
      const group = t.parentElement as Element;
      const rect = group.querySelector("rect");
      return rect ? [{ group, rect }] : [];
    });
}

describe("value chips", () => {
  async function expectCapsules() {
    await act(async () => {
      fireEvent.click(railButton("public-inputs") as HTMLElement);
    });
    await waitFor(() => {
      if (chips().length === 0) throw new Error("no chips drawn");
    });
    for (const c of chips()) {
      const h = Number(c.rect.getAttribute("height"));
      expect(h).toBeGreaterThan(0);
      expect(Math.abs(Number(c.rect.getAttribute("rx")) - h / 2)).toBeLessThan(0.1);
      // Rounded, not flat: no mark at the left.
      expect(c.group.querySelector("path")).toBeNull();
    }
  }

  it("are rounded in the lab: corners half the height", async () => {
    setReducedMotion(true);
    await openLab();
    await expectCapsules();
  });

  it("are rounded in a live run's view after the run", async () => {
    setReducedMotion(true);
    await openLive();
    await expectCapsules();
  });
});

describe("the shortcuts leave a radio group its own keys", () => {
  const key = async (el: Element, k: string): Promise<boolean> => {
    let kept = true;
    await act(async () => {
      kept = fireEvent.keyDown(el, { key: k });
    });
    return kept;
  };

  it.each(["Speed", "Proof system", "Variation"])(
    "with focus on the %s choice, Space, the arrows and Home neither act on the run nor are cancelled",
    async (group) => {
      measureBar(800);
      await openLab();
      const radio = within(screen.getByRole("radiogroup", { name: group })).getAllByRole(
        "radio",
      )[0] as HTMLElement;
      expect(radio.tagName).toBe("INPUT");
      radio.focus();
      const stage = shownStage();
      const playing = control("Pause") !== null;
      for (const k of [" ", "ArrowRight", "ArrowLeft", "Home"])
        expect(await key(radio, k), `${group} ${k}`).toBe(true);
      expect(shownStage()).toBe(stage);
      expect(control("Pause") !== null).toBe(playing);
    },
  );

  it("a radio group that is not made of native inputs keeps the arrows, Home and Space too", async () => {
    await openLab();
    const group = document.createElement("div");
    group.setAttribute("role", "radiogroup");
    group.dataset.testAdded = "";
    const radio = document.createElement("div");
    radio.setAttribute("role", "radio");
    radio.tabIndex = 0;
    group.append(radio);
    document.body.append(group);
    const stage = shownStage();
    const playing = control("Pause") !== null;
    for (const k of [" ", "ArrowRight", "ArrowLeft", "Home"])
      expect(await key(radio, k), k).toBe(true);
    expect(shownStage()).toBe(stage);
    expect(control("Pause") !== null).toBe(playing);
    group.remove();
  });

  it("and the same keys act on the run from the document", async () => {
    measureBar(800);
    await openLab();
    const stage = shownStage();
    await key(document.body, "ArrowRight");
    expect(shownStage()).not.toBe(stage);
  });
});
