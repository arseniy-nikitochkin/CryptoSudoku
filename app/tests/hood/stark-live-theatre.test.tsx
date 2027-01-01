/**
 * The theatre in step with a live STARK run (spec 8, "Under the hood", "In a
 * live run"), as a component. The operations come from real runs on the
 * simulation with its chunked STARK stub, cut at an exact event where a moment
 * of the run is wanted. Where the clock matters, `Date` and the frame loop are
 * faked, so the view is drawn at a known time.
 *
 * - The stages are drawn, not computed: the view says so, and that the shares
 *   are placeholders.
 * - For a STARK the upload follows its transactions; the four groups of the
 *   verifier's checks play from the moment the one transaction that checks is
 *   sent, and each names what it checks.
 * - A proof the verifier refuses fails one group's stage.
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
import { puzzle } from "../helpers/sim.ts";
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
  CHUNKS,
  indexOf,
  starkRun,
  submitSent,
  throughChunks,
  txBuilt,
  VERIFIER_STAGES,
  withFailedSubmit,
} from "./stark-helpers.tsx";

// A loaded machine is slow to mount the whole app: the time is not what is tested.
vi.setConfig({ testTimeout: 180_000 });

const ids = starkTrack.stages.map((s) => s.id);

let good: ProofRun;
let wrong: ProofRun;
let big: ProofRun;
let sample: StarkRun;
beforeAll(async () => {
  good = await starkRun();
  wrong = await starkRun({ wrong: true });
  // The scheme is for 4x4 boards alone (spec 15.17), so no 9x9 run exists: the theatre is given the
  // events of a 4x4 run with a 9x9 board beside them, to show that the drawings follow the board
  // they are given and never the lab's sample.
  const p = puzzle(3, 9);
  big = {
    ...good,
    board: { boxSide: 3, givens: p.givens, solution: p.solution } as unknown as ProofRun["board"],
  };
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
    // The scheme is no preview any more: it is a scheme like the others, with a stub on the simulation.
    expect(root.textContent).not.toContain("Preview");
  });

  it("says that each part of the upload is a transaction of its own and that one more transaction holds the verifier's stages", async () => {
    show(good);
    await ready();
    expect(document.querySelector("[data-hood-chunked]")?.textContent).toMatch(
      /Each part of the upload is a transaction of its own.*the verifier's stages then all happen inside one more transaction, the one that also records the winner and pays/,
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
      expect(honestyTexts(), id).toContain("Placeholder: this stage's share of the proving time");
    }
    await click(railButton("proof"));
    expect(honestyTexts()).toContain(
      "Placeholder: the stub's 47,092 random bytes, the size measured for a typical proof",
    );
    expect(honestyTexts()).toContain("Placeholder: how the bytes divide, taken from the toy proof");
  });

  it("the four groups of checks say they are drawn, that the stub verifies nothing, and the compute measured for the whole transaction", async () => {
    show(good);
    await ready();
    for (const id of VERIFIER_STAGES) {
      await click(railButton(id));
      expect(honestyKinds(), id).toEqual(expect.arrayContaining(["drawn", "stub", "measured"]));
      expect(
        honestyTexts().some((t) =>
          /^Measured: about 509,000 compute units for the whole transaction/.test(t),
        ),
        id,
      ).toBe(true);
      expect(drawingText()?.desc, id).toMatch(/The checks are drawn, not computed/);
      expect(drawingText()?.desc, id).toMatch(/of the verifier's checks/);
    }
  });

  it("the upload and the transaction that checks are the stub's own transactions, drawn from their events", async () => {
    show(good);
    await ready();
    await click(railButton("upload"));
    expect(opens(honestyTexts(), "Stub")).toBe(true);
    expect(document.querySelector("[data-hood-stage-view]")?.parentElement?.textContent).toMatch(
      new RegExp(`Confirmed${CHUNKS} of ${CHUNKS}`),
    );
  });
});

describe("the words of a live run use the scheme's own numbers (spec 15.17)", () => {
  // The drawing keeps the lab's smaller toy numbers, and the stage says so beside the real ones.
  const stage = () =>
    document.querySelector("[data-hood-stage-view]")?.parentElement?.textContent ?? "";

  it.each([
    ["trace", [/Rows64/, /Columns16/, /16 columns/, /64 rows/]],
    [
      "lde",
      [/Blowup64/, /64 times as many/, /4 times as many/, /real proof goes to 64 times as many/],
    ],
    [
      "grinding",
      [
        /Bits16/,
        /16 zero bits/,
        /65,536 tries/,
        /drawing asks for 8 zero bits/,
        /real proof needs 16/,
      ],
    ],
    [
      "queries",
      [/Queries22/, /22 random query positions/, /drawing shows 4 queries/, /answers 22/],
    ],
    ["fri", [/folds by 8, by 8 and by 2/, /folds in half, four times/]],
  ] as const)(
    "the %s stage names the real numbers and says the drawing keeps the lab's",
    async (id, patterns) => {
      show(good);
      await ready();
      await click(railButton(id));
      for (const pattern of patterns) expect(stage(), String(pattern)).toMatch(pattern);
    },
  );

  it("the words of the stages say no number of the lab's toy where the scheme's own is meant", async () => {
    show(good);
    await ready();
    await click(railButton("queries"));
    expect(stage()).not.toMatch(/draws 4 random query positions/);
    await click(railButton("grinding"));
    expect(stage()).not.toMatch(/ends in 8 zero bits/);
    await click(railButton("lde"));
    expect(stage()).not.toMatch(/reads it at 4 times as many new points/);
  });
});

describe("a run that ends during the upload", () => {
  /** The run cut after its tenth part, and ended as `outcome` says, with no verifier reached. */
  function endedInUpload(outcome: "failed" | "cancelled", error: object): ProofRun["events"] {
    const kept = throughChunks(good, 10);
    const last = kept[kept.length - 1] as ProofRun["events"][number];
    return [
      ...kept,
      {
        seq: last.seq + 1,
        at: last.at + 50,
        slot: last.slot,
        unixTimestamp: last.unixTimestamp,
        operationId: last.operationId,
        simulated: true,
        type: "operation.finished",
        kind: "prove-and-submit",
        outcome,
        error,
        result: null,
      } as unknown as ProofRun["events"][number],
    ];
  }

  it.each([
    [
      "the network gave no answer",
      "failed",
      {
        kind: "network",
        reason: "timeout",
        raw: "x",
        txId: null,
        mayHaveLanded: false,
        upload: "left",
      },
    ],
    ["it was stopped", "cancelled", { kind: "cancelled", upload: "left" }],
  ] as const)(
    "when %s, the upload stage does not stay active and no later stage is reached",
    async (_why, outcome, error) => {
      const events = endedInUpload(outcome, error);
      fakeFrames({ date: lastProveOp(events).lastAt + 5_000 });
      show(good, events);
      await ready();
      const status = railStatuses();
      expect(status.upload).not.toBe("active");
      expect(status.upload).not.toBe("done");
      for (const id of VERIFIER_STAGES) expect(status[id], id).not.toBe("done");
      expect(status.verdict).not.toBe("done");
      expect(Object.values(status)).not.toContain("active");
    },
  );
});

describe("while the run goes on", () => {
  it("shows the stage the run is at, with no playback controls and no jumping while it runs", async () => {
    // The transaction that checks was sent a moment ago: the first group plays.
    cut(good, upTo(good, submitSent(good)), 100);
    await ready();
    expect(shownStage()).toBe("verify-transcript");
    expect(shownStatus()).toBe("active");
    expect(railStatuses()).toMatchObject({
      upload: "done",
      "verify-transcript": "active",
      "verify-grinding": "upcoming",
      "verify-folds": "upcoming",
      "verify-paths": "upcoming",
      verdict: "upcoming",
    });
    for (const name of ["Play", "Pause", "Restart", "Previous stage", "Next stage"])
      expect(control(name), name).toBeNull();
    for (const id of ids) expect(railButton(id), id).toBeNull();
    expect(
      document
        .querySelector('li[data-hood-stage="verify-transcript"] [aria-label]')
        ?.getAttribute("aria-label"),
    ).toBe("Stage 13 of 17: Transcript and out-of-domain check, now");
  });

  it("the upload shows how many parts have been confirmed", async () => {
    cut(good, throughChunks(good, 10));
    await ready();
    expect(shownStage()).toBe("upload");
    expect(drawingText()?.desc).toMatch(/10 confirmed so far/);
    expect(drawingText()?.desc).toMatch(/in 49 parts of at most 967 bytes/);
    expect(document.querySelector("[data-hood-stage-view]")?.parentElement?.textContent).toMatch(
      new RegExp(`Confirmed10 of ${CHUNKS}`),
    );
  });

  it("each group is named with what it checks, and says it is one of four inside one transaction", async () => {
    const titles = [
      /Transcript and out-of-domain check: group 1 of 4 of the verifier's checks/,
      /Grinding check: group 2 of 4 of the verifier's checks/,
      /Folding check: group 3 of 4 of the verifier's checks/,
      /Merkle path check: group 4 of 4 of the verifier's checks/,
    ];
    const starts = [100, 4_300, 6_700, 11_500];
    for (const [k, title] of titles.entries()) {
      cleanup();
      cut(good, upTo(good, submitSent(good)), starts[k]);
      await ready();
      expect(shownStage(), `group ${k + 1}`).toBe(VERIFIER_STAGES[k]);
      expect(drawingText()?.desc, `group ${k + 1}`).toMatch(title);
      expect(drawingText()?.desc, `group ${k + 1}`).toMatch(/one transaction/i);
      expect(shownStatus()).toBe("active");
    }
    cleanup();
    cut(good, upTo(good, submitSent(good)), 6_700);
    await ready();
    expect(summary()).toMatch(/the program works out D from the opened rows/);
  });

  it("once the run has ended, each group lists what it checks, in the program's order", async () => {
    show(good);
    await ready();
    await click(railButton("verify-transcript"));
    const facts =
      document.querySelector("[data-hood-stage-view]")?.parentElement?.textContent ?? "";
    expect(facts).toMatch(/Limit per transaction1,400,000 CU/);
    expect(facts).toMatch(/Compute in the simulation[\d,]+ CU/);
    await click(railButton("verify-paths"));
    expect(view()).toMatch(/Merkle path check/);
    expect(summary()).toMatch(/goes up its Merkle path/);
  });

  it("the transaction that checks is drawn from its own events: the groups have not begun before it is sent", async () => {
    cut(good, upTo(good, txBuilt("submit-proof")));
    await ready();
    expect(shownStage()).toBe("upload");
    expect(railStatuses()["verify-transcript"]).toBe("upcoming");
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

describe("a proof the verifier refuses", () => {
  /** The failed stage among the four, read from the rail. */
  const failedGroup = () => VERIFIER_STAGES.find((id) => railStatuses()[id] === "failed");

  it("fails one group's stage, marks the later ones as not reached, fails the verdict and says what was refused", async () => {
    const events = withFailedSubmit(good);
    fakeFrames({ date: lastProveOp(events).lastAt + 120_000 });
    show(good, events);
    await ready();
    await advance(5_000);
    const failed = failedGroup();
    expect(failed).toBeDefined();
    const at = VERIFIER_STAGES.indexOf(failed as (typeof VERIFIER_STAGES)[number]);
    VERIFIER_STAGES.forEach((id, k) => {
      if (k < at) expect(railStatuses()[id], id).toBe("done");
      if (k > at) expect(railStatuses()[id], id).toBe("not-reached");
    });
    expect(railStatuses().upload).toBe("done");
    expect(railStatuses().verdict).toBe("failed");
    for (const id of VERIFIER_STAGES.slice(at + 1)) expect(railButton(id), id).toBeNull();
    expect(railButton(failed as string)).not.toBeNull();
    expect(shownStage()).toBe("verdict");
    expect(view()).toContain("Rejected");
    expect(summary().length).toBeGreaterThan(20);
    expect(summary()).toMatch(/rejected|refused|InvalidProof|verifier/i);
  });

  it("a failed run can be stepped through, over the stages it reached", async () => {
    const events = withFailedSubmit(good);
    fakeFrames({ date: lastProveOp(events).lastAt + 120_000 });
    show(good, events);
    await ready();
    await advance(5_000);
    expect(shownStage()).toBe("verdict");
    const failed = failedGroup() as string;
    await click(control("Previous stage"));
    expect(shownStage()).toBe(failed);
    expect(shownStatus()).toBe("failed");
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
    // The drawing is of the board it was given; the words and facts are the scheme's own numbers.
    await click(railButton("trace"));
    expect(drawingText()?.desc).toMatch(/81 rows/);
    expect(shownSvg()?.textContent).toContain("81 rows");
    const trace =
      document.querySelector("[data-hood-stage-view]")?.parentElement?.textContent ?? "";
    expect(trace).toMatch(/Rows64/);
    expect(trace).toMatch(/Columns16/);
    expect(summary()).not.toMatch(/81 rows/);
    await click(railButton("lde"));
    expect(drawingText()?.desc).toMatch(/81 values/);
    // The same stage of a 4x4 live run draws a smaller grid.
    cleanup();
    show(good);
    await ready();
    await click(railButton("statement"));
    const small = [...(shownSvg()?.querySelectorAll("path") ?? [])].filter((p) =>
      /^M[\d.]+ [\d.]+V/.test(p.getAttribute("d") ?? ""),
    ).length;
    expect(statementGrid).toBeGreaterThan(small);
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

  it("the stages of a 9x9 run say its sizes where they matter: 81 trace rows, the stub's 47,092 bytes in 49 parts, four groups of checks", async () => {
    show(big);
    await ready();
    await click(railButton("proof"));
    expect(summary()).toMatch(/47,092 bytes/);
    await click(railButton("upload"));
    expect(summary()).toMatch(/47,092 bytes take 49 transactions/);
    await click(railButton("verify-paths"));
    expect(drawingText()?.desc).toMatch(/group 4 of 4 of the verifier's checks/);
  });
});
