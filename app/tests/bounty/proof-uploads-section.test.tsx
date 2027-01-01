/**
 * "Unfinished proof uploads" on My submissions (spec 8 "The solver's list"; 7.5; 15.10): an account
 * that has a proof upload open sees it there, with its deposit and a button that closes it, also
 * when its list of submissions is empty. Nothing is shown while it has none.
 *
 * - The button is disabled, with its reason, while another action of the same account on the same
 *   bounty runs.
 * - Closing sends the closing transaction, returns the deposit, and the row goes.
 */

import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ChainEvent,
  createMemorySolutionStore,
  type Signer,
  schemeByKey,
} from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { act as actHelper, until } from "../helpers/app.tsx";
import { createInput, puzzle } from "../helpers/sim.ts";

const hold = vi.hoisted(() => ({ gateway: null as unknown, signer: null as unknown }));

vi.mock("../../src/features/wallet/gateway.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/features/wallet/gateway.ts")>()),
  DEFAULT_NETWORK: "simulation",
  getNetwork: () => "simulation",
  subscribeNetwork: () => () => {},
  loadGateway: () => Promise.resolve(hold.gateway),
  whenGatewayLoaded: (cb: (g: unknown) => void) => cb(hold.gateway),
  useGatewayState: () => ({ gateway: hold.gateway, error: null }),
  useGateway: () => hold.gateway,
  useGatewayIfLoaded: () => hold.gateway,
  getLoadedGateway: () => hold.gateway,
  warmGateway: Object.assign(() => Promise.resolve(), { prefetch: "intent-and-idle" }),
}));
vi.mock("../../src/chain/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/chain/index.ts")>()),
  getChainGateway: () => Promise.resolve(hold.gateway),
}));
vi.mock("../../src/features/wallet/signer.ts", () => ({
  useSigner: () => hold.signer,
  useSignerState: () => ({ signer: hold.signer, restored: true }),
  chooseDemoKey: () => Promise.resolve(hold.signer),
}));

vi.setConfig({ testTimeout: 90_000 });

let gw: SimulatedGateway;
let events: ChainEvent[];
beforeEach(async () => {
  gw = await createSimulatedGateway({
    persist: false,
    bots: false,
    solutionStore: createMemorySolutionStore(),
    proverTimeScale: 0.02,
  });
  gw.simulation.setSpeed(16);
  events = [];
  gw.subscribe((e) => events.push(e));
});
afterEach(() => {
  cleanup();
  gw.dispose();
});

const p4 = puzzle(2, 9);

/** A solver whose run lost its transactions from the tenth part on: its upload is left. */
async function leftUpload() {
  const creator = (await gw.simulation.addDemoSigner("creator")) as Signer;
  const solver = (await gw.simulation.addDemoSigner("solver")) as Signer;
  const made = await gw.createBounty(
    createInput(p4, {
      mode: "proof",
      scheme: schemeByKey("stark-plonky3").id,
      schedule: { expiresIn: 3_600 },
    }),
    { signer: creator },
  );
  let done = false;
  const off = gw.subscribe((e) => {
    if (!done && e.type === "chunk" && e.stage === "sending" && e.index === 9) {
      done = true;
      gw.simulation.setFaults({ dropRate: 1 });
    }
  });
  await gw.proveAndSubmit({ bounty: made.bounty, solution: p4.solution }, { signer: solver }).then(
    () => {
      throw new Error("the run was expected to fail");
    },
    () => {},
  );
  off();
  gw.simulation.setFaults({ dropRate: 0 });
  hold.gateway = gw;
  hold.signer = solver;
  return { creator, solver, bounty: made.bounty };
}

/** The list of submissions in a router of its own, with the links it draws. */
async function mountApp(_path: string) {
  const {
    createRootRoute,
    createRoute,
    createRouter,
    createMemoryHistory,
    RouterProvider,
    Outlet,
  } = await import("@tanstack/react-router");
  const { render } = await import("@testing-library/react");
  const { MySubmissionsList } = await import("../../src/routes/-components/MySubmissionsList.tsx");
  const root = createRootRoute({ component: () => <Outlet /> });
  const list = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <MySubmissionsList />,
  });
  const bounty = createRoute({
    getParentRoute: () => root,
    path: "/bounties/$bountyId",
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([list, bounty]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  await actHelper(async () => {
    await router.load();
  });
}

const SECTION = "Unfinished proof uploads";

describe("the list of unfinished proof uploads", () => {
  it("shows nothing for an account without an upload", async () => {
    const solver = (await gw.simulation.addDemoSigner("solver")) as Signer;
    hold.gateway = gw;
    hold.signer = solver;
    await mountApp("/me?tab=submissions");
    await until(() =>
      expect(document.body.textContent).toContain("You have not sent a solution yet"),
    );
    expect(document.body.textContent).not.toContain(SECTION);
    expect(document.querySelector("[data-proof-upload]")).toBeNull();
  });

  it("shows a left upload with its deposit and a close button, though the account has no submission", async () => {
    const { solver, bounty } = await leftUpload();
    const [held] = await gw.listProofUploads(solver.address);
    expect(held?.lamports).toBeGreaterThan(0n);
    await mountApp("/me?tab=submissions");
    await until(() => expect(screen.getByText(SECTION)).toBeTruthy());
    const row = document.querySelector(`[data-proof-upload="${held?.address}"]`);
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("Deposit");
    // The deposit is shown in SOL, as the account holds it.
    expect(row?.textContent).toMatch(/Deposit\s+0\.\d+/);
    expect(row?.textContent).toContain(bounty.slice(0, 5));
    const button = screen.getByRole("button", { name: "Close and get the deposit back" });
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/being sent in parts/i);
    expect(text).toMatch(/still holds its deposit/i);
    // A run that ended without an answer may still land: the list says to wait first (spec 8, 14.1).
    expect(text).toMatch(/wait a minute/i);
    expect(text).toMatch(/closing the upload would stop it/i);
    expect(text).not.toMatch(/are not submitted/i);
  });

  it("says so when the list cannot be read, with a way to try again, and shows the list once it can", async () => {
    const { solver } = await leftUpload();
    const { ChainError } = await import("../../src/chain/errors.ts");
    let failing = true;
    hold.gateway = new Proxy(gw, {
      get(target, key) {
        if (key === "listProofUploads")
          return async (...args: Parameters<SimulatedGateway["listProofUploads"]>) => {
            if (failing)
              throw new ChainError({
                kind: "network",
                reason: "timeout",
                raw: "x",
                txId: null,
                mayHaveLanded: false,
              });
            return target.listProofUploads(...args);
          };
        const v = Reflect.get(target, key, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    await mountApp("/me?tab=submissions");
    await until(() => expect(screen.getByText(SECTION)).toBeTruthy());
    expect(document.querySelector("[data-proof-upload]")).toBeNull();
    const retry = screen.getByRole("button", { name: "Try again" });
    failing = false;
    await act(async () => {
      fireEvent.click(retry);
    });
    await until(() => expect(document.querySelector("[data-proof-upload]")).not.toBeNull());
    expect((await gw.listProofUploads(solver.address)).length).toBe(1);
  });

  it("closes the upload: its transaction is sent, the deposit comes back, and the row goes", async () => {
    const { solver } = await leftUpload();
    await mountApp("/me?tab=submissions");
    await until(() => expect(screen.getByText(SECTION)).toBeTruthy());
    const from = events.length;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close and get the deposit back" }));
    });
    await until(() => expect(document.querySelector("[data-proof-upload]")).toBeNull(), 20_000);
    const built = events
      .slice(from)
      .filter((e) => e.type === "tx.built")
      .map((e) => (e.type === "tx.built" ? e.label : ""));
    expect(built).toEqual(["close-proof-upload"]);
    expect(await gw.listProofUploads(solver.address)).toEqual([]);
    expect(document.body.textContent).not.toContain(SECTION);
  });

  it("is disabled, with its reason, while an action of this account on this bounty runs", async () => {
    const { solver, bounty } = await leftUpload();
    await mountApp("/me?tab=submissions");
    await until(() => expect(screen.getByText(SECTION)).toBeTruthy());
    // A run of the same account on the same bounty, whose transactions are lost, keeps running.
    gw.simulation.setFaults({ dropRate: 1 });
    gw.simulation.setSpeed(1);
    const running = gw
      .proveAndSubmit({ bounty, solution: p4.solution }, { signer: solver })
      .catch(() => {});
    await until(() => {
      const button = screen.getByRole("button", {
        name: "Close and get the deposit back",
      }) as HTMLButtonElement;
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.title).toBe("Another action of this account on this bounty is running.");
    }, 20_000);
    gw.simulation.setFaults({ dropRate: 0 });
    await running;
    // The run is over: the button, if the upload is still there, works again.
    await waitFor(
      () =>
        expect(
          screen
            .queryByRole("button", { name: "Close and get the deposit back" })
            ?.getAttribute("aria-disabled") ?? "false",
        ).not.toBe("true"),
      { timeout: 20_000 },
    );
  });
});
