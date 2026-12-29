/**
 * Hints in a live run's drawings (spec 8, "Under the hood", "In a live run"): after the run, a stage
 * stepped to responds to the pointer as in the lab, and its hint is hidden from screen readers. And
 * Groth16's G1 is labelled with the curve it is drawn on, y² = x³ + 4 (BLS12-381, spec 15.4).
 */

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import LiveTheatre from "../../src/features/hood/LiveTheatre.tsx";
import { act, mountApp } from "../helpers/app.tsx";
import {
  advance,
  control,
  drawingText,
  fakeFrames,
  lastProveOp,
  type ProofRun,
  proofRun,
  railButton,
  setReducedMotion,
  shownSvg,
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
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.showPopover ??= () => {};
  proto.hidePopover ??= () => {};
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

it("after a live run, a stage's parts respond to the pointer, and the hint is aria-hidden", async () => {
  render(<LiveTheatre op={lastProveOp(good.events)} board={good.board} />);
  vi.setSystemTime(lastProveOp(good.events).lastAt + 10 * 60_000);
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("not drawn yet");
  });
  for (let i = 0; i < 60 && !control("Previous stage"); i++) await advance(500);
  await act(async () => {
    fireEvent.click(railButton("witness") as HTMLElement);
  });
  const parts = [...(shownSvg() as SVGElement).querySelectorAll<SVGElement>("[data-hint]")];
  expect(parts.length).toBeGreaterThan(0);
  await act(async () => {
    fireEvent.pointerOver(parts[0] as SVGElement, { pointerType: "mouse", bubbles: true });
  });
  const tip = document.querySelector<HTMLElement>("[data-hood-hint]");
  expect(tip?.getAttribute("aria-hidden")).toBe("true");
  expect(drawingText()?.desc).toContain(
    `${tip?.children[0]?.textContent}: ${tip?.children[1]?.textContent}`,
  );
});

it("the proof's G1 is labelled y² = x³ + 4, the curve the drawing is on, never BN254's", async () => {
  await mountApp("/lab?system=groth16");
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
  });
  await act(async () => {
    fireEvent.click(railButton("proof") as HTMLElement);
  });
  const text = (shownSvg() as SVGElement).textContent ?? "";
  expect(text).toContain("G1");
  expect(text).toContain("y² = x³ + 4");
  expect(text).not.toContain("x³ + 3");
  expect(text).not.toMatch(/BN254/);
});
