// The instruction form of every action (client.sudokuBounty.instructions), sent by the test itself:
// the compute-budget limit the SDK returns goes in front, the relayer pays, and every balance is exact.

import type { Address } from "@solana/kit";
import { getSetComputeUnitLimitInstruction } from "@solana-program/compute-budget";
import { describe, expect, it } from "vitest";
import { computeCommitment, InvalidInputError } from "../../src/index.ts";
import type { AssetKind } from "../support/svm/assets.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import {
  addr,
  COMMIT_FOR,
  type Created,
  closed,
  GAP,
  paidOut,
  REVEAL_FOR,
  type Setup,
  sdk,
  setup,
} from "../support/svm/lifecycle.ts";
import { NOW, SUBMISSION_SIZE } from "../support/svm/world.ts";

async function sendBuilt(
  s: Setup,
  built: { instructions: readonly import("@solana/kit").Instruction[]; computeUnits: number },
) {
  const result = await s.world.sendRaw(s.world.relayer, [
    getSetComputeUnitLimitInstruction({ units: built.computeUnits }),
    ...built.instructions,
  ]);
  if (!result.ok) throw new Error(`transaction failed: ${result.error}\n${result.logs.join("\n")}`);
  // The limit the SDK asks for covers what the transaction used.
  expect(Number(result.units)).toBeLessThanOrEqual(built.computeUnits);
  return result;
}

async function createByInstructions(s: Setup, winners: number): Promise<Created> {
  const { world, asset, creator, ledger, prize } = s;
  const built = await s.creatorClient.sudokuBounty.instructions.createBounty({
    board: s.board,
    prize: asset.prize(prize),
    winners,
    schedule: { commitFor: COMMIT_FOR, revealFor: REVEAL_FOR },
    id: 77n,
  });
  await sendBuilt(s, built);
  const total = prize * BigInt(winners);
  const rentBounty = world.rent(536);
  await ledger.track(built.bounty, "bounty");
  let vault: Address | null = null;
  let rentVault = 0n;
  if (asset.isSol) {
    ledger.lamports(creator.address, -(rentBounty + total));
  } else {
    vault = await asset.ata(built.bounty);
    rentVault = world.lamportsOf(vault as Address);
    ledger.lamports(creator.address, -(rentBounty + rentVault));
    ledger.tokens(creator.address, -total);
    await ledger.track(vault as Address, "vault");
  }
  await ledger.check("created by instructions");
  const commitDeadline = Number(NOW) + COMMIT_FOR;
  return {
    ...(built as unknown as Created),
    bounty: built.bounty,
    vault,
    rentVault,
    rentBounty,
    total,
    commitDeadline,
    revealDeadline: commitDeadline + Number(GAP) + REVEAL_FOR,
  };
}

for (const kind of ["sol", "spl", "t22"] as AssetKind[]) {
  describe(`instruction forms with ${kind}`, () => {
    it("create, commit (solution and commitment), reveal, claim for self and for another, close, recover rent", async () => {
      const s = await setup(kind, 3, 2);
      const { world, ledger, prize } = s;
      const rentSub = world.rent(SUBMISSION_SIZE);
      const c = await createByInstructions(s, 2);

      // commit: given the solution, and given the commitment.
      for (const i of [0, 2]) {
        await sendBuilt(
          s,
          await sdk(s, i).instructions.commit({ bounty: c.bounty, solution: s.solution }),
        );
        ledger.lamports(addr(s, i), -rentSub);
      }
      const ready = await computeCommitment(c.bounty, addr(s, 1), s.solution);
      // Out of order on purpose: solver 1 commits last, so its sequence number is 2.
      await sendBuilt(
        s,
        await sdk(s, 1).instructions.commit({ bounty: c.bounty, commitment: ready }),
      );
      ledger.lamports(addr(s, 1), -rentSub);
      await ledger.check("after commits");
      const st = await s.reader.sudokuBounty.getStatus(c.bounty, { solver: addr(s, 1) });
      expect(st.commits).toBe(3);
      expect(st.solver?.seq).toBe(2);
      expect(st.solver?.commitment).toEqual(ready);
      // A commit with neither a solution nor a commitment is refused.
      await rejectsWith(sdk(s, 1).instructions.commit({ bounty: c.bounty }), InvalidInputError);

      // reveal opens by the finalized clock.
      world.setUnix(BigInt(c.commitDeadline) - 1n);
      await rejectsWith(
        sdk(s, 0).instructions.reveal({ bounty: c.bounty, solution: s.solution }),
        Error,
      );
      world.setUnix(BigInt(c.commitDeadline) + GAP);

      // Solver 0 (seq 0) and solver 2 (seq 1) reveal without the claim: the built reveal has one instruction.
      for (const i of [0, 2]) {
        const built = await sdk(s, i).instructions.reveal({
          bounty: c.bounty,
          solution: s.solution,
          claim: false,
        });
        expect(built.instructions).toHaveLength(1);
        await sendBuilt(s, built);
      }
      const verified = await s.reader.sudokuBounty.getStatus(c.bounty);
      expect(verified.winners).toEqual([0, 1]);

      // Solver 2 pays solver 0 (a claim for another solver, not signed by the solver) and itself.
      const forOther = await sdk(s, 2).instructions.claim({ bounty: c.bounty, solver: addr(s, 0) });
      await sendBuilt(s, forOther);
      paidOut(s, c, addr(s, 0), prize, rentSub);
      const forSelf = await sdk(s, 2).instructions.claim({ bounty: c.bounty });
      await sendBuilt(s, forSelf);
      paidOut(s, c, addr(s, 2), prize, rentSub);
      await ledger.check("after both claims");

      // Both prizes are paid: close the bounty at once.
      await sendBuilt(
        s,
        await s.creatorClient.sudokuBounty.instructions.closeBounty({ bounty: c.bounty }),
      );
      closed(s, c, 0n);
      await ledger.check("after the close");
      expect(world.exists(c.bounty)).toBe(false);

      // Solver 1 never revealed: recover the rent.
      await sendBuilt(s, await sdk(s, 1).instructions.recoverRent({ bounty: c.bounty }));
      ledger.lamports(addr(s, 1), rentSub);
      await ledger.check("after the recovery");
    });

    it("reveal with the claim in one transaction, then close", async () => {
      const s = await setup(kind, 1, 3);
      const { world, ledger, prize } = s;
      const rentSub = world.rent(SUBMISSION_SIZE);
      const c = await createByInstructions(s, 1);
      await sendBuilt(
        s,
        await sdk(s, 0).instructions.commit({ bounty: c.bounty, solution: s.solution }),
      );
      ledger.lamports(addr(s, 0), -rentSub);
      world.setUnix(BigInt(c.commitDeadline) + GAP);
      const built = await sdk(s, 0).instructions.reveal({ bounty: c.bounty, solution: s.solution });
      // reveal plus the claim (and for a token, the creation of the solver's token account).
      expect(built.instructions.length).toBe(kind === "sol" ? 2 : 3);
      await sendBuilt(s, built);
      paidOut(s, c, addr(s, 0), prize, rentSub);
      await ledger.check("after reveal and claim");
      await sendBuilt(
        s,
        await s.creatorClient.sudokuBounty.instructions.closeBounty({ bounty: c.bounty }),
      );
      closed(s, c, 0n);
      await ledger.check("after the close");
    });
  });
}
