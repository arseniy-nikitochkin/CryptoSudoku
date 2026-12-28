/**
 * Mints and token accounts: a small reader that follows the program's own
 * rules (`program/src/token.rs`, spec 5.6) without the Token-2022 package.
 *
 * - A mint is exactly 82 bytes under SPL Token. Under Token-2022 it is 82 bytes,
 *   or longer than a token account (165) and not a multisig (355): zero padding
 *   up to 165, the account-type byte `1` at 165, then the extension list.
 * - The list is read to its end: entries of a `u16` type, a `u16` length and
 *   the value. It ends at type 0, or where fewer than two bytes remain; the
 *   bytes after the end must be zero. An entry whose header or value runs past
 *   the data is malformed. Any type outside the allowlist rejects the mint.
 */

import type { Address } from "@solana/kit";
import { getAddressDecoder } from "@solana/kit";
import { allZero } from "./bytes.ts";

/** Token account size, also the length a Token-2022 mint is padded to. */
export const ACCOUNT_LEN = 165;
const MINT_LEN = 82;
const MULTISIG_LEN = 355;
const ACCOUNT_TYPE_MINT = 1;
const ACCOUNT_TYPE_ACCOUNT = 2;
const TLV_START = ACCOUNT_LEN + 1;

/** Token-2022 extension type numbers and names. */
export const EXTENSION_NAMES: Readonly<Record<number, string>> = {
  1: "TransferFeeConfig",
  2: "TransferFeeAmount",
  3: "MintCloseAuthority",
  4: "ConfidentialTransferMint",
  5: "ConfidentialTransferAccount",
  6: "DefaultAccountState",
  7: "ImmutableOwner",
  8: "MemoTransfer",
  9: "NonTransferable",
  10: "InterestBearingConfig",
  11: "CpiGuard",
  12: "PermanentDelegate",
  13: "NonTransferableAccount",
  14: "TransferHook",
  15: "TransferHookAccount",
  16: "ConfidentialTransferFeeConfig",
  17: "ConfidentialTransferFeeAmount",
  18: "MetadataPointer",
  19: "TokenMetadata",
  20: "GroupPointer",
  21: "TokenGroup",
  22: "GroupMemberPointer",
  23: "TokenGroupMember",
  24: "ConfidentialMintBurn",
  25: "ScaledUiAmount",
  26: "Pausable",
  27: "PausableAccount",
  28: "PermissionedBurn",
};

/** The mint extension types a bounty accepts (spec 5.6): 3, 10, 18, 19, 20, 21, 22, 23 and 25. */
export const ALLOWED_MINT_EXTENSION_TYPES: readonly number[] = [3, 10, 18, 19, 20, 21, 22, 23, 25];

const MEMO_TRANSFER = 8;
const CPI_GUARD = 11;
const MINT_CLOSE_AUTHORITY = 3;
const IMMUTABLE_OWNER = 7;

/** The name of an extension type, or `unknown:<type>`. */
export function extensionName(type: number): string {
  return EXTENSION_NAMES[type] ?? `unknown:${type}`;
}

/** One extension entry. */
export interface ExtensionEntry {
  readonly type: number;
  readonly value: Uint8Array;
}

/**
 * Reads a Token-2022 extension list to its end, as the program does.
 *
 * @returns The entries, or null when the list is malformed: an entry runs past
 * the data, or non-zero bytes follow the end.
 */
export function readExtensionList(entries: Uint8Array): ExtensionEntry[] | null {
  const out: ExtensionEntry[] = [];
  let rest = entries;
  for (;;) {
    if (rest.length < 2) return allZero(rest) ? out : null;
    const typeValue = (rest[0] ?? 0) | ((rest[1] ?? 0) << 8);
    if (typeValue === 0) return allZero(rest.subarray(2)) ? out : null;
    if (rest.length < 4) return null;
    const length = (rest[2] ?? 0) | ((rest[3] ?? 0) << 8);
    if (rest.length < 4 + length) return null;
    out.push({ type: typeValue, value: rest.subarray(4, 4 + length) });
    rest = rest.subarray(4 + length);
  }
}

/** A token program's asset code in `Bounty.asset`: 1 SPL Token, 2 Token-2022. */
export type TokenKind = "spl-token" | "token-2022";

/** What the SDK reads from a mint account. */
export interface ParsedMint {
  readonly decimals: number;
  readonly supply: bigint;
  /** The freeze authority, or null when the mint has none (spec 5.6). */
  readonly freezeAuthority: Address | null;
  /** The `MintCloseAuthority` extension's authority; null when absent or unset (spec 5.6). */
  readonly closeAuthority: Address | null;
  /** Every extension type present, in order. */
  readonly extensionTypes: readonly number[];
  /** Extensions outside the allowlist: the program rejects the mint for each (spec 5.6). */
  readonly rejectedExtensions: readonly string[];
}

/** Why a mint cannot be read. */
export type MintProblem = "malformed" | "uninitialized";

/**
 * Reads a mint the way the program does (`read_mint` and the extension walk).
 *
 * @returns The mint, or why it is not one. A mint with an extension list that
 * cannot be read to its end is `malformed`; one with a rejected extension is
 * returned with `rejectedExtensions` set, so a caller can describe it.
 */
export function parseMint(data: Uint8Array, kind: TokenKind): ParsedMint | MintProblem {
  let entries: ExtensionEntry[] = [];
  let listOk = true;
  if (data.length === MINT_LEN) {
    // No extensions.
  } else if (kind === "token-2022" && data.length > ACCOUNT_LEN && data.length !== MULTISIG_LEN) {
    if (!allZero(data.subarray(MINT_LEN, ACCOUNT_LEN))) return "malformed";
    if (data[ACCOUNT_LEN] !== ACCOUNT_TYPE_MINT) return "malformed";
    const list = readExtensionList(data.subarray(TLV_START));
    if (list === null) listOk = false;
    else entries = list;
  } else {
    return "malformed";
  }
  if (data[45] === 0) return "uninitialized";
  if (data[45] !== 1) return "malformed";
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const decoder = getAddressDecoder();
  const freezeTag = view.getUint32(46, true);
  const freezeAuthority = freezeTag === 1 ? decoder.decode(data.subarray(50, 82)) : null;
  let closeAuthority: Address | null = null;
  const close = entries.find((entry) => entry.type === MINT_CLOSE_AUTHORITY);
  if (close && close.value.length === 32 && !allZero(close.value)) {
    closeAuthority = decoder.decode(close.value);
  }
  const rejected = entries
    .filter((entry) => !ALLOWED_MINT_EXTENSION_TYPES.includes(entry.type))
    .map((entry) => extensionName(entry.type));
  if (!listOk) rejected.push("unreadable-extension-list");
  return {
    decimals: data[44] ?? 0,
    supply: view.getBigUint64(36, true),
    freezeAuthority,
    closeAuthority,
    extensionTypes: entries.map((entry) => entry.type),
    rejectedExtensions: rejected,
  };
}

/** What the SDK reads from a token account. */
export interface ParsedTokenAccount {
  readonly mint: Address;
  readonly owner: Address;
  readonly amount: bigint;
  /** `1` initialized, `2` frozen. */
  readonly state: number;
  readonly frozen: boolean;
  /** Token-2022 `MemoTransfer` with required incoming memos switched on. */
  readonly memoRequired: boolean;
  /** Token-2022 `CpiGuard` switched on: a transfer made in a cross-program call from this account fails. */
  readonly cpiGuard: boolean;
  /** Account extension types present. */
  readonly extensionTypes: readonly number[];
}

/**
 * Reads a token account as the program does: exactly 165 bytes under SPL
 * Token; under Token-2022 165 bytes, or more with the account-type byte `2` at
 * 165 (a multisig's length excluded).
 *
 * @returns The account, or null when it is not one or is uninitialized.
 */
export function parseTokenAccount(data: Uint8Array, kind: TokenKind): ParsedTokenAccount | null {
  const isAccount =
    data.length === ACCOUNT_LEN ||
    (kind === "token-2022" &&
      data.length > ACCOUNT_LEN &&
      data.length !== MULTISIG_LEN &&
      data[ACCOUNT_LEN] === ACCOUNT_TYPE_ACCOUNT);
  if (!isAccount) return null;
  const state = data[108] ?? 0;
  if (state === 0) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const decoder = getAddressDecoder();
  let extensions: ExtensionEntry[] = [];
  if (data.length > ACCOUNT_LEN) {
    extensions = readExtensionList(data.subarray(TLV_START)) ?? [];
  }
  const memo = extensions.find((entry) => entry.type === MEMO_TRANSFER);
  const guard = extensions.find((entry) => entry.type === CPI_GUARD);
  return {
    mint: decoder.decode(data.subarray(0, 32)),
    owner: decoder.decode(data.subarray(32, 64)),
    amount: view.getBigUint64(64, true),
    state,
    frozen: state === 2,
    memoRequired: (memo?.value[0] ?? 0) !== 0,
    cpiGuard: (guard?.value[0] ?? 0) !== 0,
    extensionTypes: extensions.map((entry) => entry.type),
  };
}

/** Extension type of `ImmutableOwner`, the one account extension an associated token account carries. */
export const IMMUTABLE_OWNER_TYPE = IMMUTABLE_OWNER;
