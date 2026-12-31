/**
 * Shared pieces of the "Under the hood" and Proof lab tests (spec 8, 9 App
 * row): reading the theatre's DOM hooks, a deterministic clock for the lab,
 * the reduced-motion setting, and real simulated proof runs whose events can
 * be cut and retimed so the live view is tested at an exact moment.
 */

import { act, fireEvent } from "@testing-library/react";
import { expect, vi } from "vitest";
import {
  type ChainEvent,
  createMemorySolutionStore,
  type SchemeKey,
  schemeByKey,
} from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import {
  createActivityState,
  foldActivity,
  type OperationView,
  selectOperations,
} from "../../src/features/activity/model.ts";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";
import { createInput, puzzle } from "../helpers/sim.ts";

// ---------------------------------------------------------------- DOM hooks

/** The Groth16 stages in the order of spec 8, by the ids the track gives them. */
export const GROTH16_IDS = groth16Track.stages.map((s) => s.id);

/** `id:status` of every stage of the rail, in order. */
export function railStatuses(root: ParentNode = document): Record<string, string> {
  const out: Record<string, string> = {};
  for (const li of root.querySelectorAll<HTMLElement>("li[data-hood-stage]"))
    out[li.dataset.hoodStage as string] = li.dataset.status as string;
  return out;
}

/** The id of the stage the theatre shows now. */
export function shownStage(root: ParentNode = document): string | null {
  return root.querySelector<HTMLElement>("[data-hood-stage-view]")?.dataset.hoodStageView ?? null;
}

/** The status of the stage the theatre shows now. */
export function shownStatus(root: ParentNode = document): string | null {
  return root.querySelector<HTMLElement>("[data-hood-stage-view]")?.dataset.status ?? null;
}

/** The labels of the honesty list of the shown stage, in the words the page uses. */
export function honestyTexts(root: ParentNode = document): string[] {
  return [...root.querySelectorAll<HTMLElement>("[data-honesty]")].map(
    (el) => el.textContent?.trim() ?? "",
  );
}

/**
 * True when one of the labels opens with the mark (spec 8: each label "still opens with its
 * mark"). The tail of a label is plain words the spec does not fix, so only its opening is read.
 */
export function opens(texts: readonly string[], mark: string): boolean {
  return texts.some((t) => t.startsWith(mark));
}

/** The kinds of the honesty labels of the shown stage. */
export function honestyKinds(root: ParentNode = document): string[] {
  return [...root.querySelectorAll<HTMLElement>("[data-honesty]")].map(
    (el) => el.dataset.honesty as string,
  );
}

/** The rail's button for a stage, or null when the stage cannot be jumped to. */
export function railButton(id: string, root: ParentNode = document): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>(`li[data-hood-stage="${id}"] button`);
}

/**
 * The drawing of the stage shown. During a crossfade the previous stage's drawing is kept, hidden
 * from assistive technology, beside it: this is the one that is not hidden.
 */
export function shownSvg(root: ParentNode = document): SVGElement | null {
  const all = root.querySelectorAll<SVGElement>("[data-hood-stage-view] svg[role=img]");
  return [...all].find((svg) => svg.closest("[aria-hidden=true]") === null) ?? null;
}

/** The text equivalent and title of the shown drawing, read the way a screen reader would. */
export function drawingText(root: ParentNode = document): { title: string; desc: string } | null {
  const svg = shownSvg(root);
  if (!svg) return null;
  const read = (ref: string) =>
    ref
      .split(/\s+/)
      .map((id) => root.ownerDocument?.getElementById(id) ?? document.getElementById(id))
      .map((el) => el?.textContent ?? "")
      .join(" | ");
  const [t = "", d = ""] = (svg.getAttribute("aria-labelledby") ?? "").split(/\s+/);
  return { title: read(t), desc: read(d) };
}

/** A control by its accessible name (an `aria-label`). */
export function control(name: string, root: ParentNode = document): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
}

/** Polls until `check` stops throwing, on real timers, by the wall clock. */
export async function waitFor(check: () => void | Promise<void>, timeoutMs = 8_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      last = error;
    }
    if (Date.now() > end) throw last;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
}

// ---------------------------------------------------------------- time and motion

/**
 * Fakes the frame loop only: requestAnimationFrame, its clock and, when asked,
 * `Date`. Real timers stay real, so lazy chunks and promises still settle.
 */
export function fakeFrames(options: { date?: number } = {}): void {
  vi.useFakeTimers({
    toFake: [
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
      ...(options.date !== undefined ? (["Date"] as const) : []),
    ],
  });
  if (options.date !== undefined) vi.setSystemTime(options.date);
}

/** Moves the fake frame clock by `ms`, flushing React's updates. */
export async function advance(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

/**
 * Lets a stage that a step or a jump started play to its end, on the fake frame clock (spec 8,
 * "Proof lab": a step "starts the stage it lands on from its beginning ... While it is paused, the
 * drawing plays to its end and stops"; a jump plays the chosen stage in a loop). Does nothing while
 * the run plays, whose stages are meant to go on, or when no stage control is offered (reduced
 * motion), where the stage is whole at once.
 *
 * A stepped stage stops at its end. A looping stage never stops, so this waits for its drawing to
 * reach the end (its status is done or failed, in the rest before it loops again) and then stops it there
 * with the stage control, which leaves the stage whole and still.
 */
export async function settle(): Promise<void> {
  for (let i = 0; i < 600; i++) {
    // A run that replaced this one meanwhile plays on its own: nothing to wait for.
    if (control("Pause")) return;
    const stage = document.querySelector<HTMLElement>("[data-hood-stage-control]");
    if (stage?.dataset.hoodStageControl !== "moving") return;
    // A stage that ends in failure is "failed" at its end, as one that succeeds is "done", and one
    // whose outcome is not known is "unknown".
    const status = document.querySelector<HTMLElement>("[data-hood-stage-view]")?.dataset.status;
    if (status === "done" || status === "failed" || status === "unknown") {
      await act(async () => {
        fireEvent.click(stage);
      });
      return;
    }
    await advance(250);
  }
  throw new Error("the stage did not reach its end");
}

/**
 * Jumps to a stage from the list, in a page that runs on real timers, and stops the loop the jump
 * starts (spec 8, "Step and jump"). happy-dom's animation frames follow one another with no gap, so a
 * loop left going keeps React busy and an awaited `act` never returns. The stage control pauses the
 * stage where it is, and the stage is the one chosen.
 */
export async function jumpAndHold(id: string, toEnd = false): Promise<void> {
  const rail = railButton(id);
  if (!rail) throw new Error(`no stage ${id} in the list`);
  // A plain click returns at once (its `act` is synchronous), with the loop started.
  fireEvent.click(rail);
  if (toEnd) {
    // The stage plays to its end, where it is held.
    await waitFor(
      () =>
        expect(["done", "failed", "unknown"]).toContain(
          document.querySelector<HTMLElement>("[data-hood-stage-view]")?.dataset.status,
        ),
      60_000,
    );
  }
  await act(async () => {
    const stage = document.querySelector<HTMLElement>("[data-hood-stage-control]");
    if (stage?.dataset.hoodStageControl === "moving") fireEvent.click(stage);
  });
}

/**
 * Gives the bar of controls a width, where happy-dom measures none. The bar swaps the speed's
 * radio buttons for one button that cycles when it is narrower than 488 px (spec 8 names the
 * four speeds only), and an unmeasured bar counts as 0 px wide.
 */
export function measureBar(width: number): void {
  const original = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const rect = original.call(this);
    if (!this.matches('fieldset[aria-label="Playback"]')) return rect;
    return { ...rect.toJSON(), width, right: rect.left + width, x: rect.x } as DOMRect;
  };
  measuredBar.push(original);
}
const measuredBar: Array<typeof Element.prototype.getBoundingClientRect> = [];
/** Undoes {@link measureBar}. */
export function unmeasureBar(): void {
  const first = measuredBar[0];
  if (first) Element.prototype.getBoundingClientRect = first;
  measuredBar.length = 0;
}

/** Sets the person's reduced-motion preference for the page. */
export function setReducedMotion(reduce: boolean): void {
  const matchMedia = (query: string) => ({
    matches: reduce && /prefers-reduced-motion:\s*reduce/.test(query),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });
  vi.stubGlobal("matchMedia", matchMedia);
  window.matchMedia = matchMedia as unknown as typeof window.matchMedia;
}

// ---------------------------------------------------------------- simulated proof runs

export interface ProofRun {
  /** Every event of the gateway, retimed to a fixed 40 ms spacing from `BASE`. */
  readonly events: readonly ChainEvent[];
  /** The index in `events` where the proof operation's events start. */
  readonly start: number;
  readonly scheme: ReturnType<typeof schemeByKey>;
  readonly bounty: string;
  readonly board: { boxSide: 2; givens: Uint8Array; solution: Uint8Array };
  /** What the call rejected with, when it did. */
  readonly error: unknown;
}

/** The first timestamp of a retimed run. */
export const BASE = 1_700_000_000_000;
/** The spacing of retimed events, in milliseconds. */
export const SPACING = 40;

export interface ProofRunOptions {
  /** A wrong solution: one cell repeats a value. */
  wrong?: boolean;
  /** The bounty has expired when the proof is sent. */
  expire?: boolean;
  /** The same wallet proves twice; the run returned is the second. */
  again?: boolean;
}

/**
 * A real "prove and submit" on a fresh simulated chain, with the stub prover
 * at a twentieth of its placeholder times. The events are retimed so a test
 * knows each event's moment exactly.
 */
export async function proofRun(
  key: SchemeKey = "groth16-arkworks",
  options: ProofRunOptions = {},
): Promise<ProofRun> {
  const gw: SimulatedGateway = await createSimulatedGateway({
    persist: false,
    bots: false,
    solutionStore: createMemorySolutionStore(),
    proverTimeScale: 0.05,
  });
  try {
    gw.simulation.setSpeed(16);
    const raw: ChainEvent[] = [];
    gw.subscribe((e) => raw.push(e));
    const creator = await gw.simulation.addDemoSigner("creator");
    const solver = await gw.simulation.addDemoSigner("solver");
    const scheme = schemeByKey(key);
    const p = puzzle(2, 9);
    const made = await gw.createBounty(
      createInput(p, {
        mode: "proof",
        scheme: scheme.id,
        winners: 2,
        schedule: { expiresIn: 3_600 },
      }),
      { signer: creator },
    );
    if (options.again) {
      await gw.proveAndSubmit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    }
    if (options.expire) await gw.simulation.jumpTo(made.bounty, "expiry");
    const solution = options.wrong ? wrongOf(p.solution, p.givens) : p.solution;
    const startedAt = raw.length;
    let error: unknown = null;
    await gw
      // A refusal by a check before the verifier reaches the program only when the gateway's own
      // early checks (7.5) are skipped; a wrong solution is refused before anything is sent.
      .proveAndSubmit(
        { bounty: made.bounty, solution },
        { signer: solver, unchecked: options.expire === true || options.again === true },
      )
      .catch((e: unknown) => {
        error = e;
      });
    const events = raw.map((e, i) => ({ ...e, at: BASE + i * SPACING }));
    const start = events.findIndex(
      (e, i) =>
        i >= startedAt && e.type === "operation.started" && e.operation.kind === "prove-and-submit",
    );
    return {
      events,
      start,
      scheme,
      bounty: made.bounty,
      board: { boxSide: 2, givens: p.givens, solution },
      error,
    };
  } finally {
    gw.dispose();
  }
}

/** A board that repeats a value: the first empty cell takes the value of the cell after it. */
function wrongOf(solution: Uint8Array, givens: Uint8Array): Uint8Array {
  const out = solution.slice();
  const cell = givens.findIndex((g, i) => g === 0 && (out[i + 1] ?? 0) !== out[i]);
  out[cell] = out[cell + 1] as number;
  return out;
}

/** The last prove-and-submit operation of an event list. */
export function lastProveOp(events: readonly ChainEvent[]): OperationView {
  const state = foldActivity(createActivityState(), events);
  const op = selectOperations(state, (o) => o.kind === "prove-and-submit")[0];
  if (!op) throw new Error("no proof operation in the events");
  return op;
}

/** The events up to and including the first one `match` accepts, from the run's start. */
export function through(
  run: ProofRun,
  match: (e: ChainEvent, index: number) => boolean,
): ChainEvent[] {
  const at = run.events.findIndex((e, i) => i >= run.start && match(e, i));
  if (at < 0) throw new Error("no event matches");
  return run.events.slice(0, at + 1);
}

/** The first event of a stage, and its finish. */
export const stepStarted =
  (step: string) =>
  (e: ChainEvent): boolean =>
    e.type === "step.started" && e.step === step;
export const stepFinished =
  (step: string) =>
  (e: ChainEvent): boolean =>
    e.type === "step.finished" && e.step === step;

/** Adds a progress report of `step` at `fraction`, at the moment of the last event. */
export function withProgress(
  events: readonly ChainEvent[],
  step: string,
  fraction: number,
): ChainEvent[] {
  const last = events[events.length - 1] as ChainEvent;
  const started = [...events].reverse().find((e) => e.type === "step.started" && e.step === step);
  if (started?.type !== "step.started") throw new Error(`${step} has not started`);
  return [
    ...events,
    {
      type: "step.progress",
      seq: last.seq + 1,
      at: last.at,
      slot: last.slot,
      unixTimestamp: last.unixTimestamp,
      operationId: started.operationId,
      simulated: true,
      stepId: started.stepId,
      step: started.step,
      fraction,
    },
  ];
}

// ---------------------------------------------------------------- recording a live run

/** What the page showed at one moment, and what the chain had said by then. */
export interface Snapshot {
  readonly stages: Record<string, string>;
  readonly waiting: boolean;
  readonly events: ReadonlySet<string>;
}

/**
 * Records the rail of the theatre at every change to the page, with the
 * gateway's events seen so far. `eventsOf` gives the names of the events the
 * chain has emitted.
 */
export function record(eventsOf: () => ReadonlySet<string>) {
  const snaps: Snapshot[] = [];
  const take = () => {
    if (!document.querySelector("[data-hood-mode=live] li[data-hood-stage]")) return;
    const stages = railStatuses();
    const last = snaps.at(-1);
    const waiting = document.querySelector("[data-hood-waiting]") !== null;
    if (last && JSON.stringify(last.stages) === JSON.stringify(stages) && last.waiting === waiting)
      return;
    snaps.push({ stages, waiting, events: new Set(eventsOf()) });
  };
  const observer = new MutationObserver(take);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["data-status"],
  });
  take();
  return { snaps, stop: () => observer.disconnect() };
}

/** The checks that make a run's stages "follow" the stub's: held at every snapshot. */
export function expectFollowsTheRun(snaps: readonly Snapshot[], withEvents = true) {
  expect(snaps.length).toBeGreaterThan(3);
  // Without the chain's events in reach (the walkthrough keeps its own), only the order is held.
  const started = (e: Snapshot, name: string) => !withEvents || e.events.has(name);
  for (const s of snaps) {
    const at = (id: string) => s.stages[id] ?? "upcoming";
    const begun = (id: string) => at(id) !== "upcoming";
    // The first prover stage follows the stub's loading and witness stages.
    if (begun("witness")) expect(started(s, "step.started:load-prover")).toBe(true);
    if (at("witness") === "done") expect(started(s, "step.finished:compute-witness")).toBe(true);
    // The others divide its proving stage: they wait for it, and for the witness.
    for (const id of ["constraints", "polynomials"]) {
      if (begun(id)) {
        expect(at("witness"), `${id} before the witness is done`).toBe("done");
        expect(started(s, "step.started:prove")).toBe(true);
      }
    }
    if (begun("polynomials")) expect(at("constraints")).not.toBe("upcoming");
    if (at("constraints") === "active") expect(at("polynomials")).toBe("upcoming");
    // The proof's stage follows serialising.
    if (begun("proof")) {
      expect(at("polynomials")).toBe("done");
      expect(started(s, "step.started:serialise")).toBe(true);
    }
    if (begun("delivery")) expect(at("proof")).toBe("done");
    // The verifier's stages play after the delivery; the verdict after them and after the result.
    if (begun("public-inputs")) expect(at("delivery")).toBe("done");
    if (begun("pairing")) expect(at("public-inputs")).toBe("done");
    if (begun("verdict")) {
      expect(at("pairing")).toBe("done");
      expect(started(s, "tx.processed")).toBe(true);
    }
  }
  // Every stage was drawn, in order of the stages.
  const firstSeen = GROTH16_IDS.map((id) =>
    snaps.findIndex((s) => (s.stages[id] ?? "upcoming") !== "upcoming"),
  );
  expect(
    firstSeen.every((i) => i >= 0),
    `every stage was shown: ${firstSeen}`,
  ).toBe(true);
  expect([...firstSeen].sort((a, b) => a - b)).toEqual(firstSeen);
  expect(snaps.at(-1)?.stages.verdict).toBe("done");
}

/**
 * The honesty marks and their texts across every stage of the shown theatre, read by jumping to each
 * stage in turn (a jump shows the stage at once). The lab states its toy parameters, its fixed seed and
 * what it draws rather than computes in these marks, stage by stage.
 */
export function marksAcrossStages(ids: readonly string[]): { kinds: Set<string>; texts: string[] } {
  const kinds = new Set<string>();
  const texts: string[] = [];
  for (const id of ids) {
    const rail = railButton(id);
    if (!rail) continue;
    fireEvent.click(rail);
    for (const k of honestyKinds()) kinds.add(k);
    texts.push(...honestyTexts());
  }
  return { kinds, texts };
}
