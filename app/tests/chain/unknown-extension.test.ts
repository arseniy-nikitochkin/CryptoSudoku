/**
 * A Token-2022 extension outside the allowlist of spec 5.6, including one this
 * client has never heard of (`unknown:<n>`, an extension added to Token-2022
 * later): "the program ... rejects any entry it does not recognize". The
 * client's early check (7.2) and the program refuse it, and the app's mint
 * warning names it (8).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assetWarnings,
  type MintExtension,
  type TokenAsset,
  unknownMintExtension,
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

const lists: [string, MintExtension[]][] = [
  ["alone", ["unknown:99"]],
  ["beside allowed extensions", ["MetadataPointer", "unknown:3", "TokenMetadata"]],
  ["beside a rejected one", ["Pausable", "unknown:0"]],
];

describe("an extension outside the allowlist, unrecognised ones included", () => {
  for (const [name, extensions] of lists) {
    it(`${name}: refused early, and by the program when sent unchecked`, async () => {
      const mint = addMint(sim, {
        program: "token-2022",
        symbol: `U${name.length}`,
        extensions,
      });
      const creator = await sim.signer();
      await sim.gw.simulation.mintTestTokens(creator.address, mint.address, 100_000_000n);
      const input = createInput(puzzle(2, 22), {
        prize: { mint: mint.address, perWinner: 1_000_000n },
      });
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
      expect(await sim.gw.listBounties({ creator: creator.address })).toHaveLength(0);
    });
  }

  it("the same mint with only allowed extensions is accepted", async () => {
    const mint = addMint(sim, {
      program: "token-2022",
      symbol: "OKX",
      extensions: ["MetadataPointer", "TokenMetadata"],
    });
    const creator = await sim.signer();
    await sim.gw.simulation.mintTestTokens(creator.address, mint.address, 100_000_000n);
    const made = await sim.gw.createBounty(
      createInput(puzzle(2, 22), { prize: { mint: mint.address, perWinner: 1_000_000n } }),
      { signer: creator },
    );
    expect((await sim.gw.getBounty(made.bounty))?.account.asset).toBe(2);
  });

  it("the unknown extension is reported by the gateway as read", async () => {
    const mint = addMint(sim, {
      program: "token-2022",
      symbol: "UNK",
      extensions: [unknownMintExtension(77)],
    });
    expect((await sim.gw.getAsset(mint.address))?.extensions).toEqual(["unknown:77"]);
  });
});

describe("the warning", () => {
  const asset = (extensions: MintExtension[]): TokenAsset =>
    ({
      kind: "token-2022",
      symbol: "T",
      name: "T",
      decimals: 6,
      mint: "11111111111111111111111111111112",
      freezeAuthority: null,
      closeAuthority: null,
      extensions,
      wellKnown: true,
      simulated: true,
    }) as unknown as TokenAsset;

  it("names every extension outside the allowlist, the unknown one too, and not the allowed ones", () => {
    const warnings = assetWarnings(asset(["MetadataPointer", "unknown:99", "Pausable"]));
    expect(warnings).toEqual([
      {
        kind: "rejected-extensions",
        mint: "11111111111111111111111111111112",
        extensions: ["unknown:99", "Pausable"],
      },
    ]);
  });

  it("is absent when every extension is allowed", () => {
    expect(
      assetWarnings(asset(["MetadataPointer", "TokenMetadata", "MintCloseAuthority"])),
    ).toEqual([]);
  });

  it("appears in a bounty's status when its mint carries one", async () => {
    const mint = addMint(sim, { program: "token-2022", symbol: "LATE", extensions: [] });
    const creator = await sim.signer();
    await sim.gw.simulation.mintTestTokens(creator.address, mint.address, 100_000_000n);
    const made = await sim.gw.createBounty(
      createInput(puzzle(2, 22), { prize: { mint: mint.address, perWinner: 1_000_000n } }),
      { signer: creator },
    );
    mint.extensions.push("unknown:42");
    const status = await sim.gw.getBountyStatus(made.bounty);
    expect(status?.warnings).toContainEqual({
      kind: "rejected-extensions",
      mint: mint.address,
      extensions: ["unknown:42"],
    });
  });
});
