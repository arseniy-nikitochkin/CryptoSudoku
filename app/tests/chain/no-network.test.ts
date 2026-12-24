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
/** Every write to `document.cookie` and every URL change, recorded instead of assumed. */
const cookieWrites: string[] = [];
const urlWrites: string[] = [];
const originals: Record<string, unknown> = {};
const targets = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"] as const;

function install(): void {
  Object.defineProperty(document, "cookie", {
    configurable: true,
    get: () => "",
    set: (value: string) => {
      cookieWrites.push(value);
    },
  });
  for (const name of ["pushState", "replaceState"] as const) {
    vi.spyOn(history, name).mockImplementation((_state, _title, url) => {
      urlWrites.push(`${name}:${String(url)}`);
    });
  }
  vi.spyOn(window, "open").mockImplementation((url) => {
    calls.push("window.open");
    urlWrites.push(`open:${String(url)}`);
    return null;
  });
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
  cookieWrites.length = 0;
  urlWrites.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  install();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // Remove the own property so the real accessor shows again.
  Reflect.deleteProperty(document, "cookie");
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
      // Nothing wrote a cookie or changed the URL while the solution was held.
      expect(cookieWrites).toEqual([]);
      expect(urlWrites).toEqual([]);
      // Neither session storage nor any key holds it; local storage keeps it under a key without it.
      expect(sessionStorage.length).toBe(0);

      await gw.simulation.jumpTo(made.bounty, "reveal-opens");
      await gw.reveal({ bounty: made.bounty }, { signer: a });
      await gw.reveal({ bounty: made.bounty }, { signer: b });
      await gw.simulation.jumpTo(made.bounty, "reveal-deadline");
      await gw.closeBounty({ bounty: made.bounty }, { signer: creator });

      expect(calls).toEqual([]);
      // After the reveal the stored solutions are gone, and still nothing is in a cookie or the URL.
      expect(Object.keys(localStorage).filter((k) => k.includes("solution"))).toEqual([]);
      expect(cookieWrites).toEqual([]);
      expect(urlWrites).toEqual([]);
      expect(sessionStorage.length).toBe(0);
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
      expect(cookieWrites).toEqual([]);
      expect(urlWrites).toEqual([]);
    } finally {
      gw.dispose();
    }
  });

  it("no source file under app/src names a way to reach a network or write a cookie", async () => {
    // A static backstop. The app's own Worker code lives outside app/src, and the
    // chain simulation, the board, the solution store and every screen are in it.
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const { join, relative } = await import("node:path");
    const root = join(HERE, "../../src");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx)$/.test(entry)) files.push(path);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(100);
    const forbidden =
      /\b(fetch|sendBeacon)\s*\(|new\s+(XMLHttpRequest|WebSocket|EventSource|Image)\b|\bdocument\.cookie\b/;
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      if (forbidden.test(text)) offenders.push(relative(root, file));
    }
    expect(offenders).toEqual([]);
  });
});
