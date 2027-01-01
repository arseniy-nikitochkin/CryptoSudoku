import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { SchemeInfo } from "../../chain/schemes.ts";
import type { BountyWarning, MintExtension, SolverWarning } from "../../chain/types.ts";
import { shortenAddress } from "../../lib/format.ts";
import { IconAlert } from "../../ui/icons.tsx";

type AnyWarning = BountyWarning | SolverWarning;

/** An extension by name, or by type number when this client does not know it. */
function extensionName(extension: MintExtension): string {
  return extension.startsWith("unknown:")
    ? `an unrecognised extension (type ${extension.slice("unknown:".length)})`
    : extension;
}

/** The warning about a scheme whose keys come from a setup one party ran (spec 8, 15.6). */
export const ONE_PARTY_SETUP =
  "The keys that proofs of this scheme are checked with were made by one person. Whoever made them could forge a proof and take the prizes, so this scheme is for devnet only, where tokens have no value.";

/** The warning about a scheme whose only such weakness is the program's own verifier (spec 15.16). */
export const UNAUDITED_VERIFIER =
  "The program's check of proofs of this scheme was written for this project, and nobody outside it has audited it. A mistake in it could let someone take the prizes without solving, so this scheme is for devnet only, where tokens have no value.";

/** What the STARK's pages add to it (spec 15.17 "What clients say"). */
export const STARK_SECURITY =
  "This scheme is proven to give 81 bits of security, less than the 100 or more that real money would need.";

/** The warning beside a scheme that is chosen or proved with. */
export function schemeWarning(scheme: SchemeInfo): string {
  if (scheme.onePartySetup) return ONE_PARTY_SETUP;
  return scheme.system === "stark" ? `${UNAUDITED_VERIFIER} ${STARK_SECURITY}` : UNAUDITED_VERIFIER;
}

function sentence(warning: AnyWarning): ReactNode {
  switch (warning.kind) {
    case "freeze-authority":
      return (
        <>
          This token's issuer,{" "}
          <span className="font-mono">{shortenAddress(warning.authority, 4)}</span>, can freeze
          token accounts. If it freezes the bounty's vault, no prize can be paid and nothing can be
          refunded, to anyone. If it freezes a winner's token account, nobody else can pay that
          winner, but the winner can still claim to another account they own.
        </>
      );
    case "close-authority":
      return (
        <>
          This token's mint has a close authority,{" "}
          <span className="font-mono">{shortenAddress(warning.authority, 4)}</span>. A mint can be
          closed only when no tokens exist, so no prize or refund is at risk. But after the last
          payout the issuer could close the mint and re-create it at the same address with a freeze
          authority; the bounty's final close would then fail and its rent stay locked. Closing the
          bounty promptly after the last payout avoids this.
        </>
      );
    case "not-well-known":
      return (
        <>
          This token is not on the app's list of well-known tokens. Anyone can give a token any
          name, so check the mint address,{" "}
          <span className="break-all font-mono">{warning.mint}</span>, before you rely on its value.
        </>
      );
    case "rejected-extensions":
      return (
        <>
          This token has extensions the program does not accept (
          {warning.extensions.map(extensionName).join(", ")}), so a bounty cannot be paid in it.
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
          The same puzzle, or a version of it with more or fewer filled cells, is still open for
          commits or proofs in another bounty (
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
    case "one-party-setup":
      return ONE_PARTY_SETUP;
    case "unaudited-verifier":
      return UNAUDITED_VERIFIER;
    case "solution-stored-locally":
      return (
        <>
          Your solution is stored only in this browser until you reveal it, and the browser may
          remove it. Clearing this site's data would lose it.
        </>
      );
    case "solution-memory-only":
      return (
        <>
          This browser would not let the app keep your solution in its storage, so it is kept only
          in this page's memory. Closing or reloading the page loses it, and you can then reveal
          only by entering the same solution again.
        </>
      );
    case "solution-mismatch":
      return (
        <>
          No solution stored in this browser matches your commitment on-chain, so none can be
          revealed from here. While commits are open, enter the solution you committed on the board
          and press Commit again: the same solution sends nothing and stores it in this browser. A
          different solution would replace your commitment and take a later place in the order. Once
          reveals open, you can also reveal with the solution entered on the board.
        </>
      );
    case "solution-missing":
      return (
        <>
          This browser has no stored solution for your commitment. To reveal, enter the solution you
          committed on the board, or fill it in, then reveal.
        </>
      );
  }
}

/** Every warning of spec 8, each in a sentence that says what it means. Repeats are dropped. */
export function WarningList({ warnings }: { warnings: readonly AnyWarning[] }) {
  const seen = new Set<string>();
  // A solution kept in memory only is not "stored in this browser": the memory warning replaces that one.
  const memoryOnly = warnings.some((w) => w.kind === "solution-memory-only");
  const unique = warnings.filter((w) => {
    if (memoryOnly && w.kind === "solution-stored-locally") return false;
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
