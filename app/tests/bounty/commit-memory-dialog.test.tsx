/**
 * The question about a commit that would stay in this page's memory only is an
 * alert dialog (spec 8 "Warnings"): focus goes to Cancel, Escape cancels, and focus
 * returns to the control that opened it, also when it followed the repeat-commit
 * warning. It ends as if answered no when a commit is no longer offered. Its words,
 * the solver panel's line while waiting for reveals and the warning list never say
 * that this browser keeps a solution that is only in memory.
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
import { useChainNow } from "../../src/features/wallet/chainClock.ts";
import { actionRunning } from "../../src/lib/runningActions.ts";
import { solved } from "../helpers/boards.ts";
import { CappedStorage } from "../helpers/cappedStorage.ts";
import { createSol, type Puzzle, type Sim } from "../helpers/sim.ts";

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
  store = createBrowserSolutionStore({ namespace: "memory-dialog" });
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

async function open() {
  const p: Puzzle = { box: 2, givens: new Uint8Array(16), solution: FIRST };
  const made = await createSol({ gw } as unknown as Sim, creator, p, { winners: 2, id: 9n });
  const view = await gw.getBounty(made.bounty);
  if (!view) throw new Error("no bounty");
  events.length = 0;
  return { made, view };
}
const built = () => events.filter((e) => e.type === "tx.built").length;
const dialog = () => document.querySelector<HTMLElement>("[data-warning=commit-memory-only]");
const cancelButton = () => document.querySelector<HTMLElement>("[data-cancel-memory-only]");
const commitButton = () => screen.getByRole("button", { name: /^Commit (solution|again)$/ });
async function typeBoard(cells: Uint8Array) {
  await waitFor(() => expect(screen.queryByRole("grid")).not.toBeNull());
  await act(async () => {
    fireEvent.paste(screen.getByRole("grid"), { clipboardData: { getData: () => text(cells) } });
  });
  await waitFor(() => expect(document.body.textContent).toContain("Pasted a 4×4 solution"));
}
const press = async () => {
  await act(async () => {
    fireEvent.click(commitButton());
  });
};
const click = async (selector: string) => {
  await act(async () => {
    fireEvent.click(document.querySelector(selector) as HTMLElement);
  });
};
const flush = async () => {
  for (let i = 0; i < 8; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
};

describe("the dialog", () => {
  it("takes focus on Cancel when it opens", async () => {
    const { view } = await open();
    storage.refuseWrites = true;
    render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    await press();
    await waitFor(() => expect(dialog()).not.toBeNull());
    expect(dialog()?.getAttribute("role")).toBe("alertdialog");
    await waitFor(() => expect(document.activeElement).toBe(cancelButton()));
  });

  it("Escape cancels it: nothing is built, and focus returns to the control that opened it", async () => {
    const { made, view } = await open();
    storage.refuseWrites = true;
    render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    const opener = commitButton();
    opener.focus();
    await press();
    await waitFor(() => expect(dialog()).not.toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(cancelButton()));
    await act(async () => {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    });
    await waitFor(() => expect(dialog()).toBeNull());
    await flush();
    expect(built()).toBe(0);
    expect((await gw.getBountyStatus(made.bounty))?.commits).toBe(0);
    await waitFor(() => expect(document.activeElement).toBe(commitButton()));
  });

  it("Cancel returns focus to the control that opened it", async () => {
    const { view } = await open();
    storage.refuseWrites = true;
    render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    commitButton().focus();
    await press();
    await waitFor(() => expect(dialog()).not.toBeNull());
    await click("[data-cancel-memory-only]");
    await waitFor(() => expect(dialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(commitButton()));
  });

  it("after the repeat-commit warning: focus goes to Cancel, and back to a commit control when it closes", async () => {
    const { view } = await open();
    render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    await press();
    await waitFor(() => expect(document.querySelector("[data-commit-again]")).not.toBeNull());
    storage.refuseWrites = true;
    await typeBoard(SECOND);
    await press();
    await waitFor(() =>
      expect(document.querySelector("[data-repeat-commit-warning]")).not.toBeNull(),
    );
    await click("[data-confirm-repeat-commit]");
    await waitFor(() => expect(dialog()).not.toBeNull());
    // After all timers have run, focus is still on the question's Cancel.
    await flush();
    expect(document.activeElement).toBe(cancelButton());
    const before = built();
    await act(async () => {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    });
    await waitFor(() => expect(dialog()).toBeNull());
    await flush();
    expect(built()).toBe(before);
    expect(document.querySelector("[data-repeat-commit-warning]")).toBeNull();
    const active = document.activeElement as HTMLElement | null;
    expect(active?.hasAttribute("data-commit-control")).toBe(true);
  });

  it("does not say that the browser keeps a solution that is only in memory", async () => {
    const { view } = await open();
    storage.refuseWrites = true;
    render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    await press();
    await waitFor(() => expect(dialog()).not.toBeNull());
    const said = dialog()?.textContent ?? "";
    expect(said).toMatch(/page's memory/i);
    expect(said).not.toMatch(/browser (keeps|stores|saves)|stored in (this|the) browser/i);
  });
});

describe("a commit that stayed in memory", () => {
  async function committedInMemory() {
    const { made, view } = await open();
    storage.refuseWrites = true;
    render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    await press();
    await waitFor(() => expect(dialog()).not.toBeNull());
    await click("[data-confirm-memory-only]");
    await waitFor(() => expect(document.querySelector("[data-next=wait]")).not.toBeNull());
    return { made, view };
  }

  it("the line of the solver panel while waiting for reveals says memory, and not that the browser keeps it", async () => {
    await committedInMemory();
    const said = document.querySelector("[data-next=wait]")?.textContent ?? "";
    expect(said).toMatch(/page's memory/i);
    expect(said).not.toMatch(/browser keeps|keeps your solution/i);
  });

  it("the warning list shows the memory warning and not 'stored only in this browser' beside it", async () => {
    await committedInMemory();
    await waitFor(() =>
      expect(document.querySelector("[data-warning=solution-memory-only]")).not.toBeNull(),
    );
    expect(document.querySelector("[data-warning=solution-stored-locally]")).toBeNull();
    expect(document.body.textContent).not.toMatch(/stored only in this browser/i);
  });
});

describe("when a commit is no longer offered", () => {
  it("the open question ends as if answered no: nothing is built or stored, nothing counts as running, and a later action works", async () => {
    const { made, view } = await open();
    render(<BountyScreen view={view} />);
    await typeBoard(FIRST);
    await press();
    await waitFor(() => expect(document.querySelector("[data-commit-again]")).not.toBeNull());
    // A second solution: the repeat-commit warning, then the question.
    storage.refuseWrites = true;
    await typeBoard(SECOND);
    await press();
    await waitFor(() =>
      expect(document.querySelector("[data-repeat-commit-warning]")).not.toBeNull(),
    );
    await click("[data-confirm-repeat-commit]");
    await waitFor(() => expect(dialog()).not.toBeNull());
    const before = built();
    await act(async () => {
      await gw.simulation.jumpTo(made.bounty, "commit-deadline");
    });
    await waitFor(() => expect(dialog()).toBeNull());
    await flush();
    expect(built()).toBe(before);
    expect((await gw.getBountyStatus(made.bounty))?.commits).toBe(1);
    expect(actionRunning()).toBe(false);
    expect(document.querySelector("[data-error]")).toBeNull();
    // A later action works: reveals open, and the first solution is revealed.
    await act(async () => {
      await gw.simulation.jumpTo(made.bounty, "reveal-opens");
    });
    await waitFor(() => expect(document.querySelector("[data-next=reveal]")).not.toBeNull());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Reveal/ }));
    });
    await waitFor(() => expect(built()).toBeGreaterThan(before));
  });
});

function ClockProbe() {
  const now = useChainNow();
  return <span data-chain-now={now ?? ""} />;
}

describe("a question opened after the clock closed commits, before the status is read again", () => {
  it("ends as answered no at once: it was asked, it ended as cancelled, nothing is built or stored, nothing counts as running", async () => {
    const { made, view } = await open();
    render(
      <>
        <ClockProbe />
        <BountyScreen view={view} />
      </>,
    );
    await typeBoard(FIRST);
    // A first commit: its button does not depend on the clock, only on the status read.
    await waitFor(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    // The next read of the solver's status is slow, as on a slow node.
    const realStatus = gw.getSolverStatus.bind(gw);
    let release: () => void = () => {};
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    (gw as unknown as { getSolverStatus: typeof realStatus }).getSolverStatus = async (...args) => {
      await slow;
      return realStatus(...args);
    };
    // Records that the question was asked and how it ended.
    const asked: string[] = [];
    let ended: unknown = null;
    const realCommit = gw.commit.bind(gw);
    (gw as unknown as { commit: typeof realCommit }).commit = (input, options) =>
      realCommit(input, {
        ...options,
        onStorage: async (kind) => {
          asked.push(kind);
          try {
            await options.onStorage?.(kind);
            ended = "answered yes";
          } catch (error) {
            ended = error;
            throw error;
          }
        },
      });
    storage.refuseWrites = true;
    await act(async () => {
      await gw.simulation.jumpTo(made.bounty, "commit-deadline");
    });
    // Wait until the screen's own clock has passed the deadline: the Commit button is still shown.
    await waitFor(
      () =>
        expect(
          Number(document.querySelector("[data-chain-now]")?.getAttribute("data-chain-now")),
        ).toBeGreaterThanOrEqual(view.account.commitDeadline),
      { timeout: 10_000 },
    );
    expect(document.querySelector("[data-next=commit]")).not.toBeNull();
    await press();
    await waitFor(() => expect(asked).toEqual(["memory"]), { timeout: 10_000 });
    await waitFor(() => expect(ended).not.toBeNull(), { timeout: 10_000 });
    expect((ended as { detail?: { kind?: string } }).detail?.kind).toBe("cancelled");
    await waitFor(() => expect(actionRunning()).toBe(false), { timeout: 10_000 });
    expect(dialog(), "while the status read is still slow").toBeNull();
    expect(built()).toBe(0);
    expect(await store.entries(made.bounty, solver.address)).toEqual([]);
    expect((await gw.getBountyStatus(made.bounty))?.commits).toBe(0);
    release();
    await flush();
    expect(dialog(), "after the status was read").toBeNull();
    expect(actionRunning()).toBe(false);
    expect(document.querySelector("[data-error]")).toBeNull();
  });
});
