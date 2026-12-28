import { useId } from "react";
import { type ProofSystem, SCHEMES, type SchemeInfo } from "../../chain/index.ts";
import { cn } from "../../lib/cn.ts";
import type { BoxSide } from "../../sudoku/index.ts";
import { Badge, PROOF_SYSTEM_LABELS, toneClasses } from "../../ui/Badge.tsx";
import { RadioChip } from "../../ui/CheckboxChip.tsx";
import { deliveryText, figureRows } from "./figures.ts";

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
  /** The chosen scheme id, or null before a choice. */
  value: number | null;
  onChange: (id: number) => void;
  /** The board size, to leave out schemes the preview does not offer for it. */
  boxSide?: BoxSide | null;
  className?: string;
};

/**
 * The bounty's one proof scheme in proof mode (spec 8, 15.2): radio buttons
 * drawn as chips, grouped by proof system in its tint, all in one group.
 * Each shows the stub's placeholder figures, labelled as placeholders, next
 * to the spec's estimates, labelled with their source.
 */
export function SchemePicker({ value, onChange, boxSide = null, className }: SchemePickerProps) {
  const name = useId();
  return (
    <fieldset
      className={cn("@container/schemes flex min-w-0 flex-col gap-6", className)}
      data-selected={value ?? ""}
    >
      <legend className="sr-only">Proof scheme</legend>
      <p className="flex flex-wrap items-center gap-2 text-ink-muted text-xs">
        <Badge appearance="outline" className="h-5 px-2 text-2xs">
          Preview
        </Badge>
        Scheme ids are a table in the app until M12 fixes them in the program. Figures are estimates
        from the spec or placeholders of the stub provers, never measurements.
      </p>
      {SYSTEMS.map((system) => {
        const schemes = SCHEMES.filter((s) => s.system === system);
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
                />
              ))}
            </ul>
          </section>
        );
      })}
      <p className="text-ink-muted text-xs">
        A bounty accepts one scheme (15.2). To compare schemes, create a bounty for each.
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
}: {
  scheme: SchemeInfo;
  name: string;
  checked: boolean;
  onSelect: () => void;
  boxSide: BoxSide | null;
}) {
  const unsupported = boxSide !== null && !scheme.boxSides.includes(boxSide);
  const rows = figureRows(scheme);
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
        reason={unsupported ? "Not offered for this board size in the preview." : undefined}
        className="w-full"
        label={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {scheme.label}
            {scheme.devnetOnly ? (
              <Badge appearance="outline" className="h-4 px-1.5 font-normal text-[0.625rem]">
                devnet only
              </Badge>
            ) : null}
          </span>
        }
        detail={`${scheme.toolchain} · ${deliveryText(scheme)}`}
      />
      <p className="px-1 text-[0.625rem] text-ink-faint">
        Figures: the stub's placeholders, and under each the spec's estimate.
      </p>
      <dl
        aria-label={`${scheme.label}: stub placeholders and the spec's estimates`}
        className="grid grid-cols-2 gap-x-4 gap-y-2.5 px-1 @[27rem]/scheme:grid-cols-4"
      >
        {rows.map((row) => (
          <div key={row.key} className="flex min-w-0 flex-col gap-0.5">
            <dt className="text-[0.625rem] text-ink-faint uppercase tracking-wide">{row.label}</dt>
            <dd className="tabular whitespace-nowrap font-mono text-ink text-xs">
              <span className="sr-only">Placeholder: </span>
              {row.placeholder}
            </dd>
            <dd className="text-[0.6875rem] text-ink-muted leading-snug" title={row.source}>
              {row.cited}
            </dd>
          </div>
        ))}
      </dl>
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
    </li>
  );
}
