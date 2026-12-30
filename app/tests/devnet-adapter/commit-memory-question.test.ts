/**
 * Spec 8 "Warnings": a commit asks before anything is signed when the browser
 * would keep the solution in this page's memory only. The gateway reports where
 * the solution would be kept through `onStorage` and waits for what it returns;
 * a rejection ends the commit as cancelled with nothing signed, sent or stored.
 * Storage that refuses every write, and storage so full that a small value fits
 * and an entry does not, both count as memory. The chain is the real program on
 * LiteSVM.
 */

import { describe, expect, it } from "vitest";
import { ChainError } from "../../src/chain/errors.ts";
import type { SolutionStorageKind } from "../../src/chain/types.ts";
import {
  adapterWorld,
  createInput,
  rejection,
  setupAdapterEnv,
  type TestStorage,
} from "../helpers/adapter/world.ts";
import { CappedStorage } from "../helpers/cappedStorage.ts";

setupAdapterEnv();

const LOOSE = Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const SOL_A = Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1]);

const KINDS = {
  "refuses every write": (s: CappedStorage) => {
    s.refuseWrites = true;
  },
  "is so full that a small value fits and an entry does not": (s: CappedStorage) => {
    s.fillUpTo(60);
    s.setItem("a", "bcdefghij");
    s.removeItem("a");
    expect(() => s.setItem("entry", "x".repeat(400))).toThrow();
  },
} as const;

async function scene() {
  const storage = new CappedStorage();
  const w = await adapterWorld({ storage: storage as unknown as TestStorage });
  const gw = w.gateway();
  const [creator, a] = await Promise.all([w.actor("creator"), w.actor("A")]);
  const created = await gw.createBounty(createInput({ givens: LOOSE, winners: 2 }), {
    signer: creator.signer,
  });
  // Only what the commit sends is counted from here.
  w.net.clearLog();
  return { w, gw, a, bounty: created.bounty, storage };
}

/** What the page holds beyond the junk that fills it. */
const held = (s: CappedStorage) => {
  const keys: string[] = [];
  for (let i = 0; i < s.length; i++) keys.push(s.key(i) as string);
  return keys.filter((k) => k !== "junk");
};

describe.each(Object.entries(KINDS))("storage that %s", (_name, setUp) => {
  it("onStorage hears 'memory' before anything is signed or sent, and the commit waits for it", async () => {
    const s = await scene();
    const before = held(s.storage);
    setUp(s.storage);
    const heard: Array<{ kind: SolutionStorageKind; asked: number; sent: number }> = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = s.gw.commit(
      { bounty: s.bounty, solution: SOL_A, replaces: null },
      {
        signer: s.a.signer,
        onStorage: async (kind) => {
          heard.push({ kind, asked: s.a.asked(), sent: s.w.net.count("sendTransaction") });
          await gate;
        },
      },
    );
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
    expect(heard).toEqual([{ kind: "memory", asked: 0, sent: 0 }]);
    // Still waiting: nothing was signed or sent while the question is open.
    expect(s.a.asked()).toBe(0);
    expect(s.w.net.count("sendTransaction")).toBe(0);
    release();
    const result = await running;
    expect(result.alreadyCommitted).toBe(false);
    expect(result.storage).toBe("memory");
    expect(s.w.net.count("sendTransaction")).toBe(1);
    expect(heard).toHaveLength(1);
    expect(held(s.storage)).toEqual(before);
    s.w.dispose();
  });

  it("a rejection ends the commit as cancelled, with nothing signed, sent or stored, and a later commit works", async () => {
    const s = await scene();
    setUp(s.storage);
    const before = held(s.storage);
    const error = await rejection(
      s.gw.commit(
        { bounty: s.bounty, solution: SOL_A, replaces: null },
        {
          signer: s.a.signer,
          onStorage: async () => {
            throw new Error("the person said no");
          },
        },
      ),
    );
    expect(error).toBeInstanceOf(ChainError);
    expect((error as ChainError).detail).toMatchObject({ kind: "cancelled" });
    expect(s.a.asked()).toBe(0);
    expect(s.w.net.count("sendTransaction")).toBe(0);
    expect(held(s.storage)).toEqual(before);
    expect((await s.gw.getBounty(s.bounty))?.status.commits).toBe(0);
    // A later commit works, and is the first: its sequence number is 0, and only it was sent.
    const later = await s.gw.commit(
      { bounty: s.bounty, solution: SOL_A, replaces: null },
      { signer: s.a.signer, onStorage: async () => {} },
    );
    expect(later.alreadyCommitted).toBe(false);
    expect(later.seq).toBe(0);
    expect(s.w.net.count("sendTransaction")).toBe(1);
    expect((await s.gw.getBounty(s.bounty))?.status.commits).toBe(1);
    s.w.dispose();
  });
});

describe("working storage", () => {
  it("onStorage hears 'local-storage' and the commit goes on", async () => {
    const s = await scene();
    const heard: SolutionStorageKind[] = [];
    const result = await s.gw.commit(
      { bounty: s.bounty, solution: SOL_A, replaces: null },
      { signer: s.a.signer, onStorage: async (kind) => void heard.push(kind) },
    );
    expect(heard).toEqual(["local-storage"]);
    expect(result.storage).toBe("local-storage");
    expect(result.alreadyCommitted).toBe(false);
    // The test value the question used is gone again.
    expect(held(s.storage).filter((k) => k.includes("probe"))).toEqual([]);
    s.w.dispose();
  });
});
