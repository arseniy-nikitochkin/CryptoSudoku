/**
 * Drawings on a narrow screen (spec 8, "Under the hood": every stage has "its
 * own animated drawing", read beside plain words; the builders' rule that the
 * rendered text is 10 px or more and that a narrow drawing stacks its panels
 * and leaves its minor labels out). happy-dom measures no layout, so the figure's
 * width is given through a ResizeObserver and `clientWidth`; the theatre derives
 * its view from them, as it does in a browser. What is held:
 *
 * - `useTextSize` returns at least 10 / pxPerUnit, and a `minor` label is left
 *   out when the view is narrow (the mechanism, on its own);
 * - in the PLONK track's drawings under a narrow figure, every text renders at
 *   10 px or more, whatever panel scale it sits under, and its minor labels are
 *   left out.
 */

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Chip,
  Eyebrow,
  HoodViewProvider,
  Label,
  MIN_TEXT_PX,
  NARROW_PX_PER_UNIT,
  useTextSize,
  VIEW_W,
} from "../../src/features/hood/draw/svg.tsx";
import { act, mountApp } from "../helpers/app.tsx";
import {
  control,
  fakeFrames,
  railButton,
  setReducedMotion,
  settle,
  shownSvg,
  waitFor,
} from "./helpers.tsx";
import { PLONK_IDS } from "./plonk-helpers.tsx";

// A loaded machine is slow to mount the whole app: the time is not what is tested.
vi.setConfig({ testTimeout: 120_000 });

beforeEach(() => {
  setReducedMotion(false);
  fakeFrames();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

function Size({ of }: { of: number }) {
  return <output data-size={useTextSize(of)} />;
}
const sizeOf = (container: HTMLElement) => Number(container.querySelector("output")?.dataset.size);

describe("the mechanism", () => {
  it("the narrow threshold is a figure under 400 px wide, and the smallest text is 10 px", () => {
    expect(MIN_TEXT_PX).toBe(10);
    expect(NARROW_PX_PER_UNIT * VIEW_W).toBeCloseTo(400, 6);
  });

  it("useTextSize returns at least 10 / pxPerUnit for any size, and the size itself when it is large enough", () => {
    for (const ppu of [0.4, 0.5, 0.62, 0.8, 1, 1.2, 2]) {
      for (const size of [8, 9.5, 11, 14, 40]) {
        const { container } = render(
          <HoodViewProvider value={{ pxPerUnit: ppu, narrow: ppu < NARROW_PX_PER_UNIT }}>
            <Size of={size} />
          </HoodViewProvider>,
        );
        const got = sizeOf(container);
        expect(got, `size ${size} at ${ppu}`).toBeGreaterThanOrEqual(10 / ppu - 1e-9);
        expect(got, `size ${size} at ${ppu}`).toBeGreaterThanOrEqual(size);
        expect(got, `size ${size} at ${ppu}`).toBeCloseTo(Math.max(size, 10 / ppu), 9);
        cleanup();
      }
    }
  });

  it("a label renders at 10 px or more: its font size times the pixels per unit", () => {
    const { container } = render(
      <HoodViewProvider value={{ pxPerUnit: 0.5, narrow: true }}>
        <svg role="img" aria-label="t">
          <Label x={0} y={0} size={9.5}>
            one
          </Label>
          <Eyebrow x={0} y={20}>
            two
          </Eyebrow>
          <Chip x={0} y={40} w={60} fontSize={9.5}>
            three
          </Chip>
        </svg>
      </HoodViewProvider>,
    );
    const texts = [...container.querySelectorAll("text")];
    expect(texts.map((t) => t.textContent)).toEqual(["one", "two", "three"]);
    for (const t of texts)
      expect(Number(t.getAttribute("font-size")) * 0.5, t.textContent ?? "").toBeGreaterThanOrEqual(
        10 - 0.05,
      );
  });

  it("a minor label is left out when the view is narrow, and drawn when it is not", () => {
    const drawing = (narrow: boolean) => (
      <HoodViewProvider value={{ pxPerUnit: narrow ? 0.5 : 1.2, narrow }}>
        <svg role="img" aria-label="t">
          <Label x={0} y={0} minor>
            minor label
          </Label>
          <Label x={0} y={20}>
            main label
          </Label>
          <Chip x={0} y={40} w={60} minor>
            minor chip
          </Chip>
          <Eyebrow x={0} y={80} minor>
            minor eyebrow
          </Eyebrow>
        </svg>
      </HoodViewProvider>
    );
    const narrow = render(drawing(true));
    expect([...narrow.container.querySelectorAll("text")].map((t) => t.textContent)).toEqual([
      "main label",
    ]);
    narrow.unmount();
    const wide = render(drawing(false));
    expect([...wide.container.querySelectorAll("text")].map((t) => t.textContent)).toEqual([
      "minor label",
      "main label",
      "minor chip",
      "minor eyebrow",
    ]);
  });
});

// ---------------------------------------------------------------- the PLONK drawings, narrow

/** The width the figure is given: the theatre derives the view from it. */
let figureWidth = 300;
const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");

function measureFigure(width: number) {
  figureWidth = width;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly cb: (entries: unknown[]) => void;
      constructor(cb: (entries: unknown[]) => void) {
        this.cb = cb;
      }
      observe() {
        this.cb([{ contentRect: { width: figureWidth } }]);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => figureWidth,
  });
}
afterEach(() => {
  if (original) Object.defineProperty(HTMLElement.prototype, "clientWidth", original);
  else delete (HTMLElement.prototype as unknown as { clientWidth?: unknown }).clientWidth;
});

async function openPlonk(width: number) {
  measureFigure(width);
  await mountApp("/lab?system=plonk");
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
  });
  if (control("Pause"))
    await act(async () => {
      fireEvent.click(control("Pause") as HTMLElement);
    });
}
/** A paused jump plays the stage from its beginning to its end (spec 8, "Proof lab"): wait for the end. */
const jump = async (id: string) => {
  await act(async () => {
    fireEvent.click(railButton(id) as HTMLElement);
  });
  await settle();
};

/** The product of the `scale(k)` of the groups a node sits in, up to the drawing. */
function panelScale(node: Element, root: Element): number {
  let k = 1;
  for (let el: Element | null = node; el && el !== root; el = el.parentElement) {
    const m = el.getAttribute("transform")?.match(/scale\(([\d.]+)\)/);
    if (m) k *= Number(m[1]);
  }
  return k;
}

/**
 * Each text's rendered size in pixels: its font size (or, for a text made of spans, its smallest
 * span's), the panels' scales, and the figure's pixels per unit.
 */
function renderedTexts(pxPerUnit: number): Array<{ text: string; px: number }> {
  const svg = shownSvg() as SVGElement;
  return [...svg.querySelectorAll("text")].map((t) => {
    const own = t.getAttribute("font-size");
    const sizes = own
      ? [Number.parseFloat(own)]
      : [...t.querySelectorAll("tspan")].map((s) =>
          Number.parseFloat(s.getAttribute("font-size") ?? "NaN"),
        );
    const size = sizes.length > 0 ? Math.min(...sizes) : Number.NaN;
    return { text: t.textContent ?? "", px: size * panelScale(t, svg) * pxPerUnit };
  });
}

describe("the PLONK drawings on a narrow screen", () => {
  // 300 px wide: 0.625 px per unit, under the 400 px threshold. The theatre rounds to 0.02.
  const NARROW_PPU = Math.round((300 / VIEW_W) * 50) / 50;

  it("a figure of 300 px is narrow: the drawings are marked narrow", async () => {
    await openPlonk(300);
    await jump("gates");
    expect(shownSvg()?.hasAttribute("data-narrow")).toBe(true);
    expect(NARROW_PPU).toBeLessThan(NARROW_PX_PER_UNIT);
  });

  it("every text of every stage renders at 10 px or more, under whatever panel scale it sits", async () => {
    await openPlonk(300);
    const small: string[] = [];
    let seen = 0;
    for (const id of PLONK_IDS) {
      await jump(id);
      const texts = renderedTexts(NARROW_PPU);
      expect(texts.length, id).toBeGreaterThan(0);
      for (const t of texts) {
        seen += 1;
        // Rounding the font size to two decimals can take a hundredth of a pixel.
        if (!(t.px >= MIN_TEXT_PX - 0.05))
          small.push(`${id}: "${t.text}" at ${t.px.toFixed(2)} px`);
      }
    }
    expect(seen).toBeGreaterThan(100);
    expect(small).toEqual([]);
  });

  it("a stage's minor labels are left out when narrow: the narrow drawing's texts are among the wide one's, and fewer", async () => {
    const texts = async (width: number, id: string) => {
      await openPlonk(width);
      await jump(id);
      const out = renderedTexts(1).map((t) => t.text);
      cleanup();
      return out;
    };
    for (const id of ["gates", "pairing"]) {
      const narrow = await texts(300, id);
      const wide = await texts(700, id);
      // Wide figures draw everything: the narrow drawing keeps no label the wide one lacks.
      for (const t of narrow) expect(wide, `${id}: "${t}"`).toContain(t);
      expect(narrow.length, id).toBeLessThan(wide.length);
    }
  });

  it("the pairing stage's minor labels, the names of the curve points, are left out when narrow and drawn when wide", async () => {
    const labels = ["[x]₂: the setup's τ, as a curve point", "[1]₂: a fixed curve point"];
    const texts = async (width: number) => {
      await openPlonk(width);
      await jump("pairing");
      const out = renderedTexts(1).map((t) => t.text);
      cleanup();
      return out;
    };
    const narrow = await texts(300);
    const wide = await texts(700);
    for (const label of labels) {
      expect(narrow, label).not.toContain(label);
      expect(wide, label).toContain(label);
    }
  });

  it("a wide figure is not narrow, and its texts are the sizes the drawing asks for", async () => {
    await openPlonk(700);
    await jump("gates");
    expect(shownSvg()?.hasAttribute("data-narrow")).toBe(false);
    const ppu = Math.round((700 / VIEW_W) * 50) / 50;
    for (const t of renderedTexts(ppu))
      expect(t.px, t.text).toBeGreaterThanOrEqual(MIN_TEXT_PX - 0.05);
  });
});
