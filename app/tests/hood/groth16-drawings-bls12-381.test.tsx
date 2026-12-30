/**
 * The Groth16 drawings over BLS12-381 (spec 8, "Under the hood", Groth16 bullets; 15.4; App row):
 * the proof's byte figures are 96, 192 and 96 bytes (384), or 48, 96 and 48 compressed (192); no
 * drawing names BN254; and the first on-chain stage plays its point checks before it folds the
 * public inputs. Positions are not asserted.
 */

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";
import { act, mountApp } from "../helpers/app.tsx";
import {
  advance,
  control,
  drawingText,
  fakeFrames,
  railButton,
  setReducedMotion,
  settle,
  shownStage,
  shownSvg,
  waitFor,
} from "./helpers.tsx";

vi.setConfig({ testTimeout: 60_000 });

const stage = (id: string) => groth16Track.stages.find((s) => s.id === id);
const VKX_MS = stage("public-inputs")?.labMs ?? 0;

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
  if (control("Pause")) {
    await act(async () => {
      fireEvent.click(control("Pause") as HTMLElement);
    });
  }
}

/** Steps to a stage with the run paused: it plays from its beginning, and is not yet settled. */
async function startAt(id: string): Promise<void> {
  await act(async () => {
    fireEvent.click(railButton(id) as HTMLElement);
  });
  expect(shownStage()).toBe(id);
}
const svg = () => shownSvg() as SVGElement;
const svgText = () => svg().textContent ?? "";
const svgTitle = () =>
  document.getElementById(svg().getAttribute("aria-labelledby")?.split(/\s+/)[0] ?? "")
    ?.textContent ?? "";

async function chooseVariation(name: string, id: string) {
  await act(async () => {
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: "Variation" })).getByRole("radio", { name }),
    );
  });
  // The new run replaces the old one: its first stage is the one playing from the start.
  await waitFor(async () => {
    if (control("Pause")) {
      await act(async () => {
        fireEvent.click(control("Pause") as HTMLElement);
      });
    }
    await startAt(id);
    const wallet = document.querySelector("[data-hood-summary]")?.textContent ?? "";
    if (name === "Copied proof" && !/wallet B/.test(wallet))
      throw new Error("the new run has not replaced the old one");
  });
}

/** The chips of the public inputs that are being folded now: filled with the tone, not the plain surface. */
const activeChips = () =>
  [...svg().querySelectorAll("g > rect")].filter((rect) => {
    const label = rect.parentElement?.querySelector("text")?.textContent ?? "";
    if (!/^\S+ = /.test(label)) return false;
    const cls = rect.getAttribute("class") ?? "";
    return !/fill-surface|danger/.test(cls);
  });
const card = () => svg().querySelector("[data-hood-point-checks]");
const NOTE = /A, B and C checked/i;
/** Whether the note that the points passed is drawn and not faded out: its own and its parents' opacity. */
function noteShown(): boolean {
  const text = [...svg().querySelectorAll("text")].find((t) => NOTE.test(t.textContent ?? ""));
  if (!text) return false;
  let opacity = 1;
  for (let el: Element | null = text; el && el !== svg(); el = el.parentElement)
    opacity *= Number(el.getAttribute("opacity") ?? 1);
  return opacity > 0.5;
}

describe("the proof drawing", () => {
  it("shows the bytes over BLS12-381: A 96, B 192 and C 96 bytes, 384 in all, and 192 compressed", async () => {
    await open();
    await startAt("proof");
    await settle();
    const labels = [...svg().querySelectorAll("text")].map((t) => t.textContent ?? "");
    for (const label of ["A · 96 B", "B · 192 B", "C · 96 B", "384 B", "192 B compressed"])
      expect(labels, label).toContain(label);
    // The compressed strips: 48, 96 and 48 bytes.
    expect(labels.filter((l) => l === "48 B")).toHaveLength(2);
    expect(labels.filter((l) => l === "96 B")).toHaveLength(1);
    expect(labels.filter((l) => /\b(64|128|256) B\b/.test(l))).toEqual([]);
    expect(svgText()).not.toMatch(/BN254/);
  });
});

describe("the drawings name no BN254", () => {
  it("every Groth16 stage's drawing text, title and description says nothing of BN254, and the polynomials stage still names the curve, in its hint", async () => {
    await open();
    for (const s of groth16Track.stages) {
      await startAt(s.id);
      await settle();
      expect(svgText(), s.id).not.toMatch(/BN254|bn128/i);
      expect(svgTitle(), s.id).not.toMatch(/BN254/);
    }
    await startAt("polynomials");
    await settle();
    // The drawn note carries the qualifier without the curve; the stage's hint, read in the text
    // equivalent, names BLS12-381.
    expect(svgText()).toMatch(/A real proof uses every constraint, with far larger numbers\./);
    expect(drawingText()?.desc).toMatch(/with the far larger numbers that BLS12-381 works in/);
  });
});

describe("the first on-chain stage's drawing", () => {
  it("is titled Point checks and vk_x", async () => {
    await open();
    await startAt("public-inputs");
    expect(svgTitle()).toBe("Point checks and vk_x");
  });

  for (const [variation, name] of [
    ["honest run", null],
    ["copied proof", "Copied proof"],
  ] as const) {
    it(`${variation}: the card of point checks comes first, with its rows and checks and no input being folded; at the end it is gone and the note says the points passed`, async () => {
      await open();
      if (name) await chooseVariation(name, "public-inputs");
      else await startAt("public-inputs");
      // Early in the stage: the card is on the plane.
      await advance(VKX_MS * 0.1);
      expect(shownStage()).toBe("public-inputs");
      expect(card()).not.toBeNull();
      const cardText = card()?.textContent ?? "";
      expect(cardText).toMatch(/checked first/i);
      for (const row of [/A · G1/, /B · G2/, /C · G1/]) expect(cardText).toMatch(row);
      expect(cardText.match(/curve/gi)?.length).toBe(3);
      expect(cardText.match(/subgroup/gi)?.length).toBe(3);
      expect(activeChips()).toHaveLength(0);
      expect(noteShown()).toBe(false);
      // Near the end of the card's time the six checks are all made, and still nothing is folding.
      await advance(VKX_MS * 0.19);
      expect(card()).not.toBeNull();
      expect(card()?.querySelectorAll("circle.stroke-success")).toHaveLength(6);
      expect(activeChips()).toHaveLength(0);
      // Then the card goes, the note appears, and the public inputs fold.
      await advance(VKX_MS * 0.1);
      expect(card()).toBeNull();
      expect(noteShown()).toBe(true);
      await advance(VKX_MS * 0.1);
      expect(activeChips().length).toBeGreaterThan(0);
      await settle();
      expect(card()).toBeNull();
      expect(noteShown()).toBe(true);
      expect(activeChips()).toHaveLength(0);
    });
  }

  it("the point checks come before the folding in the drawing too: no chip is folded while the card shows", async () => {
    await open();
    await startAt("public-inputs");
    for (let i = 0; i < 40; i++) {
      await advance(VKX_MS / 40);
      if (card()) expect(activeChips(), `step ${i}`).toHaveLength(0);
    }
  });
});
