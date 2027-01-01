/**
 * The plain words of "Under the hood" in the Proof lab (spec 8, "Under the hood"), for the three
 * proof systems and the three variations (valid, wrong solution, copied proof):
 *
 * - the words beside each drawing (the summary) are a few short sentences, six at most;
 * - a hint takes one or two short sentences;
 * - each honesty label opens with its mark, and a spec figure's label opens with "Spec" and its
 *   section.
 *
 * A stage that a failed run never reaches is not shown, so it is not read. Stages are shown whole
 * through reduced motion, so every part of a drawing is there to be pointed at.
 */

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { starkTrack } from "../../src/features/hood/stark/track.ts";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";
import { plonkTrack } from "../../src/features/hood/tracks/plonk/track.ts";
import { act, mountApp } from "../helpers/app.tsx";
import {
  fakeFrames,
  honestyKinds,
  honestyTexts,
  railButton,
  setReducedMotion,
  shownStage,
  shownSvg,
  waitFor,
} from "./helpers.tsx";

vi.setConfig({ testTimeout: 600_000 });

/**
 * The sentence counter. A sentence ends at a run of ".", "!" or "?" (with a closing quote or
 * bracket after it) that is followed by white space or by the end of the text. A "." inside a
 * number ("15.4", "1,232"), inside "1..4", or any other mark not followed by white space is not an
 * end, and neither are the abbreviations "e.g." and "i.e.". Text that has no mark at its end
 * counts as one more sentence. A formula such as "a · b = c" or "e(−A, B)" has no end mark and
 * is part of its sentence.
 */
function countSentences(text: string): number {
  const flat = text
    .replace(/\b(e)\.(g)\./gi, "$1$2")
    .replace(/\b(i)\.(e)\./gi, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (flat === "") return 0;
  const ends = flat.match(/[.!?]+["')\]”’]*(?=\s|$)/g) ?? [];
  const tail = flat.replace(/^.*[.!?]+["')\]”’]*(?=\s|$)/, "").trim();
  const hasEndingMark = /[.!?]+["')\]”’]*$/.test(flat);
  return ends.length + (hasEndingMark || tail === "" ? 0 : 1);
}

describe("the sentence counter", () => {
  it.each([
    ["One.", 1],
    ["One. Two. Three.", 3],
    ["One. Two", 2],
    ["Is it? Yes! It is.", 3],
    ["A wait... then more. End.", 3],
    ["The delivery carries 1,232 bytes to a transaction.", 1],
    ["Spec 15.4: about 80,000 to 120,000 compute units. Next.", 2],
    ["It takes 15.4 seconds, not 15.5. Really.", 2],
    ["Check a · b = c for each row. Then e(−A, B) = 1.", 2],
    ["Each constraint, a · b = c, holds", 1],
    ["The pairing e(−A, B) · e(α, β) = 1", 1],
    ["The box holds 1..4. Then it stops.", 2],
    ["Use it (e.g. here) and (i.e. now). Done.", 2],
    ["He said “stop.” Then left.", 2],
    ["  ", 0],
  ])("counts %j as %i", (text, n) => {
    expect(countSentences(text)).toBe(n);
  });
});

const SYSTEMS = [
  {
    system: "groth16",
    track: groth16Track,
    wrong: { id: "witness", ready: /breaks/ },
    copied: { id: "pairing", ready: /wallet B/ },
  },
  {
    system: "plonk",
    track: plonkTrack,
    wrong: { id: "gates", ready: /breaks/ },
    copied: { id: "transcript", ready: /wallet B/ },
  },
  {
    system: "stark",
    track: starkTrack,
    wrong: { id: "trace", ready: /breaks/ },
    copied: { id: "verify-transcript", ready: /wallet B/ },
  },
] as const;

const VARIATIONS = [
  { name: "Valid", pick: null },
  { name: "Wrong solution", pick: "wrong" },
  { name: "Copied proof", pick: "copied" },
] as const;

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

const summary = () => document.querySelector("[data-hood-summary]")?.textContent ?? "";
const tip = () => document.querySelector<HTMLElement>("[data-hood-hint]");

async function click(el: Element | null): Promise<void> {
  if (!el) throw new Error("no such control");
  await act(async () => {
    fireEvent.click(el);
  });
}

/** Opens the lab on a system and, for a failing variation, waits until its run has replaced the valid one. */
async function openVariation(
  entry: (typeof SYSTEMS)[number],
  pick: "wrong" | "copied" | null,
): Promise<string[]> {
  await mountApp(`/lab?system=${entry.system}`);
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
  });
  if (pick !== null) {
    const name = pick === "wrong" ? "Wrong solution" : "Copied proof";
    await click(
      within(screen.getByRole("radiogroup", { name: "Variation" })).getByRole("radio", { name }),
    );
    const { id, ready } = entry[pick];
    await waitFor(async () => {
      await click(railButton(id));
      if (shownStage() !== id || !ready.test(summary()))
        throw new Error(`the ${name} run has not replaced the one before`);
    }, 120_000);
  }
  return entry.track.stages.map((s) => s.id).filter((id) => railButton(id) !== null);
}

describe.each(SYSTEMS)("plain words in the $system lab", (entry) => {
  describe.each(VARIATIONS)("$name", ({ pick }) => {
    it("every stage's plain words are six sentences at most", async () => {
      const reached = await openVariation(entry, pick);
      expect(reached.length).toBeGreaterThanOrEqual(2);
      for (const id of reached) {
        await click(railButton(id));
        expect(shownStage()).toBe(id);
        const n = countSentences(summary());
        expect(n, `${id}: ${summary()}`).toBeGreaterThanOrEqual(1);
        expect(n, `${id}: ${summary()}`).toBeLessThanOrEqual(6);
      }
    });

    it("every hint takes one or two sentences, in the hint and in the text equivalent", async () => {
      const reached = await openVariation(entry, pick);
      let hints = 0;
      for (const id of reached) {
        await click(railButton(id));
        const svg = shownSvg() as SVGElement;
        const parts = [...new Set([...svg.querySelectorAll<SVGElement>("[data-hint]")])];
        const seen = new Set<string>();
        for (const part of parts) {
          const key = part.dataset.hint as string;
          if (seen.has(key)) continue;
          seen.add(key);
          await act(async () => {
            fireEvent.pointerOver(part, { pointerType: "mouse", bubbles: true });
          });
          const shown = tip();
          expect(shown, `${id}/${key} shows a hint`).not.toBeNull();
          const name = shown?.children[0]?.textContent ?? "";
          const text = shown?.children[1]?.textContent ?? "";
          const n = countSentences(text);
          expect(n, `${id}/${key}: ${text}`).toBeGreaterThanOrEqual(1);
          expect(n, `${id}/${key}: ${text}`).toBeLessThanOrEqual(2);
          // The text equivalent repeats the hint, so it is the same text and the same count.
          const desc = document.getElementById(
            (svg.getAttribute("aria-labelledby") ?? "").split(/\s+/)[1] ?? "",
          )?.textContent;
          expect(desc, `${id}/${key} is in the text equivalent`).toContain(`${name}: ${text}`);
          hints++;
          await act(async () => {
            fireEvent.pointerOut(part, { pointerType: "mouse", bubbles: true });
          });
        }
      }
      expect(hints).toBeGreaterThan(0);
    });

    it("every honesty label opens with its mark, and a spec figure's label with Spec and its section", async () => {
      const reached = await openVariation(entry, pick);
      const OPENING: Record<string, RegExp> = {
        toy: /^Toy parameters/,
        drawn: /^Drawn, not computed/,
        simplified: /^Simplified constraints/,
        stub: /^Stub/,
        "fixed-seed": /^Fixed seed/,
        estimate: /^Spec \d+(\.\d+)*[:\s]/,
        placeholder: /^Placeholder/,
        measured: /^Measured/,
      };
      let labels = 0;
      const kindsSeen = new Set<string>();
      for (const id of reached) {
        await click(railButton(id));
        const texts = honestyTexts();
        const kinds = honestyKinds();
        expect(texts).toHaveLength(kinds.length);
        texts.forEach((text, i) => {
          const kind = kinds[i] as string;
          const opening = OPENING[kind];
          expect(opening, `${id}: unknown kind ${kind}`).toBeDefined();
          expect(text, `${id}: the ${kind} label`).toMatch(opening as RegExp);
          labels++;
          kindsSeen.add(kind);
        });
      }
      expect(labels).toBeGreaterThan(0);
      // The whole run states toy parameters and what is drawn. A figure is either a spec estimate
      // with its section or, for the STARK, whose sizes and compute were measured, a measurement.
      if (pick === null)
        for (const kind of ["toy", "drawn", entry.system === "stark" ? "measured" : "estimate"])
          expect(kindsSeen.has(kind), kind).toBe(true);
    });
  });
});
