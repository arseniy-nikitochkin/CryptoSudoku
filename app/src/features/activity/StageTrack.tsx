import { cn } from "../../lib/cn.ts";
import { formatInteger } from "../../lib/format.ts";
import { useClock } from "./context.ts";
import { TX_STAGES, type TxStageName, type TxView } from "./model.ts";
import { FINALITY_SLOTS, secondsText, slotText, stageText } from "./narrator.ts";

/** How a stage stands for one transaction. */
export type NodeState = "done" | "active" | "todo" | "failed" | "expired" | "skipped";

/** The node a failure is drawn at. */
function failureNode(tx: TxView): TxStageName | null {
  switch (tx.failure?.stage) {
    case undefined:
      return null;
    case "build":
      return "built";
    case "signature":
      return "signed";
    case "preflight":
      return "sent";
    case "execution":
    case "expiry":
      return "processed";
  }
}

/** Each stage's state, in order. */
export function stageStates(tx: TxView): Record<TxStageName, NodeState> {
  const out = {} as Record<TxStageName, NodeState>;
  const failedAt = failureNode(tx);
  let past = false;
  let activeGiven = false;
  for (const stage of TX_STAGES) {
    if (past) {
      out[stage] = "skipped";
      continue;
    }
    if (stage === failedAt) {
      out[stage] = tx.failure?.stage === "expiry" ? "expired" : "failed";
      past = true;
      continue;
    }
    if (tx.stages[stage]) {
      out[stage] = "done";
      continue;
    }
    if (failedAt) {
      out[stage] = "skipped";
      continue;
    }
    out[stage] = activeGiven ? "todo" : "active";
    activeGiven = true;
  }
  return out;
}

const NODE: Record<NodeState, string> = {
  done: "border-accent bg-accent",
  active: "border-accent bg-canvas",
  todo: "border-line-strong bg-canvas",
  failed: "border-danger bg-danger",
  expired: "border-warning bg-warning",
  skipped: "border-line bg-canvas",
};

const SHORT: Record<TxStageName, string> = {
  built: "Built",
  "awaiting-signature": "Sign",
  signed: "Signed",
  sent: "Sent",
  processed: "Landed",
  confirmed: "Confirmed",
  finalized: "Final",
};

/**
 * A transaction's seven stages as a track that fills as they arrive: a node
 * per stage and a line between, which draws when the next stage is reached.
 * While a stage is awaited, its line shows a tick per slot that passes; after
 * confirmation, 32 dots count the slots to finality. A failure or an expiry
 * marks the node where it happened. Labels show in a wide container; a narrow
 * one names only the current stage.
 */
export function StageTrack({ tx, className }: { tx: TxView; className?: string }) {
  const states = stageStates(tx);
  const current = currentStage(tx, states);
  const latest = tx.attempts[tx.attempts.length - 1];
  const attempts = tx.attempts.length;

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <ol className="sr-only" aria-label="Stages">
        {TX_STAGES.map((stage) => (
          <li key={stage}>
            {stageText(stage)}: {STATE_WORDS[states[stage]]}
            {tx.stages[stage] ? `, slot ${slotText(tx.stages[stage].slot)}` : ""}
          </li>
        ))}
      </ol>
      <div
        aria-hidden="true"
        className="grid grid-cols-[auto_1fr_auto_1fr_auto_1fr_auto_1fr_auto_1fr_auto_1fr_auto] items-center gap-y-1.5"
      >
        {TX_STAGES.map((stage, i) => {
          const state = states[stage];
          const mark = tx.stages[stage];
          const col = NODE_COL[i];
          return (
            <span key={stage} className="contents" data-stage={stage} data-state={state}>
              {i > 0 ? (
                <Segment
                  state={state}
                  fromSlot={tx.stages[TX_STAGES[i - 1] as TxStageName]?.slot ?? null}
                  stage={stage}
                />
              ) : null}
              <span className={cn("row-start-1 grid place-items-center", col)}>
                <span
                  key={state}
                  aria-hidden="true"
                  className={cn(
                    "motion-fade relative size-2.5 rounded-full border-[1.5px] transition-quiet starting:scale-50 starting:opacity-0",
                    NODE[state],
                  )}
                >
                  {state === "active" ? (
                    <span className="absolute -inset-1 animate-breathe rounded-full border border-accent/50" />
                  ) : null}
                </span>
              </span>
              <span
                className={cn(
                  "row-start-2 hidden justify-self-center whitespace-nowrap text-2xs @[30rem]/tx:block",
                  col,
                  state === "done"
                    ? "text-ink-muted"
                    : state === "active"
                      ? "text-ink"
                      : "text-ink-faint",
                  (state === "failed" || state === "expired") && "font-medium text-danger",
                  state === "expired" && "text-warning",
                )}
              >
                {SHORT[stage]}
                {stage === "sent" && attempts > 1 ? ` ×${attempts}` : ""}
              </span>
              <span
                className={cn(
                  "tabular row-start-3 hidden justify-self-center font-mono text-[0.625rem] text-ink-faint @[30rem]/tx:block",
                  col,
                )}
              >
                {mark && (stage === "processed" || stage === "finalized")
                  ? slotTail(mark.slot)
                  : ""}
              </span>
            </span>
          );
        })}
      </div>
      <p className="flex min-h-5 flex-wrap items-baseline gap-x-2 text-xs" aria-hidden="true">
        <span
          className={cn(
            "font-medium",
            current.tone === "danger"
              ? "text-danger"
              : current.tone === "warning"
                ? "text-warning"
                : "text-ink",
          )}
        >
          {current.text}
        </span>
        {current.slot !== null ? (
          <span className="tabular font-mono text-ink-faint">slot {slotText(current.slot)}</span>
        ) : null}
        <Waiting
          tx={tx}
          states={states}
          lastValidSlot={latest?.lastValidSlot ?? tx.lastValidSlot}
        />
      </p>
      {states.confirmed === "done" || states.finalized === "done" ? <FinalityDots tx={tx} /> : null}
    </div>
  );
}

const NODE_COL = [
  "col-start-1",
  "col-start-3",
  "col-start-5",
  "col-start-7",
  "col-start-9",
  "col-start-11",
  "col-start-13",
];
const SEG_COL = [
  "",
  "col-start-2",
  "col-start-4",
  "col-start-6",
  "col-start-8",
  "col-start-10",
  "col-start-12",
];

const STATE_WORDS: Record<NodeState, string> = {
  done: "reached",
  active: "waiting",
  todo: "not yet",
  failed: "failed here",
  expired: "expired here",
  skipped: "not reached",
};

/** The last four digits of a slot, for the labels under the nodes. */
function slotTail(slot: number): string {
  return `…${formatInteger(slot % 10_000).padStart(4, "0")}`;
}

function currentStage(
  tx: TxView,
  states: Record<TxStageName, NodeState>,
): { text: string; slot: number | null; tone: "neutral" | "danger" | "warning" } {
  if (tx.failure) {
    const f = tx.failure;
    const text =
      f.stage === "preflight"
        ? "Refused by the preflight simulation"
        : f.stage === "execution"
          ? f.landed
            ? "Landed and failed"
            : "Refused"
          : f.stage === "expiry"
            ? "Expired after every attempt"
            : f.stage === "build"
              ? "Too large to send"
              : "Not signed";
    return { text, slot: f.landedSlot, tone: f.stage === "expiry" ? "warning" : "danger" };
  }
  let last: TxStageName | null = null;
  for (const stage of TX_STAGES) if (states[stage] === "done") last = stage;
  if (last === null) return { text: "Starting", slot: null, tone: "neutral" };
  const mark = tx.stages[last];
  const latest = tx.attempts[tx.attempts.length - 1];
  if (last === "sent" && latest && latest.attempt > 1)
    return { text: `Resent, attempt ${latest.attempt}`, slot: mark?.slot ?? null, tone: "warning" };
  if (last === "awaiting-signature")
    return { text: "Awaiting signature", slot: null, tone: "neutral" };
  return { text: stageText(last), slot: mark?.slot ?? null, tone: "neutral" };
}

/** The line between two nodes. It draws when its stage is reached; while awaited it ticks per slot. */
function Segment({
  state,
  fromSlot,
  stage,
}: {
  state: NodeState;
  fromSlot: number | null;
  stage: TxStageName;
}) {
  const filled = state === "done" || state === "failed" || state === "expired";
  const index = TX_STAGES.indexOf(stage);
  return (
    <span
      aria-hidden="true"
      className={cn("relative row-start-1 mx-1 h-px bg-line", SEG_COL[index])}
    >
      <span
        className={cn(
          "motion-fade absolute inset-0 origin-left transition-transform duration-(--dur-slow) ease-out",
          filled ? "scale-x-100" : "scale-x-0",
          state === "failed" ? "bg-danger" : state === "expired" ? "bg-warning" : "bg-accent",
        )}
      />
      {state === "active" && fromSlot !== null && stage !== "finalized" ? (
        <SlotTicks fromSlot={fromSlot} />
      ) : null}
    </span>
  );
}

const MAX_TICKS = 12;
const TICK_POS = [
  "left-[4%]",
  "left-[12%]",
  "left-[20%]",
  "left-[28%]",
  "left-[36%]",
  "left-[44%]",
  "left-[52%]",
  "left-[60%]",
  "left-[68%]",
  "left-[76%]",
  "left-[84%]",
  "left-[92%]",
];

/** One small tick per slot since `fromSlot`, at most twelve: the rhythm of waiting. */
function SlotTicks({ fromSlot }: { fromSlot: number }) {
  const clock = useClock();
  if (!clock) return null;
  const elapsed = Math.max(0, clock.slot - fromSlot);
  const shown = Math.min(MAX_TICKS, elapsed);
  return (
    <>
      {Array.from({ length: shown }, (_, i) => (
        <span
          // Ticks are positional marks with no identity beyond their slot offset.
          // biome-ignore lint/suspicious/noArrayIndexKey: positional marks
          key={i}
          className={cn(
            "-top-1 absolute h-2 w-px bg-accent/60 transition-opacity duration-(--dur-base) starting:opacity-0",
            TICK_POS[i],
          )}
        />
      ))}
    </>
  );
}

/** What the transaction waits for, with the slots it has left where they matter. */
function Waiting({
  tx,
  states,
  lastValidSlot,
}: {
  tx: TxView;
  states: Record<TxStageName, NodeState>;
  lastValidSlot: number | null;
}) {
  const clock = useClock();
  if (!clock || tx.failure) return null;
  if (states.processed === "active" && lastValidSlot !== null) {
    const left = lastValidSlot - clock.slot;
    return (
      <span className={cn("tabular font-mono", left < 10 ? "text-warning" : "text-ink-faint")}>
        blockhash valid for {Math.max(0, left)} more {left === 1 ? "slot" : "slots"}
      </span>
    );
  }
  if (states.finalized === "active" && tx.landedSlot !== null) {
    const left = Math.max(0, tx.landedSlot + FINALITY_SLOTS - clock.slot);
    return (
      <span className="tabular font-mono text-ink-faint">
        finalized in about {secondsText((left * clock.msPerSlot) / 1000)}
      </span>
    );
  }
  return null;
}

const DOT_KEYS = Array.from({ length: FINALITY_SLOTS }, (_, i) => `f${i}`);

/** 32 dots, one per slot from landing to finality, filling as slots pass. */
export function FinalityDots({ tx }: { tx: TxView }) {
  const clock = useClock();
  const landed = tx.landedSlot;
  const final = tx.stages.finalized !== undefined;
  const passed =
    landed === null
      ? 0
      : final
        ? FINALITY_SLOTS
        : clock
          ? Math.min(FINALITY_SLOTS, Math.max(0, clock.slot - landed))
          : 0;
  return (
    <div className="flex items-center gap-2" aria-hidden="true">
      <span className="eyebrow w-14 shrink-0">Finality</span>
      <span className="grid flex-1 grid-cols-[repeat(32,minmax(0,1fr))] gap-[2px]">
        {DOT_KEYS.map((key, i) => (
          <span
            key={key}
            className={cn(
              "h-1.5 rounded-[1px] transition-colors duration-(--dur-base)",
              i < passed ? (final ? "bg-success" : "bg-accent") : "bg-line",
            )}
          />
        ))}
      </span>
      <span className="tabular w-10 shrink-0 text-right font-mono text-[0.625rem] text-ink-faint">
        {passed}/{FINALITY_SLOTS}
      </span>
    </div>
  );
}

/** Seven small dots for one line of a compact list: one per stage. */
export function StageDots({ tx }: { tx: TxView }) {
  const states = stageStates(tx);
  return (
    <span aria-hidden="true" className="inline-flex items-center gap-[3px]">
      {TX_STAGES.map((stage) => (
        <span
          key={stage}
          className={cn(
            "size-1.5 rounded-full border transition-colors duration-(--dur-base)",
            NODE[states[stage]],
          )}
        />
      ))}
    </span>
  );
}
