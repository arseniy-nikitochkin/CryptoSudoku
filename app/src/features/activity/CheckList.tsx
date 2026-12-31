import { useState } from "react";
import { type CheckSpec, INSTRUCTIONS, type InstructionName } from "../../chain/index.ts";
import { cn } from "../../lib/cn.ts";
import { IconCheck } from "../../ui/icons.tsx";
import { IconDash, IconDashedRing, IconX } from "../../ui/icons-extra.tsx";
import { BoardFigure } from "./BoardFigure.tsx";
import { type CheckView, checksById, type InstructionRow, type TxView } from "./model.ts";
import {
  boardFailureText,
  checkKindText,
  checkPurpose,
  checkRowText,
  errorCodeText,
  errorMessage,
  programText,
} from "./narrator.ts";

/** A row's state: as reported, or waiting, or never reached because an earlier check failed. */
type RowState = CheckView["status"] | "pending" | "not-reached";

const MARK: Record<RowState, string> = {
  pass: "bg-accent text-accent-ink",
  "inferred-pass": "border border-accent text-accent",
  fail: "bg-danger text-canvas",
  "inferred-fail": "border border-danger text-danger",
  "not-simulated": "text-ink-faint",
  skipped: "text-ink-faint",
  pending: "border border-line-strong",
  "not-reached": "border border-line",
};

function CheckMark({ state }: { state: RowState }) {
  return (
    <span
      key={state}
      aria-hidden="true"
      className={cn(
        "motion-fade grid size-4 shrink-0 place-items-center rounded-full transition-[opacity,scale] duration-(--dur-base) ease-out starting:scale-50 starting:opacity-0",
        MARK[state],
      )}
    >
      {state === "pass" || state === "inferred-pass" ? (
        <IconCheck size={11} strokeWidth={2.5} />
      ) : state === "fail" || state === "inferred-fail" ? (
        <IconX size={11} strokeWidth={2.5} />
      ) : state === "not-simulated" ? (
        <IconDashedRing size={16} strokeWidth={1.5} />
      ) : state === "skipped" ? (
        <IconDash size={12} />
      ) : null}
    </span>
  );
}

/** Each catalogue check with what was reported for it; those after a failure were never reached. */
function checkRows(
  checks: readonly CheckSpec[],
  reported: ReadonlyMap<string, CheckView>,
  failedId: string | null,
  neverRan: boolean,
  txFailed: boolean,
): { check: CheckSpec; found: CheckView | null; state: RowState }[] {
  const out: { check: CheckSpec; found: CheckView | null; state: RowState }[] = [];
  let seenFailure = false;
  for (const check of checks) {
    const found = reported.get(check.id) ?? null;
    let state: RowState;
    if (found) state = found.status;
    else if (seenFailure || neverRan || txFailed) state = "not-reached";
    else state = "pending";
    if (found !== null && found.checkId === failedId) seenFailure = true;
    out.push({ check, found, state });
  }
  return out;
}

/** Props of {@link InstructionChecks}. */
export type InstructionChecksProps = {
  tx: TxView;
  row: InstructionRow;
  /** Board values to draw behind a failing board check, when the caller has them. */
  cells?: Uint8Array | null;
  givens?: Uint8Array | null;
  /** Show what each check protects against. */
  explain?: boolean;
};

/**
 * The checks of one program instruction in the order it makes them
 * (`program.ts` catalogue), filling in one by one as `check` events arrive.
 * Each row has its status, its kind, and for a failure the error it raised
 * (5.7) in words, with the cell and unit on a small board when it is a board
 * check. Account checks are marked as not simulated (spec 8).
 */
export function InstructionChecks({
  tx,
  row,
  cells = null,
  givens = null,
  explain: explainDefault = false,
}: InstructionChecksProps) {
  const [explain, setExplain] = useState(explainDefault);
  const spec = INSTRUCTIONS[row.name as InstructionName];
  if (!spec) return null;
  const reported = checksById(row.checks);
  const failedAt = row.checks.findIndex((c) => c.status === "fail" || c.status === "inferred-fail");
  const failedId = failedAt >= 0 ? (row.checks[failedAt]?.checkId ?? null) : null;
  const txFailed = tx.status === "failed";
  // An instruction after the failing one never ran.
  const failingIndex =
    tx.failure?.error.kind === "program" ? tx.failure.error.instructionIndex : null;
  const neverRan = txFailed && failingIndex !== null && row.index > failingIndex;
  const passed = row.checks.filter(
    (c) => c.status === "pass" || c.status === "inferred-pass",
  ).length;
  const run = row.checks[0]?.run ?? null;
  // On a real network the checks are not reported one by one; they are read off the result.
  const inferred = row.checks.some(
    (c) => c.status === "inferred-pass" || c.status === "inferred-fail",
  );

  const rows = checkRows(spec.checks, reported, failedId, neverRan, txFailed);

  return (
    <section
      aria-label={`Checks of ${spec.label}`}
      className={cn(
        "flex flex-col gap-2",
        spec.provisional && "rounded-md border border-line border-dashed p-3",
      )}
    >
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 className="font-medium text-ink text-sm">
          {spec.label}
          <span className="ml-2 font-normal text-ink-faint text-xs">
            {programText(row.program)}
          </span>
        </h4>
        <span className="flex items-center gap-3 text-ink-faint text-xs">
          <span className="tabular font-mono">
            {passed} of {spec.checks.length} passed
            {run === "preflight" ? " · preflight" : ""}
          </span>
          <button
            type="button"
            aria-pressed={explain}
            onClick={() => setExplain(!explain)}
            className="rounded-xs text-ink-muted underline decoration-line-strong underline-offset-2 transition-quiet hover:text-ink pointer-coarse:min-h-11"
          >
            {explain ? "Hide why" : "Why"}
          </button>
        </span>
      </header>
      {spec.provisional ? (
        <p className="text-ink-muted text-xs">
          Checks of the simulation's STARK preview: the program has no such instruction, so their
          order is illustrative.
        </p>
      ) : null}
      {inferred ? (
        <p className="text-ink-muted text-xs" data-inferred="">
          These checks are inferred from the result: the network reports only that the transaction
          landed, or the error it failed with, not each check.
        </p>
      ) : null}
      <ol className="flex flex-col">
        {rows.map(({ check, found, state }) => (
          <li
            key={check.id}
            data-check={check.id}
            data-status={state}
            className="flex flex-col border-line border-t py-1.5 first:border-t-0"
          >
            <div className="flex items-start gap-2.5">
              <span className="pt-0.5">
                <CheckMark state={state} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span
                  className={cn(
                    "text-sm leading-snug",
                    state === "pending" || state === "not-reached"
                      ? "text-ink-faint"
                      : state === "fail" || state === "inferred-fail"
                        ? "font-medium text-danger"
                        : state === "not-simulated" || state === "skipped"
                          ? "text-ink-muted"
                          : "text-ink",
                  )}
                >
                  {check.label}
                </span>
                {explain ? (
                  <span className="text-ink-muted text-xs">
                    {checkPurpose(spec.name, check.id)}
                  </span>
                ) : null}
              </span>
              <span className="flex shrink-0 flex-col items-end gap-0.5 pt-0.5 text-right">
                <span className="font-mono text-[0.625rem] text-ink-faint uppercase tracking-wide">
                  {checkKindText(check.kind)}
                </span>
                <span
                  className={cn(
                    "text-[0.6875rem]",
                    state === "fail" ? "text-danger" : "text-ink-faint",
                  )}
                >
                  {checkRowText(found, state === "not-reached")}
                </span>
              </span>
            </div>
            {found && (found.status === "fail" || found.status === "inferred-fail") ? (
              <FailurePanel check={found} instruction={spec.name} cells={cells} givens={givens} />
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

function FailurePanel({
  check,
  instruction,
  cells,
  givens,
}: {
  check: CheckView;
  instruction: InstructionName;
  cells: Uint8Array | null;
  givens: Uint8Array | null;
}) {
  const detail = check.detail;
  return (
    <div className="mt-2 ml-6.5 flex flex-col gap-3 rounded-md border border-danger/30 bg-danger-soft p-3 animate-enter @[26rem]/tx:flex-row">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 text-sm">
        {check.error ? (
          <>
            <p className="tabular font-medium font-mono text-danger text-xs">
              {errorCodeText(check.error)}
            </p>
            <p className="text-ink">{errorMessage(check.error)}</p>
          </>
        ) : null}
        {detail ? <p className="text-ink">{boardFailureText(detail)}</p> : null}
        <p className="text-ink-muted text-xs">
          What this check protects: {checkPurpose(instruction, check.checkId)}
        </p>
        <p className="text-ink-muted text-xs">
          {check.run === "preflight"
            ? "Found by the preflight simulation: nothing was sent and no fee was paid."
            : "The transaction landed, so its fee is paid; every other effect is rolled back."}
        </p>
      </div>
      {detail ? (
        <BoardFigure
          boxSide={detail.boxSide}
          failure={detail}
          cells={cells}
          givens={givens}
          className="w-28 shrink-0 self-start"
        />
      ) : null}
    </div>
  );
}
