/**
 * The order of what the simulation refuses before a proof is made (spec 7.5 step 1, 15.10): the
 * mode, then an earlier win of this wallet, then the expiry, then the free slots, then the board.
 * A wallet that has won is told so also after the expiry and when every slot is taken, which is
 * what the SDK's `solve` does; another wallet gets the expiry or `BountyFull`. Nothing is sent for
 * a refusal.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isChainError } from "../../src/chain/errors.ts";
import { boot, createInput, expectPrecheck, puzzle, type Sim } from "../helpers/sim.ts";

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
});
afterEach(() => sim.gw.dispose());

const P = puzzle(2, 41);

async function arrange(winners: number) {
  const creator = await sim.signer();
  const made = await sim.gw.createBounty(
    createInput(P, {
      mode: "proof",
      scheme: 1,
      winners,
      prize: { asset: "SOL", perWinner: 10_000_000n },
      schedule: { expiresIn: 3_600 },
    }),
    { signer: creator },
  );
  const solve = (who: Awaited<ReturnType<Sim["signer"]>>) =>
    sim.gw.proveAndSubmit({ bounty: made.bounty, solution: P.solution }, { signer: who });
  return { creator, made, solve };
}

const sentCount = () => sim.events.filter((e) => e.type === "tx.sent").length;

describe("what the simulation refuses before proving, in the order of 7.5", () => {
  it("a winner is told it won after the expiry, not that the bounty expired", async () => {
    const { made, solve } = await arrange(2);
    const a = await sim.signer();
    await solve(a);
    await sim.gw.simulation.jumpTo(made.bounty, "expiry");
    const sent = sentCount();
    await expectPrecheck(solve(a), { error: "AlreadyWon", checkId: "one-per-wallet" });
    expect(sentCount()).toBe(sent);
    // Another wallet gets the expiry.
    await expectPrecheck(solve(await sim.signer()), { error: "BountyExpired", checkId: "open" });
  });

  it("a winner is told it won when every slot is taken, not that the bounty is full", async () => {
    const { solve } = await arrange(1);
    const a = await sim.signer();
    await solve(a);
    const sent = sentCount();
    await expectPrecheck(solve(a), { error: "AlreadyWon", checkId: "one-per-wallet" });
    expect(sentCount()).toBe(sent);
    await expectPrecheck(solve(await sim.signer()), { error: "BountyFull", checkId: "free-slot" });
  });

  it("after the expiry and with no free slot the winner still hears AlreadyWon, another wallet BountyExpired", async () => {
    const { made, solve } = await arrange(1);
    const a = await sim.signer();
    await solve(a);
    await sim.gw.simulation.jumpTo(made.bounty, "expiry");
    await expectPrecheck(solve(a), { error: "AlreadyWon" });
    await expectPrecheck(solve(await sim.signer()), { error: "BountyExpired" });
  });

  it("the mode comes before the earlier win: a commit-reveal bounty is UnsupportedMode", async () => {
    const creator = await sim.signer();
    const made = await sim.gw.createBounty(createInput(P), { signer: creator });
    await expectPrecheck(
      sim.gw.proveAndSubmit({ bounty: made.bounty, solution: P.solution }, { signer: creator }),
      { error: "UnsupportedMode", checkId: "mode" },
    );
  });

  it("the earlier win comes before the board: a winner who sends a wrong board is still told it won", async () => {
    const { solve, made } = await arrange(2);
    const a = await sim.signer();
    await solve(a);
    const wrong = new Uint8Array(P.solution);
    wrong[0] = (wrong[0] as number) === 1 ? 2 : 1;
    await expectPrecheck(
      sim.gw.proveAndSubmit({ bounty: made.bounty, solution: wrong }, { signer: a }),
      { error: "AlreadyWon" },
    );
  });

  it("an unchecked call skips these refusals, and the program's own check then decides", async () => {
    const { solve, made } = await arrange(2);
    const a = await sim.signer();
    await solve(a);
    const error = await sim.gw
      .proveAndSubmit({ bounty: made.bounty, solution: P.solution }, { signer: a, unchecked: true })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(isChainError(error) && error.detail).toMatchObject({
      kind: "program",
      error: "AlreadyWon",
    });
  }, 30_000);
});
