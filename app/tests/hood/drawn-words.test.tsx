/**
 * The words drawn inside the Proof lab's drawings (spec 8, "Under the hood": "Every word drawn inside
 * a drawing ... is written in the same plain language", and the plain words, "those drawn inside a
 * drawing included, keep every mark and qualifier that the stage or this specification attaches to
 * what it shows"). The read for an unexplained term is the manual check of spec 9; what a machine can
 * hold is held here:
 *
 * - a live STARK run is drawn, not computed, on a board of its own: the quotient and out-of-domain
 *   drawings state none of the lab sample's sizes (16 trace points, 64 extended points), and the
 *   lab's computed run does;
 * - a drawing keeps the mark of how its values were made: toy parameters when computed, drawn, not
 *   computed when drawn, and the stub's compute figure says "placeholder" at desktop width;
 * - a stage that a failed run never reaches shows its reason in the new words, "the browser", and a
 *   drawing of a drawn stage presents no value of the lab's computed run as real;
 * - a stage of the lab that shows drawn values keeps the mark "drawn, not computed" in its drawing or
 *   in its text equivalent, in each proof system.
 */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { textWidth } from "../../src/features/hood/draw/measure.ts";
import LiveTheatre from "../../src/features/hood/LiveTheatre.tsx";
import type { HoodContext } from "../../src/features/hood/model.ts";
import { labInput } from "../../src/features/hood/sample.ts";
import { starkTrack } from "../../src/features/hood/stark/track.ts";
import type { StarkRun } from "../../src/features/hood/stark/types.ts";
import { act, mountApp } from "../helpers/app.tsx";
import {
  drawingText,
  fakeFrames,
  honestyKinds,
  lastProveOp,
  type ProofRun,
  railButton,
  setReducedMotion,
  settle,
  shownSvg,
  waitFor,
} from "./helpers.tsx";
import { starkRun } from "./stark-helpers.tsx";

// A loaded machine is slow to mount the whole app: the time is not what is tested.
vi.setConfig({ testTimeout: 180_000 });

let good: ProofRun;
let big: ProofRun;
beforeAll(async () => {
  good = await starkRun();
  big = await starkRun({ boxSide: 3 });
}, 120_000);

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

const click = async (el: Element | null) => {
  if (!el) throw new Error("no such control");
  await act(async () => {
    fireEvent.click(el);
  });
  await settle();
};
/** The width the figure is given: the theatre derives its narrow or wide view from it. */
function measureFigure(width: number) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly cb: (entries: unknown[]) => void;
      constructor(cb: (entries: unknown[]) => void) {
        this.cb = cb;
      }
      observe() {
        this.cb([{ contentRect: { width } }]);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => width,
  });
}
const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
afterEach(() => {
  if (originalClientWidth)
    Object.defineProperty(HTMLElement.prototype, "clientWidth", originalClientWidth);
  else delete (HTMLElement.prototype as unknown as { clientWidth?: unknown }).clientWidth;
});

const svgTexts = () => [...(shownSvg()?.querySelectorAll("text") ?? [])].map((t) => t.textContent);
const svgText = () => shownSvg()?.textContent ?? "";

async function showLive(run: ProofRun) {
  render(<LiveTheatre op={lastProveOp(run.events)} board={run.board} />);
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("not drawn yet");
  }, 120_000);
}
async function showLab(system: string) {
  await mountApp(`/lab?system=${system}`);
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
  }, 120_000);
}

/**
 * A count of 16, 32 or 64 in a drawn text: the sizes of the lab's 4x4 sample (16 trace points, 64
 * extended points, the folds down from 64). Left out on purpose, and named here:
 * - exponents and formulas, such as ζ¹⁶ and x¹⁶ − 1: the superscripts are removed before the read;
 * - a number that is part of a longer one ("1,232", "0.64") or of a hex string;
 * - counts that do not come from the board's size: the 8 verification steps, the number of queries
 *   and of FRI rounds. None of those is 16, 32 or 64, so no exclusion is needed for them.
 */
const SAMPLE_COUNT = /(?<![\d,.A-Za-z])(16|32|64)(?![\d,.A-Za-z])/;
function sampleCounts(): string[] {
  const hits: string[] = [];
  for (const t of svgTexts()) {
    const text = (t ?? "").replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, "");
    if (SAMPLE_COUNT.test(text)) hits.push(text);
  }
  return hits;
}

describe("the sizes of the lab's sample in the STARK drawings", () => {
  describe.each([
    { name: "a live run on a 4x4 board", pick: () => good },
    { name: "a live run on a 9x9 board", pick: () => big },
  ])("$name, drawn and not computed", ({ pick }) => {
    it.each(starkTrack.stages.map((st) => st.id))(
      "%s states no 16, 32 or 64 as a count",
      async (id) => {
        await showLive(pick());
        const button = railButton(id);
        if (!button) return;
        await click(button);
        if (!shownSvg()?.hasAttribute("data-stark-drawing")) return;
        // Left out openly: on a 4x4 board the trace's own row count is the board's 16 cells,
        // drawn from the board's size, and it is not the sample's size.
        const own = pick() === good ? "Execution trace · 16 rows" : null;
        expect(sampleCounts().filter((hit) => hit !== own)).toEqual([]);
      },
    );

    it("the quotient drawing draws its labels without figures", async () => {
      await showLive(pick());
      await click(railButton("quotient"));
      expect(shownSvg()?.getAttribute("data-mode")).toBe("drawn");
      const texts = svgTexts();
      expect(texts).toContain("C = 0 at every trace point");
      expect(texts).toContain("Bars: C at the extended points");
    });

    it("the out-of-domain drawing draws its legend without figures", async () => {
      await showLive(pick());
      await click(railButton("out-of-domain"));
      expect(shownSvg()?.getAttribute("data-mode")).toBe("drawn");
      const texts = svgTexts();
      expect(texts).toContain("Trace");
      expect(texts).toContain("Extended");
    });
  });

  describe("the lab's computed run", () => {
    it("the quotient drawing states the sample's sizes", async () => {
      await showLab("stark");
      await click(railButton("quotient"));
      expect(shownSvg()?.getAttribute("data-mode")).toBe("computed");
      const texts = svgTexts();
      expect(texts).toContain("C = 0 at all 16 trace points");
      expect(texts).toContain("Bars: C at the 64 extended points");
    });

    it("the out-of-domain drawing states the sample's sizes", async () => {
      await showLab("stark");
      await click(railButton("out-of-domain"));
      expect(shownSvg()?.getAttribute("data-mode")).toBe("computed");
      const texts = svgTexts();
      expect(texts).toContain("Trace, 16");
      expect(texts).toContain("Extended, 64");
    });

    it("the sample-count read finds the sizes where the lab states them", async () => {
      await showLab("stark");
      await click(railButton("quotient"));
      expect(sampleCounts().length).toBeGreaterThan(0);
    });
  });
});

describe("the marks a STARK drawing keeps", () => {
  const DRAWN = /drawn, not computed|placeholder|\bdrawn\b/i;

  it("every drawing of a live run carries the tag of a drawn stage and never the toy-parameter tag", async () => {
    await showLive(good);
    let seen = 0;
    for (const s of starkTrack.stages) {
      const button = railButton(s.id);
      if (!button) continue;
      await click(button);
      const svg = shownSvg();
      // The shared statement and verdict drawings carry no STARK mark of their own.
      if (!svg?.hasAttribute("data-stark-drawing")) continue;
      seen++;
      expect(svg.getAttribute("data-mode"), s.id).toBe("drawn");
      expect(svgText(), s.id).toMatch(DRAWN);
      expect(svgText(), s.id).not.toMatch(/toy parameters/i);
    }
    expect(seen).toBeGreaterThanOrEqual(12);
  });

  it("every drawing of the lab's computed run carries its tag, and the prover's stages the toy-parameter tag", async () => {
    const proverStages = [
      "trace",
      "lde",
      "trace-commitment",
      "quotient",
      "out-of-domain",
      "deep",
      "fri",
    ];
    await showLab("stark");
    let seen = 0;
    for (const s of starkTrack.stages) {
      await click(railButton(s.id));
      const svg = shownSvg();
      if (!svg?.hasAttribute("data-stark-drawing")) continue;
      seen++;
      if (proverStages.includes(s.id)) {
        expect(svg.getAttribute("data-mode"), s.id).toBe("computed");
        expect(svgText(), s.id).toMatch(/toy parameters/i);
      } else {
        expect(svgText(), s.id).toMatch(/toy parameters|drawn|placeholder|estimate/i);
      }
    }
    expect(seen).toBeGreaterThanOrEqual(12);
  });

  it("the extension drawing keeps its drawn qualifier: the curve is not to scale", async () => {
    await showLab("stark");
    await click(railButton("lde"));
    expect(svgText()).toMatch(/not to scale/);
  });

  it("the Groth16 polynomials drawing keeps its qualifiers: ordinary numbers, squeezed in height, only some constraints", async () => {
    await showLab("groth16");
    await click(railButton("polynomials"));
    expect(svgText()).toMatch(/Drawn with ordinary numbers, squeezed in height\./);
    expect(svgText()).toMatch(/A real proof uses every constraint, with far larger numbers\./);
  });

  it("a drawing of a drawn stage presents none of the lab run's computed values as real", async () => {
    const sample = (await starkTrack.prepare(labInput("valid"))) as StarkRun;
    const prover = sample.prover;
    if (!prover) throw new Error("the sample has no prover run");
    // Values the lab's toy run computes: the out-of-domain point and its check.
    const computed = [
      `ζ = ${prover.outOfDomain.zeta}`,
      String(prover.outOfDomain.check.composition),
    ].filter((v) => v.length >= 3);
    expect(computed.length).toBeGreaterThan(0);
    await showLive(good);
    for (const id of ["quotient", "out-of-domain", "deep", "fri"]) {
      await click(railButton(id));
      for (const value of computed) expect(svgText(), `${id}: ${value}`).not.toContain(value);
    }
  });
});

describe("a stage that a failed run never reaches", () => {
  /** A lab context for the wrong-solution variation: the toy prover stops at the trace. */
  async function wrongContext(): Promise<HoodContext<StarkRun | null>> {
    const input = labInput("wrong-solution");
    return {
      system: "stark",
      mode: "lab",
      input,
      data: (await starkTrack.prepare(input)) as StarkRun,
      scheme: null,
      live: null,
      outcome: { failedStage: "trace", failure: "wrong-solution", reason: null },
    };
  }

  const STOPPED = [
    "lde",
    "trace-commitment",
    "quotient",
    "out-of-domain",
    "deep",
    "fri",
    "grinding",
    "queries",
  ];

  it.each(STOPPED)("%s says that the browser stopped at the trace", async (id) => {
    const ctx = await wrongContext();
    const stage = starkTrack.stages.find((s) => s.id === id);
    if (!stage) throw new Error(`no stage ${id}`);
    const { container } = render(
      <stage.Drawing ctx={ctx} frame={{ status: "not-reached", progress: 1 }} reducedMotion />,
    );
    const svg = container.querySelector("svg") as SVGElement;
    expect(svg.getAttribute("data-mode"), id).toBe("not-reached");
    expect(svg.textContent, id).toMatch(/Not reached: the browser stopped at the trace/);
    const desc = svg.querySelector("desc")?.textContent ?? "";
    expect(desc, id).toMatch(/Not reached: the browser stopped at the trace/);
  });

  it("the proof stage says that the browser made no proof", async () => {
    const ctx = await wrongContext();
    const stage = starkTrack.stages.find((s) => s.id === "proof");
    if (!stage) throw new Error("no proof stage");
    const { container } = render(
      <stage.Drawing ctx={ctx} frame={{ status: "not-reached", progress: 1 }} reducedMotion />,
    );
    const svg = container.querySelector("svg") as SVGElement;
    expect(svg.getAttribute("data-mode")).toBe("not-reached");
    expect(svg.textContent).toContain("Not reached: the browser made no proof.");
    expect(svg.querySelector("desc")?.textContent).toContain(
      "Not reached: the browser made no proof.",
    );
  });
});

describe("the pairing stage keeps the mark that a pairing is drawn, not computed", () => {
  it.each([{ system: "groth16" }, { system: "plonk" }])(
    "$system: the drawing or its text equivalent says drawn, not computed",
    async ({ system }) => {
      await showLab(system);
      await click(railButton("pairing"));
      expect(honestyKinds()).toContain("drawn");
      const words = `${svgText()} ${drawingText()?.desc ?? ""}`;
      expect(words).toMatch(/drawn, not computed/i);
    },
  );
});

describe("the compute label and the limit label of a verification step", () => {
  /** The two labels on one baseline, as drawn: their extents from x, anchor, size and text. */
  function labels() {
    const all = [...(shownSvg()?.querySelectorAll("text") ?? [])];
    const find = (re: RegExp) => all.find((t) => re.test(t.textContent ?? ""));
    const compute = find(/compute units/);
    const limit = find(/^1\.4M per/);
    if (!compute || !limit) throw new Error(`labels missing: ${svgTexts().join(" | ")}`);
    const extent = (t: Element) => {
      const x = Number(t.getAttribute("x"));
      const size = Number(t.getAttribute("font-size"));
      const w = textWidth(t.textContent ?? "", size, { mono: true });
      return t.getAttribute("text-anchor") === "end" ? [x - w, x] : [x, x + w];
    };
    return {
      compute,
      limit,
      c: extent(compute),
      l: extent(limit),
    };
  }

  it.each([
    { width: 300, name: "narrow" },
    { width: 900, name: "desktop width" },
  ])("$name: the two labels share a baseline and do not overlap", async ({ width }) => {
    measureFigure(width);
    await showLive(good);
    await click(railButton("verify-transcript"));
    const { compute, limit, c, l } = labels();
    expect(compute.getAttribute("y")).toBe(limit.getAttribute("y"));
    expect(c[1], `${compute.textContent} | ${limit.textContent}`).toBeLessThanOrEqual(
      l[0] as number,
    );
  });

  it("at desktop width the limit is written in full and the compute is marked a placeholder", async () => {
    measureFigure(900);
    await showLive(good);
    await click(railButton("verify-transcript"));
    const { compute, limit } = labels();
    expect(limit.textContent).toBe("1.4M per transaction");
    expect(compute.textContent).toMatch(/^[\d,]+ compute units · placeholder$/);
  });

  it("narrow, the limit is in full or in its short form, and the compute label carries no placeholder qualifier", async () => {
    measureFigure(300);
    await showLive(good);
    await click(railButton("verify-transcript"));
    const { compute, limit } = labels();
    expect(["1.4M per transaction", "1.4M per tx"]).toContain(limit.textContent);
    expect(compute.textContent).toMatch(/^[\d,]+ compute units$/);
  });

  it("the compute figure is explained in the hint named Compute, which says what CU stands for", async () => {
    measureFigure(900);
    await showLive(good);
    await click(railButton("verify-transcript"));
    const desc = drawingText()?.desc ?? "";
    expect(desc).toMatch(/Compute: [^|]*\(CU\)/);
    // The short limit label "1.4M per tx" is explained where the hint says (tx).
    expect(desc).toMatch(/Compute: [^|]*\(tx\)/);
  });
});

describe("the copied-proof variation's drawn words", () => {
  async function chooseCopied(system: string, id: string) {
    await showLab(system);
    await click(
      within(screen.getByRole("radiogroup", { name: "Variation" })).getByRole("radio", {
        name: "Copied proof",
      }),
    );
    await waitFor(async () => {
      await click(railButton(id));
      if (!/wallet B/.test(document.querySelector("[data-hood-summary]")?.textContent ?? ""))
        throw new Error("the copied-proof run has not replaced the old one");
    }, 120_000);
  }

  it("the STARK transcript step shows its divergence: made for one wallet, checked with another, the transcripts split at the wallet", async () => {
    await chooseCopied("stark", "verify-transcript");
    expect(svgText()).toMatch(
      /Made for \S+, checked with \S+: the transcripts split at the wallet\./,
    );
    expect(drawingText()?.desc).toMatch(/Transcripts split:/);
  });

  // Spec 15.16: each challenge is hashed from the one before it, and the last (lambda) from everything
  // before it, so a proof made for other public inputs changes every challenge, u included.
  it("the PLONK transcript stage says that each hash feeds the next, so that all differ in a copied proof, and says nothing of u hashing only the openings", async () => {
    await chooseCopied("plonk", "transcript");
    expect(svgText()).toContain("Each hash feeds the next: all differ");
    expect(svgText()).not.toContain("u hashes only the two openings");
    expect(svgText()).not.toContain("The same as the browser's");
  });
});
