/**
 * What "Prove and submit" says of a proof that is uploaded (spec 7.5, 8 "Solving", 15.17): before
 * the start, a note of the transactions and the deposit; while the run goes on, the upload opens
 * ("opening"), the parts are written ("N of M written", counting those that an earlier run left on
 * the chain), and the one transaction that checks the proof is sent ("sending").
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ChainEvent, createMemorySolutionStore, type Signer } from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { createInput, puzzle } from "../helpers/sim.ts";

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

vi.setConfig({ testTimeout: 120_000 });

const p4 = puzzle(2, 9);
const PARTS = 49;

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

/**
 * The events as the devnet adapter says them: `proof.generated` does not know the parts yet (the
 * real proof is cut when it is uploaded), and the upload step's first look at the chain says how
 * much of the proof it holds already (a fraction of its parts).
 */
function devnetShaped(real: SimulatedGateway, held: number): unknown {
  const shape = (e: ChainEvent): ChainEvent[] => {
    if (e.type === "proof.generated") return [{ ...e, chunks: 0 }];
    if (e.type === "step.started" && e.step === "upload-proof")
      return [e, { ...e, type: "step.progress", seq: e.seq + 0.5, fraction: held } as ChainEvent];
    return [e];
  };
  return new Proxy(real, {
    get(target, key) {
      if (key === "subscribe")
        return (listener: (e: ChainEvent) => void) =>
          target.subscribe((e) => {
            for (const x of shape(e)) listener(x);
          });
      if (key === "recentEvents")
        return (...a: Parameters<SimulatedGateway["recentEvents"]>) =>
          target.recentEvents(...a).flatMap(shape);
      const v = Reflect.get(target, key, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

async function openBounty(leave = false, shaped: number | null = null) {
  const { BountyScreen } = await import("../../src/features/bounty/BountyScreen.tsx");
  const { schemeByKey } = await import("../../src/chain/index.ts");
  const creator = (await gw.simulation.addDemoSigner("creator")) as Signer;
  const solver = (await gw.simulation.addDemoSigner("solver")) as Signer;
  hold.gateway = shaped === null ? gw : devnetShaped(gw, shaped);
  hold.signer = solver;
  const scheme = schemeByKey("stark-plonky3");
  const made = await gw.createBounty(
    createInput(p4, {
      mode: "proof",
      scheme: scheme.id,
      winners: 2,
      schedule: { expiresIn: 3_600 },
    }),
    { signer: creator },
  );
  let left = 0;
  if (leave) {
    let done = false;
    const off = gw.subscribe((e) => {
      if (!done && e.type === "chunk" && e.stage === "sending" && e.index === 20) {
        done = true;
        gw.simulation.setFaults({ dropRate: 1 });
      }
    });
    await gw
      .proveAndSubmit({ bounty: made.bounty, solution: p4.solution }, { signer: solver })
      .catch(() => {});
    off();
    gw.simulation.setFaults({ dropRate: 0 });
    const confirmed = new Set(
      events.flatMap((e) => (e.type === "chunk" && e.stage === "confirmed" ? [e.index] : [])),
    );
    left = confirmed.size;
    expect(await gw.listProofUploads(solver.address)).toHaveLength(1);
  }
  const view = await gw.getBounty(made.bounty);
  if (!view) throw new Error("no bounty");
  render(<BountyScreen view={view} />);
  await act(async () => {
    fireEvent.paste(screen.getByRole("grid"), {
      clipboardData: { getData: () => [...p4.solution].join("") },
    });
  });
  await waitFor(() => expect(document.body.textContent).toContain("Pasted a 4×4 solution"));
  return { left, solver };
}

const button = () => screen.getByRole("button", { name: /Prove and submit/ });

/** What `[data-proving]` says, sampled often. */
function sampler() {
  const seen: Array<{ state: string; text: string }> = [];
  const take = () => {
    const el = document.querySelector("[data-proving]");
    if (!el) return;
    const state = el.getAttribute("data-proving") ?? "";
    const text = el.textContent ?? "";
    const last = seen.at(-1);
    if (!last || last.state !== state || last.text !== text) seen.push({ state, text });
  };
  const timer = window.setInterval(take, 5);
  return {
    seen,
    stop: () => {
      window.clearInterval(timer);
      take();
    },
  };
}

const written = (text: string) => {
  const m = /(\d+) of (\d+) written/.exec(text);
  return m ? { n: Number(m[1]), of: Number(m[2]) } : null;
};

describe("Prove and submit on a proof that is uploaded", () => {
  it("says before the start how many transactions and what deposit, and not once the run started", async () => {
    await openBounty();
    const note = document.querySelector("[data-upload-note]");
    expect(note?.textContent).toMatch(/too large for one transaction/);
    expect(note?.textContent).toMatch(/about 51 transactions/);
    // The simulation has a rent rate of its own: the note gives no amount there, and no figure that
    // the simulated upload does not hold.
    expect(note?.textContent).toMatch(/deposit for the upload, and it comes back/);
    expect(note?.textContent).not.toMatch(/SOL|\d\.\d/);
    expect(note?.textContent).toMatch(/comes back with the prize/);
    expect(document.querySelector("[data-proving]")).toBeNull();
    await waitFor(() => expect(button().getAttribute("aria-busy")).toBeNull(), { timeout: 5_000 });
    await act(async () => {
      fireEvent.click(button());
    });
    await waitFor(() => expect(document.querySelector("[data-upload-note]")).toBeNull());
  });

  it("on devnet the note gives the deposit as up to 0.13 SOL, which covers what the largest proof's upload holds (15.17: 0.126 SOL)", async () => {
    const { ProveAction } = await import("../../src/features/bounty/ProveAction.tsx");
    render(
      <ProveAction
        bounty="BountyAddr"
        scheme={5}
        boxSide={2}
        network="devnet"
        state={{ status: "idle" }}
        since={null}
        onSubmit={() => {}}
        onCancel={() => {}}
      />,
    );
    const text = document.querySelector("[data-upload-note]")?.textContent ?? "";
    expect(text).toMatch(/about 51 transactions/);
    expect(text).toMatch(
      /deposit for the upload, up to 0\.13 SOL, and it comes back with the prize/,
    );
    expect(0.13).toBeGreaterThanOrEqual(0.126);
  });

  it("the simulation's upload holds more than devnet's figure, which is why its note gives none", async () => {
    const { solver } = await openBounty(true);
    const [held] = await gw.listProofUploads(solver.address);
    expect(held?.lamports).toBeGreaterThan(130_000_000n);
    expect(document.querySelector("[data-upload-note]")?.textContent).not.toMatch(/SOL/);
  });

  it("follows the run on the simulation: the parts are counted up to all of them, and then the transaction that checks is sent", async () => {
    await openBounty();
    await waitFor(() => expect(button().getAttribute("aria-busy")).toBeNull(), { timeout: 5_000 });
    const from = events.length;
    const s = sampler();
    await act(async () => {
      fireEvent.click(button());
    });
    await waitFor(
      () => expect(events.slice(from).some((e) => e.type === "operation.finished")).toBe(true),
      { timeout: 100_000 },
    );
    s.stop();
    const states = s.seen.map((x) => x.state);
    // Proving, then the parts, the sending, in this order and without going back.
    const order = ["running", "uploading", "sending"];
    const firsts = order.map((o) => states.indexOf(o));
    expect(
      firsts.every((i) => i >= 0),
      `states seen: ${[...new Set(states)].join(", ")}`,
    ).toBe(true);
    expect([...firsts].sort((a, b) => a - b)).toEqual(firsts);
    const counts = s.seen
      .filter((x) => x.state === "uploading")
      .map((x) => written(x.text))
      .filter((x) => x !== null);
    expect(counts.length).toBeGreaterThan(2);
    for (const c of counts) expect(c.of).toBe(PARTS);
    for (let i = 1; i < counts.length; i++)
      expect(counts[i]?.n, "the count never goes down").toBeGreaterThanOrEqual(
        counts[i - 1]?.n ?? 0,
      );
    expect(counts.at(-1)?.n).toBeLessThan(PARTS);
    expect(s.seen.find((x) => x.state === "sending")?.text).toMatch(
      /checks it and pays in the same transaction/,
    );
  });

  it("says 'opening' while the upload opens, and counts the parts that the chain holds already as written (devnet's events)", async () => {
    // The chain holds 0.4 of the 49 parts when the upload step first looks: 20 of them.
    await openBounty(false, 0.4);
    await waitFor(() => expect(button().getAttribute("aria-busy")).toBeNull(), { timeout: 5_000 });
    const from = events.length;
    const s = sampler();
    // The opening transaction is slow, so that its state can be seen; the parts are fast.
    gw.simulation.setSpeed(1);
    const off = gw.subscribe((e) => {
      if (e.type === "chunk") gw.simulation.setSpeed(16);
    });
    await act(async () => {
      fireEvent.click(button());
    });
    await waitFor(
      () => expect(events.slice(from).some((e) => e.type === "operation.finished")).toBe(true),
      { timeout: 100_000 },
    );
    off();
    s.stop();
    const states = s.seen.map((x) => x.state);
    expect(states.indexOf("running")).toBeLessThan(states.indexOf("opening"));
    expect(states.indexOf("opening")).toBeLessThan(states.indexOf("uploading"));
    expect(s.seen.find((x) => x.state === "opening")?.text).toMatch(
      /Opening the upload, which takes the deposit from your wallet/,
    );
    const counts = s.seen
      .filter((x) => x.state === "uploading")
      .map((x) => written(x.text))
      .filter((x) => x !== null);
    expect(counts.length).toBeGreaterThan(0);
    for (const c of counts) expect(c.of).toBe(PARTS);
    // Counting only what this run wrote would show 0, 1, 2 ...: the 20 held come first.
    for (const c of counts) expect(c.n, `${c.n} of ${c.of}`).toBeGreaterThanOrEqual(20);
  });

  it("goes on with an upload that an earlier run left: it is not opened again, and the parts are counted up to all of them", async () => {
    const { left } = await openBounty(true);
    expect(left).toBeGreaterThan(5);
    await waitFor(() => expect(button().getAttribute("aria-busy")).toBeNull(), { timeout: 5_000 });
    const from = events.length;
    const s = sampler();
    await act(async () => {
      fireEvent.click(button());
    });
    await waitFor(
      () => expect(events.slice(from).some((e) => e.type === "operation.finished")).toBe(true),
      { timeout: 100_000 },
    );
    s.stop();
    expect(s.seen.map((x) => x.state)).not.toContain("opening");
    expect(
      events.slice(from).some((e) => e.type === "tx.built" && e.label === "open-proof-upload"),
    ).toBe(false);
    const counts = s.seen
      .filter((x) => x.state === "uploading")
      .map((x) => written(x.text))
      .filter((x) => x !== null);
    expect(counts.length).toBeGreaterThan(0);
    for (const c of counts) expect(c.of).toBe(PARTS);
  });
});
