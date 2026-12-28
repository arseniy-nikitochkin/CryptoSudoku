/**
 * Spec 7.2 "Committing again": a commit of a different solution is refused with
 * a typed error unless the caller asks to replace the earlier one. The caller
 * asks either for any earlier commit to be replaced, or for one named by its
 * commitment; when the Submission holds another commitment than the one named,
 * the commit is refused with the same error, which carries the commitment held.
 * A client that asked its user first names it, because the call may wait for an
 * earlier commit to land before it reads the Submission (Pending commits).
 */

import { describe, expect, it } from "vitest";
import { InvalidInputError, OutcomeUnknownError, ReplaceRequiredError } from "../../src/index.ts";
import {
  buildSubmission,
  commitmentOf,
  rejection,
  SOLUTION_A,
  SOLUTION_B,
} from "../support/fake/fixtures.ts";
import { clientFor, type Scenario, scenario } from "../support/fake/scenario.ts";
import { partialWallet, type WalletProbe } from "../support/fake/wallets.ts";
import type { Fate } from "../support/fake/world.ts";

const commitmentA = (s: Scenario) => commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A);
const commitmentB = (s: Scenario) => commitmentOf(s.bounty.address, s.solver.address, SOLUTION_B);
const OTHER = new Uint8Array(32).fill(9);

/** The Submission the chain holds: `commitment`, at `seq`. */
async function holds(s: Scenario, commitment: Uint8Array, seq: number) {
  const { address, snapshot } = await buildSubmission({
    bounty: s.bounty.address,
    solver: s.solver.address,
    commitment,
    seq,
    bountyCreatedSlot: s.createdSlot,
  });
  s.world.setAccount(address, snapshot);
}

/** A commit of `solution` with `replace`, with a wallet that counts the signing it is asked for. */
function commit(s: Scenario, replace: Uint8Array | boolean | undefined, solution = SOLUTION_A) {
  const probe: WalletProbe = { asked: 0, returned: [] };
  const call = clientFor(s, { wallet: partialWallet(s.solver, { probe }) }).sudokuBounty.commit({
    bounty: s.bounty.address,
    solution,
    ...(replace === undefined ? {} : { replace }),
  });
  return { call, probe };
}

describe("replace as a commitment", () => {
  it("the commitment held: the commit is sent, takes the later number and stores the new solution", async () => {
    const s = await scenario();
    const held = await commitmentB(s);
    await holds(s, held, 3);
    const { call, probe } = commit(s, held);
    const result = await call;
    expect(result.alreadyCommitted).toBe(false);
    expect(Array.from(result.commitment)).toEqual(Array.from(await commitmentA(s)));
    expect(result.transaction?.signatures).toHaveLength(1);
    expect(probe.asked).toBe(1);
    expect(s.world.signatures).toHaveLength(1);
  });

  it("another commitment: refused with the one held and its number, nothing signed or sent", async () => {
    const s = await scenario();
    const held = await commitmentB(s);
    await holds(s, held, 3);
    const { call, probe } = commit(s, OTHER);
    const error = await rejection(call);
    expect(error).toBeInstanceOf(ReplaceRequiredError);
    expect(Array.from((error as ReplaceRequiredError).existingCommitment)).toEqual(
      Array.from(held),
    );
    expect((error as ReplaceRequiredError).seq).toBe(3);
    expect(probe.asked).toBe(0);
    expect(s.world.sent).toHaveLength(0);
    expect(s.world.signatures).toHaveLength(0);
  });

  it("the commitment of the new solution itself is not the one held: refused", async () => {
    const s = await scenario();
    await holds(s, await commitmentB(s), 1);
    const { call } = commit(s, await commitmentA(s));
    expect(await rejection(call)).toBeInstanceOf(ReplaceRequiredError);
    expect(s.world.sent).toHaveLength(0);
  });

  for (const length of [0, 1, 31, 33, 64]) {
    it(`${length} bytes: InvalidInputError for replace, before anything is read, signed or sent`, async () => {
      const s = await scenario();
      await holds(s, await commitmentB(s), 1);
      const { call, probe } = commit(s, new Uint8Array(length).fill(1));
      const error = await rejection(call);
      expect(error).toBeInstanceOf(InvalidInputError);
      expect((error as InvalidInputError).field).toBe("replace");
      expect(probe.asked).toBe(0);
      expect(s.world.sent).toHaveLength(0);
      expect(
        s.world.calls.filter((c) => c.method === "getAccount" || c.method === "getAccounts"),
      ).toHaveLength(0);
    });
  }

  it("exactly 32 bytes is accepted as a length", async () => {
    const s = await scenario();
    const held = await commitmentB(s);
    await holds(s, held, 1);
    const result = await commit(s, held.slice()).call;
    expect(result.transaction).not.toBeNull();
  });

  it("the same solution as the one held sends nothing, whatever replace names", async () => {
    const s = await scenario();
    await holds(s, await commitmentA(s), 4);
    const { call, probe } = commit(s, OTHER);
    const result = await call;
    expect(result.alreadyCommitted).toBe(true);
    expect(result.transaction).toBeNull();
    expect(result.seq).toBe(4);
    expect(probe.asked).toBe(0);
    expect(s.world.sent).toHaveLength(0);
  });

  it("nothing held: a commitment named for replacing is not needed and does not stop the first commit", async () => {
    const s = await scenario();
    const { call } = commit(s, OTHER);
    const result = await call;
    expect(result.transaction?.signatures).toHaveLength(1);
  });

  it("true replaces any, and false or nothing refuses a different one", async () => {
    for (const [replace, ok] of [
      [true, true],
      [false, false],
      [undefined, false],
    ] as const) {
      const s = await scenario();
      await holds(s, await commitmentB(s), 2);
      const { call } = commit(s, replace);
      if (ok) expect((await call).transaction).not.toBeNull();
      else expect(await rejection(call)).toBeInstanceOf(ReplaceRequiredError);
    }
  });
});

describe("an earlier commit that lands while the call waits", () => {
  /** The chain holds `OTHER`; an interrupted commit of A is pending and lands after the call is interrupted. */
  async function pendingThatLands(s: Scenario) {
    await holds(s, OTHER, 0);
    const landed = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: await commitmentA(s),
      seq: 1,
      bountyCreatedSlot: s.createdSlot,
    });
    const fate: Fate = {
      kind: "land",
      afterMs: 5_000,
      effect: (w) => w.setAccount(landed.address, landed.snapshot, "now"),
    };
    s.world.policy = () => fate;
    const controller = new AbortController();
    s.world.after(1_000, () => controller.abort());
    const first = await rejection(
      clientFor(s).sudokuBounty.commit(
        { bounty: s.bounty.address, solution: SOLUTION_A, replace: true },
        { signal: controller.signal },
      ),
    );
    expect(first).toBeInstanceOf(OutcomeUnknownError);
    s.world.policy = () => ({ kind: "land" });
    return first as OutcomeUnknownError;
  }

  it("a commitment named from before the wait is refused, with the one that landed", async () => {
    const s = await scenario();
    const first = await pendingThatLands(s);
    const sentBefore = s.world.sent.length;
    // The caller's user saw OTHER and agreed to replace that; by the time the call has settled the
    // earlier commit, the chain holds A's commitment.
    const { call, probe } = commit(s, OTHER, SOLUTION_B);
    const error = await rejection(call);
    expect(error).toBeInstanceOf(ReplaceRequiredError);
    expect(Array.from((error as ReplaceRequiredError).existingCommitment)).toEqual(
      Array.from(await commitmentA(s)),
    );
    expect((error as ReplaceRequiredError).seq).toBe(1);
    expect(probe.asked).toBe(0);
    expect(s.world.sent).toHaveLength(sentBefore);
    // The earlier commit was the only one signed, and it landed.
    expect(s.world.signatures).toEqual(first.attempts.map((a) => a.signature));
    expect(s.world.landedSignatures()).toEqual(s.world.signatures);
  });

  it("naming the commitment that landed sends the new one", async () => {
    const s = await scenario();
    await pendingThatLands(s);
    const { call } = commit(s, await commitmentA(s), SOLUTION_B);
    const result = await call;
    expect(result.alreadyCommitted).toBe(false);
    expect(Array.from(result.commitment)).toEqual(Array.from(await commitmentB(s)));
    expect(s.world.signatures).toHaveLength(2);
  });

  it("replace: true does not need the commitment and sends the new one", async () => {
    const s = await scenario();
    await pendingThatLands(s);
    const { call } = commit(s, true, SOLUTION_B);
    expect((await call).transaction).not.toBeNull();
  });
});
