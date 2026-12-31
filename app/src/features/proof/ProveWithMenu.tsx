import { useId } from "react";
import { type ProofSystem, schemeById } from "../../chain/index.ts";
import { cn } from "../../lib/cn.ts";
import type { BoxSide } from "../../sudoku/index.ts";
import { Badge, PROOF_SYSTEM_LABELS, toneClasses } from "../../ui/Badge.tsx";
import { IconAlert } from "../../ui/icons.tsx";
import { ONE_PARTY_SETUP, UNAUDITED_VERIFIER } from "../bounty/WarningList.tsx";
import { deliveryText, type FigureMark, figureRows } from "./figures.ts";
import { canSolveHere, type ProofNetwork } from "./offered.ts";

const WASH: Record<ProofSystem, string> = {
  groth16: "border-proof-groth16/45 bg-proof-groth16-soft",
  plonk: "border-proof-plonk/45 bg-proof-plonk-soft",
  stark: "border-proof-stark/45 bg-proof-stark-soft",
};

const MARK_TONE: Record<FigureMark, string> = {
  measured: "text-success",
  estimate: "text-ink-muted",
  placeholder: "text-ink-faint",
  none: "text-ink-faint",
};

/** Props of {@link ProveWithMenu}. */
export type ProveWithMenuProps = {
  /** The bounty's scheme id (spec 15.2). */
  scheme: number;
  boxSide: BoxSide;
  network: ProofNetwork;
  className?: string;
};

/**
 * The solver's "Prove with" menu (spec 8 "Solving"): the bounty's one scheme,
 * with its figures, each marked as measured, a spec estimate or a
 * placeholder. Nothing here loads a prover: it is fetched when the proof
 * starts (15.2). A scheme this app has no prover for is shown by its id.
 */
export function ProveWithMenu({ scheme: id, boxSide, network, className }: ProveWithMenuProps) {
  const name = useId();
  const scheme = schemeById(id);
  const provable = canSolveHere(network, id, boxSide);
  const rows = scheme ? figureRows(scheme, boxSide).filter((r) => r.key !== "transactions") : [];
  return (
    <fieldset
      className={cn("@container/prove flex min-w-0 flex-col gap-3", className)}
      data-prove-with=""
    >
      <legend className="mb-3 flex w-full flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-ink text-sm">Prove with</span>
        {network === "simulation" ? (
          <Badge appearance="outline" className="h-5 px-2 text-2xs">
            Simulation · stub prover
          </Badge>
        ) : null}
      </legend>
      {scheme === null || !provable ? (
        <p className="text-ink-muted text-sm" data-scheme-unsupported={id}>
          This bounty uses scheme {id}
          {scheme ? ` (${scheme.label})` : ""}, and this app has no prover for it
          {scheme ? " on this network and board size" : ""}. You can read the bounty, and its
          creator can close it, but it cannot be solved here.
        </p>
      ) : (
        <label
          data-scheme={scheme.key}
          data-checked="true"
          className={cn(
            "flex min-h-11 flex-col gap-2 rounded-md border bg-surface p-3",
            "has-focus-visible:outline-2 has-focus-visible:outline-accent has-focus-visible:outline-offset-2",
            WASH[scheme.system],
          )}
        >
          <span className="flex items-center gap-2.5">
            <input
              type="radio"
              name={name}
              value={scheme.id}
              checked
              readOnly
              className="sr-only"
            />
            <span
              aria-hidden="true"
              className={cn(
                "grid size-4 shrink-0 place-items-center rounded-full",
                toneClasses[scheme.system].dot,
              )}
            >
              <span className="size-1.5 rounded-full bg-canvas" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex flex-wrap items-center gap-x-2 font-medium text-ink text-sm">
                {scheme.label}
                {scheme.built ? null : (
                  <Badge appearance="outline" className="h-4 px-1.5 font-normal text-[0.625rem]">
                    preview
                  </Badge>
                )}
              </span>
              <span className="text-ink-muted text-xs">
                {PROOF_SYSTEM_LABELS[scheme.system]} · {deliveryText(scheme)}
              </span>
            </span>
          </span>
          <span className="grid grid-cols-3 gap-2 pl-6.5">
            {rows.map((r) => (
              <span key={r.key} className="flex min-w-0 flex-col" data-figure={r.mark}>
                <span className="text-[0.625rem] text-ink-faint">{r.label}</span>
                <span className="tabular break-words font-mono text-ink text-xs">{r.value}</span>
                <span className={cn("text-[0.625rem]", MARK_TONE[r.mark])} title={r.source}>
                  {r.markText}
                </span>
              </span>
            ))}
          </span>
        </label>
      )}
      {scheme?.built && provable ? (
        <p
          className="flex items-start gap-2.5 text-ink-muted text-xs"
          data-warning={scheme.onePartySetup ? "one-party-setup" : "unaudited-verifier"}
        >
          <IconAlert size={14} className="mt-0.5 shrink-0 text-warning" />
          <span className="min-w-0">
            {scheme.onePartySetup ? ONE_PARTY_SETUP : UNAUDITED_VERIFIER}
          </span>
        </p>
      ) : null}
      {scheme !== null && provable ? (
        // What each mark rests on: where a figure was measured, or which estimate it is (spec 8 "Figures").
        <ul className="flex flex-col gap-0.5 text-[0.625rem] text-ink-faint" data-figure-sources="">
          {rows.map((r) => (
            <li key={r.key}>
              {r.label}: {r.source}
            </li>
          ))}
        </ul>
      ) : null}
      {scheme !== null && provable ? (
        <p className="text-ink-muted text-xs" data-prover-note="">
          {network === "devnet"
            ? "The proof is made in this browser, and your solution never leaves it. The prover is downloaded when you press Prove, not before."
            : "On the simulation a stub stands in for the prover: it checks your solution, waits, and writes random bytes in place of a proof."}
        </p>
      ) : null}
    </fieldset>
  );
}
