/**
 * Token bounties through the gateway (spec 5.6, 9 "Token matrix"): SPL Token,
 * plain Token-2022, Token-2022 with allowed extensions, and one mint per
 * rejected extension. The simulation cannot create real mints, so rejected
 * mints are added to its world with the extension list the spec names.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Address, Signer } from "../../src/chain/index.ts";
import {
  ALLOWED_MINT_EXTENSIONS,
  REJECTED_MINT_EXTENSIONS,
  type TokenAsset,
} from "../../src/chain/index.ts";
import {
  addMint,
  boot,
  createInput,
  expectProgramError,
  puzzle,
  type Sim,
} from "../helpers/sim.ts";

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
});
afterEach(() => sim.gw.dispose());

async function seeded(symbol: string): Promise<TokenAsset> {
  const asset = (await sim.gw.listAssets()).find((a) => a.kind !== "sol" && a.symbol === symbol);
  if (!asset || asset.kind === "sol") throw new Error(`no ${symbol}`);
  return asset;
}

async function tokenBalance(who: Signer, mint: Address): Promise<bigint> {
  const balances = await sim.gw.getBalances(who.address);
  return balances.tokens.find((t) => t.asset.mint === mint)?.amount ?? 0n;
}

const schedule = { commitFor: 100, revealFor: 3_600 } as const;

describe("a token bounty from creation to close", () => {
  for (const [symbol, program] of [
    ["tUSD", "spl-token"],
    ["ZEN", "token-2022"],
  ] as const) {
    it(`${symbol} on ${program}: deposit, payout with token account creation, refund and vault close`, async () => {
      const asset = await seeded(symbol);
      expect(asset.kind).toBe(program);
      const prize = 10n * 10n ** BigInt(asset.decimals);
      const creator = await sim.signer();
      const [a, b] = [await sim.signer(), await sim.signer()];
      const p = puzzle(2, 21);
      const start = await tokenBalance(creator, asset.mint);

      const made = await sim.gw.createBounty(
        {
          boxSide: 2,
          givens: p.givens,
          prize: { mint: asset.mint, perWinner: prize },
          winners: 3,
          schedule,
        },
        { signer: creator },
      );
      expect(await tokenBalance(creator, asset.mint)).toBe(start - 3n * prize);
      const view = await sim.gw.getBounty(made.bounty);
      expect(view?.account.asset).toBe(program === "spl-token" ? 1 : 2);
      expect(view?.account.mint).toBe(asset.mint);
      const vault = sim.gw.world.tokenAccounts.get(view?.account.vault as string);
      expect(vault).toMatchObject({ amount: 3n * prize, owner: made.bounty, mint: asset.mint });
      // The pool sits in the vault; the Bounty account holds only rent.
      expect(sim.gw.world.lamports.get(made.bounty)).toBe((128n + 536n) * 6_960n);

      for (const who of [a, b])
        await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: who });
      await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
      const before = await tokenBalance(a, asset.mint);
      const result = await sim.gw.reveal({ bounty: made.bounty }, { signer: a });
      expect(result).toMatchObject({ seq: 0, winner: true, claimed: true, prize });
      expect(await tokenBalance(a, asset.mint)).toBe(before + prize);
      await sim.gw.reveal({ bounty: made.bounty }, { signer: b });
      expect(sim.gw.world.tokenAccounts.get(vault?.address as string)?.amount).toBe(prize);

      await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
      const creatorBefore = await tokenBalance(creator, asset.mint);
      const closed = await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator });
      expect(closed).toMatchObject({ refunded: prize, closed: true });
      expect(await tokenBalance(creator, asset.mint)).toBe(creatorBefore + prize);
      expect(sim.gw.world.tokenAccounts.has(vault?.address as string)).toBe(false);
      expect(sim.gw.world.bounties.has(made.bounty)).toBe(false);
    });
  }

  it("a token prize above the creator's balance is refused by the program (TokenInsufficientFunds)", async () => {
    const asset = await seeded("tUSD");
    const creator = await sim.signer();
    const p = puzzle(2, 21);
    await expectProgramError(
      sim.gw.createBounty(
        {
          boxSide: 2,
          givens: p.givens,
          prize: { mint: asset.mint, perWinner: 10_000_000_000n },
          winners: 1,
          schedule,
        },
        { signer: creator, unchecked: true },
      ),
      { error: "TokenInsufficientFunds", checkId: "deposit", instruction: "create_bounty_token" },
    );
  });

  it("the final close works when nothing is left to transfer (no token account needed for the creator)", async () => {
    const asset = await seeded("tUSD");
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 21);
    const made = await sim.gw.createBounty(
      {
        boxSide: 2,
        givens: p.givens,
        prize: { mint: asset.mint, perWinner: 1_000_000n },
        winners: 1,
        schedule,
      },
      { signer: creator },
    );
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await sim.gw.reveal({ bounty: made.bounty }, { signer: solver });
    // Remove the creator's token account: the close transfers nothing, so it must still work.
    const accountOf = (await sim.gw.getBalances(creator.address)).tokens.find(
      (t) => t.asset.mint === asset.mint,
    );
    if (accountOf) sim.gw.world.tokenAccounts.delete(accountOf.account);
    expect(await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator })).toMatchObject({
      closed: true,
      refunded: 0n,
    });
  });
});

describe("the token matrix of spec 9", () => {
  it("lists an SPL Token mint, a plain Token-2022 mint, and one with allowed extensions", async () => {
    const plain = addMint(sim, { program: "token-2022", symbol: "PLAIN22" });
    const spl = await seeded("tUSD");
    const ext = await seeded("ZEN");
    expect(spl.kind).toBe("spl-token");
    expect(plain.extensions).toEqual([]);
    expect(
      ext.extensions.every((e) => (ALLOWED_MINT_EXTENSIONS as readonly string[]).includes(e)),
    ).toBe(true);
    expect(ext.extensions.length).toBeGreaterThan(0);
  });

  it("accepts a plain Token-2022 mint", async () => {
    const mint = addMint(sim, { program: "token-2022", symbol: "PLAIN22" });
    const creator = await sim.signer();
    await sim.gw.simulation.mintTestTokens(creator.address, mint.address, 100_000_000n);
    const p = puzzle(2, 22);
    const made = await sim.gw.createBounty(
      {
        boxSide: 2,
        givens: p.givens,
        prize: { mint: mint.address, perWinner: 1_000_000n },
        winners: 2,
        schedule,
      },
      { signer: creator },
    );
    expect((await sim.gw.getBounty(made.bounty))?.account.asset).toBe(2);
  });

  for (const ext of REJECTED_MINT_EXTENSIONS) {
    it(`${ext}: refused early, and by the program when sent unchecked (UnsupportedMintExtension)`, async () => {
      const mint = addMint(sim, {
        program: "token-2022",
        symbol: `R${ext}`.slice(0, 20),
        extensions: [ext],
      });
      const creator = await sim.signer();
      await sim.gw.simulation.mintTestTokens(creator.address, mint.address, 100_000_000n);
      const p = puzzle(2, 22);
      const input = createInput(p, { prize: { mint: mint.address, perWinner: 1_000_000n } });
      const built = () =>
        sim.events.filter((e) => e.type === "tx.built" && e.label === "create-bounty").length;
      const before = built();
      await expect(sim.gw.createBounty(input, { signer: creator })).rejects.toMatchObject({
        detail: { kind: "precheck", error: "UnsupportedMintExtension", checkId: "mint-extensions" },
      });
      expect(built()).toBe(before);
      await expectProgramError(sim.gw.createBounty(input, { signer: creator, unchecked: true }), {
        error: "UnsupportedMintExtension",
        checkId: "mint-extensions",
        instruction: "create_bounty_token",
      });
      expect((await sim.gw.listBounties({ creator: creator.address })).length).toBe(0);
      // The asset itself says what is wrong, for the creator form.
      const asset = await sim.gw.getAsset(mint.address);
      expect(asset?.extensions).toContain(ext);
    });
  }

  it("the seeded FEE mint (TransferFeeConfig) is refused", async () => {
    const fee = await seeded("FEE");
    const creator = await sim.signer();
    await expect(
      sim.gw.createBounty(
        createInput(puzzle(2, 1), { prize: { mint: fee.mint, perWinner: 1_000_000n } }),
        { signer: creator },
      ),
    ).rejects.toMatchObject({ detail: { error: "UnsupportedMintExtension" } });
  });
});
