// The three assets of the token matrix (spec 9) as one small interface, so a lifecycle
// is written once and run for SOL, SPL Token, Token-2022 and Token-2022 with every
// allowed extension.

import type { Address, KeyPairSigner } from "@solana/kit";
import { generateKeyPairSigner } from "@solana/kit";
import type { PrizeInput } from "../../../src/index.ts";
import { ALLOWED_EXTENSIONS, extension } from "./mints.ts";
import { SPL_TOKEN, TOKEN_2022, type World } from "./world.ts";

export type AssetKind = "sol" | "spl" | "t22" | "t22ext";

export const ASSET_KINDS: readonly AssetKind[] = ["sol", "spl", "t22", "t22ext"];

export interface TestAsset {
  readonly kind: AssetKind;
  readonly isSol: boolean;
  /** The token program, null for SOL. */
  readonly program: Address | null;
  readonly mint: Address | null;
  readonly authority: KeyPairSigner | null;
  readonly freezeAuthority: KeyPairSigner | null;
  readonly decimals: number;
  /** `{ asset: "SOL", perWinner }` or `{ mint, perWinner }`. */
  prize(perWinner: bigint): PrizeInput;
  /** Gives `owner` this many base units (tokens only; SOL actors are funded by `actor`). */
  fund(owner: Address, amount: bigint): Promise<void>;
  /** The balance of `owner` in this asset: lamports for SOL, the associated token account's amount otherwise. */
  balance(owner: Address): Promise<bigint>;
  /** The associated token account of `owner`, or null for SOL. */
  ata(owner: Address): Promise<Address | null>;
}

export async function makeAsset(
  world: World,
  kind: AssetKind,
  opts: { freeze?: boolean } = {},
): Promise<TestAsset> {
  if (kind === "sol") {
    return {
      kind,
      isSol: true,
      program: null,
      mint: null,
      authority: null,
      freezeAuthority: null,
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
  let freezeAuthority: KeyPairSigner | null = null;
  if (kind === "t22ext") {
    const closeAuthority = (await generateKeyPairSigner()).address;
    const made = await world.createRawMint(program, {
      decimals: 6,
      extensions: ALLOWED_EXTENSIONS.map((name) => extension(name, closeAuthority)),
    });
    mint = made.mint;
    authority = made.authority;
  } else {
    const made = await world.createMint(program, { freeze: opts.freeze });
    mint = made.mint;
    authority = made.authority;
    freezeAuthority = made.freezeAuthority;
  }
  return {
    kind,
    isSol: false,
    program,
    mint,
    authority,
    freezeAuthority,
    decimals: 6,
    prize: (perWinner) => ({ mint, perWinner }),
    async fund(owner, amount) {
      await world.tokenAccount(program, mint, owner, { authority, amount });
    },
    balance: (owner) => world.balanceOf(owner, mint, program),
    ata: (owner) => world.ataOf(owner, mint, program),
  };
}
