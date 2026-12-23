import type { ModeName } from "../../chain/index.ts";
import { cn } from "../../lib/cn.ts";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";

const OPTIONS = [
  { value: "commit-reveal", label: "Commit–reveal" },
  {
    value: "proof",
    label: (
      <span className="inline-flex items-center gap-1.5">
        Zero-knowledge
        <span className="hidden rounded-full border border-line px-1.5 text-[0.625rem] text-ink-faint leading-4 @[22rem]/mode:inline">
          preview
        </span>
      </span>
    ),
  },
] as const;

const DESCRIPTIONS: Record<ModeName, string> = {
  "commit-reveal":
    "Solvers commit a hash of their solution, then reveal it after commits close and a short gap. The N verified solutions committed first win (spec 5.4).",
  proof:
    "A preview, on the simulation only, with stub provers and a provisional design (spec 8, 15). Solvers prove they know a solution without showing it; each verified proof takes the next free slot and is paid at once.",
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
 * The admission mode: commit–reveal, or zero-knowledge proof as a preview
 * (spec 8 "Proof-mode preview in phase 1", 15.2). The explanation cross-fades
 * in place; both sentences share one cell, so nothing below moves.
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
