import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { BountyWarning, SolverWarning } from "../../chain/types.ts";
import { shortenAddress } from "../../lib/format.ts";
import { IconAlert } from "../../ui/icons.tsx";

type AnyWarning = BountyWarning | SolverWarning;

function sentence(warning: AnyWarning): ReactNode {
  switch (warning.kind) {
    case "freeze-authority":
      return (
        <>
          This token's issuer can freeze token accounts. If it freezes a winner's account, the prize
          cannot be moved out of it. The authority is{" "}
          <span className="font-mono">{shortenAddress(warning.authority, 4)}</span>.
        </>
      );
    case "close-authority":
      return (
        <>
          This token's mint can be closed by{" "}
          <span className="font-mono">{shortenAddress(warning.authority, 4)}</span>, which would end
          the token.
        </>
      );
    case "not-well-known":
      return (
        <>
          This token is not on the app's list of well-known tokens. Check the mint address,{" "}
          <span className="font-mono">{shortenAddress(warning.mint, 4)}</span>, before you rely on
          its value.
        </>
      );
    case "rejected-extensions":
      return (
        <>
          This token has extensions the program rejects ({warning.extensions.join(", ")}), so a
          bounty cannot be paid in it.
        </>
      );
    case "commits-at-least-winners":
      return (
        <>
          {warning.commits} commits exist for {warning.maxWinners} winners. Commits cost nothing and
          may be junk; only verified reveals count, so an early commit does not guarantee a prize.
        </>
      );
    case "same-board-in-commit":
      return (
        <>
          The same board is still taking commits in another bounty (
          {warning.bounties.map((address, index) => (
            <span key={address}>
              {index > 0 ? ", " : ""}
              <Link
                to="/bounties/$bountyId"
                params={{ bountyId: address }}
                className="font-mono underline underline-offset-2"
              >
                {shortenAddress(address, 4)}
              </Link>
            </span>
          ))}
          ). Revealing a solution here makes it public there.
        </>
      );
    case "proof-mode-preview":
      return (
        <>
          Proof mode is a preview. The real program refuses it; only the simulation accepts it, with
          a stub prover that makes random bytes.
        </>
      );
    case "solution-stored-locally":
      return (
        <>
          Your solution is stored only in this browser until you reveal it. Clearing this site's
          data would lose it.
        </>
      );
    case "solution-missing":
      return (
        <>
          This browser has no stored solution for your commitment, so you cannot reveal from here.
        </>
      );
  }
}

/** Every warning of spec 8, each in a sentence that says what it means. Repeats are dropped. */
export function WarningList({ warnings }: { warnings: readonly AnyWarning[] }) {
  const seen = new Set<string>();
  const unique = warnings.filter((w) => {
    const key = w.kind + ("mint" in w ? w.mint : "");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (unique.length === 0) return null;
  return (
    <ul className="flex flex-col gap-3" data-warnings="">
      {unique.map((warning) => (
        <li
          key={warning.kind + ("mint" in warning ? warning.mint : "")}
          data-warning={warning.kind}
          className="flex items-start gap-2.5 text-ink-muted text-sm"
        >
          <IconAlert size={16} className="mt-0.5 shrink-0 text-warning" />
          <p className="min-w-0">{sentence(warning)}</p>
        </li>
      ))}
    </ul>
  );
}
