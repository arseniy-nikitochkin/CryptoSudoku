/**
 * The bar and the keys in a live run (spec 8, "Under the hood", "In a live run", and "Proof lab"):
 * the bar shows from the start of the run, the controls replace its line when the run ends, every
 * shortcut needs focus in the view, and reduced motion shows every stage whole.
 *
 * Operations come from real runs on the simulation, cut at an exact event; the frame clock is
 * faked. The drawings' wording is not asserted.
 */

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import LiveTheatre from "../../src/features/hood/LiveTheatre.tsx";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";
import { act } from "../helpers/app.tsx";
import {
  advance,
  control,
  fakeFrames,
  lastProveOp,
  type ProofRun,
  proofRun,
  railButton,
  setReducedMotion,
  shownStage,
  shownStatus,
  stepStarted,
  through,
  waitFor,
} from "./helpers.tsx";

vi.setConfig({ testTimeout: 30_000 });

const ids = groth16Track.stages.map((s) => s.id);
const LINE = "Following the run. Step through it once it ends.";

let good: ProofRun;
beforeAll(async () => {
  good = await proofRun("groth16-arkworks");
}, 60_000);

beforeEach(() => {
  setReducedMotion(false);
  fakeFrames();
  // happy-dom has no Popover API, which a tooltip uses when its control takes focus.
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.showPopover ??= () => {};
  proto.hidePopover ??= () => {};
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  for (const el of document.querySelectorAll("[data-test-added]")) el.remove();
});

const lastAt = (events: ProofRun["events"]) => lastProveOp(events).lastAt;
const finished = () => render(<LiveTheatre op={lastProveOp(good.events)} board={good.board} />);
const midRun = () => {
  const events = through(good, stepStarted("prove"));
  fakeFrames({ date: lastAt(events) + 50 });
  return events;
};

async function ready() {
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("not drawn yet");
  });
}
/** Moves the frame clock in steps of a second: each step is its own React update, as real frames are. */
async function elapse(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 1_000) await advance(Math.min(1_000, left));
}
/**
 * The run ends: the full run replaces the cut one and the clock passes its last event. `waitFor`
 * reads `Date`, which a cut run's clock holds still, so the wait here is on the frame clock.
 */
async function endRun(view: ReturnType<typeof render>): Promise<void> {
  view.rerender(<LiveTheatre op={lastProveOp(good.events)} board={good.board} />);
  vi.setSystemTime(lastAt(good.events) + 10 * 60_000);
  for (let i = 0; i < 60 && !control("Previous stage"); i++) await advance(500);
  if (!control("Previous stage")) throw new Error("the controls have not arrived");
}
const bar = () => document.querySelector<HTMLElement>("[data-hood-bar]");
const section = () => document.querySelector<HTMLElement>("[data-hood-system]") as HTMLElement;
const stageControl = () => document.querySelector<HTMLButtonElement>("[data-hood-stage-control]");
const playing = () => control("Pause") !== null;
const click = async (el: Element | null) => {
  if (!el) throw new Error("no such control");
  await act(async () => {
    fireEvent.click(el);
  });
};
async function key(
  target: Element | Document,
  k: string,
  init: KeyboardEventInit = {},
): Promise<boolean> {
  let kept = true;
  await act(async () => {
    kept = fireEvent.keyDown(target, { key: k, ...init });
  });
  return kept;
}

describe("the bar of a live run", () => {
  it("shows from the start of the run with its line, before the stages, and holds no controls yet", async () => {
    const events = midRun();
    const { container } = render(<LiveTheatre op={lastProveOp(events)} board={good.board} />);
    await ready();
    const b = bar() as HTMLElement;
    expect(b).not.toBeNull();
    expect(b.textContent).toContain(LINE);
    expect(
      Boolean(
        b.compareDocumentPosition(container.querySelector("nav") as Node) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(stageControl()).toBeNull();
    for (const name of ["Play", "Pause", "Restart", "Previous stage", "Next stage"])
      expect(control(name), name).toBeNull();
    // The bar holds its row, so the stages do not move when the controls arrive.
    expect(b.className).toMatch(/min-h-/);
  });

  it("holds the waiting text of an inline proof, in the same bar, from the start", async () => {
    const sent = through(
      good,
      (e) =>
        e.type === "tx.sent" &&
        good.events.some(
          (x) => x.type === "tx.built" && x.txId === e.txId && x.label === "submit-proof",
        ),
    );
    fakeFrames({ date: lastAt(sent) + 120_000 });
    render(<LiveTheatre op={lastProveOp(sent)} board={good.board} />);
    await ready();
    expect(bar()?.querySelector("[data-hood-waiting]")).not.toBeNull();
    expect(bar()?.textContent).not.toContain(LINE);
    expect(stageControl()).toBeNull();
  });

  it("is replaced by the controls when the run ends, at the same place, and the line goes", async () => {
    const events = midRun();
    const view = render(<LiveTheatre op={lastProveOp(events)} board={good.board} />);
    await ready();
    const same = bar();
    expect(same?.textContent).toContain(LINE);
    await endRun(view);
    expect(bar()).toBe(same);
    expect(bar()?.textContent).not.toContain(LINE);
    expect(bar()?.contains(stageControl())).toBe(true);
    expect(bar()?.contains(control("Restart"))).toBe(true);
  });
});

describe("after the run: the bar and the stage control", () => {
  it("the bar holds the stage control, in the state of the stage, with the key R", async () => {
    finished();
    await ready();
    expect(stageControl()?.getAttribute("aria-keyshortcuts")).toBe("R");
    expect(stageControl()?.dataset.hoodStageControl).toBe("ended");
    expect(stageControl()?.getAttribute("aria-label")).toBe("Replay stage");
  });

  it("a step while paused plays the landed stage from its beginning to its end and stops; the stage control then replays it", async () => {
    finished();
    await ready();
    await click(control("Previous stage"));
    expect(shownStage()).toBe(ids[ids.length - 2]);
    expect(shownStatus()).toBe("active");
    expect(stageControl()?.dataset.hoodStageControl).toBe("moving");
    expect(playing()).toBe(false);
    await elapse(60_000);
    expect(shownStatus()).toBe("done");
    expect(stageControl()?.dataset.hoodStageControl).toBe("ended");
    await click(stageControl());
    expect(stageControl()?.dataset.hoodStageControl).toBe("moving");
    expect(shownStage()).toBe(ids[ids.length - 2]);
    await elapse(60_000);
    expect(shownStage()).toBe(ids[ids.length - 2]);
  });

  it("a jump while paused does the same, and play after the last stage restarts from the first", async () => {
    finished();
    await ready();
    await click(railButton("witness"));
    expect(shownStage()).toBe("witness");
    expect(stageControl()?.dataset.hoodStageControl).toBe("moving");
    await elapse(60_000);
    expect(shownStage()).toBe("witness");
    await click(control("Restart"));
    expect(shownStage()).toBe("statement");
    expect(playing()).toBe(true);
    await elapse(10 * 60_000);
    expect(shownStage()).toBe("verdict");
    await click(control("Play"));
    expect(shownStage()).toBe("statement");
  });
});

describe("the shortcuts in a live run need focus in the view", () => {
  it("with focus elsewhere, on the page or on a board outside the view, no key does anything", async () => {
    finished();
    await ready();
    const board = document.createElement("div");
    board.tabIndex = 0;
    board.dataset.testAdded = "";
    document.body.append(board);
    board.focus();
    for (const target of [document.body, board, document as Document])
      for (const k of [" ", "ArrowLeft", "ArrowRight", "Home", "r"]) {
        expect(await key(target, k), k).toBe(true);
      }
    expect(shownStage()).toBe("verdict");
    expect(playing()).toBe(false);
    expect(stageControl()?.dataset.hoodStageControl).toBe("ended");
  });

  it("with focus in the view, Space, the arrows, Home and R act, and the page keeps still", async () => {
    finished();
    await ready();
    section().focus();
    expect(await key(section(), "ArrowLeft")).toBe(false);
    expect(shownStage()).toBe(ids[ids.length - 2]);
    await elapse(60_000);
    expect(await key(section(), "ArrowRight")).toBe(false);
    expect(shownStage()).toBe("verdict");
    await elapse(60_000);
    expect(await key(section(), "r")).toBe(false);
    expect(stageControl()?.dataset.hoodStageControl).toBe("moving");
    expect(await key(section(), "Home")).toBe(false);
    expect(shownStage()).toBe("statement");
    expect(playing()).toBe(true);
    expect(await key(section(), " ")).toBe(false);
    expect(playing()).toBe(false);
    expect(await key(section(), " ")).toBe(false);
    expect(playing()).toBe(true);
  });

  it("with focus on a control in the bar, which is in the view, a key acts", async () => {
    finished();
    await ready();
    const restart = control("Restart") as HTMLElement;
    restart.focus();
    expect(await key(restart, "ArrowLeft")).toBe(false);
    expect(shownStage()).toBe(ids[ids.length - 2]);
    expect(await key(restart, "r")).toBe(false);
    expect(stageControl()?.dataset.hoodStageControl).toBe("paused");
  });

  it("none acts with a modifier held, during composition, in a text field, in a radio group or while a dialog is open", async () => {
    finished();
    await ready();
    section().focus();
    for (const mod of ["ctrlKey", "altKey", "metaKey", "shiftKey"] as const)
      for (const k of [" ", "ArrowLeft", "Home", "r"])
        expect(await key(section(), k, { [mod]: true }), `${mod} ${k}`).toBe(true);
    for (const k of [" ", "ArrowLeft", "Home", "r"])
      expect(await key(section(), k, { isComposing: true }), k).toBe(true);
    const input = document.createElement("input");
    input.dataset.testAdded = "";
    section().append(input);
    for (const k of [" ", "ArrowLeft", "Home", "r"]) expect(await key(input, k), k).toBe(true);
    const group = document.createElement("div");
    group.setAttribute("role", "radiogroup");
    const radio = document.createElement("div");
    radio.setAttribute("role", "radio");
    group.append(radio);
    group.dataset.testAdded = "";
    section().append(group);
    for (const k of ["ArrowLeft", "Home"]) expect(await key(radio, k), k).toBe(true);
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    dialog.dataset.testAdded = "";
    document.body.append(dialog);
    for (const k of [" ", "ArrowLeft", "Home", "r"]) expect(await key(section(), k), k).toBe(true);
    expect(shownStage()).toBe("verdict");
    expect(playing()).toBe(false);
    expect(stageControl()?.dataset.hoodStageControl).toBe("ended");
  });

  it("a repeat of Space, Home or R does nothing, and Space on a button is the button's", async () => {
    finished();
    await ready();
    section().focus();
    for (const k of [" ", "Home", "r"])
      expect(await key(section(), k, { repeat: true }), k).toBe(true);
    expect(shownStage()).toBe("verdict");
    expect(playing()).toBe(false);
    expect(await key(control("Previous stage") as HTMLElement, " ")).toBe(true);
    expect(playing()).toBe(false);
  });

  it("the arrow away from the ends does nothing: no back from the first stage, no forward from the last", async () => {
    finished();
    await ready();
    section().focus();
    expect(await key(section(), "ArrowRight")).toBe(true);
    expect(shownStage()).toBe("verdict");
    await click(railButton("statement"));
    await elapse(60_000);
    expect(await key(section(), "ArrowLeft")).toBe(true);
    expect(shownStage()).toBe("statement");
  });

  it("a pointerdown in the view outside a control focuses the view; the view is focusable but not a tab stop", async () => {
    finished();
    await ready();
    expect(section().tabIndex).toBe(-1);
    await act(async () => {
      fireEvent.pointerDown(document.querySelector("[data-hood-stage-view]") as HTMLElement);
    });
    expect(document.activeElement).toBe(section());
  });
});

describe("with reduced motion", () => {
  beforeEach(() => setReducedMotion(true));

  it("a finished run offers no stage control and no R, and each stage shows whole when stepped to", async () => {
    finished();
    await ready();
    expect(stageControl()).toBeNull();
    section().focus();
    expect(await key(section(), "r")).toBe(true);
    await click(control("Previous stage"));
    expect(shownStage()).toBe(ids[ids.length - 2]);
    expect(shownStatus()).toBe("done");
    expect(await key(section(), "ArrowLeft")).toBe(false);
    expect(shownStage()).toBe(ids[ids.length - 3]);
    expect(shownStatus()).toBe("done");
    await click(railButton("verdict"));
    expect(shownStatus()).toBe("done");
    expect(document.querySelector(".hood-out")).toBeNull();
  });

  it("the live bar still shows its line from the start, and the controls come at the end", async () => {
    const events = midRun();
    const view = render(<LiveTheatre op={lastProveOp(events)} board={good.board} />);
    await ready();
    expect(bar()?.textContent).toContain(LINE);
    await endRun(view);
    expect(stageControl()).toBeNull();
  });
});
