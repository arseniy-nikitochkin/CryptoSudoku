import type { HTMLAttributes } from "react";
import { cn } from "../lib/cn.ts";

/** A key on the keyboard, as in "press <Kbd>1</Kbd> to <Kbd>9</Kbd>". */
export function Kbd({ className, ...rest }: HTMLAttributes<HTMLElement>) {
  return (
    <kbd
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-xs border border-line border-b-line-strong bg-surface px-1 font-medium text-[0.6875rem] text-ink-muted leading-none",
        className,
      )}
      {...rest}
    />
  );
}
