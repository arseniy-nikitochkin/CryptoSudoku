// Spec 7.2 "A limit that is too low" over the LiteSVM transport (the runtime's own errors, with a
// limit forced low), and "What the wallet changed": the wallet signs alone before a separate fee
// payer that pays for a token account (6, row 31).

import {
  type Address,
  createClient,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  type KeyPairSigner,
  type Transaction,
  type TransactionModifyingSigner,
  type TransactionPartialSigner,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import { MEASURED_UNITS } from "../../src/fees.ts";
import {
  createMemorySolutionStore,
  type ProgressReport,
  sudokuBounty,
  WalletChangedTransactionError,
} from "../../src/index.ts";
import { makeAsset } from "../support/svm/assets.ts";
import { board, solution } from "../support/svm/boards.ts";
import { createWorld, NOW, SYSTEM } from "../support/svm/world.ts";

const SCHEDULE = { commitFor: 600, revealFor: 7_200 };

describe("M1: a reveal whose limit is forced too low, over LiteSVM (7.2 A limit that is too low)", () => {
  it("the runtime's out-of-compute error is recognised: one more signature, twice the limit, and the reveal lands", async () => {
    const world = await createWorld();
    const creator = await world.actor();
    const solver = await world.actor();
    const created = await world.client(creator).sudokuBounty.createBounty({
      board: board(4),
      prize: { asset: "SOL", perWinner: 1_000_000n },
      winners: 2,
      schedule: SCHEDULE,
    });
    const api = world.client(solver).sudokuBounty;
    await api.commit({ bounty: created.bounty, solution: solution(4) });
    world.setUnix(NOW + 660n);
    // The measured cost of a 16x16 reveal is about 43,100 units; the figure used for the limit is cut
    // to half, so the first limit is too low and twice that limit is enough.
    const measured = MEASURED_UNITS.reveal as unknown as Record<number, number>;
    const original = measured[4];
    measured[4] = 22_000;
    const reports: ProgressReport[] = [];
    try {
      await api.reveal(
        { bounty: created.bounty, claim: false },
        { onProgress: (r) => void reports.push(r) },
      );
    } finally {
      measured[4] = original as number;
    }
    const signed = reports.filter((r) => r.type === "signed");
    expect(signed).toHaveLength(2);
    expect((signed[1] as { computeUnitLimit: number }).computeUnitLimit).toBe(
      (signed[0] as { computeUnitLimit: number }).computeUnitLimit * 2,
    );
    const status = await world
      .readClient()
      .sudokuBounty.getStatus(created.bounty, { solver: solver.address });
    expect(status.solver?.submission?.state).toBe(2);
  });
});

describe("M4: the wallet signs alone before a separate fee payer that pays for a token account (7.2 What the wallet changed, 6 row 31)", () => {
  type Observed = {
    sponsorAsked: { walletSigned: boolean; hasTransfer: boolean }[];
    walletAsked: { sponsorSigned: boolean }[];
  };

  async function setup() {
    const world = await createWorld();
    const asset = await makeAsset(world, "spl");
    const creator = await world.actor();
    const solver = await world.actor();
    const sponsor = await world.actor();
    const attacker = await world.actor(0n);
    await asset.fund(creator.address, 1_000n);
    const created = await world.client(creator).sudokuBounty.createBounty({
      board: board(2),
      prize: asset.prize(100n),
      winners: 2,
      schedule: SCHEDULE,
    });
    await world.client(solver).sudokuBounty.commit({
      bounty: created.bounty,
      solution: solution(2),
    });
    world.setUnix(NOW + 660n);
    await world.client(solver).sudokuBounty.reveal({ bounty: created.bounty, claim: false });
    return { world, asset, creator, solver, sponsor, attacker, created };
  }

  function withSponsor(
    world: Awaited<ReturnType<typeof createWorld>>,
    key: KeyPairSigner,
    sponsorKey: KeyPairSigner,
    attacker: Address,
    adds: boolean,
  ) {
    const seen: Observed = { sponsorAsked: [], walletAsked: [] };
    const wallet: TransactionModifyingSigner = {
      address: key.address,
      async modifyAndSignTransactions(txs: readonly Transaction[]) {
        return Promise.all(
          txs.map(async (tx) => {
            seen.walletAsked.push({ sponsorSigned: tx.signatures[sponsorKey.address] != null });
            let out: Transaction = tx;
            if (adds) {
              const message = getCompiledTransactionMessageDecoder().decode(
                tx.messageBytes,
              ) as never as {
                staticAccounts: Address[];
                header: { numReadonlyNonSignerAccounts: number };
                instructions: {
                  programAddressIndex: number;
                  accountIndices?: number[];
                  data?: Uint8Array;
                }[];
              };
              const writableEnd =
                message.staticAccounts.length - message.header.numReadonlyNonSignerAccounts;
              const accounts = [
                ...message.staticAccounts.slice(0, writableEnd),
                attacker,
                ...message.staticAccounts.slice(writableEnd),
              ];
              const remap = (i: number) => (i >= writableEnd ? i + 1 : i);
              const instructions = message.instructions.map((ix) => ({
                ...ix,
                programAddressIndex: remap(ix.programAddressIndex),
                accountIndices: ix.accountIndices?.map(remap),
              }));
              let system = accounts.indexOf(SYSTEM);
              if (system < 0) {
                accounts.push(SYSTEM);
                system = accounts.length - 1;
              }
              const data = new Uint8Array(12);
              new DataView(data.buffer).setUint32(0, 2, true);
              new DataView(data.buffer).setBigUint64(4, 1_000_000_000n, true);
              instructions.push({
                programAddressIndex: system,
                accountIndices: [0, writableEnd],
                data,
              });
              out = {
                ...tx,
                messageBytes: getCompiledTransactionMessageEncoder().encode({
                  ...(message as object),
                  staticAccounts: accounts,
                  instructions,
                } as never) as Transaction["messageBytes"],
              };
            }
            const [signature] = await key.signTransactions([out as never]);
            return Object.freeze({
              ...out,
              signatures: { ...out.signatures, ...signature },
            }) as never;
          }),
        );
      },
    };
    const payer: TransactionPartialSigner = {
      address: sponsorKey.address,
      async signTransactions(txs) {
        for (const tx of txs) {
          const message = getCompiledTransactionMessageDecoder().decode(
            tx.messageBytes,
          ) as never as {
            staticAccounts: Address[];
          };
          seen.sponsorAsked.push({
            walletSigned: tx.signatures[key.address] != null,
            hasTransfer: message.staticAccounts.includes(attacker),
          });
        }
        return sponsorKey.signTransactions(txs);
      },
    };
    const client = createClient()
      .use((c) => ({ ...c, payer, identity: wallet }))
      .use(
        sudokuBounty({
          transport: world.transport,
          scheduler: world.scheduler,
          store: createMemorySolutionStore(),
          pollMs: 1,
        }),
      );
    return { client, seen };
  }

  it("a claim that creates the solver's token account: the wallet signs first and alone, then the fee payer once", async () => {
    const t = await setup();
    expect(t.world.exists((await t.asset.ata(t.solver.address)) as Address)).toBe(false);
    const { client, seen } = withSponsor(t.world, t.solver, t.sponsor, t.attacker.address, false);
    await client.sudokuBounty.claim({ bounty: t.created.bounty });
    expect(seen.walletAsked).toEqual([{ sponsorSigned: false }]);
    expect(seen.sponsorAsked).toEqual([{ walletSigned: true, hasTransfer: false }]);
    expect(t.world.exists((await t.asset.ata(t.solver.address)) as Address)).toBe(true);
  });

  it("a claim whose wallet adds a transfer from the fee payer: the fee payer is never asked, nothing is sent", async () => {
    const t = await setup();
    const sponsorBefore = t.world.lamportsOf(t.sponsor.address);
    const sentBefore = t.world.sent.length;
    const { client, seen } = withSponsor(t.world, t.solver, t.sponsor, t.attacker.address, true);
    const error = await client.sudokuBounty.claim({ bounty: t.created.bounty }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(WalletChangedTransactionError);
    expect(seen.sponsorAsked).toEqual([]);
    expect(t.world.sent).toHaveLength(sentBefore);
    expect(t.world.lamportsOf(t.sponsor.address)).toBe(sponsorBefore);
    expect(t.world.lamportsOf(t.attacker.address)).toBe(0n);
  });

  it("a close that creates the creator's token account: the wallet signs first and alone, then the fee payer once", async () => {
    const t = await setup();
    t.world.setUnix(BigInt(t.created.revealDeadline) + 10n);
    t.world.remove((await t.asset.ata(t.creator.address)) as Address);
    const { client, seen } = withSponsor(t.world, t.creator, t.sponsor, t.attacker.address, false);
    await client.sudokuBounty.closeBounty({ bounty: t.created.bounty });
    expect(seen.walletAsked).toEqual([{ sponsorSigned: false }]);
    expect(seen.sponsorAsked).toEqual([{ walletSigned: true, hasTransfer: false }]);
  });

  it("a close whose wallet adds a transfer from the fee payer: the fee payer is never asked, nothing is sent", async () => {
    const t = await setup();
    t.world.setUnix(BigInt(t.created.revealDeadline) + 10n);
    t.world.remove((await t.asset.ata(t.creator.address)) as Address);
    const sponsorBefore = t.world.lamportsOf(t.sponsor.address);
    const sentBefore = t.world.sent.length;
    const { client, seen } = withSponsor(t.world, t.creator, t.sponsor, t.attacker.address, true);
    const error = await client.sudokuBounty.closeBounty({ bounty: t.created.bounty }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(WalletChangedTransactionError);
    expect(seen.sponsorAsked).toEqual([]);
    expect(t.world.sent).toHaveLength(sentBefore);
    expect(t.world.lamportsOf(t.sponsor.address)).toBe(sponsorBefore);
  });
});
