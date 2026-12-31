/**
 * The theatre in step with a live run (spec 8, "Under the hood", "In a live
 * run"), as a component: the operations come from real runs on the simulation,
 * cut at an exact event where a moment of the run is wanted. Where the clock
 * matters, `Date` and the frame loop are faked, so the view is drawn at a
 * known time.
 *
 * - The stages are drawn, not computed: the view says so, and that the shares
 *   are placeholders.
 * - An inline proof's verdict waits for the transaction's result, and the view
 *   says its verifier's stages happen in one transaction.
 * - A refusal by a check before the verifier marks the verifier's stages as
 *   not reached.
 * - Once the run ends, its stages can be stepped through.
 * - No note mentions gnark's commitment extension or Sunspot (spec 8, 15.5).
 */

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import LiveTheatre from "../../src/features/hood/LiveTheatre.tsx";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";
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
  proofRun,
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

// A loaded machine is slow to mount the whole app: the time is not what is tested.
vi.setConfig({ testTimeout: 30_000 });

const ids = groth16Track.stages.map((s) => s.id);
const VERIFIER = ["public-inputs", "pairing"];

let good: ProofRun;
let expired: ProofRun;
let wrong: ProofRun;
let gnark: ProofRun;
let circom: ProofRun;
beforeAll(async () => {
  good = await proofRun("groth16-arkworks");
  expired = await proofRun("groth16-arkworks", { expire: true });
  wrong = await proofRun("groth16-arkworks", { wrong: true });
  gnark = await proofRun("groth16-gnark");
  circom = await proofRun("groth16-circom");
}, 60_000);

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

/** The moment, in the retimed events' time, `ms` after the run's last event. */
const lastAt = (events: ProofRun["events"]) => lastProveOp(events).lastAt;

describe("a live run is drawn, not computed", () => {
  it("says so under the theatre: the stub prover and verifier perform none of the stages, and the shares are placeholders", async () => {
    show(good);
    await ready();
    const root = document.querySelector("[data-hood-system]") as HTMLElement;
    expect(root.dataset.hoodMode).toBe("live");
    const line = document.querySelector("[data-hood-live-honesty]")?.textContent ?? "";
    expect(line).toMatch(/drawn, not computed/);
    expect(line).toMatch(/stub prover and the stub verifier perform none of them/);
    expect(line).toMatch(/placeholder/);
    expect(line).toMatch(/proving time divides among the prover's stages/);
    // It is the stub that is shown. Scheme 1 is built (15.2), so the view is not marked as a preview.
    expect(root.textContent).toContain("Stub prover");
    expect(root.textContent).not.toContain("Preview");
  });

  it("no stage is labelled as computed with toy parameters in a live run: the values are drawn", async () => {
    show(good);
    await ready();
    for (const id of ids) {
      await click(railButton(id));
      const texts = honestyTexts();
      expect(opens(texts, "Toy parameters"), id).toBe(false);
      expect(opens(texts, "Simplified constraints"), id).toBe(false);
    }
    for (const id of [
      "witness",
      "constraints",
      "polynomials",
      "proof",
      "public-inputs",
      "pairing",
    ]) {
      await click(railButton(id));
      expect(honestyKinds(), id).toContain("drawn");
      expect(opens(honestyTexts(), "Drawn, not computed"), id).toBe(true);
    }
  });

  it("a built scheme's compute is the measured figure, beside the spec's estimate, and no placeholder", async () => {
    show(good);
    await ready();
    await click(railButton("pairing"));
    const texts = honestyTexts();
    expect(texts).toContain("Spec 15.4: about 80,000 to 120,000 compute units");
    expect(texts.some((t) => t === "Placeholder: the stub verifier's compute")).toBe(false);
    expect(document.body.textContent).toContain("Compute, measured on the devnet build");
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
});

describe("while the run goes on", () => {
  const cut = (run: ProofRun, events: ProofRun["events"], after = 0) => {
    fakeFrames({ date: lastAt(events) + after });
    return show(run, events);
  };

  it("shows the stage the run is at, and has no playback controls and no jumping while it runs", async () => {
    const events = withProgress(through(good, stepStarted("prove")), "prove", 0.95);
    cut(good, events);
    await ready();
    expect(shownStage()).toBe("polynomials");
    expect(shownStatus()).toBe("active");
    expect(railStatuses()).toMatchObject({
      statement: "done",
      witness: "done",
      constraints: "done",
      polynomials: "active",
      proof: "upcoming",
    });
    for (const name of ["Play", "Pause", "Restart", "Previous stage", "Next stage"])
      expect(control(name), name).toBeNull();
    for (const id of ids) expect(railButton(id), id).toBeNull();
    // The rail still names every stage and its state, for a screen reader.
    expect(
      document
        .querySelector('li[data-hood-stage="witness"] [aria-label]')
        ?.getAttribute("aria-label"),
    ).toBe("Stage 2 of 9: Witness, done");
  });

  it("an inline proof's verdict waits for the transaction's result: with the stages played and no result, it says it is waiting", async () => {
    const sent = through(
      good,
      (e) =>
        e.type === "tx.sent" &&
        good.events.some(
          (b) => b.type === "tx.built" && b.txId === e.txId && b.label === "submit-proof",
        ),
    );
    cut(good, sent, 120_000);
    await ready();
    expect(railStatuses()).toMatchObject({
      delivery: "done",
      "public-inputs": "done",
      pairing: "active",
      verdict: "upcoming",
    });
    expect(document.querySelector("[data-hood-waiting]")?.textContent).toBe(
      "Waiting for the transaction's result.",
    );
    // The line says that on-chain the verifier's stages are one transaction.
    expect(document.querySelector("[data-hood-one-transaction]")).not.toBeNull();
    // Showing the verdict now would show a result nobody has.
    await advance(60_000);
    expect(railStatuses().verdict).toBe("upcoming");
    expect(document.querySelector("[data-hood-waiting]")).not.toBeNull();
  });

  it("when the result comes the waiting line goes and the verdict is drawn", async () => {
    const sent = through(
      good,
      (e) =>
        e.type === "tx.sent" &&
        good.events.some(
          (b) => b.type === "tx.built" && b.txId === e.txId && b.label === "submit-proof",
        ),
    );
    fakeFrames({ date: lastAt(sent) + 120_000 });
    const { rerender } = show(good, sent);
    await ready();
    expect(document.querySelector("[data-hood-waiting]")).not.toBeNull();
    // The same run, with its result in: it is accepted a moment later.
    vi.setSystemTime(lastAt(good.events) + 120_000);
    rerender(<LiveTheatre op={lastProveOp(good.events)} board={good.board} />);
    await advance(2_000);
    expect(document.querySelector("[data-hood-waiting]")).toBeNull();
    expect(railStatuses().verdict).toBe("done");
    expect(railStatuses()["public-inputs"]).toBe("done");
    expect(railStatuses().pairing).toBe("done");
    expect(view()).toContain("Accepted");
  });
});

describe("a refusal before the verifier", () => {
  it("marks the verifier's stages as not reached, fails the verdict, and says what refused it", async () => {
    show(expired);
    await ready();
    expect(railStatuses()).toEqual({
      statement: "done",
      witness: "done",
      constraints: "done",
      polynomials: "done",
      proof: "done",
      delivery: "done",
      "public-inputs": "not-reached",
      pairing: "not-reached",
      verdict: "failed",
    });
    expect(shownStage()).toBe("verdict");
    expect(shownStatus()).toBe("failed");
    expect(view()).toContain("Refused before the verifier");
    expect(summary().length).toBeGreaterThan(20);
    // The verifier's stages cannot be jumped to: they did not happen.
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
    expect(name).toBe("Stage 8 of 9: Pairing check, not reached");
  });
});

describe("a wrong solution", () => {
  it("fails at the witness, reaches no later stage, and says no valid proof can exist", async () => {
    show(wrong);
    await ready();
    await waitFor(() => expect(railStatuses().verdict).toBe("failed"));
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
    expect(summary()).toMatch(/no valid proof can exist/);
    await click(railButton("witness"));
    expect(shownStatus()).toBe("failed");
    expect(summary()).toMatch(/no valid proof can exist/);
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
    expect(shownStage()).toBe("witness");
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
    await advance(120_000);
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

describe("the first on-chain stage of a live Groth16 run", () => {
  it("its plain-words line and text equivalent name the point check before the folding of the public inputs (spec 8)", async () => {
    show(good);
    await ready();
    await click(railButton("public-inputs"));
    for (const text of [summary(), drawingText()?.desc ?? ""]) {
      const check = Math.max(text.search(/subgroup/), text.search(/curve/));
      const fold = text.search(/public inputs/);
      expect(text).toMatch(/subgroup/);
      expect(fold).toBeGreaterThan(check);
    }
  });
});

describe("the notes for the schemes that differ from plain Groth16", () => {
  /** Every note the view shows over all the stages the run reached, with the stage it is on. */
  async function everything(run: ProofRun): Promise<string[]> {
    show(run);
    await ready();
    const out: string[] = [];
    for (const id of ids) {
      await click(railButton(id));
      // The notes sit beside the summary, in the list that is not the honesty labels.
      const column = document.querySelector("[data-hood-summary]")?.parentElement;
      const notes = [...(column?.querySelectorAll(":scope > ul:not([aria-label]) > li") ?? [])].map(
        (li) => li.textContent ?? "",
      );
      out.push(...notes.map((n) => `${id}: ${n}`));
    }
    cleanup();
    return out;
  }

  it("no Groth16 scheme, gnark included, carries a note about a commitment extension or Sunspot, and each says what the stages are", {
    timeout: 180_000,
  }, async () => {
    for (const run of [good, circom, gnark]) {
      const notes = await everything(run);
      expect(notes.some((n) => /commitment|extension|Sunspot|Noir/i.test(n))).toBe(false);
      expect(notes.filter((n) => /plain Groth16 over BLS12-381/.test(n))).toHaveLength(1);
      expect(notes.find((n) => /plain Groth16/.test(n))).toMatch(/^public-inputs: /);
      expect(notes.find((n) => /plain Groth16/.test(n))).toContain(
        "as the program's own verifier checks it (spec 15.4)",
      );
    }
  });
});
