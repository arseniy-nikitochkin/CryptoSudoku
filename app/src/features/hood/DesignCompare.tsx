/**
 * The lab's comparison of two design choices (spec 8): a small floating panel
 * that sets where the bar's playback controls sit and how value chips are drawn.
 * It stays in a corner while the stages are on screen, so a choice can be seen
 * as it is made. It is removed once both choices are made.
 */

import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { type ChipStyle, type ControlsPlacement, setDesign, useDesign } from "./design-compare.ts";

const PLACEMENT_OPTIONS: readonly { value: ControlsPlacement; label: string }[] = [
  { value: "center", label: "Centred" },
  { value: "right-before-speed", label: "Before speed" },
  { value: "right-after-speed", label: "After speed" },
];

const CHIP_OPTIONS: readonly { value: ChipStyle; label: string }[] = [
  { value: "capsule", label: "Rounded" },
  { value: "flat", label: "Flat" },
];

/** The floating panel; above the tab bar on phones, at the bottom left on wide screens. */
export function DesignCompare() {
  const design = useDesign();
  return (
    <details
      data-design-compare
      className="group fixed bottom-[calc(var(--tabbar-h)+env(safe-area-inset-bottom)+0.75rem)] left-3 z-30 max-w-[calc(100vw-1.5rem)] rounded-lg border border-line bg-raised shadow-overlay lg:bottom-6 lg:left-6"
    >
      <summary className="flex h-10 cursor-pointer list-none items-center gap-2 rounded-lg px-3.5 text-ink-muted text-sm transition-quiet hover:text-ink [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
        Compare designs
      </summary>
      <div className="flex flex-col gap-4 border-line border-t px-3.5 pt-3 pb-3.5">
        <div className="flex flex-col gap-1.5">
          <span id="compare-controls" className="eyebrow">
            Playback controls
          </span>
          <SegmentedControl
            aria-labelledby="compare-controls"
            size="sm"
            options={PLACEMENT_OPTIONS}
            value={design.controls}
            onChange={(controls) => setDesign({ controls })}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <span id="compare-chips" className="eyebrow">
            Value chips
          </span>
          <SegmentedControl
            aria-labelledby="compare-chips"
            size="sm"
            options={CHIP_OPTIONS}
            value={design.chips}
            onChange={(chips) => setDesign({ chips })}
          />
        </div>
        <p className="max-w-64 text-ink-faint text-xs leading-relaxed">
          Kept in this browser and sent nowhere. It applies to every view of the stages.
        </p>
      </div>
    </details>
  );
}
