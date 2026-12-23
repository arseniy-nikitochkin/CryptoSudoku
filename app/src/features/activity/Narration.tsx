import { useEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn.ts";
import { Badge } from "../../ui/Badge.tsx";
import { useActivityView, useMsPerSlot } from "./context.ts";
import type { LogEntry, OperationView } from "./model.ts";
import { type Narration, type NarratorContext, narrate, slotText } from "./narrator.ts";

const MARK_LABELS: Record<Narration["marks"][number], string> = {
  simulated: "simulated",
  provisional: "provisional",
  stub: "stub",
  "not-simulated": "not simulated",
};

const TONE: Record<Narration["tone"], string> = {
  neutral: "text-ink",
  accent: "text-ink",
  success: "text-ink",
  warning: "text-ink",
  danger: "text-danger",
};

const RULE: Record<Narration["tone"], string> = {
  neutral: "bg-line-strong",
  accent: "bg-accent",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
};

interface Spoken {
  readonly entry: LogEntry;
  readonly narration: Narration;
}

/** The last `limit` sentences of an operation's log, newest last. Walks back only as far as needed. */
export function lastNarrations(op: OperationView, ctx: NarratorContext, limit: number): Spoken[] {
  const out: Spoken[] = [];
  for (let i = op.log.length - 1; i >= 0 && out.length < limit; i--) {
    const entry = op.log[i] as LogEntry;
    const narration = narrate(entry, ctx);
    if (narration) out.push({ entry, narration });
  }
  return out.reverse();
}

/** The newest sentence worth announcing, or null. */
export function latestStageNarration(op: OperationView, ctx: NarratorContext): string | null {
  for (let i = op.log.length - 1; i >= 0; i--) {
    const narration = narrate(op.log[i] as LogEntry, ctx);
    if (narration?.level === "stage") return narration.text;
  }
  return null;
}

/** Props of {@link NarrationLog}. */
export type NarrationLogProps = {
  op: OperationView;
  /** Sentences shown before "Show all". */
  limit?: number;
  className?: string;
};

/**
 * The narrator's account of one operation: a sentence per meaningful event,
 * with the slot it happened at and marks for what is simulated, provisional
 * or a stub. The newest sentence carries a coloured rule. Not a live region;
 * {@link LiveNarration} announces, throttled.
 */
export function NarrationLog({ op, limit = 6, className }: NarrationLogProps) {
  const [all, setAll] = useState(false);
  const { symbols } = useActivityView();
  const msPerSlot = useMsPerSlot();
  const ctx: NarratorContext = { op, msPerSlot, symbols };
  const lines = lastNarrations(op, ctx, all ? op.log.length : limit);
  const hidden = !all && op.log.length > lines.length;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <ol aria-label="Narration" className="flex flex-col gap-2">
        {lines.map(({ entry, narration }, i) => {
          const newest = i === lines.length - 1;
          return (
            <li
              key={entry.event.seq}
              data-tone={narration.tone}
              className="grid grid-cols-[2px_minmax(0,1fr)] gap-x-3 animate-enter"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "rounded-full transition-colors duration-(--dur-gentle)",
                  newest ? RULE[narration.tone] : "bg-line",
                )}
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span
                  className={cn(
                    "text-sm leading-snug",
                    newest ? TONE[narration.tone] : "text-ink-muted",
                  )}
                >
                  {narration.text}
                </span>
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="tabular font-mono text-[0.625rem] text-ink-faint">
                    slot {slotText(entry.event.slot)}
                  </span>
                  {narration.marks.map((mark) => (
                    <Badge key={mark} appearance="outline" className="h-4 px-1.5 text-[0.625rem]">
                      {MARK_LABELS[mark]}
                    </Badge>
                  ))}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
      {hidden || all ? (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="self-start rounded-xs text-accent text-xs underline-offset-2 transition-quiet hover:underline pointer-coarse:min-h-11"
        >
          {all ? "Show the latest only" : `Show the whole account (${op.log.length} events)`}
        </button>
      ) : null}
    </div>
  );
}

/** Shortest gap between two announcements, in milliseconds. */
const ANNOUNCE_GAP_MS = 1800;

/**
 * A polite live region that speaks the newest stage-level sentence of an
 * operation, at most once every 1.8 s: changes in between are coalesced into
 * the latest. Chunk progress is never stage-level, so it is never announced
 * one by one.
 */
export function LiveNarration({ op }: { op: OperationView | null }) {
  const { symbols } = useActivityView();
  const msPerSlot = useMsPerSlot();
  const text = op ? latestStageNarration(op, { op, msPerSlot, symbols }) : null;
  const [spoken, setSpoken] = useState("");
  const last = useRef(0);
  useEffect(() => {
    if (!text || text === spoken) return;
    const wait = Math.max(0, last.current + ANNOUNCE_GAP_MS - Date.now());
    const timer = window.setTimeout(() => {
      last.current = Date.now();
      setSpoken(text);
    }, wait);
    return () => window.clearTimeout(timer);
  }, [text, spoken]);
  return (
    <p aria-live="polite" aria-atomic="true" className="sr-only">
      {spoken}
    </p>
  );
}
