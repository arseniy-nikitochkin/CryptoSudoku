/**
 * The link from a proof operation's entry in the view of on-chain activity to
 * the Proof lab (spec 8, "In a live run", last item): the entry keeps its
 * compact view, and links to `/lab?system=<its proof system>`.
 */

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { OperationCard } from "../../src/features/activity/OperationCard.tsx";
import { ProofPipeline } from "../../src/features/proof/ProofPipeline.tsx";
import { act } from "../helpers/app.tsx";
import { lastProveOp, type ProofRun, proofRun } from "./helpers.tsx";

// A loaded machine is slow to mount the whole app: the time is not what is tested.
vi.setConfig({ testTimeout: 30_000 });

const SYSTEMS = [
  ["groth16-arkworks", "groth16", "Groth16"],
  ["plonk-circom", "plonk", "PLONK"],
  ["stark-plonky3", "stark", "STARK"],
] as const;

const runs = new Map<string, ProofRun>();
beforeAll(async () => {
  for (const [key] of SYSTEMS) runs.set(key, await proofRun(key));
}, 120_000);
afterEach(cleanup);

const op = (key: string) => lastProveOp((runs.get(key) as ProofRun).events);

describe("the proof operation's entry in the view of on-chain activity", () => {
  for (const [key, system, label] of SYSTEMS) {
    it(`${label}: the entry keeps its compact view and links to the lab for ${system}`, () => {
      render(<OperationCard op={op(key)} defaultOpen />);
      const links = document.querySelectorAll<HTMLAnchorElement>("[data-lab-link]");
      expect(links).toHaveLength(1);
      expect(links[0]?.getAttribute("href")).toBe(`/lab?system=${system}`);
      expect(links[0]?.dataset.labLink).toBe(system);
      expect(links[0]?.textContent).toBe(`How ${label} works`);
      // The compact pipeline is still there: the prover's stages and the delivery.
      const pipeline = document.querySelector("section[data-scheme]");
      expect(pipeline?.getAttribute("data-scheme")).toBe(key);
      expect(pipeline?.querySelectorAll("[data-step]").length).toBe(4);
      // The link sits in the pipeline, not in the page around it.
      expect(pipeline?.contains(links[0] ?? null)).toBe(true);
    });
  }

  it("each proof system links to its own lab, not to another's", () => {
    const hrefs = SYSTEMS.map(([key]) => {
      render(<ProofPipeline op={op(key)} />);
      const href = document.querySelector("[data-lab-link]")?.getAttribute("href");
      cleanup();
      return href;
    });
    expect(hrefs).toEqual(["/lab?system=groth16", "/lab?system=plonk", "/lab?system=stark"]);
    expect(new Set(hrefs).size).toBe(3);
  });

  it("a closed entry shows its header only, so no link yet", () => {
    render(<OperationCard op={op("groth16-arkworks")} />);
    expect(document.querySelector("[data-lab-link]")).toBeNull();
  });

  it("inside the app's router the link goes to /lab with the proof system in the address, and nothing else", async () => {
    const root = createRootRoute({
      component: () => (
        <>
          <ProofPipeline op={op("plonk-circom")} />
          <Outlet />
        </>
      ),
    });
    const lab = createRoute({
      getParentRoute: () => root,
      path: "/lab",
      validateSearch: (s: Record<string, unknown>) => ({ system: s.system as string }),
      component: () => <p>the lab</p>,
    });
    const router = createRouter({
      routeTree: root.addChildren([lab]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);
    await act(async () => {
      await router.load();
    });
    const link = (await screen.findByText("How PLONK works")).closest("a") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/lab?system=plonk");
    await act(async () => {
      fireEvent.click(link);
    });
    await screen.findByText("the lab");
    expect(router.state.location.pathname).toBe("/lab");
    expect(router.state.location.search).toEqual({ system: "plonk" });
  });
});
