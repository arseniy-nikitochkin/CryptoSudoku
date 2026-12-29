/**
 * `chain/index.ts`: a gateway the app released, which a person's operation is
 * still using, is disposed at the latest `DRAIN_LIMIT_MS` after its release.
 * The contract (`gateway.ts`, `dispose`): on devnet an action that signed
 * rejects with "outcome-unknown" when it is stopped there; one that signed
 * nothing rejects with "cancelled".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DevnetGateway } from "../../src/chain/devnet/devnet-gateway.ts";
import type { ChainError } from "../../src/chain/errors.ts";
import {
  adapterWorld,
  createInput,
  rejection,
  SOLUTION,
  setupAdapterEnv,
  trace,
} from "../helpers/adapter/world.ts";

const holder = vi.hoisted(() => ({ gateway: null as unknown }));

vi.mock("../../src/chain/devnet/devnet-gateway.ts", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../src/chain/devnet/devnet-gateway.ts")>();
  return {
    ...original,
    createDevnetGateway: (...args: Parameters<typeof original.createDevnetGateway>) =>
      (holder.gateway as DevnetGateway | null) ?? original.createDevnetGateway(...args),
  };
});

setupAdapterEnv();

beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  vi.useRealTimers();
  holder.gateway = null;
});

/** Real turns of the event loop: the fake clock does not move them, setImmediate is not faked. */
async function turns(count: number) {
  for (let i = 0; i < count; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

/** Runs the fake clock in small steps, giving the async work real turns after each. */
async function runClock(totalMs: number, stepMs: number) {
  for (let done = 0; done < totalMs; done += stepMs) {
    await vi.advanceTimersByTimeAsync(stepMs);
    await turns(3);
  }
}

async function started() {
  const w = await adapterWorld();
  const gw = w.gateway();
  holder.gateway = gw;
  const index = await import("../../src/chain/index.ts");
  const taken = await index.getChainGateway("devnet");
  expect(taken).toBe(gw);
  const [creator, a] = await Promise.all([w.actor("creator"), w.actor("A")]);
  const created = await gw.createBounty(createInput(), { signer: creator.signer });
  return { w, gw, index, creator, a, bounty: created.bounty, t: trace(gw) };
}

describe("the drain limit of a released gateway", () => {
  it("an action that signed and is still unfinished at the limit ends unknown, with its signatures", async () => {
    const s = await started();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const hold = s.w.net.hold(["sendTransaction"]);
    const running = rejection(
      s.gw.commit({ bounty: s.bounty, solution: SOLUTION }, { signer: s.a.signer }),
    );
    await hold.reached;
    // Parked: the action can neither send nor ask the chain anything while the clock runs on.
    const parked = s.w.net.hold("all", Number.POSITIVE_INFINITY);
    expect(s.a.asked()).toBe(1);
    let released = false;
    const release = s.index.releaseChainGateway("devnet").then(() => {
      released = true;
    });
    await vi.advanceTimersByTimeAsync(s.index.DRAIN_LIMIT_MS - 1_000);
    expect(released).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await release;
    expect(released).toBe(true);
    hold.release();
    parked.release();
    const error = await running;
    const detail = (error as ChainError).detail;
    if (detail.kind !== "outcome-unknown") throw new Error(`expected unknown, got ${detail.kind}`);
    expect(detail.signatures).toHaveLength(1);
    const finished = s.t.events.filter((e) => e.type === "operation.finished");
    const last = finished[finished.length - 1];
    expect(last?.type === "operation.finished" && last.outcome).toBe("unknown");
  });

  it("an action that signed nothing at the limit is cancelled", async () => {
    const s = await started();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // Every read is held: a read that times out on the fake clock is repeated by the SDK, and a
    // repeat that got through would let the action go on to sign before the limit.
    const hold = s.w.net.hold(["getAccounts", "getClock", "getAccount"], Number.POSITIVE_INFINITY);
    const asked = s.a.asked();
    const running = rejection(
      s.gw.commit({ bounty: s.bounty, solution: SOLUTION }, { signer: s.a.signer }),
    );
    await hold.reached;
    const release = s.index.releaseChainGateway("devnet");
    await runClock(s.index.DRAIN_LIMIT_MS + 1_000, 500);
    await release;
    hold.release();
    const error = await running;
    expect((error as ChainError).detail).toEqual({ kind: "cancelled" });
    expect(s.a.asked()).toBe(asked);
  });

  it("an operation that finishes before the limit lets the gateway go at once, and nothing ends unknown", async () => {
    const s = await started();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // Every send is held: the SDK resends by itself while a transaction has not landed, and a
    // resend that got through would end the operation although the first send is still held.
    const hold = s.w.net.hold(["sendTransaction"], Number.POSITIVE_INFINITY);
    const running = s.gw.commit({ bounty: s.bounty, solution: SOLUTION }, { signer: s.a.signer });
    await hold.reached;
    let released = false;
    const release = s.index.releaseChainGateway("devnet").then(() => {
      released = true;
    });
    // Past the first-send wait and several status rounds, well short of the drain limit.
    await runClock(20_000, 500);
    expect(released).toBe(false);
    hold.release();
    const result = await running;
    await release;
    expect(released).toBe(true);
    expect(result.seq).toBe(0);
  });
});
