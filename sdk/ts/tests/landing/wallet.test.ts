/**
 * Spec 7.2 "What the wallet changed" and 7.3: the SDK signs through the wallet
 * and sends the result itself.
 */

import { describe, expect, it } from "vitest";
import {
  createMemorySolutionStore,
  createSudokuBountyClient,
  SigningFailedError,
  TransactionFailedError,
  WalletChangedBlockhashError,
  WalletRequiredError,
  WalletUnsupportedError,
} from "../../src/index.ts";
import { of, recorder, rejection, SOLUTION_A } from "../support/fake/fixtures.ts";
import {
  clientFor,
  type LimitedAction,
  limitedScenario,
  revealScenario,
  scenario,
} from "../support/fake/scenario.ts";
import {
  chain,
  modifyingWallet,
  partialWallet,
  replaceBlockhash,
  replaceLimit,
  replacePrice,
  sendOnlyWallet,
  type WalletProbe,
} from "../support/fake/wallets.ts";
import { priorityLamports } from "../support/fake/wire.ts";
import { bySigning } from "../support/fake/world.ts";

type Scn = Awaited<ReturnType<typeof scenario>>;
const commit = (
  s: Scn,
  wallet: NonNullable<Parameters<typeof clientFor>[1]>["wallet"],
  options = {},
) =>
  clientFor(s, { wallet }).sudokuBounty.commit(
    { bounty: s.bounty.address, solution: SOLUTION_A },
    options,
  );

describe("a wallet that replaces the blockhash", () => {
  it("gets nothing sent and a typed error, because the expiry could not be known", async () => {
    const s = await scenario();
    const other = s.world.blockhashAtHeight(s.world.processedHeight + 900n);
    const wallet = modifyingWallet(s.solver, { mutate: replaceBlockhash(other) });
    const error = await rejection(commit(s, wallet));
    expect(error).toBeInstanceOf(WalletChangedBlockhashError);
    expect((error as WalletChangedBlockhashError).returned).toBe(other);
    expect(s.world.sent).toHaveLength(0);
  });

  it("is refused on a later signature too, with nothing new sent", async () => {
    const s = await scenario();
    const other = s.world.blockhashAtHeight(s.world.processedHeight + 5_000n);
    let signings = 0;
    const wallet = modifyingWallet(s.solver, {
      mutate: (compiled) => (++signings === 2 ? replaceBlockhash(other)(compiled) : compiled),
    });
    s.world.policy = () => ({ kind: "drop" });
    const error = await rejection(commit(s, wallet));
    expect(error).toBeInstanceOf(WalletChangedBlockhashError);
    expect(s.world.signatures).toHaveLength(1);
  });
});

describe("a wallet that changes the fee", () => {
  it("has its transaction sent as returned, and the reported fee is the real one", async () => {
    const s = await scenario();
    const wallet = modifyingWallet(s.solver, {
      mutate: chain(replacePrice(50_000n), replaceLimit(12_345)),
    });
    const { reports, onProgress } = recorder();
    const result = await commit(s, wallet, { onProgress });
    const sent = s.world.sent[0]?.parsed;
    expect(sent?.priceMicroLamports).toBe(50_000n);
    expect(sent?.computeUnitLimit).toBe(12_345);
    const real = 5_000n + priorityLamports(50_000n, 12_345);
    expect(result.transaction?.feeLamports).toBe(real);
    const [signed] = of(reports, "signed");
    expect(signed?.priceMicroLamports).toBe(50_000n);
    expect(signed?.computeUnitLimit).toBe(12_345);
    expect(signed?.feeLamports).toBe(real);
    // The signature reported is the one of the transaction that was sent.
    expect(signed?.signature).toBe(s.world.sent[0]?.signature);
  });

  it("is sent as returned also when it lowers the price below what the SDK asked", async () => {
    const s = await scenario();
    const wallet = modifyingWallet(s.solver, { mutate: replacePrice(1n) });
    await commit(s, wallet);
    expect(s.world.sent[0]?.parsed.priceMicroLamports).toBe(1n);
  });
});

describe("a wallet that refuses", () => {
  it("the first signature ends the call with a signing error, sends nothing, and is not an unknown outcome", async () => {
    const s = await scenario();
    const { reports, onProgress } = recorder();
    const wallet = partialWallet(s.solver, {
      refuse: () => new Error("User rejected the request"),
    });
    const error = await rejection(commit(s, wallet, { onProgress }));
    expect(error).toBeInstanceOf(SigningFailedError);
    expect(s.world.sent).toHaveLength(0);
    const [failed] = of(reports, "failed");
    expect(failed?.stage).toBe("signature");
    expect(failed?.landed).toBe(false);
    expect(of(reports, "outcome").at(-1)?.outcome).toBe("failed");
  });

  it("a later signature (after the first expired) ends the call with a signing error and no new transaction", async () => {
    const s = await scenario();
    const probe: WalletProbe = { asked: 0, returned: [] };
    const wallet = partialWallet(s.solver, {
      probe,
      refuse: (nth) => (nth === 2 ? new Error("User rejected the request") : null),
    });
    s.world.policy = () => ({ kind: "drop" });
    const error = await rejection(commit(s, wallet));
    expect(error).toBeInstanceOf(SigningFailedError);
    expect(probe.asked).toBe(2);
    expect(s.world.signatures).toHaveLength(1);
    // The first version was proven expired before the wallet was asked again.
    const first = s.world.sent[0];
    expect(s.world.heightAt("finalized")).toBeGreaterThan(first?.lastValidBlockHeight ?? 0n);
  });

  it("a wallet that returns a transaction without its signature is a signing error", async () => {
    const s = await scenario();
    const wallet = {
      address: s.solver.address,
      signTransactions: async (txs: readonly unknown[]) => txs.map(() => ({})),
    };
    const error = await rejection(commit(s, wallet as never));
    expect(error).toBeInstanceOf(SigningFailedError);
    expect(s.world.sent).toHaveLength(0);
  });
});

describe("a wallet that can only sign and send", () => {
  const ACTIONS: LimitedAction[] = ["create", "claim", "close", "recoverRent"];

  it.each(ACTIONS)("refuses %s with a typed error and sends nothing", async (action) => {
    const probe: WalletProbe = { asked: 0, returned: [] };
    const s = await limitedScenario(action, { wallet: (key) => sendOnlyWallet(key, probe).wallet });
    const error = await rejection(s.run());
    expect(error).toBeInstanceOf(WalletUnsupportedError);
    expect(s.world.sent).toHaveLength(0);
    expect(probe.asked).toBe(0);
  });

  it("refuses a commit and a reveal when they are about to sign", async () => {
    const probe: WalletProbe = { asked: 0, returned: [] };
    const s = await scenario();
    const { wallet } = sendOnlyWallet(s.solver, probe);
    const error = await rejection(commit(s, wallet));
    expect(error).toBeInstanceOf(WalletUnsupportedError);

    const r = await revealScenario();
    const { wallet: w2 } = sendOnlyWallet(r.solver, probe);
    const error2 = await rejection(
      clientFor(r, { wallet: w2 }).sudokuBounty.reveal({ bounty: r.bounty.address }),
    );
    expect(error2).toBeInstanceOf(WalletUnsupportedError);
    expect(probe.asked).toBe(0);
    expect(s.world.sent).toHaveLength(0);
    expect(r.world.sent).toHaveLength(0);
  });

  it("is accepted for reading: getStatus, listBounties and listSubmissions work", async () => {
    const s = await revealScenario();
    const { wallet } = sendOnlyWallet(s.solver);
    const client = clientFor(s, { wallet });
    const status = await client.sudokuBounty.getStatus(s.bounty.address);
    expect(status.solver?.solver).toBe(s.solver.address);
    expect(status.solver?.submission?.seq).toBe(0);
    const listed = await client.sudokuBounty.listBounties();
    expect(listed.map((b) => b.bounty)).toEqual([s.bounty.address]);
    const subs = await client.sudokuBounty.listSubmissions({ bounty: s.bounty.address });
    expect(subs).toHaveLength(1);
  });
});

describe("no wallet", () => {
  it("reading works and getStatus leaves out the caller's submission", async () => {
    const s = await revealScenario();
    const client = clientFor(s, {});
    const bare = (await import("../support/fake/fixtures.ts")).makeClient({ world: s.world });
    const status = await bare.sudokuBounty.getStatus(s.bounty.address);
    expect(status.solver).toBeUndefined();
    expect((await bare.sudokuBounty.listBounties()).length).toBe(1);
    expect(client).toBeDefined();
  });

  it("acting fails with WalletRequiredError and sends nothing", async () => {
    const s = await scenario();
    const bare = (await import("../support/fake/fixtures.ts")).makeClient({ world: s.world });
    const error = await rejection(
      bare.sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(error).toBeInstanceOf(WalletRequiredError);
    expect(s.world.sent).toHaveLength(0);
  });
});

describe("createSudokuBountyClient (the shortcut of spec 7.3)", () => {
  it("passes the wallet to the client, so an action signs and sends with it", async () => {
    const s = await scenario();
    const client = await createSudokuBountyClient({
      wallet: s.solver.signer,
      transport: s.world,
      scheduler: s.world,
      store: createMemorySolutionStore(),
      pollMs: 1_000,
    });
    const result = await client.sudokuBounty.commit({
      bounty: s.bounty.address,
      solution: SOLUTION_A,
    });
    expect(result.transaction?.signatures).toHaveLength(1);
    expect(s.world.sent[0]?.parsed.feePayer).toBe(s.solver.address);
  });

  it("works for reading with no wallet", async () => {
    const s = await scenario();
    const client = await createSudokuBountyClient({
      transport: s.world,
      scheduler: s.world,
      store: createMemorySolutionStore(),
    });
    const status = await client.sudokuBounty.getStatus(s.bounty.address);
    expect(status.solver).toBeUndefined();
  });
});

describe("a landed error and a refused first signature are different from a wallet that cannot be used", () => {
  it("a landed error is TransactionFailedError, not a wallet error", async () => {
    const s = await scenario();
    s.world.policy = bySigning([
      { kind: "land", err: { raw: {}, instructionIndex: 2, customCode: 6014, summary: "x" } },
    ]);
    const error = await rejection(commit(s, s.solver.signer));
    expect(error).toBeInstanceOf(TransactionFailedError);
  });
});
