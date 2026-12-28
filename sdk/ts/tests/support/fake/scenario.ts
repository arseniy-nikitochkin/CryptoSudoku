/**
 * Ready-made situations: a commit phase and a reveal phase on a SOL bounty.
 */

import type { TransactionSigner } from "@solana/kit";
import { Board, createMemorySolutionStore, type SolutionStore } from "../../../src/index.ts";
import {
  type BountyFixture,
  commitmentOf,
  GIVENS,
  makeClient,
  putBounty,
  putSubmission,
  SOLUTION_A,
} from "./fixtures.ts";
import { spyStore } from "./stores.ts";
import { newKey, type TestKey } from "./wallets.ts";
import { FakeWorld, type WorldOptions } from "./world.ts";

export interface Scenario {
  readonly world: FakeWorld;
  readonly solver: TestKey;
  readonly creator: TestKey;
  readonly bounty: BountyFixture;
  readonly store: ReturnType<typeof spyStore>;
  readonly commitDeadline: number;
  readonly revealDeadline: number;
  /** When reveals open. */
  readonly opensAt: number;
  readonly createdSlot: bigint;
}

export interface ScenarioOptions {
  readonly world?: WorldOptions;
  /** Seconds from the chain's clock to `commit_deadline`. Default 3,600. */
  readonly commitIn?: number;
  readonly revealWindow?: number;
  readonly maxWinners?: number;
  readonly asset?: 0 | 1 | 2;
  readonly prizePerWinner?: bigint;
  readonly store?: SolutionStore;
  readonly winners?: readonly number[];
  readonly claimed?: number;
  readonly refunded?: boolean;
  readonly commitCount?: number;
  /** Lamports of the Submission in `recoverRent` scenarios. */
  readonly submissionLamports?: bigint;
  /** Builds the wallet of `limitedScenario` from the key that must act. */
  readonly wallet?: (key: TestKey) => TransactionSigner;
}

export async function scenario(options: ScenarioOptions = {}): Promise<Scenario> {
  const world = new FakeWorld(options.world);
  const solver = await newKey();
  const creator = await newKey();
  const now = world.unix("confirmed");
  const commitDeadline = now + (options.commitIn ?? 3_600);
  const revealDeadline = commitDeadline + 60 + (options.revealWindow ?? 3_600);
  const bounty = await putBounty(world, {
    creator: creator.address,
    commitDeadline,
    revealDeadline,
    createdSlot: 777n,
    ...(options.maxWinners === undefined ? {} : { maxWinners: options.maxWinners }),
    ...(options.asset === undefined ? {} : { asset: options.asset }),
    ...(options.prizePerWinner === undefined ? {} : { prizePerWinner: options.prizePerWinner }),
    ...(options.winners === undefined ? {} : { winners: options.winners }),
    ...(options.claimed === undefined ? {} : { claimed: options.claimed }),
    ...(options.refunded === undefined ? {} : { refunded: options.refunded }),
    ...(options.commitCount === undefined ? {} : { commitCount: options.commitCount }),
  });
  const store = spyStore(options.store ?? createMemorySolutionStore(), world);
  return {
    world,
    solver,
    creator,
    bounty,
    store,
    commitDeadline,
    revealDeadline,
    opensAt: commitDeadline + 60,
    createdSlot: 777n,
  };
}

/** A client for the scenario's solver. */
export function clientFor(
  s: Scenario,
  extra: {
    wallet?: Parameters<typeof makeClient>[0]["wallet"];
    feePayer?: Parameters<typeof makeClient>[0]["wallet"];
    pollMs?: number;
    readRetries?: number;
    store?: SolutionStore;
  } = {},
) {
  return makeClient({
    world: s.world,
    wallet: extra.wallet ?? s.solver.signer,
    ...(extra.feePayer === undefined ? {} : { feePayer: extra.feePayer }),
    store: extra.store ?? s.store,
    pollMs: extra.pollMs ?? 1_000,
    ...(extra.readRetries === undefined ? {} : { readRetries: extra.readRetries }),
  });
}

/** A scenario in the reveal phase with the solver's Committed submission and its stored solution. */
export async function revealScenario(
  options: ScenarioOptions & { seq?: number; storeSolution?: boolean } = {},
): Promise<Scenario & { commitment: Uint8Array }> {
  const s = await scenario({ commitIn: -100, ...options });
  const commitment = await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A);
  await putSubmission(s.world, {
    bounty: s.bounty.address,
    solver: s.solver.address,
    commitment,
    seq: options.seq ?? 0,
    bountyCreatedSlot: s.createdSlot,
  });
  if (options.storeSolution !== false) {
    await s.store.inner.put({
      bounty: s.bounty.address,
      solver: s.solver.address,
      createdSlot: s.createdSlot,
      commitment,
      solution: SOLUTION_A,
      pending: [],
    });
  }
  return { ...s, commitment };
}

/** What each of the four actions with a limit of three signatures needs, ready to call. */
export type LimitedAction = "create" | "claim" | "close" | "recoverRent";

export async function limitedScenario(action: LimitedAction, extra: ScenarioOptions = {}) {
  const base = await scenario(
    action === "close" ? { commitIn: -4_000, ...extra } : { commitIn: 3_600, ...extra },
  );
  const { world, bounty } = base;
  const wallet = action === "close" ? base.creator : base.solver;
  const client = clientFor(base, { wallet: extra.wallet ? extra.wallet(wallet) : wallet.signer });
  const commitment = await commitmentOf(bounty.address, base.solver.address, SOLUTION_A);
  let run: (options?: Parameters<typeof client.sudokuBounty.claim>[1]) => Promise<unknown>;
  switch (action) {
    case "create":
      run = (options) =>
        client.sudokuBounty.createBounty(
          {
            board: Board.fromCells(GIVENS, 2),
            prize: { asset: "SOL", perWinner: 1_000_000n },
            winners: 2,
            schedule: { commitFor: 86_400, revealFor: 3_600 },
            id: 99n,
          },
          options,
        );
      break;
    case "claim":
      await putBounty(world, {
        creator: base.creator.address,
        commitDeadline: bounty.options.commitDeadline,
        revealDeadline: bounty.options.revealDeadline,
        winners: [0],
        createdSlot: base.createdSlot,
      });
      await putSubmission(world, {
        bounty: bounty.address,
        solver: base.solver.address,
        commitment,
        state: 2,
        seq: 0,
        bountyCreatedSlot: base.createdSlot,
      });
      run = (options) => client.sudokuBounty.claim({ bounty: bounty.address }, options);
      break;
    case "close":
      run = (options) => client.sudokuBounty.closeBounty({ bounty: bounty.address }, options);
      break;
    case "recoverRent":
      await putSubmission(world, {
        bounty: bounty.address,
        solver: base.solver.address,
        commitment,
        state: 1,
        seq: 0,
        bountyCreatedSlot: base.createdSlot,
        lamports: extra.submissionLamports ?? 1_500_000n,
      });
      world.setAccount(bounty.address, null);
      run = (options) => client.sudokuBounty.recoverRent({ bounty: bounty.address }, options);
      break;
  }
  return { ...base, client, run, wallet };
}
