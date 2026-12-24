import {
  createContext,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type SelectHTMLAttributes,
  use,
  useId,
} from "react";
import { cn } from "../lib/cn.ts";
import { IconChevronDown } from "./icons.tsx";

type FieldContextValue = { id: string; describedBy: string | undefined; invalid: boolean };

const FieldContext = createContext<FieldContextValue | null>(null);

/** Props of {@link Field}. */
export type FieldProps = {
  label: ReactNode;
  /** Guidance under the control. */
  hint?: ReactNode;
  /** An error message; marks the control invalid. */
  error?: ReactNode;
  /** Shown at the right of the label, such as a unit or "optional". */
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
};

/**
 * A labelled form control with a hint and an error. The {@link Input} or
 * {@link Select} inside it picks up its id, description and validity.
 */
export function Field({ label, hint, error, aside, className, children }: FieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = cn(errorId, hintId) || undefined;
  return (
    <FieldContext value={{ id, describedBy, invalid: Boolean(error) }}>
      <div className={cn("flex flex-col gap-1.5", className)}>
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor={id} className="font-medium text-ink text-sm">
            {label}
          </label>
          {aside ? <span className="text-ink-faint text-xs">{aside}</span> : null}
        </div>
        {children}
        {error ? (
          <p id={errorId} className="text-danger text-xs">
            {error}
          </p>
        ) : null}
        {hint ? (
          <p id={hintId} className="text-ink-muted text-xs">
            {hint}
          </p>
        ) : null}
      </div>
    </FieldContext>
  );
}

function useField() {
  return use(FieldContext);
}

const controlFrame =
  "flex h-10 w-full items-center rounded-md border bg-surface text-ink transition-quiet pointer-coarse:h-11 has-focus-visible:border-accent has-focus-visible:outline-2 has-focus-visible:outline-accent has-focus-visible:-outline-offset-1 has-disabled:bg-sunken has-disabled:text-ink-faint";

/** Props of {@link Input}. */
export type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "prefix"> & {
  /** Text or an icon inside the frame, before the value. */
  prefix?: ReactNode;
  /** Text inside the frame, after the value, such as "SOL". */
  suffix?: ReactNode;
  /** Monospaced, tabular text, for amounts and addresses. */
  mono?: boolean;
  ref?: Ref<HTMLInputElement>;
};

/** A text input in a hairline frame, with optional prefix and suffix. */
export function Input({ prefix, suffix, mono, className, ...rest }: InputProps) {
  const field = useField();
  const invalid = field?.invalid || rest["aria-invalid"] === true;
  return (
    <div
      className={cn(
        controlFrame,
        invalid ? "border-danger" : "border-line hover:border-line-strong",
        className,
      )}
    >
      {prefix ? <span className="pl-3 text-ink-faint text-sm">{prefix}</span> : null}
      <input
        id={field?.id}
        aria-describedby={field?.describedBy}
        aria-invalid={invalid || undefined}
        className={cn(
          "h-full min-w-0 flex-1 bg-transparent px-3 text-sm outline-none placeholder:text-ink-faint disabled:cursor-not-allowed",
          mono && "tabular font-mono",
        )}
        {...rest}
      />
      {suffix ? <span className="pr-3 font-mono text-ink-muted text-xs">{suffix}</span> : null}
    </div>
  );
}

/** Props of {@link Select}. */
export type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & {
  ref?: Ref<HTMLSelectElement>;
};

/** A native select in the same frame as {@link Input}. */
export function Select({ className, children, ...rest }: SelectProps) {
  const field = useField();
  const invalid = field?.invalid || rest["aria-invalid"] === true;
  return (
    <div
      className={cn(
        controlFrame,
        "relative",
        invalid ? "border-danger" : "border-line hover:border-line-strong",
        className,
      )}
    >
      <select
        id={field?.id}
        aria-describedby={field?.describedBy}
        aria-invalid={invalid || undefined}
        className="h-full w-full cursor-pointer appearance-none bg-transparent pr-9 pl-3 text-sm outline-none disabled:cursor-not-allowed"
        {...rest}
      >
        {children}
      </select>
      <IconChevronDown size={16} className="pointer-events-none absolute right-3 text-ink-faint" />
    </div>
  );
}
