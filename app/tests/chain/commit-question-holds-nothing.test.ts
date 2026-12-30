/**
 * Spec 8 "Warnings", on the simulation: the question about a commit that would stay
 * in memory only holds up no other action. While it is open, a reveal or a close of
 * the same solver on the same bounty goes through; an answer of no leaves no
 * operation in the activity events and signs and stores nothing; a later action
 * works.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeCommitment } from "../../src/chain/commitment.ts";
import type { ChainEvent } from "../../src/chain/events.ts";
import {
  type ChainError,
  createBrowserSolutionStore,
  isChainError,
  type Signer,
} from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { solved } from "../helpers/boards.ts";
import { CappedStorage } from "../helpers/cappedStorage.ts";
import { createInput, type Puzzle } from "../helpers/sim.ts";

const A = solved(2, 3);
const B = solved(2, 4);
let storage: CappedStorage;
let gw: SimulatedGateway;
let events: ChainEvent[];
let solver: Signer;
let bounty: Awaited<ReturnType<SimulatedGateway["createBounty"]>>["bounty"];

beforeEach(async () => {
  storage = new CappedStorage();
  vi.stubGlobal("localStorage", storage);
  const store = createBrowserSolutionStore({ namespace: "holds-nothing" });
  gw = await createSimulatedGateway({ persist: false, bots: false, solutionStore: store });
  gw.simulation.setSpeed(64);
  const creator = (await gw.simulation.addDemoSigner()) as Signer;
  solver = (await gw.simulation.addDemoSigner()) as Signer;
  const p: Puzzle = { box: 2, givens: new Uint8Array(16), solution: A };
  bounty = (await gw.createBounty(createInput(p, { winners: 2 }), { signer: creator })).bounty;
  await gw.commit({ bounty, solution: A, replaces: null }, { signer: solver });
  storage.refuseWrites = true;
  events = [];
  gw.subscribe((e) => events.push(e));
});
afterEach(() => {
  gw.dispose();
  vi.unstubAllGlobals();
});

// The guard in `settles` is 15 s: the test limit must be longer, or its message never shows.
vi.setConfig({ testTimeout: 30_000 });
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

async function openQuestion() {
  let answer: (go: boolean) => void = () => {};
  let asked = false;
  const call = gw.commit(
    { bounty, solution: B, replaces: await computeCommitment(bounty, solver.address, A) },
    {
      signer: solver,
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
}
const started = () => events.filter((e) => e.type === "operation.started");
const built = () => events.filter((e) => e.type === "tx.built").length;

describe("while the question is open", () => {
  it("a reveal of the same solver on the same bounty goes through", async () => {
    const q = await openQuestion();
    await gw.simulation.jumpTo(bounty, "reveal-opens");
    const result = await settles(gw.reveal({ bounty }, { signer: solver }), "the reveal");
    expect(result.signatures.length).toBeGreaterThan(0);
    q.answer(false);
    await q.settled;
  });

  it("closing the Submission after the reveal deadline goes through", async () => {
    const q = await openQuestion();
    await gw.simulation.jumpTo(bounty, "reveal-deadline");
    const result = await settles(gw.closeSubmission({ bounty }, { signer: solver }), "the close");
    expect(result.rentReturned).toBeGreaterThan(0n);
    q.answer(false);
    await q.settled;
  });
});

describe("while the question is open, another commit of the same solver on the same bounty", () => {
  it("is not refused as pending: the open question holds no commit lock", async () => {
    const q = await openQuestion();
    // The question has not started the commit: this one, which is answered yes, goes through.
    const second = await settles(
      gw.commit(
        { bounty, solution: B, replaces: await computeCommitment(bounty, solver.address, A) },
        { signer: solver, onStorage: async () => {} },
      ),
      "a second commit",
    );
    expect(second.alreadyCommitted).toBe(false);
    expect(second.seq).toBe(1);
    q.answer(false);
    await q.settled;
  });
});

describe("answered no", () => {
  it("is cancelled, signs and stores nothing, leaves no operation in the events, and a later action works", async () => {
    const q = await openQuestion();
    expect(started()).toHaveLength(0);
    q.answer(false);
    const error = await q.settled;
    expect(isChainError(error)).toBe(true);
    expect((error as ChainError).detail.kind).toBe("cancelled");
    expect(started()).toHaveLength(0);
    expect(built()).toBe(0);
    expect((await gw.getBountyStatus(bounty))?.commits).toBe(1);
    await gw.simulation.jumpTo(bounty, "reveal-opens");
    const reveal = await gw.reveal({ bounty }, { signer: solver });
    expect(reveal.signatures.length).toBeGreaterThan(0);
  });
});
