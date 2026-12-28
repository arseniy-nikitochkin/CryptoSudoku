/**
 * A live run on the solver page (spec 8, "In a live run"): the proof run from
 * the "Prove with" menu shows the stages of Under the hood as the run
 * progresses. The page is driven as a person would, on real timers and the
 * real stub prover. The theatre's DOM is recorded at every change, and each
 * state is set against the gateway's own events, so the order in which the
 * stages follow the run is checked at every moment, not only at the end.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemorySolutionStore, type Signer, schemeByKey } from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { createInput, puzzle } from "../helpers/sim.ts";
import {
  control,
  expectFollowsTheRun,
  railButton,
  railStatuses,
  record,
  setReducedMotion,
  shownStage,
} from "./helpers.tsx";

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
// The activity view the proof run is drawn from reads the app-wide gateway: it is this test's.
vi.mock("../../src/chain/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/chain/index.ts")>()),
  getChainGateway: () => Promise.resolve(hold.gateway),
}));
vi.mock("../../src/features/wallet/signer.ts", () => ({
  useSigner: () => hold.signer,
  chooseDemoKey: () => Promise.resolve(hold.signer),
}));
vi.mock("../../src/sudoku/engine-client.ts", () => ({
  EngineCancelledError: class extends Error {},
  getSudokuEngine: () => ({ prewarm: async () => {}, solve: async () => ({ status: "gave-up" }) }),
}));

let gw: SimulatedGateway;
const seen = new Set<string>();
const finished: string[] = [];

beforeEach(async () => {
  setReducedMotion(false);
  seen.clear();
  finished.length = 0;
  gw = await createSimulatedGateway({
    persist: false,
    bots: false,
    solutionStore: createMemorySolutionStore(),
  });
  gw.simulation.setSpeed(16);
  gw.subscribe((e) => {
    seen.add(e.type);
    if (e.type === "step.started" || e.type === "step.finished") seen.add(`${e.type}:${e.step}`);
    if (e.type === "operation.finished" && e.kind === "prove-and-submit") finished.push(e.outcome);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  gw.dispose();
});

async function openProofBounty() {
  const { BountyScreen } = await import("../../src/features/bounty/BountyScreen.tsx");
  const creator = (await gw.simulation.addDemoSigner("creator")) as Signer;
  const solver = (await gw.simulation.addDemoSigner("solver")) as Signer;
  hold.gateway = gw;
  hold.signer = solver;
  const p = puzzle(2, 9);
  const scheme = schemeByKey("groth16-arkworks");
  const made = await gw.createBounty(
    createInput(p, { mode: "proof", schemes: [scheme.id], schedule: { expiresIn: 3_600 } }),
    { signer: creator },
  );
  const view = await gw.getBounty(made.bounty);
  if (!view) throw new Error("no bounty");
  render(<BountyScreen view={view} />);
  await act(async () => {
    fireEvent.paste(screen.getByRole("grid"), {
      clipboardData: { getData: () => [...p.solution].join("") },
    });
  });
  await waitFor(() => expect(document.body.textContent).toContain("Pasted a 4×4 solution"));
  return { scheme };
}

describe("the solver page", () => {
  it("a proof run from the 'Prove with' menu shows its stages as the run goes, following the stub's, and they can be stepped through after it", async () => {
    const { scheme } = await openProofBounty();
    expect(document.querySelector("[data-hood-system]")).toBeNull();
    const rec = record(() => seen);
    fireEvent.click(
      document.querySelector(`[data-scheme="${scheme.key}"] input`) as HTMLInputElement,
    );
    const button = () => screen.getByRole("button", { name: /Prove and submit/ });
    await waitFor(() => expect(button().getAttribute("aria-busy")).toBeNull(), { timeout: 5_000 });
    await act(async () => {
      fireEvent.click(button());
    });
    await waitFor(() => expect(document.querySelector("[data-hood-mode=live]")).not.toBeNull(), {
      timeout: 5_000,
    });
    // The run, on the stub's own time, to its verdict.
    await waitFor(() => expect(railStatuses().verdict).toBe("done"), { timeout: 40_000 });
    rec.stop();
    expect(finished).toEqual(["succeeded"]);
    expectFollowsTheRun(rec.snaps);

    // The view says what a live run is, and that the verifier's stages are one transaction.
    const live = document.querySelector("[data-hood-live-honesty]")?.textContent ?? "";
    expect(live).toMatch(/drawn, not computed/);
    expect(live).toMatch(/placeholder/);
    expect(document.querySelector("[data-hood-one-transaction]")).not.toBeNull();
    expect(document.querySelector("[data-hood-waiting]")).toBeNull();

    // After the run its stages can be stepped through again.
    await waitFor(() => expect(control("Previous stage")).not.toBeNull());
    for (const name of ["Restart", "Previous stage", "Play", "Next stage"])
      expect(control(name), name).not.toBeNull();
    await act(async () => {
      fireEvent.click(control("Previous stage") as HTMLElement);
    });
    expect(shownStage()).toBe("pairing");
    await act(async () => {
      fireEvent.click(railButton("constraints") as HTMLElement);
    });
    expect(shownStage()).toBe("constraints");
    expect(railStatuses().constraints).toBe("done");
    expect(railStatuses().verdict).toBe("upcoming");
  }, 90_000);
});
