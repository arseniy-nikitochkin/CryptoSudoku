/**
 * An action's error after it signed or sent something (spec 7.2 "How a call
 * ends", 8 "Devnet"). Several error kinds say that nothing was sent. The SDK
 * can still raise them after an earlier version of the transaction was sent
 * and expired: when the phase ends before it signs again (`WrongPhaseError`),
 * or when signing again fails.
 *
 * - "cancelled" after a signature: it may land, so the outcome is unknown.
 * - A "nothing was sent" kind after a send. When every version sent expired
 *   (or was refused by its simulation) and none landed, it becomes `expired`,
 *   with `phaseOver` when the phase ended meanwhile, with `bountyOver` when the
 *   bounty was fully won or closed meanwhile, and with `feePaid` when a
 *   version landed as a failure (compute exhausted, then signed again with
 *   twice the limit). When a version sent may
 *   still land, it becomes `outcome-unknown`. When nothing reached the chain,
 *   it stays as it is.
 * - A proof that is uploaded (spec 7.5): only the transaction that submits it
 *   can win, so `signatures` and `fate` are of that one alone. An outcome that
 *   is unknown while the proof was still being uploaded is no unknown win: the
 *   network failed, or the action was stopped. What the upload left behind is
 *   on the error as shown (`upload`).
 */

import type { Address } from "@solana/kit";
import type { ChainErrorDetail } from "../errors.ts";
import type { OperationKind } from "../events.ts";
import type { SentFate } from "./progress.ts";

/** Kinds whose texts say that nothing was sent, or read as if nothing was. */
const NOTHING_SENT: ReadonlySet<ChainErrorDetail["kind"]> = new Set([
  "precheck",
  "client-check",
  "commit-pending",
  "submission-changed",
  "create-pending",
  "not-found",
  "solution-missing",
  "wallet-unsupported",
]);

function saysNothingSent(detail: ChainErrorDetail): boolean {
  if (detail.kind === "network") return !detail.mayHaveLanded;
  return NOTHING_SENT.has(detail.kind);
}

/** What happened in the operation, besides its error. */
export interface AfterSend {
  readonly action: OperationKind;
  /** The signatures the operation's outcome depends on, in order. */
  readonly signatures: readonly string[];
  readonly fate: SentFate;
  /** Whether parts of a proof were sent to its upload. */
  readonly uploading: boolean;
  /** The action was stopped from outside. */
  readonly stopped: boolean;
  /** The SDK said the phase the transaction needed is over (`WrongPhaseError`). */
  readonly phaseOver: boolean;
  /** The bounty was fully won, or closed, before a version landed. */
  readonly bountyOver: "full" | "gone" | null;
  /** The bounty the operation was for, also for a create. */
  readonly bounty: Address | null;
}

/** The error as it is shown, given what the operation signed and sent. */
export function afterSend(detail: ChainErrorDetail, what: AfterSend): ChainErrorDetail {
  const unknown: ChainErrorDetail = {
    kind: "outcome-unknown",
    action: what.action,
    signatures: what.signatures,
    bounty: what.bounty,
  };
  // What is unknown is a part of the upload, also one that is written again after a submission failed.
  const ofUpload =
    detail.kind === "outcome-unknown" &&
    what.uploading &&
    (what.signatures.length === 0 ||
      (detail.signatures.length > 0 &&
        !detail.signatures.some((signature) => what.signatures.includes(signature))));
  if (ofUpload) {
    return what.stopped
      ? { kind: "cancelled" }
      : {
          kind: "network",
          reason: "timeout",
          raw: "no answer while the proof was being uploaded",
          txId: null,
          mayHaveLanded: false,
        };
  }
  if (detail.kind === "cancelled") return what.signatures.length > 0 ? unknown : detail;
  if (detail.kind === "expired" && what.fate.kind === "failed") return { ...detail, feePaid: true };
  if (!saysNothingSent(detail)) return detail;
  // A submission of an uploaded proof can land as a refusal and be looked into again (spec 7.5):
  // what ended the run then is the error itself, not an expiry.
  if (what.uploading && what.fate.kind === "failed") return detail;
  switch (what.fate.kind) {
    case "open":
      return unknown;
    case "expired":
    case "failed":
      return {
        kind: "expired",
        txId: what.fate.txId,
        attempts: Math.max(1, what.fate.attempts),
        ...(what.phaseOver ? { phaseOver: true } : {}),
        ...(what.bountyOver !== null ? { bountyOver: what.bountyOver } : {}),
        ...(what.fate.kind === "failed" ? { feePaid: true } : {}),
      };
    // "landed" does not follow from the SDK's calls: one success ends them. It is left as it is.
    case "landed":
    case "none":
      return detail;
  }
}
