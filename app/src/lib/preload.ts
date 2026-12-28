import {
  type ComponentType,
  createElement,
  type FocusEventHandler,
  type JSX,
  lazy,
  type PointerEventHandler,
  type TouchEventHandler,
  useEffect,
  useState,
} from "react";

/*
 * Loading rule for every heavy chunk (spec 8): it loads at once when the user
 * reaches for it, and it is warmed while the browser is idle after the first
 * paint, so it is usually ready before then.
 *
 * The exception is a chunk marked "on-demand", such as a phase 2 prover module
 * and its keys: it is fetched only when its own `preload()` or first render is
 * called, never by `preloadOnIdle` and never by `intentHandlers`.
 */

/**
 * When a chunk may be fetched ahead of use.
 * - "intent-and-idle": on hover, focus or touch, and while the browser is idle. The default.
 * - "on-demand": only when the code that needs it asks for it.
 */
export type PrefetchPolicy = "intent-and-idle" | "on-demand";

/** A function that starts loading something. Calling it again returns the same load. */
export type Preload = (() => Promise<unknown>) & {
  /** Read by `preloadOnIdle` and `intentHandlers`; "on-demand" makes both skip it. */
  readonly prefetch?: PrefetchPolicy;
};

/** A lazily loaded component that can be fetched ahead of its first render. */
export type PreloadableComponent<P extends object> = ((props: P) => JSX.Element) & {
  /** Starts loading the chunk. Resolves with the component once it is ready. */
  preload: (() => Promise<ComponentType<P>>) & { readonly prefetch: PrefetchPolicy };
};

/** Options for {@link lazyWithPreload}. */
export type LazyWithPreloadOptions = {
  /** Defaults to "intent-and-idle". */
  prefetch?: PrefetchPolicy;
};

/**
 * Like `React.lazy`, with a `.preload()` that starts the import early. Once the
 * chunk has arrived, the component renders without suspending.
 * Render it inside a `<Suspense>` boundary for the case where it has not.
 */
export function lazyWithPreload<P extends object>(
  factory: () => Promise<{ default: ComponentType<P> }>,
  options: LazyWithPreloadOptions = {},
): PreloadableComponent<P> {
  let pending: Promise<ComponentType<P>> | undefined;
  let loaded: ComponentType<P> | undefined;

  const load = (): Promise<ComponentType<P>> => {
    pending ??= factory().then(
      (module) => {
        loaded = module.default;
        return module.default;
      },
      (error: unknown) => {
        // Let a later attempt retry, for example after a network failure.
        pending = undefined;
        throw error;
      },
    );
    return pending;
  };
  const preload = Object.assign(load, { prefetch: options.prefetch ?? "intent-and-idle" });

  const Lazy = lazy(() => load().then((component) => ({ default: component })));

  // A component made by a factory on purpose, as React.lazy does: one per lazy chunk, at module level.
  // biome-ignore lint/correctness/noComponentHookFactories: created once per chunk, not per render
  function Preloadable(props: P): JSX.Element {
    // The type is fixed at first render, so a chunk that arrives later does not remount the tree.
    const [Component] = useState<ComponentType<P>>(() => loaded ?? (Lazy as ComponentType<P>));
    return createElement(Component, props);
  }

  return Object.assign(Preloadable, { preload });
}

/**
 * Wraps a loader, such as `() => import("./module.ts")`, so that it runs once
 * and carries a prefetch policy. Use it for chunks that are not components.
 */
export function preloadable<T>(
  factory: () => Promise<T>,
  options: LazyWithPreloadOptions = {},
): (() => Promise<T>) & { readonly prefetch: PrefetchPolicy } {
  let pending: Promise<T> | undefined;
  const load = (): Promise<T> => {
    pending ??= factory().catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
  return Object.assign(load, { prefetch: options.prefetch ?? "intent-and-idle" });
}

const mayPrefetch = (loader: Preload) => loader.prefetch !== "on-demand";

type IdleHandle = { cancel: () => void };

function onIdle(callback: () => void, timeout: number): IdleHandle {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(callback, { timeout });
    return { cancel: () => window.cancelIdleCallback(id) };
  }
  // Safari has no requestIdleCallback: yield to rendering and input first.
  const id = window.setTimeout(callback, 200);
  return { cancel: () => window.clearTimeout(id) };
}

/** Longest wait, in ms, before an idle loader runs even if the browser never goes idle. */
const IDLE_TIMEOUT_MS = 3000;

function saveData(): boolean {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return connection?.saveData === true;
}

/**
 * Runs the loaders one by one while the browser is idle, starting after the
 * page has loaded. Loaders marked "on-demand" are skipped, and so is everything
 * when the user asked to save data; intent still loads.
 * Returns a function that cancels the loaders that have not started.
 */
export function preloadOnIdle(...loaders: Preload[]): () => void {
  if (typeof window === "undefined" || saveData()) return () => {};
  const queue = loaders.filter(mayPrefetch);
  let handle: IdleHandle | undefined;
  let cancelled = false;

  const next = () => {
    const loader = queue.shift();
    if (!loader || cancelled) return;
    handle = onIdle(() => {
      loader().catch(() => {
        // A failed warm-up is retried on intent or on first render.
      });
      next();
    }, IDLE_TIMEOUT_MS);
  };

  const start = () => {
    if (!cancelled) next();
  };
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });

  return () => {
    cancelled = true;
    handle?.cancel();
    window.removeEventListener("load", start);
  };
}

/**
 * {@link preloadOnIdle} from a component: starts after hydration, once per mount,
 * and cancels on unmount. The loaders of the first render are the ones used.
 */
export function usePreloadOnIdle(...loaders: Preload[]): void {
  const [initial] = useState(loaders);
  useEffect(() => preloadOnIdle(...initial), [initial]);
}

/** Event props that start a preload when a pointer, a finger or focus reaches a control. */
export type IntentHandlers = {
  onPointerEnter: PointerEventHandler;
  onPointerDown: PointerEventHandler;
  onTouchStart: TouchEventHandler;
  onFocus: FocusEventHandler;
};

const noop = () => {};

/**
 * Props to spread on the control that opens a heavy part, so its chunk starts
 * loading on hover, touch, press or keyboard focus. They replace handlers of
 * the same names, so spread them first and compose if the control needs its own.
 * For an "on-demand" loader the handlers do nothing.
 */
export function intentHandlers(preload: Preload): IntentHandlers {
  const start = mayPrefetch(preload)
    ? () => {
        preload().catch(() => {
          // The render path retries and reports the failure.
        });
      }
    : noop;
  return {
    onPointerEnter: start,
    onPointerDown: start,
    onTouchStart: start,
    onFocus: start,
  };
}
