/**
 * The theatre in step with a live PLONK run (spec 8, "Under the hood", "In a
 * live run"), as a component. The operations come from real runs on the
 * simulation with its PLONK stub, cut at an exact event where a moment of the
 * run is wanted. Where the clock matters, `Date` and the frame loop are faked,
 * so the view is drawn at a known time.
 *
 * - The stages are drawn, not computed: the view says so, and that the shares
 *   are placeholders.
 * - The stub's stages drive the prover's: the gate table, then the five rounds.
 * - The verdict waits for the transaction's result, and the view says that on
 *   chain all the verifier's stages are one transaction.
 * - A refusal before the verifier marks its stages as not reached; the
 *   verifier's own refusal fails the pairing check.
 * - Once the run ends, its stages can be stepped through.
 */

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import LiveTheatre from "../../src/features/hood/LiveTheatre.tsx";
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
  stepStarted,
  through,
  waitFor,
  withProgress,
} from "./helpers.tsx";
import { PLONK_IDS, plonkRun, withRejectedProof } from "./plonk-helpers.tsx";

// A loaded machine is slow to mount the whole app: the time is not what is tested.
vi.setConfig({ testTimeout: 60_000 });

const ids = PLONK_IDS;
const VERIFIER = ["transcript", "combine", "pairing"];

let good: ProofRun;
let expired: ProofRun;
let wrong: ProofRun;
let big: ProofRun;
beforeAll(async () => {
  good = await plonkRun();
  expired = await plonkRun({ expire: true });
  wrong = await plonkRun({ wrong: true });
  big = await plonkRun({ boxSide: 3 });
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

/** Waits for the track's data to be computed and the first drawing to be on screen. */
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
const column = () =>
  document.querySelector("[data-hood-summary]")?.parentElement?.textContent ?? "";
const lastAt = (events: ProofRun["events"]) => lastProveOp(events).lastAt;
const sentOf = (run: ProofRun) =>
  through(
    run,
    (e) =>
      e.type === "tx.sent" &&
      run.events.some(
        (b) => b.type === "tx.built" && b.txId === e.txId && b.label === "submit-proof",
      ),
  );

describe("a live run is drawn, not computed", () => {
  it("says so under the theatre: the stub prover and verifier perform none of the stages, and the shares are placeholders", async () => {
    show(good);
    await ready();
    const root = document.querySelector("[data-hood-system]") as HTMLElement;
    expect(root.dataset.hoodMode).toBe("live");
    expect(root.dataset.hoodSystem).toBe("plonk");
    const line = document.querySelector("[data-hood-live-honesty]")?.textContent ?? "";
    expect(line).toMatch(/drawn, not computed/);
    expect(line).toMatch(/stub prover and the stub verifier perform none of them/);
    expect(line).toMatch(/placeholder/);
    expect(line).toMatch(/proving time divides among the prover's stages/);
    expect(root.textContent).toContain("Stub prover");
    // PLONK is a built scheme (15.2), so the view is not marked as a preview.
    expect(root.textContent).not.toContain("Preview");
  });

  it("no stage is labelled as computed with toy parameters in a live run: every value is drawn", async () => {
    show(good);
    await ready();
    for (const id of ids) {
      await click(railButton(id));
      const texts = honestyTexts();
      expect(opens(texts, "Toy parameters"), id).toBe(false);
      expect(opens(texts, "Simplified constraints"), id).toBe(false);
    }
    for (const id of ids.filter((i) => i !== "statement" && i !== "delivery" && i !== "verdict")) {
      await click(railButton(id));
      expect(honestyKinds(), id).toContain("drawn");
      expect(opens(honestyTexts(), "Drawn, not computed"), id).toBe(true);
    }
  });

  it("the verdict is the stub's, labelled as such, and is not offered as a computed result", async () => {
    show(good);
    await ready();
    await click(railButton("verdict"));
    expect(honestyKinds()).toContain("stub");
    expect(honestyKinds()).not.toContain("toy");
  });

  it("the lab's transcript and toy-field notes are not shown live: the run did not compute them", async () => {
    show(good);
    await ready();
    for (const id of ids) {
      await click(railButton(id));
      expect(column(), id).not.toMatch(/toy field of|shortened transcript over small toy numbers/);
    }
  });

  it("a built scheme's compute is the measured figure, with no estimate of 148,000 and no placeholder, and the proof's size is 624 bytes", async () => {
    show(good);
    await ready();
    await click(railButton("pairing"));
    const texts = honestyTexts();
    expect(texts.some((t) => /148,000/.test(t))).toBe(false);
    expect(honestyKinds()).toContain("measured");
    expect(texts).not.toContain("Placeholder: the stub verifier's compute");
    expect(column()).toContain("Compute, measured on the devnet build");
    expect(column()).not.toMatch(/968,000|mosaic-plonk|not written yet/);
    await click(railButton("proof"));
    expect(column()).toMatch(/624 B/);
    await click(railButton("delivery"));
    expect(honestyTexts().find((t) => t.startsWith("Placeholder:"))).toContain("stub's proof");
  });

  it("says the verifier's stages all happen inside one transaction, the one that records the winner and pays", async () => {
    show(good);
    await ready();
    const line = document.querySelector("[data-hood-one-transaction]")?.textContent ?? "";
    expect(line).toMatch(/all happen inside one transaction/);
    expect(line).toMatch(/records the winner and pays/);
    expect(document.querySelector("[data-hood-chunked]")).toBeNull();
  });

  it("the delivery says the run's own transaction: its size and the stub's proof size, not the lab's", async () => {
    show(good);
    await ready();
    await click(railButton("delivery"));
    const op = lastProveOp(good.events);
    const tx = op.txs[op.txOrder[op.txOrder.length - 1] as string];
    expect(tx?.sizeBytes).toBe(327 + 624);
    expect(drawingText()?.desc).toContain("951 bytes in all");
    expect(drawingText()?.desc).toContain("so the proof fits one transaction");
  });
});

describe("while the run goes on", () => {
  const cut = (run: ProofRun, events: ProofRun["events"], after = 0) => {
    fakeFrames({ date: lastAt(events) + after });
    return show(run, events);
  };

  it("shows the stage the run is at, and has no playback controls and no jumping while it runs", async () => {
    const events = withProgress(through(good, stepStarted("prove")), "prove", 0.6);
    cut(good, events);
    await ready();
    expect(shownStage()).toBe("round-3");
    expect(shownStatus()).toBe("active");
    expect(railStatuses()).toMatchObject({
      statement: "done",
      gates: "done",
      "round-1": "done",
      "round-2": "done",
      "round-3": "active",
      "round-4": "upcoming",
      proof: "upcoming",
    });
    for (const name of ["Play", "Pause", "Restart", "Previous stage", "Next stage"])
      expect(control(name), name).toBeNull();
    for (const id of ids) expect(railButton(id), id).toBeNull();
    expect(
      document
        .querySelector('li[data-hood-stage="gates"] [aria-label]')
        ?.getAttribute("aria-label"),
    ).toBe("Stage 2 of 13: Gate table and copy constraints, done");
  });

  it("while the stub loads and computes the witness the gate table is the stage shown", async () => {
    cut(good, through(good, stepStarted("compute-witness")));
    await ready();
    expect(shownStage()).toBe("gates");
    expect(railStatuses().statement).toBe("done");
    expect(railStatuses()["round-1"]).toBe("upcoming");
  });

  it("an inline proof's verdict waits for the transaction's result: with the stages played and no result, it says it is waiting", async () => {
    const sent = sentOf(good);
    cut(good, sent, 120_000);
    await ready();
    expect(railStatuses()).toMatchObject({
      delivery: "done",
      transcript: "done",
      combine: "done",
      pairing: "active",
      verdict: "upcoming",
    });
    expect(document.querySelector("[data-hood-waiting]")?.textContent).toBe(
      "Waiting for the transaction's result.",
    );
    expect(document.querySelector("[data-hood-one-transaction]")).not.toBeNull();
    // Showing the verdict now would show a result nobody has.
    await advance(60_000);
    expect(railStatuses().verdict).toBe("upcoming");
    expect(document.querySelector("[data-hood-waiting]")).not.toBeNull();
  });

  it("when the result comes the waiting line goes and the verdict is drawn", async () => {
    const sent = sentOf(good);
    fakeFrames({ date: lastAt(sent) + 120_000 });
    const { rerender } = show(good, sent);
    await ready();
    expect(document.querySelector("[data-hood-waiting]")).not.toBeNull();
    vi.setSystemTime(lastAt(good.events) + 120_000);
    rerender(<LiveTheatre op={lastProveOp(good.events)} board={good.board} />);
    await advance(2_000);
    expect(document.querySelector("[data-hood-waiting]")).toBeNull();
    expect(railStatuses().verdict).toBe("done");
    for (const id of VERIFIER) expect(railStatuses()[id], id).toBe("done");
    expect(view()).toContain("Accepted");
  });
});

describe("a refusal before the verifier", () => {
  it("marks the verifier's stages as not reached, fails the verdict, and says what refused it", async () => {
    show(expired);
    await ready();
    expect(railStatuses()).toEqual({
      statement: "done",
      gates: "done",
      "round-1": "done",
      "round-2": "done",
      "round-3": "done",
      "round-4": "done",
      "round-5": "done",
      proof: "done",
      delivery: "done",
      transcript: "not-reached",
      combine: "not-reached",
      pairing: "not-reached",
      verdict: "failed",
    });
    expect(shownStage()).toBe("verdict");
    expect(shownStatus()).toBe("failed");
    expect(view()).toContain("Refused before the verifier");
    expect(summary().length).toBeGreaterThan(20);
    for (const id of VERIFIER) expect(railButton(id), id).toBeNull();
    expect(railButton("delivery")).not.toBeNull();
    expect(document.querySelector("[data-hood-waiting]")).toBeNull();
  });

  it("the not-reached stages are named as such in the rail", async () => {
    show(expired);
    await ready();
    const name = document
      .querySelector('li[data-hood-stage="pairing"] [aria-label]')
      ?.getAttribute("aria-label");
    expect(name).toBe("Stage 12 of 13: Pairing check, not reached");
  });
});

describe("a refusal by the verifier", () => {
  it("fails the pairing check: the transcript and the combination are done, and the verdict is a rejection", async () => {
    const events = withRejectedProof(good);
    fakeFrames({ date: lastAt(events) + 120_000 });
    show(good, events);
    await ready();
    await waitFor(() => expect(railStatuses().verdict).toBe("failed"));
    expect(railStatuses()).toMatchObject({
      delivery: "done",
      transcript: "done",
      combine: "done",
      pairing: "failed",
      verdict: "failed",
    });
    await click(railButton("pairing"));
    expect(shownStatus()).toBe("failed");
    expect(summary()).toMatch(/the proof is rejected/);
    expect(document.querySelector("[data-hood-waiting]")).toBeNull();
  });
});

describe("a wrong solution", () => {
  it("fails at the gate table, reaches no later stage, and says no valid proof can exist", async () => {
    show(wrong);
    await ready();
    await waitFor(() => expect(railStatuses().verdict).toBe("failed"));
    expect(railStatuses()).toEqual({
      statement: "done",
      gates: "failed",
      "round-1": "not-reached",
      "round-2": "not-reached",
      "round-3": "not-reached",
      "round-4": "not-reached",
      "round-5": "not-reached",
      proof: "not-reached",
      delivery: "not-reached",
      transcript: "not-reached",
      combine: "not-reached",
      pairing: "not-reached",
      verdict: "failed",
    });
    expect(summary()).toMatch(/no valid proof can exist/);
    await click(railButton("gates"));
    expect(shownStatus()).toBe("failed");
    expect(summary()).toMatch(/no valid witness, so no proof is made/);
    expect(summary()).toMatch(/gate \d+ of \d+, row \d/);
  });
});

describe("after the run", () => {
  it("rests on the verdict, and the stages can be stepped through again, back and forward", async () => {
    show(good);
    await ready();
    expect(shownStage()).toBe("verdict");
    expect(Object.values(railStatuses())).toEqual(Array(ids.length).fill("done"));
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

  it("every stage of the run can be jumped to from the list, each with its drawing and plain words", async () => {
    show(good);
    await ready();
    for (const id of ids) {
      await click(railButton(id));
      expect(shownStage()).toBe(id);
      expect(summary().length).toBeGreaterThan(30);
      expect(
        document.querySelector("[data-hood-stage-view] svg[role=img] desc")?.textContent?.length,
      ).toBeGreaterThan(30);
    }
  });

  it("a failed run can be stepped through too, over the stages it reached", async () => {
    show(wrong);
    await ready();
    await waitFor(() => expect(railStatuses().verdict).toBe("failed"));
    expect(shownStage()).toBe("verdict");
    await click(control("Previous stage"));
    expect(shownStage()).toBe("gates");
    await click(control("Previous stage"));
    expect(shownStage()).toBe("statement");
    await click(control("Next stage"));
    await click(control("Next stage"));
    expect(shownStage()).toBe("verdict");
    expect(control("Next stage")?.getAttribute("aria-disabled")).toBe("true");
  });

  it("restart plays the run's stages again from the first", async () => {
    show(good);
    await ready();
    fakeFrames();
    await click(control("Restart"));
    expect(shownStage()).toBe("statement");
    await advance(180_000);
    expect(shownStage()).toBe("verdict");
  });
});

describe("with reduced motion", () => {
  it("a finished run's stages are stepped through without movement", async () => {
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
});

describe("the board a live run draws", () => {
  /** Rows of the gate table for a 4x4 board of `givens` givens: 7 + 48 + 72 + 1 with one more public row per given. */
  const rowsFor = (givens: number) => givens + 1 + 48 + 72 + 1;
  const domainFor = (rows: number) => (rows <= 128 ? 128 : 256);

  it("a 4x4 run draws its own board: the gate table has the rows its own givens give, padded to its own domain", async () => {
    const givens = Array.from(good.board.givens).filter(Boolean).length;
    const rows = rowsFor(givens);
    show(good);
    await ready();
    await click(railButton("gates"));
    expect(column()).toMatch(new RegExp(`Gates${rows}`));
    expect(column()).toMatch(new RegExp(`Wires${domainFor(rows) * 3}`));
    if (domainFor(rows) > rows) expect(column()).toContain(`Padded to${domainFor(rows)} rows`);
    expect(drawingText()?.desc).toContain(`${givens + 1} for the public inputs`);
    expect(
      document.querySelector("[data-hood-live-honesty]")?.parentElement?.textContent,
    ).not.toContain("drawn on the lab's 4x4 sample");
    await click(railButton("statement"));
    expect(drawingText()?.desc).toContain(`the givens, ${givens} cells`);
  });

  it("a 9x9 run is drawn on the lab's 4x4 sample, and the view says so; its own wallet is the one named", async () => {
    show(big);
    await ready();
    await waitFor(() => expect(railStatuses().verdict).toBe("done"));
    const footer =
      document.querySelector("[data-hood-live-honesty]")?.parentElement?.textContent ?? "";
    expect(footer).toContain("This board size is drawn on the lab's 4x4 sample.");
    await click(railButton("statement"));
    // The statement names the 9x9 run's wallet, not the lab's sample wallet.
    expect(drawingText()?.desc).not.toContain("2HZr…S2h1");
  });
});
