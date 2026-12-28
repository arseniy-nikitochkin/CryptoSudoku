// The composed form of spec 7.3 (createClient().use(...).use(sudokuBounty())) and the shortcut
// createSudokuBountyClient behave the same; wallet, fee payer and no wallet.

import { type Address, createClient, generateKeyPairSigner } from "@solana/kit";
import { signer } from "@solana/kit-plugin-signer";
import { describe, expect, it } from "vitest";
import {
  createMemorySolutionStore,
  createSudokuBountyClient,
  sudokuBounty,
  WalletRequiredError,
} from "../../src/index.ts";
import { board, solution } from "../support/svm/boards.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import { createWorld, NOW, PROGRAM_ID, type World } from "../support/svm/world.ts";

const SCHEDULE = { commitFor: 600, revealFor: 7_200 };

/** The shortcut, over the world's transport. */
async function shortcut(
  world: World,
  wallet?: Awaited<ReturnType<World["actor"]>>,
  feePayer?: Awaited<ReturnType<World["actor"]>>,
) {
  return createSudokuBountyClient({
    transport: world.transport,
    scheduler: world.scheduler,
    store: createMemorySolutionStore(),
    pollMs: 1,
    ...(wallet ? { wallet } : {}),
    ...(feePayer ? { feePayer } : {}),
  });
}

/** The composed form of 7.3: a signer plugin, then the SDK plugin. */
function composed(world: World, wallet: Awaited<ReturnType<World["actor"]>>) {
  return createClient()
    .use(signer(wallet))
    .use(
      sudokuBounty({
        transport: world.transport,
        scheduler: world.scheduler,
        store: createMemorySolutionStore(),
        pollMs: 1,
      }),
    );
}

describe("createSudokuBountyClient", () => {
  it("a whole signing action through { transport, wallet }: the wallet is the creator and pays its own fee", async () => {
    const world = await createWorld();
    const wallet = await world.actor();
    const client = await shortcut(world, wallet);
    expect(client.sudokuBounty.programAddress).toBe(PROGRAM_ID);
    const before = world.lamportsOf(wallet.address);
    const created = await client.sudokuBounty.createBounty({
      board: board(2),
      prize: { asset: "SOL", perWinner: 1_000_000n },
      winners: 2,
      schedule: SCHEDULE,
    });
    const status = await client.sudokuBounty.getStatus(created.bounty);
    expect(status.account.creator).toBe(wallet.address);
    // The wallet paid the deposit, the rent, and the fee the SDK reported, and one signature.
    expect(before - world.lamportsOf(wallet.address)).toBe(
      2_000_000n + world.rent(536) + created.feeLamports,
    );
    expect(created.feeLamports).toBeGreaterThanOrEqual(5_000n);
    expect(world.sent.at(-1)?.signatureCount).toBe(1);
  });

  it("with a separate feePayer: the wallet acts, the fee payer only pays fees", async () => {
    const world = await createWorld();
    const wallet = await world.actor();
    const feePayer = await world.actor(10_000_000_000n);
    const client = await shortcut(world, wallet, feePayer);
    const before = world.lamportsOf(wallet.address);
    const payerBefore = world.lamportsOf(feePayer.address);
    const created = await client.sudokuBounty.createBounty({
      board: board(2),
      prize: { asset: "SOL", perWinner: 1_000_000n },
      winners: 2,
      schedule: SCHEDULE,
    });
    expect((await client.sudokuBounty.getStatus(created.bounty)).account.creator).toBe(
      wallet.address,
    );
    expect(before - world.lamportsOf(wallet.address)).toBe(2_000_000n + world.rent(536));
    expect(payerBefore - world.lamportsOf(feePayer.address)).toBe(created.feeLamports);
    expect(world.sent.at(-1)?.signatureCount).toBe(2);
    // A commit by the same arrangement: the wallet is the solver.
    const solverWallet = await world.actor();
    const solverClient = await shortcut(world, solverWallet, feePayer);
    const commit = await solverClient.sudokuBounty.commit({
      bounty: created.bounty,
      solution: solution(2),
    });
    expect(commit.seq).toBe(0);
    const sub = (await solverClient.sudokuBounty.getStatus(created.bounty)).solver;
    expect(sub?.solver).toBe(solverWallet.address);
  });

  it("with no wallet: reads work, getStatus leaves out the caller's submission, an action throws the typed error", async () => {
    const world = await createWorld();
    const creator = await world.actor();
    const created = await world.client(creator).sudokuBounty.createBounty({
      board: board(2),
      prize: { asset: "SOL", perWinner: 1_000_000n },
      winners: 1,
      schedule: SCHEDULE,
    });
    const client = await shortcut(world);
    const status = await client.sudokuBounty.getStatus(created.bounty);
    expect(status.phase).toBe("commit");
    expect(status.solver).toBeUndefined();
    expect((await client.sudokuBounty.listBounties()).map((b) => b.bounty)).toEqual([
      created.bounty,
    ]);
    expect(await client.sudokuBounty.listSubmissions({ bounty: created.bounty })).toEqual([]);
    const sent = world.sent.length;
    await rejectsWith(
      client.sudokuBounty.commit({ bounty: created.bounty, solution: solution(2) }),
      WalletRequiredError,
    );
    await rejectsWith(
      client.sudokuBounty.createBounty({
        board: board(2),
        prize: { asset: "SOL", perWinner: 1n },
        winners: 1,
        schedule: SCHEDULE,
      }),
      WalletRequiredError,
    );
    await rejectsWith(
      client.sudokuBounty.instructions.commit({ bounty: created.bounty, solution: solution(2) }),
      WalletRequiredError,
    );
    expect(() => (client as unknown as { payer: unknown }).payer).toThrow(WalletRequiredError);
    expect(world.sent.length).toBe(sent);
  });

  it("a fee payer without a wallet never acts (spec 7.3)", async () => {
    const world = await createWorld();
    const creator = await world.actor();
    const created = await world.client(creator).sudokuBounty.createBounty({
      board: board(2),
      prize: { asset: "SOL", perWinner: 1_000_000n },
      winners: 1,
      schedule: SCHEDULE,
    });
    const feePayer = await world.actor();
    const client = await shortcut(world, undefined, feePayer);
    const sent = world.sent.length;
    const before = world.lamportsOf(feePayer.address);
    // Reads still work.
    expect((await client.sudokuBounty.getStatus(created.bounty)).solver).toBeUndefined();
    await rejectsWith(
      client.sudokuBounty.commit({ bounty: created.bounty, solution: solution(2) }),
      WalletRequiredError,
    );
    await rejectsWith(
      client.sudokuBounty.closeBounty({ bounty: created.bounty }),
      WalletRequiredError,
    );
    expect(world.sent.length).toBe(sent);
    expect(world.lamportsOf(feePayer.address)).toBe(before);
    expect(world.dataOf(created.bounty)).toBeDefined();
  });
});

describe("composed client and shortcut behave the same", () => {
  /** Plays one scenario and returns what it saw, with addresses replaced by roles. */
  async function play(
    balances: boolean,
    make: (
      world: World,
      wallet: Awaited<ReturnType<World["actor"]>>,
    ) => Promise<{ sudokuBounty: Awaited<ReturnType<typeof shortcut>>["sudokuBounty"] }>,
  ) {
    const world = await createWorld();
    const creator = await world.actor();
    const solver = await world.actor();
    const c = await make(world, creator);
    const s = await make(world, solver);
    const roles = new Map<Address, string>([
      [creator.address, "creator"],
      [solver.address, "solver"],
    ]);
    const out: unknown[] = [];
    const created = await c.sudokuBounty.createBounty({
      board: board(3),
      prize: { asset: "SOL", perWinner: 2_000_000n },
      winners: 2,
      schedule: SCHEDULE,
      id: 31n,
    });
    roles.set(created.bounty, "bounty");
    out.push({
      id: created.id,
      commit: created.commitDeadline - Number(NOW),
      reveal: created.revealDeadline - Number(NOW),
      prize: created.prizePerWinner,
      split: created.split,
    });
    const commit = await s.sudokuBounty.commit({ bounty: created.bounty, solution: solution(3) });
    out.push({ seq: commit.seq, again: commit.alreadyCommitted, storage: commit.storage });
    world.setUnix(NOW + 660n);
    const reveal = await s.sudokuBounty.reveal({ bounty: created.bounty });
    out.push({
      seq: reveal.seq,
      claimed: reveal.claimed,
      prize: reveal.prize,
      skipped: reveal.claimSkipped,
    });
    if (balances)
      out.push(await Promise.all([creator, solver].map(async (w) => world.lamportsOf(w.address))));
    world.setUnix(NOW + 600n + 60n + 7_200n);
    const closed = await c.sudokuBounty.closeBounty({ bounty: created.bounty });
    out.push({ refunded: closed.refunded, closed: closed.closed, unpaid: closed.unpaidWinners });
    return JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));
  }

  it("the same results, balances and errors", async () => {
    // The relayer pays in both, so that balances do not depend on the compute limit (which depends on the bump).
    const viaShortcut = await play(true, async (world, wallet) =>
      shortcut(world, wallet, world.relayer as never),
    );
    const viaPlugin = await play(true, async (world, wallet) => world.client(wallet) as never);
    // The signer-plugin form (one wallet for both roles) gives the same results too, apart from fees.
    const noBalances = await play(false, async (world, wallet) => composed(world, wallet) as never);
    const shortcutNoBalances = await play(false, async (world, wallet) => shortcut(world, wallet));
    expect(noBalances).toBe(shortcutNoBalances);
    expect(viaPlugin).toBe(viaShortcut);
    // The shortcut's own fees come from the wallet; the composed client without a payer plugin pays from the signer too.
    expect(viaShortcut).toContain('"claimed":true');
  });

  it("the composed form without a wallet reads and refuses actions with the same typed error", async () => {
    const world = await createWorld();
    const client = createClient().use(
      sudokuBounty({
        transport: world.transport,
        scheduler: world.scheduler,
        store: createMemorySolutionStore(),
      }),
    );
    expect(await client.sudokuBounty.listBounties()).toEqual([]);
    const nobody = (await generateKeyPairSigner()).address;
    await rejectsWith(
      client.sudokuBounty.commit({ bounty: nobody, solution: solution(2) }),
      WalletRequiredError,
    );
  });
});
