/**
 * The stages of a live STARK run (spec 8, "Under the hood", "In a live run"),
 * by the engine's pure function from the operation and the time to a frame per
 * stage. The operations come from real runs on the simulation with its stub
 * prover and its chunked delivery, cut at an exact event and retimed.
 *
 * - The stub's loading and witness stages drive the first prover stage; its
 *   proving stage is divided among the other prover stages; its serialising
 *   stage drives the proof's stage.
 * - The upload follows the opening and the writes of the parts. The four groups
 *   of the verifier's checks are all in the one transaction that also pays: they
 *   play from the moment it is sent, and the last holds until its answer.
 * - A transaction the verifier refuses fails one group's stage, and the ones
 *   after it are not reached.
 * - A result that names a check made before the verifier marks the verifier's
 *   stages as not reached.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { LIVE_VERDICT_MS, LIVE_VERIFIER_PACE, liveFrames } from "../../src/features/hood/live.ts";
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
  CHUNKS,
  chunkAt,
  indexOf,
  starkRun,
  submitSent,
  throughChunks,
  txBuilt,
  VERIFIER_STAGES,
  withFailedSubmit,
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
const VERIFIER = [...VERIFIER_STAGES];
/** How long each group of checks plays, from the moment the transaction that checks is sent. */
const PLAY = VERIFIER.map(
  (id) => (starkTrack.stages.find((s) => s.id === id)?.labMs ?? 0) * LIVE_VERIFIER_PACE,
);
const START = PLAY.map((_, k) => PLAY.slice(0, k).reduce((a, b) => a + b, 0));
const TOTAL = PLAY.reduce((a, b) => a + b, 0);

let good: ProofRun;
let wrong: ProofRun;
let expired: ProofRun;
beforeAll(async () => {
  good = await starkRun();
  wrong = await starkRun({ wrong: true });
  expired = await starkRun({ expire: true });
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
  it("is a real chunked run: 49 parts of the stub's 47,092 bytes, 51 transactions, and one transaction that checks the proof", () => {
    expect(good.error).toBeNull();
    expect(good.scheme.system).toBe("stark");
    expect(starkTrack.delivery).toBe("chunked");
    const chunks = good.events.filter((e) => e.type === "chunk" && e.stage === "confirmed");
    expect(chunks).toHaveLength(CHUNKS);
    // The events of this run alone, not those of the bounty's creation before it.
    const built = good.events
      .slice(good.start)
      .filter((e) => e.type === "tx.built")
      .map((e) => e.label);
    expect(built.filter((l) => l === "open-proof-upload")).toHaveLength(1);
    expect(built.filter((l) => l === "write-proof-upload")).toHaveLength(CHUNKS);
    expect(built.filter((l) => l === "submit-proof")).toHaveLength(1);
    expect(built).toHaveLength(51);
    // No event says anything of steps of a verification: it is one transaction.
    expect(good.events.some((e) => (e.type as string) === "verify.step")).toBe(false);
  });

  it("the track has 17 stages: the upload, then the four groups of the verifier's checks, then the verdict; the upload is the chunked stage", () => {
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
      "verify-grinding",
      "verify-folds",
      "verify-paths",
      "verdict",
    ]);
    expect(starkTrack.chunked).toEqual({ upload: "upload" });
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

describe("the upload follows the opening and the writes of the parts", () => {
  it("opening the upload starts the stage; the checks have not begun", () => {
    const r = at(good, upTo(good, txBuilt("open-proof-upload")));
    expect(status(r, "proof")).toBe("done");
    expect(status(r, "upload")).toBe("active");
    expect(statuses(r, [...VERIFIER, "verdict"])).toEqual(Array(5).fill("upcoming"));
  });

  it("each confirmed part takes it further; it is done when the last is confirmed, not before", () => {
    const seen: number[] = [];
    for (const n of [1, 5, 25, CHUNKS - 1]) {
      const r = at(good, throughChunks(good, n));
      expect(status(r, "upload"), `${n} parts confirmed`).toBe("active");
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

  it("a part that fails fails the upload, and the checks are not reached", () => {
    // The shape of a refused part: the chunk event "failed", then the operation failed.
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
    expect(statuses(r, VERIFIER)).toEqual(Array(4).fill("not-reached"));
    expect(status(r, "verdict")).toBe("failed");
  });
});

describe("the four groups of checks follow the one transaction that checks the proof", () => {
  it("before that transaction is sent, no group has begun; the upload is done", () => {
    const r = at(good, upTo(good, txBuilt("submit-proof")));
    expect(status(r, "upload")).toBe("done");
    expect(statuses(r, [...VERIFIER, "verdict"])).toEqual(Array(5).fill("upcoming"));
  });

  it("from its being sent they play in order, each when the one before it is done, at the pace of the stages", () => {
    const sent = upTo(good, submitSent(good));
    VERIFIER.forEach((id, k) => {
      const r = at(good, sent, (START[k] ?? 0) + (PLAY[k] ?? 0) / 2);
      expect(statuses(r, VERIFIER), `in the middle of group ${k + 1}`).toEqual(
        VERIFIER.map((_, j) => (j < k ? "done" : j === k ? "active" : "upcoming")),
      );
      expect(status(r, "upload")).toBe("done");
      expect(status(r, "verdict")).toBe("upcoming");
      expect(progress(r, id)).toBeGreaterThan(0.3);
      expect(progress(r, id)).toBeLessThan(0.7);
    });
  });

  it("the last group holds, active, until the answer of the transaction is in: the verdict waits for it", () => {
    const sent = upTo(good, submitSent(good));
    const r = at(good, sent, TOTAL + 60_000);
    expect(statuses(r, VERIFIER)).toEqual(["done", "done", "done", "active"]);
    expect(status(r, "verdict")).toBe("upcoming");
    expect(r.ended).toBe(false);
  });

  it("the whole transaction is one: it is the same transaction for each of the four groups", () => {
    const op = lastProveOp(good.events);
    const submits = Object.values(op.txs).filter((t) => t.label === "submit-proof");
    expect(submits).toHaveLength(1);
    expect(submits[0]?.status).toBe("succeeded");
    const r = liveFrames(starkTrack, op, good.scheme, op.lastAt + LIVE_VERDICT_MS * 3);
    expect(r.facts.txBytes).toBe(submits[0]?.sizeBytes);
  });

  it("the verdict comes once the run has ended: accepted, with every stage done", () => {
    const op = lastProveOp(good.events);
    const early = liveFrames(starkTrack, op, good.scheme, op.lastAt);
    expect(status(early, "verdict")).not.toBe("done");
    const r = liveFrames(starkTrack, op, good.scheme, op.lastAt + TOTAL + LIVE_VERDICT_MS * 3);
    expect(r.frames.map((f) => f.status)).toEqual(Array(ids.length).fill("done"));
    expect(r.ended).toBe(true);
    expect(r.outcome.failure).toBeNull();
    expect(r.facts.result).toMatch(/^Accepted/);
    expect(r.facts.chunks).toEqual({ confirmed: CHUNKS, total: CHUNKS });
    expect(r.variation).toBe("valid");
  });

  it("at every point of the run no stage is ahead of the transactions: the order of the events decides the order of the stages", () => {
    const order = ["upload", ...VERIFIER, "verdict"];
    for (let i = good.start; i < good.events.length; i += 1) {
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
      // And only after its own transactions: done means every part confirmed.
      if (done("upload"))
        expect(
          events.filter((e) => e.type === "chunk" && e.stage === "confirmed"),
          `upload done at event ${i}`,
        ).toHaveLength(CHUNKS);
      // The checks are drawn only once the transaction that checks is sent.
      if (begun("verify-transcript")) expect(seen(submitSent(good))).toBe(true);
    }
  }, 60_000);
});

describe("a proof the verifier refuses", () => {
  let failed: ReturnType<typeof withFailedSubmit>;
  let op: ReturnType<typeof lastProveOp>;
  beforeAll(() => {
    failed = withFailedSubmit(good);
    op = lastProveOp(failed);
  });

  it("fails one group's stage; the groups before it are done, the ones after it are not reached; the verdict fails", () => {
    expect(op.status).toBe("failed");
    const r = liveFrames(starkTrack, op, good.scheme, op.lastAt + TOTAL + 60_000);
    const list = statuses(r, VERIFIER);
    expect(list.filter((x) => x === "failed")).toHaveLength(1);
    const at1 = list.indexOf("failed");
    list.forEach((x, k) => {
      if (k < at1) expect(x, VERIFIER[k]).toBe("done");
      if (k > at1) expect(x, VERIFIER[k]).toBe("not-reached");
    });
    expect(status(r, "upload")).toBe("done");
    expect(status(r, "verdict")).toBe("failed");
    expect(r.outcome.failedStage).toBe(VERIFIER[at1]);
    expect(r.outcome.failure).not.toBeNull();
    expect(r.variation).toBe("copied-proof");
    expect(r.ended).toBe(true);
  });

  it("a transaction still in flight fails nothing: the groups play and the verdict waits", () => {
    const sent = failed.findIndex((e) => e.type === "check" && e.checkId === "verify");
    const open = lastProveOp(failed.slice(0, sent));
    const r = liveFrames(starkTrack, open, good.scheme, open.lastAt + 1);
    expect(statuses(r, VERIFIER)).not.toContain("failed");
    expect(status(r, "verdict")).toBe("upcoming");
  });
});

describe("two submissions, or a wallet that had won already (spec 7.5)", () => {
  type Ev = ProofRun["events"][number];
  const asRecord = (e: Ev) => e as unknown as Record<string, unknown>;

  /** The run with a second transaction of the submission, refused, before or after the one that paid. */
  function withRefusedSubmit(run: ProofRun, place: "after" | "before"): Ev[] {
    const built = run.events.find((e) => e.type === "tx.built" && e.label === "submit-proof") as Ev;
    const txId = asRecord(built).txId as string;
    const second = `${txId}-again`;
    const own = run.events.filter((e) => asRecord(e).txId === txId);
    const sent = own.find((e) => e.type === "tx.sent") as Ev;
    const refusal = withFailedSubmit(run).find((e) => e.type === "tx.failed") as Ev;
    const at = (place === "after" ? (own[own.length - 1] as Ev) : built).at;
    const extra = [built, sent, refusal].map(
      (e) =>
        ({
          ...asRecord(e),
          txId: second,
          at,
          ...("signature" in e ? { signature: "another-signature" } : {}),
        }) as unknown as Ev,
    );
    const failed = extra[2] as unknown as Record<string, unknown>;
    failed.error = { ...(failed.error as object), txId: second };
    const firstOf = run.events.indexOf(built);
    const finished = run.events.findIndex((e, i) => i > firstOf && e.type === "operation.finished");
    const events = run.events.slice();
    events.splice(place === "after" ? finished : firstOf, 0, ...extra);
    // Every event has a number of its own, in order.
    return events.map((e, i) => ({ ...e, seq: i + 1 }) as Ev);
  }

  it.each(["after", "before"] as const)(
    "a refused submission %s the one that paid does not decide the verifier's stages: the one that paid does",
    (place) => {
      const events = withRefusedSubmit(good, place);
      const op = lastProveOp(events);
      expect(Object.values(op.txs).filter((t) => t.label === "submit-proof")).toHaveLength(2);
      const r = liveFrames(starkTrack, op, good.scheme, op.lastAt + TOTAL + 60_000);
      expect(statuses(r, VERIFIER)).toEqual(Array(4).fill("done"));
      expect(status(r, "verdict")).toBe("done");
      expect(r.outcome.failure).toBeNull();
      expect(r.facts.result).toMatch(/^Accepted/);
    },
  );

  /** A run that ended succeeded, its result saying the wallet had won before, cut where `kept` ends. */
  function wonEarlier(kept: Ev[]): Ev[] {
    const last = kept[kept.length - 1] as Ev;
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
        outcome: "succeeded",
        error: null,
        result: { scheme: 5, alreadyWon: true, stub: true, transactions: 0 },
      } as unknown as Ev,
    ];
  }

  it.each([
    [
      "before the upload",
      () => upTo(good, (e) => e.type === "step.finished" && e.step === "prove"),
    ],
    ["during the upload", () => throughChunks(good, 10)],
  ] as const)(
    "a wallet that had won already, found %s: no stage fails, the stages it did not need are not reached, and the result says so",
    (_when, cutAt) => {
      const op = lastProveOp(wonEarlier(cutAt()));
      expect(op.status).toBe("succeeded");
      const r = liveFrames(starkTrack, op, good.scheme, op.lastAt + TOTAL + 60_000);
      expect(r.frames.map((f) => f.status)).not.toContain("failed");
      expect(r.frames.map((f) => f.status)).not.toContain("active");
      expect(status(r, "upload")).toBe("not-reached");
      expect(statuses(r, VERIFIER)).toEqual(Array(4).fill("not-reached"));
      expect(r.outcome.failure).toBeNull();
      expect(r.facts.result).toBe(
        "This wallet had already won this bounty and was paid then, so this proof was not needed.",
      );
    },
  );

  it("when no submission paid, the last one decides the verifier's stages", () => {
    // Two refused submissions: the first by a check before the verifier, the last by the verifier.
    const failed = withFailedSubmit(good);
    const built = failed.find((e) => e.type === "tx.built" && e.label === "submit-proof") as Ev;
    const txId = asRecord(built).txId as string;
    const first = `${txId}-first`;
    const own = failed.filter((e) => asRecord(e).txId === txId);
    const refusal = own.find((e) => e.type === "tx.failed") as Ev;
    const early = [
      built,
      own.find((e) => e.type === "tx.sent") as Ev,
      {
        ...asRecord(refusal),
        error: { ...(asRecord(refusal).error as object), checkId: "open", error: "BountyExpired" },
      } as unknown as Ev,
    ].map(
      (e) =>
        ({
          ...asRecord(e),
          txId: first,
          at: built.at,
          ...("signature" in e ? { signature: "first-signature" } : {}),
        }) as unknown as Ev,
    );
    const at = failed.indexOf(built);
    const events = [...failed.slice(0, at), ...early, ...failed.slice(at)].map(
      (e, i) => ({ ...e, seq: i + 1 }) as Ev,
    );
    const op = lastProveOp(events);
    expect(Object.values(op.txs).filter((t) => t.label === "submit-proof")).toHaveLength(2);
    const r = liveFrames(starkTrack, op, good.scheme, op.lastAt + TOTAL + 60_000);
    expect(statuses(r, VERIFIER)).toContain("failed");
    expect(status(r, "verdict")).toBe("failed");
  });

  it("a run that paid says it was accepted, whatever its result holds besides", () => {
    const op = lastProveOp(good.events);
    const r = liveFrames(starkTrack, op, good.scheme, op.lastAt + TOTAL + 60_000);
    expect(r.facts.result).toMatch(/^Accepted/);
  });
});

describe("a refusal by a check before the verifier", () => {
  it("an expired bounty: nothing is checked, the groups are not reached, the verdict fails", () => {
    expect(expired.error).not.toBeNull();
    const op = lastProveOp(expired.events);
    const r = liveFrames(starkTrack, op, expired.scheme, op.lastAt + 60_000);
    expect(statuses(r, ["statement", "trace", ...PROVER_REST, "proof"])).toEqual(
      Array(11).fill("done"),
    );
    // Opening and writing an upload check no expiry: the transaction that checks the proof is the
    // one refused, by a check that comes before the verifier's, so no group is reached.
    const submit = Object.values(op.txs).find((t) => t.label === "submit-proof");
    expect(submit?.status).toBe("failed");
    expect(status(r, "upload")).toBe("done");
    expect(statuses(r, VERIFIER)).toEqual(Array(4).fill("not-reached"));
    expect(status(r, "verdict")).toBe("failed");
    expect(r.outcome.failure).not.toBeNull();
    expect(r.ended).toBe(true);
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
  it("a STARK bounty on a 9x9 board is refused by the program's scheme table: the scheme is for 4x4 only (spec 15.17)", async () => {
    await expect(starkRun({ boxSide: 3 })).rejects.toMatchObject({
      detail: { kind: "precheck", error: "UnsupportedScheme" },
    });
  });

  it("the track computes nothing for a live board: prepare gives no toy run, so no 4x4 value can be drawn for another size", async () => {
    const { SAMPLE_GIVENS, SAMPLE_SOLUTION, SAMPLE_WALLET_A } = await import(
      "../../src/features/hood/sample.ts"
    );
    const { puzzle } = await import("../helpers/sim.ts");
    const p = puzzle(3, 9);
    const none = await starkTrack.prepare({
      boxSide: 3,
      givens: p.givens,
      solution: p.solution,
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
