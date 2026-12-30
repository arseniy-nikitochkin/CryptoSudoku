/**
 * The words for a solution store that refuses (spec 8 "Warnings"): they say once
 * that nothing was sent, and for a reveal whose store cannot be read they do not
 * speak of a commit. Through the real adapter (LiteSVM) and the error text the
 * screens show.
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
const times = (text: string, pattern: RegExp) => text.match(new RegExp(pattern, "gi"))?.length ?? 0;

async function scene() {
  const storage = new CappedStorage();
  const w = await adapterWorld({ storage: storage as unknown as TestStorage });
  const gw = w.gateway();
  const [creator, a] = await Promise.all([w.actor("creator"), w.actor("A")]);
  const created = await gw.createBounty(createInput({ givens: LOOSE, winners: 2 }), {
    signer: creator.signer,
  });
  return { w, gw, a, storage, bounty: created.bounty, created };
}

describe("a commit whose entry the browser refuses", () => {
  it("the message says once that nothing was sent", async () => {
    const s = await scene();
    s.storage.refuseKeyPrefix = DEVNET_SOLUTION_PREFIX;
    const error = await rejection(
      s.gw.commit({ bounty: s.bounty, solution: SOL_A, replaces: null }, { signer: s.a.signer }),
    );
    const said = describeError(error).summary;
    expect(times(said, /nothing was sent|not sent/)).toBe(1);
    s.w.dispose();
  });
});

describe("a reveal whose store cannot be read", () => {
  it("through the adapter: fails before anything is sent, and the message does not speak of a commit", async () => {
    const s = await scene();
    await s.gw.commit(
      { bounty: s.bounty, solution: SOL_A, replaces: null },
      { signer: s.a.signer },
    );
    s.w.setUnix(s.created.commitDeadline + 60 + 5);
    // A page that was opened again: its memory holds nothing, and the store cannot be read.
    const again = s.w.gateway();
    (s.storage as unknown as { getItem: (k: string) => string | null }).getItem = () => {
      throw new DOMException("denied", "SecurityError");
    };
    const sent = s.w.net.count("sendTransaction");
    const error = await rejection(again.reveal({ bounty: s.bounty }, { signer: s.a.signer }));
    expect(error).toBeInstanceOf(ChainError);
    expect(s.w.net.count("sendTransaction")).toBe(sent);
    const said = describeError(error).summary;
    expect(said).not.toMatch(/commit/i);
    expect(times(said, /nothing was sent|not sent/)).toBeLessThanOrEqual(1);
    s.w.dispose();
  });

  it("the words for a store error of a read, as the screens get them, do not speak of a commit", async () => {
    const error = new ChainError({
      kind: "client-check",
      check: "solution-store:read",
      raw: "SecurityError",
      instruction: null,
    });
    const said = describeError(error).summary;
    expect(said).not.toMatch(/commit/i);
    expect(times(said, /nothing was sent|not sent/)).toBe(1);
  });

  it("the words for a store error of a write may speak of the commit, and say once that nothing was sent", async () => {
    const error = new ChainError({
      kind: "client-check",
      check: "solution-store:write",
      raw: "QuotaExceededError",
      instruction: null,
    });
    expect(times(describeError(error).summary, /nothing was sent|not sent/)).toBe(1);
  });
});
