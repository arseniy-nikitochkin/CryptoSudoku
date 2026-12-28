/**
 * The bounty page when reveal is next and this browser holds no stored
 * solution (spec 7.2 "Solution storage", 14.1: the commitment has no salt, so
 * the committed solution can be typed again; 8 solver mode): the page tells
 * the solver to enter it, checks the board, and reveals with it.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Signer } from "../../src/chain/index.ts";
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

const text = (cells: Uint8Array) => [...cells].join("");

async function committedWithNothingStored() {
  const creator = await sim.signer();
  solver = await sim.signer();
  hold.gateway = sim.gw;
  hold.signer = solver;
  // No givens: any valid board is a solution; the solver commits one and this browser forgets it.
  const solution = solved(2, 3);
  const p: Puzzle = { box: 2, givens: new Uint8Array(16), solution };
  const made = await createSol(sim, creator, p);
  await sim.gw.commit({ bounty: made.bounty, solution }, { signer: solver });
  await sim.store.delete(made.bounty, solver.address);
  await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
  await sim.gw.simulation.advanceClock(20);
  const view = await sim.gw.getBounty(made.bounty);
  if (!view) throw new Error("no bounty");
  return { made, solution, view };
}

const grid = () => screen.getByRole("grid");
const revealButton = () => screen.getByRole("button", { name: /Reveal/ });

describe("reveal next, nothing stored", () => {
  it("lets the solver enter the committed solution, then reveals with it", async () => {
    const { made, solution, view } = await committedWithNothingStored();
    render(<BountyScreen view={view} />);

    // The page knows a reveal is next and that nothing is stored.
    await waitFor(() => expect(document.querySelector("[data-next=reveal]")).not.toBeNull());
    expect(document.querySelector("[data-next=reveal]")?.textContent).toContain(
      "This browser has no stored solution. Fill in the board above",
    );
    expect(revealButton().textContent).toBe("Reveal and claim");
    // The board is open for typing: a stored solution would have locked it.
    const cells = [...document.querySelectorAll<HTMLElement>("[data-cell]")];
    expect(cells).toHaveLength(16);
    expect(cells.every((c) => c.getAttribute("aria-readonly") !== "true")).toBe(true);

    const before = sim.events.filter((e) => e.type === "tx.built").length;
    // An empty board is refused in the browser, with nothing sent.
    fireEvent.click(revealButton());
    await waitFor(() => expect(document.querySelector("[data-board-problem]")).not.toBeNull());
    expect(document.querySelector("[data-board-problem]")?.textContent).toMatch(/still empty/);
    expect(sim.events.filter((e) => e.type === "tx.built").length).toBe(before);

    // Enter the committed solution on the board and reveal with it.
    await act(async () => {
      fireEvent.paste(grid(), { clipboardData: { getData: () => text(solution) } });
    });
    await waitFor(() => expect(document.body.textContent).toContain("Pasted a 4×4 solution"));
    await act(async () => {
      fireEvent.click(revealButton());
    });
    await waitFor(async () => {
      const status = await sim.gw.getSolverStatus(made.bounty, solver.address);
      expect(status?.outcome).toBe("won-paid");
    });
    const finishedReveals = () =>
      sim.events.filter((e) => e.type === "operation.finished" && e.kind === "reveal-and-claim");
    await waitFor(() => expect(finishedReveals()).toHaveLength(1));
    const finished = finishedReveals();
    expect(finished[0]).toMatchObject({ outcome: "succeeded" });
    expect(sim.events.filter((e) => e.type === "tx.built").length).toBe(before + 1);
    await waitFor(() => expect(document.body.textContent).toContain("Revealed. You won"));
  });

  it("a board that is not the committed one is refused by the gateway's early check, nothing sent", async () => {
    const { made, view } = await committedWithNothingStored();
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-next=reveal]")).not.toBeNull());
    // A valid solution of the puzzle, but not the one that was committed.
    const other = solved(2, 4);
    await act(async () => {
      fireEvent.paste(grid(), { clipboardData: { getData: () => text(other) } });
    });
    const before = sim.events.filter((e) => e.type === "tx.built").length;
    await act(async () => {
      fireEvent.click(revealButton());
    });
    await waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());
    expect(document.body.textContent).toContain("does not match what was committed");
    expect(sim.events.filter((e) => e.type === "tx.built").length).toBe(before);
    expect((await sim.gw.getSolverStatus(made.bounty, solver.address))?.outcome).toBe("pending");
  });
});
