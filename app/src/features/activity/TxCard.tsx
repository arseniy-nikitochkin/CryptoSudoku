import type { Address } from "@solana/kit";
import { cn } from "../../lib/cn.ts";
import { formatInteger, shortenAddress } from "../../lib/format.ts";
import { Address as AddressView } from "../../ui/Address.tsx";
import { Badge } from "../../ui/Badge.tsx";
import { IconFlowArrow } from "../../ui/icons-extra.tsx";
import { Meter } from "../../ui/Meter.tsx";
import { ExplorerLink } from "../devnet/explorer.tsx";
import { InstructionChecks } from "./CheckList.tsx";
import { useActivityView } from "./context.ts";
import { instructionRows, type TxView } from "./model.ts";
import {
  accountKindText,
  amountText,
  balanceReasonText,
  failureText,
  instructionText,
  isPreviewTx,
  partyText,
  programText,
  slotText,
  solText,
  txLabelText,
} from "./narrator.ts";
import { StageDots, StageTrack } from "./StageTrack.tsx";

/** Solana's base fee per signature, in lamports. */
const BASE_FEE = 5_000n;
const ZERO = BigInt(0);

/** The fee above the base fee: the priority fee. */
function priorityOf(fee: bigint): bigint {
  return fee > BASE_FEE ? fee - BASE_FEE : ZERO;
}

/** Props of {@link TxCard}. */
export type TxCardProps = {
  tx: TxView;
  /** The address of the person at this browser, to say "you" in money movements. */
  userAddress: Address | null;
  /** The transaction is one of the simulation: it is in no explorer. */
  simulated: boolean;
  /** Show what each check protects against from the start. */
  explainChecks?: boolean;
  /** Board values behind a failing board check, when the caller has them. */
  boardCells?: Uint8Array | null;
  boardGivens?: Uint8Array | null;
  className?: string;
};

/**
 * One transaction, all of it: its stages as a track, its size against the
 * 1,232-byte limit, its compute against its limit, its fee, its attempts, its
 * instructions with their programs, the program's checks filling in, the
 * money that moved and the accounts it changed. A container: it lays itself
 * out by its own width, so it reads the same in the dock and on a page.
 */
export function TxCard({
  tx,
  userAddress,
  simulated,
  explainChecks = false,
  boardCells = null,
  boardGivens = null,
  className,
}: TxCardProps) {
  const preview = isPreviewTx(tx);
  const sent =
    tx.landedSlot !== null ||
    tx.attempts.some((a) => a.signature === tx.signature && a.sent !== null);
  const rows = instructionRows(tx);
  const program = rows.filter((r) => r.program === "sudoku-bounty");
  return (
    <article
      aria-label={`${txLabelText(tx)} transaction`}
      data-tx={tx.id}
      data-status={tx.status}
      data-stage={tx.stage ?? "none"}
      className={cn(
        "@container/tx flex flex-col gap-4 rounded-lg border bg-surface p-4",
        tx.status === "failed" ? "border-danger/35" : "border-line",
        preview && "border-dashed",
        className,
      )}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-medium text-ink text-sm">
          {txLabelText(tx)}
          {preview ? (
            <Badge appearance="outline" className="h-5 px-2 text-2xs">
              Preview
            </Badge>
          ) : null}
        </h3>
        {!tx.signature ? null : simulated ? (
          <span className="tabular truncate font-mono text-2xs text-ink-faint" title={tx.signature}>
            {shortenAddress(tx.signature, 6)}
          </span>
        ) : (
          <span className="flex flex-wrap items-center gap-x-2">
            <AddressView value={tx.signature} kind="Signature" chars={6} />
            {/* Before it is sent, no explorer can know it. */}
            {sent ? <ExplorerLink kind="tx" value={tx.signature} /> : null}
          </span>
        )}
      </header>

      <StageTrack tx={tx} />

      <TxFigures tx={tx} />

      {tx.attempts.length > 1 || tx.attempts.some((a) => a.expired) ? <Attempts tx={tx} /> : null}

      {tx.failure ? (
        <p
          role="status"
          className={cn(
            "rounded-md px-3 py-2 text-sm",
            tx.failure.stage === "expiry" ? "bg-warning-soft text-ink" : "bg-danger-soft text-ink",
          )}
        >
          {failureText(tx.failure.error)}
        </p>
      ) : null}

      {rows.length > 0 ? (
        <section aria-label="Instructions" className="flex flex-col gap-1.5">
          <h4 className="eyebrow">Instructions</h4>
          <ol className="flex flex-col gap-1 text-xs">
            {rows.map((r) => (
              <li key={r.index} className="flex items-baseline gap-2">
                <span className="tabular w-4 shrink-0 font-mono text-ink-faint">{r.index + 1}</span>
                <span className={cn(r.program === "sudoku-bounty" ? "text-ink" : "text-ink-muted")}>
                  {instructionText(r.name)}
                </span>
                <span className="text-ink-faint">{programText(r.program)}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {program.map((row) => (
        <InstructionChecks
          key={row.index}
          tx={tx}
          row={row}
          explain={explainChecks}
          cells={boardCells}
          givens={boardGivens}
        />
      ))}

      {tx.balances.length > 0 ? <Balances tx={tx} userAddress={userAddress} /> : null}
      {tx.accountChanges.length > 0 ? <Accounts tx={tx} /> : null}
    </article>
  );
}

/** Size, compute and fee, each against its limit. */
function TxFigures({ tx }: { tx: TxView }) {
  const size = tx.sizeBytes;
  const max = tx.maxSizeBytes ?? 1_232;
  const limit = tx.computeUnitLimit;
  const used = tx.computeUnits;
  const priority = priorityOf(tx.feeLamports);
  return (
    <dl className="grid grid-cols-1 gap-3 @[24rem]/tx:grid-cols-3">
      <div className="flex flex-col gap-1.5">
        <dt className="eyebrow">Size</dt>
        <dd className="tabular font-mono text-ink text-xs">
          {size !== null ? formatInteger(size) : "—"}
          <span className="text-ink-faint"> / {formatInteger(max)} B</span>
        </dd>
        <dd>
          <Meter
            value={size ?? 0}
            max={max}
            label="Transaction size"
            valueText={
              size !== null ? `${formatInteger(size)} of ${formatInteger(max)} bytes` : "unknown"
            }
            tone={size !== null && size > max * 0.9 ? "warning" : "ink"}
          />
        </dd>
      </div>
      <div className="flex flex-col gap-1.5">
        <dt className="eyebrow">Compute</dt>
        <dd className="tabular font-mono text-ink text-xs">
          {used !== null ? formatInteger(used) : "—"}
          <span className="text-ink-faint">
            {" "}
            / {limit !== null && limit > 0 ? formatInteger(limit) : "default"} CU
          </span>
        </dd>
        <dd>
          <Meter
            value={used ?? 0}
            max={limit && limit > 0 ? limit : 200_000}
            label="Compute units used"
            valueText={
              used !== null
                ? `${formatInteger(used)} of ${limit ? formatInteger(limit) : "the default"} units`
                : "not yet run"
            }
            tone="accent"
          />
        </dd>
      </div>
      <div className="flex flex-col gap-1.5">
        <dt className="eyebrow">Fee</dt>
        <dd className="tabular font-mono text-ink text-xs">{solText(tx.feeLamports)}</dd>
        <dd className="text-[0.6875rem] text-ink-faint">
          {priority > ZERO
            ? `incl. priority ${solText(priority)} · ${formatInteger(tx.priorityFeeMicroLamports)} µL/CU`
            : "base fee only"}
        </dd>
      </div>
    </dl>
  );
}

/** Every attempt: an expired one with the slot it expired at, a resend with its raised fee. */
function Attempts({ tx }: { tx: TxView }) {
  return (
    <section aria-label="Attempts" className="flex flex-col gap-1.5">
      <h4 className="eyebrow">Attempts</h4>
      <ol className="flex flex-col gap-1">
        {tx.attempts.map((a) => (
          <li
            key={a.attempt}
            data-attempt={a.attempt}
            className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs animate-enter"
          >
            <span className="tabular w-16 shrink-0 font-mono text-ink">Attempt {a.attempt}</span>
            <span className="tabular font-mono text-ink-muted">
              {formatInteger(a.priorityFeeMicroLamports)} µL/CU · {solText(a.feeLamports)}
            </span>
            <span className={cn(a.expired ? "text-warning" : "text-ink-faint")}>
              {a.expired
                ? `expired at slot ${slotText(a.expired.slot)}`
                : a.sent
                  ? a.lastValidSlot === null
                    ? "sent"
                    : `valid to slot ${slotText(a.lastValidSlot)}`
                  : "signing"}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Money that moved: from, to, amount and why. */
function Balances({ tx, userAddress }: { tx: TxView; userAddress: Address | null }) {
  const { symbols } = useActivityView();
  return (
    <section aria-label="Money moved" className="flex flex-col gap-1.5">
      <h4 className="eyebrow">Money</h4>
      <ul className="flex flex-col gap-1.5">
        {tx.balances.map((b) => (
          <li
            key={b.seq}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 text-xs animate-enter"
          >
            <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-ink">
              <span className="capitalize">{partyText(b.from, b.reason, userAddress)}</span>
              <IconFlowArrow size={13} className="text-ink-faint" />
              <span>{partyText(b.to, b.reason, userAddress)}</span>
              <span className="text-ink-faint">· {balanceReasonText(b.reason)}</span>
            </span>
            <span
              className={cn(
                "tabular text-right font-mono",
                b.reason === "prize" ? "text-success" : "text-ink",
              )}
            >
              {amountText(b.amount, b.asset, b.decimals, symbols)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const CHANGE_TONE = {
  created: "accent",
  written: "neutral",
  closed: "closed",
} as const;

/** Accounts created, written or closed, with the fields written. */
function Accounts({ tx }: { tx: TxView }) {
  return (
    <section aria-label="Accounts changed" className="flex flex-col gap-1.5">
      <h4 className="eyebrow">Accounts</h4>
      <ul className="flex flex-col gap-1.5">
        {tx.accountChanges.map((a) => (
          <li
            key={a.seq}
            className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs animate-enter"
          >
            <span className="text-ink">{accountKindText(a.account)}</span>
            <span className="tabular font-mono text-ink-faint" title={a.address}>
              {shortenAddress(a.address)}
            </span>
            <Badge tone={CHANGE_TONE[a.change]} className="h-5 px-2 text-2xs">
              {a.change}
            </Badge>
            {a.provisional ? (
              <Badge appearance="outline" className="h-5 px-2 text-2xs">
                provisional
              </Badge>
            ) : null}
            {a.change === "written" && a.fields.length > 0 ? (
              <span className="min-w-0 font-mono text-[0.6875rem] text-ink-faint">
                {a.fields.join(", ")}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One transaction on one line, for long runs such as a proof's chunk uploads. */
export function TxRow({ tx }: { tx: TxView }) {
  return (
    <li
      data-tx={tx.id}
      data-status={tx.status}
      className="flex items-center justify-between gap-3 py-1 text-xs"
    >
      <span className="flex min-w-0 items-center gap-2">
        <StageDots tx={tx} />
        <span className={cn("truncate", tx.status === "failed" ? "text-danger" : "text-ink")}>
          {txLabelText(tx)}
        </span>
        {tx.attempts.length > 1 ? (
          <span className="text-warning">×{tx.attempts.length}</span>
        ) : null}
      </span>
      <span className="tabular shrink-0 font-mono text-ink-faint">
        {tx.landedSlot !== null ? slotText(tx.landedSlot) : (tx.stage ?? "")}
      </span>
    </li>
  );
}
