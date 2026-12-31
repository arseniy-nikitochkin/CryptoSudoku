/**
 * The PLONK track in the Proof lab, `/lab?system=plonk` (spec 8, "Under the
 * hood" PLONK bullet and "Proof lab"): the stages in order, each with its
 * drawing, its plain words and a text equivalent; the toy, simplified and
 * "drawn, not computed" labels; the two failure variations, each failing at
 * its stage with the later stages not reached; and the estimate rules of 15.4
 * and 15.8. The values the page shows are compared with ones recomputed in
 * `plonk-reference.ts`. The whole app is mounted with its real routes, and the
 * frame loop alone runs on a fake clock, so the lab's time is exact.
 */

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { labInput, SAMPLE_WALLET_A, SAMPLE_WALLET_B } from "../../src/features/hood/sample.ts";
import { plonkTrack } from "../../src/features/hood/tracks/plonk/track.ts";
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
import {
  copyGroups,
  gateResult,
  publicInputAt,
  referenceTable,
  replayTranscript,
  walletOf,
} from "./plonk-reference.ts";

/**
 * `docs/compute.md`, scheme 4 (PLONK, gnark): the whole `submit_proof_sol`
 * the app shows for 4x4 (also in `tests/chain/scheme-figures.test.ts`).
 */
const DOCS_PLONK_SUBMIT_UNITS = { 2: 382_487, 3: 409_138 } as const;

// A loaded machine is slow to mount the whole app: the time is not what is tested.
vi.setConfig({ testTimeout: 180_000 });

/** The stages of spec 8 for a PLONK, in order. */
const IDS = [
  "statement",
  "gates",
  "round-1",
  "round-2",
  "round-3",
  "round-4",
  "round-5",
  "proof",
  "delivery",
  "transcript",
  "combine",
  "pairing",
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

async function openPlonk(): Promise<void> {
  await mountApp("/lab?system=plonk");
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
    if (
      !ready.test(`${summary()} ${drawingText()?.desc ?? ""}`) ||
      shownStage() !== id ||
      control("Pause")
    )
      throw new Error(`the ${variation} run has not replaced the one before`);
  });
  await pause();
}

/** What the page says about the sample's values, recomputed here. */
function reference(variation: "valid" | "wrong-solution" | "copied-proof") {
  const input = labInput(variation);
  const table = referenceTable(input.givens, input.solution, input.prover);
  return { input, table };
}

describe("the stages, in the order of spec 8", () => {
  it("the rail lists the statement, the gate table, five prover rounds, the proof, its delivery, the three on-chain stages and the verdict", async () => {
    await openPlonk();
    expect(Object.keys(railStatuses())).toEqual(IDS);
    expect(document.querySelector("[data-hood-system]")?.getAttribute("data-hood-system")).toBe(
      "plonk",
    );
    expect((radio("Proof system", "PLONK") as HTMLInputElement).checked).toBe(true);
    expect(document.querySelector("main")?.textContent).not.toContain("This track is being built");
  });

  /** The usual name of each stage, and words its plain-words line and text equivalent must carry. */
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
      desc: [/private input/, /public inputs/, /Only the proof leaves|does not/],
    },
    {
      id: "gates",
      title: /^Gate table and copy constraints$/,
      words: [
        /Each row is one gate/,
        /three values/,
        /selector/,
        /copy constraints/,
        /permutation σ/,
      ],
      desc: [
        /table of 128 gates/,
        /q_L·a \+ q_R·b \+ q_O·c \+ q_M·a·b \+ q_C \+ PI = 0/,
        /copy constraints/,
        /Every gate holds/,
      ],
    },
    {
      id: "round-1",
      title: /^Round 1 · Wire commitments$/,
      words: [
        /Round 1/,
        /random noise/,
        /called blinding/,
        /KZG/,
        /the Fiat–Shamir transcript, a running hash/,
        /γ and β/,
      ],
      desc: [/wire columns a, b and c/, /blinded/, /commitment/, /γ = \d+ and β = \d+/],
    },
    {
      id: "round-2",
      title: /^Round 2 · Grand product z$/,
      words: [/Round 2/, /z, known as the permutation's grand product/, /back at 1/, /α/],
      desc: [/z starts at 1/, /lands on 1 again/, /α = \d+/],
    },
    {
      id: "round-3",
      title: /^Round 3 · Quotient t$/,
      words: [/Round 3/, /divides evenly by Z_H/, /three parts/, /ζ/],
      desc: [/t_lo, t_mid and t_hi/, /ζ = \d+/],
    },
    {
      id: "round-4",
      title: /^Round 4 · Evaluations at ζ$/,
      words: [/Round 4/, /random point, ζ/, /six numbers/, /called evaluations/, /v/],
      desc: [/a, b, c, σ₁, σ₂ and z/, /a\(ζ\) = \d+/, /z\(ζω\) = \d+/, /v = \d+/],
    },
    {
      id: "round-5",
      title: /^Round 5 · Opening proofs$/,
      words: [/Round 5/, /W_ζ and W_ζω, are the KZG opening proofs/, /divides evenly by/],
      desc: [/\(X − ζ\)/, /opening proofs W_ζ and W_ζω/, /draws u/],
    },
    {
      id: "proof",
      title: /^Commitments and evaluations$/,
      words: [/nine commitments/, /six evaluations/, /the values read at ζ and ζω/],
      desc: [
        /Nine curve points in G1/,
        /six field elements/,
        /five evaluations at ζ and one at ζω/,
        /624 compressed/,
        /1,056 bytes uncompressed/,
      ],
    },
    {
      id: "delivery",
      title: /^Inline delivery$/,
      words: [/one transaction, the same one that checks it and pays/, /1,232 bytes/],
      desc: [/1,232 bytes/, /624 bytes/, /fits one transaction/],
    },
    {
      id: "transcript",
      title: /^Transcript replayed$/,
      words: [/replays the transcript/, /public inputs it gathers itself/, /PI\(ζ\)/],
      desc: [/replays the transcript/, /6 givens and the signer's wallet/, /PI\(ζ\) = \d+/],
    },
    {
      id: "combine",
      title: /^Commitments combined$/,
      words: [/scales and adds them into a few combined points/, /\[D\]/, /\[F\]/, /\[E\]/],
      desc: [/\[D\], the linearisation/, /\[F\]/, /\[E\]/, /Drawn, not computed/],
    },
    {
      id: "pairing",
      title: /^Pairing check$/,
      words: [/two pairings/, /F − E/],
      desc: [/Two tiles/, /pairings are equal/, /Drawn, not computed/],
    },
    {
      id: "verdict",
      title: /^The verdict$/,
      words: [/^Accepted/, /records the solver as a winner/, /pays one prize/],
      desc: [/accepted/, /winner record/],
    },
  ];

  it("the statement's words call the givens and the wallet the public inputs, and the solution the private input", async () => {
    await openPlonk();
    await pause();
    await jump("statement");
    expect(summary()).toMatch(/public inputs/);
    expect(summary()).toMatch(/private input/);
  });

  it("each stage has its drawing, its plain words and a text equivalent", async () => {
    await openPlonk();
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
    await openPlonk();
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
    await openPlonk();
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

  it("a step forward and a step back move one stage through all of them, show it whole, and are disabled at the ends", async () => {
    await openPlonk();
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
    expect(announce.textContent).toBe("Stage 1 of 13: The statement, done.");
  });

  it("the list names each stage by number, title and state", async () => {
    await openPlonk();
    await pause();
    const titles = [
      "The statement",
      "Gate table and copy constraints",
      "Round 1 · Wire commitments",
      "Round 2 · Grand product z",
      "Round 3 · Quotient t",
      "Round 4 · Evaluations at ζ",
      "Round 5 · Opening proofs",
      "Commitments and evaluations",
      "Inline delivery",
      "Transcript replayed",
      "Commitments combined",
      "Pairing check",
      "The verdict",
    ];
    const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    IDS.forEach((id, i) => {
      expect(railButton(id)?.getAttribute("aria-label"), id).toMatch(
        new RegExp(`^Stage ${i + 1} of 13: ${escapeRe(titles[i] as string)}, (now|done|not yet)$`),
      );
    });
  });
});

describe("the values the page shows are the ones recomputed here", () => {
  it("the gate table: its size, the section counts, and the number of copy cycles", async () => {
    const { table } = reference("valid");
    await openPlonk();
    await pause();
    await jump("gates");
    expect(column()).toMatch(new RegExp(`Gates${table.rows}`));
    expect(column()).toMatch(new RegExp(`Wires${table.n * 3}`));
    expect(column()).toMatch(new RegExp(`Copy cycles${copyGroups(table).length}`));
    expect(drawingText()?.desc).toMatch(
      /7 for the public inputs, 48 for the cells, 24 for the rows, 24 for the columns, 24 for the boxes, 1 for the wallet/,
    );
  });

  it("the challenges named on the rounds and the transcript are the SHA-256 ones, in the toy field", async () => {
    const { input, table } = reference("valid");
    const data = (await import("../../src/features/hood/tracks/plonk/track.ts")).plonkTrack;
    const prepared = (await data.prepare(input)) as {
      evaluations: Record<"a" | "b" | "c" | "s1" | "s2" | "zw", number>;
      drawn: { commitments: Record<string, string> };
    };
    const mine = replayTranscript(table.n, table.publicInputs, prepared.drawn.commitments, {
      a: BigInt(prepared.evaluations.a),
      b: BigInt(prepared.evaluations.b),
      c: BigInt(prepared.evaluations.c),
      s1: BigInt(prepared.evaluations.s1),
      s2: BigInt(prepared.evaluations.s2),
      zw: BigInt(prepared.evaluations.zw),
    });
    await openPlonk();
    await pause();
    await jump("round-1");
    expect(drawingText()?.desc).toContain(`γ = ${mine.gamma} and β = ${mine.beta}`);
    await jump("round-2");
    expect(drawingText()?.desc).toContain(`α = ${mine.alpha}`);
    await jump("round-3");
    expect(drawingText()?.desc).toContain(`ζ = ${mine.zeta}`);
    await jump("round-4");
    expect(drawingText()?.desc).toContain(`v = ${mine.v}`);
    expect(drawingText()?.desc).toContain(`a(ζ) = ${prepared.evaluations.a}`);
    await jump("transcript");
    expect(drawingText()?.desc).toContain(
      `γ = ${mine.gamma}, β = ${mine.beta}, α = ${mine.alpha}, ζ = ${mine.zeta}, v = ${mine.v}, u = ${mine.u}`,
    );
    const pi = publicInputAt(table.publicInputs, mine.zeta, table.n);
    expect(drawingText()?.desc).toContain(`PI(ζ) = ${pi}`);
    expect(column()).toContain(`PI(ζ) = ${pi}`);
    await jump("round-2");
    expect(column()).toMatch(/z at the end1/);
    expect(column()).toMatch(new RegExp(`Steps${table.n}`));
  });

  it("the proof's sizes: nine points of 48 bytes compressed and six elements of 32 make the 624 bytes of spec 15.16, or 1,056 uncompressed", async () => {
    await openPlonk();
    await pause();
    await jump("proof");
    expect(9 * 48 + 6 * 32).toBe(624);
    expect(9 * 96 + 6 * 32).toBe(1_056);
    expect(drawingText()?.desc).toMatch(/9 × 96 \+ 6 × 32 = 1,056 bytes uncompressed/);
    expect(drawingText()?.desc).toMatch(/9 × 48 \+ 6 × 32 = 624 compressed/);
    expect(drawingText()?.desc).toMatch(/five evaluations at ζ and one at ζω/);
    expect(column()).toMatch(/624 B/);
    expect(column()).toMatch(/9 × 48 B/);
    expect(column()).toMatch(/6 × 32 B/);
    await jump("delivery");
    expect(drawingText()?.desc).toMatch(/the proof's 624 bytes/);
  });
});

describe("what the lab says about its values", () => {
  async function labelsAt(id: string) {
    await jump(id);
    return { kinds: honestyKinds(), texts: honestyTexts() };
  }

  it("a stage that computes a value carries the toy-parameter label; the gate table also says its gates are simplified", async () => {
    await openPlonk();
    await pause();
    for (const id of ["gates", "round-1", "round-2", "round-3", "round-4", "transcript"]) {
      const { kinds, texts } = await labelsAt(id);
      expect(kinds, id).toContain("toy");
      expect(opens(texts, "Toy parameters"), id).toBe(true);
    }
    const gates = await labelsAt("gates");
    expect(gates.kinds).toContain("simplified");
    expect(opens(gates.texts, "Simplified constraints")).toBe(true);
    expect(column()).toMatch(/The lab's shortcuts/);
    expect(column()).toMatch(/only works on a 4x4 board/);
    expect(column()).toMatch(/A real circuit uses other gates/);
    for (const id of ["round-5", "proof", "combine", "pairing"])
      expect((await labelsAt(id)).kinds, id).not.toContain("toy");
  });

  it("curve points and pairings are drawn, not computed, and say so on every stage that draws them", async () => {
    await openPlonk();
    await pause();
    for (const id of [
      "round-1",
      "round-2",
      "round-3",
      "round-4",
      "round-5",
      "proof",
      "transcript",
      "combine",
      "pairing",
    ]) {
      const { kinds, texts } = await labelsAt(id);
      expect(kinds, id).toContain("drawn");
      expect(opens(texts, "Drawn, not computed"), id).toBe(true);
    }
    // The gate table is computed, not drawn.
    expect((await labelsAt("gates")).kinds).not.toContain("drawn");
    for (const id of ["combine", "pairing", "proof"]) {
      await jump(id);
      expect(drawingText()?.desc, id).toMatch(/[Dd]rawn, not computed/);
    }
  });

  it("the toy field and the toy transcript are named: 65,537 elements, and the real hash and field of spec 15.16", async () => {
    await openPlonk();
    await pause();
    await jump("round-2");
    expect(column()).toMatch(/toy field of 65,537 elements, with a domain of 128 rows/);
    await jump("round-1");
    expect(column()).toMatch(/shortened transcript over small toy numbers/);
    expect(column()).toMatch(
      /hashes with SHA-256 too, over the far larger numbers of BLS12-381's scalar field/,
    );
    expect(column()).not.toMatch(/snarkjs|Keccak|BN254/);
    await jump("transcript");
    expect(column()).toMatch(/BLS12-381's scalar field/);
  });

  it("the pairing check's compute is the figure measured for the whole instruction (docs/compute.md), named as measured, with no estimate and no claim that the verifier is unwritten", async () => {
    await openPlonk();
    await pause();
    const pairing = await labelsAt("pairing");
    expect(pairing.kinds).not.toContain("estimate");
    expect(pairing.kinds).toContain("measured");
    expect(pairing.texts.some((t) => t.startsWith("Measured:"))).toBe(true);
    expect(pairing.texts.some((t) => /148,000/.test(t))).toBe(false);
    expect(column()).toContain("Compute, measured on the devnet build");
    expect(column()).toContain(`${DOCS_PLONK_SUBMIT_UNITS[2].toLocaleString("en-US")} CU`);
    expect(column()).not.toMatch(/over 148,000 CU|not written yet|is not measured/);
    expect(column()).not.toMatch(/968,000|mosaic-plonk|400,000/);
    // Spec 15.16 "What clients say": the verifier is unaudited, so the scheme is for devnet only.
    expect(column()).toMatch(/unaudited/i);
    expect(column()).toMatch(/devnet only/i);
    await jump("delivery");
    expect(column()).toMatch(/1,221 of the 1,232 bytes \(spec 15\.16\)/);
  });

  it("the proof's size is 624 bytes, every proof the program takes (15.16), and the delivery's layout is a placeholder marked as such", async () => {
    await openPlonk();
    await pause();
    const proof = await labelsAt("proof");
    expect(column()).toMatch(/624 B/);
    expect(column()).toMatch(/624 bytes/);
    expect(proof.kinds).not.toContain("placeholder");
    expect(proof.kinds).toContain("measured");
    const delivery = await labelsAt("delivery");
    expect(delivery.kinds).toContain("placeholder");
    expect(delivery.texts.find((t) => t.startsWith("Placeholder:"))).toContain("layout");
    expect(delivery.texts).toContain("Spec 15.1: 1,232 bytes per transaction");
  });

  it("the stages say the lab uses toy parameters and draws its curve points and pairings, in their marks", async () => {
    await openPlonk();
    const { kinds, texts } = marksAcrossStages(plonkTrack.stages.map((s) => s.id));
    expect(kinds.has("toy")).toBe(true);
    expect(kinds.has("drawn")).toBe(true);
    expect(opens(texts, "Toy parameters")).toBe(true);
    expect(opens(texts, "Drawn, not computed")).toBe(true);
  });

  it("the lab uses the lab's two fixed sample wallets and no others", async () => {
    await openPlonk();
    await choose("Variation", "Copied proof");
    const found: string[] = [];
    for (const el of document.querySelectorAll("main *")) {
      if (el.children.length > 0) continue;
      for (const run of el.textContent?.match(/[1-9A-HJ-NP-Za-km-z]{32,}/g) ?? []) found.push(run);
    }
    expect(found.sort()).toEqual([SAMPLE_WALLET_A, SAMPLE_WALLET_B].sort());
  });
});

describe("a wrong solution: the prover stops at the gate table", () => {
  async function wrong() {
    await openPlonk();
    await switchTo("Wrong solution", "gates", /breaks/);
  }

  it("the gate table fails, naming the first gate the solution breaks, where it is and how much it misses by, found here independently", async () => {
    const { table } = reference("wrong-solution");
    const first = table.gates.findIndex((g) => gateResult(g) !== 0n);
    const broken = table.gates[first];
    if (!broken) throw new Error("the wrong solution breaks no gate");
    await wrong();
    expect(shownStage()).toBe("gates");
    expect(shownStatus()).toBe("failed");
    expect(summary()).toContain(`gate ${first + 1} of ${table.rows}`);
    expect(summary()).toContain(`row 2: 7 + 4 − 10 = ${gateResult(broken)}, where it must be 0`);
    expect(summary()).toMatch(/This solution has no valid witness, so no proof is made/);
    expect(drawingText()?.desc).toContain(`The prover stops at gate ${first + 1} of ${table.rows}`);
    expect(drawingText()?.desc).toMatch(/no valid witness, so no proof is made/);
    expect(column()).toContain(`Breaksgate ${first + 1}`);
    expect(
      document.querySelector('[aria-label="A wrong solution: 4 appears twice in row 2"]'),
    ).not.toBeNull();
  });

  it("no stage after the gate table is reached: they are marked not reached, and none can be jumped to", async () => {
    await wrong();
    await press("Next stage");
    expect(shownStage()).toBe("verdict");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    const expected: Record<string, string> = {
      statement: "done",
      gates: "failed",
      verdict: "failed",
    };
    expect(railStatuses()).toEqual(
      Object.fromEntries(IDS.map((id) => [id, expected[id] ?? "not-reached"])),
    );
    for (const id of IDS.slice(2, -1)) expect(railButton(id), id).toBeNull();
    expect(railButton("gates")).not.toBeNull();
    expect(summary()).toMatch(/no valid witness, so no valid proof can exist/);
    expect(summary()).toContain("Nothing is sent and no fee is paid");
    expect(view()).toContain("No proof");
    expect((document.querySelector("[data-hood-announce]") as HTMLElement).textContent).toBe(
      "Stage 13 of 13: The verdict, failed.",
    );
  });

  it("played from the start it goes statement, gate table, verdict and stops there", async () => {
    await wrong();
    await press("Restart");
    const seen: string[] = [];
    for (let t = 0; t < 120_000; t += 500) {
      await advance(500);
      const stage = shownStage() as string;
      if (seen.at(-1) !== stage) seen.push(stage);
    }
    expect(seen).toEqual(["statement", "gates", "verdict"]);
    expect(railStatuses().gates).toBe("failed");
    expect(railStatuses()["round-1"]).toBe("not-reached");
    expect(railStatuses().pairing).toBe("not-reached");
  });

  it("the valid sample passes the same stage: every gate holds and no breakage is named", async () => {
    await openPlonk();
    await pause();
    await jump("gates");
    expect(summary()).not.toMatch(/breaks/);
    expect(shownStatus()).toBe("done");
    expect(drawingText()?.desc).toMatch(/Every gate holds/);
    expect(column()).not.toMatch(/Breaks/);
  });
});

describe("a copied proof: it fails at the pairing check", () => {
  async function copied() {
    await openPlonk();
    await switchTo("Copied proof", "transcript", /wallet B/);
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

  it("every stage up to the combination is done, the pairing check fails, and the verdict is a rejection", async () => {
    await copied();
    await jump("pairing");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    const statuses = railStatuses();
    for (const id of IDS.slice(0, 11)) expect(statuses[id], id).toBe("done");
    expect(statuses.pairing).toBe("failed");
    await press("Next stage");
    expect(shownStage()).toBe("verdict");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    expect(railStatuses().verdict).toBe("failed");
    expect(view()).toContain("Rejected");
  });

  it("the transcript stage shows the replayed challenges differing from the prover's, and PI(ζ) differing, both recomputed here", async () => {
    const { input, table } = reference("copied-proof");
    const data = (await import("../../src/features/hood/tracks/plonk/track.ts")).plonkTrack;
    const prepared = (await data.prepare(input)) as {
      evaluations: Record<"a" | "b" | "c" | "s1" | "s2" | "zw", number>;
      drawn: { commitments: Record<string, string> };
    };
    const evals = {
      a: BigInt(prepared.evaluations.a),
      b: BigInt(prepared.evaluations.b),
      c: BigInt(prepared.evaluations.c),
      s1: BigInt(prepared.evaluations.s1),
      s2: BigInt(prepared.evaluations.s2),
      zw: BigInt(prepared.evaluations.zw),
    };
    const forA = replayTranscript(table.n, table.publicInputs, prepared.drawn.commitments, evals);
    const inputsB = [...table.publicInputs.slice(0, -1), walletOf(SAMPLE_WALLET_B)];
    const forB = replayTranscript(table.n, inputsB, prepared.drawn.commitments, evals);
    await copied();
    await jump("transcript");
    const desc = drawingText()?.desc ?? "";
    expect(desc).toContain(
      `γ = ${forB.gamma}, β = ${forB.beta}, α = ${forB.alpha}, ζ = ${forB.zeta}, v = ${forB.v}, u = ${forB.u}`,
    );
    expect(desc).toContain(`PI(ζ) = ${publicInputAt(inputsB, forB.zeta, table.n)}`);
    // The prover's, drawn for wallet A, are named beside them.
    expect(desc).toContain(
      `γ = ${forA.gamma}, β = ${forA.beta}, α = ${forA.alpha}, ζ = ${forA.zeta}, v = ${forA.v}, u = ${forA.u}`,
    );
    expect(forA.beta).not.toBe(forB.beta);
    expect(forA.zeta).not.toBe(forB.zeta);
    expect(desc).toMatch(/every challenge differs/);
    expect(summary()).toMatch(/wallet B/);
    expect(summary()).toMatch(/so does PI\(ζ\)/);
  });

  it("the combination and the pairing check say why it fails: the replayed challenges do not match the openings, and the two pairings differ", async () => {
    await copied();
    await jump("combine");
    expect(drawingText()?.desc).toMatch(
      /F − E lands away from where the proof's openings expect it/,
    );
    expect(summary()).toMatch(/They are not the ones the proof's openings were made for/);
    await jump("pairing");
    expect(shownStatus()).toBe("failed");
    expect(summary()).toMatch(
      /With the replayed challenges, the right side is built from a different point/,
    );
    expect(summary()).toMatch(/The two sides differ, and the proof is rejected/);
    expect(drawingText()?.desc).toMatch(
      /the dials point apart: the pairings differ, and the check fails/,
    );
  });

  it("the verdict says the pairing check fails because the program builds the public inputs from the wallet that sends", async () => {
    await copied();
    await jump("pairing");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    await press("Next stage");
    await waitFor(() => expect(shownStatus()).toBe("failed"));
    expect(summary()).toMatch(/The pairing check fails/);
    expect(summary()).toMatch(/absorbs? the public inputs built from the signer, wallet B/);
    expect(summary()).toMatch(/every challenge drawn after them differs/);
  });

  it("an honest run's transcript matches the prover's, its pairing holds, and the verdict is accepted", async () => {
    await openPlonk();
    await pause();
    await jump("transcript");
    expect(drawingText()?.desc).toMatch(/They match the prover's/);
    expect(summary()).not.toMatch(/wallet B/);
    await jump("pairing");
    expect(shownStatus()).toBe("done");
    expect(drawingText()?.desc).toMatch(/the pairings are equal, and the check holds/);
    await jump("verdict");
    expect(summary()).toMatch(/^Accepted\./);
  });
});

describe("a valid run", () => {
  it("reaches the verdict, accepted, with every stage done", async () => {
    await openPlonk();
    await advance(600_000);
    expect(Object.values(railStatuses())).toEqual(Array(N).fill("done"));
    expect(shownStage()).toBe("verdict");
    expect(summary()).toMatch(/^Accepted/);
    expect(view()).toContain("Accepted");
    expect(control("Play")).not.toBeNull();
  });
});

describe("the verifier's stages name what they check", () => {
  it("the transcript replay: the public inputs absorbed, the challenges drawn, PI(ζ) evaluated", async () => {
    await openPlonk();
    await pause();
    await jump("transcript");
    expect(summary()).toMatch(/replays the transcript to draw the same challenges/);
    expect(summary()).toMatch(/it absorbs \(hashes in\) the same things in the same order/);
    expect(summary()).toMatch(
      /the public inputs it gathers itself \(the bounty's givens and the wallet that signed\)/,
    );
    expect(summary()).toMatch(/evaluates the public inputs at ζ, which gives PI\(ζ\)/);
    expect(column()).toMatch(/γ, β, α, ζ, v, u/);
  });

  it("the combination: [D], [F] and [E]", async () => {
    await openPlonk();
    await pause();
    await jump("combine");
    expect(summary()).toMatch(
      /\[D\] and \[F\] from the commitments, and \[E\] from the claimed values and PI\(ζ\)/,
    );
    expect(column()).toContain("[D]");
    expect(column()).toContain("[F]");
    expect(column()).toContain("[E]");
  });

  it("the check of two pairings, with its equation", async () => {
    await openPlonk();
    await pause();
    await jump("pairing");
    expect(summary()).toMatch(/computes two pairings/);
    expect(summary()).toMatch(/If the two are equal/);
    // The equation itself is in the text equivalent, which this revision did not change.
    expect(drawingText()?.desc).toContain("e(W_ζ + u·W_ζω, [x]₂)");
    expect(drawingText()?.desc).toContain("e(ζ·W_ζ + u·ζω·W_ζω + F − E, [1]₂)");
    expect(column()).toMatch(/Pairings2, in one check/);
  });
});

describe("the lab touches nothing outside itself", () => {
  it("opening, playing and switching the PLONK variations makes no request and creates no world", async () => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", (input: unknown) => {
      requests.push(`fetch ${String(input)}`);
      return Promise.reject(new Error("no network in the lab"));
    });
    localStorage.clear();
    await openPlonk();
    await advance(60_000);
    for (const v of ["Wrong solution", "Copied proof", "Valid"]) {
      await choose("Variation", v);
      await advance(2_000);
    }
    expect(requests).toEqual([]);
    expect(Object.keys(localStorage).filter((k) => k.includes("sim"))).toEqual([]);
  });
});
