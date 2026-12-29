/**
 * Groth16 over BLS12-381 in the Under the hood show (spec 8, "Under the hood", Groth16 bullets and
 * the App test row; 15.4, "The curve."; 15.5): the first on-chain stage begins with the check that
 * the proof's three points are on their curves and in their subgroups, the figures are 15.4's, and
 * no note mentions gnark's commitment extension or Sunspot.
 */

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";
import { act, mountApp } from "../helpers/app.tsx";
import {
  control,
  drawingText,
  fakeFrames,
  honestyTexts,
  railButton,
  setReducedMotion,
  shownStage,
  waitFor,
} from "./helpers.tsx";

vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  setReducedMotion(true);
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
}
async function at(id: string) {
  await act(async () => {
    fireEvent.click(railButton(id) as HTMLElement);
  });
  expect(shownStage()).toBe(id);
}
const summary = () => document.querySelector("[data-hood-summary]")?.textContent ?? "";
const column = () => document.querySelector("[data-hood-summary]")?.parentElement;
const notes = () =>
  [...(column()?.querySelectorAll(":scope > ul:not([aria-label]) > li") ?? [])].map(
    (li) => li.textContent ?? "",
  );
const facts = () =>
  [...(column()?.querySelectorAll("dl > div") ?? [])].map((d) => [
    d.querySelector("dt")?.textContent ?? "",
    d.querySelector("dd")?.textContent ?? "",
  ]);
/** The point check (subgroups, curves) is named before the folding of the public inputs, in the words and in the text equivalent. */
function expectCheckBeforeFolding() {
  for (const [what, text] of [
    ["summary", summary()],
    ["text equivalent", drawingText()?.desc ?? ""],
  ] as const) {
    const subgroup = text.search(/subgroup/);
    const curve = text.search(/curve/);
    const fold = text.search(/public inputs/);
    expect(subgroup, what).toBeGreaterThanOrEqual(0);
    expect(curve, what).toBeGreaterThanOrEqual(0);
    expect(fold, what).toBeGreaterThanOrEqual(0);
    expect(Math.max(subgroup, curve), what).toBeLessThan(fold);
    expect(text.slice(0, fold), what).toMatch(/A, B and C|three points|A and C/);
  }
}
const title = () => document.querySelector("[data-hood-title]")?.textContent ?? "";

describe("the first on-chain stage begins with the point checks", () => {
  it("is titled for the point checks and vk_x, keeps its place after the delivery, and is the first verifier stage", async () => {
    await open();
    const ids = groth16Track.stages.map((s) => s.id);
    const sides = groth16Track.stages.map((s) => s.side);
    const first = ids.indexOf("public-inputs");
    expect(sides[first]).toBe("verifier");
    expect(sides.indexOf("verifier")).toBe(first);
    expect(ids[first + 1]).toBe("pairing");
    await at("public-inputs");
    expect(title()).toMatch(/point checks/i);
    expect(title()).toMatch(/vk_x/);
  });

  it("its plain-words line and its text equivalent name the point check before the folding of the public inputs, honest run", async () => {
    await open();
    await at("public-inputs");
    expectCheckBeforeFolding();
  });

  it("the same holds in the copied-proof variation", async () => {
    await open();
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("radiogroup", { name: "Variation" })).getByRole("radio", {
          name: "Copied proof",
        }),
      );
    });
    // The new run replaces the old one once its data is ready: it is the one that fails at the pairing.
    await waitFor(async () => {
      await act(async () => {
        fireEvent.click(railButton("pairing") as HTMLElement);
      });
      if (
        document.querySelector("[data-hood-stage-view]")?.getAttribute("data-status") !== "failed"
      )
        throw new Error("the copied-proof run has not replaced the one before");
    });
    await at("public-inputs");
    expectCheckBeforeFolding();
    expect(summary()).toMatch(/wallet B/);
  });

  it("lists the points checked among its facts, first", async () => {
    await open();
    await at("public-inputs");
    const [firstFact] = facts();
    expect(firstFact?.[0]).toMatch(/points checked/i);
    expect(firstFact?.[1]).toBe("A, B and C");
  });
});

describe("the figures of 15.4", () => {
  it("the proof is three points over BLS12-381: 192 bytes compressed, 384 not", async () => {
    await open();
    await at("proof");
    const all = `${summary()} ${drawingText()?.desc ?? ""}`;
    expect(all).toMatch(/BLS12-381/);
    expect(all).not.toMatch(/BN254/);
    expect(drawingText()?.desc).toMatch(/A 96, B 192 and C 96, 384 bytes/);
    expect(drawingText()?.desc).toMatch(/48, 96 and 48 compressed, 192 bytes/);
    const byLabel = Object.fromEntries(facts());
    expect(Object.values(byLabel).join(" | ")).toMatch(/48 or 96 B/);
    expect(Object.values(byLabel).join(" | ")).toMatch(/96 or 192 B/);
    expect(Object.values(byLabel).join(" | ")).toMatch(/192 or 384 B/);
    expect(honestyTexts()).toContain("Spec 15.4: 192 to 384 bytes");
  });

  it("the delivery carries 384 bytes in the one transaction", async () => {
    await open();
    await at("delivery");
    expect(`${summary()} ${drawingText()?.desc ?? ""} ${facts().flat().join(" ")}`).toMatch(
      /384 bytes|384 B/,
    );
  });

  it("the pairing check costs about 80,000 to 120,000 compute units, an estimate of 15.4", async () => {
    await open();
    await at("pairing");
    expect(facts().flat().join(" ")).toMatch(/80,000 to 120,000 CU/);
    expect(honestyTexts()).toContain("Spec 15.4: about 80,000 to 120,000 compute units");
    expect(`${summary()} ${facts().flat().join(" ")}`).not.toMatch(
      /78,000|109,000|135,000|165,000/,
    );
  });
});

describe("the notes", () => {
  it("the first on-chain stage says these are the stages of plain Groth16 over BLS12-381 as the program's own verifier checks it", async () => {
    await open();
    await at("public-inputs");
    const found = notes();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/plain Groth16 over BLS12-381/);
    expect(found[0]).toMatch(/the program's own verifier checks it/);
    expect(found[0]).toMatch(/\(spec 15\.4\)/);
  });

  it("no stage's note mentions gnark's commitment extension or Sunspot, and no other stage has this note", async () => {
    await open();
    for (const stage of groth16Track.stages) {
      await at(stage.id);
      for (const n of notes())
        expect(n, stage.id).not.toMatch(/commitment|extension|Sunspot|Noir/i);
      if (stage.id !== "public-inputs")
        expect(
          notes().some((n) => /plain Groth16/.test(n)),
          stage.id,
        ).toBe(false);
    }
  });
});

describe("the curve", () => {
  it("nowhere in the stages' words, facts or honesty labels does Groth16 name BN254 (drawings excepted)", async () => {
    await open();
    for (const stage of groth16Track.stages) {
      await at(stage.id);
      const text = `${summary()} ${facts().flat().join(" ")} ${honestyTexts().join(" ")} ${notes().join(" ")}`;
      expect(text, stage.id).not.toMatch(/BN254|bn128/i);
    }
    expect(control("Restart")).not.toBeNull();
  });
});
