import { cn } from "../../lib/cn.ts";
import { shortenAddress } from "../../lib/format.ts";
import { Address } from "../../ui/Address.tsx";
import { IconArrowUpRight } from "../../ui/icons.tsx";

/** The explorer the app links to (spec 8, Showing what happens on-chain). */
const EXPLORER = "https://explorer.solana.com";

/** The explorer's page of a devnet transaction or account. */
export function explorerUrl(kind: "tx" | "address", value: string): string {
  return `${EXPLORER}/${kind}/${encodeURIComponent(value)}?cluster=devnet`;
}

/**
 * A link to the explorer's page of a devnet transaction or account, opened in
 * a new tab with no opener and no referrer. Show it on devnet only: what the
 * simulation makes exists in this browser alone.
 */
export function ExplorerLink({
  kind,
  value,
  children = "View in explorer",
  className,
}: {
  kind: "tx" | "address";
  value: string;
  children?: string;
  className?: string;
}) {
  return (
    <a
      href={explorerUrl(kind, value)}
      target="_blank"
      rel="noopener noreferrer"
      data-explorer={kind}
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-xs text-accent text-xs underline underline-offset-2 pointer-coarse:min-h-11",
        className,
      )}
    >
      {children}
      <IconArrowUpRight size={13} />
      <span className="sr-only">
        {` (${kind === "tx" ? "transaction" : "address"} ${shortenAddress(value, 4)}, opens explorer.solana.com in a new tab)`}
      </span>
    </a>
  );
}

/**
 * The transaction behind an action's note: its shortened signature, a button
 * that copies it in full, and its page in the explorer. `signatures` are those
 * of the action's result, the landed one last. Nothing shows for an action
 * that sent nothing, or for one on the simulation.
 */
export function ActionTransaction({
  signatures,
  simulated,
}: {
  signatures: readonly string[];
  simulated: boolean;
}) {
  const signature = signatures.at(-1);
  if (simulated || !signature) return null;
  return (
    <span
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ink-muted text-xs"
      data-transaction={signature}
    >
      Transaction
      <Address value={signature} kind="Signature" chars={6} />
      <ExplorerLink kind="tx" value={signature} />
    </span>
  );
}
