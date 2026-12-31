import type { ModeName } from "../../chain/index.ts";
import { cn } from "../../lib/cn.ts";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";

const OPTIONS = [
  { value: "commit-reveal", label: "Commit–reveal" },
  { value: "proof", label: "Zero-knowledge proof" },
] as const;

const DESCRIPTIONS: Record<ModeName, string> = {
  "commit-reveal":
    "Solvers commit a hash of their solution, then reveal it after commits close and a short gap. The N verified solutions committed first win (spec 5.4).",
  proof:
    "Solvers prove in their browser that they know the solution, without showing it. The program checks the proof, and each wallet whose proof passes is paid at once, until every prize is won or the bounty expires.",
};

/** Props of {@link ModeSwitch}. */
export type ModeSwitchProps = {
  value: ModeName;
  onChange: (mode: ModeName) => void;
  /** Show the sentence that explains the mode under the switch. */
  describe?: boolean;
  size?: "sm" | "md";
  block?: boolean;
  className?: string;
};

/**
 * The admission mode: commit–reveal, or zero-knowledge proof (spec 8 "Proof
 * mode", 15.2). The explanation cross-fades in place; both sentences share one
 * cell, so nothing below moves.
 */
export function ModeSwitch({
  value,
  onChange,
  describe = true,
  size = "md",
  block = false,
  className,
}: ModeSwitchProps) {
  return (
    <div className={cn("@container/mode flex flex-col gap-2", className)} data-mode={value}>
      <SegmentedControl
        aria-label="Admission mode"
        options={OPTIONS}
        value={value}
        onChange={onChange}
        size={size}
        block={block}
      />
      {describe ? (
        <div className="grid text-ink-muted text-xs leading-relaxed">
          {(Object.keys(DESCRIPTIONS) as ModeName[]).map((mode) => (
            <p
              key={mode}
              aria-hidden={mode !== value}
              className={cn(
                "measure col-start-1 row-start-1 transition-opacity duration-(--dur-gentle) ease-in-out",
                mode === value ? "opacity-100" : "pointer-events-none opacity-0",
              )}
            >
              {DESCRIPTIONS[mode]}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
