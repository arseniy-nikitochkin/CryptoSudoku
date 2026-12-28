/**
 * Tokens on devnet (spec 8 "Devnet", "Tokens"; 7.2 "Asset detection"): SOL,
 * then the app's list of well-known devnet mints, then any mint by address,
 * read with the SDK's `describeAsset`. Only a mint on the list is shown by a
 * name and symbol; any other gets its shortened address as symbol and an empty
 * name, whatever its metadata says, because anyone can give a mint any name.
 *
 * The list is empty: no devnet mint address was confirmed from its issuer's
 * own documentation for this release.
 */

import type { Address } from "@solana/kit";
import {
  type AssetDescription,
  type SudokuBountyApi,
  UnsupportedMintError,
} from "@sudoku-bounty/sdk";
import { shortAddress } from "../addresses.ts";
import {
  ALLOWED_MINT_EXTENSIONS,
  type MintExtension,
  REJECTED_MINT_EXTENSIONS,
  type TokenAsset,
  unknownMintExtension,
} from "../types.ts";

/** A mint on the app's list, with the name and symbol its issuer gives. */
export interface WellKnownMint {
  readonly mint: Address;
  readonly symbol: string;
  readonly name: string;
}

/** Well-known devnet mints, each confirmed from its issuer's documentation. */
export const WELL_KNOWN_DEVNET_MINTS: readonly WellKnownMint[] = [];

const NAMED = new Set<string>([...ALLOWED_MINT_EXTENSIONS, ...REJECTED_MINT_EXTENSIONS]);

/** Extension types the SDK names and this client's list does not (account extensions). */
const OTHER_TYPES: Readonly<Record<string, number>> = {
  TransferFeeAmount: 2,
  ConfidentialTransferAccount: 5,
  ImmutableOwner: 7,
  MemoTransfer: 8,
  CpiGuard: 11,
  NonTransferableAccount: 13,
  TransferHookAccount: 15,
  ConfidentialTransferFeeAmount: 17,
  PausableAccount: 27,
};

function extensionOf(name: string): MintExtension {
  if (NAMED.has(name)) return name as MintExtension;
  const unknown = /^unknown:(\d+)$/.exec(name);
  if (unknown?.[1] !== undefined) return unknownMintExtension(Number(unknown[1]));
  return unknownMintExtension(OTHER_TYPES[name] ?? -1);
}

/** A mint as the app shows it. */
export function toTokenAsset(description: AssetDescription): TokenAsset {
  const known = WELL_KNOWN_DEVNET_MINTS.find((m) => m.mint === description.mint);
  return {
    kind: description.kind,
    mint: description.mint,
    tokenProgram: description.tokenProgram,
    symbol: known?.symbol ?? shortAddress(description.mint),
    name: known?.name ?? "",
    decimals: description.decimals,
    freezeAuthority: description.freezeAuthority,
    closeAuthority: description.closeAuthority,
    extensions: description.extensions.map(extensionOf),
    wellKnown: known !== undefined,
    simulated: false,
  };
}

/** Mints read once and kept for the gateway's life; a mint's authorities rarely change. */
export class Tokens {
  private readonly known = new Map<Address, Promise<TokenAsset | null>>();
  private readonly reader: () => SudokuBountyApi;

  constructor(reader: () => SudokuBountyApi) {
    this.reader = reader;
  }

  /** The mint, or null when the address holds no mint. A failed read is tried again next time. */
  get(mint: Address): Promise<TokenAsset | null> {
    const kept = this.known.get(mint);
    if (kept) return kept;
    const read = this.reader()
      .describeAsset(mint)
      .then(toTokenAsset, (error: unknown) => {
        if (error instanceof UnsupportedMintError && error.reason !== "extension") return null;
        throw error;
      });
    this.known.set(mint, read);
    read.catch(() => {
      if (this.known.get(mint) === read) this.known.delete(mint);
    });
    return read;
  }

  /** A mint already read, without a request. */
  peek(mint: Address): Promise<TokenAsset | null> | null {
    return this.known.get(mint) ?? null;
  }
}
