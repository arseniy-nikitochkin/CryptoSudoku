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
  "verify-queries",
  "verify-final",
  "final-transaction",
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
  it("the rail lists the statement, the prover's nine stages, the proof, the upload, the three verification stages, the final transaction and the verdict", async () => {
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
      title: /^Chunked upload$/,
      words: [/1,232 bytes/, /chunks of 960 bytes/, /buffer account bound to the signer/],
      desc: [
        /chunks of at most 960 bytes/,
        /buffer account bound to the signer/,
        /nothing is sent/,
      ],
    },
    {
      id: "verify-transcript",
      title: /^Step 1: transcript, grinding and out-of-domain check$/,
      words: [
        /replays the transcript/,
        /public inputs/,
        /wallet/,
        /C\(ζ\) = Q\(ζ\)·\(ζ¹⁶ − 1\)/,
        /grinding/,
      ],
      desc: [
        /Verification step 1 of 8/,
        /Transcript, grinding and out-of-domain check/,
        /1,200,000/,
        /illustrative/,
      ],
    },
    {
      id: "verify-queries",
      title: /^Steps 2 to 7: queries, in 6 batches$/,
      words: [
        /Steps 2 to 7/,
        /4 queries/,
        /path/,
        /D matches the opened rows/,
        /every FRI round was folded correctly/,
      ],
      desc: [/Steps 2 to 7 of 8/, /6 batches/],
    },
    {
      id: "verify-final",
      title: /^Step 8: final polynomial$/,
      words: [/final layer/, /degree below 1/],
      desc: [/Verification step 8 of 8/, /Final polynomial/, /degree below 1/],
    },
    {
      id: "final-transaction",
      title: /^Final transaction$/,
      words: [/records the winner/, /pays one prize/],
      desc: [/records .* as a winner/, /pays the share from the bounty's vault/],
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
      "Chunked upload",
      "Step 1: transcript, grinding and out-of-domain check",
      "Steps 2 to 7: queries, in 6 batches",
      "Step 8: final polynomial",
      "Final transaction",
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
    for (const id of IDS.filter((i) => i !== "final-transaction" && i !== "verdict")) {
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

  it("the upload and the final transaction are labelled as drawn, not computed: the lab sends nothing", async () => {
    await openStark();
    await pause();
    for (const id of ["upload", "final-transaction"]) {
      const { kinds, texts } = await labelsAt(id);
      expect(kinds, id).toContain("drawn");
      expect(opens(texts, "Drawn, not computed"), id).toBe(true);
    }
    await jump("final-transaction");
    expect(drawingText()?.desc).toMatch(/The lab draws this transaction; nothing is sent/);
  });

  it("a size or a compute figure is a spec estimate with its section, or a placeholder marked as such", async () => {
    await openStark();
    await pause();
    const proof = await labelsAt("proof");
    expect(proof.texts).toContain("Spec 15.4: kilobytes to about a hundred kilobytes");
    expect(proof.kinds).toContain("estimate");
    for (const id of ["verify-transcript", "verify-queries", "verify-final"]) {
      const { texts, kinds } = await labelsAt(id);
      expect(kinds, id).toEqual(expect.arrayContaining(["placeholder", "estimate"]));
      expect(
        texts.find((t) => t.startsWith("Placeholder:")),
        id,
      ).toContain("compute units per step");
      expect(texts, id).toContain(
        "Spec 15.7: about 9.4 million compute units in all, the target of an unfinished verifier",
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

describe("a copied proof: it fails at step 1, at the out-of-domain check", () => {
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

  it("every stage up to the upload is done, step 1 fails, and the later verification stages and the final transaction are not reached", async () => {
    await copied();
    await jump("verify-transcript");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    const statuses = railStatuses();
    for (const id of IDS.slice(0, 12)) expect(statuses[id], id).toBe("done");
    expect(statuses["verify-transcript"]).toBe("failed");
    await press("Next stage").catch(() => undefined);
    await waitFor(() => expect(railStatuses().verdict).not.toBe("upcoming"));
    const after = railStatuses();
    expect(after["verify-queries"]).toBe("not-reached");
    expect(after["verify-final"]).toBe("not-reached");
    expect(after["final-transaction"]).toBe("not-reached");
    expect(after.verdict).toBe("failed");
    for (const id of ["verify-queries", "verify-final", "final-transaction"])
      expect(railButton(id), id).toBeNull();
  });

  it("step 1 says what failed: the out-of-domain equation fails, the transcripts part at the wallet, and ζ differs", async () => {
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

  it("the verdict says the out-of-domain check fails at step 1, because the program builds the public inputs from the wallet that sends", async () => {
    await copied();
    await jump("verify-transcript");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    await press("Next stage");
    expect(shownStage()).toBe("verdict");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    expect(summary()).toMatch(/The out-of-domain check fails at step 1/);
    expect(view()).toContain("Rejected");
    expect(summary()).toMatch(
      /[Tt]he program builds the public inputs from the wallet that sends the proof/,
    );
  });

  it("an honest run's step 1 passes: the equation holds, ζ is the prover's, and the verdict is accepted", async () => {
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

describe("the verification stages name what they check", () => {
  it("step 1: the transcript with the public inputs absorbed, the grinding and the out-of-domain point", async () => {
    await openStark();
    await pause();
    await jump("verify-transcript");
    const words = summary();
    expect(words).toMatch(/transcript/);
    expect(words).toMatch(/public inputs, the givens and the signer's wallet/);
    expect(words).toMatch(/out-of-domain point/);
    expect(words).toMatch(/grinding/);
    expect(drawingText()?.desc).toMatch(
      /Proof layout: passes; Out-of-domain check: passes; Grinding: passes/,
    );
  });

  it("steps 2 to 7: the six query batches, each named with its topic, in order", async () => {
    await openStark();
    await pause();
    await jump("verify-queries");
    const desc = drawingText()?.desc ?? "";
    const batches = [
      /step 2, queries, batch 1 of 6: the extended trace's rows and paths/,
      /step 3, queries, batch 2 of 6: the quotient's rows and paths/,
      /step 4, queries, batch 3 of 6: D\(x\) against FRI round 0/,
      /step 5, queries, batch 4 of 6: FRI round 1's pairs and paths; fold 0 → 1/,
      /step 6, queries, batch 5 of 6: FRI round 2's pairs and paths; fold 1 → 2/,
      /step 7, queries, batch 6 of 6: FRI round 3's pairs and paths; fold 2 → 3/,
    ];
    let at = -1;
    for (const b of batches) {
      const m = desc.match(b);
      expect(m, b.source).not.toBeNull();
      expect(m?.index as number, b.source).toBeGreaterThan(at);
      at = m?.index as number;
    }
    expect(desc).not.toMatch(/step 8/);
    expect(summary()).toMatch(/4 queries/);
  });

  it("step 8: the final polynomial, degree below 1, with the constant the folds end in", async () => {
    await openStark();
    await pause();
    await jump("verify-final");
    expect(summary()).toMatch(/final polynomial has degree below 1: all 4 are \d+/);
    expect(drawingText()?.desc).toMatch(/Final polynomial has degree below 1: passes/);
    // The constant is the one FRI ended on.
    const constant = summary().match(/all 4 are (\d+)/)?.[1];
    await jump("fri");
    expect(summary()).toContain(`all ${constant}: a constant`);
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
