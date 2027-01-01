import { type ReactNode, useState } from "react";
import type { CommitResult, ProveAndSubmitResult, RevealResult } from "../../chain/gateway.ts";
import { schemeById } from "../../chain/schemes.ts";
import type { Asset, SolverNextAction, SolverStatus } from "../../chain/types.ts";
import { Button } from "../../ui/Button.tsx";
import { Countdown } from "../../ui/Countdown.tsx";
import { Skeleton } from "../../ui/Skeleton.tsx";
import { ActionTransaction } from "../devnet/explorer.tsx";
import { msText } from "../proof/figures.ts";
import type { useSolverActions } from "./actions.ts";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { amountText } from "./present.tsx";
import { COMMIT_CONTROL } from "./RepeatCommitWarning.tsx";
import { UnavailableNote } from "./UnavailableNote.tsx";

type Actions = ReturnType<typeof useSolverActions>;

/** Why nothing can be done, in a sentence. */
const NOTHING: Record<Extract<SolverNextAction, { kind: "nothing" }>["reason"], string> = {
  "commit-closed": "Commits are closed, and you have no submission on this bounty.",
  paid: "You were paid. There is nothing left to do here.",
  "bounty-closed": "This bounty is closed.",
  "bounty-full": "Every prize of this bounty has been won.",
  "bounty-expired": "This bounty has expired.",
  "unknown-mode": "This bounty uses a mode this app does not know.",
};

const CLOSE_SUBMISSION: Record<
  Extract<SolverNextAction, { kind: "close-submission" }>["reason"],
  string
> = {
  "missed-reveal":
    "The reveal window passed without your reveal. Closing the submission returns its rent.",
  "cannot-win":
    "The winners list is already full of verified solutions committed before yours, so yours can no longer win. Closing the submission returns its rent.",
  "not-a-winner":
    "Your reveal was valid, but you are not among the winners. Closing the submission returns its rent.",
  stale: "The bounty is gone or was replaced. Closing the submission returns its rent.",
  "winner-record":
    "You won this bounty and were paid. It is closed now, so closing your winner record, the account that showed you had won, returns its rent.",
};

/** A winner record of an earlier bounty at this address, which this wallet did not win. */
const STALE_RECORD =
  "A winner record of yours from an earlier bounty at this address is still here. Closing it returns its rent.";

function Note({ children }: { children: ReactNode }) {
  return <p className="text-ink-muted text-xs">{children}</p>;
}

/**
 * The solver's next action on a bounty, from `SolverStatus.nextAction` (spec 7.2,
 * 8): commit, reveal (with claim when it can), claim, close the submission, wait
 * for an opening, or nothing. A solver who committed can commit again while
 * commits are open, through the guard of spec 8. Proof mode supplies its
 * own control. On a network where actions cannot run, every
 * control is disabled with the reason.
 */
export function SolverAction({
  status,
  now,
  actions,
  onCommit,
  onReveal,
  proof,
  boardProblem,
  repeatWarning,
  unavailable,
}: {
  status: SolverStatus;
  now: number;
  actions: Actions;
  /** Checks the board, then commits through the guard on committing again. */
  onCommit: () => void;
  /** Reveals with the stored solution, or checks the board and reveals with it when none is stored. */
  onReveal: () => void;
  /** The proof-mode control, for a "prove" action: `ProveAction`. */
  proof: ReactNode;
  boardProblem: string | null;
  /** The repeat-commit warning, or the memory-only question, while one asks for confirmation, else null. */
  repeatWarning: ReactNode;
  /** Why actions cannot run on this network, or null. */
  unavailable: string | null;
}) {
  const next = status.nextAction;
  const off = unavailable !== null;
  switch (next.kind) {
    case "commit":
      return (
        <div className="flex flex-col gap-3" data-next="commit">
          <Note>The solution will be kept in this browser until you reveal it.</Note>
          <Button
            variant="primary"
            block
            loading={actions.commit.running}
            disabled={off || repeatWarning !== null}
            onClick={onCommit}
            {...{ [COMMIT_CONTROL]: "" }}
          >
            Commit solution
          </Button>
          <UnavailableNote reason={unavailable} />
          {repeatWarning}
          {boardProblem ? (
            <p role="alert" className="text-danger text-sm" data-board-problem="">
              {boardProblem}
            </p>
          ) : (
            <Note>
              Commits close in <Countdown deadline={next.closesAt} now={now} className="text-ink" />
              . The board is checked in this browser before anything is sent.
            </Note>
          )}
        </div>
      );
    case "reveal":
      return (
        <div className="flex flex-col gap-3" data-next="reveal">
          <Button
            variant="primary"
            block
            loading={actions.reveal.running}
            disabled={off}
            onClick={onReveal}
          >
            {next.alsoClaims ? "Reveal and claim" : "Reveal solution"}
          </Button>
          <UnavailableNote reason={unavailable} />
          {status.solutionStored ? null : boardProblem ? (
            <p role="alert" className="text-danger text-sm" data-board-problem="">
              {boardProblem}
            </p>
          ) : (
            <Note>
              This browser has no stored solution. Fill in the board above, with Auto-fill or Paste,
              and reveal with it: the board is checked against your commitment before anything is
              sent.
            </Note>
          )}
          <Note>
            Reveals close in <Countdown deadline={next.closesAt} now={now} className="text-ink" />.{" "}
            {next.alsoClaims
              ? "Your commit number is below the winner count, so the prize is paid in the same transaction."
              : "Your prize is paid after the reveal deadline, if you are still among the first winners."}
          </Note>
        </div>
      );
    case "claim":
      return (
        <div className="flex flex-col gap-3" data-next="claim">
          <Button
            variant="primary"
            block
            loading={actions.claim.running}
            disabled={off}
            onClick={() => void actions.claim.run()}
          >
            Claim prize
          </Button>
          <UnavailableNote reason={unavailable} />
          <Note>
            {next.reason === "seq-below-n"
              ? "You hold a winner slot that cannot be taken away, so the prize is ready."
              : "The reveal deadline has passed, so the prize is ready."}
          </Note>
        </div>
      );
    case "close-submission":
      return (
        <div className="flex flex-col gap-3" data-next="close-submission">
          <Button
            variant="primary"
            block
            loading={actions.closeSubmission.running}
            disabled={off}
            onClick={() => void actions.closeSubmission.run()}
          >
            Recover rent
          </Button>
          <UnavailableNote reason={unavailable} />
          <Note>
            {next.reason === "winner-record" && status.outcome !== "won-paid"
              ? STALE_RECORD
              : CLOSE_SUBMISSION[next.reason]}
          </Note>
        </div>
      );
    case "wait": {
      // While commits are open a committed solver may commit again, through the guard (spec 8).
      const until = next.commitAgainUntil;
      const again = until !== null && now < until;
      return (
        <div className="flex flex-col gap-2" data-next="wait">
          <p className="text-ink-muted text-sm">
            {next.waitsFor === "reveal" ? "Reveals open in " : "Your prize can be claimed in "}
            <Countdown deadline={next.opensAt} now={now} className="text-ink" />.
          </p>
          <Note>
            {next.waitsFor === "reveal"
              ? status.solutionStored
                ? status.solutionStorage === "memory"
                  ? "You committed. Come back when reveals open. Your solution is only in this page's memory: if you close or reload the page, it is lost."
                  : "You committed. Come back when reveals open: this browser keeps your solution."
                : "You committed. Come back when reveals open. This browser has no stored solution, so have it ready to type or paste."
              : "You hold a winner slot, but it can still be displaced until reveals end."}
          </Note>
          {again ? (
            <div className="mt-2 flex flex-col gap-3" data-commit-again="">
              <Button
                variant="quiet"
                block
                loading={actions.commit.running}
                disabled={off || repeatWarning !== null}
                onClick={onCommit}
                {...{ [COMMIT_CONTROL]: "" }}
              >
                Commit again
              </Button>
              <UnavailableNote reason={unavailable} />
              {repeatWarning}
              {boardProblem ? (
                <p role="alert" className="text-danger text-sm" data-board-problem="">
                  {boardProblem}
                </p>
              ) : (
                <Note>
                  Commits close in <Countdown deadline={until} now={now} className="text-ink" />.
                  The same solution sends nothing and stores it in this browser; a different one
                  asks first, because it takes a later place in the order.
                </Note>
              )}
            </div>
          ) : null}
        </div>
      );
    }
    case "prove":
      return (
        <div className="flex flex-col gap-3" data-next="prove">
          {proof}
          <Note>
            Proofs are accepted for another{" "}
            <Countdown deadline={next.closesAt} now={now} className="text-ink" />, while a prize is
            left.
          </Note>
        </div>
      );
    case "nothing":
      return (
        <p className="text-ink-muted text-sm" data-next="nothing">
          {NOTHING[next.reason]}
        </p>
      );
  }
}

/** A placeholder at the action's size, for while the solver's status is read. */
export function SolverActionSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-hidden="true">
      <Skeleton className="h-10 w-full rounded-md" />
      <Skeleton className="h-3 w-3/4" />
    </div>
  );
}

/** The solver's result so far (spec 8 "The result"). */
export function SolverResult({ status, asset }: { status: SolverStatus; asset: Asset }) {
  const seq = status.seq === null ? null : status.seq;
  const lead = seq === null ? "" : `Commit number ${seq}. `;
  const text = (() => {
    switch (status.outcome) {
      case "none":
        return "You have not submitted a solution to this bounty.";
      case "pending":
        return `${lead}Waiting for the reveal or the result.`;
      case "won-paid":
        return `You won and were paid${status.paid ? ` ${amountText(status.paid.amount, asset)}` : ""}.`;
      case "closed-unknown":
        return `${lead}This submission is closed, and the chain no longer tells how it ended, so the app does not say whether you won.`;
      case "won-unpaid":
        return `${lead}You won. The prize is waiting to be claimed.`;
      case "not-a-winner":
        return `${lead}Your solution was verified, but it was not among the first winners.`;
      case "missed":
        return `${lead}You did not reveal in time, or can no longer win.`;
    }
  })();
  return (
    <div className="flex flex-col gap-1">
      <p className="text-ink-muted text-sm" data-outcome={status.outcome}>
        {text}
      </p>
      {status.paid?.signature ? (
        <ActionTransaction signatures={[status.paid.signature]} simulated={status.simulated} />
      ) : null}
    </div>
  );
}

/**
 * What a reveal did, in a sentence. A win is said only when it is known: the
 * result's `winner` is null when the submission was gone before it could be
 * read (spec 7.2 "Revealing again").
 */
function revealSentence(result: RevealResult, asset: Asset): string {
  const lead =
    result.notSent === "already-verified"
      ? "No reveal was sent: an earlier reveal of yours had landed and was verified."
      : result.notSent === "submission-closed"
        ? "No reveal was sent: the submission no longer exists, because it was paid or closed."
        : "Revealed.";
  if (result.claimed) {
    const paid = amountText(result.prize ?? 0n, asset);
    // No reveal was sent when an earlier one had landed: the claim was the transaction sent.
    return result.notSent === null
      ? `${lead} You won, and ${paid} was paid.`
      : `${lead} The claim was sent and paid ${paid}.`;
  }
  if (result.winner === true)
    return result.claimDue
      ? `${lead} You hold a winner slot; the prize can be claimed after the reveal deadline.`
      : `${lead} You hold a winner slot.`;
  if (result.winner === false)
    return `${lead} Your solution is valid, but others hold the winner slots.`;
  return `${lead} Whether you won is not known, because the submission was gone before it could be read.`;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Whether the solver's Submission, as last read, is Committed with this commit's commitment. */
function holdsCommit(status: SolverStatus | null, result: CommitResult): boolean {
  const sub = status?.submission ?? null;
  return (
    sub !== null &&
    sub.state === 1 &&
    (result.seq === null || sub.seq === result.seq) &&
    sameBytes(sub.commitment, result.commitment)
  );
}

/**
 * What the solver's last actions did, kept after the status moves on: a commit
 * turns the next action into "wait", and the note about it must not vanish;
 * nor must a failure, which stays here whatever the next action becomes. The
 * note about a commit shows only while the Submission is Committed with that
 * commitment: not after the reveal, nor once another tab replaced it. Until
 * the status is read again after the commit, the commit's own result counts.
 */
export function SolverNotices({
  actions,
  asset,
  status,
}: {
  actions: Actions;
  asset: Asset;
  /** The solver's status as last read, or null while it is not known. */
  status: SolverStatus | null;
}) {
  const { commit, reveal, claim, closeSubmission, prove } = actions;
  const committed = commit.state.status === "done" ? commit.state.result : null;
  // The status read when this result came in: until it is read again, it predates the commit.
  const [seen, setSeen] = useState<{ result: CommitResult | null; status: SolverStatus | null }>({
    result: null,
    status: null,
  });
  if (seen.result !== committed) setSeen({ result: committed, status });
  const fresh = seen.result === committed && seen.status !== status;
  const shownCommit = committed && (!fresh || holdsCommit(status, committed)) ? committed : null;
  const failure =
    commit.state.status === "failed"
      ? commit.state.error
      : reveal.state.status === "failed"
        ? reveal.state.error
        : claim.state.status === "failed"
          ? claim.state.error
          : closeSubmission.state.status === "failed"
            ? closeSubmission.state.error
            : null;
  return (
    <div className="flex flex-col gap-2" role="status" data-notices="">
      {failure !== null ? <ErrorNotice error={failure} /> : null}
      {shownCommit ? (
        shownCommit.alreadyCommitted ? (
          <p className="text-ink-muted text-sm" data-already-committed="">
            This solution is already committed
            {shownCommit.seq === null ? "" : `, as number ${shownCommit.seq}`}. Nothing was sent.{" "}
            {shownCommit.storage === "memory"
              ? "It is only in this page's memory. If you close or reload the page, it is lost."
              : "It is stored in this browser until you reveal it."}
          </p>
        ) : (
          <p className="text-ink-muted text-sm" data-committed="">
            Committed
            {shownCommit.seq === null
              ? ". Its commit number could not be read back yet"
              : ` as number ${shownCommit.seq}`}
            .{" "}
            {shownCommit.storage === "memory"
              ? "Your solution is only in this page's memory. If you close or reload the page, it is lost."
              : "The solution is stored only in this browser until you reveal it."}
          </p>
        )
      ) : null}
      {shownCommit ? (
        <ActionTransaction signatures={shownCommit.signatures} simulated={shownCommit.simulated} />
      ) : null}
      {reveal.state.status === "done" ? (
        <p className="text-ink-muted text-sm" data-reveal-result="">
          {revealSentence(reveal.state.result, asset)}
        </p>
      ) : null}
      {reveal.state.status === "done" ? (
        <ActionTransaction
          signatures={reveal.state.result.signatures}
          simulated={reveal.state.result.simulated}
        />
      ) : null}
      {claim.state.status === "done" ? (
        <p className="text-ink-muted text-sm">
          Paid {amountText(claim.state.result.prize, asset)}.
        </p>
      ) : null}
      {claim.state.status === "done" ? (
        <ActionTransaction
          signatures={claim.state.result.signatures}
          simulated={claim.state.result.simulated}
        />
      ) : null}
      {prove.state.status === "done" ? (
        <ProveResult result={prove.state.result} asset={asset} />
      ) : null}
      {closeSubmission.state.status === "done" ? (
        <p className="text-ink-muted text-sm">
          {closeSubmission.state.result.closed === "winner-record"
            ? "The winner record is closed and its rent returned."
            : closeSubmission.state.result.closed === "proof-upload"
              ? "The proof upload is closed and its deposit returned."
              : "The submission is closed and its rent returned."}
        </p>
      ) : null}
      {closeSubmission.state.status === "done" ? (
        <ActionTransaction
          signatures={closeSubmission.state.result.signatures}
          simulated={closeSubmission.state.result.simulated}
        />
      ) : null}
    </div>
  );
}

/**
 * What a proof did (spec 8 "Solving"): the prize, the proving time, the
 * proof's size and, once the transaction was read, the compute it used. On
 * the simulation the prover is a stub, and its time and bytes say so.
 */
function ProveResult({ result, asset }: { result: ProveAndSubmitResult; asset: Asset }) {
  if (result.alreadyWon) {
    return (
      <p className="text-ink-muted text-sm" data-prove-result="already-won">
        This wallet had already won this bounty and was paid then, so nothing more was sent.
      </p>
    );
  }
  const uploaded = schemeById(result.scheme)?.delivery === "chunked";
  const units = result.computeUnits?.toLocaleString("en-US");
  const compute =
    units === undefined
      ? "The compute it used could not be read."
      : !result.stub
        ? `The transaction used ${units} compute units.`
        : `The simulation counted ${units} compute units for the transaction: the figure measured for the program's proof instruction on the devnet build, plus placeholders for the rest.`;
  return (
    <div className="flex flex-col gap-1 text-ink-muted text-sm" data-prove-result="paid">
      <p className="text-ink">
        Your proof was accepted, and the program paid you {amountText(result.prize, asset)}.
      </p>
      <p>
        {result.stub
          ? `The stub prover took ${msText(result.provingMs)} and wrote ${result.proofBytes.toLocaleString("en-US")} random bytes in place of a proof.`
          : `Proving took ${msText(result.provingMs)} in this browser. The proof is ${result.proofBytes.toLocaleString("en-US")} bytes.`}{" "}
        {compute}
      </p>
      {uploaded ? <p>The deposit for the upload came back with the prize.</p> : null}
      <ActionTransaction signatures={result.signatures} simulated={result.simulated} />
    </div>
  );
}
