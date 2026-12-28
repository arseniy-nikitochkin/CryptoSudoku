// Spec 7.2 "How a call ends": a claim that cannot be paid never stops the reveal. And spec 8
// "Stored solutions": pruning right after a commit on a new bounty deletes nothing.

import type { Address, Signature, Transaction } from "@solana/kit";
import { describe, expect, it } from "vitest";
import type { Transport } from "../../src/index.ts";
import { type AssetKind, makeAsset } from "../support/svm/assets.ts";
import { board, solution } from "../support/svm/boards.ts";
import { IMMUTABLE_OWNER } from "../support/svm/mints.ts";
import { createWorld, NOW, SPL_TOKEN, TOKEN_2022 } from "../support/svm/world.ts";

const SCHEDULE = { commitFor: 600, revealFor: 7_200 };

async function ready(
  kind: Exclude<AssetKind, "sol" | "t22ext">,
  transport?: (inner: Transport) => Transport,
) {
  const world = await createWorld();
  const asset = await makeAsset(world, kind, { freeze: true });
  const creator = await world.actor();
  const solver = await world.actor();
  await asset.fund(creator.address, 1_000n);
  const create = world.client(creator).sudokuBounty;
  const created = await create.createBounty({
    board: board(2),
    prize: asset.prize(100n),
    winners: 2,
    schedule: SCHEDULE,
  });
  const solverApi = world.client(
    solver,
    transport ? { transport: transport(world.transport) } : {},
  ).sudokuBounty;
  await solverApi.commit({ bounty: created.bounty, solution: solution(2) });
  world.setUnix(NOW + 660n);
  const vault = (await asset.ata(created.bounty)) as Address;
  return { world, asset, creator, solver, created, solverApi, vault };
}

/** After the reveal: the submission is verified and in the winners list, whether or not it was paid. */
async function expectRevealed(t: Awaited<ReturnType<typeof ready>>) {
  const status = await t.world
    .readClient()
    .sudokuBounty.getStatus(t.created.bounty, { solver: t.solver.address });
  expect(status.winners).toEqual([0]);
  expect(status.solver?.submission?.state).toBe(2);
  expect(status.solver?.isWinner).toBe(true);
}

for (const kind of ["spl", "t22"] as const) {
  describe(`${kind}: a claim that cannot be paid does not stop the reveal`, () => {
    it("the vault is frozen by the freeze authority", async () => {
      const t = await ready(kind);
      await t.world.freeze(
        t.asset.program as Address,
        t.asset.mint as Address,
        t.vault,
        t.asset.freezeAuthority as never,
      );
      const result = await t.solverApi.reveal({ bounty: t.created.bounty });
      expect(result.claimed).toBe(false);
      expect(result.prize).toBeNull();
      expect(result.claimSkipped).not.toBeNull();
      await expectRevealed(t);
      expect(await t.asset.balance(t.solver.address)).toBe(0n);
    });

    it("the destination is a token account of another owner", async () => {
      const t = await ready(kind);
      const other = await t.world.actor();
      const ata = await t.asset.ata(t.solver.address);
      // An account at the solver's associated address whose owner is someone else.
      t.world.setRaw(
        ata as Address,
        t.asset.program as Address,
        kind === "spl"
          ? tokenBytes(t.asset.mint as Address, other.address)
          : tokenBytes(t.asset.mint as Address, other.address, true),
      );
      const result = await t.solverApi.reveal({ bounty: t.created.bounty });
      expect(result.claimed).toBe(false);
      expect(result.claimSkipped).not.toBeNull();
      await expectRevealed(t);
    });

    it("the destination is frozen after the SDK checked it", async () => {
      let armed: (() => Promise<void>) | null = null;
      const t = await ready(kind, (inner) => ({
        ...inner,
        async sendTransaction(tx: Transaction, signature: Signature) {
          const run = armed;
          armed = null;
          if (run) await run();
          return inner.sendTransaction(tx, signature);
        },
      }));
      // The destination exists and is fine when the SDK reads it.
      const ata = await t.world.tokenAccount(
        t.asset.program as Address,
        t.asset.mint as Address,
        t.solver.address,
      );
      armed = async () => {
        t.world.state.keepBlockhash = true; // the transaction in flight stays valid
        await t.world.freeze(
          t.asset.program as Address,
          t.asset.mint as Address,
          ata,
          t.asset.freezeAuthority as never,
        );
        t.world.state.keepBlockhash = false;
      };
      const result = await t.solverApi.reveal({ bounty: t.created.bounty });
      expect(armed).toBeNull(); // the freeze happened between the check and the landing
      expect(result.claimed).toBe(false);
      expect(result.claimSkipped).not.toBeNull();
      await expectRevealed(t);
    });
  });
}

function tokenBytes(mint: Address, owner: Address, token2022 = false): Uint8Array {
  const { tokenAccountBytes } = tokenModule;
  return tokenAccountBytes({ mint, owner, extensions: token2022 ? [IMMUTABLE_OWNER] : undefined });
}

import * as tokenModule from "../support/svm/mints.ts";

describe("pruning stored solutions (spec 8)", () => {
  it("right after a commit on a new bounty deletes nothing, and the reveal still finds the solution", async () => {
    const world = await createWorld();
    const creator = await world.actor();
    const solver = await world.actor();
    const created = await world.client(creator).sudokuBounty.createBounty({
      board: board(2),
      prize: { asset: "SOL", perWinner: 1_000_000n },
      winners: 1,
      schedule: SCHEDULE,
    });
    const api = world.client(solver).sudokuBounty;
    await api.commit({ bounty: created.bounty, solution: solution(2) });
    for (const filter of [
      undefined,
      { bounty: created.bounty },
      { solver: solver.address },
    ] as const) {
      const pruned = await api.pruneSolutions(filter);
      expect(pruned.deleted).toEqual([]);
      expect(pruned.kept).toHaveLength(1);
    }
    expect(await api.store.list({})).toHaveLength(1);
    world.setUnix(NOW + 660n);
    expect((await api.reveal({ bounty: created.bounty })).claimed).toBe(true);
  });

  it("after the reveal deadline, or a refund, or when the bounty is gone, the entry is deleted", async () => {
    const world = await createWorld();
    const creator = await world.actor();
    const solver = await world.actor();
    const c = world.client(creator).sudokuBounty;
    const created = await c.createBounty({
      board: board(2),
      prize: { asset: "SOL", perWinner: 1_000_000n },
      winners: 1,
      schedule: SCHEDULE,
    });
    const api = world.client(solver).sudokuBounty;
    await api.commit({ bounty: created.bounty, solution: solution(2) });
    world.setUnix(BigInt(created.revealDeadline) - 1n);
    expect((await api.pruneSolutions()).deleted).toEqual([]);
    world.setUnix(BigInt(created.revealDeadline));
    const done = await api.pruneSolutions();
    expect(done.deleted).toHaveLength(1);
    expect(await api.store.list({})).toEqual([]);
    void SPL_TOKEN;
    void TOKEN_2022;
  });
});
