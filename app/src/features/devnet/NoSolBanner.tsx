import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { Address } from "../../chain/types.ts";
import { cn } from "../../lib/cn.ts";
import { formatUnits } from "../../lib/format.ts";
import { Button } from "../../ui/Button.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { IconAlert, IconCheck } from "../../ui/icons.tsx";
import { selectNetwork } from "../wallet/gateway.ts";
import { FaucetLink } from "./faucet.tsx";
import { type Funding, type FundingCost, useFunding } from "./funding.ts";

type View = {
  readonly variant: "short" | "funded";
  readonly address: Address;
  readonly lamports: bigint;
  readonly cost: FundingCost;
};

const sol = (lamports: bigint) => `${formatUnits(lamports, 9)} SOL`;

/** A little longer than the fold (--dur-slow), after which a closed banner leaves the page. */
const FOLD_MS = 600;

/**
 * The no-SOL warning (spec 8, the last warning): on devnet, when the
 * connected wallet or the devnet demo key has less SOL than a commit needs,
 * one signature fee and a Submission's rent-exempt minimum. A banner under the
 * header on every page, framed and coloured as a warning, with the balance,
 * the address and a button that copies it, and the Solana Foundation's devnet
 * faucet in a new tab. The first read that shows enough sends it away: it
 * turns to the success tone as it folds up, and under reduced motion it only
 * fades. Once folded, it leaves the document.
 *
 * For assistive technology it is a labelled region, and a polite live line
 * says when it appears, when the balance changes and when it is enough. It is
 * not an alert, and a read that changes nothing says nothing. Its title is
 * not a heading, so the page's outline still starts with the page's own. If
 * focus is inside it when it folds away, focus moves to the page's main
 * content.
 */
export function NoSolBanner() {
  const funding = useFunding();
  const [view, setView] = useState<View | null>(null);
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const collapse = useRef<HTMLDivElement>(null);

  const follow = useEffectEvent((funding: Funding) => {
    if (funding.status === "known" && funding.short) {
      setView({ variant: "short", ...pick(funding) });
      setOpen(true);
      return;
    }
    // Focus would be lost in the folding, inert banner: it goes to the page's main content.
    if (open && collapse.current?.contains(document.activeElement)) {
      document.getElementById("main")?.focus({ preventScroll: true });
    }
    if (
      funding.status === "known" &&
      open &&
      view?.variant === "short" &&
      view.address === funding.address
    ) {
      // Enough now: the banner goes at once, turning to the success tone as it folds away.
      setView({ variant: "funded", ...pick(funding) });
    }
    setOpen(false);
  });

  useEffect(() => follow(funding), [funding]);

  // Once folded away, the frame leaves the page: a closed banner is not in the document.
  useEffect(() => {
    if (open || view === null) return;
    const timer = window.setTimeout(() => setView(null), FOLD_MS);
    return () => window.clearTimeout(timer);
  }, [open, view]);

  const announcement =
    view === null
      ? ""
      : view.variant === "short"
        ? open
          ? `This devnet account needs SOL. Balance ${sol(view.lamports)}; a commit needs ${sol(view.cost.total)}.`
          : ""
        : "This devnet account has enough SOL for a commit now.";

  return (
    <>
      {/* Polite, and outside the folding part, so each change is heard once. */}
      <p className="sr-only" aria-live="polite" aria-atomic="true" data-funding-live="">
        {announcement}
      </p>
      <div ref={collapse} className="funding-collapse" data-open={open || undefined} inert={!open}>
        <div>
          {view ? (
            <div className="mx-auto w-full max-w-(--page-max) px-5 pt-5 sm:px-8 sm:pt-6 lg:px-10">
              <Frame view={view} titleId={titleId} />
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}

function pick(funding: {
  readonly address: Address;
  readonly lamports: bigint;
  readonly cost: FundingCost;
}) {
  return { address: funding.address, lamports: funding.lamports, cost: funding.cost };
}

/**
 * The framed banner. When the balance becomes enough, only its tone, icon and
 * title change, so its height holds while it folds away.
 */
function Frame({ view, titleId }: { view: View; titleId: string }) {
  const funded = view.variant === "funded";
  return (
    <section
      aria-labelledby={titleId}
      data-funding={view.variant}
      data-address={view.address}
      className={cn(
        "funding-frame grid gap-4 rounded-lg border p-4 sm:p-5",
        "md:grid-cols-[auto_minmax(0,1fr)_auto] md:items-start md:gap-x-5",
        funded ? "border-success/40 bg-success-soft" : "border-warning/50 bg-warning-soft",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "grid size-9 shrink-0 place-items-center rounded-md border bg-surface transition-quiet",
          funded ? "border-success/40 text-success" : "border-warning/50 text-warning",
        )}
      >
        {funded ? <IconCheck size={18} /> : <IconAlert size={18} />}
      </span>

      <div className="flex min-w-0 flex-col gap-1.5">
        <p id={titleId} className="font-medium text-ink text-sm">
          {funded
            ? "This account has enough SOL for a commit"
            : "This account needs devnet SOL for a commit"}
        </p>
        <p className="text-ink-muted text-sm">
          Balance{" "}
          <span className="tabular font-mono text-ink" data-funding-balance="">
            {sol(view.lamports)}
          </span>
          . A commit needs{" "}
          <span className="tabular font-mono text-ink" data-funding-needed="">
            {sol(view.cost.total)}
          </span>
          : a <span className="tabular font-mono">{sol(view.cost.fee)}</span> network fee and a{" "}
          <span className="tabular font-mono">{sol(view.cost.deposit)}</span> deposit for the
          Submission account, which comes back when it closes.
        </p>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
          <code
            className={cn(
              "tabular min-w-0 select-all break-all rounded-sm border bg-surface px-2.5 py-1.5 font-mono text-ink text-xs transition-quiet",
              funded ? "border-success/30" : "border-warning/30",
            )}
            data-funding-address=""
          >
            <span className="sr-only">Address </span>
            {view.address}
          </code>
          <CopyButton
            value={view.address}
            label="Copy address"
            className="self-start sm:self-auto"
          />
        </div>
      </div>

      <div className="flex flex-col gap-2 md:max-w-60 md:items-end md:text-right lg:max-w-sm">
        {/* The line about the copied address goes below both buttons, so neither moves when it shows. */}
        <div className="flex w-full flex-wrap gap-2 md:justify-end [&>[data-faucet-note]]:order-3">
          <FaucetLink className="order-1 w-full md:w-auto" address={view.address} />
          {/* If focus is on it when the banner folds away, the follow effect moves focus to the
              page's main content. */}
          <Button
            className="order-2 w-full md:w-auto"
            onClick={() => selectNetwork("simulation")}
            data-use-simulation=""
          >
            Use the simulation instead
          </Button>
        </div>
        <p className="text-ink-muted text-xs">
          Fund it only from the devnet faucet. Clicking the link copies the address: paste it there
          and choose devnet.
        </p>
      </div>
    </section>
  );
}
