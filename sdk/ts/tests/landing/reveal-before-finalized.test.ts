/**
 * Spec 7.2 "Chain time, not local time": a Bounty that exists at confirmed commitment and not yet
 * at finalized was created moments ago, so reveals cannot be open. A reveal that waits goes on
 * until the Bounty is finalized, for as long as failed reads are repeated, and one that does not
 * wait fails with `RevealNotOpen`, not as if the Bounty did not exist.
 */

import { describe, expect, it } from "vitest";
import { AbortedError, InvalidAccountError, WrongPhaseError } from "../../src/index.ts";
import { everything, mentionsSolution, rejection, SOLUTION_A } from "../support/fake/fixtures.ts";
import { clientFor, revealScenario } from "../support/fake/scenario.ts";
import { partialWallet, type WalletProbe } from "../support/fake/wallets.ts";
import { containsBytes } from "../support/fake/wire.ts";

/** Reveals are open by the clocks, and the Bounty is visible at confirmed commitment only. */
async function young() {
  const s = await revealScenario({ commitIn: -100, revealWindow: 3_600 });
  const read = await s.world.getAccount(s.bounty.address, { commitment: "confirmed" });
  const snapshot = read.value;
  if (snapshot === null) throw new Error("the Bounty is there");
  s.world.setAccount(s.bounty.address, null);
  s.world.setAccountAt(s.bounty.address, snapshot, ["confirmed"]);
  const probe: WalletProbe = { asked: 0, returned: [] };
  const client = clientFor(s, { wallet: partialWallet(s.solver, { probe }) });
  return { s, probe, client };
}

const carries = (s: Awaited<ReturnType<typeof young>>["s"]) =>
  s.world.sent.some((tx) =>
    tx.parsed.instructions.some((ix) => containsBytes(ix.data, SOLUTION_A)),
  );

describe("a reveal started before its Bounty is finalized", () => {
  it("a waiting reveal goes on once the Bounty is finalized, and reveals only after the finalized clock opens", async () => {
    const { s, probe, client } = await young();
    // The finalized clock stands one second short for a minute after the Bounty is finalized.
    s.world.pinClock("finalized", s.opensAt - 1);
    let before: { asked: number; sent: number } | null = null;
    s.world.after(60_000, () => {
      before = { asked: probe.asked, sent: s.world.sent.length };
      s.world.pinClock("finalized", s.opensAt);
    });
    // The Bounty is not finalized yet when the call starts.
    const first = await s.world.getAccount(s.bounty.address, { commitment: "finalized" });
    expect(first.value).toBeNull();
    const result = await client.sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(result.signatures).toHaveLength(1);
    expect(before).toEqual({ asked: 0, sent: 0 });
    const sent = s.world.sent[0];
    expect(sent?.atMs).toBeGreaterThanOrEqual(60_000);
    for (const tx of s.world.sent) expect(tx.clock.finalized).toBeGreaterThanOrEqual(s.opensAt);
    expect(carries(s)).toBe(true);
  });

  it("one that does not wait fails with RevealNotOpen and its opening time, and builds, signs and sends nothing", async () => {
    const { s, probe, client } = await young();
    const error = await rejection(
      client.sudokuBounty.reveal({ bounty: s.bounty.address, waitForOpening: false }),
    );
    expect(error).toBeInstanceOf(WrongPhaseError);
    expect((error as WrongPhaseError).programError).toBe("RevealNotOpen");
    expect((error as WrongPhaseError).opensAt).toBe(s.opensAt);
    expect(s.world.sent).toHaveLength(0);
    expect(probe.asked).toBe(0);
    expect(mentionsSolution(everything(error), SOLUTION_A)).toBe(false);
  });

  it("the instruction-level reveal fails the same way", async () => {
    const { s, client } = await young();
    const error = await rejection(
      client.sudokuBounty.instructions.reveal({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(error).toBeInstanceOf(WrongPhaseError);
    expect((error as WrongPhaseError).programError).toBe("RevealNotOpen");
    expect((error as WrongPhaseError).opensAt).toBe(s.opensAt);
    expect(s.world.sent).toHaveLength(0);
  });

  it("a Bounty that is absent at both commitments keeps its error, waiting or not", async () => {
    const { s, probe, client } = await young();
    s.world.setAccount(s.bounty.address, null);
    for (const waitForOpening of [false, true]) {
      const error = await rejection(
        client.sudokuBounty.reveal({ bounty: s.bounty.address, waitForOpening }),
      );
      expect(error).toBeInstanceOf(InvalidAccountError);
      expect((error as InvalidAccountError).reason).toBe("not-found");
    }
    const form = await rejection(
      client.sudokuBounty.instructions.reveal({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(form).toBeInstanceOf(InvalidAccountError);
    expect(s.world.sent).toHaveLength(0);
    expect(probe.asked).toBe(0);
  });

  it("an abort during the wait ends the call, with nothing built, signed or sent", async () => {
    const { s, probe, client } = await young();
    // It would be finalized after about twelve seconds: the abort comes first.
    const controller = new AbortController();
    s.world.after(3_000, () => controller.abort());
    const error = await rejection(
      client.sudokuBounty.reveal({ bounty: s.bounty.address }, { signal: controller.signal }),
    );
    expect(error).toBeInstanceOf(AbortedError);
    expect(s.world.now).toBeLessThan(12_000);
    expect(s.world.sent).toHaveLength(0);
    expect(probe.asked).toBe(0);
  });

  it("a Bounty that never becomes finalized ends the call after the time for failed reads, with no reveal", async () => {
    const { s, probe, client } = await young();
    // Whatever the node is asked at finalized commitment, it answers from far in the past.
    s.world.accountLagFn = ({ commitment }) => (commitment === "finalized" ? 1_000_000 : 0);
    const error = await rejection(client.sudokuBounty.reveal({ bounty: s.bounty.address }));
    // RevealNotOpen with its opening time, never a not-found error.
    expect(error).toBeInstanceOf(WrongPhaseError);
    expect((error as WrongPhaseError).programError).toBe("RevealNotOpen");
    expect((error as WrongPhaseError).opensAt).toBe(s.opensAt);
    expect(s.world.now / 1000).toBeGreaterThanOrEqual(100);
    expect(s.world.now / 1000).toBeLessThanOrEqual(200);
    expect(s.world.sent).toHaveLength(0);
    expect(probe.asked).toBe(0);
  });
});
