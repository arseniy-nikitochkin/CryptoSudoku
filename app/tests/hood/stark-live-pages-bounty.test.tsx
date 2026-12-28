/**
 * A live STARK run on the solver page (spec 8, "In a live run"; spec 9, App
 * row): the proof run from the "Prove with" menu shows the stages of Under the hood as the run
 * progresses, on real timers and the real stub prover.
 *
 * - The stages are drawn, not computed, with placeholder shares.
 * - The prover's stages follow the stub's stages.
 * - The STARK's upload and each verification step follow their transactions,
 *   in order, at every moment of the page, set against the gateway's events.
 * - After the run its stages can be stepped through.
 * - A 9x9 board is drawn as a schematic of its own size.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemorySolutionStore, type Signer, schemeByKey } from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { starkTrack } from "../../src/features/hood/stark/track.ts";
import { createInput, puzzle } from "../helpers/sim.ts";
import {
  control,
  drawingText,
  railButton,
  railStatuses,
  record,
  setReducedMotion,
  shownStage,
} from "./helpers.tsx";
import { expectFollowsTheStarkRun } from "./stark-helpers.tsx";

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

const ids = starkTrack.stages.map((s) => s.id);
const CHUNKS = 25;
const STEPS = 8;

let gw: SimulatedGateway;
/** Names of what the chain has said so far, finer than the Groth16 tests need. */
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
    if (e.type === "tx.built") seen.add(`tx.built:${e.label}`);
    if (e.type === "verify.step") seen.add(`verify.step:${e.index}:${e.stage}`);
    if (e.type === "chunk") seen.add(`chunk:${e.index}:${e.stage}`);
    if (e.type === "operation.finished" && e.kind === "prove-and-submit") finished.push(e.outcome);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  gw.dispose();
});

describe("the solver page", () => {
  async function openStarkBounty(boxSide: 2 | 3 = 2) {
    const { BountyScreen } = await import("../../src/features/bounty/BountyScreen.tsx");
    const creator = (await gw.simulation.addDemoSigner("creator")) as Signer;
    const solver = (await gw.simulation.addDemoSigner("solver")) as Signer;
    hold.gateway = gw;
    hold.signer = solver;
    const p = puzzle(boxSide, 9);
    const scheme = schemeByKey("stark-plonky3");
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
    const side = boxSide * boxSide;
    await waitFor(() =>
      expect(document.body.textContent).toContain(`Pasted a ${side}×${side} solution`),
    );
    return { scheme };
  }

  async function runIt(scheme: { key: string }) {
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
  }

  it("a STARK run from the 'Prove with' menu shows its stages as the run goes: the upload and each verification step follow their transactions, in order, and the stages can be stepped through after it", async () => {
    const { scheme } = await openStarkBounty();
    expect(document.querySelector("[data-hood-system]")).toBeNull();
    const rec = record(() => seen);
    await runIt(scheme);
    expect(document.querySelector("[data-hood-system]")?.getAttribute("data-hood-system")).toBe(
      "stark",
    );
    await waitFor(() => expect(railStatuses().verdict).toBe("done"), { timeout: 90_000 });
    rec.stop();
    expect(finished).toEqual(["succeeded"]);
    expect(Object.keys(railStatuses())).toEqual(ids);
    expectFollowsTheStarkRun(rec.snaps);
    // The chain really did what the stages followed: every chunk and every step.
    for (let i = 0; i < CHUNKS; i++) expect(seen.has(`chunk:${i}:confirmed`)).toBe(true);
    for (let i = 0; i < STEPS; i++) expect(seen.has(`verify.step:${i}:confirmed`)).toBe(true);

    // The view says what a live run is, and that the upload and each step are transactions of their own.
    const live = document.querySelector("[data-hood-live-honesty]")?.textContent ?? "";
    expect(live).toMatch(/drawn, not computed/);
    expect(live).toMatch(/placeholder/);
    expect(document.querySelector("[data-hood-chunked]")).not.toBeNull();
    expect(document.querySelector("[data-hood-one-transaction]")).toBeNull();
    expect(document.querySelector("[data-hood-waiting]")).toBeNull();

    // After the run its stages can be stepped through again.
    await waitFor(() => expect(control("Previous stage")).not.toBeNull());
    for (const name of ["Restart", "Previous stage", "Play", "Next stage"])
      expect(control(name), name).not.toBeNull();
    await act(async () => {
      fireEvent.click(control("Previous stage") as HTMLElement);
    });
    expect(shownStage()).toBe("final-transaction");
    await act(async () => {
      fireEvent.click(railButton("verify-queries") as HTMLElement);
    });
    expect(shownStage()).toBe("verify-queries");
    // A paused jump plays the landed stage from its beginning to its end (spec 8, "Proof lab").
    await waitFor(() => expect(railStatuses()["verify-queries"]).toBe("done"), { timeout: 30_000 });
    expect(railStatuses().verdict).toBe("upcoming");
    expect(drawingText()?.desc).toMatch(/Steps 2 to 7 of 8/);
  }, 150_000);

  it("a 9x9 board is drawn as a schematic of its own size: the run says 81 cells, and shows nothing of the 4x4 sample", async () => {
    const { scheme } = await openStarkBounty(3);
    await runIt(scheme);
    await waitFor(() => expect(railStatuses().verdict).toBe("done"), { timeout: 90_000 });
    expect(finished).toEqual(["succeeded"]);
    await waitFor(() => expect(control("Previous stage")).not.toBeNull());
    await act(async () => {
      fireEvent.click(railButton("trace") as HTMLElement);
    });
    expect(drawingText()?.desc).toMatch(/81 rows/);
    expect(document.querySelector("[data-hood-summary]")?.textContent).toMatch(/81 rows/);
    expect(document.querySelector("[data-hood-summary]")?.textContent).not.toMatch(/16 rows/);
    await act(async () => {
      fireEvent.click(railButton("statement") as HTMLElement);
    });
    expect(drawingText()?.desc).toMatch(/9 by 9 solution/);
    expect(document.querySelector("[data-hood-system]")?.textContent).not.toContain(
      "Toy parameters",
    );
  }, 150_000);
});
