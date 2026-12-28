/**
 * Spec 7.2 "How a call ends" and 8 "Devnet" ("An unknown outcome is not a
 * failure"), and the contract in `gateway.ts` (`dispose`): an action that
 * signed something and then ends through an abort, a dispose or a dead network
 * is `outcome-unknown` and carries the signatures it made; it is never
 * "cancelled", never "failed" and never "nothing was sent". An action that
 * signed nothing is "cancelled". A transaction that landed late is found by
 * the next read.
 */

import { describe, expect, it } from "vitest";
import { ChainError } from "../../src/chain/errors.ts";
import type { ChainEvent } from "../../src/chain/events.ts";
import type { ActionOptions } from "../../src/chain/gateway.ts";
import {
  abortAfterSend,
  adapterWorld,
  createInput,
  GAP,
  rejection,
  SOLUTION,
  setupAdapterEnv,
  trace,
} from "../helpers/adapter/world.ts";

setupAdapterEnv();

type Kind = "create" | "commit" | "reveal" | "claim" | "closeSubmission" | "closeBounty";
const KINDS: readonly Kind[] = [
  "create",
  "commit",
  "reveal",
  "claim",
  "closeSubmission",
  "closeBounty",
];

/** A bounty of one winner with two commits; the clock is where `kind` can run. */
async function scene(kind: Kind) {
  const w = await adapterWorld();
  const gw = w.gateway();
  const t = trace(gw);
  const [creator, a, b] = await Promise.all([w.actor("creator"), w.actor("A"), w.actor("B")]);
  const created = await gw.createBounty(createInput({ winners: 1 }), { signer: creator.signer });
  const bounty = created.bounty;
  if (kind !== "commit" && kind !== "create") {
    await gw.commit({ bounty, solution: SOLUTION }, { signer: a.signer });
    await gw.commit({ bounty, solution: SOLUTION }, { signer: b.signer });
  }
  if (kind === "reveal" || kind === "claim") w.setUnix(created.commitDeadline + GAP + 1);
  if (kind === "claim") {
    // B has seq 1, not below N = 1: B's reveal wins a place and its claim waits for the deadline.
    await gw.reveal({ bounty }, { signer: b.signer });
    w.setUnix(created.revealDeadline + 1);
  }
  if (kind === "closeSubmission" || kind === "closeBounty") w.setUnix(created.revealDeadline + 1);
  const run = (options: (who: typeof a) => ActionOptions, who?: typeof a) => {
    switch (kind) {
      case "create":
        return gw.createBounty(createInput(), options(creator));
      case "commit":
        return gw.commit({ bounty, solution: SOLUTION }, options(a));
      case "reveal":
        return gw.reveal({ bounty }, options(a));
      case "claim":
        return gw.claim({ bounty }, options(who ?? b));
      case "closeSubmission":
        return gw.closeSubmission({ bounty }, options(a));
      case "closeBounty":
        return gw.closeBounty({ bounty }, options(creator));
    }
  };
  const actors = { creator, a, b };
  const who = kind === "create" || kind === "closeBounty" ? creator : kind === "claim" ? b : a;
  return { w, gw, t, bounty, created, run, actors, who };
}

function finishedOf(events: readonly ChainEvent[], operationId: string) {
  return events.filter((e) => e.type === "operation.finished" && e.operationId === operationId);
}

function signaturesOf(events: readonly ChainEvent[], operationId: string): string[] {
  return events.flatMap((e) =>
    e.type === "tx.signed" && e.operationId === operationId ? [e.signature] : [],
  );
}

/** What an unknown end must look like, for the call and for the events. */
function expectUnknown(error: unknown, t: ReturnType<typeof trace>) {
  expect(error).toBeInstanceOf(ChainError);
  const detail = (error as ChainError).detail;
  if (detail.kind !== "outcome-unknown") {
    throw new Error(`an action that signed must end unknown, not ${detail.kind}`);
  }
  expect(detail.signatures.length).toBeGreaterThan(0);
  const operationId = t.lastOp();
  expect(detail.signatures).toEqual(signaturesOf(t.events, operationId));
  const finished = finishedOf(t.events, operationId);
  expect(finished).toHaveLength(1);
  const last = finished[0];
  expect(last?.type === "operation.finished" && last.outcome).toBe("unknown");
  expect(last?.type === "operation.finished" && last.error?.kind).toBe("outcome-unknown");
  // It shows its signatures and never says that nothing was sent.
  for (const signature of detail.signatures)
    expect((error as ChainError).message).toContain(signature);
  expect(
    t.events.some(
      (e) =>
        e.type === "operation.finished" &&
        e.operationId === operationId &&
        e.outcome === "cancelled",
    ),
  ).toBe(false);
  return detail;
}

describe.each(KINDS)("%s: signed, sent, and then the call ends", (kind) => {
  it("an abort after the send, the transaction never reaching the chain, is unknown with its signatures", async () => {
    const s = await scene(kind);
    s.w.net.dropSendsWhen(() => true);
    const error = await abortAfterSend(s.gw, (signal) =>
      s.run((who) => ({ signer: who.signer, signal }), s.who),
    );
    s.w.net.dropSendsWhen(null);
    expectUnknown(error, s.t);
  });

  it("a dispose after the send is unknown with its signatures", async () => {
    const s = await scene(kind);
    s.w.net.dropSendsWhen(() => true);
    const off = s.gw.subscribe((e) => {
      if (e.type === "tx.sent") s.gw.dispose();
    });
    const error = await rejection(s.run((who) => ({ signer: who.signer }), s.who));
    off();
    expectUnknown(error, s.t);
  });

  it("a dead network after the send is unknown, and the transaction that landed is found by the next read", async () => {
    const s = await scene(kind);
    const off = s.gw.subscribe((e) => {
      if (e.type === "tx.sent")
        s.w.net.fail("all", () => Object.assign(new Error("fetch failed"), { code: "ECONNRESET" }));
    });
    const error = await rejection(s.run((who) => ({ signer: who.signer }), s.who));
    off();
    expectUnknown(error, s.t);
    s.w.net.healAll();
    // The transaction reached the chain while nobody could ask: the next read tells.
    const after = s.w.gateway();
    switch (kind) {
      case "create": {
        expect(s.w.bountiesOnChain()).toHaveLength(2);
        expect(await after.listBounties()).toHaveLength(2);
        break;
      }
      case "commit":
        expect((await after.getBounty(s.bounty))?.status.commits).toBe(1);
        break;
      case "reveal":
        expect((await after.getBounty(s.bounty))?.status.winnersLen).toBe(1);
        break;
      case "claim":
        expect((await after.getBounty(s.bounty))?.status.claimed).toBe(1);
        break;
      case "closeSubmission": {
        const status = await after.getSolverStatus(s.bounty, s.actors.a.address);
        expect(status?.submission).toBeNull();
        break;
      }
      case "closeBounty":
        expect(await after.getBounty(s.bounty)).toBeNull();
        break;
    }
  });
});

describe("an action that signed nothing is cancelled", () => {
  it("an abort before anything is signed: cancelled, nothing asked of the wallet, nothing sent", async () => {
    const s = await scene("commit");
    const controller = new AbortController();
    const hold = s.w.net.hold(["getAccounts", "getClock", "getAccount"]);
    const asked = s.actors.a.asked();
    const sent = s.w.net.count("sendTransaction");
    const running = s.run((who) => ({ signer: who.signer, signal: controller.signal }));
    const settled = rejection(running);
    await hold.reached;
    controller.abort();
    hold.release();
    const error = await settled;
    expect((error as ChainError).detail).toEqual({ kind: "cancelled" });
    expect(s.actors.a.asked()).toBe(asked);
    expect(s.w.net.count("sendTransaction")).toBe(sent);
    const op = finishedOf(s.t.events, s.t.lastOp())[0];
    expect(op?.type === "operation.finished" && op.outcome).toBe("cancelled");
  });

  it("a dispose before anything is signed: cancelled", async () => {
    const s = await scene("claim");
    const hold = s.w.net.hold(["getAccounts", "getClock", "getAccount"]);
    const asked = s.actors.b.asked();
    const settled = rejection(s.run((who) => ({ signer: who.signer }), s.who));
    await hold.reached;
    s.gw.dispose();
    hold.release();
    const error = await settled;
    expect((error as ChainError).detail).toEqual({ kind: "cancelled" });
    expect(s.actors.b.asked()).toBe(asked);
    const op = finishedOf(s.t.events, s.t.lastOp())[0];
    expect(op?.type === "operation.finished" && op.outcome).toBe("cancelled");
  });

  it("a signal already aborted: cancelled at once, nothing read, nothing signed", async () => {
    const s = await scene("create");
    const controller = new AbortController();
    controller.abort();
    const requests = s.w.net.total();
    const asked = s.actors.creator.asked();
    const error = await rejection(
      s.run((who) => ({ signer: who.signer, signal: controller.signal })),
    );
    expect((error as ChainError).detail).toEqual({ kind: "cancelled" });
    expect(s.actors.creator.asked()).toBe(asked);
    expect(s.w.net.total()).toBe(requests);
  });

  it("the wallet refuses to sign: nothing was signed, the call fails and is not unknown", async () => {
    const s = await scene("commit");
    s.actors.a.refuse(true);
    const error = await rejection(s.run((who) => ({ signer: who.signer })));
    const detail = (error as ChainError).detail;
    expect(detail.kind).toBe("wallet-rejected");
    expect(s.w.bountiesOnChain()).toHaveLength(1);
    const op = finishedOf(s.t.events, s.t.lastOp())[0];
    expect(op?.type === "operation.finished" && op.outcome).not.toBe("unknown");
  });

  it("a dead network before anything is signed is a network failure that sent nothing", async () => {
    const s = await scene("commit");
    s.w.net.fail("all", () => Object.assign(new Error("fetch failed"), { code: "ECONNRESET" }));
    const sent = s.w.net.count("sendTransaction");
    const error = await rejection(s.run((who) => ({ signer: who.signer })));
    const detail = (error as ChainError).detail;
    expect(detail).toMatchObject({ kind: "network", mayHaveLanded: false });
    expect(s.w.net.count("sendTransaction")).toBe(sent);
    expect(s.actors.a.asked()).toBe(0);
  });
});

describe("a signed action held at the send and then ended", () => {
  it("dispose while signed but not yet sent: unknown", async () => {
    const s = await scene("commit");
    const hold = s.w.net.hold(["sendTransaction"]);
    const settled = rejection(s.run((who) => ({ signer: who.signer })));
    await hold.reached;
    expect(s.actors.a.asked()).toBe(1);
    s.gw.dispose();
    hold.release();
    expectUnknown(await settled, s.t);
  });

  it("an abort while signed but not yet sent: unknown", async () => {
    const s = await scene("claim");
    const controller = new AbortController();
    const hold = s.w.net.hold(["sendTransaction"]);
    const settled = rejection(
      s.run((who) => ({ signer: who.signer, signal: controller.signal }), s.who),
    );
    await hold.reached;
    controller.abort();
    hold.release();
    expectUnknown(await settled, s.t);
  });
});
