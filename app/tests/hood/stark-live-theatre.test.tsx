/**
 * The theatre in step with a live STARK run (spec 8, "Under the hood", "In a
 * live run"), as a component. The operations come from real runs on the
 * simulation with its chunked STARK stub, cut at an exact event where a moment
 * of the run is wanted. Where the clock matters, `Date` and the frame loop are
 * faked, so the view is drawn at a known time.
 *
 * - The stages are drawn, not computed: the view says so, and that the shares
 *   are placeholders.
 * - For a STARK the upload and each verification step follow their
 *   transactions; each step names what it checks.
 * - A step the program refuses fails its stage.
 * - Once the run ends, its stages can be stepped through.
 * - A 9x9 board is drawn as a schematic of its own size, never the 4x4
 *   sample's values.
 */

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import LiveTheatre from "../../src/features/hood/LiveTheatre.tsx";
import { labInput } from "../../src/features/hood/sample.ts";
import { starkTrack } from "../../src/features/hood/stark/track.ts";
import type { StarkRun } from "../../src/features/hood/stark/types.ts";
import { act } from "../helpers/app.tsx";
import {
  advance,
  control,
  drawingText,
  fakeFrames,
  honestyKinds,
  honestyTexts,
  lastProveOp,
  opens,
  type ProofRun,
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
  indexOf,
  starkRun,
  throughChunks,
  txBuilt,
  verifyStep,
  withFailedStep,
} from "./stark-helpers.tsx";

// A loaded machine is slow to mount the whole app: the time is not what is tested.
vi.setConfig({ testTimeout: 60_000 });

const ids = starkTrack.stages.map((s) => s.id);

let good: ProofRun;
let wrong: ProofRun;
let big: ProofRun;
let sample: StarkRun;
beforeAll(async () => {
  good = await starkRun();
  wrong = await starkRun({ wrong: true });
  big = await starkRun({ boxSide: 3 });
  sample = (await starkTrack.prepare(labInput("valid"))) as StarkRun;
}, 90_000);

beforeEach(() => {
  setReducedMotion(false);
  fakeFrames();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  delete (Element.prototype as unknown as { animate?: unknown }).animate;
});

const show = (run: ProofRun, events = run.events) =>
  render(<LiveTheatre op={lastProveOp(events)} board={run.board} />);

async function ready() {
  await waitFor(() => {
    if (!document.querySelector("li[data-hood-stage]")) throw new Error("not drawn yet");
  });
}
const click = async (el: HTMLElement | null) => {
  if (!el) throw new Error("no such control");
  await act(async () => {
    fireEvent.click(el);
  });
  await settle();
};
const summary = () => document.querySelector("[data-hood-summary]")?.textContent ?? "";
const view = () => document.querySelector("[data-hood-stage-view]")?.textContent ?? "";
const upTo = (run: ProofRun, match: Parameters<typeof indexOf>[1]) =>
  run.events.slice(0, indexOf(run, match) + 1);
/** Draws a run cut at `events`, `after` ms after its last event, on a fake clock. */
const cut = (run: ProofRun, events: ProofRun["events"], after = 0) => {
  fakeFrames({ date: lastProveOp(events).lastAt + after });
  return show(run, events);
};

describe("a live run is drawn, not computed", () => {
  it("says so under the theatre: the stub prover and verifier perform none of the stages, and the shares are placeholders", async () => {
    show(good);
    await ready();
    const root = document.querySelector("[data-hood-system]") as HTMLElement;
    expect(root.dataset.hoodSystem).toBe("stark");
    expect(root.dataset.hoodMode).toBe("live");
    const line = document.querySelector("[data-hood-live-honesty]")?.textContent ?? "";
    expect(line).toMatch(/drawn, not computed/);
    expect(line).toMatch(/stub prover and the stub verifier perform none of them/);
    expect(line).toMatch(/placeholder/);
    expect(line).toMatch(/proving time divides among the prover's stages/);
    expect(root.textContent).toContain("Stub prover");
    expect(root.textContent).toContain("Preview");
  });

  it("says that the upload and each verification step are transactions of their own, not that the verifier is one transaction", async () => {
    show(good);
    await ready();
    expect(document.querySelector("[data-hood-chunked]")?.textContent).toMatch(
      /the upload and each verification step are transactions of their own/,
    );
    expect(document.querySelector("[data-hood-one-transaction]")).toBeNull();
  });

  it("no stage is labelled as computed with toy parameters or a fixed seed: the values are drawn", async () => {
    show(good);
    await ready();
    for (const id of ids) {
      await click(railButton(id));
      expect(opens(honestyTexts(), "Toy parameters"), id).toBe(false);
      expect(opens(honestyTexts(), "Simplified constraints"), id).toBe(false);
      expect(honestyKinds(), id).not.toContain("fixed-seed");
    }
  });

  it("the prover's stages and the proof say drawn, not computed, and carry a placeholder share of the stub's proving time", async () => {
    show(good);
    await ready();
    for (const id of [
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
    ]) {
      await click(railButton(id));
      expect(honestyKinds(), id).toContain("drawn");
      expect(opens(honestyTexts(), "Drawn, not computed"), id).toBe(true);
    }
    for (const id of ["lde", "fri", "queries"]) {
      await click(railButton(id));
      expect(honestyTexts(), id).toContain(
        "Placeholder: this stage's share of the stub's proving time",
      );
    }
    await click(railButton("proof"));
    expect(honestyTexts()).toContain(
      "Placeholder: the stub's 24,000 proof bytes, in the toy proof's proportions",
    );
  });

  it("the verification steps say the stub verifies nothing and its compute is a placeholder, beside the spec's 9.4 million", async () => {
    show(good);
    await ready();
    for (const id of ["verify-transcript", "verify-queries", "verify-final"]) {
      await click(railButton(id));
      expect(honestyKinds(), id).toEqual(
        expect.arrayContaining(["drawn", "stub", "placeholder", "estimate"]),
      );
      expect(honestyTexts(), id).toContain(
        "Placeholder: the compute each step reports, from the stub",
      );
      expect(honestyTexts(), id).toContain(
        "Spec 15.7: about 9.4 million compute units in all, the target of an unfinished verifier",
      );
      expect(drawingText()?.desc, id).toMatch(
        /The stub verifies nothing: the steps are real transactions, the checks are drawn, not computed/,
      );
    }
  });

  it("the upload and the final transaction are the stub's own transactions, drawn from their events", async () => {
    show(good);
    await ready();
    await click(railButton("upload"));
    expect(opens(honestyTexts(), "Stub")).toBe(true);
    expect(document.querySelector("[data-hood-stage-view]")?.parentElement?.textContent).toMatch(
      /Confirmed25 of 25/,
    );
    await click(railButton("final-transaction"));
    expect(opens(honestyTexts(), "Stub")).toBe(true);
    expect(drawingText()?.desc).toMatch(/Its state: confirmed/);
  });
});

describe("while the run goes on", () => {
  it("shows the stage the run is at, with no playback controls and no jumping while it runs", async () => {
    cut(good, upTo(good, verifyStep(3, "sending")));
    await ready();
    expect(shownStage()).toBe("verify-queries");
    expect(shownStatus()).toBe("active");
    expect(railStatuses()).toMatchObject({
      upload: "done",
      "verify-transcript": "done",
      "verify-queries": "active",
      "verify-final": "upcoming",
      "final-transaction": "upcoming",
      verdict: "upcoming",
    });
    for (const name of ["Play", "Pause", "Restart", "Previous stage", "Next stage"])
      expect(control(name), name).toBeNull();
    for (const id of ids) expect(railButton(id), id).toBeNull();
    expect(
      document
        .querySelector('li[data-hood-stage="verify-queries"] [aria-label]')
        ?.getAttribute("aria-label"),
    ).toBe("Stage 14 of 17: Steps 2 to 7: queries, in 6 batches, now");
  });

  it("the upload shows how many chunks have been confirmed", async () => {
    cut(good, throughChunks(good, 10));
    await ready();
    expect(shownStage()).toBe("upload");
    expect(drawingText()?.desc).toMatch(/10 confirmed so far/);
    expect(document.querySelector("[data-hood-stage-view]")?.parentElement?.textContent).toMatch(
      /Confirmed10 of 25/,
    );
  });

  it("each step is named with what it checks, as its transaction is sent", async () => {
    const topics: Array<[number, RegExp]> = [
      [0, /Verification step 1 of 8: Transcript, grinding and out-of-domain check/],
      [7, /Verification step 8 of 8: Final polynomial/],
    ];
    for (const [k, topic] of topics) {
      cleanup();
      cut(good, upTo(good, verifyStep(k, "sending")));
      await ready();
      expect(drawingText()?.desc, `step ${k + 1}`).toMatch(topic);
      expect(shownStatus()).toBe("active");
    }
    cleanup();
    cut(good, upTo(good, verifyStep(4, "sending")));
    await ready();
    expect(shownStage()).toBe("verify-queries");
    expect(drawingText()?.desc).toMatch(/Verification step 5 of 8: Queries, batch 4 of 6/);
    expect(summary()).toMatch(/^Steps 2 to 7 go through the 4 queries, one transaction per step/);
    expect(summary()).toMatch(/hashes up its path to the committed root/);
  });

  it("once the six batches are confirmed, the stage lists each, named with what it checks, in order", async () => {
    show(good);
    await ready();
    await click(railButton("verify-queries"));
    const desc = drawingText()?.desc ?? "";
    expect(desc).toMatch(/Steps 2 to 7 of 8, one transaction each: the queries, in 6 batches/);
    const batches = [1, 2, 3, 4, 5, 6].map(
      (k) => new RegExp(`step ${k + 1}, queries, batch ${k} of 6: confirmed`),
    );
    let at = -1;
    for (const b of batches) {
      const m = desc.match(b);
      expect(m, b.source).not.toBeNull();
      expect(m?.index as number).toBeGreaterThan(at);
      at = m?.index as number;
    }
  });

  it("the verification steps are listed with the stub's compute, each under the 1.2 million a step may use", async () => {
    show(good);
    await ready();
    await click(railButton("verify-queries"));
    const facts =
      document.querySelector("[data-hood-stage-view]")?.parentElement?.textContent ?? "";
    expect(facts).toMatch(/Steps2 to 7/);
    expect(facts).toMatch(/Confirmed6 of 6/);
    expect(facts).toMatch(/Limit per step1,200,000 CU/);
  });

  it("the final transaction is drawn from its own transaction: sending, then done once it has landed", async () => {
    cut(good, upTo(good, txBuilt("submit-buffered-proof")));
    await ready();
    expect(shownStage()).toBe("final-transaction");
    expect(shownStatus()).toBe("active");
    expect(drawingText()?.desc).toMatch(/Its state: sending/);
    expect(railStatuses().verdict).toBe("upcoming");
  });

  it("the prover's stages follow the stub's, in the stub's own time: the first stage runs while the prover loads", async () => {
    const loading = upTo(good, (e) => e.type === "step.started" && e.step === "load-prover");
    cut(good, loading, 100);
    await ready();
    expect(shownStage()).toBe("trace");
    expect(railStatuses()).toMatchObject({ statement: "done", trace: "active", lde: "upcoming" });
    cleanup();
    const proving = upTo(good, (e) => e.type === "step.started" && e.step === "prove");
    cut(good, proving, 10);
    await ready();
    expect(railStatuses().trace).toBe("done");
    expect(railStatuses().lde).toBe("active");
    expect(railStatuses().upload).toBe("upcoming");
  });
});

describe("a step the program refuses", () => {
  it("fails its stage, marks the later ones as not reached, fails the verdict and says what was refused", async () => {
    const events = withFailedStep(good, 3);
    fakeFrames({ date: lastProveOp(events).lastAt + 120_000 });
    show(good, events);
    await ready();
    await advance(5_000);
    expect(railStatuses()).toMatchObject({
      upload: "done",
      "verify-transcript": "done",
      "verify-queries": "failed",
      "verify-final": "not-reached",
      "final-transaction": "not-reached",
      verdict: "failed",
    });
    for (const id of ["verify-final", "final-transaction"]) expect(railButton(id), id).toBeNull();
    expect(railButton("verify-queries")).not.toBeNull();
    expect(shownStage()).toBe("verdict");
    expect(view()).toContain("Rejected");
    expect(summary().length).toBeGreaterThan(20);
    expect(summary()).toMatch(/rejected|refused|ProofRejected|verifier/i);
  });

  it("step 1 refused fails the first verification stage, and nothing of the later stages is reached", async () => {
    const events = withFailedStep(good, 0);
    fakeFrames({ date: lastProveOp(events).lastAt + 120_000 });
    show(good, events);
    await ready();
    await advance(5_000);
    expect(railStatuses()["verify-transcript"]).toBe("failed");
    expect(railStatuses()["verify-queries"]).toBe("not-reached");
    expect(railStatuses().verdict).toBe("failed");
    await click(railButton("verify-transcript"));
    expect(shownStatus()).toBe("failed");
  });

  it("a failed run can be stepped through, over the stages it reached", async () => {
    const events = withFailedStep(good, 7);
    fakeFrames({ date: lastProveOp(events).lastAt + 120_000 });
    show(good, events);
    await ready();
    await advance(5_000);
    expect(shownStage()).toBe("verdict");
    await click(control("Previous stage"));
    expect(shownStage()).toBe("verify-final");
    expect(shownStatus()).toBe("failed");
    await click(control("Previous stage"));
    expect(shownStage()).toBe("verify-queries");
    expect(shownStatus()).toBe("done");
    await click(control("Next stage"));
    await click(control("Next stage"));
    expect(shownStage()).toBe("verdict");
    expect(control("Next stage")?.getAttribute("aria-disabled")).toBe("true");
  });
});

describe("a wrong solution", () => {
  it("fails at the trace, reaches no later stage and says no valid proof can exist", async () => {
    show(wrong);
    await ready();
    await waitFor(() => expect(railStatuses().verdict).toBe("failed"));
    const expected: Record<string, string> = {
      statement: "done",
      trace: "failed",
      verdict: "failed",
    };
    expect(railStatuses()).toEqual(
      Object.fromEntries(ids.map((id) => [id, expected[id] ?? "not-reached"])),
    );
    expect(summary()).toMatch(/no valid proof can exist/);
    await click(railButton("trace"));
    expect(shownStatus()).toBe("failed");
  });
});

describe("after the run", () => {
  it("rests on the verdict, and all 17 stages can be stepped through again, back and forward", async () => {
    show(good);
    await ready();
    expect(shownStage()).toBe("verdict");
    expect(Object.values(railStatuses())).toEqual(Array(17).fill("done"));
    for (const name of ["Restart", "Previous stage", "Play", "Next stage"])
      expect(control(name), name).not.toBeNull();
    const back = [shownStage()];
    for (let i = 1; i < ids.length; i++) {
      await click(control("Previous stage"));
      back.push(shownStage());
    }
    expect(back).toEqual([...ids].reverse());
    const forward = [shownStage()];
    for (let i = 1; i < ids.length; i++) {
      await click(control("Next stage"));
      forward.push(shownStage());
    }
    expect(forward).toEqual(ids);
  });

  it("every stage of the run can be jumped to from the list, each with its drawing, its plain words and a text equivalent", async () => {
    show(good);
    await ready();
    for (const id of ids) {
      await click(railButton(id));
      expect(shownStage()).toBe(id);
      expect(summary().length, id).toBeGreaterThan(30);
      const svg = shownSvg() as SVGElement;
      expect(svg.getAttribute("role")).toBe("img");
      expect(svg.querySelector("title")?.textContent?.length, id).toBeGreaterThan(0);
      expect(svg.querySelector("desc")?.textContent?.length, id).toBeGreaterThan(30);
    }
  });

  it("restart plays the run's stages again from the first", async () => {
    show(good);
    await ready();
    fakeFrames();
    await click(control("Restart"));
    expect(shownStage()).toBe("statement");
    await advance(600_000);
    expect(shownStage()).toBe("verdict");
  });

  it("with reduced motion the stages are stepped through without movement", async () => {
    setReducedMotion(true);
    const animate = vi.fn();
    (Element.prototype as unknown as { animate: unknown }).animate = animate;
    show(good);
    await ready();
    for (let i = 1; i < ids.length; i++) await click(control("Previous stage"));
    expect(shownStage()).toBe("statement");
    for (let i = 1; i < ids.length; i++) await click(control("Next stage"));
    expect(shownStage()).toBe("verdict");
    expect(document.querySelector(".hood-out")).toBeNull();
    expect(animate).not.toHaveBeenCalled();
  });

  it("with motion allowed the same step keeps the previous drawing for a crossfade", async () => {
    show(good);
    await ready();
    // Not settled: the crossfade is seen right after the step, before its drawing has played out.
    await act(async () => {
      fireEvent.click(control("Previous stage") as HTMLElement);
    });
    expect(document.querySelector(".hood-out")).not.toBeNull();
  });
});

describe("a board that is not the lab's sample", () => {
  /** Strings only the lab's toy computation on its 4x4 sample can produce. */
  const sampleValues = (): string[] => {
    const p = sample.prover;
    if (!p) throw new Error("no prover view");
    return [
      p.traceCommitment.root,
      p.quotient.tree.root,
      p.lde.rows[0]?.salt ?? "",
      p.grinding.hash,
      `${sample.proof?.size.toLocaleString("en-US")} bytes`,
      `ζ = ${p.challenges.zeta}`,
      `λ = ${p.challenges.lambda}`,
      `α = ${p.challenges.alpha}`,
      "All 82 checks hold",
      `T = ${sample.trace.permutation.target}`,
      sample.statement.wallet.address.slice(0, 4),
    ].filter((s) => s.length > 3);
  };

  /** Everything every stage of a run shows: the words, the text equivalent, the facts and the drawing's own text. */
  async function everythingShown(): Promise<string[]> {
    const out: string[] = [];
    for (const id of ids) {
      await click(railButton(id));
      out.push(
        summary(),
        drawingText()?.desc ?? "",
        view(),
        document.querySelector("[data-hood-summary]")?.parentElement?.textContent ?? "",
        ...[...(shownSvg()?.querySelectorAll("text") ?? [])].map((t) => t.textContent ?? ""),
      );
    }
    return out;
  }

  it("a 9x9 board is drawn at its own size: 81 cells, its own givens, its own wallet, not the 4x4 sample's", async () => {
    show(big);
    await ready();
    const givens = big.board.givens.filter((g) => g !== 0).length;
    await click(railButton("statement"));
    expect(drawingText()?.desc).toMatch(/the 9 by 9 solution/);
    expect(drawingText()?.desc).toContain(`the givens, ${givens} cells`);
    expect(summary()).toMatch(/your wallet are the public inputs/);
    const statementGrid = [...(shownSvg()?.querySelectorAll("path") ?? [])].filter((p) =>
      /^M[\d.]+ [\d.]+V/.test(p.getAttribute("d") ?? ""),
    ).length;
    await click(railButton("trace"));
    expect(summary()).toMatch(/one row per cell, 81 rows/);
    expect(drawingText()?.desc).toMatch(/81 rows/);
    expect(shownSvg()?.textContent).toContain("81 rows");
    await click(railButton("lde"));
    expect(drawingText()?.desc).toMatch(/81 values/);
    // The same stage of a 4x4 live run draws a smaller grid and says 16.
    cleanup();
    show(good);
    await ready();
    await click(railButton("statement"));
    const small = [...(shownSvg()?.querySelectorAll("path") ?? [])].filter((p) =>
      /^M[\d.]+ [\d.]+V/.test(p.getAttribute("d") ?? ""),
    ).length;
    expect(statementGrid).toBeGreaterThan(small);
    await click(railButton("trace"));
    expect(shownSvg()?.textContent).toContain("16 rows");
    expect(shownSvg()?.textContent).not.toContain("81 rows");
  });

  it("no stage of a 9x9 live run shows a value of the lab's toy computation", async () => {
    show(big);
    await ready();
    const shown = (await everythingShown()).join("\n");
    for (const value of sampleValues()) expect(shown, value).not.toContain(value);
    // The check can fail: the lab's own run does show them.
    expect(sample.prover?.traceCommitment.root).toMatch(/^[0-9a-f]{64}$/);
  });

  it("nor does a live 4x4 run that is not the lab's: it computes nothing, so it shows none of the sample's values", async () => {
    show(good);
    await ready();
    const shown = (await everythingShown()).join("\n");
    for (const value of sampleValues()) expect(shown, value).not.toContain(value);
  });

  it("the stages of a 9x9 run say its sizes where they matter: 81 trace rows, the stub's 24,000 bytes in 25 chunks, 8 steps", async () => {
    show(big);
    await ready();
    await click(railButton("proof"));
    expect(summary()).toMatch(/24,000 placeholder bytes/);
    await click(railButton("upload"));
    expect(summary()).toMatch(/24,000 bytes take 25/);
    await click(railButton("verify-final"));
    expect(drawingText()?.desc).toMatch(/Verification step 8 of 8/);
  });
});
