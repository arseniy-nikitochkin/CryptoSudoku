import type { ReactNode } from "react";
import { cn } from "../../lib/cn.ts";
import { IconChevronDown } from "../../ui/icons.tsx";
import { Kbd } from "../../ui/Kbd.tsx";
import { IconKeyboard } from "./icons.tsx";
import { useModKey } from "./platform.ts";
import type { BoardSide } from "./types.ts";

/** Alternative key combinations, separated by a slash. Keys within one combination are distinct. */
function Keys({ combos }: { combos: string[][] }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {combos.map((combo, k) => (
        <span key={combo.join("+")} className="inline-flex items-center gap-1">
          {k > 0 ? <span className="pr-0.5 text-ink-faint">/</span> : null}
          {combo.map((key) => (
            <Kbd key={key}>{key}</Kbd>
          ))}
        </span>
      ))}
    </span>
  );
}

/**
 * The board's keyboard map, folded away under a quiet disclosure. Hidden on
 * touch-only screens, where the number pad is the input.
 */
export function BoardShortcuts({ side, className }: { side: BoardSide; className?: string }) {
  const mod = useModKey();
  const rows: Array<[ReactNode, string]> = [
    [<Keys key="m" combos={[["←", "↑", "→", "↓"]]} />, "Move"],
    [<Keys key="j" combos={[["⇧", "arrow"]]} />, "Next empty cell that way"],
    [<Keys key="h" combos={[["Home"], ["End"]]} />, "Start or end of the row"],
    [
      <Keys
        key="f"
        combos={[
          [mod, "Home"],
          [mod, "End"],
        ]}
      />,
      "First or last cell",
    ],
    side === 16
      ? [
          <Keys
            key="d"
            combos={[
              ["1", "…", "9"],
              ["A", "…", "G"],
            ]}
          />,
          "Enter 1 to 16; A is 10, G is 16",
        ]
      : [<Keys key="d" combos={[["1", "…", String(side)]]} />, `Enter 1 to ${side}`],
    ...(side === 16
      ? [
          [<Keys key="t" combos={[["1", "2"]]} />, "Two digits quickly make 12"] as [
            ReactNode,
            string,
          ],
        ]
      : []),
    [
      <Keys key="c" combos={[["⌫"], ["Del"], ["Space"], [side === 16 ? "." : "0"]]} />,
      "Clear the cell",
    ],
    [<Keys key="n" combos={[["N"]]} />, "Notes on or off"],
    [<Keys key="s" combos={[["⇧", "digit"]]} />, "Toggle a note"],
    [
      <Keys
        key="u"
        combos={[
          [mod, "Z"],
          [mod, "⇧", "Z"],
        ]}
      />,
      "Undo, redo",
    ],
    [<Keys key="v" combos={[[mod, "V"]]} />, "Paste a board"],
    [<Keys key="e" combos={[["Esc"]]} />, "Leave notes, then the cell"],
  ];
  return (
    <details data-board-shortcuts="" className={cn("group pointer-coarse:hidden", className)}>
      <summary className="inline-flex cursor-pointer select-none list-none items-center gap-1.5 rounded-sm text-ink-faint text-xs transition-quiet hover:text-ink-muted [&::-webkit-details-marker]:hidden">
        <IconKeyboard size={15} />
        Keyboard shortcuts
        <IconChevronDown
          size={13}
          className="transition-transform duration-(--dur-base) group-open:rotate-180"
        />
      </summary>
      <dl className="mt-4 grid animate-enter grid-cols-[max-content_1fr] items-center gap-x-5 gap-y-2.5 text-xs">
        {rows.map(([keys, what]) => (
          <div key={what} className="contents">
            <dt>{keys}</dt>
            <dd className="text-ink-muted">{what}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
