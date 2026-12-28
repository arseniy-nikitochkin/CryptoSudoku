/**
 * Spec 8 "Devnet", "Tokens" and 7.2 "Asset detection": only a mint on the app's
 * list is shown by a name and symbol; any other gets its shortened address as
 * symbol and an empty name, whatever its metadata says, because anyone can give
 * a mint any name. A mint with an extension outside the allowed list is refused
 * before anything is signed (spec 5.6, 9 token matrix).
 */

import { generateKeyPairSigner } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_EXTENSIONS,
  EXT,
  extension,
  REJECTED_EXTENSIONS,
  rawExtension,
} from "../../../sdk/ts/tests/support/svm/mints.ts";
import { SPL_TOKEN, TOKEN_2022 } from "../../../sdk/ts/tests/support/svm/world.ts";
import { shortAddress } from "../../src/chain/addresses.ts";
import { ChainError } from "../../src/chain/errors.ts";
import { adapterWorld, createInput, rejection, setupAdapterEnv } from "../helpers/adapter/world.ts";

setupAdapterEnv();

const enc = new TextEncoder();
const u32 = (n: number) =>
  Uint8Array.of(n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255);
const text = (s: string) => {
  const bytes = enc.encode(s);
  const out = new Uint8Array(4 + bytes.length);
  out.set(u32(bytes.length), 0);
  out.set(bytes, 4);
  return out;
};
function metadata(name: string, symbol: string, uri: string) {
  const parts = [new Uint8Array(64), text(name), text(symbol), text(uri), u32(0)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return rawExtension(EXT.TokenMetadata, out);
}

describe("an unlisted mint is shown by its address", () => {
  for (const [name, symbol] of [
    ["USD Coin", "USDC"],
    ["Wrapped SOL", "SOL"],
    ["", ""],
  ] as const) {
    it(`metadata "${name}" / "${symbol}" is not shown, by getAsset and in a bounty`, async () => {
      const w = await adapterWorld();
      const { mint, authority } = await w.base.createRawMint(TOKEN_2022, {
        decimals: 6,
        extensions: [metadata(name, symbol, "https://example.invalid/m.json")],
      });
      const gw = w.gateway();
      const asset = await gw.getAsset(mint);
      expect(asset).not.toBeNull();
      expect(asset?.symbol).toBe(shortAddress(mint));
      expect(asset?.name).toBe("");
      expect(asset?.wellKnown).toBe(false);
      expect(asset?.extensions).toContain("TokenMetadata");
      expect(await gw.listAssets()).not.toContainEqual(expect.objectContaining({ mint }));

      const creator = await w.actor("creator");
      await w.base.tokenAccount(TOKEN_2022, mint, creator.address, {
        authority,
        amount: 100_000_000n,
      });
      const created = await gw.createBounty(
        createInput({ prize: { mint, perWinner: 1_000_000n } }),
        {
          signer: creator.signer,
        },
      );
      const view = await gw.getBounty(created.bounty);
      expect(view?.asset).toMatchObject({ symbol: shortAddress(mint), name: "", wellKnown: false });
      const listed = await gw.listBounties();
      expect(listed[0]?.asset).toMatchObject({
        symbol: shortAddress(mint),
        name: "",
        wellKnown: false,
      });
    });
  }

  it("an SPL Token mint and a plain Token-2022 mint are shown by address too", async () => {
    const w = await adapterWorld();
    const gw = w.gateway();
    for (const kind of ["spl", "t22"] as const) {
      const asset = await w.asset(kind);
      const read = await gw.getAsset(asset.mint as never);
      expect(read?.symbol).toBe(shortAddress(asset.mint as never));
      expect(read?.name).toBe("");
      expect(read?.tokenProgram).toBe(kind === "spl" ? SPL_TOKEN : TOKEN_2022);
      expect(read?.extensions).toEqual([]);
    }
  });

  it("an address that holds no mint is null", async () => {
    const w = await adapterWorld();
    const gw = w.gateway();
    expect(await gw.getAsset((await generateKeyPairSigner()).address)).toBeNull();
  });
});

describe("the allowed extensions", () => {
  it("a mint with all of them can fund a bounty", async () => {
    const w = await adapterWorld();
    const asset = await w.asset("t22ext");
    const gw = w.gateway();
    const read = await gw.getAsset(asset.mint as never);
    expect([...(read?.extensions ?? [])].sort()).toEqual([...ALLOWED_EXTENSIONS].sort());
    const creator = await w.actor("creator");
    await asset.fund(creator.address, 100_000_000n);
    const created = await gw.createBounty(createInput({ prize: asset.prize(1_000_000n) }), {
      signer: creator.signer,
    });
    expect(w.base.exists(created.bounty)).toBe(true);
  });
});

describe("a rejected extension is refused before anything is signed", () => {
  // The real token program cannot make a token account for a type it does not know, so that mint is not funded.
  const cases: readonly {
    label: string;
    extensions: ReturnType<typeof extension>[];
    funded?: boolean;
  }[] = [
    ...REJECTED_EXTENSIONS.map((name) => ({ label: name, extensions: [extension(name)] })),
    { label: "an unknown type number", extensions: [rawExtension(99)], funded: false },
    {
      label: "an allowed one beside a rejected one",
      extensions: [extension("MetadataPointer"), extension("TransferHook")],
    },
  ];
  for (const c of cases) {
    it(c.label, async () => {
      const w = await adapterWorld();
      const { mint, authority } = await w.base.createRawMint(TOKEN_2022, {
        decimals: 6,
        extensions: c.extensions,
      });
      const creator = await w.actor("creator");
      if (c.funded !== false) {
        await w.base.tokenAccount(TOKEN_2022, mint, creator.address, {
          authority,
          amount: 100_000_000n,
        });
      }
      const gw = w.gateway();
      w.net.clearLog();
      const error = await rejection(
        gw.createBounty(createInput({ prize: { mint, perWinner: 1_000_000n } }), {
          signer: creator.signer,
        }),
      );
      expect(error).toBeInstanceOf(ChainError);
      expect((error as ChainError).detail).toMatchObject({
        kind: "precheck",
        error: "UnsupportedMintExtension",
      });
      expect(creator.asked()).toBe(0);
      expect(w.net.count("sendTransaction")).toBe(0);
      expect(w.bountiesOnChain()).toEqual([]);
    });
  }
});
