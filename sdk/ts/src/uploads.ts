/**
 * Writing a proof to its upload account (spec 7.5 "Proofs that are uploaded", 15.10): `solve` opens
 * the upload, writes the parts that differ until none does, and submits the proof from there.
 */

import type { Address, TransactionSigner } from "@solana/kit";
import {
  type BountyAccount,
  decodeProofUpload,
  deriveProofUpload,
  unwrapAccount,
} from "./accounts.ts";
import { type BatchItem, landBatch } from "./batch.ts";
import { type ProofRead, readProofUpload } from "./chain.ts";
import { MAX_SIGNINGS } from "./constants.ts";
import { type ActionOptions, type SdkContext, scope } from "./context.ts";
import {
  AbortedError,
  InvalidStateError,
  isComputeExhausted,
  NetworkError,
  OutcomeUnknownError,
  SigningFailedError,
  type TransactionFailedError,
  WalletChangedBlockhashError,
  WalletChangedTransactionError,
  WalletRequiredError,
  WalletUnsupportedError,
} from "./errors.ts";
import { MAX_COMPUTE_UNIT_LIMIT } from "./fees.ts";
import {
  type Built,
  buildCloseUpload,
  buildResizeUpload,
  buildWriteUpload,
} from "./instructions.ts";
import { landTransaction, reportProving } from "./landing.ts";

/**
 * The most of a proof that one transaction writes: 1,232 bytes less everything else in it, the
 * compute budget pair included (`docs/compute.md`, "The largest upload transactions").
 */
const CHUNK = 967;
/** The same with a separate fee payer, which adds a signature and an address. */
const CHUNK_WITH_FEE_PAYER = 871;
/** The longest proof of a scheme that is uploaded, in bytes (spec 15.17). */
export const MAX_UPLOADED_PROOF = 48_660;

/** One part of the proof. */
interface Part {
  readonly offset: number;
  readonly bytes: Uint8Array;
  txId: string;
  signings: number;
  expiries: number;
  /** Whether it ran out of compute once: its limit is doubled from then on (spec 7.2). */
  doubled: boolean;
}

/** What an upload works with, for the length of a `solve`. */
export interface UploadCall {
  readonly ctx: SdkContext;
  readonly options: ActionOptions;
  readonly payer: TransactionSigner;
  readonly solver: TransactionSigner;
  readonly bounty: BountyAccount;
  /** The cap on the priority fee of each transaction, in lamports. */
  readonly feeCap: bigint;
  /**
   * Reads the clock, the Bounty, the winner record and `others` in one request, at or after a slot:
   * `won` when this wallet has won, and the answers of spec 7.5 step 4 thrown otherwise.
   */
  recheck(
    minContextSlot: bigint | undefined,
    others: readonly Address[],
  ): Promise<"won" | ProofRead>;
}

/** Lands one transaction that opens or closes the upload. */
async function landOne(
  call: UploadCall,
  label: "open-proof-upload" | "close-proof-upload",
  ctx: SdkContext,
  prepare: (signing: number) => Promise<Built>,
) {
  const { options, payer, solver } = call;
  return landTransaction(ctx.env, {
    label,
    txId: ctx.nextTxId(),
    feePayer: payer,
    signers: [solver],
    separateFeePayer: payer.address !== solver.address,
    signal: options.signal,
    onProgress: options.onProgress,
    // Nobody else writes to an upload, so the price starts at its floor: no accounts to ask about.
    feeAccounts: [],
    feeCap: call.feeCap,
    maxSignings: MAX_SIGNINGS,
    prepare,
  });
}

/** The upload of one proof. */
export class ProofUpload {
  private readonly call: UploadCall;
  private readonly length: number;
  private readonly address: Address;
  private readonly parts: readonly Part[];
  private opened = false;
  /** The slot of the last transaction that landed: reads are at or after it. */
  private slot: bigint | undefined;

  private constructor(call: UploadCall, address: Address, proof: Uint8Array) {
    this.call = call;
    this.address = address;
    this.length = proof.length;
    const chunk = call.payer.address === call.solver.address ? CHUNK : CHUNK_WITH_FEE_PAYER;
    const parts: Part[] = [];
    for (let offset = 0; offset < proof.length; offset += chunk) {
      const bytes = proof.slice(offset, offset + chunk);
      parts.push({ offset, bytes, txId: "", signings: 0, expiries: 0, doubled: false });
    }
    this.parts = parts;
  }

  static async of(call: UploadCall, proof: Uint8Array): Promise<ProofUpload> {
    const { ctx, bounty, solver } = call;
    const { address } = await deriveProofUpload(bounty.address, solver.address, ctx.program);
    return new ProofUpload(call, address, proof);
  }

  /** One look at the chain: the bytes the upload holds, null without one, or `won`. */
  private async look(): Promise<"won" | Uint8Array | null> {
    const read = await this.call.recheck(this.slot, [this.address]);
    if (read === "won") return read;
    const decoded = decodeProofUpload(this.address, read.others[0] ?? null, this.call.ctx.program);
    if (!decoded.ok && decoded.error.reason === "not-found") return null;
    return unwrapAccount(decoded).proof;
  }

  /**
   * Opens the upload the first time, then writes until it holds the proof. `changed` says whether
   * this call sent anything to it; `won` that this wallet has won the bounty meanwhile.
   */
  async write(): Promise<"won" | { readonly changed: boolean }> {
    if (!this.opened) {
      const held = await this.look();
      if (held === "won") return held;
      if (held?.length !== this.length) await this.open(held?.length ?? null);
      this.opened = true;
    }
    for (let changed = false; ; changed = true) {
      const held = await this.look();
      if (held === "won") return held;
      if (held === null || held.length !== this.length) {
        throw new InvalidStateError(
          "upload-changed",
          "Another client of this wallet closed or resized the proof upload while this call was using it.",
          null,
        );
      }
      const differ = this.parts.filter(({ offset, bytes }) =>
        bytes.some((byte, i) => held[offset + i] !== byte),
      );
      reportProving(this.call.options.onProgress, {
        type: "uploaded",
        action: "solve",
        written: this.parts.length - differ.length,
        parts: this.parts.length,
      });
      if (differ.length === 0) return { changed };
      await this.round(differ);
    }
  }

  /** Brings the upload, which has `held` bytes for a proof or does not exist, to the proof's size. */
  private async open(held: number | null): Promise<void> {
    const { ctx, bounty, solver } = this.call;
    const landed = await landOne(this.call, "open-proof-upload", ctx, async (signing) => {
      const now =
        signing === 0 ? held : ((await readProofUpload(ctx, this.address))?.proofLength ?? null);
      return buildResizeUpload(ctx, bounty.address, solver, now, this.length);
    });
    this.landed(landed.slot);
  }

  /** The next look is at or after `slot`: one in which a write landed or a submission failed. */
  landed(slot: bigint): void {
    if (this.slot === undefined || slot > this.slot) this.slot = slot;
  }

  /** Signs and lands one version of each part named. */
  private async round(parts: readonly Part[]): Promise<void> {
    const { ctx, options, payer, solver, feeCap } = this.call;
    if (parts.some((part) => part.signings >= MAX_SIGNINGS)) {
      throw new InvalidStateError(
        "upload-incomplete",
        "A part of the proof is still not in the upload after three signatures for it.",
        null,
      );
    }
    const items = parts.map((part): BatchItem => {
      if (part.signings === 0) part.txId = ctx.nextTxId();
      part.signings++;
      const built = buildWriteUpload(ctx, this.address, solver, part.offset, part.bytes);
      return {
        txId: part.txId,
        signing: part.signings,
        expiries: part.expiries,
        instructions: built.instructions,
        computeUnits: part.doubled
          ? Math.min(MAX_COMPUTE_UNIT_LIMIT, built.computeUnits * 2)
          : built.computeUnits,
      };
    });
    const ends = await landBatch(
      ctx.env,
      {
        label: "write-proof-upload",
        feePayer: payer,
        wallet: solver,
        separateFeePayer: payer.address !== solver.address,
        feeCap,
        signal: options.signal,
        onProgress: options.onProgress,
      },
      items,
    );
    let stopped: TransactionFailedError | null = null;
    for (const [i, part] of parts.entries()) {
      const end = ends[i];
      if (end?.kind === "landed") this.landed(end.slot);
      if (end?.kind === "expired") part.expiries++;
      if (end?.kind === "not-sent") part.signings--;
      if (end?.kind === "failed") {
        if (isComputeExhausted(end.error.failure) && !part.doubled) part.doubled = true;
        else stopped = end.error;
      }
    }
    if (stopped === null) return;
    // An upload that is gone or was cut makes a write fail: the next look says so, and is the
    // better answer.
    let upload: Awaited<ReturnType<typeof readProofUpload>>;
    try {
      upload = await readProofUpload(ctx, this.address, stopped.slot ?? undefined);
    } catch {
      throw stopped;
    }
    if (upload?.proofLength === this.length) throw stopped;
  }
}

/**
 * Whether the upload is closed after a `solve` that ended with `error` (spec 7.5). While a
 * submission may still land, or the chain or the signer cannot be asked, it stays. It also stays
 * after another client of the wallet changed it: that one may still be writing it.
 */
export function closesUpload(error: unknown): boolean {
  return !(
    error instanceof OutcomeUnknownError ||
    error instanceof AbortedError ||
    error instanceof NetworkError ||
    error instanceof SigningFailedError ||
    error instanceof WalletRequiredError ||
    error instanceof WalletUnsupportedError ||
    error instanceof WalletChangedBlockhashError ||
    error instanceof WalletChangedTransactionError ||
    (error instanceof InvalidStateError && error.reason === "upload-changed")
  );
}

/**
 * Closes the upload of a `solve` that ended without a win of its own, if there is one. An attempt:
 * whatever happens here, the call ends with its own result, and `recoverRent` can close it later.
 */
export async function closeAfter(call: UploadCall): Promise<void> {
  try {
    // With its own time for failed reads: the call may have spent its own.
    const { budget: _spent, ...fresh } = call.ctx;
    const ctx = scope(fresh, call.options.signal);
    const { bounty, solver } = call;
    const { address } = await deriveProofUpload(bounty.address, solver.address, ctx.program);
    if ((await readProofUpload(ctx, address)) === null) return;
    await landOne(call, "close-proof-upload", ctx, async () =>
      buildCloseUpload(ctx, address, solver),
    );
  } catch {
    // The upload stays.
  }
}
