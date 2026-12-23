/**
 * Spec 8 and 6 row 29: no solution, witness, proof, commitment or stored
 * solution goes into a URL, a cookie or a request. A whole create, commit,
 * reveal and claim runs with every way out of the page replaced by a stub that
 * throws, and nothing is called.
 */

import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toHex } from "../../src/chain/index.ts";
import { createSimulatedGateway } from "../../src/chain/simulated/simulated-gateway.ts";
import { puzzle } from "../helpers/sim.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const calls: string[] = [];
const originals: Record<string, unknown> = {};
const targets = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"] as const;

function install(): void {
  for (const name of targets) {
    originals[name] = (globalThis as Record<string, unknown>)[name];
    const stub = function stubbed(this: unknown) {
      calls.push(name);
      throw new Error(`${name} must not be called`);
    };
    vi.stubGlobal(name, stub);
  }
  originals.sendBeacon = navigator.sendBeacon;
  Object.defineProperty(navigator, "sendBeacon", {
    configurable: true,
    writable: true,
    value: () => {
      calls.push("sendBeacon");
      throw new Error("sendBeacon must not be called");
    },
  });
}

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  install();
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, "sendBeacon", {
    configurable: true,
    writable: true,
    value: originals.sendBeacon,
  });
});

describe("no solution reaches the network", () => {
  it("a whole create, commit, reveal and claim calls no fetch, XMLHttpRequest, WebSocket or sendBeacon", async () => {
    // The stubs really throw.
    expect(() => fetch("https://example.invalid")).toThrow();
    expect(() => navigator.sendBeacon("https://example.invalid", "x")).toThrow();
    calls.length = 0;

    const gw = await createSimulatedGateway({ persist: false, bots: false });
    gw.simulation.setSpeed(16);
    try {
      const creator = await gw.simulation.addDemoSigner("creator");
      const [a, b] = [
        await gw.simulation.addDemoSigner("a"),
        await gw.simulation.addDemoSigner("b"),
      ];
      const p = puzzle(3, 41);
      const made = await gw.createBounty(
        {
          boxSide: 3,
          givens: p.givens,
          prize: { asset: "SOL", perWinner: 10_000_000n },
          winners: 2,
          schedule: { commitFor: 100, revealFor: 3_600 },
        },
        { signer: creator },
      );
      await gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: a });
      await gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: b });

      // Between commit and reveal the solution is in this browser's storage, under keys that do not contain it.
      const solutionHex = toHex(p.solution);
      const compact = [...p.solution].join("");
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i) as string);
      const solutionKeys = keys.filter((k) => k.includes("solution"));
      expect(solutionKeys).toHaveLength(2);
      for (const k of keys) {
        expect(k).not.toContain(solutionHex);
        expect(k).not.toContain(compact);
      }
      expect(document.cookie).toBe("");
      expect(location.href).not.toContain(solutionHex);
      expect(location.href).not.toContain(compact);
      expect(location.search + location.hash).toBe("");

      await gw.simulation.jumpTo(made.bounty, "reveal-opens");
      await gw.reveal({ bounty: made.bounty }, { signer: a });
      await gw.reveal({ bounty: made.bounty }, { signer: b });
      await gw.simulation.jumpTo(made.bounty, "reveal-deadline");
      await gw.closeBounty({ bounty: made.bounty }, { signer: creator });

      expect(calls).toEqual([]);
      // After the reveal the stored solutions are gone, and still nothing is in a cookie or the URL.
      expect(Object.keys(localStorage).filter((k) => k.includes("solution"))).toEqual([]);
      expect(document.cookie).toBe("");
    } finally {
      gw.dispose();
    }
  });

  it("the same flow on a token bounty calls nothing either", async () => {
    const gw = await createSimulatedGateway({ persist: false, bots: false });
    gw.simulation.setSpeed(16);
    try {
      const tusd = (await gw.listAssets()).find((x) => x.kind !== "sol" && x.symbol === "tUSD");
      if (!tusd || tusd.kind === "sol") throw new Error("no tUSD");
      const creator = await gw.simulation.addDemoSigner();
      const a = await gw.simulation.addDemoSigner();
      const p = puzzle(2, 42);
      const made = await gw.createBounty(
        {
          boxSide: 2,
          givens: p.givens,
          prize: { mint: tusd.mint, perWinner: 1_000_000n },
          winners: 1,
          schedule: { commitFor: 100, revealFor: 3_600 },
        },
        { signer: creator },
      );
      await gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: a });
      await gw.simulation.jumpTo(made.bounty, "reveal-opens");
      await gw.reveal({ bounty: made.bounty }, { signer: a });
      expect(calls).toEqual([]);
    } finally {
      gw.dispose();
    }
  });

  it("the gateway source mentions no network API", async () => {
    // A static backstop: the simulation never names a way to reach a network.
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const dir = join(HERE, "../../src/chain/simulated");
    const offenders: string[] = [];
    for (const file of readdirSync(dir)) {
      const text = readFileSync(join(dir, file), "utf8");
      if (
        /\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource)\b\s*\(|new\s+(XMLHttpRequest|WebSocket|EventSource)/.test(
          text,
        )
      )
        offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});
