/**
 * Assets and mints (spec 5.6, 7.2 "Asset detection"): reading a mint, the
 * flags the app shows, and token account checks before sending.
 */

import type { Address } from "@solana/kit";
import { type AssetKind, deriveAssociatedToken, tokenProgramOf } from "./accounts.ts";
import { AbortedError, NetworkError, TokenAccountError, UnsupportedMintError } from "./errors.ts";
import type { TokenVariant } from "./fees.ts";
import {
  extensionName,
  type ParsedMint,
  type ParsedTokenAccount,
  parseMint,
  parseTokenAccount,
  type TokenKind,
} from "./mints.ts";
import { SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from "./programs.ts";
import type { AccountSnapshot, Commitment, Transport } from "./transport.ts";

/** What `describeAsset` reports about a mint (spec 5.6, 8 "Warnings the app shows"). */
export interface AssetDescription {
  readonly kind: "spl-token" | "token-2022";
  readonly mint: Address;
  /** The token program that owns the mint. */
  readonly tokenProgram: Address;
  readonly decimals: number;
  readonly supply: bigint;
  /** Set when the mint can freeze token accounts, the vault or a winner's account included. */
  readonly freezeAuthority: Address | null;
  /** Set when a `MintCloseAuthority` extension names an authority that can close the mint. */
  readonly closeAuthority: Address | null;
  /** Every extension on the mint, by name or `unknown:<type>`. */
  readonly extensions: readonly string[];
  /** Extensions the program rejects; creating a bounty with this mint fails while this is not empty. */
  readonly rejectedExtensions: readonly string[];
  /** True when the program would accept the mint (no rejected extension). */
  readonly accepted: boolean;
}

/**
 * Reads a snapshot, wrapping a transport failure.
 *
 * @param minContextSlot The answer must reflect this slot or a later one (spec 7.2 "Old answers").
 * @throws NetworkError, AbortedError.
 */
export async function readSnapshot(
  transport: Transport,
  address: Address,
  commitment: Commitment,
  minContextSlot?: bigint,
): Promise<AccountSnapshot | null> {
  return (await readSnapshotAt(transport, address, commitment, minContextSlot)).value;
}

/** Like `readSnapshot`, with the slot the answer reflects. */
export async function readSnapshotAt(
  transport: Transport,
  address: Address,
  commitment: Commitment,
  minContextSlot?: bigint,
): Promise<{ value: AccountSnapshot | null; contextSlot: bigint }> {
  try {
    return await transport.getAccount(
      address,
      minContextSlot === undefined ? { commitment } : { commitment, minContextSlot },
    );
  } catch (cause) {
    if (cause instanceof AbortedError) throw cause;
    throw new NetworkError(`Could not read ${address}.`, { cause });
  }
}

/**
 * Reads several accounts in one request at one commitment, in the order asked.
 *
 * @throws NetworkError, AbortedError.
 */
export async function readSnapshots(
  transport: Transport,
  addresses: readonly Address[],
  commitment: Commitment,
  minContextSlot?: bigint,
): Promise<{ value: readonly (AccountSnapshot | null)[]; contextSlot: bigint }> {
  try {
    return await transport.getAccounts(
      addresses,
      minContextSlot === undefined ? { commitment } : { commitment, minContextSlot },
    );
  } catch (cause) {
    if (cause instanceof AbortedError) throw cause;
    throw new NetworkError(`Could not read ${addresses.length} accounts.`, { cause });
  }
}

/** The kind for a token program address, or null. */
export function tokenKindOfProgram(program: Address): TokenKind | null {
  return program === SPL_TOKEN_PROGRAM
    ? "spl-token"
    : program === TOKEN_2022_PROGRAM
      ? "token-2022"
      : null;
}

/** A mint read and checked as far as `describeAsset` goes. */
export interface ReadMint {
  readonly description: AssetDescription;
  readonly parsed: ParsedMint;
}

/**
 * Reads a mint: its owner picks the token program, the account must be a
 * mint, and its extensions are read with the program's rules.
 *
 * @throws UnsupportedMintError when the account is missing, not owned by SPL
 * Token or Token-2022, not a readable mint, or uninitialized. A mint with
 * rejected extensions is returned, not thrown.
 * @throws NetworkError when the read fails.
 */
export async function readMint(
  transport: Transport,
  mint: Address,
  commitment: Commitment,
): Promise<ReadMint> {
  const account = await readSnapshot(transport, mint, commitment);
  if (account === null) {
    throw new UnsupportedMintError(mint, "not-found", `No mint exists at ${mint}.`);
  }
  const kind = tokenKindOfProgram(account.owner);
  if (kind === null) {
    throw new UnsupportedMintError(
      mint,
      "wrong-owner",
      `${mint} is not owned by SPL Token or Token-2022.`,
    );
  }
  const parsed = parseMint(account.data, kind);
  if (parsed === "malformed" || parsed === "uninitialized") {
    throw new UnsupportedMintError(
      mint,
      parsed,
      parsed === "uninitialized"
        ? `The mint ${mint} is not initialized.`
        : `${mint} is not a mint.`,
    );
  }
  return {
    parsed,
    description: {
      kind,
      mint,
      tokenProgram: account.owner,
      decimals: parsed.decimals,
      supply: parsed.supply,
      freezeAuthority: parsed.freezeAuthority,
      closeAuthority: parsed.closeAuthority,
      extensions: parsed.extensionTypes.map(extensionName),
      rejectedExtensions: parsed.rejectedExtensions,
      accepted: parsed.rejectedExtensions.length === 0,
    },
  };
}

/**
 * Throws when the program would reject the mint (spec 5.6).
 *
 * @throws UnsupportedMintError with the rejected extensions.
 */
export function assertMintAccepted(read: ReadMint): void {
  if (read.parsed.rejectedExtensions.length > 0) {
    throw new UnsupportedMintError(
      read.description.mint,
      "extension",
      `The mint carries extensions a bounty does not accept: ${read.parsed.rejectedExtensions.join(", ")}.`,
      read.parsed.rejectedExtensions,
    );
  }
}

/** A token account read, with the address it was read at. */
export interface ReadTokenAccount {
  readonly address: Address;
  /** Null when the account does not exist. */
  readonly account: ParsedTokenAccount | null;
}

/**
 * Interprets the snapshot of a token account of `asset`'s program.
 *
 * @throws TokenAccountError "malformed" when it exists but is not a token account of that program.
 */
export function interpretTokenAccount(
  snapshot: AccountSnapshot | null,
  address: Address,
  asset: Exclude<AssetKind, "sol">,
  role: TokenAccountError["role"],
): ReadTokenAccount {
  if (snapshot === null || snapshot.owner !== tokenProgramOf(asset === "spl-token" ? 1 : 2)) {
    if (snapshot !== null && snapshot.data.length > 0) {
      throw new TokenAccountError(
        role,
        address,
        "malformed",
        `${address} is not a token account of the bounty's token program.`,
      );
    }
    return { address, account: null };
  }
  const parsed = parseTokenAccount(snapshot.data, asset);
  if (parsed === null) {
    throw new TokenAccountError(
      role,
      address,
      "malformed",
      `${address} is not an initialized token account.`,
    );
  }
  return { address, account: parsed };
}

/**
 * Reads a token account of `asset`'s program.
 *
 * @throws TokenAccountError "malformed" when it exists but is not a token account of that program.
 * @throws NetworkError when the read fails.
 */
export async function readTokenAccount(
  transport: Transport,
  address: Address,
  asset: Exclude<AssetKind, "sol">,
  role: TokenAccountError["role"],
  commitment: Commitment,
): Promise<ReadTokenAccount> {
  return interpretTokenAccount(
    await readSnapshot(transport, address, commitment),
    address,
    asset,
    role,
  );
}

/**
 * The token program and mint a token instruction runs against, for sizing its
 * compute limit. A Token-2022 mint that cannot be read is sized as the dearest
 * case, with every extension.
 */
export function tokenVariant(
  asset: Exclude<AssetKind, "sol">,
  mint: AccountSnapshot | null,
): TokenVariant {
  if (asset === "spl-token") return "spl-token";
  if (mint === null) return "token-2022-extensions";
  const parsed = parseMint(mint.data, "token-2022");
  if (parsed === "malformed" || parsed === "uninitialized") return "token-2022-extensions";
  return parsed.extensionTypes.length === 0 ? "token-2022" : "token-2022-extensions";
}

/**
 * Checks that a prize or refund can be paid into a token account: owned by
 * `owner` when given (a token account can be given a new owner), not frozen,
 * not requiring memos (the program sends none), mint matching.
 *
 * @throws TokenAccountError.
 */
export function assertCanReceive(
  address: Address,
  account: ParsedTokenAccount,
  mint: Address,
  owner?: Address,
): void {
  if (owner !== undefined && account.owner !== owner) {
    throw new TokenAccountError(
      "destination",
      address,
      "wrong-owner",
      `${address} is owned by ${account.owner}, not by ${owner}, so a payout to it would fail. The owner has to pay out to another account.`,
    );
  }
  if (account.mint !== mint) {
    throw new TokenAccountError(
      "destination",
      address,
      "wrong-mint",
      `${address} holds another mint.`,
    );
  }
  if (account.frozen) {
    throw new TokenAccountError(
      "destination",
      address,
      "frozen",
      `${address} is frozen, so it cannot receive tokens.`,
    );
  }
  if (account.memoRequired) {
    throw new TokenAccountError(
      "destination",
      address,
      "memo-required",
      `${address} requires a memo on incoming transfers, which this program cannot send.`,
    );
  }
}

/** The associated token account of `owner` for `mint`. */
export async function associatedTokenFor(
  owner: Address,
  mint: Address,
  asset: Exclude<AssetKind, "sol">,
) {
  return deriveAssociatedToken(owner, mint, tokenProgramOf(asset === "spl-token" ? 1 : 2));
}
