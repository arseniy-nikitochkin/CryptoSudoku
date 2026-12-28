/**
 * A live PLONK run on the solver page (spec 8, "In a live run"; spec 9, App
 * row): the proof run from the "Prove with" menu shows the stages of Under the
 * hood as the run progresses, on real timers and the real stub prover.
 *
 * - The stages are drawn, not computed, with placeholder shares, and the view
 *   says the verifier's stages are one transaction.
 * - The prover's stages follow the stub's stages, and the verifier's follow the
 *   transaction; the verdict waits for its result.
 * - After the run its stages can be stepped through.
 * - A 9x9 board is drawn on the lab's 4x4 sample, and the view says so.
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
  drawingText,
  railButton,
  railStatuses,
  record,
  setReducedMotion,
  shownStage,
} from "./helpers.tsx";
import { expectFollowsThePlonkRun, PLONK_IDS } from "./plonk-helpers.tsx";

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

const ids = PLONK_IDS;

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
  async function openPlonkBounty(boxSide: 2 | 3 = 2) {
    const { BountyScreen } = await import("../../src/features/bounty/BountyScreen.tsx");
    const creator = (await gw.simulation.addDemoSigner("creator")) as Signer;
    const solver = (await gw.simulation.addDemoSigner("solver")) as Signer;
    hold.gateway = gw;
    hold.signer = solver;
    const p = puzzle(boxSide, 9);
    const scheme = schemeByKey("plonk-circom");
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
    return { scheme, bounty: made.bounty };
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

  it("a PLONK run from the 'Prove with' menu shows its stages as the run goes: the rounds follow the stub, the verifier's stages the transaction, and the stages can be stepped through after it", async () => {
    const { scheme } = await openPlonkBounty();
    expect(document.querySelector("[data-hood-system]")).toBeNull();
    const rec = record(() => seen);
    await runIt(scheme);
    expect(document.querySelector("[data-hood-system]")?.getAttribute("data-hood-system")).toBe(
      "plonk",
    );
    await waitFor(() => expect(railStatuses().verdict).toBe("done"), { timeout: 90_000 });
    rec.stop();
    expect(finished).toEqual(["succeeded"]);
    expect(Object.keys(railStatuses())).toEqual(ids);
    expectFollowsThePlonkRun(rec.snaps);
    // The chain really did what the stages followed: one transaction, sent, processed.
    expect(seen.has("tx.built:submit-proof")).toBe(true);
    expect(seen.has("tx.sent")).toBe(true);
    expect(seen.has("tx.processed")).toBe(true);
    // The verifier's stages were drawn one at a time, each active before it was done.
    for (const id of ["transcript", "combine", "pairing"])
      expect(
        rec.snaps.some((s) => s.stages[id] === "active"),
        `${id} was drawn while it played`,
      ).toBe(true);

    const live = document.querySelector("[data-hood-live-honesty]")?.textContent ?? "";
    expect(live).toMatch(/drawn, not computed/);
    expect(live).toMatch(/placeholder/);
    expect(document.querySelector("[data-hood-one-transaction]")?.textContent).toMatch(
      /all happen inside one transaction/,
    );
    expect(document.querySelector("[data-hood-chunked]")).toBeNull();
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
      fireEvent.click(railButton("round-3") as HTMLElement);
    });
    expect(shownStage()).toBe("round-3");
    // A paused jump plays the landed stage from its beginning to its end (spec 8, "Proof lab").
    await waitFor(() => expect(railStatuses()["round-3"]).toBe("done"), { timeout: 30_000 });
    expect(railStatuses().verdict).toBe("upcoming");
    expect(drawingText()?.desc).toMatch(/quotient t/);
  }, 150_000);

  it("the verdict waits for the transaction's result: the verdict is not drawn before the transaction is processed", async () => {
    const { scheme } = await openPlonkBounty();
    const rec = record(() => seen);
    await runIt(scheme);
    await waitFor(() => expect(railStatuses().verdict).toBe("done"), { timeout: 90_000 });
    rec.stop();
    for (const s of rec.snaps) {
      if ((s.stages.verdict ?? "upcoming") !== "upcoming")
        expect(s.events.has("tx.processed")).toBe(true);
    }
  }, 150_000);

  it("a 9x9 board is drawn on the lab's 4x4 sample, and the view says so; the run still reaches its verdict", async () => {
    const { scheme } = await openPlonkBounty(3);
    await runIt(scheme);
    await waitFor(() => expect(railStatuses().verdict).toBe("done"), { timeout: 90_000 });
    expect(finished).toEqual(["succeeded"]);
    const footer =
      document.querySelector("[data-hood-live-honesty]")?.parentElement?.textContent ?? "";
    expect(footer).toContain("This board size is drawn on the lab's 4x4 sample.");
    expect(document.querySelector("[data-hood-system]")?.textContent).not.toContain(
      "Toy parameters",
    );
  }, 150_000);

  it("a refusal by a check before the verifier marks the verifier's stages as not reached on the page", async () => {
    const { scheme, bounty } = await openPlonkBounty();
    // The bounty expires the moment the stub starts loading its prover, from the gateway's own event,
    // so how fast the test polls does not matter: the proof is sent long after.
    let expired = false;
    gw.subscribe((e) => {
      if (!expired && e.type === "step.started" && e.step === "load-prover") {
        expired = true;
        void gw.simulation.jumpTo(bounty, "expiry");
      }
    });
    await runIt(scheme);
    await waitFor(() => expect(railStatuses().verdict).toBe("failed"), { timeout: 90_000 });
    expect(finished).toEqual(["failed"]);
    const statuses = railStatuses();
    for (const id of ["transcript", "combine", "pairing"])
      expect(statuses[id], id).toBe("not-reached");
    expect(statuses.delivery).toBe("done");
    expect(document.querySelector("[data-hood-stage-view]")?.textContent).toContain(
      "Refused before the verifier",
    );
    // The verifier was never reached: the chain never ran its check.
    expect(seen.has("tx.sent")).toBe(true);
  }, 150_000);
});
