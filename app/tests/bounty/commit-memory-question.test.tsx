/**
 * A commit when the browser would keep the solution in this page's memory only
 * (spec 8 "Warnings"): the app asks before anything is signed, or, on the
 * simulation, before the action runs. Cancelling signs, stores and sends nothing,
 * and a later commit works; confirming commits once; the message afterwards says
 * "page's memory" and not that the solution is stored in the browser. With
 * working storage nobody is asked. Both the case of storage that refuses and of
 * storage so full that a small value fits and an entry does not. Through the
 * bounty page on the simulation; the repeat-commit warning is answered first.
 * Changing the account, or leaving the page, while the question is open sends
 * nothing.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainEvent } from "../../src/chain/events.ts";
import {
  createBrowserSolutionStore,
  type Signer,
  type SolutionStore,
} from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { solved } from "../helpers/boards.ts";
import { CappedStorage } from "../helpers/cappedStorage.ts";
import { createSol, type Puzzle, type Sim } from "../helpers/sim.ts";

// Whole-screen tests load route and screen chunks and run a simulation with a clock; on a busy
// machine they take longer than the default limit.
vi.setConfig({ testTimeout: 30_000 });

const hold = vi.hoisted(() => ({ gateway: null as unknown, signer: null as unknown }));

vi.mock("../../src/features/wallet/gateway.ts", () => ({
  getNetwork: () => "simulation",
  subscribeNetwork: () => () => {},
  loadGateway: () => Promise.resolve(hold.gateway),
  whenGatewayLoaded: (cb: (g: unknown) => void) => cb(hold.gateway),
  useGatewayState: () => ({ gateway: hold.gateway, error: null }),
  useGateway: () => hold.gateway,
  useGatewayIfLoaded: () => hold.gateway,
  warmGateway: Object.assign(() => Promise.resolve(), { prefetch: "intent-and-idle" }),
}));
vi.mock("../../src/features/wallet/signer.ts", () => ({
  useSigner: () => hold.signer,
  chooseDemoKey: () => Promise.resolve(hold.signer),
}));
vi.mock("../../src/sudoku/engine-client.ts", () => ({
  EngineCancelledError: class extends Error {},
  getSudokuEngine: () => ({ prewarm: async () => {}, solve: async () => ({ status: "gave-up" }) }),
}));

const { BountyScreen } = await import("../../src/features/bounty/BountyScreen.tsx");

const FIRST = solved(2, 3);
const SECOND = solved(2, 4);
const text = (cells: Uint8Array) => [...cells].join("");

let storage: CappedStorage;
let store: SolutionStore;
let gw: SimulatedGateway;
let events: ChainEvent[];
let solver: Signer;
let creator: Signer;

beforeEach(async () => {
  storage = new CappedStorage();
  vi.stubGlobal("localStorage", storage);
  store = createBrowserSolutionStore({ namespace: "memory-question" });
  gw = await createSimulatedGateway({ persist: false, bots: false, solutionStore: store });
  gw.simulation.setSpeed(64);
  events = [];
  gw.subscribe((e) => events.push(e));
  creator = (await gw.simulation.addDemoSigner()) as Signer;
  solver = (await gw.simulation.addDemoSigner()) as Signer;
  hold.gateway = gw;
  hold.signer = solver;
});
afterEach(() => {
  cleanup();
  gw.dispose();
  vi.unstubAllGlobals();
});

const STORAGES = {
  "refuses every write": () => {
    storage.refuseWrites = true;
  },
  "is so full that a small value fits and an entry does not": () => {
    storage.fillUpTo(60);
    // The small value fits; an entry (a solution, commitment and bounty address) does not.
    storage.setItem("a", "bcdefghij");
    storage.removeItem("a");
    expect(() => storage.setItem("entry", "x".repeat(400))).toThrow();
  },
} as const;

async function open() {
  const p: Puzzle = { box: 2, givens: new Uint8Array(16), solution: FIRST };
  const made = await createSol({ gw } as unknown as Sim, creator, p, { winners: 2, id: 8n });
  const view = await gw.getBounty(made.bounty);
  if (!view) throw new Error("no bounty");
  // Only what the commit does is counted from here.
  events.length = 0;
  return { made, view };
}

/** Lets everything that is already waiting run, with no real pause: a few turns of the event loop. */
const flush = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
};
const built = () => events.filter((e) => e.type === "tx.built").length;
const question = () => document.querySelector<HTMLElement>("[data-warning=commit-memory-only]");
const repeat = () => document.querySelector<HTMLElement>("[data-repeat-commit-warning]");
const commitButton = () => screen.getByRole("button", { name: /^Commit (solution|again)$/ });

async function typeBoard(cells: Uint8Array) {
  await waitFor(() => expect(screen.queryByRole("grid")).not.toBeNull());
  await act(async () => {
    fireEvent.paste(screen.getByRole("grid"), { clipboardData: { getData: () => text(cells) } });
  });
  await waitFor(() => expect(document.body.textContent).toContain("Pasted a 4×4 solution"));
}
const pressCommit = async () => {
  await act(async () => {
    fireEvent.click(commitButton());
  });
};
const click = async (selector: string) => {
  await act(async () => {
    fireEvent.click(document.querySelector(selector) as HTMLElement);
  });
};
const commitsOnChain = async (bounty: Parameters<typeof gw.getBountyStatus>[0]) =>
  (await gw.getBountyStatus(bounty))?.commits;
const entries = (bounty: Parameters<typeof store.entries>[0]) =>
  store.entries(bounty, solver.address);

describe.each(Object.entries(STORAGES))("storage that %s", (_name, setUp) => {
  it("asks before anything runs, and says what is at stake", async () => {
    const { made, view } = await open();
    setUp();
    render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    await pressCommit();
    await waitFor(() => expect(question()).not.toBeNull());
    expect(question()?.textContent).toMatch(/memory/i);
    expect(question()?.textContent).toMatch(/lost/i);
    expect(built()).toBe(0);
    expect(await commitsOnChain(made.bounty)).toBe(0);
    expect(await entries(made.bounty)).toEqual([]);
  });

  it("cancelling signs, stores and sends nothing, and a later commit works", async () => {
    const { made, view } = await open();
    setUp();
    render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    await pressCommit();
    await waitFor(() => expect(question()).not.toBeNull());
    await click("[data-cancel-memory-only]");
    await waitFor(() => expect(question()).toBeNull());
    await flush();
    expect(built()).toBe(0);
    expect(await commitsOnChain(made.bounty)).toBe(0);
    expect(await entries(made.bounty)).toEqual([]);
    expect(document.querySelector("[data-committed]")).toBeNull();
    // Nothing shows as failed: the person chose not to.
    expect(document.querySelector("[data-error]")).toBeNull();
    // A later commit works: the question comes again, and confirming commits.
    await pressCommit();
    await waitFor(() => expect(question()).not.toBeNull());
    await click("[data-confirm-memory-only]");
    await waitFor(() => expect(document.querySelector("[data-committed]")).not.toBeNull());
    expect(await commitsOnChain(made.bounty)).toBe(1);
  });

  it("confirming commits once, and the message says page's memory and not that it is stored in the browser", async () => {
    const { made, view } = await open();
    setUp();
    render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    await pressCommit();
    await waitFor(() => expect(question()).not.toBeNull());
    await click("[data-confirm-memory-only]");
    await waitFor(() => expect(document.querySelector("[data-committed]")).not.toBeNull());
    expect(await commitsOnChain(made.bounty)).toBe(1);
    const commits = events.filter(
      (e) => e.type === "operation.started" && e.operation.kind === "commit",
    );
    expect(commits).toHaveLength(1);
    const said = document.querySelector("[data-committed]")?.textContent ?? "";
    expect(said).toMatch(/page's memory/i);
    expect(said).not.toMatch(/stored (only )?in this browser/i);
    expect(question()).toBeNull();
    // Still true on the next read of the page: no "stored in this browser" either.
    expect(document.body.textContent).not.toMatch(/Your solution is stored only in this browser/i);
  });

  it("the repeat-commit warning and this question are both answered before anything is signed", async () => {
    const { made, view } = await open();
    // A first commit, while storage works.
    render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    await pressCommit();
    await waitFor(() => expect(document.querySelector("[data-committed]")).not.toBeNull());
    await waitFor(() => expect(document.querySelector("[data-commit-again]")).not.toBeNull());
    const before = built();
    setUp();
    await typeBoard(SECOND);
    await pressCommit();
    await waitFor(() => expect(repeat()).not.toBeNull());
    expect(built()).toBe(before);
    await click("[data-confirm-repeat-commit]");
    await waitFor(() => expect(question()).not.toBeNull());
    expect(repeat()).toBeNull();
    // Still nothing signed or sent: the second question is open.
    expect(built()).toBe(before);
    expect(await commitsOnChain(made.bounty)).toBe(1);
    await click("[data-confirm-memory-only]");
    await waitFor(() => expect(built()).toBeGreaterThan(before));
    await waitFor(async () => expect(await commitsOnChain(made.bounty)).toBe(2));
  });

  it("a repeat of the same solution says page's memory only, too, and sends nothing", async () => {
    const { made, view } = await open();
    render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    await pressCommit();
    await waitFor(() => expect(document.querySelector("[data-committed]")).not.toBeNull());
    await waitFor(() => expect(document.querySelector("[data-commit-again]")).not.toBeNull());
    const before = built();
    await store.delete(made.bounty, solver.address);
    setUp();
    await typeBoard(FIRST);
    await pressCommit();
    // An identical repeat stores the solution as for a commit (spec 8), so the question applies.
    await waitFor(() => expect(question()).not.toBeNull());
    expect(built()).toBe(before);
    await click("[data-confirm-memory-only]");
    await waitFor(() => expect(document.querySelector("[data-already-committed]")).not.toBeNull());
    const said = document.querySelector("[data-already-committed]")?.textContent ?? "";
    expect(said).toMatch(/page's memory/i);
    expect(said).not.toMatch(/stored in this browser/i);
    expect(built()).toBe(before);
    expect(await commitsOnChain(made.bounty)).toBe(1);
  });

  it("cancelling at the second of the two questions sends nothing either", async () => {
    const { made, view } = await open();
    render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    await pressCommit();
    await waitFor(() => expect(document.querySelector("[data-committed]")).not.toBeNull());
    await waitFor(() => expect(document.querySelector("[data-commit-again]")).not.toBeNull());
    const before = built();
    setUp();
    await typeBoard(SECOND);
    await pressCommit();
    await waitFor(() => expect(repeat()).not.toBeNull());
    await click("[data-confirm-repeat-commit]");
    await waitFor(() => expect(question()).not.toBeNull());
    await click("[data-cancel-memory-only]");
    await flush();
    expect(built()).toBe(before);
    expect(await commitsOnChain(made.bounty)).toBe(1);
  });

  it("changing the account while the question is open closes it and sends nothing", async () => {
    const { made, view } = await open();
    setUp();
    const shown = render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    await pressCommit();
    await waitFor(() => expect(question()).not.toBeNull());
    hold.signer = (await gw.simulation.addDemoSigner()) as Signer;
    await act(async () => {
      shown.rerender(<BountyScreen view={view} />);
    });
    await waitFor(() => expect(question()).toBeNull());
    await flush();
    expect(built()).toBe(0);
    expect(await commitsOnChain(made.bounty)).toBe(0);
    expect(await entries(made.bounty)).toEqual([]);
  });

  it("leaving the page while the question is open sends nothing", async () => {
    const { made, view } = await open();
    setUp();
    const shown = render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    await pressCommit();
    await waitFor(() => expect(question()).not.toBeNull());
    shown.unmount();
    await flush();
    expect(built()).toBe(0);
    expect(await commitsOnChain(made.bounty)).toBe(0);
    expect(await entries(made.bounty)).toEqual([]);
  });
});

describe("working storage", () => {
  it("nobody is asked: the commit goes out at once, and the message says it is stored in this browser", async () => {
    const { made, view } = await open();
    render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    await pressCommit();
    await waitFor(() => expect(document.querySelector("[data-committed]")).not.toBeNull());
    expect(question()).toBeNull();
    expect(await commitsOnChain(made.bounty)).toBe(1);
    const said = document.querySelector("[data-committed]")?.textContent ?? "";
    expect(said).toMatch(/stored .*in this browser/i);
    expect(said).not.toMatch(/page's memory/i);
    expect(await entries(made.bounty)).toHaveLength(1);
  });
});
