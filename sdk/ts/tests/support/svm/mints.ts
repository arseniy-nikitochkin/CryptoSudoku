// Mint and token-account bytes, built by hand from the layouts of SPL Token and
// Token-2022 (and the extension numbers of Token-2022), independent of the SDK.

import type { Address } from "@solana/kit";
import { getAddressEncoder } from "@solana/kit";

/** Token-2022 extension type numbers. */
export const EXT = {
  TransferFeeConfig: 1,
  TransferFeeAmount: 2,
  MintCloseAuthority: 3,
  ConfidentialTransferMint: 4,
  ConfidentialTransferAccount: 5,
  DefaultAccountState: 6,
  ImmutableOwner: 7,
  MemoTransfer: 8,
  NonTransferable: 9,
  InterestBearingConfig: 10,
  CpiGuard: 11,
  PermanentDelegate: 12,
  NonTransferableAccount: 13,
  TransferHook: 14,
  TransferHookAccount: 15,
  ConfidentialTransferFeeConfig: 16,
  ConfidentialTransferFeeAmount: 17,
  MetadataPointer: 18,
  TokenMetadata: 19,
  GroupPointer: 20,
  TokenGroup: 21,
  GroupMemberPointer: 22,
  TokenGroupMember: 23,
  ConfidentialMintBurn: 24,
  ScaledUiAmount: 25,
  Pausable: 26,
  PausableAccount: 27,
  PermissionedBurn: 28,
} as const;

/** The mint extensions spec 5.6 allows. */
export const ALLOWED_EXTENSIONS = [
  "MintCloseAuthority",
  "InterestBearingConfig",
  "ScaledUiAmount",
  "MetadataPointer",
  "TokenMetadata",
  "GroupPointer",
  "TokenGroup",
  "GroupMemberPointer",
  "TokenGroupMember",
] as const;

/** The mint extensions spec 5.6 rejects, one per row entry of the table. */
export const REJECTED_EXTENSIONS = [
  "TransferFeeConfig",
  "TransferHook",
  "PermanentDelegate",
  "NonTransferable",
  "DefaultAccountState",
  "Pausable",
  "ConfidentialTransferMint",
  "ConfidentialTransferFeeConfig",
  "ConfidentialMintBurn",
  "PermissionedBurn",
] as const;

export type ExtensionName = keyof typeof EXT;

/** Plausible value lengths (the program only reads type and length). */
const VALUE_LEN: Partial<Record<ExtensionName, number>> = {
  TransferFeeConfig: 108,
  MintCloseAuthority: 32,
  ConfidentialTransferMint: 65,
  DefaultAccountState: 1,
  NonTransferable: 0,
  InterestBearingConfig: 52,
  PermanentDelegate: 32,
  TransferHook: 64,
  ConfidentialTransferFeeConfig: 129,
  MetadataPointer: 64,
  GroupPointer: 64,
  TokenGroup: 80,
  GroupMemberPointer: 64,
  TokenGroupMember: 72,
  ConfidentialMintBurn: 132,
  ScaledUiAmount: 56,
  Pausable: 33,
  PermissionedBurn: 32,
};

const encoder = getAddressEncoder();
const NONE = new Uint8Array(32);

function u16(value: number): Uint8Array {
  return Uint8Array.of(value & 0xff, (value >> 8) & 0xff);
}

function u32(value: number): Uint8Array {
  return Uint8Array.of(
    value & 0xff,
    (value >> 8) & 0xff,
    (value >> 16) & 0xff,
    (value >>> 24) & 0xff,
  );
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The value bytes of a known extension. */
export function extensionValue(name: ExtensionName, authority?: Address): Uint8Array {
  if (name === "TokenMetadata") {
    // update authority (32), mint (32), name, symbol, uri as length-prefixed strings, no additional fields.
    const text = (s: string) => concat(u32(s.length), new TextEncoder().encode(s));
    return concat(NONE, NONE, text("T"), text("T"), text("u"), u32(0));
  }
  const length = VALUE_LEN[name] ?? 0;
  const value = new Uint8Array(length);
  // DefaultAccountState: 1 is Initialized, so a token account can still be made.
  if (name === "DefaultAccountState") value[0] = 1;
  if (name === "MintCloseAuthority" && authority) value.set(encoder.encode(authority), 0);
  return value;
}

export interface RawExtension {
  readonly type: number;
  readonly value: Uint8Array;
}

/** An extension entry by name. `MintCloseAuthority` takes the authority it names. */
export function extension(name: ExtensionName, authority?: Address): RawExtension {
  return { type: EXT[name], value: extensionValue(name, authority) };
}

/** An entry with any type number and value, for an unknown extension. */
export function rawExtension(type: number, value: Uint8Array = new Uint8Array(0)): RawExtension {
  return { type, value };
}

export function tlv(extensions: readonly RawExtension[]): Uint8Array {
  return concat(...extensions.map((e) => concat(u16(e.type), u16(e.value.length), e.value)));
}

export interface MintSpec {
  readonly decimals?: number;
  readonly mintAuthority?: Address | null;
  readonly freezeAuthority?: Address | null;
  readonly supply?: bigint;
  /** Extensions, written after the account type byte. Token-2022 only. */
  readonly extensions?: readonly RawExtension[];
  /** Pad the account to this size with zero bytes after the list (Token-2022 only). */
  readonly extraZeroBytes?: number;
}

/** A 82-byte base mint. */
function baseMint(spec: MintSpec): Uint8Array {
  const data = new Uint8Array(82);
  const view = new DataView(data.buffer);
  if (spec.mintAuthority) {
    view.setUint32(0, 1, true);
    data.set(encoder.encode(spec.mintAuthority), 4);
  }
  view.setBigUint64(36, spec.supply ?? 0n, true);
  data[44] = spec.decimals ?? 6;
  data[45] = 1;
  if (spec.freezeAuthority) {
    view.setUint32(46, 1, true);
    data.set(encoder.encode(spec.freezeAuthority), 50);
  }
  return data;
}

/** The account data of a mint: 82 bytes, or with extensions padded to 165, the type byte 1, then the list. */
export function mintBytes(spec: MintSpec): Uint8Array {
  const base = baseMint(spec);
  if (!spec.extensions) return base;
  const padded = new Uint8Array(166);
  padded.set(base, 0);
  padded[165] = 1;
  return concat(padded, tlv(spec.extensions), new Uint8Array(spec.extraZeroBytes ?? 0));
}

export interface TokenAccountSpec {
  readonly mint: Address;
  readonly owner: Address;
  readonly amount?: bigint;
  readonly frozen?: boolean;
  /** Token-2022 account extensions, after the account type byte 2. */
  readonly extensions?: readonly RawExtension[];
}

/** The account data of a token account: 165 bytes, or with extensions the type byte 2 and the list. */
export function tokenAccountBytes(spec: TokenAccountSpec): Uint8Array {
  const data = new Uint8Array(165);
  const view = new DataView(data.buffer);
  data.set(encoder.encode(spec.mint), 0);
  data.set(encoder.encode(spec.owner), 32);
  view.setBigUint64(64, spec.amount ?? 0n, true);
  data[108] = spec.frozen ? 2 : 1;
  if (!spec.extensions) return data;
  return concat(data, Uint8Array.of(2), tlv(spec.extensions));
}

/** `MemoTransfer` with required incoming memos switched on. */
export const MEMO_REQUIRED: RawExtension = { type: EXT.MemoTransfer, value: Uint8Array.of(1) };
/** `CpiGuard` switched on. */
export const CPI_GUARD_ON: RawExtension = { type: EXT.CpiGuard, value: Uint8Array.of(1) };
/** `ImmutableOwner`, which an associated token account carries. */
export const IMMUTABLE_OWNER: RawExtension = { type: EXT.ImmutableOwner, value: new Uint8Array(0) };
