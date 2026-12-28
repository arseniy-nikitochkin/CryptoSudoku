/**
 * The Proof lab's bar of controls and its keys (spec 8, "Proof lab" and the reduced-motion
 * sentence; spec 9, App row): the bar sits at the top of the stages, the run plays or is paused,
 * a step or a jump starts the stage it lands on from its beginning, the stage control acts on
 * the current stage only, and each shortcut acts or does not act as the spec lists.
 *
 * Time is the fake frame clock, moved by hand. The drawings' wording is not asserted.
 */

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOLD_MS } from "../../src/features/hood/clock.ts";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";
import { act, mountApp } from "../helpers/app.tsx";
import {
  advance,
  control,
  fakeFrames,
  measureBar,
  railButton,
  setReducedMotion,
  shownStage,
  shownStatus,
  unmeasureBar,
  waitFor,
} from "./helpers.tsx";

vi.setConfig({ testTimeout: 30_000 });

const stages = groth16Track.stages;
const ids = stages.map((s) => s.id);
const N = ids.length;
const ms = (id: string) => stages.find((s) => s.id === id)?.labMs ?? 0;
/** The time the first stage takes, with its rest, at 1×. */
const FIRST = ms("statement") + HOLD_MS;

beforeEach(() => {
  setReducedMotion(false);
  fakeFrames();
});
afterEach(() => {
  unmeasureBar();
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  for (const el of document.querySelectorAll("[data-test-added]")) el.remove();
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
const bar = () => document.querySelector<HTMLElement>("[data-hood-bar]");
const stageControl = () =>
  document.querySelector<HTMLButtonElement>("[data-hood-stage-control]") as HTMLButtonElement;
/** "moving", "paused" or "ended". */
const stageState = () => stageControl()?.dataset.hoodStageControl;
const playing = () => control("Pause") !== null;
const drawing = () =>
  document.querySelector("[data-hood-stage-view] > div:not([aria-hidden=true])")?.innerHTML ?? "";
const section = () => document.querySelector<HTMLElement>("[data-hood-system]") as HTMLElement;

/** A key pressed on `target`; resolves to whether the page kept its usual action (not prevented). */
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

/** Runs the lab to the second stage, paused there with its drawing ended. */
async function pausedOnSecond() {
  await click(control("Pause"));
  await click(control("Next stage"));
  await advance(ms("witness") + 1_000);
}

describe("the bar of controls", () => {
  it("follows the theatre header and comes before the rail and the stages, and holds the stage control", async () => {
    await open();
    const b = bar() as HTMLElement;
    const header = section().querySelector("header") as HTMLElement;
    const rail = section().querySelector("nav") as HTMLElement;
    const view = document.querySelector("[data-hood-stage-view]") as HTMLElement;
    const follows = (a: Node, c: Node) =>
      Boolean(a.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(header, b)).toBe(true);
    expect(follows(b, rail)).toBe(true);
    expect(follows(b, view)).toBe(true);
    expect(b.contains(stageControl())).toBe(true);
    // Nothing sits between the header and the bar.
    expect(header.nextElementSibling).toBe(b);
    expect(b.contains(control("Pause"))).toBe(true);
    expect(b.contains(control("Restart"))).toBe(true);
  });

  it("the stage control is named Pause stage while a stage moves, and carries its state and the key R", async () => {
    await open();
    expect(stageControl().getAttribute("aria-label")).toBe("Pause stage");
    expect(stageControl().dataset.hoodStageControl).toBe("moving");
    expect(stageControl().getAttribute("aria-keyshortcuts")).toBe("R");
  });

  it("the run's control shows the run's state: Pause while it plays, Play once paused", async () => {
    await open();
    expect(control("Pause")?.getAttribute("aria-pressed")).toBe("true");
    expect(control("Play")).toBeNull();
    await click(control("Pause"));
    expect(control("Play")?.getAttribute("aria-pressed")).toBe("false");
    expect(control("Pause")).toBeNull();
  });
});

describe("pause and play", () => {
  it("pausing freezes the drawing, however long the time passes, and playing continues it", async () => {
    await open();
    await advance(ms("statement") / 2);
    expect(shownStage()).toBe("statement");
    await click(control("Pause"));
    const frozen = drawing();
    await advance(60_000);
    expect(shownStage()).toBe("statement");
    expect(drawing()).toBe(frozen);
    await click(control("Play"));
    await advance(ms("statement") / 4);
    expect(shownStage()).toBe("statement");
    expect(drawing()).not.toBe(frozen);
    await advance(FIRST);
    expect(shownStage()).not.toBe("statement");
  });

  it("play after the last stage has ended starts again from the first", async () => {
    await open();
    await advance(10 * 60_000);
    expect(shownStage()).toBe("verdict");
    expect(control("Play")).not.toBeNull();
    await click(control("Play"));
    expect(shownStage()).toBe("statement");
    expect(playing()).toBe(true);
  });

  it("restart plays from the first stage even when paused", async () => {
    await open();
    await pausedOnSecond();
    expect(shownStage()).toBe("witness");
    await click(control("Restart"));
    expect(shownStage()).toBe("statement");
    expect(playing()).toBe(true);
    await advance(FIRST + 100);
    expect(shownStage()).toBe("witness");
  });
});

describe("a step or a jump", () => {
  it("while paused starts the landed stage from its beginning, plays its drawing to the end, and stops", async () => {
    await open();
    await click(control("Pause"));
    await click(control("Next stage"));
    expect(shownStage()).toBe("witness");
    expect(shownStatus()).toBe("active");
    expect(stageState()).toBe("moving");
    expect(control("Play")).not.toBeNull();
    const start = drawing();
    await advance(ms("witness") / 2);
    expect(drawing()).not.toBe(start);
    expect(shownStage()).toBe("witness");
    await advance(ms("witness"));
    expect(shownStage()).toBe("witness");
    expect(shownStatus()).toBe("done");
    expect(stageState()).toBe("ended");
    expect(control("Play")).not.toBeNull();
    await advance(60_000);
    expect(shownStage()).toBe("witness");
  });

  it("while paused, a step back plays the landed stage from its beginning to its end, and a jump loops it", async () => {
    await open();
    await pausedOnSecond();
    await click(control("Previous stage"));
    expect(shownStage()).toBe("statement");
    expect(shownStatus()).toBe("active");
    expect(stageState()).toBe("moving");
    await advance(ms("statement") + 500);
    expect(shownStatus()).toBe("done");
    expect(stageState()).toBe("ended");
    // A jump loops the stage rather than stopping it at its end (spec 8); see lab-loop.test.tsx.
    await click(railButton("pairing"));
    expect(shownStage()).toBe("pairing");
    expect(shownStatus()).toBe("active");
    expect(stageState()).toBe("moving");
    expect(playing()).toBe(false);
    await advance(ms("pairing") + 500);
    expect(stageState()).toBe("moving");
    expect(shownStage()).toBe("pairing");
  });

  it("while playing, a step goes on from the landed stage to the next ones, and a jump pauses the run", async () => {
    await open();
    await click(control("Next stage"));
    expect(playing()).toBe(true);
    expect(shownStage()).toBe("witness");
    expect(shownStatus()).toBe("active");
    await advance(ms("witness") + HOLD_MS + 100);
    expect(shownStage()).toBe(ids[2]);
    await click(railButton(ids[5] as string));
    expect(playing()).toBe(false);
    expect(shownStage()).toBe(ids[5]);
    await advance((ms(ids[5] as string) + HOLD_MS) * 2 + 100);
    expect(shownStage()).toBe(ids[5]);
  });

  it("there is no back from the first stage and no forward from the last", async () => {
    await open();
    await click(control("Pause"));
    expect(control("Previous stage")?.getAttribute("aria-disabled")).toBe("true");
    await click(control("Previous stage"));
    expect(shownStage()).toBe("statement");
    expect(await key(document.body, "ArrowLeft")).toBe(true);
    expect(shownStage()).toBe("statement");
    await click(railButton("verdict"));
    await advance(ms("verdict") + 500);
    // The jump loops the stage: stop it in its rest, whole.
    await click(stageControl());
    expect(control("Next stage")?.getAttribute("aria-disabled")).toBe("true");
    await click(control("Next stage"));
    expect(shownStage()).toBe("verdict");
    expect(await key(document.body, "ArrowRight")).toBe(true);
    expect(shownStage()).toBe("verdict");
    expect(stageState()).toBe("ended");
  });
});

describe("the stage control", () => {
  it("while the run plays, pauses the run and stops the drawing where it is, on the same stage", async () => {
    await open();
    await advance(ms("statement") / 2);
    await click(stageControl());
    expect(shownStage()).toBe("statement");
    expect(playing()).toBe(false);
    expect(stageState()).toBe("paused");
    expect(stageControl().getAttribute("aria-label")).toBe("Play stage");
    const frozen = drawing();
    await advance(60_000);
    expect(drawing()).toBe(frozen);
    expect(shownStage()).toBe("statement");
  });

  it("while paused, stops a moving drawing, continues a stopped one to its end, and replays an ended one from its beginning", async () => {
    await open();
    await click(control("Pause"));
    await click(control("Next stage"));
    await advance(ms("witness") / 3);
    expect(stageState()).toBe("moving");
    await click(stageControl());
    expect(stageState()).toBe("paused");
    expect(shownStage()).toBe("witness");
    const stopped = drawing();
    await advance(60_000);
    expect(drawing()).toBe(stopped);
    await click(stageControl());
    expect(stageState()).toBe("moving");
    expect(playing()).toBe(false);
    await advance(ms("witness"));
    expect(stageState()).toBe("ended");
    expect(stageControl().getAttribute("aria-label")).toBe("Replay stage");
    const ended = drawing();
    await click(stageControl());
    expect(stageState()).toBe("moving");
    expect(shownStage()).toBe("witness");
    expect(drawing()).not.toBe(ended);
    expect(shownStatus()).toBe("active");
    await advance(ms("witness") + 500);
    expect(stageState()).toBe("ended");
    expect(shownStage()).toBe("witness");
    expect(playing()).toBe(false);
  });

  it("never moves to another stage, whatever the number of presses and the time that passes", async () => {
    await open();
    await click(control("Pause"));
    await click(railButton("constraints"));
    await advance(ms("constraints") + 500);
    for (let i = 0; i < 6; i++) {
      await click(stageControl());
      await advance(ms("constraints") * 2 + HOLD_MS * 2);
      expect(shownStage()).toBe("constraints");
    }
  });
});

describe("the shortcuts", () => {
  it("Space plays or pauses the run, wherever the focus is, and does not scroll", async () => {
    await open();
    expect(await key(document.body, " ")).toBe(false);
    expect(playing()).toBe(false);
    expect(await key(document.body, " ")).toBe(false);
    expect(playing()).toBe(true);
  });

  it("the arrows step one stage, wherever the focus is, and Home restarts, and none of them scrolls", async () => {
    await open();
    await click(control("Pause"));
    expect(await key(document.body, "ArrowRight")).toBe(false);
    expect(shownStage()).toBe("witness");
    await advance(ms("witness") + 500);
    expect(await key(document.body, "ArrowRight")).toBe(false);
    expect(shownStage()).toBe(ids[2]);
    expect(await key(document.body, "ArrowLeft")).toBe(false);
    expect(shownStage()).toBe("witness");
    expect(await key(document.body, "Home")).toBe(false);
    expect(shownStage()).toBe("statement");
    expect(playing()).toBe(true);
  });

  it("R acts only with focus inside the view; page-wide it does nothing", async () => {
    await open();
    await key(document.body, "r");
    expect(playing()).toBe(true);
    await key(document, "r");
    expect(playing()).toBe(true);
    section().focus();
    expect(document.activeElement).toBe(section());
    expect(await key(section(), "r")).toBe(false);
    expect(playing()).toBe(false);
    expect(stageState()).toBe("paused");
    await key(section(), "R");
    expect(stageState()).toBe("moving");
  });

  it("R is also matched by its physical key, on a layout whose character differs", async () => {
    await open();
    await key(section(), "к", { code: "KeyR" });
    expect(stageState()).toBe("paused");
    expect(playing()).toBe(false);
  });

  it("a pointerdown in the view, outside a control, puts focus on the view; on a control it does not", async () => {
    await open();
    expect(section().tabIndex).toBe(-1);
    const drawingEl = document.querySelector("[data-hood-stage-view]") as HTMLElement;
    await act(async () => {
      fireEvent.pointerDown(drawingEl);
    });
    expect(document.activeElement).toBe(section());
    (document.activeElement as HTMLElement).blur();
    await act(async () => {
      fireEvent.pointerDown(control("Restart") as HTMLElement);
    });
    expect(document.activeElement).not.toBe(section());
  });

  describe("does not act", () => {
    for (const mod of ["ctrlKey", "altKey", "metaKey", "shiftKey"] as const) {
      it(`when ${mod.replace("Key", "")} is held`, async () => {
        await open();
        for (const k of [" ", "ArrowRight", "ArrowLeft", "Home"])
          expect(await key(document.body, k, { [mod]: true }), k).toBe(true);
        section().focus();
        expect(await key(section(), "r", { [mod]: true })).toBe(true);
        expect(playing()).toBe(true);
        expect(shownStage()).toBe("statement");
        expect(stageState()).toBe("moving");
      });
    }

    it("during composition", async () => {
      await open();
      for (const k of [" ", "ArrowRight", "Home"])
        expect(await key(document.body, k, { isComposing: true }), k).toBe(true);
      section().focus();
      await key(section(), "r", { isComposing: true });
      expect(playing()).toBe(true);
      expect(shownStage()).toBe("statement");
      expect(stageState()).toBe("moving");
    });

    it("on a repeat of Space, Home or R, while the first press did act", async () => {
      await open();
      await key(document.body, " ");
      expect(playing()).toBe(false);
      await key(document.body, " ", { repeat: true });
      expect(playing()).toBe(false);
      await key(document.body, "ArrowRight");
      await advance(ms("witness") + 500);
      await key(document.body, "Home");
      expect(shownStage()).toBe("statement");
      await click(control("Pause"));
      await advance(ms("statement") + 500);
      await key(document.body, "ArrowRight");
      expect(shownStage()).toBe("witness");
      await key(document.body, "Home", { repeat: true });
      expect(shownStage()).toBe("witness");
      section().focus();
      await key(section(), "r", { repeat: true });
      expect(stageState()).toBe("moving");
      await key(section(), "r");
      expect(stageState()).toBe("paused");
      await key(section(), "r", { repeat: true });
      expect(stageState()).toBe("paused");
    });

    it("with focus in a text field", async () => {
      await open();
      const input = document.createElement("input");
      input.type = "text";
      input.dataset.testAdded = "";
      section().append(input);
      input.focus();
      for (const k of [" ", "ArrowRight", "ArrowLeft", "Home", "r"])
        expect(await key(input, k), k).toBe(true);
      expect(playing()).toBe(true);
      expect(shownStage()).toBe("statement");
      expect(stageState()).toBe("moving");
    });

    it("with focus in a radio, which is an input: Space and R do nothing", async () => {
      await open();
      const radio = within(screen.getByRole("radiogroup", { name: "Variation" })).getAllByRole(
        "radio",
      )[0] as HTMLElement;
      expect(radio.tagName).toBe("INPUT");
      await key(radio, " ");
      await key(radio, "r");
      expect(playing()).toBe(true);
      expect(stageState()).toBe("moving");
    });

    it("for the arrows and Home in a radio group, which move their own choice", async () => {
      await open();
      await click(control("Pause"));
      const radio = within(screen.getByRole("radiogroup", { name: "Variation" })).getAllByRole(
        "radio",
      )[0] as HTMLElement;
      for (const k of ["ArrowRight", "ArrowLeft", "Home"])
        expect(await key(radio, k), k).toBe(true);
      expect(shownStage()).toBe("statement");
      expect(playing()).toBe(false);
    });

    it("for Space on a button or a link, which Space presses itself", async () => {
      await open();
      const next = control("Next stage") as HTMLElement;
      expect(await key(next, " ")).toBe(true);
      expect(playing()).toBe(true);
      const link = document.createElement("a");
      link.href = "/lab";
      link.dataset.testAdded = "";
      document.body.append(link);
      expect(await key(link, " ")).toBe(true);
      expect(playing()).toBe(true);
    });

    it("while a dialog is open", async () => {
      await open();
      const dialog = document.createElement("dialog");
      dialog.setAttribute("open", "");
      dialog.dataset.testAdded = "";
      document.body.append(dialog);
      for (const k of [" ", "ArrowRight", "Home"])
        expect(await key(document.body, k), k).toBe(true);
      section().focus();
      await key(section(), "r");
      expect(playing()).toBe(true);
      expect(shownStage()).toBe("statement");
      expect(stageState()).toBe("moving");
      dialog.remove();
      expect(await key(document.body, " ")).toBe(false);
      expect(playing()).toBe(false);
    });
  });
});

describe("tooltips and the names of the keys", () => {
  const tip = (button: HTMLElement | null) => {
    const id = button?.getAttribute("aria-describedby");
    return (id ? document.getElementById(id) : null)?.textContent ?? "";
  };

  it("each control names its key for assistive technology", async () => {
    await open();
    expect(control("Pause")?.getAttribute("aria-keyshortcuts")).toBe("Space");
    expect(control("Previous stage")?.getAttribute("aria-keyshortcuts")).toBe("ArrowLeft");
    expect(control("Next stage")?.getAttribute("aria-keyshortcuts")).toBe("ArrowRight");
    expect(control("Restart")?.getAttribute("aria-keyshortcuts")).toBe("Home");
    expect(stageControl().getAttribute("aria-keyshortcuts")).toBe("R");
    await click(control("Pause"));
    expect(control("Play")?.getAttribute("aria-keyshortcuts")).toBe("Space");
  });

  it("each control's tooltip shows its name and its key", async () => {
    await open();
    expect(tip(control("Pause"))).toMatch(/Pause/);
    expect(tip(control("Pause"))).toMatch(/Space/);
    expect(tip(control("Previous stage"))).toMatch(/Previous stage/);
    expect(tip(control("Previous stage"))).toContain("←");
    expect(tip(control("Next stage"))).toMatch(/Next stage/);
    expect(tip(control("Next stage"))).toContain("→");
    expect(tip(control("Restart"))).toMatch(/Restart/);
    expect(tip(control("Restart"))).toContain("Home");
    expect(tip(stageControl())).toMatch(/Pause stage/);
    expect(tip(stageControl()).endsWith("R")).toBe(true);
    await click(control("Pause"));
    expect(tip(control("Play"))).toMatch(/Play/);
    expect(tip(control("Play"))).toMatch(/Space/);
  });
});

describe("the speeds", () => {
  it("are ¼×, ½×, 1× and 2×, as one radio group when the bar is wide", async () => {
    measureBar(700);
    await open();
    const group = screen.getByRole("radiogroup", { name: "Speed" });
    const radios = within(group).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.value)).toEqual(["0.25", "0.5", "1", "2"]);
    expect(radios.filter((r) => r.checked).map((r) => r.value)).toEqual(["1"]);
  });

  it("¼× makes a stage take four times as long", async () => {
    measureBar(700);
    await open();
    await click(
      within(screen.getByRole("radiogroup", { name: "Speed" })).getByRole("radio", { name: "¼×" }),
    );
    await advance(FIRST * 4 - 300);
    expect(shownStage()).toBe("statement");
    await advance(600);
    expect(shownStage()).toBe("witness");
  });

  // Spec 8, "Proof lab": where the four speeds do not fit on one row, the speed control is one
  // button that names the current speed and the next; each press moves to the next speed, and from
  // 2× back to ¼×. In this form it is a button for the shortcut rules.
  it("a narrow bar offers one button that names the speed and the next, and cycles ¼×, ½×, 1×, 2× and back to ¼×", async () => {
    await open();
    expect(screen.queryByRole("radiogroup", { name: "Speed" })).toBeNull();
    const names: string[] = [];
    for (let i = 0; i < 5; i++) {
      const b = bar()?.querySelector<HTMLButtonElement>('button[aria-label^="Speed "]');
      names.push(b?.getAttribute("aria-label") ?? "");
      await click(b ?? null);
    }
    expect(names).toEqual([
      "Speed 1×, change to 2×",
      "Speed 2×, change to ¼×",
      "Speed ¼×, change to ½×",
      "Speed ½×, change to 1×",
      "Speed 1×, change to 2×",
    ]);
  });

  it("on the narrow speed button Space is the button's, not the run's, while the arrows still step stages", async () => {
    await open();
    const speed = bar()?.querySelector<HTMLButtonElement>('button[aria-label^="Speed "]');
    expect(speed).not.toBeNull();
    (speed as HTMLElement).focus();
    expect(await key(speed as HTMLElement, " ")).toBe(true);
    expect(playing()).toBe(true);
    expect(await key(speed as HTMLElement, "ArrowRight")).toBe(false);
    expect(shownStage()).toBe("witness");
    expect(await key(speed as HTMLElement, "ArrowLeft")).toBe(false);
    expect(shownStage()).toBe("statement");
  });

  it("changing the speed keeps the place in the stage", async () => {
    measureBar(700);
    await open();
    await advance(ms("statement") / 2);
    const before = drawing();
    await click(
      within(screen.getByRole("radiogroup", { name: "Speed" })).getByRole("radio", { name: "2×" }),
    );
    expect(shownStage()).toBe("statement");
    expect(drawing()).toBe(before);
  });
});

describe("with reduced motion", () => {
  beforeEach(() => setReducedMotion(true));

  it("offers no stage control and no R, and the stages show whole", async () => {
    await open();
    expect(document.querySelector("[data-hood-stage-control]")).toBeNull();
    expect(bar()?.querySelector('[aria-keyshortcuts="R"]')).toBeNull();
    expect(shownStatus()).toBe("done");
    section().focus();
    const before = drawing();
    await key(section(), "r");
    expect(drawing()).toBe(before);
    expect(playing()).toBe(false);
  });

  it("a step or a jump shows the landed stage whole at once, and stepping still works with buttons and keys", async () => {
    await open();
    await click(control("Next stage"));
    expect(shownStage()).toBe("witness");
    expect(shownStatus()).toBe("done");
    await key(document.body, "ArrowRight");
    expect(shownStage()).toBe(ids[2]);
    expect(shownStatus()).toBe("done");
    await key(document.body, "ArrowLeft");
    expect(shownStage()).toBe("witness");
    await click(railButton("verdict"));
    expect(shownStage()).toBe("verdict");
    expect(shownStatus()).toBe("done");
    expect(document.querySelector(".hood-out")).toBeNull();
  });

  it("the bar still holds the run's controls", async () => {
    await open();
    for (const name of ["Restart", "Previous stage", "Play", "Next stage"])
      expect(control(name), name).not.toBeNull();
    expect(ids).toHaveLength(N);
  });
});
