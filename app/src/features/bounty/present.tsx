import { formatAmount } from "../../chain/amounts.ts";
import type { Asset, BountyPhase, BountyView } from "../../chain/types.ts";
import { Badge, type BadgeTone, PHASE_LABELS } from "../../ui/Badge.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";

/** An amount in an asset's own units with its symbol: "0.5 SOL". */
export function amountText(amount: bigint, asset: Asset, maxFractionDigits?: number): string {
  const text =
    maxFractionDigits === undefined
      ? formatAmount(amount, asset.decimals)
      : formatAmount(amount, asset.decimals, { maxFractionDigits });
  return `${text} ${asset.symbol}`;
}

/** A small mark beside an amount in a token that is not on the app's list of well-known tokens (spec 8, warning 1). */
export function NotWellKnownMark({ asset }: { asset: Asset }) {
  if (asset.kind === "sol" || asset.wellKnown) return null;
  return (
    <Badge
      appearance="outline"
      data-not-well-known=""
      title="This token is not on the app's list of well-known tokens."
    >
      not well-known
    </Badge>
  );
}

/**
 * The label and colour of a phase. A proof-mode bounty is open until its
 * expiry, then expired until its creator closes it; it is closed once every
 * prize is won or it was refunded (7.5). Its phases borrow the colours of the
 * nearest commit-reveal one.
 */
export function phaseInfo(phase: BountyPhase, proof = false): { label: string; tone: BadgeTone } {
  if (phase === "open") return { label: "Open", tone: "commit" };
  if (proof && phase === "settlement") return { label: "Expired", tone: "gap" };
  return { label: PHASE_LABELS[phase], tone: phase };
}

/** A phase as a badge. A live dot marks a phase that is still taking actions. */
export function PhaseBadge({ phase, proof = false }: { phase: BountyPhase; proof?: boolean }) {
  const { label, tone } = phaseInfo(phase, proof);
  const live = phase === "commit" || phase === "reveal" || phase === "open";
  return (
    <Badge tone={tone} live={live} dot={!live} data-phase={phase}>
      {label}
    </Badge>
  );
}

/** The "Preview" mark of a bounty whose scheme is not built: only the simulation has it (spec 8). */
export function PreviewMark({ view }: { view: Pick<BountyView, "preview"> }) {
  return view.preview ? (
    <Badge appearance="outline" data-preview="">
      Preview
    </Badge>
  ) : null;
}

/** The deadline that matters while a bounty takes submissions: commit deadline, or a proof bounty's expiry. */
export function submissionDeadline(view: BountyView): number {
  const s = view.status.schedule;
  return s.kind === "commit-reveal" ? s.commitDeadline : s.expiry;
}

/**
 * True when every prize is paid. Such a bounty is settled, also before its reveal
 * deadline, so no deadline matters any more (spec 5.4, 8 "A fully paid bounty").
 */
export function allPaid(view: BountyView): boolean {
  return view.account.claimed === view.account.maxWinners;
}

/** The deadline a bounty page leads with in each phase, and what to call it. */
export function keyDeadline(view: BountyView): { label: string; deadline: number } {
  const s = view.status.schedule;
  if (s.kind === "proof")
    return {
      label: view.status.phase === "open" ? "Expires" : "Expired",
      deadline: s.expiry,
    };
  switch (view.status.phase) {
    case "gap":
      return { label: "Reveals open", deadline: s.revealOpens };
    case "reveal":
      return { label: "Reveals close", deadline: s.revealDeadline };
    case "settlement":
    case "closed":
      return { label: "Reveals closed", deadline: s.revealDeadline };
    default:
      return { label: "Commits close", deadline: s.commitDeadline };
  }
}

/**
 * The whole mint address of a token that is not well known, wrapped to the
 * width it has, with a button that copies it (spec 8 "Tokens"). A shortened
 * address can be imitated. Nothing for SOL or a well-known token.
 */
export function FullMint({ asset }: { asset: Asset }) {
  if (asset.kind === "sol" || asset.wellKnown) return null;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5" data-full-mint="">
      <p className="text-ink-muted text-xs">Token mint address</p>
      <p className="select-all break-all font-mono text-ink text-xs" data-mint={asset.mint}>
        {asset.mint}
      </p>
      <CopyButton value={asset.mint} label="Copy mint address" />
    </div>
  );
}
