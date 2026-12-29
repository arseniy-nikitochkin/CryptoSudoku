/**
 * Hints in a stage's drawing (spec 8, "Under the hood"). A drawing names its
 * parts in a table of hints and wraps each part in {@link Part}. Pointing at a
 * part, or tapping it, brings it and the parts linked to it forward, fades the
 * rest and shows its hint beside it. The table is also appended to the
 * drawing's text equivalent, so a hint never says what a screen reader misses;
 * the hint itself is hidden from screen readers, and parts are not controls.
 */

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

/** One part's hint. */
export interface HoodHint {
  /** The key the part is named by in {@link Part}. */
  readonly id: string;
  /** The part's name, in a few words. */
  readonly name: string;
  /** What it holds or does, in one or two short sentences. */
  readonly text: string;
  /** Parts, by hint id or tag, that come forward with it. */
  readonly links?: readonly string[];
}

/** The hovered or tapped part. */
interface Active {
  readonly hint: HoodHint;
  readonly el: Element;
}

interface HintState {
  readonly active: Active | null;
  /** The pointer reached a part. */
  readonly enter: (hint: HoodHint, el: Element) => void;
  /** The pointer left a part or the hint: cleared unless it reaches another soon. */
  readonly leave: () => void;
  /** A tap on a part: shows its hint, or clears it when it is already shown. */
  readonly tap: (hint: HoodHint, el: Element) => void;
}

const HintStateContext = createContext<HintState | null>(null);
const HintTableContext = createContext<ReadonlyMap<string, HoodHint>>(new Map());

/** Time to move from a part to its hint, or to the next part, before the highlight clears. */
const LEAVE_MS = 140;
/** Gap between a part and its hint, in px. */
const GAP_PX = 8;

/** Provides a drawing's table of hints to its parts. Used by `HoodSvg`. */
export function HintTable({
  hints,
  children,
}: {
  hints: readonly HoodHint[];
  children: ReactNode;
}) {
  const table = useMemo(() => new Map(hints.map((h) => [h.id, h])), [hints]);
  return <HintTableContext.Provider value={table}>{children}</HintTableContext.Provider>;
}

/** The id of the hint shown in this stage's view, if any. */
export function useShownHint(): string | null {
  return useContext(HintStateContext)?.active?.hint.id ?? null;
}

/** The text equivalent with every hint appended: each part's name and what its hint says. */
export function describeWithHints(desc: string, hints: readonly HoodHint[] | undefined): string {
  if (!hints || hints.length === 0) return desc;
  const sentence = (t: string) => (/[.!?]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);
  return [sentence(desc), ...hints.map((h) => `${h.name}: ${sentence(h.text)}`)].join(" ");
}

/** Props of {@link Part}. */
export type PartProps = {
  /** The hint this part shows, by id in the drawing's table. Without it the part only fades and comes forward. */
  hint?: string | undefined;
  /** Other keys this part comes forward for: a hint id or a tag named in a hint's `links`. */
  tags?: readonly string[] | undefined;
  /** False until the part is drawn: a part not yet on screen does not respond. */
  shown?: boolean;
  /** A transparent box that also responds, for a part drawn with thin lines. */
  hit?: { x: number; y: number; width: number; height: number } | undefined;
  children?: ReactNode;
};

/**
 * A part of a drawing. With a hint, the pointer and a tap show it; with tags,
 * it comes forward with the parts it is linked to. While a hint is shown, a
 * part that is neither on nor holds one fades (app.css, `[data-hint-active]`).
 */
export function Part({ hint, tags, shown = true, hit, children }: PartProps) {
  const table = useContext(HintTableContext);
  const state = useContext(HintStateContext);
  const def = hint === undefined ? undefined : table.get(hint);
  const active = state?.active?.hint;
  const on =
    active !== undefined &&
    [active.id, ...(active.links ?? [])].some(
      (key) => key === hint || (tags?.includes(key) ?? false),
    );
  const responds = state !== null && def !== undefined && shown;
  return (
    <g
      data-part=""
      data-hint={responds ? hint : undefined}
      data-on={on ? "" : undefined}
      pointerEvents={shown ? undefined : "none"}
      onPointerOver={
        responds
          ? (e) => {
              e.stopPropagation();
              if (e.pointerType !== "touch") state.enter(def, e.currentTarget);
            }
          : undefined
      }
      onPointerOut={
        responds
          ? (e) => {
              e.stopPropagation();
              if (e.pointerType !== "touch") state.leave();
            }
          : undefined
      }
      onPointerDown={
        responds
          ? (e) => {
              if (e.pointerType === "touch") state.tap(def, e.currentTarget);
            }
          : undefined
      }
    >
      {/* An empty title keeps the drawing's own title from showing as a native tooltip here. */}
      {responds ? <title /> : null}
      {responds && hit ? (
        <rect x={hit.x} y={hit.y} width={hit.width} height={hit.height} fill="transparent" />
      ) : null}
      {children}
    </g>
  );
}

/**
 * Holds the shown hint for one stage's drawing and draws it. A change of
 * stage, the drawing starting again from its beginning, Escape, and a tap
 * outside every part clear it.
 */
export function HintLayer({
  resetKey,
  progress,
  children,
}: {
  /** The stage: a new one clears the highlight. */
  resetKey: string | number;
  /** The drawing's progress: a fall means it started again, which clears the highlight. */
  progress: number;
  children: ReactNode;
}) {
  const [active, setActive] = useState<Active | null>(null);
  const timer = useRef(0);
  const cancel = useCallback(() => {
    if (timer.current !== 0) window.clearTimeout(timer.current);
    timer.current = 0;
  }, []);
  const clear = useCallback(() => {
    cancel();
    setActive(null);
  }, [cancel]);

  const [shownKey, setShownKey] = useState(resetKey);
  if (shownKey !== resetKey) {
    setShownKey(resetKey);
    setActive(null);
  }
  const lastProgress = useRef(progress);
  useEffect(() => {
    if (progress < lastProgress.current - 0.02) clear();
    lastProgress.current = progress;
  }, [progress, clear]);

  useEffect(() => {
    if (active === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") clear();
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target?.closest("[data-hint], [data-hood-hint]")) clear();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [active, clear]);
  useEffect(() => cancel, [cancel]);

  const state = useMemo<HintState>(
    () => ({
      active,
      enter: (hint, el) => {
        cancel();
        setActive((a) => (a?.hint.id === hint.id && a.el === el ? a : { hint, el }));
      },
      leave: () => {
        cancel();
        timer.current = window.setTimeout(() => {
          timer.current = 0;
          setActive(null);
        }, LEAVE_MS);
      },
      tap: (hint, el) => {
        cancel();
        setActive((a) => (a?.hint.id === hint.id ? null : { hint, el }));
      },
    }),
    [active, cancel],
  );
  return (
    <HintStateContext.Provider value={state}>
      {children}
      {active ? <HintTip active={active} onEnter={cancel} onLeave={state.leave} /> : null}
    </HintStateContext.Provider>
  );
}

/**
 * The hint: in the top layer, above its part, or below it where there is no
 * room above, so it never covers the part. Placed through the CSSOM: it only
 * exists after an interaction, never in server-rendered markup.
 */
function HintTip({
  active,
  onEnter,
  onLeave,
}: {
  active: Active;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const place = useCallback(() => {
    const tip = ref.current;
    if (!tip) return;
    const a = active.el.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const left = Math.min(
      Math.max(GAP_PX, a.left + a.width / 2 - t.width / 2),
      window.innerWidth - t.width - GAP_PX,
    );
    // Above the part unless that would reach under the stages' bar or the site's header.
    const bar = active.el.closest("[data-hood-system]")?.querySelector("[data-hood-bar]");
    const ceiling = Math.max(GAP_PX, (bar?.getBoundingClientRect().bottom ?? 0) + GAP_PX);
    const above = a.top - t.height - GAP_PX;
    const below = a.bottom + GAP_PX;
    const roomBelow = window.innerHeight - GAP_PX - (below + t.height);
    const top = above >= ceiling || (roomBelow < 0 && above - ceiling > roomBelow) ? above : below;
    tip.style.setProperty("left", `${Math.round(left)}px`);
    tip.style.setProperty("top", `${Math.round(top)}px`);
  }, [active]);
  useLayoutEffect(() => {
    const tip = ref.current;
    if (!tip) return;
    if (typeof tip.showPopover === "function" && !tip.matches(":popover-open")) {
      try {
        tip.showPopover();
      } catch {
        // Not in the document yet, or popovers unsupported: it stays in place, unplaced.
      }
    }
  }, []);
  // Every render: the part may move while its drawing plays.
  useLayoutEffect(place);
  useEffect(() => {
    window.addEventListener("scroll", place, { passive: true, capture: true });
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, { capture: true });
      window.removeEventListener("resize", place);
    };
  }, [place]);
  return (
    // Hidden from screen readers: the drawing's text equivalent already gives every hint.
    <div
      ref={ref}
      popover="manual"
      aria-hidden="true"
      data-hood-hint={active.hint.id}
      onPointerEnter={onEnter}
      onPointerLeave={(e) => {
        if (e.pointerType !== "touch") onLeave();
      }}
      className="fixed inset-auto m-0 flex max-w-64 flex-col gap-0.5 whitespace-normal rounded-sm border border-line bg-raised px-2.5 py-1.5 text-left text-xs leading-snug shadow-overlay"
    >
      <span className="font-medium text-ink">{active.hint.name}</span>
      <span className="text-ink-muted">{active.hint.text}</span>
    </div>
  );
}
