import { useId, useState } from "react";
import { type ProofSystem, type SchemeInfo, schemesInMask } from "../../chain/index.ts";
import { cn } from "../../lib/cn.ts";
import type { BoxSide } from "../../sudoku/index.ts";
import { Badge, PROOF_SYSTEM_LABELS, toneClasses } from "../../ui/Badge.tsx";
import { Spinner } from "../../ui/Spinner.tsx";
import { deliveryText, figureRows } from "./figures.ts";
import { proverLoader } from "./provers.ts";

const CHECKED: Record<ProofSystem, string> = {
  groth16: "has-checked:border-proof-groth16/45",
  plonk: "has-checked:border-proof-plonk/45",
  stark: "has-checked:border-proof-stark/45",
};

const WASH: Record<ProofSystem, string> = {
  groth16: "has-checked:bg-proof-groth16-soft",
  plonk: "has-checked:bg-proof-plonk-soft",
  stark: "has-checked:bg-proof-stark-soft",
};

/** Where the chosen scheme's prover stands. */
export type ProverStatus = "idle" | "loading" | "ready" | "failed";

/** The prover status of the chosen scheme. */
function statusOf(
  status: { scheme: number; status: ProverStatus } | null,
  chosen: SchemeInfo | null,
): ProverStatus {
  if (status === null || chosen === null || status.scheme !== chosen.id) return "idle";
  return status.status;
}

/** Props of {@link ProveWithMenu}. */
export type ProveWithMenuProps = {
  /** The bounty's scheme, as its `schemes` mask (spec 15.2): one bit, or several on a bounty made before 13.14 was answered. */
  accepted: number;
  /** The chosen scheme id, or null before a choice. */
  value: number | null;
  onChange: (scheme: number) => void;
  boxSide?: BoxSide | null;
  /** Told when the chosen scheme's prover has loaded or failed to. */
  onProverStatus?: (scheme: number, status: ProverStatus) => void;
  className?: string;
};

/**
 * The solver's "Prove with" menu (spec 8, 15.2): one card per scheme the
 * bounty accepts, with its delivery, its transactions and the stub's
 * placeholder figures. Choosing a scheme, and only that, fetches its prover:
 * the loaders are on demand, so nothing loads while idle, on hover or on focus.
 */
export function ProveWithMenu({
  accepted,
  value,
  onChange,
  boxSide = null,
  onProverStatus,
  className,
}: ProveWithMenuProps) {
  const name = useId();
  const [status, setStatus] = useState<{ scheme: number; status: ProverStatus } | null>(null);
  const schemes = schemesInMask(accepted);
  const chosen = schemes.find((s) => s.id === value) ?? null;

  const choose = (scheme: SchemeInfo) => {
    onChange(scheme.id);
    setStatus({ scheme: scheme.id, status: "loading" });
    onProverStatus?.(scheme.id, "loading");
    proverLoader(scheme)().then(
      () => {
        setStatus((s) => (s?.scheme === scheme.id ? { scheme: scheme.id, status: "ready" } : s));
        onProverStatus?.(scheme.id, "ready");
      },
      () => {
        setStatus((s) => (s?.scheme === scheme.id ? { scheme: scheme.id, status: "failed" } : s));
        onProverStatus?.(scheme.id, "failed");
      },
    );
  };

  return (
    <fieldset className={cn("@container/prove flex min-w-0 flex-col gap-3", className)}>
      <legend className="mb-3 flex w-full flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-ink text-sm">Prove with</span>
        <Badge appearance="outline" className="h-5 px-2 text-2xs">
          Preview · stub provers
        </Badge>
      </legend>
      {schemes.length === 0 ? (
        <p className="text-ink-muted text-sm">This bounty accepts no scheme this app knows.</p>
      ) : null}
      <div className="grid grid-cols-1 gap-2 @[36rem]/prove:grid-cols-2">
        {schemes.map((scheme) => {
          const unsupported = boxSide !== null && !scheme.boxSides.includes(boxSide);
          const rows = figureRows(scheme);
          const isChosen = scheme.id === value;
          return (
            <label
              key={scheme.key}
              data-scheme={scheme.key}
              data-checked={isChosen}
              className={cn(
                "flex min-h-11 flex-col gap-2 rounded-md border border-line bg-surface p-3 transition-quiet",
                "has-focus-visible:outline-2 has-focus-visible:outline-accent has-focus-visible:outline-offset-2",
                CHECKED[scheme.system],
                WASH[scheme.system],
                unsupported
                  ? "cursor-not-allowed opacity-60"
                  : "cursor-pointer hover:border-line-strong",
              )}
            >
              <span className="flex items-center gap-2.5">
                <input
                  type="radio"
                  name={name}
                  value={scheme.id}
                  checked={isChosen}
                  disabled={unsupported}
                  onChange={() => choose(scheme)}
                  className="peer sr-only"
                />
                <span
                  aria-hidden="true"
                  className={cn(
                    "grid size-4 shrink-0 place-items-center rounded-full border border-line-strong bg-canvas transition-quiet",
                    "peer-checked:border-transparent",
                    isChosen && toneClasses[scheme.system].dot,
                  )}
                >
                  <span
                    className={cn(
                      "motion-fade size-1.5 rounded-full bg-canvas transition-[scale,opacity] duration-(--dur-base) ease-out",
                      isChosen ? "scale-100 opacity-100" : "scale-50 opacity-0",
                    )}
                  />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium text-ink text-sm">{scheme.label}</span>
                  <span className="text-ink-muted text-xs">
                    {PROOF_SYSTEM_LABELS[scheme.system]} · {deliveryText(scheme)}
                  </span>
                </span>
              </span>
              <span className="grid grid-cols-3 gap-2 pl-6.5">
                {rows
                  .filter((r) => r.key !== "transactions")
                  .map((r) => (
                    <span key={r.key} className="flex min-w-0 flex-col">
                      <span className="text-[0.625rem] text-ink-faint">{r.label}</span>
                      <span className="tabular break-words font-mono text-ink text-xs">
                        {r.placeholder}
                      </span>
                    </span>
                  ))}
              </span>
              <span className="pl-6.5 text-[0.625rem] text-ink-faint">
                Placeholders of the stub prover, not figures of {scheme.label}.
              </span>
            </label>
          );
        })}
      </div>
      <ProverLine scheme={chosen} status={statusOf(status, chosen)} />
    </fieldset>
  );
}

function ProverLine({ scheme, status }: { scheme: SchemeInfo | null; status: ProverStatus }) {
  const text = !scheme
    ? "Choose a scheme to fetch its prover. Nothing is fetched before."
    : status === "loading"
      ? `Fetching the stub prover for ${scheme.label}…`
      : status === "ready"
        ? "Stub prover ready. It checks your solution as a witness would, then writes random bytes in place of a proof."
        : status === "failed"
          ? "The prover did not load. Choose the scheme again to retry."
          : `${scheme.label} chosen.`;
  return (
    <p
      role="status"
      data-prover={status}
      className={cn(
        "flex min-h-5 items-center gap-2 text-xs",
        status === "failed" ? "text-danger" : "text-ink-muted",
      )}
    >
      {status === "loading" ? <Spinner className="size-3.5" /> : null}
      {text}
    </p>
  );
}
