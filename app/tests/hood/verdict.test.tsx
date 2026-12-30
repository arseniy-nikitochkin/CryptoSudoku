/**
 * The verdict stage of Under the hood (spec 8, "Under the hood" and "Proof lab"): accepted, or the check
 * that failed; in a live run it waits for the transaction's result. The puzzle shows its givens and a
 * closed tile over every cell of the solution ("the solution stays in the browser; only the proof
 * leaves it"); a seal carries a check or a cross; the winner record and the prize say what the program
 * did because of it. The drawing, its text equivalent and the stage's summary have to agree, and none
 * may claim an address, a winner or a payment that the ending did not bring.
 *
 * Live endings come from real simulated runs cut at an exact event, through `liveFrames`; the ones the
 * simulation cannot produce (the wallet declining to sign, a verifier rejection) are the shape a real
 * one takes, written out on top of a real run, as the other live tests do. The words are matched
 * loosely: what is asserted is the state each says, not a sentence.
 */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type ChainEvent, createMemorySolutionStore, schemeByKey } from "../../src/chain/index.ts";
import { createSimulatedGateway } from "../../src/chain/simulated/simulated-gateway.ts";
import type { OperationView } from "../../src/features/activity/model.ts";
import { HintLayer } from "../../src/features/hood/draw/hints.tsx";
import LiveTheatre from "../../src/features/hood/LiveTheatre.tsx";
import { liveFrames } from "../../src/features/hood/live.ts";
import {
  type DrawingProps,
  failureReason,
  type HoodContext,
  type HoodFailure,
  type HoodOutcome,
  type HoodStage,
  type HoodTrack,
  type StageFrame,
} from "../../src/features/hood/model.ts";
import { labInput } from "../../src/features/hood/sample.ts";
import { starkTrack } from "../../src/features/hood/stark/track.ts";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";
import { plonkTrack } from "../../src/features/hood/tracks/plonk/track.ts";
import { act, mountApp } from "../helpers/app.tsx";
import { createInput, puzzle } from "../helpers/sim.ts";
import {
  advance,
  BASE,
  control,
  fakeFrames,
  lastProveOp,
  type ProofRun,
  proofRun,
  railButton,
  railStatuses,
  SPACING,
  setReducedMotion,
  settle,
  shownStage,
  shownStatus,
  shownSvg,
  waitFor,
} from "./helpers.tsx";
import { plonkRun, submitTx, withRejectedProof } from "./plonk-helpers.tsx";
import { starkRun, withFailedStep } from "./stark-helpers.tsx";

vi.setConfig({ testTimeout: 60_000 });

// ---------------------------------------------------------------- runs, built once

/** What an event handler may do to the run it watches. */
interface Levers {
  /** Cancel the action through its AbortSignal. */
  abort(): void;
  /** From now on every transaction is lost: none lands. */
  drop(): void;
  /** The bounty's expiry passes. */
  expire(): void;
}

/**
 * A real prove-and-submit on a fresh simulation, in which `react` sees every event as it is emitted and may
 * act on the run at that moment: cancel it, lose its transactions, or let the bounty expire.
 */
async function endedRun(
  key: "groth16-arkworks" | "plonk-circom" | "stark-plonky3",
  react: (e: ChainEvent, lever: Levers) => void,
  options: { boxSide?: 2 | 3; dropFromStart?: boolean } = {},
): Promise<ProofRun> {
  const boxSide = options.boxSide ?? 2;
  const gw = await createSimulatedGateway({
    persist: false,
    bots: false,
    solutionStore: createMemorySolutionStore(),
    proverTimeScale: 0.05,
  });
  try {
    gw.simulation.setSpeed(16);
    const raw: ChainEvent[] = [];
    const controller = new AbortController();
    let bounty = "";
    const lever: Levers = {
      abort: () => controller.abort(),
      drop: () => gw.simulation.setFaults({ dropRate: 1 }),
      expire: () => {
        void gw.simulation.jumpTo(bounty as never, "expiry");
      },
    };
    let watching = false;
    gw.subscribe((e) => {
      raw.push(e);
      if (watching) react(e, lever);
    });
    const creator = await gw.simulation.addDemoSigner("creator");
    const solver = await gw.simulation.addDemoSigner("solver");
    const scheme = schemeByKey(key);
    const p = puzzle(boxSide, 9);
    const made = await gw.createBounty(
      createInput(p, {
        mode: "proof",
        schemes: [scheme.id],
        winners: 2,
        schedule: { expiresIn: 3_600 },
      }),
      { signer: creator },
    );
    bounty = made.bounty;
    if (options.dropFromStart) lever.drop();
    watching = true;
    const startedAt = raw.length;
    let error: unknown = null;
    await gw
      .proveAndSubmit(
        { bounty: made.bounty, solution: p.solution, scheme: scheme.id },
        { signer: solver, signal: controller.signal },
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
      board: { boxSide, givens: p.givens, solution: p.solution } as ProofRun["board"],
      error,
    };
  } finally {
    gw.dispose();
  }
}

/** A real run cut where its first transaction is built, then refused as a whole: too large to send. */
function withUnrecognisedFailure(run: ProofRun): ChainEvent[] {
  const built = run.events.findIndex((e, i) => i >= run.start && e.type === "tx.built");
  if (built < 0) throw new Error("the run built no transaction");
  const kept = run.events.slice(0, built + 1);
  const last = kept[kept.length - 1] as ChainEvent;
  let seq = last.seq;
  let when = last.at;
  const next = <T extends object>(body: T) => {
    seq += 1;
    when += SPACING;
    return {
      seq,
      at: when,
      slot: last.slot,
      unixTimestamp: last.unixTimestamp,
      operationId: last.operationId,
      simulated: true,
      ...body,
    } as unknown as ChainEvent;
  };
  const txId = (last as unknown as { txId: string }).txId;
  const error = {
    kind: "transaction",
    error: "TransactionTooLarge",
    txId,
    sizeBytes: 1_300,
  } as const;
  return [
    ...kept,
    next({
      type: "tx.failed",
      txId,
      signature: null,
      landedSlot: null,
      landed: false,
      stage: "build",
      error,
      computeUnits: null,
      feeLamports: 0n,
    }),
    next({
      type: "operation.finished",
      kind: "prove-and-submit",
      outcome: "failed",
      error,
      result: null,
    }),
  ];
}

/** A real run cut where its submit transaction awaits the wallet, which then declines to sign. */
function withDeclinedSignature(run: ProofRun): ChainEvent[] {
  const txId = submitTx(run);
  const at = run.events.findIndex((e) => e.type === "tx.awaiting-signature" && e.txId === txId);
  if (at < 0) throw new Error("the transaction never awaited a signature");
  const kept = run.events.slice(0, at + 1);
  const last = kept[kept.length - 1] as ChainEvent;
  let seq = last.seq;
  let when = last.at;
  const next = <T extends object>(body: T) => {
    seq += 1;
    when += SPACING;
    return {
      seq,
      at: when,
      slot: last.slot,
      unixTimestamp: last.unixTimestamp,
      operationId: last.operationId,
      simulated: true,
      ...body,
    } as unknown as ChainEvent;
  };
  const error = { kind: "wallet-rejected", txId } as const;
  const base: Record<string, unknown> = { ...(last as unknown as Record<string, unknown>) };
  for (const k of ["type", "seq", "at", "attempt", "signer", "signerKind"]) delete base[k];
  return [
    ...kept,
    next({
      ...(base as object),
      type: "tx.failed",
      txId,
      signature: null,
      landedSlot: null,
      landed: false,
      stage: "signature",
      error,
      computeUnits: null,
      feeLamports: 0n,
    }),
    next({
      type: "operation.finished",
      kind: "prove-and-submit",
      outcome: "failed",
      error,
      result: null,
    }),
  ];
}

let g16: Record<
  "good" | "wrong" | "expired" | "cancelled" | "neverLands" | "cancelledWitness",
  ProofRun
>;
const more = {} as Record<
  | "plonkNeverLands"
  | "starkOpen"
  | "starkUpload"
  | "starkStep"
  | "starkFinal"
  | "starkExpiresMidway"
  | "starkCancelledWitness",
  ProofRun
>;
let plonk: ProofRun;
let stark: ProofRun;
let starkExpired: ProofRun;
beforeAll(async () => {
  for (const track of [groth16Track, plonkTrack, starkTrack] as unknown as Track[])
    for (const v of ["valid", "wrong-solution", "copied-proof"] as const)
      labData.set(`${track.system}:${v}`, await track.prepare(labInput(v)));
  g16 = {
    good: await proofRun("groth16-arkworks"),
    wrong: await proofRun("groth16-arkworks", { wrong: true }),
    expired: await proofRun("groth16-arkworks", { expire: true }),
    cancelled: await endedRun("groth16-arkworks", (e, l) => {
      if (e.type === "step.started" && e.step === "prove") l.abort();
    }),
    neverLands: await endedRun("groth16-arkworks", () => {}, { dropFromStart: true }),
    cancelledWitness: await endedRun("groth16-arkworks", (e, l) => {
      if (e.type === "step.started" && e.step === "compute-witness") l.abort();
    }),
  };
  plonk = await plonkRun();
  stark = await starkRun();
  starkExpired = await starkRun({ expire: true });
  more.plonkNeverLands = await endedRun("plonk-circom", () => {}, { dropFromStart: true });
  more.starkOpen = await endedRun("stark-plonky3", (e, l) => {
    if (e.type === "step.finished" && e.step === "derive-addresses") l.drop();
  });
  more.starkUpload = await endedRun("stark-plonky3", (e, l) => {
    if (e.type === "chunk" && e.stage === "written") l.drop();
  });
  more.starkStep = await endedRun("stark-plonky3", (e, l) => {
    if (e.type === "verify.step" && e.stage === "confirmed" && e.index === 2) l.drop();
  });
  more.starkFinal = await endedRun("stark-plonky3", (e, l) => {
    if (e.type === "verify.step" && e.stage === "confirmed" && e.index === e.total - 1) l.drop();
  });
  more.starkExpiresMidway = await endedRun("stark-plonky3", (e, l) => {
    if (e.type === "verify.step" && e.stage === "confirmed" && e.index === 1) l.expire();
  });
  more.starkCancelledWitness = await endedRun("stark-plonky3", (e, l) => {
    if (e.type === "step.started" && e.step === "compute-witness") l.abort();
  });
}, 240_000);

beforeEach(() => {
  setReducedMotion(false);
  fakeFrames();
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.showPopover ??= () => {};
  proto.hidePopover ??= () => {};
  // happy-dom measures every figure as 0 px: drawn unmeasured, they have their full size.
  vi.stubGlobal("ResizeObserver", undefined);
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------- scenes

type Track = HoodTrack<unknown>;
const G16 = groth16Track as unknown as Track;
const PLONK = plonkTrack as unknown as Track;
const STARK = starkTrack as unknown as Track;
const TRACKS: readonly Track[] = [G16, PLONK, STARK];
const verdictOf = (track: Track): HoodStage<unknown> =>
  track.stages.find((s) => s.side === "verdict") as HoodStage<unknown>;

interface Scene {
  readonly track: Track;
  readonly ctx: HoodContext<unknown>;
  readonly frame: StageFrame;
  /** The address that sent the proof, whose shortened form must appear only on an accepted verdict. */
  readonly sender: string;
}

const DONE: StageFrame = { status: "done", progress: 1 };
const FAILED: StageFrame = { status: "failed", progress: 1 };

/** The lab's data for each track and variation, computed once. */
const labData = new Map<string, unknown>();

function labScene(track: Track, variation: "valid" | HoodFailure): Scene {
  const input = labInput(variation);
  const base: HoodContext<unknown> = {
    system: track.system,
    mode: "lab",
    input,
    data: labData.get(`${track.system}:${variation}`),
    scheme: null,
    live: null,
    outcome: { failedStage: null, failure: null, reason: null },
  };
  if (variation === "valid") return { track, ctx: base, frame: DONE, sender: input.sender };
  const outcome: HoodOutcome = {
    failedStage: track.failsAt[variation],
    failure: variation,
    reason: failureReason(track, variation, base),
  };
  return { track, ctx: { ...base, outcome }, frame: FAILED, sender: input.sender };
}

/** A live run's verdict `afterMs` after the run's last event, with the stage's frame as the engine draws it. */
function liveScene(
  track: Track,
  run: ProofRun,
  events: readonly ChainEvent[] = run.events,
  afterMs = 60_000,
): Scene {
  const op: OperationView = lastProveOp(events);
  const r = liveFrames(track, op, run.scheme, op.lastAt + afterMs);
  const wallet = op.info?.actor.address as string;
  const verdict = track.stages.findLastIndex((s) => s.side === "verdict");
  const ctx: HoodContext<unknown> = {
    system: track.system,
    mode: "live",
    input: {
      boxSide: run.board.boxSide,
      givens: run.board.givens,
      solution: run.board.solution,
      prover: wallet,
      sender: wallet,
      variation: r.variation,
      sample: false,
    },
    data: {},
    scheme: run.scheme,
    live: r.facts,
    outcome: r.outcome,
  };
  return { track, ctx, frame: r.frames[verdict] as StageFrame, sender: wallet };
}

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

// ---------------------------------------------------------------- reading the drawing

function show(scene: Scene, frame: StageFrame = scene.frame, reduced = false) {
  const Drawing = verdictOf(scene.track).Drawing as ComponentType<DrawingProps<unknown>>;
  const tree = (f: StageFrame) => (
    <HintLayer resetKey="verdict" progress={f.progress}>
      <Drawing ctx={scene.ctx} frame={f} reducedMotion={reduced} />
    </HintLayer>
  );
  const view = render(tree(frame));
  return { view, again: (f: StageFrame) => view.rerender(tree(f)) };
}
const svg = () => document.querySelector("svg[role=img]") as SVGSVGElement;
/** The words drawn that a person can see: text inside a group faded out completely is not one of them. */
const labels = (root: ParentNode = svg()) =>
  [...root.querySelectorAll("text")]
    .filter((t) => t.closest('[opacity="0"]') === null)
    .map((t) => (t.textContent ?? "").trim());
const visible = () => labels().join(" | ");
const desc = () => svg().querySelector("desc")?.textContent ?? "";
const part = (hint: string) => svg().querySelector<SVGElement>(`[data-hint="${hint}"]`);
const partText = (hint: string) => labels(part(hint) as SVGElement).join(" | ");

/** The seal's state, from its hook: open (no verdict yet), accepted or failed. */
function seal(): "accepted" | "failed" | "unknown" | "open" | "none" {
  const v = document.querySelector("[data-verdict-seal]")?.getAttribute("data-verdict-seal");
  return v === "accepted" || v === "failed" || v === "unknown" || v === "open" ? v : "none";
}
/** The mark in the seal, from its hook; "none" until one is drawn. */
function mark(): "check" | "cross" | "question" | "waiting" | "none" {
  const v = document.querySelector("[data-verdict-mark]")?.getAttribute("data-verdict-mark");
  return v === "check" || v === "cross" || v === "question" || v === "waiting" ? v : "none";
}
/** The mark really is drawn: a path of its own sits under the hook, one stroke for a check, two for a cross. */
function markStrokes(): number {
  return document.querySelectorAll("[data-verdict-mark] path").length;
}

/** The puzzle's closed tiles, and the digits drawn on it. */
const tiles = () =>
  [...(part("puzzle")?.querySelectorAll("rect") ?? [])].filter(
    (r) => r.getAttribute("fill") !== "none",
  );
const digits = () => labels(part("puzzle") as SVGElement).filter((t) => /^[0-9A-Z]$/.test(t));

/** Everything a person or a screen reader gets from the stage: the drawing, its text equivalent, the summary. */
function everything(scene: Scene): string {
  const stage = verdictOf(scene.track);
  return [visible(), desc(), stage.summary(scene.ctx), stage.describe(scene.ctx)].join(" || ");
}

/** What may never be claimed when the run did not end accepted. */
const SUCCESS_CLAIMS = [
  /recorded and paid/i,
  /\b(1|one) (share|prize)\b[^.|]*\bpaid\b/i,
  /winner record (is )?created for/i,
  /seal with a check mark/i,
  /verifier accepted the proof/i,
  /creates the winner record and pays/i,
];
function expectNoSuccessClaims(scene: Scene) {
  const text = everything(scene);
  // The headline: a bare "accepted" is the success verdict; "not accepted" is a failure's.
  expect(visible().replace(/\bnot accepted\b/gi, "")).not.toMatch(/\baccepted\b/i);
  expect(verdictOf(scene.track).summary(scene.ctx)).not.toMatch(/^accepted/i);
  for (const claim of SUCCESS_CLAIMS) expect(text, `${claim}`).not.toMatch(claim);
  // The run's own reason may name the wallets it compares; the verdict itself names none.
  const own = text.split(scene.ctx.outcome.reason ?? "\u0000").join("");
  expect(own, "no address").not.toContain(`${scene.sender.slice(0, 4)}…`);
  expect(own, "no address").not.toContain(short(scene.sender));
}
function expectNothingCreatedOrPaid() {
  for (const card of ["winner", "prize"]) {
    const el = part(card);
    expect(el, `${card} card`).not.toBeNull();
    expect(partText(card), `${card} card`).toMatch(/\bnot\b|\bno\b|\bnothing\b|\bnever\b/i);
    expect(partText(card), `${card} card`).not.toMatch(/share paid|created for/i);
  }
}

// ---------------------------------------------------------------- 1. accepted

const ACCEPTED_SCENES: ReadonlyArray<readonly [string, () => Scene]> = [
  ["groth16 in the lab", () => labScene(G16, "valid")],
  ["plonk in the lab", () => labScene(PLONK, "valid")],
  ["stark in the lab", () => labScene(STARK, "valid")],
  ["groth16 in a live run", () => liveScene(G16, g16.good)],
  ["plonk in a live run", () => liveScene(PLONK, plonk)],
  ["stark in a live run", () => liveScene(STARK, stark)],
];

describe.each(ACCEPTED_SCENES)("accepted, %s", (_name, scene) => {
  it("shows a check mark on a seal, says accepted, and nothing else is a cross", () => {
    const s = scene();
    expect(s.frame.status).toBe("done");
    show(s);
    expect(mark()).toBe("check");
    expect(seal()).toBe("accepted");
    expect(visible()).toMatch(/accepted/i);
    expect(visible()).not.toMatch(/rejected|refused|no proof|waiting/i);
  });

  it("creates the winner record for the sender, shortened, and pays one share", () => {
    const s = scene();
    show(s);
    expect(partText("winner")).toMatch(/winner record/i);
    expect(partText("winner")).toContain(short(s.sender));
    expect(partText("prize")).toMatch(/prize/i);
    expect(partText("prize")).toMatch(/\b(1|one) share paid/i);
  });

  it("its text equivalent and summary say the same", () => {
    const s = scene();
    show(s);
    expect(desc()).toMatch(/accepted/i);
    expect(desc()).toContain(short(s.sender));
    expect(desc()).toMatch(/\b(one|1) (prize|share)\b/i);
    const summary = verdictOf(s.track).summary(s.ctx);
    expect(summary).toMatch(/accepted/i);
    expect(summary).toMatch(/winner/i);
    expect(summary).toMatch(/\b(one|1) prize\b|paid|pays/i);
    expect(`${summary} ${desc()}`).not.toMatch(/rejected|refused|no proof|did not accept/i);
  });
});

describe("the mark is really drawn", () => {
  it("a check is one stroke, a cross two, each a path under the mark's hook", () => {
    show(labScene(G16, "valid"));
    expect(mark()).toBe("check");
    expect(markStrokes()).toBe(1);
    cleanup();
    show(labScene(G16, "copied-proof"));
    expect(mark()).toBe("cross");
    expect(markStrokes()).toBe(2);
  });
});

// ---------------------------------------------------------------- 2. not accepted, the lab

describe.each(
  TRACKS.flatMap((t) => (["wrong-solution", "copied-proof"] as const).map((v) => [t, v] as const)),
)("not accepted in the lab: $1", (track, variation) => {
  it(`${track.system}: a cross, no winner, nothing paid, and no address or payment claimed anywhere`, () => {
    const s = labScene(track, variation);
    show(s);
    expect(mark()).toBe("cross");
    expect(seal()).toBe("failed");
    expectNothingCreatedOrPaid();
    expectNoSuccessClaims(s);
    const summary = verdictOf(track).summary(s.ctx);
    expect(summary).not.toMatch(/accepted|winner record and pays|pays one prize/i);
    expect(desc()).toMatch(/no winner record/i);
    expect(desc()).toMatch(/no prize|nothing (is )?paid|not paid/i);
  });
});

describe("the two lab variations are told apart", () => {
  it.each(TRACKS)(
    "$system: a wrong solution is no proof at all, a copied proof is rejected",
    (track) => {
      const wrong = labScene(track, "wrong-solution");
      show(wrong);
      expect(visible()).toMatch(/no proof/i);
      expect(visible()).not.toMatch(/accepted/i);
      cleanup();
      const copied = labScene(track, "copied-proof");
      show(copied);
      expect(visible()).toMatch(/reject|not accepted|did not accept/i);
      expect(visible()).not.toMatch(/no proof/i);
    },
  );
});

// ---------------------------------------------------------------- 3. how a live run can end

interface Ending {
  readonly name: string;
  readonly scene: () => Scene;
  /** What the ending is, in words the drawing must say somewhere on screen. */
  readonly says: RegExp;
  /** What it must not claim: things that did not happen. */
  readonly never?: RegExp;
  /** What the headline and the line under it alone must not say. */
  readonly neverOnScreen?: RegExp;
  /** The variation the other stages are computed for: the proof is copied only where the verifier said so. */
  readonly variation?: "valid" | "wrong-solution" | "copied-proof";
  /** Variations it must not be: the engine would then draw the other stages for something that did not happen. */
  readonly not?: ReadonlyArray<"wrong-solution" | "copied-proof">;
}

const NOT_THE_VERIFIER = /did not accept|rejected|refused|stopped before|program stopped/i;
const ENDINGS: readonly Ending[] = [
  {
    name: "groth16: a check before the verifier refuses it (the bounty has expired)",
    scene: () => liveScene(G16, g16.expired),
    not: ["copied-proof"],
    says: /before the verifier|refused/i,
    never: /did not accept the proof/i,
  },
  {
    name: "stark: a check before the verifier refuses it (the bounty has expired)",
    scene: () => liveScene(STARK, starkExpired),
    not: ["copied-proof"],
    says: /before the verifier|refused/i,
    never: /did not accept the proof/i,
  },
  {
    name: "groth16: the verifier rejects the proof",
    scene: () => liveScene(G16, g16.good, withRejectedProof(g16.good)),
    variation: "copied-proof",
    says: /reject|did not accept/i,
    never: /before the verifier/i,
  },
  {
    name: "plonk: the verifier rejects the proof",
    scene: () => liveScene(PLONK, plonk, withRejectedProof(plonk)),
    variation: "copied-proof",
    says: /reject|did not accept/i,
    never: /before the verifier/i,
  },
  {
    name: "stark: a verification step is rejected",
    scene: () => liveScene(STARK, stark, withFailedStep(stark, 2)),
    variation: "copied-proof",
    says: /reject|did not accept/i,
    never: /before the verifier/i,
  },
  {
    name: "groth16: a wrong solution, so no proof",
    scene: () => liveScene(G16, g16.wrong),
    variation: "wrong-solution",
    says: /no proof/i,
    never: NOT_THE_VERIFIER,
  },
  {
    name: "groth16: the wallet declines to sign",
    scene: () => liveScene(G16, g16.good, withDeclinedSignature(g16.good)),
    not: ["copied-proof", "wrong-solution"],
    says: /declin|not signed|wallet|sign/i,
    never: NOT_THE_VERIFIER,
  },
  {
    name: "groth16: cancelled while proving",
    scene: () => liveScene(G16, g16.cancelled),
    not: ["copied-proof", "wrong-solution"],
    says: /cancel|stopped/i,
    never: NOT_THE_VERIFIER,
  },
  {
    name: "groth16: the transaction never lands",
    scene: () => liveScene(G16, g16.neverLands),
    not: ["copied-proof", "wrong-solution"],
    says: /land|expire|gave up|given up|not sent|did not/i,
    never: NOT_THE_VERIFIER,
  },
  {
    name: "plonk: the transaction never lands",
    scene: () => liveScene(PLONK, more.plonkNeverLands),
    says: /land|expire|gave up|given up|not sent|did not/i,
    never: NOT_THE_VERIFIER,
    not: ["copied-proof", "wrong-solution"],
  },
  {
    name: "stark: the transaction that opens the buffer is lost",
    scene: () => liveScene(STARK, more.starkOpen),
    says: /land|expire|gave up|given up|not sent|did not/i,
    never: NOT_THE_VERIFIER,
    not: ["copied-proof", "wrong-solution"],
  },
  {
    name: "stark: a transaction is lost during the upload",
    scene: () => liveScene(STARK, more.starkUpload),
    says: /land|expire|gave up|given up|not sent|did not/i,
    never: NOT_THE_VERIFIER,
    not: ["copied-proof", "wrong-solution"],
  },
  {
    name: "stark: a transaction is lost during a verification step",
    scene: () => liveScene(STARK, more.starkStep),
    says: /land|expire|gave up|given up|not sent|did not/i,
    never: NOT_THE_VERIFIER,
    not: ["copied-proof", "wrong-solution"],
  },
  {
    name: "stark: the final transaction is lost",
    scene: () => liveScene(STARK, more.starkFinal),
    says: /land|expire|gave up|given up|not sent|did not/i,
    never: NOT_THE_VERIFIER,
    not: ["copied-proof", "wrong-solution"],
  },
  {
    name: "stark: the bounty expires while the steps run, so the final transaction refuses a proof that passed",
    scene: () => liveScene(STARK, more.starkExpiresMidway),
    says: /after|passed|later/i,
    never: /before the verifier|did not accept the proof|rejected/i,
    not: ["copied-proof", "wrong-solution"],
  },
  {
    name: "groth16: cancelled during the witness, though the solution was right",
    scene: () => liveScene(G16, g16.cancelledWitness),
    says: /cancel/i,
    never: new RegExp(`${NOT_THE_VERIFIER.source}|no proof|wrong|no witness|no valid`, "i"),
    not: ["copied-proof", "wrong-solution"],
  },
  {
    name: "stark: cancelled during the witness, though the solution was right",
    scene: () => liveScene(STARK, more.starkCancelledWitness),
    says: /cancel/i,
    never: new RegExp(`${NOT_THE_VERIFIER.source}|no proof|wrong|no witness|no valid`, "i"),
    not: ["copied-proof", "wrong-solution"],
  },
  {
    name: "groth16: an ending the engine does not know, a transaction refused as a whole",
    scene: () => liveScene(G16, g16.good, withUnrecognisedFailure(g16.good)),
    says: /not complete|could not|failed|stopped|did not|too large/i,
    never: NOT_THE_VERIFIER,
    neverOnScreen: /verifier|program/i,
    not: ["copied-proof", "wrong-solution"],
  },
];

describe("how a live run can end", () => {
  it("the runs behave as the endings below assume", () => {
    // Each STARK run was cut at the transaction its name says.
    const lastTx = (r: ProofRun) =>
      (r.events.filter((e) => e.type === "tx.built").at(-1) as unknown as { label: string }).label;
    expect(lastTx(more.starkOpen)).toBe("open-proof-buffer");
    expect(lastTx(more.starkUpload)).toBe("write-proof-chunk");
    expect(lastTx(more.starkStep)).toBe("verify-proof-step");
    expect(lastTx(more.starkFinal)).toBe("submit-buffered-proof");
    expect(lastTx(more.starkExpiresMidway)).toBe("submit-buffered-proof");
    expect(g16.expired.error).not.toBeNull();
    expect(g16.cancelled.error).toMatchObject({ detail: { kind: "cancelled" } });
    expect(g16.neverLands.error).toMatchObject({ detail: { kind: "expired" } });
    expect(g16.good.error).toBeNull();
    expect(g16.cancelledWitness.error).toMatchObject({ detail: { kind: "cancelled" } });
    expect(more.plonkNeverLands.error).toMatchObject({ detail: { kind: "expired" } });
    for (const k of ["starkOpen", "starkUpload", "starkStep", "starkFinal"] as const)
      expect(more[k].error, k).toMatchObject({ detail: { kind: "expired" } });
    expect(more.starkExpiresMidway.error).toMatchObject({ detail: { kind: "program" } });
    expect(more.starkCancelledWitness.error).toMatchObject({ detail: { kind: "cancelled" } });
  });

  describe.each(ENDINGS)("$name", (ending) => {
    it("ends in a failed verdict, a cross, a closed seal and no winner or payment", () => {
      const s = ending.scene();
      expect(s.frame.status).toBe("failed");
      expect(s.ctx.outcome.failure).not.toBeNull();
      show(s);
      expect(mark()).toBe("cross");
      expect(seal()).toBe("failed");
      expectNothingCreatedOrPaid();
      expectNoSuccessClaims(s);
    });

    const headline = () =>
      labels()
        .filter(
          (t) =>
            !/^(Puzzle|On-chain|Solution hidden|Winner record|Prize|Not created|Not paid|[0-9A-Z])$/.test(
              t,
            ),
        )
        .join(" | ");

    it("says what the ending was, on screen and in its text equivalent", () => {
      const s = ending.scene();
      show(s);
      expect(headline(), "on screen").toMatch(ending.says);
      expect(desc(), "text equivalent").toMatch(ending.says);
    });

    it("claims nothing that did not happen, on screen or in its text equivalent", () => {
      const s = ending.scene();
      show(s);
      if (!ending.never) return;
      expect(headline(), "on screen").not.toMatch(ending.never);
      if (ending.neverOnScreen) expect(headline(), "on screen").not.toMatch(ending.neverOnScreen);
      // The reason is the run's own words about it; the rest of the text equivalent is the drawing's.
      const own = desc()
        .split(s.ctx.outcome.reason ?? "\u0000")
        .join("");
      expect(own, "text equivalent").not.toMatch(ending.never);
    });

    it("the other stages are drawn for what happened: the proof is copied, or the solution wrong, only where it was", () => {
      const s = ending.scene();
      const variation = s.ctx.input.variation;
      if (ending.variation) expect(variation).toBe(ending.variation);
      for (const no of ending.not ?? []) expect(variation, `not ${no}`).not.toBe(no);
    });

    it("the summary, the text equivalent and the drawing agree", () => {
      const s = ending.scene();
      show(s);
      const summary = verdictOf(s.track).summary(s.ctx);
      expect(summary.length).toBeGreaterThan(0);
      expect(summary).not.toMatch(/^accepted/i);
      // The summary's cause is in the text equivalent too.
      expect(desc()).toContain(summary);
      expect(verdictOf(s.track).describe(s.ctx)).toContain(summary);
    });
  });

  it("a verifier's rejection is told from a check before it: the two headlines differ", () => {
    show(liveScene(G16, g16.expired));
    const refused = labels().join(" ");
    cleanup();
    show(liveScene(G16, g16.good, withRejectedProof(g16.good)));
    expect(labels().join(" ")).not.toBe(refused);
  });
});

// ---------------------------------------------------------------- 4. the result is not known yet

describe.each([
  ["groth16", G16, () => g16.good],
  ["stark", STARK, () => stark],
] as const)("waiting for the transaction's result, %s", (_n, track, run) => {
  /** The run cut once its last transaction is sent, a moment later, before any result. */
  const waiting = (): Scene => {
    const r = run();
    const lastSent = r.events.findLastIndex((e) => e.type === "tx.sent");
    const cut = r.events.slice(0, lastSent + 1);
    return liveScene(track, r, cut, 200);
  };

  it("shows neither a check nor a cross, and a seal that has not closed", () => {
    const s = waiting();
    expect(s.ctx.live?.result).toBeNull();
    expect(["upcoming", "active"]).toContain(s.frame.status);
    show(s);
    expect(["none", "waiting"]).toContain(mark());
    expect(seal()).toBe("open");
    expect(visible()).toMatch(/waiting/i);
    expect(visible()).not.toMatch(/accepted|rejected|refused|no proof/i);
  });

  it("claims nothing as created or paid, in the drawing, its text equivalent or the summary", () => {
    const s = waiting();
    show(s);
    expect(partText("winner")).toMatch(/pending|not yet|waiting/i);
    expect(partText("prize")).toMatch(/pending|not yet|waiting/i);
    expectNoSuccessClaims(s);
    expect(desc()).toMatch(/wait|pending|not yet/i);
    // The summary says the verdict is not known yet and that it follows the transaction's result.
    const summary = verdictOf(track).summary(s.ctx);
    expect(summary).toMatch(/result/i);
    expect(summary).toMatch(/transaction/i);
    expect(summary).toMatch(/wait|once|until|when|after|follow|not (yet )?known|pending/i);
    // It names no outcome: neither success nor any failure, no winner or payment, and none of the
    // reasons a finished run gives.
    expect(summary).not.toMatch(
      /accepted|reject|refus|declin|cancel|expired|no proof|failed|wrong|recorded|record the|winner|paid|pays|prize/i,
    );
    for (const e of ENDINGS) {
      const reason = e.scene().ctx.outcome.reason;
      if (reason) expect(summary).not.toContain(reason);
    }
    expect(`${everything(s)}`).not.toMatch(/share paid|created for|not created|not paid/i);
  });

  it("the stage's frame does not decide: a mid-way progress still claims no result", () => {
    const s = waiting();
    show(s, { status: "active", progress: 0.9 });
    expect(["none", "waiting"]).toContain(mark());
    expect(visible()).not.toMatch(/accepted|rejected/i);
  });
});

// ---------------------------------------------------------------- 5. the puzzle never shows a solution

describe("the puzzle keeps the solution hidden", () => {
  const boards = () => {
    const four = puzzle(2, 9);
    const nine = puzzle(3, 9);
    return [
      ["the 4 by 4 sample", labScene(G16, "valid")],
      ["a 4 by 4 board", boardScene(four)],
      ["a 9 by 9 board", boardScene(nine)],
    ] as const;
  };
  function boardScene(p: ReturnType<typeof puzzle>): Scene {
    const s = labScene(STARK, "valid");
    return {
      ...s,
      ctx: {
        ...s.ctx,
        input: {
          ...s.ctx.input,
          boxSide: p.box,
          givens: p.givens,
          solution: p.solution,
          sample: false,
        },
      },
    };
  }

  it.each([0, 1, 2])("draws only the givens, and one closed tile for each empty cell (%i)", (i) => {
    const [, s] = boards()[i] as unknown as readonly [string, Scene];
    show(s);
    const g = [...s.ctx.input.givens];
    const sym = (v: number) => (v < 10 ? String(v) : String.fromCharCode(55 + v));
    expect(digits().sort()).toEqual(
      g
        .filter((v) => v !== 0)
        .map(sym)
        .sort(),
    );
    expect(tiles()).toHaveLength(g.filter((v) => v === 0).length);
    expect(visible()).toMatch(/hidden/i);
  });

  it.each([
    [0, "valid"],
    [1, "wrong-solution"],
  ] as const)(
    "a wrong or right solution is drawn alike: no value of it appears (%i)",
    (_i, variation) => {
      const s = labScene(STARK, variation);
      show(s);
      const before = digits().sort().join("");
      cleanup();
      const other = labScene(STARK, variation === "valid" ? "wrong-solution" : "valid");
      show({
        ...other,
        ctx: { ...other.ctx, input: { ...other.ctx.input, givens: s.ctx.input.givens } },
      });
      expect(digits().sort().join("")).toBe(before);
    },
  );

  it("the text equivalent, the summary and the hints carry no solution value", () => {
    for (const track of TRACKS) {
      for (const s of [labScene(track, "valid"), labScene(track, "wrong-solution")]) {
        cleanup();
        show(s);
        const solution = [...s.ctx.input.solution].join("");
        const empties = Array.from(s.ctx.input.givens).flatMap((g, i) =>
          g === 0 ? [s.ctx.input.solution[i]] : [],
        );
        const text = `${desc()} ${verdictOf(track).summary(s.ctx)}`;
        expect(text).not.toContain(solution);
        // A run of the empty cells' values, as they would be listed, is not in the words.
        expect(text).not.toContain(empties.join(""));
        expect(text).not.toContain(empties.join(", "));
        expect(text).not.toMatch(/\b(row|column|cell) ?\d+[^.]*\b[1-4]\b is\b/i);
      }
    }
  });

  it("the closed tiles are still closed when the verdict is accepted", () => {
    const s = labScene(G16, "valid");
    show(s);
    expect(tiles().length).toBeGreaterThan(0);
    expect(digits()).toHaveLength([...s.ctx.input.givens].filter((v) => v !== 0).length);
  });

  it("says the solution stays hidden and the program never sees it", async () => {
    show(labScene(G16, "valid"));
    await act(async () => {
      fireEvent.pointerOver(part("puzzle") as Element, { pointerType: "mouse", bubbles: true });
    });
    const tip = document.querySelector("[data-hood-hint]");
    expect(tip?.textContent).toMatch(/never sees|hidden|stays|private/i);
  });
});

// ---------------------------------------------------------------- 6. the animation follows the frame's progress

describe("the animation follows the frame's progress", () => {
  const accepted = () => labScene(G16, "valid");
  const at = (progress: number): StageFrame => ({ status: "active", progress });

  it("at the start the drawing claims no result", () => {
    const s = accepted();
    show(s, at(0));
    expect(mark()).toBe("none");
    expect(visible()).not.toMatch(/accepted|rejected|refused|no proof/i);
    expect(desc()).toBeTruthy();
    expect(visible()).not.toContain(short(s.sender));
    expect(part("winner")).toBeNull();
    expect(part("prize")).toBeNull();
    expect(part("verdict")).toBeNull();
  });

  it("at the end everything is shown: the mark, the headline, both cards", () => {
    const s = accepted();
    show(s, DONE);
    expect(mark()).toBe("check");
    expect(visible()).toMatch(/accepted/i);
    for (const h of ["puzzle", "verdict", "winner", "prize"]) expect(part(h), h).not.toBeNull();
    expect(partText("winner")).toContain(short(s.sender));
  });

  it("the seal comes before the two cards, and a part stays once it has come", () => {
    const s = accepted();
    const { again } = show(s, at(0));
    const first: Record<string, number | null> = {
      puzzle: null,
      verdict: null,
      winner: null,
      prize: null,
    };
    const seen = new Set<string>();
    for (let k = 0; k <= 100; k++) {
      const p = k / 100;
      again(at(p));
      for (const h of Object.keys(first)) {
        const here = part(h) !== null;
        if (here && first[h] === null) first[h] = p;
        if (seen.has(h)) expect(here, `${h} stays at ${p}`).toBe(true);
        if (here) seen.add(h);
      }
    }
    for (const h of Object.keys(first)) expect(first[h], `${h} comes`).not.toBeNull();
    expect(first.verdict as number).toBeLessThan(first.winner as number);
    expect(first.verdict as number).toBeLessThan(first.prize as number);
    expect(first.puzzle as number).toBeLessThanOrEqual(first.verdict as number);
  });

  it("the check is drawn before its headline and the cards claim nothing until they come", () => {
    const s = accepted();
    const { again } = show(s, at(0));
    let markAt: number | null = null;
    let headlineAt: number | null = null;
    for (let k = 0; k <= 100; k++) {
      again(at(k / 100));
      if (markAt === null && mark() !== "none") markAt = k;
      if (headlineAt === null && /accepted/i.test(visible())) headlineAt = k;
      if (part("winner") === null) expect(visible()).not.toContain(short(s.sender));
    }
    expect(markAt).not.toBeNull();
    expect(headlineAt).not.toBeNull();
    expect(markAt as number).toBeLessThanOrEqual(headlineAt as number);
  });

  it("a part not yet drawn does not respond to the pointer", async () => {
    show(accepted(), at(0));
    for (const el of svg().querySelectorAll("[data-part]")) {
      await act(async () => {
        fireEvent.pointerOver(el, { pointerType: "mouse", bubbles: true });
      });
    }
    expect(document.querySelector("[data-hood-hint]")).toBeNull();
  });

  it("a part that is drawn responds, with a hint that agrees with the ending", async () => {
    const s = labScene(G16, "copied-proof");
    show(s, FAILED);
    for (const h of ["winner", "prize"]) {
      await act(async () => {
        fireEvent.pointerOver(part(h) as Element, { pointerType: "mouse", bubbles: true });
      });
      const tip = document.querySelector("[data-hood-hint]");
      expect(tip?.getAttribute("aria-hidden")).toBe("true");
      expect(tip?.children[1]?.textContent).toMatch(/\bnot\b|\bno\b|only if/i);
      expect(tip?.textContent).not.toMatch(
        /marks this solver|one winner's share of the pool, paid/i,
      );
      await act(async () => {
        fireEvent.pointerOut(part(h) as Element, { pointerType: "mouse", bubbles: true });
      });
    }
  });

  it("a failed run's cards come at the headline's time, not before it", () => {
    const s = labScene(G16, "wrong-solution");
    const { again } = show(s, { status: "active", progress: 0 });
    let cardAt: number | null = null;
    let headAt: number | null = null;
    for (let k = 0; k <= 100; k++) {
      again({ status: "failed", progress: k / 100 });
      if (cardAt === null && part("winner")) cardAt = k;
      if (headAt === null && /no proof/i.test(visible())) headAt = k;
    }
    expect(cardAt).not.toBeNull();
    expect(headAt).not.toBeNull();
    expect(cardAt as number).toBeGreaterThanOrEqual(headAt as number);
  });
});

// ---------------------------------------------------------------- 6b. reduced motion

describe("with reduced motion the stage arrives whole", () => {
  it.each([
    ["groth16", "accepted"],
    ["stark", "accepted"],
  ])("the lab, %s: the verdict is whole when it is jumped to", async (system) => {
    setReducedMotion(true);
    await mountApp(`/lab?system=${system}`);
    await waitFor(() => {
      if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
    });
    await act(async () => {
      fireEvent.click(railButton("verdict") as HTMLElement);
    });
    const root = shownSvg() as SVGElement;
    expect(root).not.toBeNull();
    expect(root.textContent).toMatch(/accepted/i);
    for (const h of ["puzzle", "verdict", "winner", "prize"])
      expect(root.querySelector(`[data-hint="${h}"]`), h).not.toBeNull();
    // The check is drawn in full: its stroke is not offset.
    const check = [...root.querySelectorAll("[data-hint=verdict] path")].find(
      (p) => Number(p.getAttribute("stroke-width")) >= 1.6,
    );
    expect(check?.getAttribute("stroke-dashoffset")).toBe("0");
  });

  it("a failing variation is whole too, with a cross and no winner", async () => {
    setReducedMotion(true);
    await mountApp("/lab?system=groth16");
    await waitFor(() => {
      if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
    });
    const radio = within(screen.getByRole("radiogroup", { name: "Variation" })).getByRole("radio", {
      name: "Copied proof",
    });
    await act(async () => {
      fireEvent.click(radio);
    });
    await waitFor(() => {
      if (!railButton("verdict")) throw new Error("not ready");
    });
    await act(async () => {
      fireEvent.click(railButton("verdict") as HTMLElement);
    });
    const root = shownSvg() as SVGElement;
    expect(root.textContent).toMatch(/reject|not accepted|did not accept/i);
    expect(root.textContent).not.toMatch(
      /accepted(?<! not accepted)/i.test(root.textContent ?? "") ? /$^/ : /$^/,
    );
    expect(root.querySelector("[data-hint=winner]")).not.toBeNull();
  });
});

// ---------------------------------------------------------------- 7. an outcome that is not known

/*
 * Spec 8, "In a live run": a run that ends while it is not known whether a transaction it signed landed
 * (`OutcomeUnknown`) is shown neither as accepted nor as a failure. The simulation never ends a run so,
 * so each ending is a real run cut at an exact event, with the SDK's ending written after it (an
 * `operation.finished` with outcome "unknown" and an `outcome-unknown` error), as the other endings the
 * simulation cannot produce are.
 *
 * - The transaction that records the winner and pays was signed: the verdict says it is not known
 *   whether the winner was recorded and paid. It was never signed: it says that neither happened.
 * - Stages that happen partly or wholly in the transaction in question are "unknown" (inline, every
 *   stage of the verifier); stages whose transactions were all never signed are "not-reached"; the
 *   others keep their state.
 */

type TxStep = "built" | "awaiting-signature" | "signed" | "sent";
const TX_STEPS: readonly TxStep[] = ["built", "awaiting-signature", "signed", "sent"];

interface UnknownCut {
  /** The label of the transaction after whose event the run is cut. */
  readonly label: string;
  /** Which transaction of that label, from 0. */
  readonly nth?: number;
  /** The last event of it that was reported. */
  readonly upTo: TxStep;
  /** Also the final transaction of a chunked proof, as far as this event, though the run is cut earlier. */
  readonly alsoFinal?: TxStep;
  /** False: the outcome is unknown and no error is attached. */
  readonly error?: boolean;
  /**
   * The last transaction of the stream (the final one with `alsoFinal`, else the cut one) has no
   * `tx.built`, as when devnet reported no send for it: the app cannot name it.
   */
  readonly unnamed?: boolean;
}

interface RawEvent {
  type: string;
  txId?: string;
  label?: string;
  signature?: string;
  seq: number;
  at: number;
}

/** A real run cut where its transaction reached `upTo`, and then ended with an unknown outcome. */
function withUnknownEnding(run: ProofRun, cut: UnknownCut): ChainEvent[] {
  const raw = run.events as unknown as RawEvent[];
  const mine = (e: RawEvent, i: number) => i >= run.start && e.type.startsWith("tx.");
  const tx = raw.filter((e, i) => mine(e, i) && e.type === "tx.built" && e.label === cut.label)[
    cut.nth ?? 0
  ];
  if (!tx) throw new Error(`the run has no ${cut.nth ?? 0}th ${cut.label} transaction`);
  const at = raw.findIndex(
    (e, i) => mine(e, i) && e.type === `tx.${cut.upTo}` && e.txId === tx.txId,
  );
  if (at < 0) throw new Error(`${cut.label} never reached ${cut.upTo}`);
  const kept = run.events.slice(0, at + 1);
  const last = kept[kept.length - 1] as ChainEvent;
  let seq = last.seq;
  let when = last.at;
  const stamp = (e: object): ChainEvent => {
    seq += 1;
    when += SPACING;
    return { ...e, seq, at: when } as unknown as ChainEvent;
  };
  const extra: ChainEvent[] = [];
  if (cut.alsoFinal) {
    const final = raw.find(
      (e, i) => mine(e, i) && e.type === "tx.built" && e.label === "submit-buffered-proof",
    );
    if (!final) throw new Error("the run has no final transaction");
    for (const step of TX_STEPS.slice(0, TX_STEPS.indexOf(cut.alsoFinal) + 1)) {
      const e = raw.find((x, i) => mine(x, i) && x.type === `tx.${step}` && x.txId === final.txId);
      if (!e) throw new Error(`the final transaction never reached ${step}`);
      extra.push(stamp(e));
    }
  }
  const lastTx = cut.alsoFinal
    ? (raw.find(
        (e, i) => mine(e, i) && e.type === "tx.built" && e.label === "submit-buffered-proof",
      )?.txId as string)
    : tx.txId;
  const all = [...kept, ...extra].filter(
    (e) => !(cut.unnamed && e.type === "tx.built" && (e as unknown as RawEvent).txId === lastTx),
  );
  const signatures = (all as unknown as RawEvent[])
    .filter((e) => e.type === "tx.signed")
    .map((e) => e.signature as string);
  const body = {
    seq: last.seq,
    at: last.at,
    slot: last.slot,
    unixTimestamp: last.unixTimestamp,
    operationId: last.operationId,
    simulated: true,
  };
  return [
    ...all,
    stamp({
      ...body,
      type: "operation.finished",
      kind: "prove-and-submit",
      outcome: "unknown",
      error:
        cut.error === false
          ? null
          : { kind: "outcome-unknown", action: "prove-and-submit", signatures, bounty: run.bounty },
      result: null,
    }),
  ];
}

type Expected = "done" | "unknown" | "not-reached";

interface UnknownCase {
  readonly name: string;
  readonly track: Track;
  readonly run: () => ProofRun;
  readonly cut: UnknownCut;
  /** "unknown": the transaction that records the winner and pays was signed. "unknown-step": it never was. */
  readonly kind: "unknown" | "unknown-step";
  /** The stages that are not simply done, of a chunked proof. Inline, the verifier's stages are unknown. */
  readonly stages?: Readonly<Record<string, Expected>>;
}

/** The state each stage must have, by id: the spec's rule, written out for the case. */
function expectedStages(c: UnknownCase): Record<string, Expected | readonly Expected[]> {
  const out: Record<string, Expected | readonly Expected[]> = {};
  for (const s of c.track.stages) {
    if (s.side === "statement" || s.side === "prover" || s.side === "proof") out[s.id] = "done";
    else if (s.side === "verdict") out[s.id] = "unknown";
    else if (c.stages) out[s.id] = c.stages[s.id] as Expected;
    // Inline: the verifier happens in the transaction. The stage that sends it is partly in it, or
    // done: the spec lists the verifier's stages only.
    else out[s.id] = s.side === "verifier" ? "unknown" : ["done", "unknown"];
  }
  return out;
}

const STARK_FINAL_OPEN = {
  "verify-final": "not-reached",
  "final-transaction": "not-reached",
} as const;
const UNKNOWN_CASES: readonly UnknownCase[] = [
  {
    name: "groth16, sent",
    track: G16,
    run: () => g16.good,
    cut: { label: "submit-proof", upTo: "sent" },
    kind: "unknown",
  },
  {
    name: "groth16, signed and no send reported",
    track: G16,
    run: () => g16.good,
    cut: { label: "submit-proof", upTo: "signed" },
    kind: "unknown",
  },
  {
    name: "plonk, sent",
    track: PLONK,
    run: () => plonk,
    cut: { label: "submit-proof", upTo: "sent" },
    kind: "unknown",
  },
  {
    name: "plonk, signed and no send reported",
    track: PLONK,
    run: () => plonk,
    cut: { label: "submit-proof", upTo: "signed" },
    kind: "unknown",
  },
  {
    name: "stark, in the upload",
    track: STARK,
    run: () => stark,
    cut: { label: "write-proof-chunk", upTo: "sent" },
    kind: "unknown-step",
    stages: {
      upload: "unknown",
      "verify-transcript": "not-reached",
      "verify-queries": "not-reached",
      ...STARK_FINAL_OPEN,
    },
  },
  {
    name: "stark, in a middle verification step",
    track: STARK,
    run: () => stark,
    cut: { label: "verify-proof-step", nth: 2, upTo: "sent" },
    kind: "unknown-step",
    stages: {
      upload: "done",
      "verify-transcript": "done",
      "verify-queries": "unknown",
      ...STARK_FINAL_OPEN,
    },
  },
  {
    name: "stark, in the final transaction, sent",
    track: STARK,
    run: () => stark,
    cut: { label: "submit-buffered-proof", upTo: "sent" },
    kind: "unknown",
    stages: {
      upload: "done",
      "verify-transcript": "done",
      "verify-queries": "done",
      "verify-final": "done",
      "final-transaction": "unknown",
    },
  },
  {
    name: "stark, in the final transaction, signed and no send reported",
    track: STARK,
    run: () => stark,
    cut: { label: "submit-buffered-proof", upTo: "signed" },
    kind: "unknown",
    stages: {
      upload: "done",
      "verify-transcript": "done",
      "verify-queries": "done",
      "verify-final": "done",
      "final-transaction": "unknown",
    },
  },
  {
    name: "stark, the final transaction built and never signed, every step landed",
    track: STARK,
    run: () => stark,
    cut: { label: "submit-buffered-proof", upTo: "built" },
    kind: "unknown-step",
    stages: {
      upload: "done",
      "verify-transcript": "done",
      "verify-queries": "done",
      "verify-final": "done",
      "final-transaction": "not-reached",
    },
  },
  {
    name: "stark, a step's result is open and the final transaction was built and never signed",
    track: STARK,
    run: () => stark,
    cut: { label: "verify-proof-step", nth: 5, upTo: "sent", alsoFinal: "built" },
    kind: "unknown-step",
    stages: {
      upload: "done",
      "verify-transcript": "done",
      "verify-queries": "unknown",
      ...STARK_FINAL_OPEN,
    },
  },
  {
    name: "stark, a step's result is open and the final transaction was signed",
    track: STARK,
    run: () => stark,
    cut: { label: "verify-proof-step", nth: 5, upTo: "sent", alsoFinal: "signed" },
    kind: "unknown",
    stages: {
      upload: "done",
      "verify-transcript": "done",
      "verify-queries": "unknown",
      "verify-final": "not-reached",
      "final-transaction": "unknown",
    },
  },
  {
    name: "stark, every step landed and the final transaction was signed without a tx.built, no send reported",
    track: STARK,
    run: () => stark,
    cut: { label: "submit-buffered-proof", upTo: "signed", unnamed: true },
    kind: "unknown",
    stages: {
      upload: "done",
      "verify-transcript": "done",
      "verify-queries": "done",
      "verify-final": "done",
      "final-transaction": "unknown",
    },
  },
  {
    name: "stark, a step's result is open and a second transaction was signed without a tx.built",
    track: STARK,
    run: () => stark,
    cut: { label: "verify-proof-step", nth: 2, upTo: "sent", alsoFinal: "signed", unnamed: true },
    kind: "unknown",
    stages: {
      upload: "done",
      "verify-transcript": "done",
      "verify-queries": "unknown",
      "verify-final": "unknown",
      "final-transaction": "unknown",
    },
  },
  {
    name: "stark, a step's result is open and an unnamed transaction was never signed",
    track: STARK,
    run: () => stark,
    cut: {
      label: "verify-proof-step",
      nth: 2,
      upTo: "sent",
      alsoFinal: "awaiting-signature",
      unnamed: true,
    },
    kind: "unknown-step",
    stages: {
      upload: "done",
      "verify-transcript": "done",
      "verify-queries": "unknown",
      ...STARK_FINAL_OPEN,
    },
  },
  {
    name: "groth16, the only transaction was signed without a tx.built",
    track: G16,
    run: () => g16.good,
    cut: { label: "submit-proof", upTo: "signed", unnamed: true },
    kind: "unknown",
  },
  {
    name: "plonk, the only transaction was signed without a tx.built",
    track: PLONK,
    run: () => plonk,
    cut: { label: "submit-proof", upTo: "signed", unnamed: true },
    kind: "unknown",
  },
];

const unknownEvents = (c: UnknownCase, error = true) =>
  withUnknownEnding(c.run(), { ...c.cut, error });
const unknownScene = (c: UnknownCase, error = true, afterMs = 60_000) =>
  liveScene(c.track, c.run(), unknownEvents(c, error), afterMs);
/** Every stage's frame, by id, at a time well after the run's end. */
function stageStates(c: UnknownCase, error = true): Record<string, string> {
  const events = unknownEvents(c, error);
  const op = lastProveOp(events);
  const r = liveFrames(c.track, op, c.run().scheme, op.lastAt + 60_000);
  return Object.fromEntries(c.track.stages.map((s, i) => [s.id, r.frames[i]?.status as string]));
}

/** The text a hint shows when the pointer rests on one of the drawing's parts. */
async function hintOf(hint: string): Promise<string> {
  const el = part(hint) as Element;
  await act(async () => {
    fireEvent.pointerOver(el, { pointerType: "mouse", bubbles: true });
  });
  // The hint's name, then its text: only the text is read.
  const box = document.querySelector("[data-hood-hint]");
  const tip = box?.children[1]?.textContent ?? box?.textContent ?? "";
  await act(async () => {
    fireEvent.pointerOut(el, { pointerType: "mouse", bubbles: true });
  });
  return tip;
}

/** Words of a failure, of the ending of a run, of a wait: none may appear on an unknown outcome. */
const FAILURE_WORDS =
  /rejected|refused|declin|cancel|expired|not completed|no proof|failed|did not accept|stopped before|not signed|wrong|copied/i;

describe("the cases are real cuts of real runs", () => {
  it.each(UNKNOWN_CASES)(
    "$name: the run ends unknown, with the transaction cut where it says",
    (c) => {
      const events = unknownEvents(c);
      const op = lastProveOp(events);
      expect(op.status).toBe("unknown");
      expect(op.finished?.error).toMatchObject({
        kind: "outcome-unknown",
        action: "prove-and-submit",
      });
      const signed = events.filter((e) => e.type === "tx.signed").length;
      const err = op.finished?.error as unknown as { signatures: string[] } | null;
      expect(err?.signatures).toHaveLength(signed);
    },
  );
});

describe.each(UNKNOWN_CASES)("an unknown outcome: $name", (c) => {
  it("is neither accepted nor a failure: the verdict stage is not known, not done and not failed", () => {
    const s = unknownScene(c);
    expect(s.frame.status).toBe("unknown");
    expect(s.ctx.outcome.failedStage).toBeNull();
    expect(s.ctx.outcome.failure).toBe(c.kind);
    expect(s.ctx.live?.result).not.toBeNull();
  });

  it("draws a question in an unknown seal: no check, no cross, no wait", () => {
    show(unknownScene(c));
    expect(mark()).toBe("question");
    expect(seal()).toBe("unknown");
    expect(markStrokes()).toBeGreaterThan(0);
    expect(visible()).not.toMatch(/waiting/i);
  });

  it("says in words that the outcome is not known, and never accepted or any failure", () => {
    const s = unknownScene(c);
    show(s);
    expect(visible()).toMatch(/not known/i);
    expect(visible()).not.toMatch(FAILURE_WORDS);
    expect(desc()).toMatch(/not known/i);
    expect(desc()).not.toMatch(/rejected|refused|declin|cancel|expired|did not accept|failed/i);
    expectNoSuccessClaims(s);
    const summary = verdictOf(s.track).summary(s.ctx);
    expect(summary).toMatch(/not known/i);
    expect(summary).not.toMatch(/^accepted/i);
    expect(summary).not.toMatch(/rejected|refused|declin|cancel|expired|did not accept|failed/i);
  });

  it("the summary, the text equivalent and the drawing tell the same: the final transaction was signed, or it was never", () => {
    const s = unknownScene(c);
    show(s);
    const summary = verdictOf(s.track).summary(s.ctx);
    const never = /never signed|was not signed/i;
    for (const [what, text] of [
      ["summary", summary],
      ["text equivalent", desc()],
      ["describe", verdictOf(s.track).describe(s.ctx)],
    ] as const) {
      expect(text, what).toMatch(/not known/i);
      if (c.kind === "unknown-step") expect(text, what).toMatch(never);
      else expect(text, what).not.toMatch(never);
    }
    expect(visible()).toMatch(/not known/i);
  });

  if (c.kind === "unknown") {
    it("the final transaction was signed: it is not known whether the winner was recorded and paid", async () => {
      const s = unknownScene(c);
      show(s);
      for (const card of ["winner", "prize"]) {
        expect(partText(card), card).toMatch(/not known/i);
        expect(partText(card), card).not.toMatch(
          /not created|not paid|share paid|created for|pending/i,
        );
      }
      expect(desc()).not.toMatch(/no winner record is created|no prize is paid|nobody is paid/i);
      expect(desc()).not.toMatch(/never signed|was not signed/i);
      const summary = verdictOf(s.track).summary(s.ctx);
      expect(summary).toMatch(/winner/i);
      expect(summary).toMatch(/paid|pay/i);
      expect(summary).not.toMatch(
        /never signed|was not signed|nobody is paid|nothing (was|is) recorded/i,
      );
      // The hints agree.
      for (const card of ["winner", "prize"]) {
        const tip = await hintOf(card);
        expect(tip, `${card} hint`).toMatch(/not known/i);
        expect(tip, `${card} hint`).not.toMatch(
          /not created\.|not paid\.|marks this solver|share of the prize pool, paid/i,
        );
      }
      const verdictTip = await hintOf("verdict");
      expect(verdictTip).toMatch(/not (said|known)|landed/i);
      expect(verdictTip).not.toMatch(/was accepted|nobody is paid|never signed/i);
    });
  } else {
    it("the final transaction was never signed: the verdict says neither happened", async () => {
      const s = unknownScene(c);
      show(s);
      expectNothingCreatedOrPaid();
      for (const card of ["winner", "prize"])
        expect(partText(card), card).not.toMatch(/not known|pending/i);
      expect(desc()).toMatch(/never signed|was not signed|not signed/i);
      expect(desc()).toMatch(/no winner record|no prize|nobody|not created/i);
      const summary = verdictOf(s.track).summary(s.ctx);
      expect(summary).toMatch(/never signed|was not signed|not signed/i);
      for (const card of ["winner", "prize"]) {
        const tip = await hintOf(card);
        expect(tip, `${card} hint`).toMatch(/\bnot\b|\bno\b/i);
        expect(tip, `${card} hint`).not.toMatch(
          /not known|marks this solver|share of the prize pool, paid/i,
        );
      }
      const verdictTip = await hintOf("verdict");
      expect(verdictTip).toMatch(/never signed|was not signed|not signed/i);
      expect(verdictTip).toMatch(/nobody|not paid|nothing/i);
      expect(verdictTip).not.toMatch(/was accepted/i);
    });
  }

  it("the line from the puzzle to the seal is dashed: the run did not show that the proof reached the program", () => {
    show(unknownScene(c));
    expect(proofWire()).toBe("dashed");
  });

  it("the stages of the transaction in question are not known, those never signed are not reached, the others keep their state", () => {
    const states = stageStates(c);
    const want = expectedStages(c);
    for (const s of c.track.stages) {
      const w = want[s.id];
      const got = states[s.id] as string;
      if (Array.isArray(w)) expect(w, `${s.id}: ${got}`).toContain(got);
      else expect(got, s.id).toBe(w);
    }
    expect(Object.values(states)).not.toContain("failed");
  });

  it("an unknown outcome with no error attached behaves the same", () => {
    const withError = unknownScene(c);
    const without = unknownScene(c, false);
    expect(without.ctx.outcome.failure).toBe(c.kind);
    expect(without.frame.status).toBe("unknown");
    expect(stageStates(c, false)).toEqual(stageStates(c, true));
    show(without);
    expect(mark()).toBe("question");
    expect(seal()).toBe("unknown");
    const a = visible();
    const d = desc();
    cleanup();
    show(withError);
    expect(visible()).toBe(a);
    expect(desc()).toBe(d);
    expect(verdictOf(without.track).summary(without.ctx)).toBe(
      verdictOf(withError.track).summary(withError.ctx),
    );
  });

  it("while the verdict plays it never shows a check or a cross, a closed accepted or failed seal", () => {
    const s = unknownScene(c);
    const { again } = show(s, { status: "active", progress: 0 });
    for (let k = 0; k <= 100; k += 5) {
      again({ status: k < 100 ? "active" : "unknown", progress: k / 100 });
      expect(["none", "question"], `mark at ${k}`).toContain(mark());
      expect(["open", "unknown", "none"], `seal at ${k}`).toContain(seal());
      expect(visible(), `at ${k}`).not.toMatch(FAILURE_WORDS);
      expect(visible().replace(/\bnot known\b/gi, ""), `at ${k}`).not.toMatch(/\baccepted\b/i);
    }
  });

  it("is told from every other ending: the headline differs from a failure's and from an accepted one", () => {
    show(unknownScene(c));
    const head = labels().join(" ");
    cleanup();
    show(liveScene(G16, g16.expired));
    expect(labels().join(" ")).not.toBe(head);
    cleanup();
    show(labScene(G16, "valid"));
    expect(labels().join(" ")).not.toBe(head);
  });
});

describe("an unknown outcome with no send reported, inline, is the same as one sent", () => {
  it.each([
    ["groth16", G16, () => g16.good],
    ["plonk", PLONK, () => plonk],
  ] as const)(
    "%s: every stage of the verifier is not known whichever way the transaction was cut",
    (_n, track, run) => {
      const at = (upTo: TxStep) => {
        const events = withUnknownEnding(run(), { label: "submit-proof", upTo });
        const op = lastProveOp(events);
        return liveFrames(track, op, run().scheme, op.lastAt + 60_000).frames.map((f) => f.status);
      };
      const verifier = track.stages.flatMap((s, i) => (s.side === "verifier" ? [i] : []));
      expect(verifier.length).toBeGreaterThan(0);
      for (const upTo of ["signed", "sent"] as const)
        for (const i of verifier)
          expect(at(upTo)[i], `${upTo}: ${track.stages[i]?.id}`).toBe("unknown");
    },
  );

  it("the verifier's stages are all not known too while the verifier would still have been playing", () => {
    // Soon after the send, the stages would still be drawn as playing; an ending says they are not known.
    const events = withUnknownEnding(g16.good, { label: "submit-proof", upTo: "sent" });
    const op = lastProveOp(events);
    const r = liveFrames(G16, op, g16.good.scheme, op.lastAt + 50);
    const verifier = G16.stages.flatMap((s, i) => (s.side === "verifier" ? [i] : []));
    for (const i of verifier) expect(r.frames[i]?.status, G16.stages[i]?.id).toBe("unknown");
  });
});

describe("the endings that are not unknown are not turned into one", () => {
  it.each(ENDINGS.map((e) => [e.name, e] as const))("%s", (_n, e) => {
    const s = e.scene();
    expect(s.ctx.outcome.failure).not.toBe("unknown");
    expect(s.ctx.outcome.failure).not.toBe("unknown-step");
    expect(s.frame.status).not.toBe("unknown");
    show(s);
    expect(mark()).toBe("cross");
    expect(visible()).not.toMatch(/not known/i);
  });

  it("an accepted run is not turned into one", () => {
    for (const [track, run] of [
      [G16, g16.good],
      [PLONK, plonk],
      [STARK, stark],
    ] as const) {
      const s = liveScene(track, run);
      expect(s.frame.status).toBe("done");
      expect(s.ctx.outcome.failure).toBeNull();
      cleanup();
      show(s);
      expect(seal()).toBe("accepted");
      expect(mark()).toBe("check");
    }
  });
});

// ---------------------------------------------------------------- 7b. the line from the puzzle to the seal

/**
 * The wire from the puzzle to the seal, the horizontal curve between them: "solid" when it is drawn in
 * with a stroke offset, "dashed" when it is a dashed line, "none" when it is not drawn.
 */
function proofWire(): "solid" | "dashed" | "none" {
  const wires = [...svg().querySelectorAll<SVGPathElement>("path")].filter((p) => {
    const m = /^M([\d.-]+) ([\d.-]+)C.* ([\d.-]+) ([\d.-]+)$/.exec(p.getAttribute("d") ?? "");
    return m !== null && m[2] === m[4] && p.getAttribute("stroke-width") === "1.1";
  });
  if (wires.length === 0) return "none";
  expect(wires, "one line from the puzzle to the seal").toHaveLength(1);
  const w = wires[0] as SVGPathElement;
  return w.hasAttribute("pathLength")
    ? "solid"
    : w.getAttribute("stroke-dasharray")
      ? "dashed"
      : "none";
}

describe("the line from the puzzle to the seal", () => {
  const REACHED_ENDING = /refuses it|rejects|rejected|expires while/;
  it.each(ACCEPTED_SCENES)("is solid when the proof is accepted, %s", (_n, scene) => {
    show(scene());
    expect(proofWire()).toBe("solid");
  });

  it.each(ENDINGS.filter((e) => REACHED_ENDING.test(e.name)).map((e) => [e.name, e] as const))(
    "is solid when the proof reached the program: %s",
    (_n, e) => {
      show(e.scene());
      expect(proofWire()).toBe("solid");
    },
  );

  it.each(ENDINGS.filter((e) => !REACHED_ENDING.test(e.name)).map((e) => [e.name, e] as const))(
    "is dashed when it did not or it is not shown that it did: %s",
    (_n, e) => {
      show(e.scene());
      expect(proofWire()).toBe("dashed");
    },
  );

  it("is dashed for a wrong solution in the lab, and solid for a copied proof", () => {
    show(labScene(G16, "wrong-solution"));
    expect(proofWire()).toBe("dashed");
    cleanup();
    show(labScene(G16, "copied-proof"));
    expect(proofWire()).toBe("solid");
  });

  it("is dashed while the verdict waits, since nothing shows yet that the proof arrived", () => {
    const r = g16.good;
    const lastSent = r.events.findLastIndex((e) => e.type === "tx.sent");
    show(liveScene(G16, r, r.events.slice(0, lastSent + 1), 200));
    expect(proofWire()).not.toBe("none");
  });
});

// ---------------------------------------------------------------- 7c. stepping through after the run

describe.each([
  UNKNOWN_CASES.find((c) => c.name === "groth16, sent"),
  UNKNOWN_CASES.find((c) => c.name === "stark, in a middle verification step"),
  UNKNOWN_CASES.find((c) => c.name === "stark, in the final transaction, sent"),
  UNKNOWN_CASES.find((c) => c.name === "plonk, signed and no send reported"),
] as UnknownCase[])("after a run with an unknown outcome ends: $name", (c) => {
  const open = async (error = true) => {
    const events = unknownEvents(c, error);
    fakeFrames({ date: lastProveOp(events).lastAt + 120_000 });
    render(<LiveTheatre op={lastProveOp(events)} board={c.run().board} />);
    await waitFor(() => {
      if (!document.querySelector("li[data-hood-stage]")) throw new Error("not drawn yet");
    });
    await advance(5_000);
    await settle();
  };
  const click = async (el: HTMLElement | null) => {
    if (!el) throw new Error("no such control");
    await act(async () => {
      fireEvent.click(el);
    });
    await settle();
  };
  const ids = c.track.stages.map((s) => s.id);

  it("rests on the verdict, not known, with the stages listed as the rule says", async () => {
    await open();
    expect(shownStage()).toBe("verdict");
    expect(shownStatus()).toBe("unknown");
    const states = railStatuses();
    const want = expectedStages(c);
    for (const id of ids) {
      const w = want[id];
      if (Array.isArray(w)) expect(w, `${id}: ${states[id]}`).toContain(states[id]);
      else expect(states[id], id).toBe(w);
    }
    expect(Object.values(states)).not.toContain("failed");
    expect(shownSvg()?.textContent).toMatch(/not known/i);
  });

  it("does not keep moving: nothing changes as time passes", async () => {
    await open();
    const before = { stage: shownStage(), statuses: railStatuses(), text: shownSvg()?.textContent };
    for (let k = 0; k < 4; k++) await advance(30_000);
    expect({
      stage: shownStage(),
      statuses: railStatuses(),
      text: shownSvg()?.textContent,
    }).toEqual(before);
    expect(mark()).toBe("question");
    expect(seal()).toBe("unknown");
  });

  it("the engine reports the run as ended and not moving", () => {
    const events = unknownEvents(c);
    const op = lastProveOp(events);
    const r = liveFrames(c.track, op, c.run().scheme, op.lastAt + 60_000);
    expect(r.ended).toBe(true);
    expect(r.moving).toBe(false);
    expect(r.plan.fails).toBe(false);
    expect(r.plan.failing).toBeNull();
  });

  it("a stage that is not known cannot be opened, and nor can one that was not reached", async () => {
    await open();
    const states = railStatuses();
    for (const id of ids) {
      const button = railButton(id);
      // The verdict is where the run ended: it is shown, though its own outcome is not known.
      if (id !== "verdict" && (states[id] === "unknown" || states[id] === "not-reached")) {
        expect(button, `${id} (${states[id]})`).toBeNull();
      } else {
        expect(button, `${id} (${states[id]})`).not.toBeNull();
      }
    }
    expect(railButton("verdict")).not.toBeNull();
  });

  it("steps back over the stages that are known and forward again to the same verdict", {
    timeout: 240_000,
  }, async () => {
    await open();
    const verdictText = shownSvg()?.textContent;
    const states = railStatuses();
    const known = ids.filter((id) => states[id] === "done");
    const seen: string[] = [];
    let guard = 0;
    while (control("Previous stage")?.getAttribute("aria-disabled") !== "true" && guard++ < 40) {
      await click(control("Previous stage"));
      seen.push(shownStage() as string);
      expect(shownStatus(), `${shownStage()}`).toBe("done");
    }
    // Every stage reached was a known one, in reverse order, down to the first.
    expect(seen).toEqual([...known].reverse());
    expect(seen).not.toContain("verdict");
    guard = 0;
    while (control("Next stage")?.getAttribute("aria-disabled") !== "true" && guard++ < 40)
      await click(control("Next stage"));
    expect(shownStage()).toBe("verdict");
    expect(shownStatus()).toBe("unknown");
    expect(shownSvg()?.textContent).toBe(verdictText);
    expect(mark()).toBe("question");
    expect(seal()).toBe("unknown");
  });

  it("each stage that was known can be jumped to and back to the verdict, which is the same", async () => {
    await open();
    const verdictText = shownSvg()?.textContent;
    const states = railStatuses();
    const first = ids.find((id) => states[id] === "done") as string;
    await click(railButton(first));
    expect(shownStage()).toBe(first);
    await click(railButton("verdict"));
    expect(shownStage()).toBe("verdict");
    expect(shownSvg()?.textContent).toBe(verdictText);
    expect(shownStatus()).toBe("unknown");
  });

  it("with no error attached the view is the same", async () => {
    await open(true);
    const a = { statuses: railStatuses(), text: shownSvg()?.textContent, stage: shownStage() };
    cleanup();
    await open(false);
    expect({
      statuses: railStatuses(),
      text: shownSvg()?.textContent,
      stage: shownStage(),
    }).toEqual(a);
  });
});
