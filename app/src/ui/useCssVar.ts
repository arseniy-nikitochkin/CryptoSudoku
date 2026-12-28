import { type RefObject, useEffect } from "react";

/**
 * Sets a custom property on an element through the CSSOM after hydration,
 * for values that classes cannot list, such as a progress fraction. The
 * content security policy blocks `style` attributes in server-rendered
 * markup; a property set from script is allowed.
 */
export function useCssVar(
  ref: RefObject<HTMLElement | SVGElement | null>,
  name: `--${string}`,
  value: string | number,
): void {
  useEffect(() => {
    ref.current?.style.setProperty(name, String(value));
  }, [ref, name, value]);
}
