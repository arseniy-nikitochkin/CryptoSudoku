/**
 * The assets of the token matrix (spec 9): SOL, an SPL Token mint, a plain
 * Token-2022 mint and one with every allowed extension, as one small interface.
 * Written here, not imported from the SDK's helper, so that the app's stricter
 * compiler options apply to what the app's tests use.
 */

import { type Address, generateKeyPairSigner, type KeyPairSigner } from "@solana/kit";
import { ALLOWED_EXTENSIONS, extension } from "../../../../sdk/ts/tests/support/svm/mints.ts";
import { SPL_TOKEN, TOKEN_2022, type World } from "../../../../sdk/ts/tests/support/svm/world.ts";
import type { CreateBountyInput } from "../../../src/chain/gateway.ts";

export type AssetKind = "sol" | "spl" | "t22" | "t22ext";

export interface TestAsset {
  readonly kind: AssetKind;
  readonly isSol: boolean;
  /** The token program, null for SOL. */
  readonly program: Address | null;
  readonly mint: Address | null;
  readonly authority: KeyPairSigner | null;
  readonly decimals: number;
  prize(perWinner: bigint): CreateBountyInput["prize"];
  /** Gives `owner` this many base units (tokens only). */
  fund(owner: Address, amount: bigint): Promise<void>;
  /** Lamports for SOL, the associated token account's amount otherwise. */
  balance(owner: Address): Promise<bigint>;
  /** The associated token account of `owner`, or null for SOL. */
  ata(owner: Address): Promise<Address | null>;
}

export async function makeAsset(world: World, kind: AssetKind): Promise<TestAsset> {
  if (kind === "sol") {
    return {
      kind,
      isSol: true,
      program: null,
      mint: null,
      authority: null,
      decimals: 9,
      prize: (perWinner) => ({ asset: "SOL", perWinner }),
      fund: async () => {},
      balance: async (owner) => world.lamportsOf(owner),
      ata: async () => null,
    };
  }
  const program = kind === "spl" ? SPL_TOKEN : TOKEN_2022;
  let mint: Address;
  let authority: KeyPairSigner;
  if (kind === "t22ext") {
    const closeAuthority = (await generateKeyPairSigner()).address;
    const made = await world.createRawMint(program, {
      decimals: 6,
      extensions: ALLOWED_EXTENSIONS.map((name) => extension(name, closeAuthority)),
    });
    mint = made.mint;
    authority = made.authority;
  } else {
    const made = await world.createMint(program, {});
    mint = made.mint;
    authority = made.authority;
  }
  return {
    kind,
    isSol: false,
    program,
    mint,
    authority,
    decimals: 6,
    prize: (perWinner) => ({ mint, perWinner }),
    async fund(owner, amount) {
      await world.tokenAccount(program, mint, owner, { authority, amount });
    },
    balance: (owner) => world.balanceOf(owner, mint, program),
    ata: (owner) => world.ataOf(owner, mint, program),
  };
}
