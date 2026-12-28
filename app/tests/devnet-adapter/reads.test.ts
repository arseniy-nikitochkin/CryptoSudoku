/**
 * Spec 8 "Refreshing": lists and pages are read again when an action of this
 * tab ends, when the chain's clock crosses a deadline they depend on, and every
 * 20 seconds while the page is visible. Screens shown together share one read,
 * and a refresh does not start while another runs. After an answer that limits
 * the request rate, no refresh is started before the time it names, or for 10
 * seconds when it names none. A failed refresh keeps what is shown and says
 * that it is not up to date.
 */

import { TransportReadError } from "@sudoku-bounty/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChainError } from "../../src/chain/errors.ts";
import {
  type AdapterWorld,
  adapterWorld,
  createInput,
  rejection,
  SOLUTION,
  setupAdapterEnv,
} from "../helpers/adapter/world.ts";

setupAdapterEnv();

const REFRESH = 20_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});

function setVisibility(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
  document.dispatchEvent(new Event("visibilitychange"));
}

const lists = (w: AdapterWorld) => w.net.count("getProgramAccounts");

/** A world with one bounty on it, read once, and a request count of zero. */
async function openWorld(winners = 2) {
  const w = await adapterWorld();
  const creator = await w.actor("creator");
  const gw = w.gateway();
  const created = await gw.createBounty(createInput({ winners }), { signer: creator.signer });
  await vi.advanceTimersByTimeAsync(REFRESH + 1);
  return { w, gw, creator, created };
}

describe("a shared read", () => {
  it("callers at the same time, of every kind, share one listing request", async () => {
    const { w, gw, created } = await openWorld();
    await vi.advanceTimersByTimeAsync(REFRESH + 1);
    const hold = w.net.hold(["getProgramAccounts"], 1);
    w.net.clearLog();
    const a = gw.listBounties();
    const b = gw.listBounties({ creator: created.bounty });
    const c = gw.getBounty(created.bounty);
    const d = gw.getSolverStatus(created.bounty, created.bounty);
    await hold.reached;
    await Promise.resolve();
    expect(lists(w)).toBe(1);
    hold.release();
    const [listA, , page] = await Promise.all([a, b, c, d]);
    expect(lists(w)).toBe(1);
    expect(listA.map((v) => v.account.address)).toContain(created.bounty);
    expect(page?.account.address).toBe(created.bounty);
  });

  it("a read is served for 20 seconds and read again after", async () => {
    const { w, gw, created } = await openWorld();
    await gw.listBounties();
    w.net.clearLog();
    await vi.advanceTimersByTimeAsync(REFRESH - 1_000);
    await gw.listBounties();
    await gw.getBounty(created.bounty);
    expect(lists(w)).toBe(0);
    await vi.advanceTimersByTimeAsync(1_001);
    await gw.listBounties();
    expect(lists(w)).toBe(1);
  });

  it("no refresh starts while a read runs: the timer's refresh waits for it", async () => {
    const { w, gw } = await openWorld();
    const off = gw.subscribeChanges(() => {});
    w.net.clearLog();
    const hold = w.net.hold(["getProgramAccounts"], 1);
    await vi.advanceTimersByTimeAsync(REFRESH);
    await hold.reached;
    expect(lists(w)).toBe(1);
    // Something starts the timer again while that read is unanswered (a second listener, the page shown
    // again); its period ends before the read does, and it adds no request.
    const second = gw.subscribeChanges(() => {});
    await vi.advanceTimersByTimeAsync(REFRESH + 1_000);
    expect(lists(w)).toBe(1);
    second();
    hold.release();
    await vi.advanceTimersByTimeAsync(0);
    off();
  });

  it("a screen's read while a refresh runs joins it", async () => {
    const { w, gw } = await openWorld();
    const off = gw.subscribeChanges(() => {});
    w.net.clearLog();
    const hold = w.net.hold(["getProgramAccounts"], 1);
    await vi.advanceTimersByTimeAsync(REFRESH);
    await hold.reached;
    const screen = gw.listBounties();
    hold.release();
    await screen;
    expect(lists(w)).toBe(1);
    off();
  });
});

describe("every 20 seconds while the page is visible", () => {
  it("reads every 20 seconds while something listens, and stops when nothing does", async () => {
    const { w, gw } = await openWorld();
    const off = gw.subscribeChanges(() => {});
    w.net.clearLog();
    await vi.advanceTimersByTimeAsync(REFRESH + 100);
    expect(lists(w)).toBe(1);
    await vi.advanceTimersByTimeAsync(REFRESH);
    expect(lists(w)).toBe(2);
    off();
    await vi.advanceTimersByTimeAsync(REFRESH * 3);
    expect(lists(w)).toBe(2);
  });

  it("nothing listens: no refresh by itself", async () => {
    const { w } = await openWorld();
    w.net.clearLog();
    await vi.advanceTimersByTimeAsync(REFRESH * 5);
    expect(w.net.total()).toBe(0);
  });

  it("no request while the page is hidden; it reads again when the page shows", async () => {
    const { w, gw } = await openWorld();
    setVisibility("hidden");
    const off = gw.subscribeChanges(() => {});
    w.net.clearLog();
    await vi.advanceTimersByTimeAsync(REFRESH * 5);
    expect(w.net.total()).toBe(0);
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(REFRESH + 100);
    expect(lists(w)).toBe(1);
    // Hidden again: no further read.
    setVisibility("hidden");
    await vi.advanceTimersByTimeAsync(REFRESH * 5);
    expect(lists(w)).toBe(1);
    off();
  });

  it("a change made by another actor is heard, and only for the bounty that changed", async () => {
    const { w, gw, created } = await openWorld();
    const other = await w.actor("solver");
    const other2 = w.gateway();
    const heard: { source: string; accounts: readonly string[] }[] = [];
    const off = gw.subscribeChanges((c) =>
      heard.push({ source: c.source, accounts: c.accounts ?? [] }),
    );
    await gw.listBounties();
    await other2.getBounty(created.bounty);
    await other2.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: other.signer });
    await vi.advanceTimersByTimeAsync(REFRESH + 100);
    expect(heard).toEqual([{ source: "poll", accounts: [created.bounty] }]);
    await vi.advanceTimersByTimeAsync(REFRESH);
    expect(heard).toHaveLength(1);
    off();
  });
});

describe("the pause after a rate limit", () => {
  /** The listing read of `gateway` now, whatever its age. */
  const force = (gw: unknown) =>
    (gw as { reads: { getListing(force: boolean): Promise<unknown> } }).reads.getListing(true);

  it("names its own time: no read starts before it", async () => {
    const { w, gw } = await openWorld();
    w.net.fail(
      ["getProgramAccounts"],
      () => new TransportReadError("rate-limited", "429", { retryAfterMs: 30_000 }),
      1,
    );
    await force(gw); // answered after the SDK's own retry
    w.net.clearLog();
    await vi.advanceTimersByTimeAsync(29_000);
    const error = await rejection(force(gw));
    expect(error).toBeInstanceOf(ChainError);
    expect((error as ChainError).detail).toMatchObject({ kind: "network", reason: "rate-limited" });
    expect(w.net.total()).toBe(0);
    // Reads that need the listing are refused too once it is stale; a screen keeps what it showed.
    await vi.advanceTimersByTimeAsync(2_000);
    await force(gw);
    expect(lists(w)).toBe(1);
  });

  it("names none: 10 seconds", async () => {
    const { w, gw } = await openWorld();
    w.net.fail(["getProgramAccounts"], () => new TransportReadError("rate-limited", "429"), 1);
    await force(gw);
    w.net.clearLog();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(await rejection(force(gw))).toBeInstanceOf(ChainError);
    expect(w.net.total()).toBe(0);
    await vi.advanceTimersByTimeAsync(1_100);
    await force(gw);
    expect(lists(w)).toBe(1);
  });

  it("the timer's refresh waits for the pause a node named, beyond 20 seconds", async () => {
    const { w, gw } = await openWorld();
    w.net.fail(
      ["getProgramAccounts"],
      () => new TransportReadError("rate-limited", "429", { retryAfterMs: 50_000 }),
      1,
    );
    await force(gw);
    const off = gw.subscribeChanges(() => {});
    w.net.clearLog();
    await vi.advanceTimersByTimeAsync(49_000);
    expect(lists(w)).toBe(0);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(lists(w)).toBe(1);
    off();
  });

  it("a read of one account is refused during the pause too", async () => {
    const { w, gw, created } = await openWorld();
    w.net.fail(
      ["getProgramAccounts"],
      () => new TransportReadError("rate-limited", "429", { retryAfterMs: 60_000 }),
      1,
    );
    await force(gw);
    // A bounty that is not in the listing needs its own read.
    await vi.advanceTimersByTimeAsync(REFRESH + 1);
    w.net.clearLog();
    const error = await rejection(gw.getBounty(created.bounty));
    expect(error).toBeInstanceOf(ChainError);
    expect(w.net.total()).toBe(0);
  });
});

describe("a failing read", () => {
  it("is not repeated in a tight loop: the next try is 20 seconds after the last began", async () => {
    const { w, gw } = await openWorld();
    const off = gw.subscribeChanges(() => {});
    w.net.fail(["getProgramAccounts"], () => new TransportReadError("refused", "nope"));
    w.net.clearLog();
    await vi.advanceTimersByTimeAsync(REFRESH + 100);
    expect(lists(w)).toBe(1);
    await vi.advanceTimersByTimeAsync(REFRESH - 1_000);
    expect(lists(w)).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(lists(w)).toBe(2);
    await vi.advanceTimersByTimeAsync(REFRESH * 5);
    expect(lists(w)).toBe(7);
    off();
  });

  it("keeps what the screen had: the failed refresh is an error to the caller, the earlier list is served again after it heals", async () => {
    const { w, gw, created } = await openWorld();
    const before = await gw.listBounties();
    expect(before.map((v) => v.account.address)).toEqual([created.bounty]);
    await vi.advanceTimersByTimeAsync(REFRESH + 1);
    w.net.fail(["getProgramAccounts"], () => new TransportReadError("refused", "nope"));
    const error = await rejection(gw.listBounties());
    expect(error).toBeInstanceOf(ChainError);
    expect((error as ChainError).detail.kind).toBe("network");
    w.net.healAll();
    expect((await gw.listBounties()).map((v) => v.account.address)).toEqual([created.bounty]);
  });
});

describe("after an action of this tab", () => {
  it("an older answer never replaces the newer state", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const solver = await w.actor("solver");
    const gw = w.gateway();
    const created = await gw.createBounty(createInput(), { signer: creator.signer });
    await gw.listBounties();
    const stale = await w.net.capture([created.bounty], w.slot());
    w.advance(2);
    await gw.getBounty(created.bounty);
    await gw.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: solver.signer });
    expect((await gw.getBounty(created.bounty))?.status.commits).toBe(1);
    await vi.advanceTimersByTimeAsync(REFRESH + 1);
    w.net.serveStale(stale);
    // The node behind answers the state before the commit, at a lower slot.
    const lists1 = await gw.listBounties().then(
      (value) => ({ value }) as const,
      (error: unknown) => ({ error }) as const,
    );
    if ("value" in lists1) {
      expect(lists1.value.find((v) => v.account.address === created.bounty)?.status.commits).toBe(
        1,
      );
    } else {
      expect(lists1.error).toBeInstanceOf(ChainError);
    }
    const page = await gw.getBounty(created.bounty).then(
      (value) => ({ value }) as const,
      (error: unknown) => ({ error }) as const,
    );
    if ("value" in page) expect(page.value?.status.commits).toBe(1);
    else expect(page.error).toBeInstanceOf(ChainError);
    w.net.serveStale(null);
    expect((await gw.getBounty(created.bounty))?.status.commits).toBe(1);
  });

  it("a new bounty does not vanish from the list when the node answers from before it", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const gw = w.gateway();
    expect(await gw.listBounties()).toEqual([]);
    const stale = await w.net.capture([], w.slot());
    w.advance(2);
    const created = await gw.createBounty(createInput(), { signer: creator.signer });
    w.net.serveStale(stale);
    for (let i = 0; i < 3; i++) {
      const listed = await gw.listBounties().then(
        (l) => l,
        (e: unknown) => e,
      );
      if (Array.isArray(listed))
        expect(listed.map((v) => v.account.address)).toContain(created.bounty);
      else expect(listed).toBeInstanceOf(ChainError);
      await vi.advanceTimersByTimeAsync(REFRESH + 1);
    }
    w.net.serveStale(null);
    expect((await gw.listBounties()).map((v) => v.account.address)).toContain(created.bounty);
  });

  it("the list is read again at once after an action of this tab ends", async () => {
    const { w, gw, created } = await openWorld();
    const solver = await w.actor("solver");
    await gw.listBounties();
    await gw.getBounty(created.bounty);
    await gw.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: solver.signer });
    w.net.clearLog();
    const listed = await gw.listBounties();
    expect(lists(w)).toBe(1);
    expect(listed.find((v) => v.account.address === created.bounty)?.status.commits).toBe(1);
  });
});
