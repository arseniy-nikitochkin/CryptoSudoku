/**
 * The guard on committing again (spec 8 "Solver mode"), through the bounty
 * page: the same commitment sends nothing and stores the solution; another
 * one asks first, and cancelling sends nothing; a confirmed one takes the next
 * sequence number; and no second commit goes while one is pending, however
 * the page was reopened. A Submission left from an earlier bounty counts as
 * none (gateway level).
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Signer } from "../../src/chain/index.ts";
import { toHex } from "../../src/chain/index.ts";
import { solved } from "../helpers/boards.ts";
import { boot, createSol, type Puzzle, type Sim } from "../helpers/sim.ts";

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
  getSudokuEngine: () => ({
    prewarm: async () => {},
    solve: async () => ({ status: "gave-up" }),
  }),
}));

const { BountyScreen } = await import("../../src/features/bounty/BountyScreen.tsx");

let sim: Sim;
let solver: Signer;
beforeEach(async () => {
  sim = await boot();
});
afterEach(() => {
  cleanup();
  sim.gw.dispose();
});

const FIRST = solved(2, 3);
const SECOND = solved(2, 4);
const text = (cells: Uint8Array) => [...cells].join("");
const built = () => sim.events.filter((e) => e.type === "tx.built").length;
const grid = () => screen.getByRole("grid");

async function open() {
  const creator = await sim.signer();
  solver = await sim.signer();
  hold.gateway = sim.gw;
  hold.signer = solver;
  // No givens: any solved board is a solution.
  const p: Puzzle = { box: 2, givens: new Uint8Array(16), solution: FIRST };
  const made = await createSol(sim, creator, p, { winners: 2, id: 5n });
  const view = await sim.gw.getBounty(made.bounty);
  if (!view) throw new Error("no bounty");
  return { creator, made, view, p };
}

async function typeBoard(cells: Uint8Array) {
  await act(async () => {
    fireEvent.paste(grid(), { clipboardData: { getData: () => text(cells) } });
  });
  await waitFor(() => expect(document.body.textContent).toContain("Pasted a 4×4 solution"));
}
const commitButton = () => screen.getByRole("button", { name: /^Commit (solution|again)$/ });
async function pressCommit() {
  await act(async () => {
    fireEvent.click(commitButton());
  });
}
async function firstCommit() {
  await waitFor(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
  await typeBoard(FIRST);
  await pressCommit();
  await waitFor(() => expect(document.querySelector("[data-next=wait]")).not.toBeNull());
  await waitFor(() => expect(document.querySelector("[data-commit-again]")).not.toBeNull());
}

describe("an identical repeat commit on the same bounty instance", () => {
  it("sends no transaction, says it is already committed, and stores the solution", async () => {
    const { made, view } = await open();
    render(<BountyScreen view={view} />);
    await firstCommit();
    const sent = built();
    expect(sent).toBeGreaterThan(0);
    // Another browser lost its copy: the repeat stores it again, without a transaction.
    await sim.store.delete(made.bounty, solver.address);
    expect(await sim.store.entries(made.bounty, solver.address)).toEqual([]);
    await typeBoard(FIRST);
    await pressCommit();
    await waitFor(() => expect(document.querySelector("[data-already-committed]")).not.toBeNull());
    expect(document.querySelector("[data-already-committed]")?.textContent).toContain(
      "already committed, as number 0",
    );
    expect(document.querySelector("[data-repeat-commit-warning]")).toBeNull();
    expect(built()).toBe(sent);
    expect((await sim.gw.getBountyStatus(made.bounty))?.commits).toBe(1);
    const entries = await sim.store.entries(made.bounty, solver.address);
    expect(entries).toHaveLength(1);
    expect([...(entries[0]?.solution ?? [])]).toEqual([...FIRST]);
  });
});

describe("a different commitment", () => {
  it("shows the warning before anything is sent, and cancelling sends nothing", async () => {
    const { made, view } = await open();
    render(<BountyScreen view={view} />);
    await firstCommit();
    const sent = built();
    await typeBoard(SECOND);
    await pressCommit();
    await waitFor(() =>
      expect(document.querySelector("[data-repeat-commit-warning]")).not.toBeNull(),
    );
    const warning = document.querySelector("[data-repeat-commit-warning]")?.textContent ?? "";
    expect(warning).toMatch(/replaces the earlier commitment and takes the next sequence number/);
    expect(warning).toMatch(/behind every commit made since/);
    // Nothing was sent to show it, and the commit button waits for the answer.
    expect(built()).toBe(sent);
    await act(async () => {
      fireEvent.click(document.querySelector("[data-cancel-repeat-commit]") as HTMLElement);
    });
    expect(document.querySelector("[data-repeat-commit-warning]")).toBeNull();
    await new Promise((r) => setTimeout(r, 100));
    expect(built()).toBe(sent);
    const status = await sim.gw.getBountyStatus(made.bounty);
    expect(status?.commits).toBe(1);
    expect(await sim.store.entries(made.bounty, solver.address)).toHaveLength(1);
  });

  it("confirming sends it, and it takes the next sequence number, behind every commit since", async () => {
    const { creator, made, view } = await open();
    render(<BountyScreen view={view} />);
    await firstCommit();
    // Another solver commits after: the replacement goes behind them.
    const other = await sim.signer();
    await sim.gw.commit({ bounty: made.bounty, solution: FIRST }, { signer: other });
    expect(creator.address).not.toBe(other.address);
    await typeBoard(SECOND);
    await pressCommit();
    await waitFor(() =>
      expect(document.querySelector("[data-repeat-commit-warning]")).not.toBeNull(),
    );
    const sent = built();
    await act(async () => {
      fireEvent.click(document.querySelector("[data-confirm-repeat-commit]") as HTMLElement);
    });
    await waitFor(() => expect(built()).toBeGreaterThan(sent));
    await waitFor(() => expect(document.body.textContent).toContain("Committed as number 2"));
    const status = await sim.gw.getSolverStatus(made.bounty, solver.address);
    expect(status?.seq).toBe(2);
    // The earlier solution's entry is still kept beside the new one.
    const entries = await sim.store.entries(made.bounty, solver.address);
    expect(entries).toHaveLength(2);
    expect(entries.some((e) => toHex(e.solution) === toHex(SECOND))).toBe(true);
  });
});

describe("no second commit while one is pending", () => {
  /** Every send is dropped: the first commit stays pending until its blockhash expires. */
  function dropEverything() {
    sim.gw.simulation.setFaults({ dropRate: 1 });
  }

  it("after the page is opened again, a commit is refused with commit-pending and sends nothing", async () => {
    const { made, view } = await open();
    dropEverything();
    const first = render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    await typeBoard(FIRST);
    await pressCommit();
    await waitFor(() => expect(built()).toBe(1));
    // The page is closed and opened again while the first commit has not been confirmed.
    first.unmount();
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    await typeBoard(FIRST);
    await pressCommit();
    await waitFor(() =>
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        "still pending, in this tab or another one",
      ),
    );
    expect(built()).toBe(1);
    expect((await sim.gw.getBountyStatus(made.bounty))?.commits).toBe(0);
    sim.gw.simulation.setFaults({ dropRate: 0 });
  });
});

describe("a Submission left from an earlier bounty counts as none (gateway)", () => {
  it("the same solution on a re-created bounty is sent, with a new transaction", async () => {
    const { creator, made, p } = await open();
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator });
    const again = await createSol(sim, creator, p, { winners: 2, id: 5n });
    // The same address: the Submission of the earlier instance is still there, and is not this one's.
    expect(again.bounty).toBe(made.bounty);
    expect((await sim.gw.getSolverStatus(again.bounty, solver.address))?.submission?.state).toBe(1);
    const from = sim.events.length;
    const result = await sim.gw.commit(
      { bounty: again.bounty, solution: p.solution },
      { signer: solver },
    );
    expect(result.alreadyCommitted).toBe(false);
    expect(result.signatures.length).toBeGreaterThan(0);
    expect(sim.events.slice(from).some((e) => e.type === "tx.built")).toBe(true);
  });
});

describe("the repeat-commit warning is a dialog (spec 8)", () => {
  it("takes focus when it opens, and Escape cancels it and sends nothing", async () => {
    const { made, view } = await open();
    render(<BountyScreen view={view} />);
    await firstCommit();
    const sent = built();
    await typeBoard(SECOND);
    await pressCommit();
    await waitFor(() =>
      expect(document.querySelector("[data-repeat-commit-warning]")).not.toBeNull(),
    );
    const dialog = document.querySelector("[data-repeat-commit-warning]") as HTMLElement;
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? dialog, { key: "Escape" });
    });
    expect(document.querySelector("[data-repeat-commit-warning]")).toBeNull();
    await new Promise((r) => setTimeout(r, 100));
    expect(built()).toBe(sent);
    expect((await sim.gw.getBountyStatus(made.bounty))?.commits).toBe(1);
  });
});

describe("a failed commit always shows its error", () => {
  it("CommitClosed after the replacement was confirmed, though the page has moved on", async () => {
    const { made, view } = await open();
    const real = sim.gw;
    // The commit window closes between the confirmation and the send.
    render(<BountyScreen view={view} />);
    await firstCommit();
    hold.gateway = new Proxy(real, {
      get(target, prop) {
        if (prop === "commit")
          return async (...args: Parameters<typeof real.commit>) => {
            await real.simulation.jumpTo(made.bounty, "commit-deadline");
            return real.commit(...args);
          };
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await typeBoard(SECOND);
    await pressCommit();
    await waitFor(() =>
      expect(document.querySelector("[data-repeat-commit-warning]")).not.toBeNull(),
    );
    await act(async () => {
      fireEvent.click(document.querySelector("[data-confirm-repeat-commit]") as HTMLElement);
    });
    await waitFor(() =>
      expect(
        sim.events.some(
          (e) => e.type === "operation.finished" && e.kind === "commit" && e.outcome === "failed",
        ),
      ).toBe(true),
    );
    // Let the page settle on the new phase: the error must still be on screen.
    await new Promise((r) => setTimeout(r, 600));
    await waitFor(() =>
      expect(
        [...document.querySelectorAll('[role="alert"]')].some((e) =>
          (e.textContent ?? "").includes("CommitClosed"),
        ),
      ).toBe(true),
    );
  });
});
