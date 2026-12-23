import { type Geometry, unitCells } from "./geometry.ts";
import type { UnitRef } from "./types.ts";

/*
 * The board's short-lived motion, played with the Web Animations API on
 * elements that are already rendered: nothing re-renders, nothing moves the
 * layout, and no style attribute is written, which the content security
 * policy would refuse in server-rendered markup. Every effect has a
 * reduced-motion form that is a short opacity fade.
 */

const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";
const EASE_IN_OUT = "cubic-bezier(0.65, 0, 0.35, 1)";

/** Whether the user asked for reduced motion. False outside a browser. */
export function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function play(
  element: Element | null | undefined,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
): void {
  // Test environments and old browsers may lack the API: motion is optional.
  if (element && typeof element.animate === "function") element.animate(keyframes, options);
}

/** A cell's effect layer, its digit, and its candidates. */
function parts(cell: Element | undefined) {
  return {
    fx: cell?.querySelector("[data-fx]"),
    digit: cell?.querySelector("[data-digit]"),
  };
}

/** A new value settles into its cell. */
export function popEntry(cell: Element | undefined): void {
  const { digit } = parts(cell);
  if (reducedMotion()) {
    play(digit, [{ opacity: 0.4 }, { opacity: 1 }], { duration: 120, easing: EASE_OUT });
    return;
  }
  play(
    digit,
    [
      { opacity: 0.35, scale: "0.82" },
      { opacity: 1, scale: "1" },
    ],
    {
      duration: 200,
      easing: EASE_OUT,
    },
  );
}

/** A brief, quiet shake: the cell is a given and cannot change. */
export function shakeCell(cell: Element | undefined): void {
  const { digit } = parts(cell);
  if (reducedMotion()) {
    play(digit, [{ opacity: 1 }, { opacity: 0.45 }, { opacity: 1 }], { duration: 220 });
    return;
  }
  play(
    digit,
    [
      { translate: "0" },
      { translate: "-3px 0" },
      { translate: "3px 0" },
      { translate: "-2px 0" },
      { translate: "1px 0" },
      { translate: "0" },
    ],
    { duration: 300, easing: "ease-out" },
  );
}

/** Light washes over cells in order, one step apart, then fades. */
function washInOrder(cells: Element[], order: number[], step: number, duration: number): void {
  if (reducedMotion()) {
    for (const i of order) {
      play(parts(cells[i]).fx, [{ opacity: 0 }, { opacity: 0.8 }, { opacity: 0 }], {
        duration: 200,
      });
    }
    return;
  }
  order.forEach((i, k) => {
    play(parts(cells[i]).fx, [{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 0 }], {
      duration,
      delay: k * step,
      easing: EASE_IN_OUT,
    });
  });
}

/** A sweep along a unit that has just become complete, from the last entry outward. */
export function sweepUnit(cells: Element[], g: Geometry, unit: UnitRef, origin: number): void {
  const members = [...unitCells(g, unit)];
  const r0 = g.rowOf[origin] ?? 0;
  const c0 = g.colOf[origin] ?? 0;
  const distance = (i: number) => Math.hypot((g.rowOf[i] ?? 0) - r0, (g.colOf[i] ?? 0) - c0);
  members.sort((a, b) => distance(a) - distance(b));
  washInOrder(cells, members, g.side === 16 ? 22 : g.side === 9 ? 34 : 60, 480);
}

/** A calm wave across the whole board, from the last entry outward: the board is solved. */
export function waveFrom(cells: Element[], g: Geometry, origin: number): void {
  const r0 = g.rowOf[origin] ?? 0;
  const c0 = g.colOf[origin] ?? 0;
  const step = g.side === 16 ? 30 : g.side === 9 ? 55 : 110;
  if (reducedMotion()) {
    washInOrder(
      cells,
      cells.map((_, i) => i),
      0,
      200,
    );
    return;
  }
  cells.forEach((cell, i) => {
    const delay = Math.hypot((g.rowOf[i] ?? 0) - r0, (g.colOf[i] ?? 0) - c0) * step;
    const { fx, digit } = parts(cell);
    play(fx, [{ opacity: 0 }, { opacity: 0.9, offset: 0.35 }, { opacity: 0 }], {
      duration: 620,
      delay,
      easing: EASE_IN_OUT,
    });
    play(digit, [{ scale: "1" }, { scale: "1.08", offset: 0.4 }, { scale: "1" }], {
      duration: 620,
      delay,
      easing: EASE_IN_OUT,
    });
  });
}

/** Values arrive in a diagonal cascade from the top left: a generated or pasted board. */
export function cascade(cells: Element[], g: Geometry, changed: readonly number[]): void {
  if (reducedMotion()) {
    for (const i of changed) {
      play(parts(cells[i]).digit, [{ opacity: 0 }, { opacity: 1 }], {
        duration: 160,
        fill: "backwards",
      });
    }
    return;
  }
  const step = g.side === 16 ? 13 : g.side === 9 ? 24 : 55;
  for (const i of changed) {
    const delay = ((g.rowOf[i] ?? 0) + (g.colOf[i] ?? 0)) * step;
    play(
      parts(cells[i]).digit,
      [
        { opacity: 0, translate: "0 4px", scale: "0.9" },
        { opacity: 1, translate: "0", scale: "1" },
      ],
      { duration: 340, delay, easing: EASE_OUT, fill: "backwards" },
    );
  }
}

/** Grid lines draw themselves: vertical ones downward, horizontal ones rightward. */
export function drawLines(vertical: Element | null, horizontal: Element | null): void {
  if (reducedMotion()) {
    play(vertical, [{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
    play(horizontal, [{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
    return;
  }
  play(vertical, [{ scale: "1 0" }, { scale: "1 1" }], { duration: 640, easing: EASE_IN_OUT });
  play(horizontal, [{ scale: "0 1" }, { scale: "1 1" }], {
    duration: 640,
    delay: 90,
    easing: EASE_IN_OUT,
    fill: "backwards",
  });
}

/** A very short vibration where the device has one, unless the user reduced motion. */
export function tick(): void {
  if (reducedMotion() || typeof navigator === "undefined") return;
  if (typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate(8);
    } catch {
      // Some browsers refuse vibration without a recent gesture; the tick is optional.
    }
  }
}
