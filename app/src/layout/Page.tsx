import type { ReactNode } from "react";
import { cn } from "../lib/cn.ts";

/**
 * Page primitives. Layout responds to the main column's width (container
 * "main"), not the window's, so it holds when the activity dock is open.
 */

/** The page container: one width, generous vertical space. */
export function Page({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        "mx-auto w-full max-w-(--page-max) px-5 pt-10 pb-20 sm:px-8 sm:pt-14 lg:px-10 lg:pt-16",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Props of {@link PageHeader}. */
export type PageHeaderProps = {
  /** A short label above the title, such as the section. */
  eyebrow?: ReactNode;
  title: ReactNode;
  /** One or two sentences, on the reading measure. */
  description?: ReactNode;
  /** Actions at the right on wide screens, under the text on narrow ones. */
  actions?: ReactNode;
  className?: string;
};

/** The top of a page: eyebrow, title, description and actions, with room below. */
export function PageHeader({ eyebrow, title, description, actions, className }: PageHeaderProps) {
  return (
    <header
      className={cn(
        "mb-10 flex flex-col gap-6 @3xl/main:mb-14 @3xl/main:flex-row @3xl/main:items-end @3xl/main:justify-between",
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-3">
        {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
        <h1 className="font-normal text-3xl text-ink tracking-tight">{title}</h1>
        {description ? <p className="measure text-ink-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

/**
 * Asymmetric two columns: the focal element (usually the board) and a quieter
 * column, with a wide gutter between. Stacks below a 56rem main column.
 */
export function Split({
  main,
  aside,
  reverse = false,
  className,
}: {
  main: ReactNode;
  aside: ReactNode;
  /** Put the aside first on narrow screens. */
  reverse?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "grid gap-10 @4xl/main:grid-cols-[minmax(0,7fr)_minmax(18rem,4fr)] @4xl/main:gap-14 @6xl/main:gap-20",
        className,
      )}
    >
      <div className={cn("min-w-0", reverse && "order-2 @4xl/main:order-none")}>{main}</div>
      <aside className="flex min-w-0 flex-col gap-8">{aside}</aside>
    </div>
  );
}

/** A titled block of a page, separated by space rather than lines. */
export function Section({
  title,
  description,
  aside,
  className,
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("flex flex-col gap-5", className)}>
      {title || aside ? (
        <div className="flex items-baseline justify-between gap-4">
          <div className="flex flex-col gap-1">
            {title ? <h2 className="font-medium text-base text-ink">{title}</h2> : null}
            {description ? <p className="measure text-ink-muted text-sm">{description}</p> : null}
          </div>
          {aside}
        </div>
      ) : null}
      {children}
    </section>
  );
}
