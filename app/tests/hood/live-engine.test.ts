/**
 * The stages of a live run (spec 8, "Under the hood", "In a live run"), by the
 * engine's pure function from the operation and the time to a frame per stage.
 * The operations come from real runs on the simulation with its stub prover,
 * cut at an exact event and retimed, so each moment is known. The Groth16
 * track is the one built; a track added later adds its own tests.
 *
 * - The stub's loading and witness stages drive the first prover stage.
 * - Its proving stage is divided among the other prover stages in placeholder
 *   shares.
 * - Its serialising stage drives the proof's stage.
 * - An inline proof's verifier stages play once the transaction is sent, and
 *   the verdict waits for the transaction's result.
 * - A result that names a check made before the verifier marks the verifier's
 *   stages as not reached.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { LIVE_VERDICT_MS, liveFrames } from "../../src/features/hood/live.ts";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";
import {
  lastProveOp,
  type ProofRun,
  proofRun,
  stepFinished,
  stepStarted,
  through,
  withProgress,
} from "./helpers.tsx";

const ids = groth16Track.stages.map((s) => s.id);
const PROVER = ["witness", "constraints", "polynomials"];
const VERIFIER = ["public-inputs", "pairing"];

let good: ProofRun;
let expired: ProofRun;
let again: ProofRun;
let wrong: ProofRun;
beforeAll(async () => {
  good = await proofRun("groth16-arkworks");
  expired = await proofRun("groth16-arkworks", { expire: true });
  again = await proofRun("groth16-arkworks", { again: true });
  wrong = await proofRun("groth16-arkworks", { wrong: true });
}, 60_000);

/** The frames of a run cut to `events`, `after` ms after its last event. */
function at(run: ProofRun, events: ReturnType<typeof through>, after = 0) {
  const op = lastProveOp(events);
  return liveFrames(groth16Track, op, run.scheme, op.lastAt + after);
}
const status = (r: ReturnType<typeof at>, id: string) => r.frames[ids.indexOf(id)]?.status;
const progress = (r: ReturnType<typeof at>, id: string) => r.frames[ids.indexOf(id)]?.progress ?? 0;
const statuses = (r: ReturnType<typeof at>, list: string[]) => list.map((id) => status(r, id));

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
    expect(r.ended).toBe(false);
  });

  it("the first prover stage follows the loading of the prover, then the witness, and is done only when the witness is", () => {
    const loading = at(
      good,
      withProgress(through(good, stepStarted("load-prover")), "load-prover", 0.5),
    );
    expect(status(loading, "statement")).toBe("done");
    expect(status(loading, "witness")).toBe("active");
    expect(statuses(loading, ["constraints", "polynomials", "proof"])).toEqual([
      "upcoming",
      "upcoming",
      "upcoming",
    ]);

    // The prover is loaded; the witness is not computed yet: the stage is still not done.
    const loaded = at(good, through(good, stepFinished("load-prover")));
    expect(status(loaded, "witness")).toBe("active");
    const computing = at(
      good,
      withProgress(through(good, stepStarted("compute-witness")), "compute-witness", 0.5),
    );
    expect(status(computing, "witness")).toBe("active");
    // Loading is part of the stage: with the witness half computed it is further along than with loading half done.
    expect(progress(computing, "witness")).toBeGreaterThan(progress(loading, "witness"));

    const computed = at(good, through(good, stepFinished("compute-witness")));
    expect(status(computed, "witness")).toBe("done");
    expect(statuses(computed, ["constraints", "polynomials"])).toEqual(["upcoming", "upcoming"]);
  });

  it("the proving stage is divided among the other prover stages, in order", () => {
    const start = through(good, stepStarted("prove"));
    const early = at(good, withProgress(start, "prove", 0.05));
    expect(status(early, "witness")).toBe("done");
    expect(status(early, "constraints")).toBe("active");
    expect(status(early, "polynomials")).toBe("upcoming");

    const late = at(good, withProgress(start, "prove", 0.95));
    expect(status(late, "constraints")).toBe("done");
    expect(status(late, "polynomials")).toBe("active");

    // Every share is positive: a stage's drawing goes further as proving does.
    const a = progress(at(good, withProgress(start, "prove", 0.05)), "constraints");
    const b = progress(at(good, withProgress(start, "prove", 0.25)), "constraints");
    expect(b).toBeGreaterThan(a);

    const done = at(good, through(good, stepFinished("prove")));
    expect(statuses(done, PROVER)).toEqual(["done", "done", "done"]);
    expect(status(done, "proof")).toBe("upcoming");
  });

  it("the proof's stage follows the serialising stage", () => {
    const start = through(good, stepStarted("serialise"));
    expect(status(at(good, start), "proof")).toBe("active");
    const half = at(good, withProgress(start, "serialise", 0.5));
    expect(status(half, "proof")).toBe("active");
    expect(progress(half, "proof")).toBeGreaterThan(
      progress(at(good, withProgress(start, "serialise", 0.1)), "proof"),
    );
    const done = at(good, through(good, stepFinished("serialise")));
    expect(status(done, "proof")).toBe("done");
  });
});

describe("an inline proof's verifier and verdict", () => {
  const sent = (run: ProofRun) =>
    through(
      run,
      (e) =>
        e.type === "tx.sent" &&
        run.events.some(
          (b) => b.type === "tx.built" && b.txId === e.txId && b.label === "submit-proof",
        ),
    );

  it("the delivery follows the transaction up to sent; the verifier waits until it is sent", () => {
    const built = at(
      good,
      through(good, (e) => e.type === "tx.built" && e.label === "submit-proof"),
    );
    expect(status(built, "delivery")).toBe("active");
    expect(statuses(built, VERIFIER)).toEqual(["upcoming", "upcoming"]);
    const s = at(good, sent(good));
    expect(status(s, "delivery")).toBe("done");
  });

  it("the verifier's stages play once the transaction is sent, one after the other, at a pace a person can follow", () => {
    const events = sent(good);
    const early = at(good, events, 500);
    expect(statuses(early, VERIFIER)).toEqual(["active", "upcoming"]);
    // A stage takes seconds, not milliseconds: the first is still playing a second after the send.
    const later = at(good, events, 1_000);
    expect(status(later, "public-inputs")).toBe("active");
    const second = at(good, events, 4_500);
    expect(statuses(second, VERIFIER)).toEqual(["done", "active"]);
  });

  it("the verdict waits for the result: with the result unknown, the stages having played, the verdict has not come", () => {
    const events = sent(good);
    const r = at(good, events, 120_000);
    // The last verifier stage holds, drawn, until the transaction's result is known.
    expect(status(r, "public-inputs")).toBe("done");
    expect(status(r, "pairing")).toBe("active");
    expect(status(r, "verdict")).toBe("upcoming");
    expect(r.ended).toBe(false);
    expect(r.moving).toBe(true);
    expect(r.facts.result).toBeNull();
  });

  it("with the result known, the verdict still waits for the verifier's stages to play, then appears", () => {
    const full = good.events;
    const op = lastProveOp(full);
    const sentAt = op.txs[op.txOrder[op.txOrder.length - 1] as string]?.stages.sent?.at ?? 0;
    // The result is in a few events after the send, but the stages need seconds.
    const early = liveFrames(groth16Track, op, good.scheme, sentAt + 2_000);
    expect(status(early, "verdict")).toBe("upcoming");
    expect(status(early, "pairing")).not.toBe("done");

    const played = liveFrames(groth16Track, op, good.scheme, sentAt + 60_000);
    expect(status(played, "verdict")).toBe("done");
    expect(statuses(played, VERIFIER)).toEqual(["done", "done"]);
    expect(played.ended).toBe(true);
    expect(played.outcome.failure).toBeNull();
    expect(played.facts.result).toMatch(/^Accepted/);
  });

  it("the verdict takes a moment to come once it is known", () => {
    const op = lastProveOp(good.events);
    const sentAt = op.txs[op.txOrder[op.txOrder.length - 1] as string]?.stages.sent?.at ?? 0;
    const verifierMs = groth16Track.stages
      .filter((s) => s.side === "verifier")
      .reduce((sum, s) => sum + s.labMs, 0);
    // Whatever the pace, a long time after everything the verdict is done, and just before it is not.
    const done = liveFrames(
      groth16Track,
      op,
      good.scheme,
      sentAt + verifierMs + LIVE_VERDICT_MS * 3,
    );
    expect(status(done, "verdict")).toBe("done");
    const notYet = liveFrames(groth16Track, op, good.scheme, sentAt + 1_000);
    expect(status(notYet, "verdict")).toBe("upcoming");
  });
});

describe("a refusal by a check before the verifier", () => {
  it("an expired bounty: the program refuses before the verifier, and the verifier's stages are not reached", () => {
    expect(expired.error).not.toBeNull();
    const op = lastProveOp(expired.events);
    const tx = op.txs[op.txOrder[op.txOrder.length - 1] as string];
    // The run did reach the program: the failure is the check of the expiry, which comes before the verifier's.
    expect(tx?.failure?.error).toMatchObject({ kind: "program", error: "BountyExpired" });
    const r = liveFrames(groth16Track, op, expired.scheme, op.lastAt + 60_000);
    expect(statuses(r, PROVER)).toEqual(["done", "done", "done"]);
    expect(status(r, "proof")).toBe("done");
    expect(status(r, "delivery")).toBe("done");
    expect(statuses(r, VERIFIER)).toEqual(["not-reached", "not-reached"]);
    expect(status(r, "verdict")).toBe("failed");
    expect(r.outcome.failure).toBe("refused");
    expect(r.ended).toBe(true);
  });

  it("a wallet that already holds a winner record: refused before the verifier, verifier's stages not reached", () => {
    expect(again.error).not.toBeNull();
    const op = lastProveOp(again.events);
    const tx = op.txs[op.txOrder[op.txOrder.length - 1] as string];
    expect(tx?.failure?.error).toMatchObject({ kind: "program", error: "AlreadyWon" });
    const r = liveFrames(groth16Track, op, again.scheme, op.lastAt + 60_000);
    expect(statuses(r, VERIFIER)).toEqual(["not-reached", "not-reached"]);
    expect(status(r, "verdict")).toBe("failed");
    expect(r.outcome.failure).toBe("refused");
  });

  it("the refusal is not drawn before its result is known: until then the verifier's stages are not marked", () => {
    const signed = through(expired, (e) => e.type === "tx.signed");
    const r = at(expired, signed, 500);
    expect(statuses(r, VERIFIER)).toEqual(["upcoming", "upcoming"]);
    expect(status(r, "verdict")).toBe("upcoming");
    expect(r.ended).toBe(false);
  });
});

describe("a wrong solution", () => {
  it("stops at the first prover stage: later stages are not reached, and nothing is sent", () => {
    expect(wrong.error).not.toBeNull();
    const op = lastProveOp(wrong.events);
    const r = liveFrames(groth16Track, op, wrong.scheme, op.lastAt + 60_000);
    expect(status(r, "witness")).toBe("failed");
    expect(
      ["constraints", "polynomials", "proof", "delivery", ...VERIFIER].map((id) => status(r, id)),
    ).toEqual(Array(6).fill("not-reached"));
    expect(status(r, "verdict")).toBe("failed");
    expect(r.outcome.failure).toBe("wrong-solution");
    expect(r.outcome.failedStage).toBe("witness");
    expect(r.outcome.reason).toMatch(/no valid proof can exist/);
    expect(r.variation).toBe("wrong-solution");
    expect(r.facts.txBytes).toBeNull();
  });
});
