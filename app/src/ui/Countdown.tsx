import { cn } from "../lib/cn.ts";
import { formatCountdown } from "../lib/format.ts";

/** Props of {@link Countdown}. */
export type CountdownProps = {
  /** The deadline, Unix seconds. */
  deadline: number;
  /** The current time, Unix seconds, from the chain's clock (spec 7.2), not the local one. */
  now: number;
  /** Shown once the deadline has passed. */
  endedLabel?: string;
  className?: string;
};

/**
 * Time left until a deadline, in tabular figures. It does not tick by itself:
 * the caller re-renders it with the chain's clock. Not rendered on the server,
 * since chain data is not (spec 8).
 */
export function Countdown({ deadline, now, endedLabel = "Ended", className }: CountdownProps) {
  const left = deadline - now;
  const ended = left <= 0;
  return (
    <time
      role="timer"
      aria-live="off"
      dateTime={`PT${Math.max(0, Math.floor(left))}S`}
      className={cn("tabular font-mono", ended && "text-ink-faint", className)}
    >
      {ended ? endedLabel : formatCountdown(left)}
    </time>
  );
}
