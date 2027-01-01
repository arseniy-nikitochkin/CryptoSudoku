import { Suspense, useEffect, useEffectEvent, useRef, useState } from "react";
import { fromHex, toHex } from "../../chain/commitment.ts";
import { ChainError } from "../../chain/errors.ts";
import type { BountyView, SolutionStorageKind } from "../../chain/types.ts";
import { Section, Split } from "../../layout/Page.tsx";
import { cn } from "../../lib/cn.ts";
import { formatBoardSize, formatInteger } from "../../lib/format.ts";
import { intentHandlers, usePreloadOnIdle } from "../../lib/preload.ts";
import { EngineCancelledError, getSudokuEngine } from "../../sudoku/engine-client.ts";
import { parseBoard } from "../../sudoku/format.ts";
import { findConflicts } from "../../sudoku/rules.ts";
import { Address } from "../../ui/Address.tsx";
import { BOARD_FIT } from "../../ui/BoardSkeleton.tsx";
import { Button } from "../../ui/Button.tsx";
import { Countdown } from "../../ui/Countdown.tsx";
import { Stat, StatGrid } from "../../ui/Stat.tsx";
import { Surface } from "../../ui/Surface.tsx";
import {
  type AutofillStatus,
  BoardShortcuts,
  BoardToolbar,
  NumberPad,
  SudokuBoard,
  TestingAid,
  useBoardEditor,
} from "../board/index.ts";
import { useSelectedNetwork } from "../devnet/endpoint.ts";
import { ExplorerLink } from "../devnet/explorer.tsx";
import type { LiveBoard } from "../hood/model.ts";
import { canSolveHere } from "../proof/offered.ts";
import { useChainNow } from "../wallet/chainClock.ts";
import { useSigner } from "../wallet/signer.ts";
import { useSolverActions } from "./actions.ts";
import { useActionsUnavailable } from "./availability.ts";
import { useBoardCheck } from "./boardCheck.ts";
import { CreatorAction } from "./CreatorPanel.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { useSolverStatus } from "./hooks.ts";
import { CommitMemoryOnlyWarning } from "./MemoryOnlyWarning.tsx";
import { PhaseTimeline } from "./PhaseTimeline.tsx";
import { LiveProof, ProveAction } from "./ProveAction.tsx";
import {
  allPaid,
  amountText,
  FullMint,
  keyDeadline,
  NotWellKnownMark,
  PhaseBadge,
  PreviewMark,
  submissionDeadline,
} from "./present.tsx";
import { RepeatCommitWarning } from "./RepeatCommitWarning.tsx";
import { SignerGate } from "./SignerGate.tsx";
import { SolverAction, SolverActionSkeleton, SolverNotices, SolverResult } from "./SolverPanel.tsx";
import { StaleNotice } from "./StaleNotice.tsx";
import { SkipTools } from "./TestingTools.tsx";
import { WarningList } from "./WarningList.tsx";
import { WinnersList } from "./WinnersList.tsx";

/** Starts the engine's worker, so Auto-fill answers at once. */
const prewarmEngine = async () => getSudokuEngine().prewarm();

/**
 * One bounty (spec 8 "Solver mode", "Creator mode"): the board to fill in as
 * the focal element, and in the quieter column its figures, the solver's next
 * action, the phases, the warnings, the winners and the creator's actions.
 */
export function BountyScreen({ view }: { view: BountyView }) {
  const { account, status } = view;
  const proof = status.schedule.kind === "proof";
  const network = useSelectedNetwork();
  // A scheme this app has no prover for: the bounty can be read and closed, not solved (spec 8).
  const unsolvable = proof && !canSolveHere(network, account.scheme, account.boxSide);
  const signer = useSigner();
  const now = useChainNow(status.clock.unixTimestamp) ?? status.clock.unixTimestamp;
  const solver = useSolverStatus(account.address, signer?.address ?? null);
  // A paid win of an earlier bounty at this address is not one of this bounty.
  const ownPaidSeq =
    solver.data?.paid && solver.data.createdSlot === account.createdSlot ? solver.data.seq : null;
  const actions = useSolverActions(account.address);
  const editor = useBoardEditor({
    boxSide: account.boxSide,
    givens: account.cells,
    computeConflicts: findConflicts,
  });
  const boardCheck = useBoardCheck(account.boxSide, account.cells, editor);
  const unavailable = useActionsUnavailable();
  // The repeat-commit warning, while it asks: for the board as it was when Commit was pressed.
  const [repeat, setRepeat] = useState<{
    readonly solution: Uint8Array;
    readonly replaces: Uint8Array;
    readonly seq: number | null;
    readonly forCells: Uint8Array;
    readonly signer: string;
    /** True when the chain held another commitment than the app expected (spec 8). */
    readonly found: boolean;
  } | null>(null);
  const asking =
    repeat !== null && repeat.forCells === editor.cells && repeat.signer === signer?.address
      ? repeat
      : null;
  const [autofill, setAutofill] = useState<AutofillStatus>({ state: "idle" });
  usePreloadOnIdle(prewarmEngine);
  const [notice, setNotice] = useState<string | null>(null);
  // The last proof run: when it was asked for, and the board it proves, drawn in its stages. It is
  // held in this page's memory only, as the board is: the solution is never stored (spec 8).
  const [proofRun, setProofRun] = useState<{ since: number; board: LiveBoard } | null>(null);
  // Cancels the running proof; a cancel before the proof is made sends nothing.
  const proofAbort = useRef<AbortController | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);

  // A failed commit is about the Submission as it was: once it changes, as when another tab's
  // commit confirmed, that failure (a pending commit, say) no longer applies.
  const sub = solver.data?.submission ?? null;
  const submissionKey = sub ? `${sub.state}:${sub.seq}:${sub.commitment.join(",")}` : "none";
  const clearFailedCommit = useEffectEvent(() => {
    const state = actions.commit.state;
    // A `submission-changed` stays until the person presses Commit again: its message says
    // the commit was not sent, and a refreshed panel must not read as if it had been.
    if (
      state.status === "failed" &&
      !(state.error instanceof ChainError && state.error.detail.kind === "submission-changed")
    )
      actions.commit.reset();
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `submissionKey` is not read; its change is what clears the failure
  useEffect(() => {
    clearFailedCommit();
  }, [submissionKey]);

  // A solver who has already submitted, or a bounty past its first phase, has nothing to type.
  const next = solver.data?.nextAction;
  const editable = next
    ? next.kind === "commit" ||
      next.kind === "prove" ||
      // A committed solver may commit again while commits are open (spec 8).
      (next.kind === "wait" && next.commitAgainUntil !== null && now < next.commitAgainUntil) ||
      // No stored solution: the board is typed in, and the commitment has no salt (spec 5.5).
      (next.kind === "reveal" && !solver.data?.solutionStored)
    : status.phase === "commit" || status.phase === "open";

  // Whether a commit is still offered, by the chain's clock. The memory-only question is
  // answered no as soon as it is not: its buttons are not shown any more (spec 8 "Warnings").
  const commitOffered = next
    ? (next.kind === "commit" && now < next.closesAt) ||
      (next.kind === "wait" && next.commitAgainUntil !== null && now < next.commitAgainUntil)
    : status.phase === "commit" && now < submissionDeadline(view);

  // Runs in the engine's worker; it reports "no solution" and "gave up" apart (spec 8).
  const runAutofill = async () => {
    setAutofill({ state: "working" });
    try {
      const result = await getSudokuEngine().solve(account.boxSide, account.cells);
      if (result.status === "solved") {
        editor.fill(result.solution, { animate: true });
        setAutofill({ state: "done" });
      } else if (result.status === "no-solution") {
        setAutofill({ state: "no-solution" });
      } else if (result.status === "gave-up") {
        setAutofill({ state: "gave-up" });
      } else {
        setAutofill({ state: "failed", message: "The puzzle's givens are not valid." });
      }
    } catch (error) {
      if (error instanceof EngineCancelledError) setAutofill({ state: "idle" });
      else setAutofill({ state: "failed", message: "The solver stopped. Try again." });
    }
  };

  const say = (message: string) => {
    setNotice(message);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 6000);
  };

  // A pasted solution, such as the create page's "Copy solution". Locked givens stay as they are.
  const pasteSolution = (text: string) => {
    const side = account.boxSide * account.boxSide;
    const result = parseBoard(text, { boxSide: account.boxSide });
    if (!result.ok) {
      say(
        result.reason === "cell-count"
          ? `The pasted text has ${result.count} cells. This board is ${side}×${side}, so it needs ${side * side}.`
          : result.reason === "empty"
            ? "The pasted text is empty."
            : result.reason === "symbol"
              ? "The pasted text has characters that are not digits, letters A–G, dots or zeros."
              : "The pasted board has a value too large for this board.",
      );
      return;
    }
    const mismatch = account.cells.findIndex(
      (given, i) => given !== 0 && result.cells[i] !== given,
    );
    if (mismatch !== -1) {
      say(
        `The pasted board does not match this puzzle's givens: row ${Math.floor(mismatch / side) + 1}, column ${(mismatch % side) + 1} differs.`,
      );
      return;
    }
    editor.fill(result.cells, { animate: true });
    say(`Pasted a ${side}×${side} solution.`);
  };

  /**
   * The guard on committing again (spec 8). It counts only a Submission of
   * this bounty instance in state Committed. The same commitment goes to the
   * gateway, which sends nothing and stores the solution; another one shows
   * the repeat-commit warning first, and nothing is sent until it is
   * confirmed. The gateway checks again against the chain, and refuses a
   * second commit while one is pending in any tab.
   */
  const commit = async () => {
    // A new attempt: the last one's result or failure is not about it.
    actions.commit.reset();
    const solution = boardCheck.check();
    if (!solution || !signer) return;
    const sub = solver.data?.submission ?? null;
    const committed =
      sub !== null && sub.state === 1 && sub.bountyCreatedSlot === account.createdSlot ? sub : null;
    if (committed) {
      const { bytesEqual, computeCommitment } = await import("../../chain/commitment.ts");
      const commitment = await computeCommitment(account.address, signer.address, solution);
      if (!bytesEqual(commitment, committed.commitment)) {
        setRepeat({
          solution,
          replaces: committed.commitment,
          seq: committed.seq,
          forCells: editor.cells,
          signer: signer.address,
          found: false,
        });
        return;
      }
    }
    await runCommit(solution, committed?.commitment ?? null);
  };
  // The solution of the last commit sent, to ask again when the SDK finds another commitment.
  const lastCommit = useRef<{
    solution: Uint8Array;
    cells: Uint8Array;
    signer: string;
    bounty: string;
  } | null>(null);
  const runCommit = async (solution: Uint8Array, replaces: Uint8Array | null) => {
    if (!signer) return;
    lastCommit.current = {
      solution,
      cells: editor.cells,
      signer: signer.address,
      bounty: account.address,
    };
    await actions.commit.run(solution, replaces, askMemoryOnly);
  };
  // When the solution would stay in this page's memory only, the person is asked before anything
  // is signed (spec 8 "Warnings"). A change of account, bounty or page cancels the question.
  const [memoryAsk, setMemoryAsk] = useState<{ answer: (go: boolean) => void } | null>(null);
  const memoryAsking = useRef<{ answer: (go: boolean) => void } | null>(null);
  const askMemoryOnly = (storage: SolutionStorageKind): Promise<void> | undefined => {
    if (storage !== "memory") return undefined;
    return new Promise<void>((resolve, reject) => {
      const entry = {
        answer: (go: boolean) => {
          if (memoryAsking.current === entry) memoryAsking.current = null;
          setMemoryAsk(null);
          if (go) resolve();
          else reject(new ChainError({ kind: "cancelled" }));
        },
      };
      memoryAsking.current = entry;
      setMemoryAsk(entry);
    });
  };
  // The question ends as answered no whenever no commit is offered: also one that opens after
  // commits closed by the chain's clock, while the status has not been read again.
  const dropMemoryQuestion = useEffectEvent(() => memoryAsking.current?.answer(false));
  useEffect(() => {
    if (!commitOffered && memoryAsk !== null) dropMemoryQuestion();
  }, [commitOffered, memoryAsk]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of account or bounty is what cancels the question
  useEffect(() => {
    return () => memoryAsking.current?.answer(false);
  }, [signer?.address, account.address]);
  // `submission-changed` can come when the read lagged, also with no warning shown: ask for the
  // commitment the error carries, and send only after the solver confirms that one (spec 8).
  const commitState = actions.commit.state;
  const onChanged = useEffectEvent((error: { commitment: string | null }) => {
    const last = lastCommit.current;
    // The warning is for the board that was sent, for the same account on the same bounty. When
    // the board was edited since, or the account changed, the failure stays on screen instead:
    // it says nothing was sent and to press Commit, which shows the warning for the board then.
    if (
      !last ||
      error.commitment === null ||
      !signer ||
      last.signer !== signer.address ||
      last.bounty !== account.address ||
      last.cells !== editor.cells
    )
      return;
    actions.commit.reset();
    const current = solver.data?.submission ?? null;
    setRepeat({
      solution: last.solution,
      replaces: fromHex(error.commitment),
      seq: current && toHex(current.commitment) === error.commitment ? current.seq : null,
      forCells: last.cells,
      signer: signer.address,
      found: true,
    });
  });
  useEffect(() => {
    if (
      commitState.status === "failed" &&
      commitState.error instanceof ChainError &&
      commitState.error.detail.kind === "submission-changed"
    )
      onChanged(commitState.error.detail);
  }, [commitState]);
  const confirmRepeat = async () => {
    const confirmed = asking;
    setRepeat(null);
    if (confirmed) await runCommit(confirmed.solution, confirmed.replaces);
  };
  const reveal = async () => {
    if (solver.data?.solutionStored) {
      await actions.reveal.run();
      return;
    }
    const solution = boardCheck.check();
    if (solution) await actions.reveal.run(solution);
  };
  const submitProof = async () => {
    // A second press while a proof or its transaction runs starts nothing.
    if (actions.prove.running) return;
    const solution = boardCheck.check();
    if (!solution) return;
    if (proofAbort.current !== null) {
      // The proof of the account chosen before is still being sent: the runner starts nothing
      // and says so.
      await actions.prove.run(solution, proofAbort.current.signal);
      return;
    }
    const abort = new AbortController();
    proofAbort.current = abort;
    setProofRun({
      since: Date.now(),
      board: { boxSide: account.boxSide, givens: account.cells, solution },
    });
    try {
      await actions.prove.run(solution, abort.signal);
    } finally {
      proofAbort.current = null;
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: leaving the bounty or the account stops the prover; a proof that is made is still sent
  useEffect(() => {
    return () => proofAbort.current?.abort();
  }, [signer?.address, account.address]);

  const isCreator = signer !== null && signer.address === account.creator;
  const key = keyDeadline(view);

  return (
    <Split
      main={
        <div className="flex flex-col gap-6">
          <header className={cn("flex flex-wrap items-end justify-between gap-4", BOARD_FIT)}>
            <h1 className="flex flex-wrap items-baseline gap-x-3 font-normal text-2xl text-ink tracking-tight">
              <span className="text-ink-muted">Bounty</span>
              <Address
                value={account.address}
                kind="Bounty"
                chars={6}
                copy={network === "devnet"}
                size="inherit"
              />
            </h1>
            <span className="mb-1 flex items-center gap-2">
              {network === "devnet" ? (
                <ExplorerLink kind="address" value={account.address} />
              ) : null}
              <PreviewMark view={view} />
              <PhaseBadge phase={status.phase} proof={status.schedule.kind === "proof"} />
            </span>
          </header>
          <div className={cn("flex flex-col gap-5", BOARD_FIT)}>
            <BoardToolbar
              editor={editor}
              readOnly={!editable}
              onPasteText={pasteSolution}
              notice={notice}
            />
            <div className="flex flex-col gap-3">
              <SudokuBoard
                editor={editor}
                mode="solve"
                label="Solution"
                readOnly={!editable}
                onPasteText={pasteSolution}
                highlight={boardCheck.problem?.highlight ?? null}
              />
              <NumberPad editor={editor} mode="solve" readOnly={!editable} />
            </div>
            <div className="flex flex-col gap-5">
              <div
                {...intentHandlers(prewarmEngine)}
                className="flex flex-wrap items-start gap-x-4 gap-y-3"
              >
                <TestingAid
                  onAutofill={runAutofill}
                  autofillStatus={autofill}
                  readOnly={!editable}
                />
                <SkipTools bounty={account.address} proof={proof} />
              </div>
              <BoardShortcuts side={editor.side} />
            </div>
          </div>
        </div>
      }
      aside={
        <>
          <Surface padding="lg" className="flex flex-col gap-7">
            <div className="flex flex-col gap-2">
              <p className="eyebrow">Prize per winner</p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <p
                  className="tabular min-w-0 break-words font-light font-mono text-3xl text-ink tracking-tight"
                  data-prize=""
                >
                  {amountText(account.prizePerWinner, view.asset)}
                </p>
                <NotWellKnownMark asset={view.asset} />
              </div>
              <FullMint asset={view.asset} />
              {unsolvable && solver.data?.nextAction.kind !== "prove" ? (
                <p className="text-ink-muted text-xs" data-scheme-unsupported={account.scheme}>
                  This bounty uses proof scheme {account.scheme}, which this app has no prover for.
                  You can read it, and its creator can close it, but it cannot be solved here.
                </p>
              ) : null}
              {account.maxWinners > 1 ? (
                <p className="text-ink-muted text-xs">
                  {amountText(status.prize.total, view.asset)} in total, deposited in the program.
                </p>
              ) : null}
            </div>
            <StatGrid>
              <Stat label="Board" value={formatBoardSize(account.boxSide)} />
              <Stat label="Winners" value={account.maxWinners} />
              <Stat
                label={proof ? "Slots left" : "Commits"}
                value={formatInteger(proof ? status.openSlots : status.commits)}
              />
              {allPaid(view) ? (
                <Stat label="Prizes" value="All paid" />
              ) : (
                <Stat label={key.label} value={<Countdown deadline={key.deadline} now={now} />} />
              )}
            </StatGrid>
            <div className="flex flex-col gap-3 border-line border-t pt-6">
              {!signer ? (
                <SignerGate action="take part" />
              ) : solver.error && !solver.data ? (
                <div className="flex flex-col items-start gap-3">
                  <ErrorNotice error={solver.error} reading />
                  <Button variant="quiet" size="sm" onClick={solver.retry}>
                    Try again
                  </Button>
                </div>
              ) : solver.data ? (
                <>
                  <StaleNotice error={solver.error} onRetry={solver.retry} />
                  <SolverAction
                    status={solver.data}
                    now={now}
                    actions={actions}
                    onCommit={() => void commit()}
                    onReveal={() => void reveal()}
                    boardProblem={boardCheck.problem?.message ?? null}
                    unavailable={unavailable}
                    repeatWarning={
                      asking ? (
                        <RepeatCommitWarning
                          seq={asking.seq}
                          found={asking.found}
                          onConfirm={() => void confirmRepeat()}
                          onCancel={() => setRepeat(null)}
                        />
                      ) : memoryAsk ? (
                        <CommitMemoryOnlyWarning
                          onConfirm={() => memoryAsk.answer(true)}
                          onCancel={() => memoryAsk.answer(false)}
                        />
                      ) : null
                    }
                    proof={
                      <ProveAction
                        bounty={account.address}
                        scheme={account.scheme}
                        boxSide={account.boxSide}
                        network={network}
                        unavailable={unavailable}
                        state={actions.prove.state}
                        since={proofRun?.since ?? null}
                        onSubmit={() => void submitProof()}
                        onCancel={() => proofAbort.current?.abort()}
                      />
                    }
                  />
                </>
              ) : (
                <SolverActionSkeleton />
              )}
              <SolverNotices actions={actions} asset={view.asset} status={solver.data ?? null} />
            </div>
          </Surface>

          {proofRun ? (
            // Outside the action panel, so the run stays on screen once the next action changes.
            <Suspense fallback={null}>
              <LiveProof bounty={account.address} since={proofRun.since} board={proofRun.board} />
            </Suspense>
          ) : null}

          <Section title="Phases">
            <PhaseTimeline status={status} now={now} />
          </Section>

          {solver.data ? (
            <Section title="Your submission">
              <SolverResult status={solver.data} asset={view.asset} />
            </Section>
          ) : null}

          {status.warnings.length > 0 || (solver.data?.warnings.length ?? 0) > 0 ? (
            <Section title="Worth knowing">
              <WarningList warnings={[...status.warnings, ...(solver.data?.warnings ?? [])]} />
            </Section>
          ) : null}

          <Section title="Winners">
            <WinnersList view={view} ownPaidSeq={ownPaidSeq} />
          </Section>

          {isCreator ? (
            <Section title="Your bounty" description="You created this bounty.">
              <CreatorAction view={view} now={now} />
            </Section>
          ) : null}
        </>
      }
    />
  );
}
