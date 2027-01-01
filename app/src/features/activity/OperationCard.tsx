import { useId, useState } from "react";
import { cn } from "../../lib/cn.ts";
import { Dot } from "../../ui/Badge.tsx";
import { IconChevronDown } from "../../ui/icons.tsx";
import { ProofPipeline } from "../proof/ProofPipeline.tsx";
import { useClock } from "./context.ts";
import { currentTx, type OperationView, operationTxs, type TxView } from "./model.ts";
import { NarrationLog } from "./Narration.tsx";
import {
  actorText,
  chainTime,
  failureText,
  operationStatusText,
  operationTitle,
  secondsText,
  secondsToFinality,
  userAddressOf,
} from "./narrator.ts";
import { StageDots } from "./StageTrack.tsx";
import { TxCard, TxRow } from "./TxCard.tsx";

/** Transactions of a chunked proof that are shown one line each. */
const CONDENSED = new Set(["write-proof-chunk", "verify-proof-step"]);

/** Board values for a failing board check, when the caller knows them (the walkthrough does). */
export type BoardValues = {
  readonly cells: Uint8Array | null;
  readonly givens: Uint8Array | null;
};

/** Props of {@link OperationCard}. */
export type OperationCardProps = {
  op: OperationView;
  /** Open at first; the reader's choice is kept after. */
  defaultOpen?: boolean;
  /** Show what each check protects against from the start. */
  explainChecks?: boolean;
  board?: BoardValues | null;
  className?: string;
};

/**
 * One operation: a header that says what, who and how far, and, opened, the
 * narrator's account, the proof pipeline in proof mode, and every
 * transaction with its stages and the program's checks. The long runs of a
 * chunked proof (25 uploads, 4 verification steps) are one line each, so a
 * STARK's 31 transactions stay readable and cheap to draw.
 */
export function OperationCard({
  op,
  defaultOpen = false,
  explainChecks = false,
  board = null,
  className,
}: OperationCardProps) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const running = op.status === "running";
  const tx = currentTx(op);
  return (
    <article
      aria-label={`${operationTitle(op)}, ${actorText(op)}`}
      data-operation={op.id}
      data-kind={op.kind ?? "unknown"}
      data-status={op.status}
      className={cn(
        "rounded-lg border bg-surface transition-[border-color] duration-(--dur-base)",
        op.status === "failed" ? "border-danger/35" : open ? "border-line-strong" : "border-line",
        className,
      )}
    >
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen(!open)}
          className="flex w-full items-center gap-3 rounded-lg px-4 py-3 text-left transition-quiet hover:bg-sunken/60 pointer-coarse:min-h-11"
        >
          <StatusDot op={op} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="truncate font-medium text-ink text-sm">{operationTitle(op)}</span>
              <span className="tabular shrink-0 font-mono text-[0.625rem] text-ink-faint">
                {chainTime(op.startedUnixTimestamp)}
              </span>
            </span>
            <span className="flex min-w-0 items-center gap-2 text-xs">
              <OperationStatus op={op} />
              <span aria-hidden="true" className="text-ink-faint">
                ·
              </span>
              <span className="truncate text-ink-muted">{actorText(op)}</span>
            </span>
          </span>
          {tx && running ? <StageDots tx={tx} /> : null}
          <IconChevronDown
            size={16}
            className={cn(
              "motion-fade shrink-0 text-ink-faint transition-transform duration-(--dur-base) ease-out",
              open && "rotate-180",
            )}
          />
        </button>
      </h3>
      {open ? (
        <div
          id={bodyId}
          className="flex flex-col gap-4 border-line border-t px-4 pt-4 pb-4 animate-enter"
        >
          <NarrationLog op={op} />
          <OperationBody op={op} explainChecks={explainChecks} board={board} />
        </div>
      ) : (
        <div id={bodyId} hidden />
      )}
    </article>
  );
}

/** The pipeline, the transactions and the outcome of an operation. */
export function OperationBody({
  op,
  explainChecks = false,
  board = null,
  pipeline = true,
}: {
  op: OperationView;
  explainChecks?: boolean;
  board?: BoardValues | null;
  /** Shows the compact proof pipeline; off where the stages under the hood show instead. */
  pipeline?: boolean;
}) {
  const txs = operationTxs(op);
  const userAddress = userAddressOf(op);
  // In the order built: a run of condensed transactions takes the place of its first.
  type Item =
    | { readonly kind: "tx"; readonly tx: TxView }
    | { readonly kind: "run"; readonly label: string; readonly txs: TxView[] };
  const items: Item[] = [];
  const runs = new Map<string, TxView[]>();
  for (const tx of txs) {
    if (tx.label && CONDENSED.has(tx.label)) {
      let run = runs.get(tx.label);
      if (!run) {
        run = [];
        runs.set(tx.label, run);
        items.push({ kind: "run", label: tx.label, txs: run });
      }
      run.push(tx);
    } else {
      items.push({ kind: "tx", tx });
    }
  }
  // A condensed transaction that failed or was resent is shown in full too.
  const troubled = [...runs.values()]
    .flat()
    .filter((t) => t.status === "failed" || t.attempts.length > 1);
  const error = op.finished?.error ?? null;
  const explained = error !== null && txs.some((t) => t.failure !== null);
  return (
    <>
      {op.proof && pipeline ? <ProofPipeline op={op} /> : null}
      {items.map((item) =>
        item.kind === "tx" ? (
          <TxCard
            key={item.tx.id}
            tx={item.tx}
            userAddress={userAddress}
            simulated={op.simulated}
            explainChecks={explainChecks}
            boardCells={board?.cells ?? null}
            boardGivens={board?.givens ?? null}
          />
        ) : (
          <TxRuns
            key={item.label}
            title={item.label === "write-proof-chunk" ? "Chunk uploads" : "Verification steps"}
            txs={item.txs}
          />
        ),
      )}
      {troubled.map((tx) => (
        <TxCard key={`full-${tx.id}`} tx={tx} userAddress={userAddress} simulated={op.simulated} />
      ))}
      {error && !explained ? (
        <p
          role="status"
          data-error={error.kind}
          className={cn(
            "rounded-md px-3 py-2 text-ink text-sm animate-enter",
            // Not known whether it landed is not a failure (spec 8 "Devnet").
            error.kind === "outcome-unknown" ? "bg-warning-soft" : "bg-danger-soft",
          )}
        >
          {failureText(error)}
        </p>
      ) : null}
    </>
  );
}

/** A run of one-line transactions under a disclosure. */
function TxRuns({ title, txs }: { title: string; txs: readonly TxView[] }) {
  const done = txs.filter((t) => t.stage === "confirmed" || t.stage === "finalized").length;
  return (
    <details className="group rounded-md border border-line border-dashed bg-surface">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-md px-3 py-2 text-xs transition-quiet hover:bg-sunken/60 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
        <span className="text-ink">
          {title}
          <span className="ml-2 text-ink-faint">{txs.length} transactions</span>
        </span>
        <span className="flex items-center gap-2">
          <span className="tabular font-mono text-ink-faint">
            {done}/{txs.length} confirmed
          </span>
          <IconChevronDown
            size={14}
            className="motion-fade text-ink-faint transition-transform duration-(--dur-base) group-open:rotate-180"
          />
        </span>
      </summary>
      <ol className="flex flex-col divide-y divide-line border-line border-t px-3">
        {txs.map((tx) => (
          <TxRow key={tx.id} tx={tx} />
        ))}
      </ol>
    </details>
  );
}

const DOT: Record<OperationView["status"], string> = {
  running: "bg-accent",
  succeeded: "bg-success",
  failed: "bg-danger",
  cancelled: "bg-ink-faint",
  unknown: "bg-warning",
};

function StatusDot({ op }: { op: OperationView }) {
  return (
    <span className="grid size-4 shrink-0 place-items-center">
      <Dot className={DOT[op.status]} live={op.status === "running"} />
    </span>
  );
}

/** The operation's state in words; a leaf, as it reads the clock. */
function OperationStatus({ op }: { op: OperationView }) {
  const clock = useClock();
  const tx = currentTx(op);
  let text = operationStatusText(op, clock?.slot ?? null);
  if (op.status === "succeeded" && tx && clock) {
    const left = secondsToFinality(tx, clock.slot, clock.msPerSlot);
    text = left !== null ? `confirmed · finalizing in ${secondsText(left)}` : "finalized";
  }
  return (
    <span
      data-status-text
      className={cn(
        "shrink-0",
        op.status === "failed"
          ? "text-danger"
          : op.status === "running"
            ? "text-ink"
            : op.status === "unknown"
              ? "text-warning"
              : "text-ink-faint",
      )}
    >
      {text}
    </span>
  );
}
