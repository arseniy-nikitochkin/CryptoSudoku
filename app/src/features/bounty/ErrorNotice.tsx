import { Link } from "@tanstack/react-router";
import { cn } from "../../lib/cn.ts";
import { IconAlert } from "../../ui/icons.tsx";
import { useSelectedNetwork } from "../devnet/endpoint.ts";
import { ExplorerLink } from "../devnet/explorer.tsx";
import { describeError, type PlainError } from "./errors.ts";

/** What follows an error's sentence: its name, the signatures it carries, a link to the bounty. */
export function ErrorDetails({ plain }: { plain: PlainError }) {
  const devnet = useSelectedNetwork() === "devnet";
  return (
    <>
      {plain.name ? (
        <>
          {" "}
          <code className="whitespace-nowrap font-mono text-xs opacity-80">{plain.name}</code>
        </>
      ) : null}
      {plain.signatures && plain.signatures.length > 0 ? (
        <span className="mt-1.5 flex flex-col gap-1" data-signatures="">
          {plain.signatures.map((signature) => (
            <span key={signature}>
              <code className="select-all break-all font-mono text-xs">{signature}</code>
              {devnet ? (
                <>
                  {" "}
                  <ExplorerLink kind="tx" value={signature} />
                </>
              ) : null}
            </span>
          ))}
        </span>
      ) : null}
      {plain.bounty ? (
        <>
          <span className="mt-1.5 block" data-bounty-address="">
            <code className="break-all font-mono text-xs">{plain.bounty}</code>
          </span>{" "}
          <Link
            to="/bounties/$bountyId"
            params={{ bountyId: plain.bounty }}
            className="whitespace-nowrap rounded-xs text-accent underline underline-offset-2"
            data-bounty-link=""
          >
            Open the bounty
          </Link>
        </>
      ) : null}
    </>
  );
}

/**
 * A failed action in plain words, with the error's name for those who want it.
 * Red is for errors, and this is one. A cancelled action renders nothing. An
 * outcome that is not known, and a create that had landed already, are not
 * failures: they are drawn in the page's own ink with a caution mark, never red,
 * and carry no live-region role of their own: the place that shows them has a
 * live region that is there before them.
 */
export function ErrorNotice({
  error,
  className,
  memoryOnly = false,
  reading = false,
}: {
  error: unknown;
  className?: string;
  /** The create's record was kept in this page's memory only. */
  memoryOnly?: boolean;
  /** The error is of the screen's own read, not of an action. */
  reading?: boolean;
}) {
  if (error === null || error === undefined) return null;
  const plain = describeError(error, { memoryOnly, reading });
  if (plain.quiet) return null;
  const notice = plain.tone === "notice";
  return (
    <div
      role={notice ? undefined : "alert"}
      data-error={plain.name ?? "error"}
      data-tone={notice ? "notice" : "failure"}
      className={cn(
        "flex items-start gap-2.5 text-sm",
        notice ? "text-ink" : "text-danger",
        className,
      )}
    >
      <IconAlert size={16} className={cn("mt-0.5 shrink-0", notice && "text-warning")} />
      <p className="min-w-0">
        {plain.summary}
        <ErrorDetails plain={plain} />
      </p>
    </div>
  );
}
