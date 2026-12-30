/**
 * Spec 8 "Warnings": the question about a commit that would stay in memory only
 * holds up no other action. While it is open, a reveal or a close of the same
 * solver on the same bounty goes through. An answer of no leaves no operation in
 * the activity events, signs and stores nothing. The chain is the real program on
 * LiteSVM.
 */

import { describe, expect, it, vi } from "vitest";
import { computeCommitment } from "../../src/chain/commitment.ts";
import { ChainError } from "../../src/chain/errors.ts";
import {
  adapterWorld,
  createInput,
  setupAdapterEnv,
  type TestStorage,
  trace,
} from "../helpers/adapter/world.ts";
import { CappedStorage } from "../helpers/cappedStorage.ts";

setupAdapterEnv();

const LOOSE = Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const SOL_A = Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1]);
const SOL_B = Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 4, 3, 2, 1, 2, 1, 4, 3]);

// The guard in `settles` is 15 s: the test limit must be longer, or its message never shows.
vi.setConfig({ testTimeout: 30_000 });

/** Fails the test, instead of hanging it, when `p` does not settle. */
async function settles<T>(p: Promise<T>, what: string): Promise<T> {
  let timer: number | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = window.setTimeout(
      () => reject(new Error(`${what} did not settle while the question was open`)),
      15_000,
    );
  });
  try {
    return await Promise.race([p, late]);
  } finally {
    window.clearTimeout(timer);
  }
}

async function scene() {
  const storage = new CappedStorage();
  const w = await adapterWorld({ storage: storage as unknown as TestStorage });
  const gw = w.gateway();
  const t = trace(gw);
  const [creator, a] = await Promise.all([w.actor("creator"), w.actor("A")]);
  const created = await gw.createBounty(createInput({ givens: LOOSE, winners: 2 }), {
    signer: creator.signer,
  });
  const bounty = created.bounty;
  // A first commit while storage works, so that A has a solution to reveal.
  await gw.commit({ bounty, solution: SOL_A, replaces: null }, { signer: a.signer });
  storage.refuseWrites = true;
  /** Opens the question of a second commit and leaves it unanswered. */
  const openQuestion = async () => {
    let answer: (go: boolean) => void = () => {};
    let asked = false;
    const call = gw.commit(
      { bounty, solution: SOL_B, replaces: await computeCommitment(bounty, a.address, SOL_A) },
      {
        signer: a.signer,
        onStorage: (kind) =>
          kind === "memory"
            ? new Promise<void>((resolve, reject) => {
                asked = true;
                answer = (go) => (go ? resolve() : reject(new Error("no")));
              })
            : undefined,
      },
    );
    const settled = call.then(
      () => null,
      (e: unknown) => e,
    );
    for (let i = 0; i < 20 && !asked; i++) await new Promise((r) => setTimeout(r, 0));
    expect(asked).toBe(true);
    return { answer: (go: boolean) => answer(go), settled };
  };
  const operations = () =>
    t.events.filter((e) => e.type === "operation.started").map((e) => e.operation.kind);
  return { w, gw, a, bounty, created, storage, openQuestion, operations };
}

describe("while the question is open", () => {
  it("a reveal of the same solver on the same bounty goes through", async () => {
    const s = await scene();
    const q = await s.openQuestion();
    s.w.setUnix(s.created.commitDeadline + 60 + 5);
    const sentBefore = s.w.net.count("sendTransaction");
    const result = await settles(
      s.gw.reveal({ bounty: s.bounty }, { signer: s.a.signer }),
      "the reveal",
    );
    expect(result.signatures.length).toBeGreaterThan(0);
    expect(s.w.net.count("sendTransaction")).toBeGreaterThan(sentBefore);
    q.answer(false);
    expect((await q.settled) as ChainError).toBeInstanceOf(ChainError);
    s.w.dispose();
  });

  it("closing the Submission after the reveal deadline goes through", async () => {
    const s = await scene();
    const q = await s.openQuestion();
    s.w.setUnix(s.created.revealDeadline + 1);
    const result = await settles(
      s.gw.closeSubmission({ bounty: s.bounty }, { signer: s.a.signer }),
      "the close",
    );
    expect(result.rentReturned).toBeGreaterThan(0n);
    q.answer(false);
    await q.settled;
    s.w.dispose();
  });
});

describe("answered no", () => {
  it("ends as cancelled, with nothing signed, sent or stored, and leaves no operation in the activity events", async () => {
    const s = await scene();
    const opsBefore = s.operations();
    const asked = s.a.asked();
    const sent = s.w.net.count("sendTransaction");
    const keys = s.storage.length;
    const q = await s.openQuestion();
    // Open: it has started no operation either.
    expect(s.operations()).toEqual(opsBefore);
    q.answer(false);
    const error = (await q.settled) as ChainError;
    expect(error).toBeInstanceOf(ChainError);
    expect(error.detail.kind).toBe("cancelled");
    expect(s.operations()).toEqual(opsBefore);
    expect(s.a.asked()).toBe(asked);
    expect(s.w.net.count("sendTransaction")).toBe(sent);
    expect(s.storage.length).toBe(keys);
    // A later action works.
    s.w.setUnix(s.created.commitDeadline + 60 + 5);
    const reveal = await s.gw.reveal({ bounty: s.bounty }, { signer: s.a.signer });
    expect(reveal.signatures.length).toBeGreaterThan(0);
    s.w.dispose();
  });
});
