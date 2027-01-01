/**
 * The STARK track in the Proof lab, `/lab?system=stark` (spec 8, "Under the
 * hood" STARK bullet and "Proof lab"): the 17 stages in order, each with its
 * drawing, its plain words and a text equivalent; the toy-parameter, fixed-seed
 * and "drawn, not computed" labels; the two failure variations, each failing at
 * its stage with the later stages not reached; and the verification stages
 * naming what they check. The whole app is mounted with its real routes, and
 * the frame loop alone runs on a fake clock, so the lab's time is exact.
 */

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { labInput, SAMPLE_WALLET_A, SAMPLE_WALLET_B } from "../../src/features/hood/sample.ts";
import { starkTrack } from "../../src/features/hood/stark/track.ts";
import type { StarkRun } from "../../src/features/hood/stark/types.ts";
import { act, mountApp } from "../helpers/app.tsx";
import {
  advance,
  control,
  drawingText,
  fakeFrames,
  honestyKinds,
  honestyTexts,
  marksAcrossStages,
  opens,
  railButton,
  railStatuses,
  setReducedMotion,
  settle,
  shownStage,
  shownStatus,
  shownSvg,
  waitFor,
} from "./helpers.tsx";

// A loaded machine is slow to mount the whole app: the time is not what is tested.
vi.setConfig({ testTimeout: 180_000 });

/** The 17 stages of spec 8 for a STARK, in order. */
const IDS = [
  "statement",
  "trace",
  "lde",
  "trace-commitment",
  "quotient",
  "out-of-domain",
  "deep",
  "fri",
  "grinding",
  "queries",
  "proof",
  "upload",
  "verify-transcript",
  "verify-grinding",
  "verify-folds",
  "verify-paths",
  "verdict",
];
const N = IDS.length;

beforeEach(() => {
  setReducedMotion(false);
  fakeFrames();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

async function openStark(): Promise<void> {
  await mountApp("/lab?system=stark");
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
  });
}

const radio = (group: string, name: string) =>
  within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { name });
const choose = async (group: string, name: string) => {
  await act(async () => {
    fireEvent.click(radio(group, name));
  });
};
const press = async (name: string) => {
  const el = control(name);
  if (!el) throw new Error(`no control named ${name}`);
  await act(async () => {
    fireEvent.click(el);
  });
  await settle();
};
const jump = async (id: string) => {
  const b = railButton(id);
  if (!b) throw new Error(`stage ${id} cannot be jumped to`);
  await act(async () => {
    fireEvent.click(b);
  });
  await settle();
};
const pause = async () => {
  if (control("Pause")) await press("Pause");
};
const summary = () => document.querySelector("[data-hood-summary]")?.textContent ?? "";
const view = () => document.querySelector("[data-hood-stage-view]")?.textContent ?? "";
/** The column beside the drawing: the summary, its notes, the facts. */
const column = () =>
  document.querySelector("[data-hood-summary]")?.parentElement?.textContent ?? "";

/** Chooses a variation and waits for its run to replace the one on screen, paused on `id`. */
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

describe("the 17 stages, in the order of the spec", () => {
  it("the rail lists the statement, the prover's nine stages, the proof, the upload, the four groups of the verifier's checks and the verdict", async () => {
    await openStark();
    expect(Object.keys(railStatuses())).toEqual(IDS);
    expect(IDS).toHaveLength(17);
    expect(document.querySelector("[data-hood-system]")?.getAttribute("data-hood-system")).toBe(
      "stark",
    );
    expect((radio("Proof system", "STARK") as HTMLInputElement).checked).toBe(true);
  });

  /**
   * The usual name of each stage, words its plain-words line must carry, and words its text
   * equivalent must. All of it follows the STARK bullet of spec 8.
   */
  const EXPECTED: Array<{ id: string; title: RegExp; words: RegExp[]; desc: RegExp[] }> = [
    {
      id: "statement",
      title: /^The statement$/,
      words: [
        /givens/,
        /wallet/,
        /are the public inputs/,
        /the private input/,
        /stays in this browser/,
        /only the proof is sent/,
      ],
      desc: [/private input/, /public inputs/, /Fiat–Shamir transcript/, /Only the proof leaves/],
    },
    {
      id: "trace",
      title: /^Execution trace$/,
      words: [/table called the execution trace/, /one row per step/, /16 rows/],
      desc: [/table of 16 rows/, /4 columns|four columns/, /12 constraints/, /82 checks hold/],
    },
    {
      id: "lde",
      title: /^Low-degree extension$/,
      words: [/low-degree extension/, /64 new points/, /salt/, /hiding mode/],
      desc: [/interpolated/, /64 points/, /blowup 4/, /salt/, /fixed seed/],
    },
    {
      id: "trace-commitment",
      title: /^Trace commitment$/,
      words: [/Merkle tree/, /salt/, /root is the commitment/],
      desc: [/SHA-256 of 0x00/, /salt/, /SHA-256 of 0x01/, /root/, /absorbed into the transcript/],
    },
    {
      id: "quotient",
      title: /^Composition and quotient$/,
      words: [
        /merged into one (curve|polynomial), the composition polynomial C/,
        /the quotient Q/,
        /x¹⁶ − 1/,
      ],
      desc: [/12 constraints/, /quotient Q/, /remainder zero/, /Q₀/, /root/],
    },
    {
      id: "out-of-domain",
      title: /^Out-of-domain evaluations$/,
      words: [/random point, ζ/, /out of domain/, /C\(ζ\) = Q\(ζ\)·\(ζ¹⁶ − 1\)/],
      desc: [/ζ = \d+/, /11 values/, /They agree/],
    },
    {
      id: "deep",
      title: /^DEEP composition$/,
      words: [
        /DEEP composition/,
        /one (curve|polynomial), D/,
        /weighted by a random number λ/,
        /The next stage, FRI/,
      ],
      desc: [/λ = \d+/, /11 openings/, /degree/],
    },
    {
      id: "fri",
      title: /^FRI folding$/,
      words: [
        /halves the number of values/,
        /fresh random number β/,
        /committed with a Merkle tree/,
        /constant/,
      ],
      desc: [
        /f′\(x²\) = \(f\(x\) \+ f\(−x\)\)\/2 \+ β · \(f\(x\) − f\(−x\)\) \/ \(2x\)/,
        /round 3/,
        /final layer/,
      ],
    },
    {
      id: "grinding",
      title: /^Grinding$/,
      words: [/nonce/, /8 zero bits/, /queries, drawn next/],
      desc: [/[Nn]once \d+ is the first/, /8 zero bits/, /absorbed into the transcript/],
    },
    {
      id: "queries",
      title: /^Query openings$/,
      words: [/4 random query positions/, /Merkle path/, /every FRI round|FRI round/],
      desc: [/4 query positions/, /siblings/, /climbs to its tree's root/],
    },
    {
      id: "proof",
      title: /^Commitments, evaluations and openings$/,
      words: [
        /the commitments \(two Merkle roots\)/,
        /the evaluations at the out-of-domain point/,
        /final polynomial/,
        /FRI roots/,
        /final layer/,
        /query openings/,
        /bytes/,
      ],
      desc: [
        /Trace and quotient commitments/,
        /Out-of-domain evaluations/,
        /Final polynomial/,
        /Query openings with Merkle paths/,
        /\d+ B/,
      ],
    },
    {
      id: "upload",
      title: /^Upload in parts$/,
      words: [/1,232 bytes/, /parts of at most 967 bytes/, /upload account/, /deposit/],
      desc: [
        /toy proof is cut into \d+ parts of at most 967 bytes/,
        /upload account that belongs to this solver and bounty/,
        /nothing is sent/,
      ],
    },
    {
      id: "verify-transcript",
      title: /^Transcript and out-of-domain check$/,
      words: [
        /One transaction now checks the whole proof/,
        /replaying the transcript/,
        /public inputs/,
        /wallet/,
        /C\(ζ\) = Q\(ζ\)·\(ζ¹⁶ − 1\)/,
      ],
      desc: [
        /group 1 of 4 of the verifier's checks/,
        /All four groups run inside one transaction/,
        /Proof layout: passes/,
      ],
    },
    {
      id: "verify-grinding",
      title: /^Grinding check$/,
      words: [/nonce/, /single hash/, /zero bits/],
      desc: [/group 2 of 4 of the verifier's checks/, /counts the zero bits/, /Grinding: passes/],
    },
    {
      id: "verify-folds",
      title: /^Folding check$/,
      words: [/each of the 4 queries/, /works out D from the opened rows/, /every fold/],
      desc: [
        /group 3 of 4 of the verifier's checks/,
        /follows each query/,
        /Final polynomial has degree below 1: passes/,
      ],
    },
    {
      id: "verify-paths",
      title: /^Merkle path check$/,
      words: [/Merkle path/, /committed root/, /records the winner and pays the prize/],
      desc: [
        /group 4 of 4 of the verifier's checks/,
        /compares the result with the committed root/,
        /Query 0: extended trace row/,
      ],
    },
    {
      id: "verdict",
      title: /^The verdict$/,
      words: [/^Accepted/, /records the solver as a winner/, /pays one prize/],
      desc: [/accepted/, /winner record/],
    },
  ];

  it("the statement's words call the givens and the wallet the public inputs, and the solution the private input", async () => {
    await openStark();
    await pause();
    await jump("statement");
    expect(summary()).toMatch(/public inputs/);
    expect(summary()).toMatch(/private input/);
  });

  it("the quotient stage's words name the quotient", async () => {
    await openStark();
    await pause();
    await jump("quotient");
    expect(summary()).toMatch(/quotient/);
  });

  it("each stage has its drawing, its plain words and a text equivalent", async () => {
    await openStark();
    await pause();
    expect(EXPECTED.map((e) => e.id)).toEqual(IDS);
    for (const e of EXPECTED) {
      await jump(e.id);
      expect(shownStage()).toBe(e.id);
      const title = document.querySelector("[data-hood-title]")?.textContent ?? "";
      expect(title, e.id).toMatch(e.title);
      // Plain words beside the drawing: a line or two.
      const words = summary();
      expect(words.length, `${e.id} words`).toBeGreaterThan(40);
      expect(words.length, `${e.id} words`).toBeLessThan(700);
      for (const w of e.words) expect(words, `${e.id} words`).toMatch(w);
      // The drawing: an image with a title and a description, both read by name.
      const svg = shownSvg() as SVGElement;
      expect(svg, e.id).not.toBeNull();
      expect(svg.getAttribute("role")).toBe("img");
      expect(svg.querySelector("title")?.textContent, e.id).toBe(title);
      expect(svg.querySelector("desc")?.textContent?.length, e.id).toBeGreaterThan(40);
      const labelledby = (svg.getAttribute("aria-labelledby") ?? "").split(/\s+/);
      expect(labelledby, e.id).toHaveLength(2);
      expect(labelledby.map((id) => document.getElementById(id)?.tagName.toLowerCase())).toEqual([
        "title",
        "desc",
      ]);
      const text = drawingText();
      expect(text?.title, e.id).toBe(title);
      for (const d of e.desc) expect(text?.desc, `${e.id} desc`).toMatch(d);
      // Drawn: more than the two text nodes, so the stage is not text alone.
      expect(
        svg.querySelectorAll("path, rect, circle, line, ellipse, polygon").length,
        e.id,
      ).toBeGreaterThan(3);
    }
  });

  it("every drawing has an id of its own: no two stages share one, so a name never points at another stage's text", async () => {
    await openStark();
    await pause();
    const used = new Set<string>();
    for (const id of IDS) {
      await jump(id);
      const svg = shownSvg() as SVGElement;
      for (const ref of (svg.getAttribute("aria-labelledby") ?? "").split(/\s+/)) {
        expect(used.has(ref), `${id} reuses ${ref}`).toBe(false);
        used.add(ref);
      }
    }
  });

  it("the stages play in order from the first, each resting on its drawing, to the verdict", async () => {
    await openStark();
    const seen: string[] = [];
    for (let t = 0; t < 600_000; t += 500) {
      await advance(500);
      const stage = shownStage() as string;
      if (seen.at(-1) !== stage) seen.push(stage);
      if (stage === "verdict" && railStatuses().verdict === "done") break;
    }
    expect(seen).toEqual(IDS);
    expect(Object.values(railStatuses())).toEqual(Array(N).fill("done"));
  });

  it("a step forward and a step back move one stage through all 17, show it whole, and are disabled at the ends", async () => {
    await openStark();
    await pause();
    expect(control("Previous stage")?.getAttribute("aria-disabled")).toBe("true");
    for (let i = 1; i < N; i++) {
      await press("Next stage");
      expect(shownStage()).toBe(IDS[i]);
      expect(shownStatus()).toBe("done");
    }
    expect(control("Next stage")?.getAttribute("aria-disabled")).toBe("true");
    for (let i = N - 2; i >= 0; i--) {
      await press("Previous stage");
      expect(shownStage()).toBe(IDS[i]);
    }
    const announce = document.querySelector("[data-hood-announce]") as HTMLElement;
    expect(announce.textContent).toBe("Stage 1 of 17: The statement, done.");
  });

  it("the list names each stage by number, title and state", async () => {
    await openStark();
    await pause();
    const titles = [
      "The statement",
      "Execution trace",
      "Low-degree extension",
      "Trace commitment",
      "Composition and quotient",
      "Out-of-domain evaluations",
      "DEEP composition",
      "FRI folding",
      "Grinding",
      "Query openings",
      "Commitments, evaluations and openings",
      "Upload in parts",
      "Transcript and out-of-domain check",
      "Grinding check",
      "Folding check",
      "Merkle path check",
      "The verdict",
    ];
    const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    IDS.forEach((id, i) => {
      expect(railButton(id)?.getAttribute("aria-label"), id).toMatch(
        new RegExp(`^Stage ${i + 1} of 17: ${escapeRe(titles[i] as string)}, (now|done|not yet)$`),
      );
    });
  });
});

describe("what the lab says about its values", () => {
  async function labelsAt(id: string) {
    await jump(id);
    return { kinds: honestyKinds(), texts: honestyTexts() };
  }
  const seedOf = async () => {
    const run = (await starkTrack.prepare(labInput("valid"))) as StarkRun;
    return run.hidingSeed.seed;
  };

  it("every stage the lab computes carries the toy-parameter label", async () => {
    await openStark();
    await pause();
    for (const id of IDS.filter((i) => i !== "verdict")) {
      const { kinds, texts } = await labelsAt(id);
      expect(kinds, id).toContain("toy");
      expect(opens(texts, "Toy parameters"), id).toBe(true);
    }
  });

  it("the trace says its constraints are simplified, and the page says the toy field is 257 elements and a real configuration chooses its own", async () => {
    await openStark();
    await pause();
    const trace = await labelsAt("trace");
    expect(opens(trace.texts, "Simplified constraints")).toBe(true);
    await jump("lde");
    expect(column()).toMatch(/arithmetic modulo 257/);
    expect(column()).toMatch(/real Plonky3 configuration/);
    await jump("trace-commitment");
    expect(column()).toMatch(/SHA-256/);
    expect(column()).toMatch(/real Plonky3 configuration chooses its own hash/);
    await jump("out-of-domain");
    expect(column()).toMatch(/first 4 bytes of SHA-256 of the transcript state, modulo 257/);
  });

  it("the fixed seed is stated on every stage that uses it, with its value, and the value is the one the salts come from", async () => {
    const seed = await seedOf();
    await openStark();
    await pause();
    for (const id of ["lde", "trace-commitment", "quotient", "queries"]) {
      const { kinds, texts } = await labelsAt(id);
      expect(kinds, id).toContain("fixed-seed");
      expect(opens(texts, `Fixed seed: ${seed}`), id).toBe(true);
    }
    // The extension's text equivalent states it too, with a salt it drew.
    await jump("lde");
    expect(drawingText()?.desc).toContain(`fixed seed "${seed}"`);
    expect(column()).toMatch(/Each stretched row also gets a salt/);
    expect(document.querySelector("main")?.textContent).toContain(seed);
    // A stage with no salt does not claim one.
    for (const id of ["out-of-domain", "deep", "fri", "grinding"]) {
      expect((await labelsAt(id)).kinds, id).not.toContain("fixed-seed");
    }
  });

  it("the upload is labelled as drawn, not computed: the lab sends nothing", async () => {
    await openStark();
    await pause();
    const { kinds, texts } = await labelsAt("upload");
    expect(kinds).toContain("drawn");
    expect(opens(texts, "Drawn, not computed")).toBe(true);
    expect(drawingText()?.desc).toMatch(/The lab draws these transactions; nothing is sent/);
  });

  it("a size or a compute figure is marked as measured, with what was measured", async () => {
    await openStark();
    await pause();
    const proof = await labelsAt("proof");
    expect(proof.texts).toContain("Measured: 47,092 bytes for a typical real proof");
    expect(proof.kinds).toContain("measured");
    for (const id of ["verify-transcript", "verify-grinding", "verify-folds", "verify-paths"]) {
      const { texts, kinds } = await labelsAt(id);
      expect(kinds, id).toContain("measured");
      expect(texts, id).toContain(
        "Measured: about 509,000 compute units for the whole transaction, on the devnet build. It changes a little with each proof.",
      );
    }
  });

  it("the stages say the toy parameters and the fixed seed, in their marks", async () => {
    await openStark();
    const { kinds, texts } = marksAcrossStages(starkTrack.stages.map((s) => s.id));
    expect(kinds.has("toy")).toBe(true);
    expect(kinds.has("fixed-seed")).toBe(true);
    expect(opens(texts, "Toy parameters")).toBe(true);
    expect(texts.some((t) => t.startsWith("Fixed seed: "))).toBe(true);
  });

  it("the lab uses the lab's two fixed sample wallets and no others", async () => {
    await openStark();
    await choose("Variation", "Copied proof");
    const found: string[] = [];
    for (const el of document.querySelectorAll("main *")) {
      if (el.children.length > 0) continue;
      for (const run of el.textContent?.match(/[1-9A-HJ-NP-Za-km-z]{32,}/g) ?? []) found.push(run);
    }
    expect(found.sort()).toEqual([SAMPLE_WALLET_A, SAMPLE_WALLET_B].sort());
  });
});

describe("a wrong solution: the prover stops at the trace", () => {
  async function wrong() {
    await openStark();
    await switchTo("Wrong solution", "trace", /breaks/);
  }

  it("the trace fails, naming the first constraint it breaks and the cell, and says no valid proof can exist", async () => {
    await wrong();
    expect(shownStage()).toBe("trace");
    expect(shownStatus()).toBe("failed");
    expect(summary()).toMatch(
      /trace row 5, the cell at row 2, column 2, breaks “Box holds 1\.\.4”/,
    );
    expect(summary()).toMatch(/No valid trace exists, so no valid proof can be made/);
    expect(drawingText()?.desc).toMatch(/stops at trace row 5/);
    expect(drawingText()?.desc).toMatch(/no valid proof can exist/);
    expect(
      document.querySelector('[aria-label="A wrong solution: 4 appears twice in row 2"]'),
    ).not.toBeNull();
    expect(column()).toMatch(/Breaks.*row 5/);
  });

  it("no stage after the trace is reached: they are marked not reached, and none can be jumped to", async () => {
    await wrong();
    await press("Next stage");
    expect(shownStage()).toBe("verdict");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    const expected: Record<string, string> = {
      statement: "done",
      trace: "failed",
      verdict: "failed",
    };
    expect(railStatuses()).toEqual(
      Object.fromEntries(IDS.map((id) => [id, expected[id] ?? "not-reached"])),
    );
    for (const id of IDS.slice(2, -1)) expect(railButton(id), id).toBeNull();
    expect(railButton("trace")).not.toBeNull();
    expect(summary()).toMatch(/no valid witness, so no valid proof can exist/);
    expect(summary()).toContain("Nothing is sent and no fee is paid");
    expect(view()).toContain("No proof");
    expect((document.querySelector("[data-hood-announce]") as HTMLElement).textContent).toBe(
      "Stage 17 of 17: The verdict, failed.",
    );
  });

  it("played from the start it goes statement, trace, verdict and stops there", async () => {
    await wrong();
    await press("Restart");
    const seen: string[] = [];
    for (let t = 0; t < 120_000; t += 500) {
      await advance(500);
      const stage = shownStage() as string;
      if (seen.at(-1) !== stage) seen.push(stage);
    }
    expect(seen).toEqual(["statement", "trace", "verdict"]);
    expect(railStatuses().trace).toBe("failed");
    expect(railStatuses().upload).toBe("not-reached");
    expect(railStatuses()["verify-transcript"]).toBe("not-reached");
  });

  it("the valid sample passes the same stage: the trace checks hold and no breakage is named", async () => {
    await openStark();
    await pause();
    await jump("trace");
    expect(summary()).not.toMatch(/breaks/);
    expect(shownStatus()).toBe("done");
    expect(drawingText()?.desc).toMatch(/All 82 checks hold/);
  });
});

describe("a copied proof: it fails in the first group, at the out-of-domain check", () => {
  async function copied() {
    await openStark();
    await switchTo("Copied proof", "verify-transcript", /wallet B/);
  }

  it("is a proof made for wallet A and sent from wallet B, two fixed sample addresses", async () => {
    await copied();
    const a = document.querySelector('[data-sample-wallet="Wallet A"]') as HTMLElement;
    const b = document.querySelector('[data-sample-wallet="Wallet B"]') as HTMLElement;
    expect(a.querySelector("code")?.textContent).toBe(SAMPLE_WALLET_A);
    expect(b.querySelector("code")?.textContent).toBe(SAMPLE_WALLET_B);
    expect(a.textContent).toContain("The proof is made for");
    expect(b.textContent).toContain("It is sent from");
  });

  it("every stage up to the upload is done, the first group fails, and the later groups are not reached", async () => {
    await copied();
    await jump("verify-transcript");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    const statuses = railStatuses();
    for (const id of IDS.slice(0, 12)) expect(statuses[id], id).toBe("done");
    expect(statuses["verify-transcript"]).toBe("failed");
    await press("Next stage").catch(() => undefined);
    await waitFor(() => expect(railStatuses().verdict).not.toBe("upcoming"));
    const after = railStatuses();
    for (const id of ["verify-grinding", "verify-folds", "verify-paths"])
      expect(after[id], id).toBe("not-reached");
    expect(after.verdict).toBe("failed");
    for (const id of ["verify-grinding", "verify-folds", "verify-paths"])
      expect(railButton(id), id).toBeNull();
  });

  it("the first group says what failed: the out-of-domain equation fails, the transcripts part at the wallet, and ζ differs", async () => {
    await copied();
    await jump("verify-transcript");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    expect(summary()).toMatch(/Here wallet B, .*, signed, but the proof was made for wallet A/);
    const m = summary().match(/the program draws ζ = (\d+) where the browser drew (\d+)/);
    expect(m, summary()).not.toBeNull();
    expect(m?.[1]).not.toBe(m?.[2]);
    expect(drawingText()?.desc).toMatch(/Out-of-domain check: fails/);
    expect(drawingText()?.desc).toMatch(
      /transcripts diverge at event \d+, the wallet \(public input\)/,
    );
    expect(summary()).toMatch(/C\(ζ\) = \d+ while Q\(ζ\)·\(ζ¹⁶ − 1\) = \d+/);
  });

  it("the verdict says the out-of-domain check fails, because the program builds the public inputs from the wallet that sends", async () => {
    await copied();
    await jump("verify-transcript");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    await press("Next stage");
    expect(shownStage()).toBe("verdict");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    expect(summary()).toMatch(/^The out-of-domain check fails\./);
    expect(view()).toContain("Rejected");
    expect(summary()).toMatch(
      /[Tt]he program builds the public inputs from the wallet that sends the proof/,
    );
  });

  it("an honest run's first group passes: the equation holds, ζ is the prover's, and the verdict is accepted", async () => {
    await openStark();
    await pause();
    await jump("verify-transcript");
    expect(shownStatus()).toBe("done");
    expect(summary()).not.toMatch(/wallet B/);
    expect(drawingText()?.desc).toMatch(/Out-of-domain check: passes/);
    await jump("verdict");
    expect(summary()).toMatch(/^Accepted\./);
    expect(shownStatus()).toBe("done");
  });
});

describe("a valid run", () => {
  it("reaches the verdict, accepted, with every stage done", async () => {
    await openStark();
    await advance(600_000);
    expect(Object.values(railStatuses())).toEqual(Array(N).fill("done"));
    expect(shownStage()).toBe("verdict");
    expect(summary()).toMatch(/^Accepted/);
    expect(view()).toContain("Accepted");
    expect(control("Play")).not.toBeNull();
  });
});

describe("the groups of checks name what they check", () => {
  it("group 1: the transcript with the public inputs absorbed, and the out-of-domain point", async () => {
    await openStark();
    await pause();
    await jump("verify-transcript");
    const words = summary();
    expect(words).toMatch(/transcript/);
    expect(words).toMatch(/public inputs, the givens and the signer's wallet/);
    expect(words).toMatch(/out-of-domain point/);
    expect(drawingText()?.desc).toMatch(/Proof layout: passes; Out-of-domain check: passes/);
  });

  it("group 2: the grinding, by one hash of the transcript and the nonce", async () => {
    await openStark();
    await pause();
    await jump("verify-grinding");
    expect(summary()).toMatch(/single hash/);
    expect(summary()).toMatch(/zero bits/);
    expect(drawingText()?.desc).toMatch(/Grinding: passes/);
  });

  it("group 3: each query folded through every round to the final polynomial, of degree below 1, with the constant the folds end in", async () => {
    await openStark();
    await pause();
    await jump("verify-folds");
    const desc = drawingText()?.desc ?? "";
    for (const q of [0, 1, 2, 3]) {
      expect(desc, `query ${q}`).toMatch(
        new RegExp(`Query ${q}: combined value at x = \\d+: passes`),
      );
      for (const r of [0, 1, 2])
        expect(desc, `query ${q} round ${r}`).toContain(
          `Query ${q}: fold of round ${r} into round ${r + 1}: passes`,
        );
      expect(desc).toContain(`Query ${q}: fold of round 3 into the final layer: passes`);
    }
    expect(desc).toMatch(/Final polynomial has degree below 1: passes/);
    expect(summary()).toMatch(/For each of the 4 queries/);
    // The constant is the one FRI ended on.
    const constant = summary().match(/here the constant (\d+)/)?.[1];
    expect(constant).toBeDefined();
    await jump("fri");
    expect(summary()).toContain(`all ${constant}: a constant`);
  });

  it("group 4: every opened row and pair of each query climbs its Merkle path to the committed root", async () => {
    await openStark();
    await pause();
    await jump("verify-paths");
    const desc = drawingText()?.desc ?? "";
    for (const q of [0, 1, 2, 3]) {
      expect(desc, `query ${q}`).toMatch(new RegExp(`Query ${q}: extended trace row \\d+: passes`));
      expect(desc, `query ${q}`).toMatch(new RegExp(`Query ${q}: quotient row \\d+: passes`));
      for (const r of [0, 1, 2, 3])
        expect(desc, `query ${q}`).toMatch(
          new RegExp(`Query ${q}: FRI round ${r} pair \\d+: passes`),
        );
    }
    expect(summary()).toMatch(
      /goes up its Merkle path, hash by hash, and must arrive at the committed root/,
    );
  });
});

describe("the lab touches nothing outside itself", () => {
  it("opening, playing and switching the STARK variations makes no request and creates no world", async () => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", (input: unknown) => {
      requests.push(`fetch ${String(input)}`);
      return Promise.reject(new Error("no network in the lab"));
    });
    localStorage.clear();
    await openStark();
    await advance(60_000);
    for (const v of ["Wrong solution", "Copied proof", "Valid"]) {
      await choose("Variation", v);
      await advance(2_000);
    }
    expect(requests).toEqual([]);
    expect(Object.keys(localStorage).filter((k) => k.includes("sim"))).toEqual([]);
  });
});
