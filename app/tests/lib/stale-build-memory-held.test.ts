/**
 * No reload by itself once this page has kept a solution, or the record of a
 * create, in its memory only (spec 8 "After a deploy"): a reload would lose it, a
 * missed reveal or a second deposit. The mark is set by the real actions and read
 * by the real listener; it stays for the rest of the page's life, also after the
 * action ended and the screen is gone. A reload still happens when storage works,
 * after a commit cancelled at the question, and when only something else fell
 * back to memory. The mark is module state, so every test loads fresh copies of
 * the modules and nothing leaks from one test into another.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestStorage } from "../helpers/adapter/world.ts";
import { setupAdapterEnv } from "../helpers/adapter/world.ts";
import { CappedStorage } from "../helpers/cappedStorage.ts";

setupAdapterEnv();

const LOOSE = Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const SOL_A = Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1]);

let reload: ReturnType<typeof vi.fn>;
let uninstall: () => void = () => {};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-30T10:00:00Z"));
  sessionStorage.clear();
  reload = vi.fn();
  Object.defineProperty(window.location, "reload", { configurable: true, value: reload });
});
afterEach(() => {
  uninstall();
  uninstall = () => {};
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Fresh copies of every module that holds the mark, and the real listener installed from them. */
async function fresh() {
  vi.resetModules();
  const stale = await import("../../src/lib/staleBuild.ts");
  const held = await import("../../src/lib/memoryHeld.ts");
  uninstall = stale.installStaleBuildReload();
  return { held };
}
function fire(): Event {
  const event = new Event("vite:preloadError", { cancelable: true });
  window.dispatchEvent(event);
  return event;
}
const noReload = (event: Event) => {
  expect(reload).not.toHaveBeenCalled();
  expect(event.defaultPrevented).toBe(false);
  expect(sessionStorage.getItem("sb:stale-reload-at")).toBeNull();
};

const STORAGES = {
  "refuses everything": (s: CappedStorage) => {
    s.refuseWrites = true;
  },
  "is too full for an entry": (s: CappedStorage) => {
    s.fillUpTo(60);
    s.setItem("a", "bcdefghij");
    s.removeItem("a");
  },
} as const;

// ---------------------------------------------------------------- the simulation

async function simulation(storage: CappedStorage) {
  vi.stubGlobal("localStorage", storage);
  const chain = await import("../../src/chain/index.ts");
  const sim = await import("../../src/chain/simulated/simulated-gateway.ts");
  const store = chain.createBrowserSolutionStore({ namespace: "memory-held" });
  const gw = await sim.createSimulatedGateway({
    persist: false,
    bots: false,
    solutionStore: store,
  });
  gw.simulation.setSpeed(16);
  const creator =
    (await gw.simulation.addDemoSigner()) as import("../../src/chain/index.ts").Signer;
  const solver = (await gw.simulation.addDemoSigner()) as import("../../src/chain/index.ts").Signer;
  const made = await gw.createBounty(
    {
      boxSide: 2,
      givens: LOOSE,
      prize: { asset: "SOL", perWinner: 1_000_000_000n },
      winners: 2,
      schedule: { commitFor: 100, revealFor: 3_600 },
    },
    { signer: creator },
  );
  return { gw, solver, bounty: made.bounty };
}

describe.each(Object.entries(STORAGES))("on the simulation, storage that %s", (_n, setUp) => {
  it("a commit whose solution stayed in memory stops the reload, after the action ended", async () => {
    const { held } = await fresh();
    const storage = new CappedStorage();
    const s = await simulation(storage);
    setUp(storage);
    expect(held.memoryHeld()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    const result = await s.gw.commit(
      { bounty: s.bounty, solution: SOL_A, replaces: null },
      { signer: s.solver, onStorage: async () => {} },
    );
    expect(result.storage).toBe("memory");
    noReload(fire());
    // For the rest of the page's life.
    vi.setSystemTime(Date.now() + 3_600_000);
    noReload(fire());
    s.gw.dispose();
  });

  it("also when the commit is not known to have landed", async () => {
    const { held } = await fresh();
    const storage = new CappedStorage();
    const s = await simulation(storage);
    setUp(storage);
    s.gw.simulation.setFaults({ dropRate: 1 });
    const controller = new AbortController();
    s.gw.subscribe((e) => {
      if (e.type === "tx.sent" || e.type === "tx.built") controller.abort();
    });
    await s.gw
      .commit(
        { bounty: s.bounty, solution: SOL_A, replaces: null },
        { signer: s.solver, signal: controller.signal },
      )
      .catch(() => {});
    expect(held.memoryHeld()).toBe(true);
    noReload(fire());
    s.gw.dispose();
  });
});

// ---------------------------------------------------------------- the devnet adapter

async function adapter(storage: CappedStorage) {
  const world = await import("../helpers/adapter/world.ts");
  const w = await world.adapterWorld({ storage: storage as unknown as TestStorage });
  const gw = w.gateway();
  const [creator, a] = await Promise.all([w.actor("creator"), w.actor("A")]);
  const created = await gw.createBounty(world.createInput({ givens: LOOSE, winners: 2 }), {
    signer: creator.signer,
  });
  return { world, w, gw, creator, a, bounty: created.bounty };
}

describe.each(Object.entries(STORAGES))("on the devnet adapter, storage that %s", (_n, setUp) => {
  it("a commit whose solution stayed in memory stops the reload, after the action ended", async () => {
    const { held } = await fresh();
    const storage = new CappedStorage();
    const s = await adapter(storage);
    setUp(storage);
    expect(held.memoryHeld()).toBe(false);
    const result = await s.gw.commit(
      { bounty: s.bounty, solution: SOL_A, replaces: null },
      { signer: s.a.signer },
    );
    expect(result.storage).toBe("memory");
    noReload(fire());
    vi.setSystemTime(Date.now() + 3_600_000);
    noReload(fire());
    s.w.dispose();
  });

  it("also when the commit failed after the solution was stored", async () => {
    const { held } = await fresh();
    const storage = new CappedStorage();
    const s = await adapter(storage);
    setUp(storage);
    // The wallet refuses to sign: the commit fails, after the solution was put aside.
    s.a.refuse(true);
    await s.gw
      .commit({ bounty: s.bounty, solution: SOL_A, replaces: null }, { signer: s.a.signer })
      .then(
        () => {
          throw new Error("expected a failure");
        },
        () => {},
      );
    expect(held.memoryHeld()).toBe(true);
    noReload(fire());
    s.w.dispose();
  });

  it("also when the outcome is unknown", async () => {
    const { held } = await fresh();
    const storage = new CappedStorage();
    const s = await adapter(storage);
    setUp(storage);
    s.w.net.dropSendsWhen(() => true);
    await s.world.abortAfterSend(s.gw, (signal) =>
      s.gw.commit(
        { bounty: s.bounty, solution: SOL_A, replaces: null },
        { signer: s.a.signer, signal },
      ),
    );
    expect(held.memoryHeld()).toBe(true);
    noReload(fire());
    s.w.dispose();
  });

  it("a create whose record stayed in memory stops the reload, after the action ended", async () => {
    const { held } = await fresh();
    const storage = new CappedStorage();
    const world = await import("../helpers/adapter/world.ts");
    const w = await world.adapterWorld({ storage: storage as unknown as TestStorage });
    const gw = w.gateway();
    const creator = await w.actor("creator");
    setUp(storage);
    expect(held.memoryHeld()).toBe(false);
    await gw.createBounty(world.createInput(), { signer: creator.signer });
    expect(held.memoryHeld()).toBe(true);
    noReload(fire());
    vi.setSystemTime(Date.now() + 3_600_000);
    noReload(fire());
    w.dispose();
  });
});

// ---------------------------------------------------------------- where the reload still happens

describe("a reload still happens", () => {
  it("when storage works: simulation commit, devnet commit and devnet create", async () => {
    const { held } = await fresh();
    const storage = new CappedStorage();
    const sim = await simulation(storage);
    await sim.gw.commit(
      { bounty: sim.bounty, solution: SOL_A, replaces: null },
      { signer: sim.solver, onStorage: async () => {} },
    );
    sim.gw.dispose();
    const dev = await adapter(new CappedStorage());
    const result = await dev.gw.commit(
      { bounty: dev.bounty, solution: SOL_A, replaces: null },
      { signer: dev.a.signer },
    );
    expect(result.storage).toBe("local-storage");
    dev.w.dispose();
    expect(held.memoryHeld()).toBe(false);
    const event = fire();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("after a commit cancelled at the question, on the simulation and on the adapter", async () => {
    const { held } = await fresh();
    const storage = new CappedStorage();
    const sim = await simulation(storage);
    storage.refuseWrites = true;
    await sim.gw
      .commit(
        { bounty: sim.bounty, solution: SOL_A, replaces: null },
        {
          signer: sim.solver,
          onStorage: async () => {
            throw new Error("no");
          },
        },
      )
      .catch(() => {});
    sim.gw.dispose();
    const adapterStorage = new CappedStorage();
    const dev = await adapter(adapterStorage);
    adapterStorage.refuseWrites = true;
    await dev.gw
      .commit(
        { bounty: dev.bounty, solution: SOL_A, replaces: null },
        {
          signer: dev.a.signer,
          onStorage: async () => {
            throw new Error("no");
          },
        },
      )
      .catch(() => {});
    dev.w.dispose();
    expect(held.memoryHeld()).toBe(false);
    fire();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("when only something else fell back to memory: the record of a Submission seen, which the browser refuses", async () => {
    const { held } = await fresh();
    const storage = new CappedStorage();
    const dev = await adapter(storage);
    // A commit while storage works: its solution is stored, and the Submission is recorded.
    const first = await dev.gw.commit(
      { bounty: dev.bounty, solution: SOL_A, replaces: null },
      { signer: dev.a.signer },
    );
    expect(first.storage).toBe("local-storage");
    storage.refuseWrites = true;
    // Reading the solver's status records what was seen; that write now falls back to memory.
    const status = await dev.gw.getSolverStatus(dev.bounty, dev.a.address);
    expect(status?.submission).not.toBeNull();
    dev.w.dispose();
    // That record is not a solution or a create's record: a reload loses nothing it needs.
    expect(held.memoryHeld()).toBe(false);
    fire();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
