/**
 * Boundaries of the warnings and next-action rules in the computed status
 * (spec 8: "N or more commits already exist" warning; 5.4: a reveal with seq
 * below N claims in the same transaction).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { boot, createSol, puzzle, type Sim } from "../helpers/sim.ts";

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
});
afterEach(() => sim.gw.dispose());

describe("the commits-at-least-winners warning (spec 8)", () => {
  it("is absent at N-1 commits, present at N, and still present at N+1", async () => {
    const creator = await sim.signer();
    const p = puzzle(2, 3);
    const N = 3;
    const made = await createSol(sim, creator, p, { winners: N });
    const kinds = async () =>
      (await sim.gw.getBountyStatus(made.bounty))?.warnings.map((w) => w.kind) ?? [];
    const commit = async () =>
      sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: await sim.signer() });

    expect(await kinds()).not.toContain("commits-at-least-winners");
    for (let i = 0; i < N - 1; i++) await commit();
    expect((await sim.gw.getBountyStatus(made.bounty))?.commits).toBe(N - 1);
    expect(await kinds()).not.toContain("commits-at-least-winners");

    await commit();
    const atN = await sim.gw.getBountyStatus(made.bounty);
    expect(atN?.commits).toBe(N);
    expect(atN?.warnings).toContainEqual({
      kind: "commits-at-least-winners",
      commits: N,
      maxWinners: N,
    });

    await commit();
    expect(await kinds()).toContain("commits-at-least-winners");
  });

  it("depends on N: with one winner, a single commit already warns", async () => {
    const creator = await sim.signer();
    const p = puzzle(2, 3);
    const made = await createSol(sim, creator, p, { winners: 1 });
    expect((await sim.gw.getBountyStatus(made.bounty))?.warnings.map((w) => w.kind)).not.toContain(
      "commits-at-least-winners",
    );
    await sim.gw.commit(
      { bounty: made.bounty, solution: p.solution },
      { signer: await sim.signer() },
    );
    expect((await sim.gw.getBountyStatus(made.bounty))?.warnings.map((w) => w.kind)).toContain(
      "commits-at-least-winners",
    );
  });
});

describe("the reveal that also claims: seq below N (5.4)", () => {
  it("alsoClaims is true for seq N-1 and false for seq N", async () => {
    const creator = await sim.signer();
    const p = puzzle(2, 3);
    const N = 2;
    const made = await createSol(sim, creator, p, { winners: N });
    const solvers: Awaited<ReturnType<typeof sim.signer>>[] = [];
    for (let i = 0; i <= N; i++) {
      const s = await sim.signer();
      solvers.push(s);
      await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: s });
    }
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    const next = async (i: number) => {
      const status = await sim.gw.getSolverStatus(made.bounty, solvers[i]?.address as never);
      return status?.nextAction;
    };
    expect(await next(N - 1)).toMatchObject({ kind: "reveal", alsoClaims: true });
    expect(await next(N)).toMatchObject({ kind: "reveal", alsoClaims: false });
    expect(await next(0)).toMatchObject({ kind: "reveal", alsoClaims: true });
  });
});
