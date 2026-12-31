import { useId } from "react";
import type { ProofSystem, SchemeInfo } from "../../chain/index.ts";
import { cn } from "../../lib/cn.ts";
import type { BoxSide } from "../../sudoku/index.ts";
import { Badge, PROOF_SYSTEM_LABELS, toneClasses } from "../../ui/Badge.tsx";
import { RadioChip } from "../../ui/CheckboxChip.tsx";
import { IconAlert } from "../../ui/icons.tsx";
import { ONE_PARTY_SETUP, UNAUDITED_VERIFIER } from "../bounty/WarningList.tsx";
import { deliveryText, type FigureMark, figureRows } from "./figures.ts";

const SYSTEMS: readonly ProofSystem[] = ["groth16", "plonk", "stark"];

const SETUP: Record<SchemeInfo["setup"], string> = {
  "per-circuit": "setup per circuit",
  universal: "universal setup",
  none: "no trusted setup",
};

function systemLine(schemes: readonly SchemeInfo[]): string {
  const first = schemes[0];
  if (!first) return "";
  const parts = [`step ${first.step} of 15.4`, SETUP[first.setup]];
  if (first.postQuantum === "believed") parts.push("believed post-quantum");
  if (first.delivery === "chunked") parts.push("sent in chunks");
  return parts.join(" · ");
}

/** Props of {@link SchemePicker}. */
export type SchemePickerProps = {
  /** The schemes offered on this network (`offered.ts`). */
  schemes: readonly SchemeInfo[];
  /** The chosen scheme id, or null before a choice. */
  value: number | null;
  onChange: (id: number) => void;
  /** The board size: the figures are for it, and a scheme without it cannot be chosen. */
  boxSide: BoxSide;
  /** Whether this app can prove for a scheme on this board size. */
  canProve: (scheme: number) => boolean;
  className?: string;
};

const MARK_TONE: Record<FigureMark, string> = {
  measured: "text-success",
  estimate: "text-ink-muted",
  placeholder: "text-ink-faint",
  none: "text-ink-faint",
};

/**
 * The bounty's one proof scheme (spec 8 "Creating", 15.2): radio buttons
 * drawn as chips, under a heading per proof system in its tint, all in one
 * group, so exactly one is chosen. A scheme that is not built is marked as a
 * preview. Each figure is marked as measured, a spec estimate or a
 * placeholder (`figures.ts`). Beside the choice, a scheme whose keys come
 * from one party carries its warning (15.6).
 */
export function SchemePicker({
  schemes: offered,
  value,
  onChange,
  boxSide,
  canProve,
  className,
}: SchemePickerProps) {
  const name = useId();
  return (
    <fieldset
      className={cn("@container/schemes flex min-w-0 flex-col gap-6", className)}
      data-selected={value ?? ""}
    >
      <legend className="sr-only">Proof scheme</legend>
      <p className="text-ink-muted text-xs">
        Choose how solvers prove they solved it. Each figure says whether it was measured, comes
        from an estimate in the spec, or is a placeholder.
      </p>
      {SYSTEMS.map((system) => {
        const schemes = offered.filter((s) => s.system === system);
        if (schemes.length === 0) return null;
        return (
          <section
            key={system}
            aria-label={PROOF_SYSTEM_LABELS[system]}
            data-system={system}
            className="flex flex-col gap-3"
          >
            <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className={cn("size-2 rounded-[2px]", toneClasses[system].dot)}
                />
                <h4 className={cn("font-medium text-sm", toneClasses[system].text)}>
                  {PROOF_SYSTEM_LABELS[system]}
                </h4>
              </span>
              <span className="text-ink-faint text-xs">{systemLine(schemes)}</span>
            </header>
            <ul className="grid grid-cols-1 gap-3 @[44rem]/schemes:grid-cols-2">
              {schemes.map((scheme) => (
                <SchemeOption
                  key={scheme.key}
                  scheme={scheme}
                  name={name}
                  checked={value === scheme.id}
                  onSelect={() => onChange(scheme.id)}
                  boxSide={boxSide}
                  unsupported={!canProve(scheme.id)}
                />
              ))}
            </ul>
          </section>
        );
      })}
      <p className="text-ink-muted text-xs">
        A bounty takes one scheme. To compare schemes, create a bounty for each.
      </p>
      {value === null ? (
        <p data-note="none-chosen" className="text-ink-muted text-xs animate-enter">
          Choose a scheme.
        </p>
      ) : null}
    </fieldset>
  );
}

function SchemeOption({
  scheme,
  name,
  checked,
  onSelect,
  boxSide,
  unsupported,
}: {
  scheme: SchemeInfo;
  name: string;
  checked: boolean;
  onSelect: () => void;
  boxSide: BoxSide;
  unsupported: boolean;
}) {
  const rows = figureRows(scheme, boxSide);
  const size = `${boxSide * boxSide}x${boxSide * boxSide}`;
  return (
    <li
      data-scheme={scheme.key}
      data-checked={checked}
      className="@container/scheme flex min-w-0 flex-col gap-2"
    >
      <RadioChip
        checked={checked}
        onSelect={onSelect}
        tint={scheme.system}
        name={name}
        value={String(scheme.id)}
        disabled={unsupported}
        reason={unsupported ? `Not offered for a ${size} board.` : undefined}
        className="w-full"
        label={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {scheme.label}
            {scheme.built ? null : (
              <Badge appearance="outline" className="h-4 px-1.5 font-normal text-[0.625rem]">
                preview
              </Badge>
            )}
            {scheme.devnetOnly ? (
              <Badge appearance="outline" className="h-4 px-1.5 font-normal text-[0.625rem]">
                devnet only
              </Badge>
            ) : null}
          </span>
        }
        detail={`${scheme.toolchain} · ${deliveryText(scheme)}`}
      />
      {scheme.built ? null : (
        <p className="px-1 text-[0.625rem] text-ink-faint">
          A preview: this scheme is not built, so only the simulation offers it, with a stub prover.
        </p>
      )}
      <dl
        aria-label={`${scheme.label}: figures for a ${size} board`}
        className="grid grid-cols-2 gap-x-4 gap-y-2.5 px-1 @[27rem]/scheme:grid-cols-4"
      >
        {rows.map((row) => (
          <div key={row.key} className="flex min-w-0 flex-col gap-0.5" data-figure={row.mark}>
            <dt className="text-[0.625rem] text-ink-faint uppercase tracking-wide">{row.label}</dt>
            <dd className="tabular font-mono text-ink text-xs">{row.value}</dd>
            <dd
              className={cn("text-[0.6875rem] leading-snug", MARK_TONE[row.mark])}
              title={row.source}
            >
              {row.markText}
            </dd>
          </div>
        ))}
      </dl>
      {checked ? (
        <ul className="flex flex-col gap-1 px-1 text-[0.6875rem] text-ink-faint animate-enter">
          {rows.map((row) => (
            <li key={row.key}>
              {row.label}: {row.source}
            </li>
          ))}
        </ul>
      ) : null}
      {checked && scheme.notes.length > 0 ? (
        <ul className="flex flex-col gap-1 px-1 text-ink-muted text-xs animate-enter">
          {scheme.notes.map((note) => (
            <li key={note} className="flex gap-2">
              <span
                aria-hidden="true"
                className={cn(
                  "mt-1.5 size-1 shrink-0 rounded-full",
                  toneClasses[scheme.system].dot,
                )}
              />
              {note}
            </li>
          ))}
        </ul>
      ) : null}
      {checked && scheme.built ? (
        // Beside the choice (spec 8 "A one-party setup"), so that it is read with it.
        <p
          className="flex items-start gap-2.5 px-1 text-ink-muted text-sm animate-enter"
          data-warning={scheme.onePartySetup ? "one-party-setup" : "unaudited-verifier"}
        >
          <IconAlert size={16} className="mt-0.5 shrink-0 text-warning" />
          <span className="min-w-0">
            {scheme.onePartySetup ? ONE_PARTY_SETUP : UNAUDITED_VERIFIER}
          </span>
        </p>
      ) : null}
    </li>
  );
}
