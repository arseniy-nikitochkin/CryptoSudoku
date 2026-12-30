/**
 * Spec 7.2 "Solution storage": `reveal` uses the stored entry matching the Submission once the
 * solution in it is found to give its commitment; an entry where it does not is not used. Nothing
 * that holds the solution is sent, simulated or signed for it, and `status` does not say it is
 * stored.
 */

import { describe, expect, it } from "vitest";
import { SolutionNotFoundError, SolutionStoreError } from "../../src/index.ts";
import {
  buildSubmission,
  entry,
  everything,
  mentionsSolution,
  rejection,
  SOLUTION_A,
  SOLUTION_B,
} from "../support/fake/fixtures.ts";
import { clientFor, revealScenario } from "../support/fake/scenario.ts";
import { partialWallet, type WalletProbe } from "../support/fake/wallets.ts";
import { containsBytes } from "../support/fake/wire.ts";

type R = Awaited<ReturnType<typeof revealScenario>>;

/** A reveal phase with a Submission holding the commitment of `SOLUTION_A` and an entry with `solution`. */
async function withEntry(solution: Uint8Array) {
  const s = await revealScenario({ storeSolution: false });
  await s.store.inner.put(
    entry({
      bounty: s.bounty.address,
      solver: s.solver.address,
      createdSlot: s.createdSlot,
      commitment: s.commitment,
      solution,
    }),
  );
  const probe: WalletProbe = { asked: 0, returned: [] };
  const client = clientFor(s, { wallet: partialWallet(s.solver, { probe }) });
  return { s, probe, client };
}

function carriesSolution(s: R, solution: Uint8Array): boolean {
  return s.world.sent.some((tx) =>
    tx.parsed.instructions.some((ix) => containsBytes(ix.data, solution)),
  );
}

const tampered: [string, Uint8Array][] = [
  // Another solution of the same board: it passes the board's checks and does not give the commitment.
  ["another solution of the same board", SOLUTION_B],
  ["one cell changed", Uint8Array.from(SOLUTION_A, (v, i) => (i === 15 ? 2 : v))],
  ["one cell short", SOLUTION_A.slice(0, 15)],
  ["one cell too many", Uint8Array.from([...SOLUTION_A, 1])],
  ["no cells", new Uint8Array(0)],
  ["the cells of a 9x9 board", new Uint8Array(81).fill(1)],
];

describe("a stored solution that does not give its commitment is not revealed", () => {
  for (const [label, solution] of tampered) {
    it(`${label}: the reveal finds no solution, and nothing is sent, simulated or signed`, async () => {
      const { s, probe, client } = await withEntry(solution);
      const error = await rejection(client.sudokuBounty.reveal({ bounty: s.bounty.address }));
      expect(error).toBeInstanceOf(SolutionNotFoundError);
      expect(s.world.sent).toHaveLength(0);
      expect(probe.asked, "the wallet was asked to sign").toBe(0);
      if (solution.length > 0) expect(mentionsSolution(everything(error), solution)).toBe(false);
    });

    it(`${label}: status does not say that a solution is stored`, async () => {
      const { s, client } = await withEntry(solution);
      const status = await client.sudokuBounty.getStatus(s.bounty.address);
      expect(status.solver?.submission).not.toBeNull();
      expect(status.solver?.solutionStored).toBe(false);
      expect(status.solver?.solutionStorage).toBeNull();
    });
  }

  it("a good entry still works: status says it is stored, and the reveal sends its solution", async () => {
    const { s, probe, client } = await withEntry(SOLUTION_A);
    const status = await client.sudokuBounty.getStatus(s.bounty.address);
    expect(status.solver?.solutionStored).toBe(true);
    expect(status.solver?.solutionStorage).toBe("memory");
    const result = await client.sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(result.signatures).toHaveLength(1);
    expect(carriesSolution(s, SOLUTION_A)).toBe(true);
    expect(probe.asked).toBeGreaterThan(0);
  });

  it("a good entry in the second store is used when the first holds a tampered one with the same identity", async () => {
    const s = await revealScenario({ storeSolution: false, commitIn: 120 });
    const created = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: s.commitment,
      seq: 0,
      bountyCreatedSlot: s.createdSlot,
    });
    s.world.setAccount(created.address, null);
    s.world.policy = () => ({
      kind: "land",
      effect: (w) => w.setAccount(created.address, created.snapshot, "all"),
    });
    const probe: WalletProbe = { asked: 0, returned: [] };
    const client = clientFor(s, { wallet: partialWallet(s.solver, { probe }) });
    // The configured store refuses the write, so the commit keeps the solution in memory.
    s.store.refuse("put");
    const committed = await client.sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
      allowMemoryOnly: true,
    });
    expect(committed.storage).toBe("memory");
    s.store.allow("put");
    // The configured store now holds a tampered entry with the same identity.
    await s.store.inner.put(
      entry({
        bounty: s.bounty.address,
        solver: s.solver.address,
        createdSlot: s.createdSlot,
        commitment: s.commitment,
        solution: SOLUTION_B,
      }),
    );
    s.world.advance((s.opensAt - s.world.unix("finalized") + 50) * 1_000);
    s.world.policy = () => ({ kind: "land" });
    const status = await client.sudokuBounty.getStatus(s.bounty.address);
    expect(status.solver?.solutionStored).toBe(true);
    expect(status.solver?.solutionStorage).toBe("memory");
    const sentBefore = s.world.sent.length;
    await client.sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(s.world.sent.length).toBeGreaterThan(sentBefore);
    const sentByReveal = s.world.sent.slice(sentBefore);
    const carries = (solution: Uint8Array) =>
      sentByReveal.some((tx) =>
        tx.parsed.instructions.some((ix) => containsBytes(ix.data, solution)),
      );
    expect(carries(SOLUTION_A)).toBe(true);
    expect(carries(SOLUTION_B)).toBe(false);
  });
});

/** A commit kept in memory because the configured store refused the write; then the reveal phase. */
async function keptInMemory() {
  const s = await revealScenario({ storeSolution: false, commitIn: 120 });
  const created = await buildSubmission({
    bounty: s.bounty.address,
    solver: s.solver.address,
    commitment: s.commitment,
    seq: 0,
    bountyCreatedSlot: s.createdSlot,
  });
  s.world.setAccount(created.address, null);
  s.world.policy = () => ({
    kind: "land",
    effect: (w) => w.setAccount(created.address, created.snapshot, "all"),
  });
  const probe: WalletProbe = { asked: 0, returned: [] };
  const client = clientFor(s, { wallet: partialWallet(s.solver, { probe }) });
  s.store.refuse("put");
  const committed = await client.sudokuBounty.commit({
    bounty: s.bounty.address,
    solution: SOLUTION_A,
    allowMemoryOnly: true,
  });
  expect(committed.storage).toBe("memory");
  s.world.advance((s.opensAt - s.world.unix("finalized") + 50) * 1_000);
  s.world.policy = () => ({ kind: "land" });
  return { s, client };
}

describe("a store that cannot be read does not hide a solution kept in memory", () => {
  it("status says it is stored in memory, and the reveal uses it", async () => {
    const { s, client } = await keptInMemory();
    s.store.refuse("list");
    s.store.refuse("get");
    const status = await client.sudokuBounty.getStatus(s.bounty.address);
    expect(status.solver?.solutionStored).toBe(true);
    expect(status.solver?.solutionStorage).toBe("memory");
    const sentBefore = s.world.sent.length;
    const result = await client.sudokuBounty.reveal({ bounty: s.bounty.address });
    expect(result.signatures).toHaveLength(1);
    const sent = s.world.sent.slice(sentBefore);
    expect(
      sent.some((tx) => tx.parsed.instructions.some((ix) => containsBytes(ix.data, SOLUTION_A))),
    ).toBe(true);
  });

  it("when nothing matches anywhere, the store's own error comes out and nothing is sent", async () => {
    const s = await revealScenario({ storeSolution: false });
    const probe: WalletProbe = { asked: 0, returned: [] };
    const client = clientFor(s, { wallet: partialWallet(s.solver, { probe }) });
    s.store.refuse("list");
    s.store.refuse("get");
    const error = await rejection(client.sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(SolutionStoreError);
    expect((error as SolutionStoreError).operation).toBe("read");
    expect(s.world.sent).toHaveLength(0);
    expect(probe.asked).toBe(0);
  });

  it("a readable store with no match still gives SolutionNotFound", async () => {
    const s = await revealScenario({ storeSolution: false });
    const client = clientFor(s, {
      wallet: partialWallet(s.solver, { probe: { asked: 0, returned: [] } }),
    });
    const error = await rejection(client.sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect(error).toBeInstanceOf(SolutionNotFoundError);
  });
});
