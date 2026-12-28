/**
 * The stages of a live STARK run (spec 8, "Under the hood", "In a live run"),
 * by the engine's pure function from the operation and the time to a frame per
 * stage. The operations come from real runs on the simulation with its stub
 * prover and its chunked delivery, cut at an exact event and retimed.
 *
 * - The stub's loading and witness stages drive the first prover stage; its
 *   proving stage is divided among the other prover stages; its serialising
 *   stage drives the proof's stage.
 * - "For a STARK, the upload and each verification step follow their
 *   transactions": step 1, steps 2 to 7 and step 8, and the final transaction,
 *   each in the order of its transactions.
 * - A step the program refuses fails its stage, and the ones after it are not
 *   reached.
 * - A result that names a check made before the verifier marks the verifier's
 *   stages as not reached.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { LIVE_VERDICT_MS, liveFrames } from "../../src/features/hood/live.ts";
import { starkTrack } from "../../src/features/hood/stark/track.ts";
import {
  lastProveOp,
  type ProofRun,
  stepFinished,
  stepStarted,
  through,
  withProgress,
} from "./helpers.tsx";
import {
  chunkAt,
  indexOf,
  starkRun,
  throughChunks,
  txBuilt,
  verifyStep,
  withFailedStep,
} from "./stark-helpers.tsx";

const ids = starkTrack.stages.map((s) => s.id);
const PROVER_REST = [
  "lde",
  "trace-commitment",
  "quotient",
  "out-of-domain",
  "deep",
  "fri",
  "grinding",
  "queries",
];
const VERIFIER = ["verify-transcript", "verify-queries", "verify-final"];
const CHUNKS = 25; // the stub's 24,000 bytes in chunks of 960
const STEPS = 8;

let good: ProofRun;
let wrong: ProofRun;
let expired: ProofRun;
let big: ProofRun;
beforeAll(async () => {
  good = await starkRun();
  wrong = await starkRun({ wrong: true });
  expired = await starkRun({ expire: true });
  big = await starkRun({ boxSide: 3 });
}, 90_000);

/** The frames of a run cut to `events`, `after` ms after its last event. */
function at(run: ProofRun, events: ReturnType<typeof through>, after = 0) {
  const op = lastProveOp(events);
  return liveFrames(starkTrack, op, run.scheme, op.lastAt + after);
}
const status = (r: ReturnType<typeof at>, id: string) => r.frames[ids.indexOf(id)]?.status;
const progress = (r: ReturnType<typeof at>, id: string) => r.frames[ids.indexOf(id)]?.progress ?? 0;
const statuses = (r: ReturnType<typeof at>, list: string[]) => list.map((id) => status(r, id));
const upTo = (run: ProofRun, match: Parameters<typeof indexOf>[1]) =>
  run.events.slice(0, indexOf(run, match) + 1);

/** Done stages, then at most one active, then the ones not yet begun. */
const isInOrder = (list: readonly (string | undefined)[]): boolean => {
  const rank = { done: 0, active: 1, upcoming: 2 } as Record<string, number>;
  const ranks = list.map((s) => rank[s ?? ""] ?? 9);
  return (
    ranks.every((r, i) => i === 0 || r >= (ranks[i - 1] as number)) &&
    list.filter((s) => s === "active").length <= 1 &&
    ranks.every((r) => r < 9)
  );
};

describe("the run is one the engine can follow", () => {
  it("is a real chunked run: 25 chunks of the stub's proof, 8 verification steps, then the final transaction", () => {
    expect(good.error).toBeNull();
    expect(good.scheme.system).toBe("stark");
    expect(starkTrack.delivery).toBe("chunked");
    const chunks = good.events.filter((e) => e.type === "chunk" && e.stage === "confirmed");
    expect(chunks).toHaveLength(CHUNKS);
    const steps = good.events.filter((e) => e.type === "verify.step" && e.stage === "confirmed");
    expect(steps).toHaveLength(STEPS);
    expect(
      good.events.some((e) => e.type === "tx.built" && e.label === "submit-buffered-proof"),
    ).toBe(true);
  });

  it("the track has 17 stages, and the chunked mapping sends steps 1, 2 to 7 and 8 to their three stages", () => {
    expect(ids).toEqual([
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
    ]);
    const map = starkTrack.chunked;
    expect(map?.upload).toBe("upload");
    expect(map?.finish).toBe("final-transaction");
    const where = Array.from({ length: STEPS }, (_, i) => map?.verifyStage(i, STEPS));
    expect(where).toEqual([
      "verify-transcript",
      "verify-queries",
      "verify-queries",
      "verify-queries",
      "verify-queries",
      "verify-queries",
      "verify-queries",
      "verify-final",
    ]);
  });
});

describe("the prover's stages follow the stub's stages", () => {
  it("a run that has only begun shows the statement and nothing else", () => {
    const r = at(
      good,
      through(
        good,
        (e) => e.type === "operation.started" && e.operation.kind === "prove-and-submit",
      ),
    );
    expect(status(r, "statement")).toBe("active");
    expect(ids.filter((id) => id !== "statement").map((id) => status(r, id))).toEqual(
      Array(ids.length - 1).fill("upcoming"),
    );
  });

  it("the first prover stage, the trace, follows the loading of the prover and then the witness, and is done only when the witness is", () => {
    const loading = at(
      good,
      withProgress(through(good, stepStarted("load-prover")), "load-prover", 0.5),
    );
    expect(status(loading, "statement")).toBe("done");
    expect(status(loading, "trace")).toBe("active");
    expect(statuses(loading, ["lde", "proof"])).toEqual(["upcoming", "upcoming"]);
    const computing = at(
      good,
      withProgress(through(good, stepStarted("compute-witness")), "compute-witness", 0.5),
    );
    expect(status(computing, "trace")).toBe("active");
    expect(progress(computing, "trace")).toBeGreaterThan(progress(loading, "trace"));
    const computed = at(good, through(good, stepFinished("compute-witness")));
    expect(status(computed, "trace")).toBe("done");
    expect(status(computed, "lde")).toBe("upcoming");
  });

  it("the proving stage is divided among the other eight prover stages, in order, each going further as proving does", () => {
    const start = through(good, stepStarted("prove"));
    let doneBefore = -1;
    let activeBefore = -1;
    for (const f of [0.02, 0.2, 0.4, 0.6, 0.75, 0.9, 0.99]) {
      const r = at(good, withProgress(start, "prove", f));
      const now = statuses(r, PROVER_REST);
      // done stages, then at most one active, then the ones not yet begun.
      expect(isInOrder(now), `at ${f}: ${now}`).toBe(true);
      const done = now.filter((s) => s === "done").length;
      const active = now.indexOf("active");
      expect(done, `at ${f}`).toBeGreaterThanOrEqual(doneBefore);
      expect(done + (active >= 0 ? 1 : 0), `at ${f}`).toBeGreaterThan(activeBefore);
      doneBefore = done;
      activeBefore = done + (active >= 0 ? 1 : 0);
      expect(status(r, "trace"), `at ${f}`).toBe("done");
      expect(status(r, "proof")).toBe("upcoming");
    }
    // The first share is active almost at once, and the last stage only near the end.
    expect(status(at(good, withProgress(start, "prove", 0.02)), "lde")).toBe("active");
    expect(status(at(good, withProgress(start, "prove", 0.99)), "queries")).toBe("active");
    const done = at(good, through(good, stepFinished("prove")));
    expect(statuses(done, PROVER_REST)).toEqual(Array(8).fill("done"));
    expect(status(done, "proof")).toBe("upcoming");
  });

  it("the shares are placeholders that sum over the eight stages, none of them zero", () => {
    const shares = PROVER_REST.map((id) => starkTrack.stages.find((s) => s.id === id)?.proveShare);
    for (const s of shares) expect(s).toBeGreaterThan(0);
    expect(shares.reduce((a, b) => (a ?? 0) + (b ?? 0), 0)).toBeCloseTo(1, 9);
  });

  it("the proof's stage follows the serialising stage", () => {
    const start = through(good, stepStarted("serialise"));
    expect(status(at(good, start), "proof")).toBe("active");
    const half = at(good, withProgress(start, "serialise", 0.5));
    expect(progress(half, "proof")).toBeGreaterThan(
      progress(at(good, withProgress(start, "serialise", 0.1)), "proof"),
    );
    expect(status(at(good, through(good, stepFinished("serialise"))), "proof")).toBe("done");
  });
});

describe("the upload follows the chunk transactions", () => {
  it("opening the buffer starts the upload; the verification steps have not begun", () => {
    const r = at(good, upTo(good, txBuilt("open-proof-buffer")));
    expect(status(r, "proof")).toBe("done");
    expect(status(r, "upload")).toBe("active");
    expect(statuses(r, [...VERIFIER, "final-transaction", "verdict"])).toEqual(
      Array(5).fill("upcoming"),
    );
  });

  it("each confirmed chunk takes it further; it is done when the 25th is confirmed, not before", () => {
    const seen: number[] = [];
    for (const n of [1, 5, 13, 24]) {
      const r = at(good, throughChunks(good, n));
      expect(status(r, "upload"), `${n} chunks confirmed`).toBe("active");
      expect(r.facts.chunks).toEqual({ confirmed: n, total: CHUNKS });
      seen.push(progress(r, "upload"));
      expect(status(r, "verify-transcript")).toBe("upcoming");
    }
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect(new Set(seen).size).toBe(seen.length);
    const all = at(good, throughChunks(good, CHUNKS));
    expect(status(all, "upload")).toBe("done");
    expect(all.facts.chunks).toEqual({ confirmed: CHUNKS, total: CHUNKS });
  });

  it("a chunk that fails fails the upload, and the verification is not reached", () => {
    // The shape of a refused chunk: the chunk event "failed", then the operation failed.
    const events = [...upTo(good, chunkAt(3, "sending"))];
    const last = events[events.length - 1];
    if (!last) throw new Error("no events");
    const failed = { ...last, type: "chunk", stage: "failed", seq: last.seq + 1, at: last.at + 40 };
    const done = {
      ...last,
      seq: last.seq + 2,
      at: last.at + 80,
      type: "operation.finished",
      kind: "prove-and-submit",
      outcome: "failed",
      error: null,
      result: null,
    };
    const r = at(good, [...events, failed, done] as unknown as ReturnType<typeof through>, 60_000);
    expect(status(r, "upload")).toBe("failed");
    expect(statuses(r, [...VERIFIER, "final-transaction"])).toEqual(Array(4).fill("not-reached"));
    expect(status(r, "verdict")).toBe("failed");
  });
});

describe("each verification step follows its transaction", () => {
  const owner = (k: number) => starkTrack.chunked?.verifyStage(k, STEPS) as string;

  it("step k is drawn from the moment its transaction is sent: earlier steps done, later stages not begun", () => {
    for (let k = 0; k < STEPS; k++) {
      const r = at(good, upTo(good, verifyStep(k, "sending")));
      expect(status(r, owner(k)), `step ${k + 1} sending`).toBe("active");
      expect(status(r, "upload")).toBe("done");
      expect(status(r, "final-transaction")).toBe("upcoming");
      expect(status(r, "verdict")).toBe("upcoming");
      // Stages of steps still to come have not begun.
      for (const id of VERIFIER) {
        const before = ids.indexOf(id) < ids.indexOf(owner(k));
        const after = ids.indexOf(id) > ids.indexOf(owner(k));
        if (before) expect(status(r, id), `${id} at step ${k + 1}`).toBe("done");
        if (after) expect(status(r, id), `${id} at step ${k + 1}`).toBe("upcoming");
      }
    }
  });

  it("step 1 is done when its transaction is confirmed, and not when it is only sent or passed", () => {
    expect(status(at(good, upTo(good, verifyStep(0, "sending"))), "verify-transcript")).toBe(
      "active",
    );
    expect(status(at(good, upTo(good, verifyStep(0, "passed"))), "verify-transcript")).toBe(
      "active",
    );
    const done = at(good, upTo(good, verifyStep(0, "confirmed")));
    expect(status(done, "verify-transcript")).toBe("done");
    expect(status(done, "verify-queries")).toBe("upcoming");
  });

  it("steps 2 to 7 are one stage: it goes further with each of the six, and is done when the sixth is confirmed", () => {
    const seen: number[] = [];
    for (let k = 1; k <= 6; k++) {
      const r = at(good, upTo(good, verifyStep(k, "confirmed")));
      seen.push(progress(r, "verify-queries"));
      expect(status(r, "verify-queries"), `step ${k + 1} confirmed`).toBe(
        k === 6 ? "done" : "active",
      );
      expect(status(r, "verify-transcript")).toBe("done");
      expect(status(r, "verify-final")).toBe("upcoming");
    }
    for (let i = 1; i < seen.length - 1; i++)
      expect(seen[i] as number, `after step ${i + 2}`).toBeGreaterThan(seen[i - 1] as number);
  });

  it("step 8 is the stage after: done when it is confirmed; the final transaction has not begun", () => {
    const r = at(good, upTo(good, verifyStep(7, "confirmed")));
    expect(status(r, "verify-queries")).toBe("done");
    expect(status(r, "verify-final")).toBe("done");
    expect(status(r, "final-transaction")).toBe("upcoming");
    expect(status(r, "verdict")).toBe("upcoming");
  });

  it("the final transaction follows its own: active when built, done when it has landed", () => {
    const built = at(good, upTo(good, txBuilt("submit-buffered-proof")));
    expect(status(built, "verify-final")).toBe("done");
    expect(status(built, "final-transaction")).toBe("active");
    expect(status(built, "verdict")).toBe("upcoming");
    const op = lastProveOp(good.events);
    const finish = Object.values(op.txs).find((t) => t.label === "submit-buffered-proof");
    expect(finish?.status).toBe("succeeded");
    const r = liveFrames(starkTrack, op, good.scheme, op.lastAt + LIVE_VERDICT_MS * 3);
    expect(status(r, "final-transaction")).toBe("done");
  });

  it("the verdict comes once the run has ended: accepted, with every stage done", () => {
    const op = lastProveOp(good.events);
    const early = liveFrames(starkTrack, op, good.scheme, op.lastAt);
    expect(status(early, "verdict")).not.toBe("done");
    const r = liveFrames(starkTrack, op, good.scheme, op.lastAt + LIVE_VERDICT_MS * 3);
    expect(r.frames.map((f) => f.status)).toEqual(Array(ids.length).fill("done"));
    expect(r.ended).toBe(true);
    expect(r.outcome.failure).toBeNull();
    expect(r.facts.result).toMatch(/^Accepted/);
    expect(r.facts.verifySteps).toEqual({ confirmed: STEPS, total: STEPS });
    expect(r.variation).toBe("valid");
  });

  it("at every point of the run no stage is ahead of the transactions: the order of the events decides the order of the stages", () => {
    const first = good.start;
    const order = [
      "upload",
      "verify-transcript",
      "verify-queries",
      "verify-final",
      "final-transaction",
      "verdict",
    ];
    for (let i = first; i < good.events.length; i += 1) {
      const events = good.events.slice(0, i + 1);
      const op = lastProveOp(events);
      const r = liveFrames(starkTrack, op, good.scheme, op.lastAt);
      const begun = (id: string) =>
        (r.frames[ids.indexOf(id)]?.status ?? "upcoming") !== "upcoming";
      const done = (id: string) => r.frames[ids.indexOf(id)]?.status === "done";
      const seen = (match: (e: (typeof events)[number]) => boolean) => events.some(match);
      // A stage begins only after the one before it is done.
      for (let k = 1; k < order.length; k++) {
        if (begun(order[k] as string))
          expect(done(order[k - 1] as string), `${order[k]} at event ${i}`).toBe(true);
      }
      if (begun("upload")) expect(done("proof"), `upload at event ${i}`).toBe(true);
      if (begun("proof")) expect(done("queries"), `proof at event ${i}`).toBe(true);
      // And only after its own transactions: done means confirmed.
      if (done("upload"))
        expect(
          events.filter((e) => e.type === "chunk" && e.stage === "confirmed"),
          `upload done at event ${i}`,
        ).toHaveLength(CHUNKS);
      if (begun("verify-transcript")) expect(seen(verifyStep(0, "sending"))).toBe(true);
      if (done("verify-transcript")) expect(seen(verifyStep(0, "confirmed"))).toBe(true);
      if (begun("verify-queries")) expect(seen(verifyStep(1, "sending"))).toBe(true);
      if (done("verify-queries")) expect(seen(verifyStep(6, "confirmed"))).toBe(true);
      if (begun("verify-final")) expect(seen(verifyStep(7, "sending"))).toBe(true);
      if (done("verify-final")) expect(seen(verifyStep(7, "confirmed"))).toBe(true);
      if (begun("final-transaction")) expect(seen(txBuilt("submit-buffered-proof"))).toBe(true);
    }
  }, 60_000);
});

describe("a verification step the program refuses fails its stage", () => {
  const cases: Array<[number, string]> = [
    [0, "verify-transcript"],
    [1, "verify-queries"],
    [3, "verify-queries"],
    [6, "verify-queries"],
    [7, "verify-final"],
  ];

  it.each(cases)("step %i fails %s, and every stage after it is not reached", (k, stage) => {
    const events = withFailedStep(good, k);
    const op = lastProveOp(events);
    expect(op.status).toBe("failed");
    const r = liveFrames(starkTrack, op, good.scheme, op.lastAt + 60_000);
    expect(status(r, stage)).toBe("failed");
    const failedAt = ids.indexOf(stage);
    ids.forEach((id, i) => {
      if (id === "verdict" || id === stage) return;
      if (i < failedAt) expect(status(r, id), id).toBe("done");
      else expect(status(r, id), id).toBe("not-reached");
    });
    expect(status(r, "verdict")).toBe("failed");
    expect(status(r, "final-transaction")).toBe("not-reached");
    expect(r.outcome.failedStage).toBe(stage);
    expect(r.outcome.failure).not.toBeNull();
    expect(r.ended).toBe(true);
  });

  it("a step still in flight fails nothing: the stage is active until the program's answer is in", () => {
    const events = withFailedStep(good, 3);
    // Cut before the check and the failure: the step's transaction is sent, no answer yet.
    const sent = events.findIndex(
      (e) => e.type === "check" && e.checkId === "verify-step" && e.status === "fail",
    );
    const op = lastProveOp(events.slice(0, sent));
    const r = liveFrames(starkTrack, op, good.scheme, op.lastAt);
    expect(status(r, "verify-queries")).toBe("active");
    expect(status(r, "verdict")).toBe("upcoming");
  });
});

describe("a refusal by a check before the verifier", () => {
  it("an expired bounty: the buffer is refused, no step is reached, the final transaction is not reached, the verdict fails", () => {
    expect(expired.error).not.toBeNull();
    const op = lastProveOp(expired.events);
    const r = liveFrames(starkTrack, op, expired.scheme, op.lastAt + 60_000);
    expect(statuses(r, ["statement", "trace", ...PROVER_REST, "proof"])).toEqual(
      Array(11).fill("done"),
    );
    expect(status(r, "upload")).not.toBe("done");
    expect(statuses(r, [...VERIFIER, "final-transaction"])).toEqual(Array(4).fill("not-reached"));
    expect(status(r, "verdict")).toBe("failed");
    expect(r.outcome.failure).not.toBeNull();
    expect(r.ended).toBe(true);
    expect(r.facts.verifySteps?.confirmed ?? 0).toBe(0);
  });
});

describe("a wrong solution", () => {
  it("stops at the trace: the stub's witness fails, no later stage is reached and nothing is sent", () => {
    expect(wrong.error).not.toBeNull();
    const op = lastProveOp(wrong.events);
    const r = liveFrames(starkTrack, op, wrong.scheme, op.lastAt + 60_000);
    expect(status(r, "statement")).toBe("done");
    expect(status(r, "trace")).toBe("failed");
    expect(
      ids
        .filter((id) => !["statement", "trace", "verdict"].includes(id))
        .map((id) => status(r, id)),
    ).toEqual(Array(ids.length - 3).fill("not-reached"));
    expect(status(r, "verdict")).toBe("failed");
    expect(r.outcome.failure).toBe("wrong-solution");
    expect(r.outcome.failedStage).toBe("trace");
    expect(r.outcome.reason).toMatch(/no valid proof can exist/);
    expect(r.variation).toBe("wrong-solution");
    expect(r.facts.txBytes).toBeNull();
  });
});

describe("a board of another size", () => {
  it("a 9x9 run follows its transactions the same way: the same 17 stages, 25 chunks and 8 steps, all done at the end", () => {
    expect(big.board.boxSide).toBe(3);
    const op = lastProveOp(big.events);
    const r = liveFrames(starkTrack, op, big.scheme, op.lastAt + LIVE_VERDICT_MS * 3);
    expect(r.frames.map((f) => f.status)).toEqual(Array(ids.length).fill("done"));
    expect(r.facts.chunks).toEqual({ confirmed: CHUNKS, total: CHUNKS });
    expect(r.facts.verifySteps).toEqual({ confirmed: STEPS, total: STEPS });
  });

  it("the track computes nothing for it: prepare gives no toy run for a live board, so no 4x4 value can be drawn for a 9x9", async () => {
    const { SAMPLE_GIVENS, SAMPLE_SOLUTION, SAMPLE_WALLET_A } = await import(
      "../../src/features/hood/sample.ts"
    );
    const none = await starkTrack.prepare({
      boxSide: 3,
      givens: big.board.givens,
      solution: big.board.solution,
      prover: SAMPLE_WALLET_A,
      sender: SAMPLE_WALLET_A,
      variation: "valid",
      sample: false,
    });
    expect(none).toBeNull();
    // Nor for the sample's own board when it is a live run's, not the lab's.
    const live4 = await starkTrack.prepare({
      boxSide: 2,
      givens: SAMPLE_GIVENS,
      solution: SAMPLE_SOLUTION,
      prover: SAMPLE_WALLET_A,
      sender: SAMPLE_WALLET_A,
      variation: "valid",
      sample: false,
    });
    expect(live4).toBeNull();
  });
});
