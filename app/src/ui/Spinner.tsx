import { cn } from "../lib/cn.ts";

/** A small activity ring in the current colour, 16 px unless sized by `className`. Decorative: pair it with `aria-busy` or a label. */
export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-4 animate-spin rounded-full border-[1.5px] border-current border-r-transparent opacity-80",
        className,
      )}
    />
  );
}
