import { cn } from "../../lib/cn.ts";
import { IconAlert } from "../../ui/icons.tsx";
import { describeError } from "./errors.ts";

/**
 * A failed action in plain words, with the error's name for those who want it.
 * Red is for errors, and this is one. A cancelled action renders nothing.
 */
export function ErrorNotice({ error, className }: { error: unknown; className?: string }) {
  if (error === null || error === undefined) return null;
  const plain = describeError(error);
  if (plain.quiet) return null;
  return (
    <div
      role="alert"
      data-error={plain.name ?? "error"}
      className={cn("flex items-start gap-2.5 text-danger text-sm", className)}
    >
      <IconAlert size={16} className="mt-0.5 shrink-0" />
      <p className="min-w-0">
        {plain.summary}
        {plain.name ? (
          <>
            {" "}
            <code className="whitespace-nowrap font-mono text-xs opacity-80">{plain.name}</code>
          </>
        ) : null}
      </p>
    </div>
  );
}
