/**
 * Spec 8 "Warnings": when the browser refuses the solution only after the question
 * was not asked (the test value was written, the entry is refused), nothing is
 * signed or sent, and the person is told so in plain words. The chain is the real
 * program on LiteSVM.
 */

import { describe, expect, it } from "vitest";
import { ChainError } from "../../src/chain/errors.ts";
import { describeError } from "../../src/features/bounty/errors.ts";
import {
  adapterWorld,
  createInput,
  DEVNET_SOLUTION_PREFIX,
  rejection,
  setupAdapterEnv,
  type TestStorage,
} from "../helpers/adapter/world.ts";
import { CappedStorage } from "../helpers/cappedStorage.ts";

setupAdapterEnv();

const LOOSE = Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const SOL_A = Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1]);

async function scene() {
  const storage = new CappedStorage();
  const w = await adapterWorld({ storage: storage as unknown as TestStorage });
  const gw = w.gateway();
  const [creator, a] = await Promise.all([w.actor("creator"), w.actor("A")]);
  const created = await gw.createBounty(createInput({ givens: LOOSE, winners: 2 }), {
    signer: creator.signer,
  });
  w.net.clearLog();
  // The test value is written and read back; the solution's entry is refused.
  storage.refuseKeyPrefix = DEVNET_SOLUTION_PREFIX;
  return { w, gw, a, storage, bounty: created.bounty };
}

describe("a good probe and then a refused write of the solution", () => {
  it("nobody is asked, nothing is signed or sent, nothing is stored, and the error is typed", async () => {
    const s = await scene();
    const heard: string[] = [];
    const error = await rejection(
      s.gw.commit(
        { bounty: s.bounty, solution: SOL_A, replaces: null },
        { signer: s.a.signer, onStorage: async (kind) => void heard.push(kind) },
      ),
    );
    expect(heard).toEqual(["local-storage"]);
    expect(error).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    expect(detail.kind).toBe("client-check");
    expect(s.a.asked()).toBe(0);
    expect(s.w.net.count("sendTransaction")).toBe(0);
    expect(s.storage.keysWith(DEVNET_SOLUTION_PREFIX)).toEqual([]);
    expect((await s.gw.getBounty(s.bounty))?.status.commits).toBe(0);
    s.w.dispose();
  });

  it("the message says in plain words that the solution could not be saved and nothing was sent", async () => {
    const s = await scene();
    const error = await rejection(
      s.gw.commit({ bounty: s.bounty, solution: SOL_A, replaces: null }, { signer: s.a.signer }),
    );
    const said = describeError(error).summary;
    expect(said).toMatch(/not (let|allow)[^.]*save[^.]*solution/i);
    expect(said).toMatch(/nothing was sent|not sent/i);
    // No raw code in the sentence.
    expect(said).not.toMatch(/solution-store|QuotaExceeded|client-check/);
    s.w.dispose();
  });

  it("a later commit, once the browser accepts entries again, works", async () => {
    const s = await scene();
    await rejection(
      s.gw.commit({ bounty: s.bounty, solution: SOL_A, replaces: null }, { signer: s.a.signer }),
    );
    s.storage.refuseKeyPrefix = null;
    const result = await s.gw.commit(
      { bounty: s.bounty, solution: SOL_A, replaces: null },
      { signer: s.a.signer },
    );
    expect(result).toMatchObject({ seq: 0, alreadyCommitted: false, storage: "local-storage" });
    s.w.dispose();
  });
});
