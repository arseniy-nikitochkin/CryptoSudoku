/**
 * The Proof lab, `/lab` (spec 8, "Proof lab"): it plays the stages of a proof
 * system on the fixed sample, with play, pause, a step forward and back, a
 * speed, a restart and a list of stages to jump to; the proof system is
 * chosen on the page and in its address, which carries nothing else; two
 * variations show a failure. The whole app is mounted with its real routes.
 * The frame loop alone runs on a fake clock, so the lab's time is exact.
 *
 * Groth16 is the track these tests play; the STARK track has its own tests
 * (`stark-*.test.tsx`), and PLONK's come in their own round. A track added
 * later adds its own tests: nothing here iterates over a list of systems that
 * a new one would join.
 */

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOLD_MS } from "../../src/features/hood/clock.ts";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";
import { act, type Mounted, mountApp } from "../helpers/app.tsx";
import {
  advance,
  control,
  drawingText,
  fakeFrames,
  honestyKinds,
  honestyTexts,
  marksAcrossStages,
  measureBar,
  opens,
  railButton,
  railStatuses,
  setReducedMotion,
  settle,
  shownStage,
  shownStatus,
  shownSvg,
  unmeasureBar,
  waitFor,
} from "./helpers.tsx";

// A loaded machine is slow to mount the whole app: the time is not what is tested.
vi.setConfig({ testTimeout: 30_000 });

const stages = groth16Track.stages;
const ids = stages.map((s) => s.id);
const N = stages.length;
const at = (id: string) => ids.indexOf(id);
const ms = (id: string) => stages[at(id)]?.labMs ?? 0;

beforeEach(() => {
  setReducedMotion(false);
  fakeFrames();
});
afterEach(() => {
  unmeasureBar();
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

async function openLab(path = "/lab?system=groth16"): Promise<Mounted> {
  const mounted = await mountApp(path);
  await waitFor(() => {
    if (!document.querySelector("[data-hood-system]")) throw new Error("the lab has not loaded");
  });
  return mounted;
}

/** Waits for the theatre of a variation, which replaces the one before it once ready. */
async function openTheatre(path?: string): Promise<Mounted> {
  const mounted = await openLab(path);
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
  });
  return mounted;
}

const search = (m: Mounted) =>
  (
    m.router as unknown as {
      state: { location: { search: Record<string, unknown>; href: string } };
    }
  ).state.location;

const radio = (group: string, name: string) =>
  within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { name });

async function choose(group: string, name: string) {
  await act(async () => {
    fireEvent.click(radio(group, name));
  });
}

async function press(name: string) {
  const el = control(name);
  if (!el) throw new Error(`no control named ${name}`);
  await act(async () => {
    fireEvent.click(el);
  });
  await settle();
}

async function jump(id: string) {
  const b = railButton(id);
  if (!b) throw new Error(`stage ${id} cannot be jumped to`);
  await act(async () => {
    fireEvent.click(b);
  });
  await settle();
}

/** A paused lab, so a stage shows whole. */
async function pause() {
  if (control("Pause")) await press("Pause");
}

/**
 * Chooses a variation and waits for its theatre, which replaces the one on screen once its data is
 * ready (a new run, playing from the start). The new theatre is the one whose stage `id` says
 * `ready`; the run is then paused on that stage.
 */
async function switchTo(variation: string, id: string, ready: RegExp) {
  await choose("Variation", variation);
  await waitFor(async () => {
    await pause();
    await jump(id);
    if (!ready.test(summary()) || shownStage() !== id || control("Pause"))
      throw new Error(`the ${variation} run has not replaced the one before`);
  });
  await pause();
}

const announce = () => document.querySelector("[data-hood-announce]") as HTMLElement;
const summary = () => document.querySelector("[data-hood-summary]")?.textContent ?? "";

describe("the address and the system", () => {
  it("opens on Groth16 with no address given, and on the system named in ?system=", async () => {
    await openTheatre("/lab");
    expect((radio("Proof system", "Groth16") as HTMLInputElement).checked).toBe(true);
    expect(document.querySelector("[data-hood-system]")?.getAttribute("data-hood-system")).toBe(
      "groth16",
    );
  });

  it("?system=plonk opens on the PLONK track, which exists: it is the one selected, its stages are played, and it no longer says it is being built", async () => {
    await openTheatre("/lab?system=plonk");
    expect((radio("Proof system", "PLONK") as HTMLInputElement).checked).toBe(true);
    const theatre = document.querySelector("[data-hood-system]");
    expect(theatre?.getAttribute("data-hood-system")).toBe("plonk");
    expect(theatre?.textContent).not.toContain("This track is being built");
    expect(document.querySelectorAll("li[data-hood-stage]").length).toBeGreaterThan(1);
    expect(control("Play") ?? control("Pause")).not.toBeNull();
  });

  it("?system=stark opens on the STARK track, which exists: its stages are played, and it no longer says it is being built", async () => {
    await openTheatre("/lab?system=stark");
    expect((radio("Proof system", "STARK") as HTMLInputElement).checked).toBe(true);
    const theatre = document.querySelector("[data-hood-system]");
    expect(theatre?.getAttribute("data-hood-system")).toBe("stark");
    expect(theatre?.textContent).not.toContain("This track is being built");
    expect(document.querySelectorAll("li[data-hood-stage]").length).toBeGreaterThan(1);
    expect(control("Play") ?? control("Pause")).not.toBeNull();
  });

  it("the lab reads the proof system from its address and nothing else: a board, a proof or a variation in the address changes nothing", async () => {
    await openLab(
      "/lab?system=groth16&board=1234&proof=deadbeef&variation=wrong-solution&wallet=x",
    );
    await waitFor(() => {
      if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
    });
    // Still the honest run on the sample: the address does not choose the variation, the board or a wallet.
    expect((radio("Variation", "Valid") as HTMLInputElement).checked).toBe(true);
    const bench = document.querySelector('section[aria-label="The sample"]')?.textContent ?? "";
    expect(bench).not.toContain("Wrong solution");
    expect(bench).not.toContain("Wallet B");
  });

  it("choosing a system on the page makes the address that system and nothing else, whatever else was in it or was done", async () => {
    const m = await openTheatre("/lab?system=groth16&board=1234&proof=deadbeef");
    await choose("Variation", "Wrong solution");
    await choose("Variation", "Copied proof");
    await press("Next stage");
    await choose("Proof system", "PLONK");
    await waitFor(() => expect(search(m).search).toEqual({ system: "plonk" }));
    expect(search(m).href).toBe("/lab?system=plonk");
    await choose("Proof system", "STARK");
    await waitFor(() => expect(search(m).search).toEqual({ system: "stark" }));
    await choose("Proof system", "Groth16");
    await waitFor(() =>
      expect(Object.keys(search(m).search).every((k) => k === "system")).toBe(true),
    );
    expect(search(m).href).not.toMatch(/variation|board|proof=|wallet/);
  });

  it("the variation is chosen on the page, not in the address", async () => {
    const m = await openTheatre();
    await choose("Variation", "Wrong solution");
    expect(search(m).href).not.toContain("wrong");
    expect((radio("Variation", "Wrong solution") as HTMLInputElement).checked).toBe(true);
  });
});

describe("play, pause, step, speed, restart and the stage list", () => {
  it("plays on its own from the first stage, naming the pause control while it plays", async () => {
    await openTheatre();
    expect(shownStage()).toBe("statement");
    expect(shownStatus()).toBe("active");
    expect(control("Pause")).not.toBeNull();
    expect(control("Play")).toBeNull();
    expect(railStatuses().statement).toBe("active");
    expect(railStatuses().witness).toBe("upcoming");
  });

  it("moves to the next stage once one has played and rested, at 1×", async () => {
    await openTheatre();
    await advance(ms("statement") - 300);
    expect(shownStage()).toBe("statement");
    expect(railStatuses().statement).toBe("active");
    await advance(400);
    // The stage has played to its end and rests: it is done, and still the one shown.
    expect(shownStage()).toBe("statement");
    expect(railStatuses().statement).toBe("done");
    await advance(HOLD_MS + 100);
    expect(shownStage()).toBe("witness");
    expect(railStatuses()).toMatchObject({
      statement: "done",
      witness: "active",
      constraints: "upcoming",
    });
  });

  it("pause stops the show where it is and play carries on from there", async () => {
    await openTheatre();
    await advance(1_000);
    await press("Pause");
    expect(control("Play")).not.toBeNull();
    const before = { stage: shownStage(), statuses: railStatuses() };
    await advance(120_000);
    expect(shownStage()).toBe(before.stage);
    expect(railStatuses()).toEqual(before.statuses);
    await press("Play");
    await advance(ms("statement") + HOLD_MS);
    expect(shownStage()).toBe("witness");
  });

  it("a step forward and a step back move one stage, show it whole, and are disabled at the ends", async () => {
    await openTheatre();
    await pause();
    expect(control("Previous stage")?.getAttribute("aria-disabled")).toBe("true");
    await press("Next stage");
    expect(shownStage()).toBe("witness");
    // Paused on a stage stepped to: its drawing has played to the end.
    expect(shownStatus()).toBe("done");
    await press("Next stage");
    expect(shownStage()).toBe("constraints");
    await press("Previous stage");
    expect(shownStage()).toBe("witness");
    await press("Previous stage");
    expect(shownStage()).toBe("statement");
    expect(control("Previous stage")?.getAttribute("aria-disabled")).toBe("true");
    for (let i = 0; i < N - 1; i++) await press("Next stage");
    expect(shownStage()).toBe("verdict");
    expect(control("Next stage")?.getAttribute("aria-disabled")).toBe("true");
  }, 90_000);

  it("a speed of 2× halves the time a stage takes, and ½× doubles it", async () => {
    measureBar(700);
    await openTheatre();
    await choose("Speed", "2×");
    await advance((ms("statement") + HOLD_MS) / 2 + 100);
    expect(shownStage()).toBe("witness");
    // Back to the start at ½×: after half the 1× time the first stage is still there.
    await press("Restart");
    await choose("Speed", "½×");
    expect(shownStage()).toBe("statement");
    await advance(ms("statement") + HOLD_MS + 200);
    expect(shownStage()).toBe("statement");
    await advance(ms("statement") + HOLD_MS);
    expect(shownStage()).toBe("witness");
  });

  it("the speed is a radio group named Speed with four speeds, ¼×, ½×, 1× and 2×, one chosen", async () => {
    measureBar(700);
    await openTheatre();
    const group = screen.getByRole("radiogroup", { name: "Speed" });
    const speeds = within(group).getAllByRole("radio");
    expect(speeds).toHaveLength(4);
    expect(speeds.map((r) => (r as HTMLInputElement).value)).toEqual(["0.25", "0.5", "1", "2"]);
    expect(
      speeds.map((r) => r.closest("label")?.textContent ?? r.getAttribute("aria-label")),
    ).toEqual(["¼×", "½×", "1×", "2×"]);
    expect(speeds.filter((r) => (r as HTMLInputElement).checked)).toHaveLength(1);
    expect((radio("Speed", "1×") as HTMLInputElement).checked).toBe(true);
    await choose("Speed", "2×");
    expect((radio("Speed", "2×") as HTMLInputElement).checked).toBe(true);
    expect((radio("Speed", "1×") as HTMLInputElement).checked).toBe(false);
  });

  it("restart goes to the first stage and plays", async () => {
    await openTheatre();
    await pause();
    await jump("pairing");
    expect(shownStage()).toBe("pairing");
    await press("Restart");
    expect(shownStage()).toBe("statement");
    expect(control("Pause")).not.toBeNull();
    expect(shownStatus()).toBe("active");
    await advance(ms("statement") + HOLD_MS + 100);
    expect(shownStage()).toBe("witness");
  });

  it("restart after the end plays the whole show again", async () => {
    await openTheatre();
    await advance(120_000);
    expect(railStatuses().verdict).toBe("done");
    expect(control("Play")).not.toBeNull();
    await press("Restart");
    expect(shownStage()).toBe("statement");
    expect(Object.values(railStatuses()).filter((s) => s === "done")).toHaveLength(0);
  });

  it("plays to the end: every stage done, the clock stopped on the verdict", async () => {
    await openTheatre();
    await advance(120_000);
    expect(Object.values(railStatuses())).toEqual(Array(N).fill("done"));
    expect(shownStage()).toBe("verdict");
    expect(control("Play")).not.toBeNull();
  });

  it("the list of stages names each one by number, title and state, and jumps to it", async () => {
    await openTheatre();
    await pause();
    for (const [i, stage] of stages.entries()) {
      const button = railButton(stage.id);
      expect(button, stage.id).not.toBeNull();
      expect(button?.getAttribute("aria-label")).toMatch(
        new RegExp(
          `^Stage ${i + 1} of ${N}: ${stage.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, (not yet|now|done|failed|not reached)$`,
        ),
      );
    }
    await jump("polynomials");
    expect(shownStage()).toBe("polynomials");
    expect(railStatuses()).toMatchObject({
      statement: "done",
      witness: "done",
      constraints: "done",
      polynomials: "done",
      proof: "upcoming",
    });
    expect(railButton("polynomials")?.getAttribute("aria-current")).toBe("step");
    expect(railButton("proof")?.getAttribute("aria-label")).toMatch(/not yet$/);
    await jump("statement");
    expect(shownStage()).toBe("statement");
    expect(railStatuses().witness).toBe("upcoming");
  });

  it("a jump while playing pauses the run and loops the stage (spec 8): it does not move on", async () => {
    await openTheatre();
    await act(async () => {
      fireEvent.click(railButton("delivery") as HTMLElement);
    });
    expect(shownStage()).toBe("delivery");
    expect(control("Pause")).toBeNull();
    expect(control("Play")).not.toBeNull();
    await advance((ms("delivery") + HOLD_MS) * 3 + 100);
    expect(shownStage()).toBe("delivery");
  });

  it("announces a stage in a polite live region when it changes, and does not on a tick", async () => {
    await openTheatre();
    const region = announce();
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("Stage 1 of 9: The statement, now.");
    await advance(500);
    await advance(500);
    expect(announce().textContent).toBe("Stage 1 of 9: The statement, now.");
    await pause();
    await press("Next stage");
    expect(announce().textContent).toMatch(/^Stage 2 of 9: Witness, (now|done)\.$/);
  });
});

describe("every stage of Groth16, in the order of the spec", () => {
  it("the rail lists the statement, the prover's three stages, the proof, the delivery, the verifier's two stages and the verdict", async () => {
    await openTheatre();
    expect(Object.keys(railStatuses())).toEqual([
      "statement",
      "witness",
      "constraints",
      "polynomials",
      "proof",
      "delivery",
      "public-inputs",
      "pairing",
      "verdict",
    ]);
  });

  // The usual name of each stage, a word its plain words must carry, and one its text equivalent must.
  const EXPECTED: Array<{
    id: string;
    title: RegExp;
    words: RegExp[];
    desc: RegExp[];
  }> = [
    {
      id: "statement",
      title: /statement/i,
      words: [
        /givens/,
        /wallet/,
        /are the public inputs/,
        /the private input/,
        /stays in this browser/,
        /only the proof is sent/,
      ],
      desc: [/private input/, /public inputs/, /never leaves this browser/],
    },
    {
      id: "witness",
      title: /witness/i,
      words: [/witness/, /full list of numbers/, /solution's cells/],
      desc: [/witness/, /public inputs/],
    },
    {
      id: "constraints",
      title: /rank-1 constraints/i,
      words: [/a · b = c/, /row, column and box/],
      desc: [/rank-1 constraints/, /a · b = c/, /rows/, /columns/, /boxes/, /givens/, /wallet/],
    },
    {
      id: "polynomials",
      title: /polynomials and the quotient h/i,
      words: [/polynomials/, /the quotient h/, /divides evenly by Z/],
      desc: [/quotient h/, /Z\(x\)/],
    },
    {
      id: "proof",
      title: /three curve points/i,
      words: [/three points/, /G1/, /G2/, /random numbers, r and s/],
      desc: [/G1/, /G2/, /A and C/, /B/, /r = 0x/, /s = 0x/, /192 bytes|384 bytes/],
    },
    {
      id: "delivery",
      title: /inline delivery/i,
      words: [/one transaction/, /1,232 bytes/],
      desc: [/1,232 bytes/, /fits one transaction/],
    },
    {
      id: "public-inputs",
      title: /point checks and vk_x/i,
      words: [/public inputs/, /vk_x/, /verifying key/],
      desc: [/public inputs/, /vk_x/],
    },
    {
      id: "pairing",
      title: /pairing check/i,
      words: [
        /four pairings/,
        /e\(A, B\) = e\(α, β\) · e\(vk_x, γ\) · e\(C, δ\)/,
        /with A negated/,
        /the product is exactly 1/,
      ],
      desc: [/Four tiles/, /e\(−A, B\)/, /e\(C, δ\)/],
    },
    {
      id: "verdict",
      title: /verdict/i,
      words: [/Accepted/, /records the solver as a winner/, /pays one prize/],
      desc: [/accepted/, /winner record/],
    },
  ];

  it("each stage has its drawing, its plain words and a text equivalent", async () => {
    await openTheatre();
    await pause();
    expect(EXPECTED.map((e) => e.id)).toEqual(ids);
    for (const e of EXPECTED) {
      await jump(e.id);
      expect(shownStage()).toBe(e.id);
      const label = e.id;
      // The usual name of the stage.
      const title = document.querySelector("[data-hood-title]")?.textContent ?? "";
      expect(title, label).toMatch(e.title);
      // Plain words beside the drawing: a line or two, in words.
      const words = summary();
      expect(words.length, label).toBeGreaterThan(40);
      expect(words.length, label).toBeLessThan(600);
      for (const w of e.words) expect(words, `${label} words`).toMatch(w);
      // The drawing: an image with a title and a description, both read by name.
      const svg = shownSvg() as SVGElement;
      expect(svg, label).not.toBeNull();
      expect(svg.querySelector("title")?.textContent?.length, label).toBeGreaterThan(0);
      expect(svg.querySelector("desc")?.textContent?.length, label).toBeGreaterThan(40);
      const labelledby = (svg.getAttribute("aria-labelledby") ?? "").split(/\s+/);
      expect(labelledby, label).toHaveLength(2);
      expect(labelledby.map((id) => document.getElementById(id)?.tagName.toLowerCase())).toEqual([
        "title",
        "desc",
      ]);
      const text = drawingText();
      for (const d of e.desc) expect(text?.desc, `${label} desc`).toMatch(d);
      // Drawn: more than the two text nodes, so the stage is not text alone.
      expect(
        svg.querySelectorAll("path, rect, circle, line, ellipse, polygon").length,
        label,
      ).toBeGreaterThan(3);
    }
  });

  it("the text equivalent of the Groth16 proof says what the three points weigh, compressed and not", async () => {
    await openTheatre();
    await pause();
    await jump("proof");
    const desc = drawingText()?.desc ?? "";
    expect(desc).toMatch(/A 96, B 192 and C 96, 384 bytes/);
    expect(desc).toMatch(/48, 96 and 48 compressed, 192 bytes/);
    expect(desc).toMatch(/BLS12-381/);
    expect(desc).not.toMatch(/BN254/);
  });

  it("the statement's words call the givens and the wallet the public inputs, and the solution the private input", async () => {
    await openTheatre();
    await pause();
    await jump("statement");
    expect(summary()).toMatch(/public inputs/);
    expect(summary()).toMatch(/private input/);
  });

  it("the delivery's sizes are the spec's: 1,232 bytes to a transaction", async () => {
    await openTheatre();
    await pause();
    await jump("delivery");
    expect(document.querySelector("[data-hood-stage-view]")?.textContent).toContain("1,232");
    expect(summary()).toContain("1,232 bytes");
  });
});

describe("a wrong solution", () => {
  async function wrong() {
    const m = await openTheatre();
    await switchTo("Wrong solution", "witness", /breaks: constraint \d+/);
    return m;
  }

  it("shows the sample with the wrong cell, and says the solution is private", async () => {
    await openTheatre();
    await choose("Variation", "Wrong solution");
    const bench = document.querySelector('section[aria-label="The sample"]') as HTMLElement;
    expect(bench.textContent).toContain("Wrong solution");
    expect(bench.textContent).toContain("Private: stays in the browser");
    expect(
      bench.querySelector('[aria-label="A wrong solution: 4 appears twice in row 2"]'),
    ).not.toBeNull();
  });

  it("the prover stops at the witness, naming the first constraint it breaks, and says no valid proof can exist", async () => {
    await wrong();
    await waitFor(() => expect(summary()).toMatch(/breaks: constraint \d+/));
    expect(shownStage()).toBe("witness");
    expect(summary()).toMatch(
      /breaks: constraint \d+ of \d+, row 2: \(1 \+ 4 \+ 2 \+ 4\) · 1 = 11, where it must be 10/,
    );
    expect(summary()).toContain("no valid proof can exist");
    expect(drawingText()?.desc).toContain("no valid proof can exist");
    expect(shownStatus()).toBe("failed");
    expect(
      [...document.querySelectorAll("[data-hood-stage-view] ~ *, dl")]
        .map((e) => e.textContent)
        .join(" "),
    ).toMatch(/Breaks.*constraint \d+/);
  });

  it("the stages after the witness are not reached, and the verdict fails", async () => {
    await wrong();
    await waitFor(() => expect(summary()).toMatch(/breaks: constraint \d+/));
    // While the clock is still on the witness the later stages have not been marked.
    expect(railStatuses().constraints).toBe("upcoming");
    await press("Next stage");
    expect(shownStage()).toBe("verdict");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    expect(railStatuses()).toEqual({
      statement: "done",
      witness: "failed",
      constraints: "not-reached",
      polynomials: "not-reached",
      proof: "not-reached",
      delivery: "not-reached",
      "public-inputs": "not-reached",
      pairing: "not-reached",
      verdict: "failed",
    });
    // A stage that is never reached cannot be jumped to.
    for (const id of [
      "constraints",
      "polynomials",
      "proof",
      "delivery",
      "public-inputs",
      "pairing",
    ])
      expect(railButton(id), id).toBeNull();
    expect(railButton("witness")).not.toBeNull();
    // The verdict says why, and that nothing is sent.
    expect(summary()).toMatch(/no valid witness, so no valid proof can exist/);
    expect(summary()).toContain("Nothing is sent and no fee is paid");
    expect(document.querySelector("[data-hood-stage-view]")?.textContent).toContain("No proof");
    expect(announce().textContent).toMatch(/^Stage 9 of 9: The verdict, failed\.$/);
  });

  it("played from the start it goes statement, witness, verdict and stops there", async () => {
    await openTheatre();
    await switchTo("Wrong solution", "witness", /breaks: constraint \d+/);
    await press("Restart");
    const seen: string[] = [];
    for (let t = 0; t < 120_000; t += 500) {
      await advance(500);
      const stage = shownStage() as string;
      if (seen.at(-1) !== stage) seen.push(stage);
    }
    expect(seen).toEqual(["statement", "witness", "verdict"]);
    expect(railStatuses().witness).toBe("failed");
    expect(railStatuses().pairing).toBe("not-reached");
  });

  it("the honest run and the failed one start from the same stage: the valid sample passes every constraint", async () => {
    await openTheatre();
    await pause();
    await jump("witness");
    expect(summary()).not.toMatch(/breaks:? constraint/);
    expect(summary()).not.toContain("no valid proof can exist");
    expect(shownStatus()).toBe("done");
  });
});

describe("a copied proof", () => {
  async function copied() {
    await openTheatre();
    await switchTo("Copied proof", "pairing", /wallet B/);
  }

  it("is a proof made for wallet A and sent from wallet B, two fixed sample addresses", async () => {
    await copied();
    const a = document.querySelector('[data-sample-wallet="Wallet A"]') as HTMLElement;
    const b = document.querySelector('[data-sample-wallet="Wallet B"]') as HTMLElement;
    expect(a.textContent).toContain("The proof is made for");
    expect(b.textContent).toContain("It is sent from");
    const [addrA, addrB] = [a, b].map((el) => el.querySelector("code")?.textContent ?? "");
    expect(addrA).not.toBe(addrB);
    expect(addrA).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(addrB).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(a.textContent).toContain("sample");
    expect(b.textContent).toContain("sample");
  });

  it("every stage up to the verifier is done, and the proof fails at the pairing check", async () => {
    await copied();
    await jump("pairing");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    expect(railStatuses()).toMatchObject({
      statement: "done",
      witness: "done",
      constraints: "done",
      polynomials: "done",
      proof: "done",
      delivery: "done",
      "public-inputs": "done",
      pairing: "failed",
    });
    expect(summary()).toMatch(/the proof is rejected/);
    await press("Next stage");
    expect(shownStage()).toBe("verdict");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    expect(Object.values(railStatuses())).not.toContain("not-reached");
    expect(railStatuses().verdict).toBe("failed");
    expect(summary()).toMatch(/The pairing check fails/);
    expect(summary()).toMatch(/wallet B/);
    expect(summary()).toMatch(/wallet A/);
    expect(document.querySelector("[data-hood-stage-view]")?.textContent).toContain("Rejected");
    expect(summary()).toMatch(/public inputs/);
  });

  it("the public-inputs stage already shows that vk_x is not the one the proof was made for", async () => {
    await copied();
    await jump("public-inputs");
    await waitFor(() => expect(summary()).toMatch(/wallet B/));
    expect(drawingText()?.desc).toMatch(/wallet B/);
    expect(drawingText()?.desc).toMatch(/wallet A/);
    expect(drawingText()?.desc).toMatch(/dashed/);
    expect(shownStatus()).toBe("done");
  });

  it("the pairing's text equivalent says the product is not 1", async () => {
    await copied();
    await jump("pairing");
    await waitFor(() => expect(drawingText()?.desc).toMatch(/the check fails/));
    expect(drawingText()?.desc).toMatch(/product is not 1/);
  });

  it("the honest run's pairing check holds: the product is 1", async () => {
    await openTheatre();
    await pause();
    await jump("pairing");
    expect(drawingText()?.desc).toMatch(/the product is 1, and the check holds/);
    expect(shownStatus()).toBe("done");
    await press("Next stage");
    expect(shownStage()).toBe("verdict");
    expect(shownStatus()).toBe("done");
    expect(summary()).toMatch(/^Accepted\./);
  });
});

describe("what the lab says about its values", () => {
  async function at_(id: string) {
    await jump(id);
    return { kinds: honestyKinds(), texts: honestyTexts() };
  }

  it("the values it computes carry the toy-parameter label, and the constraints say they are simplified", async () => {
    await openTheatre();
    await pause();
    for (const id of ["witness", "constraints", "polynomials"]) {
      const { kinds, texts } = await at_(id);
      expect(kinds, id).toContain("toy");
      expect(opens(texts, "Toy parameters"), id).toBe(true);
    }
    const { texts } = await at_("constraints");
    expect(opens(texts, "Simplified constraints")).toBe(true);
    const column = document.querySelector("[data-hood-stage-view]")?.parentElement?.textContent;
    expect(column).toContain("The lab's shortcut");
    expect(column).toContain("only works on a 4x4 board");
    expect(column).toContain("A real circuit uses other checks");
  });

  it("curve points and pairings are labelled as drawn, not computed", async () => {
    await openTheatre();
    await pause();
    for (const id of ["proof", "public-inputs", "pairing"]) {
      const { kinds, texts } = await at_(id);
      expect(kinds, id).toContain("drawn");
      expect(opens(texts, "Drawn, not computed"), id).toBe(true);
    }
  });

  it("a size or a compute figure is a spec estimate with its section, or a placeholder marked as such", async () => {
    await openTheatre();
    await pause();
    const proof = await at_("proof");
    expect(proof.texts).toContain("Spec 15.4: 192 to 384 bytes");
    const pairing = await at_("pairing");
    expect(pairing.texts).toContain("Spec 15.4: about 80,000 to 120,000 compute units");
    expect(pairing.kinds).toContain("estimate");
    const delivery = await at_("delivery");
    expect(delivery.kinds).toEqual(expect.arrayContaining(["placeholder", "estimate"]));
    expect(delivery.texts).toContain("Spec 15.1: 1,232 bytes per transaction");
    expect(delivery.texts.find((t) => t.startsWith("Placeholder:"))).toContain("illustrative");
  });

  it("the stages state the toy parameters, what is drawn, and the spec estimates and placeholders, in their marks", async () => {
    await openTheatre();
    const { kinds, texts } = marksAcrossStages(groth16Track.stages.map((s) => s.id));
    for (const k of ["toy", "drawn", "estimate", "placeholder"]) expect(kinds.has(k), k).toBe(true);
    expect(opens(texts, "Toy parameters")).toBe(true);
    expect(opens(texts, "Drawn, not computed")).toBe(true);
  });

  it("the sample is stated as the puzzle's public side and the solution's private one", async () => {
    await openTheatre();
    const bench = document.querySelector('section[aria-label="The sample"]')?.textContent ?? "";
    expect(bench).toContain("Public: on-chain with the bounty");
    expect(bench).toContain("Private: stays in the browser");
  });
});

describe("the keyboard", () => {
  /** What Tab reaches, in document order: enabled, not removed from the tab order, not hidden. */
  function tabbables(): HTMLElement[] {
    return [
      ...document.querySelectorAll<HTMLElement>(
        "a[href], button, input, select, textarea, [tabindex]",
      ),
    ].filter((el) => {
      if ((el as HTMLButtonElement).disabled) return false;
      const tab = el.getAttribute("tabindex");
      if (tab !== null && Number(tab) < 0) return false;
      if (el.closest("[hidden], [inert], [aria-hidden=true]")) return false;
      if (el instanceof HTMLInputElement && el.type === "radio" && !el.checked) {
        // A radio group is one stop; the arrow keys move inside it.
        return false;
      }
      return true;
    });
  }

  it("reaches every control of the theatre: restart, previous, play, next, the speed group and each stage", async () => {
    measureBar(700);
    await openTheatre();
    await pause();
    await press("Next stage");
    await press("Next stage");
    const reached = tabbables();
    const names = reached.map((el) => el.getAttribute("aria-label") ?? "");
    for (const name of ["Restart", "Previous stage", "Play", "Next stage"])
      expect(names, name).toContain(name);
    for (const [i, stage] of stages.entries())
      expect(
        names.some((n) => n.startsWith(`Stage ${i + 1} of ${N}: ${stage.title}`)),
        stage.id,
      ).toBe(true);
    // The speed group: its chosen radio is a tab stop, and it is a native radio, so the arrows move it.
    const speed = within(screen.getByRole("radiogroup", { name: "Speed" })).getAllByRole("radio");
    expect(reached).toContain(speed.find((r) => (r as HTMLInputElement).checked));
    for (const r of speed) expect((r as HTMLInputElement).type).toBe("radio");
    // The proof system and the variation too.
    for (const group of ["Proof system", "Variation"]) {
      const radios = within(screen.getByRole("radiogroup", { name: group })).getAllByRole("radio");
      expect(radios.some((r) => reached.includes(r))).toBe(true);
    }
  });

  it("every control can take focus, and the play control keeps its name when it is the one focused", async () => {
    await openTheatre();
    await pause();
    await press("Next stage");
    for (const name of ["Restart", "Previous stage", "Play", "Next stage"]) {
      const el = control(name) as HTMLButtonElement;
      el.focus();
      expect(document.activeElement, name).toBe(el);
    }
    for (const stage of stages) {
      const b = railButton(stage.id) as HTMLButtonElement;
      b.focus();
      expect(document.activeElement, stage.id).toBe(b);
      expect(b.tabIndex).toBeGreaterThanOrEqual(0);
    }
  });

  it("the controls are buttons and radios, which the keyboard operates natively, not clickable text", async () => {
    measureBar(700);
    await openTheatre();
    const playback = screen.getByRole("group", { name: "Playback" });
    const buttons = within(playback).getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Restart",
      "Previous stage",
      "Pause",
      "Next stage",
      "Pause stage",
    ]);
    for (const b of buttons) {
      expect(b.tagName).toBe("BUTTON");
      expect((b as HTMLButtonElement).type).toBe("button");
    }
    expect(control("Pause")?.getAttribute("aria-pressed")).toBe("true");
  });
});
