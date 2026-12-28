import { useCallback, useSyncExternalStore } from "react";

/** The user's theme choice. "system" follows `prefers-color-scheme`. */
export type ThemePreference = "system" | "light" | "dark";

/** localStorage key holding the preference. */
export const THEME_STORAGE_KEY = "sb-theme";

/** Browser chrome colours, one per theme; they match `--color-canvas`. */
export const THEME_COLORS = { light: "#fafbfc", dark: "#0d0e11" } as const;

/**
 * Runs in <head> before first paint. Sets `data-theme` on <html> when the user
 * forced a theme; without it, CSS follows the system through `light-dark()`.
 */
export const themeScript = `(function(){try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");if(t==="light"||t==="dark"){var d=document.documentElement;d.dataset.theme=t;document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.setAttribute("content",t==="dark"?"${THEME_COLORS.dark}":"${THEME_COLORS.light}")})}}catch(e){}})()`;

const listeners = new Set<() => void>();

function readPreference(): ThemePreference {
  if (typeof document === "undefined") return "system";
  const value = document.documentElement.dataset.theme;
  return value === "light" || value === "dark" ? value : "system";
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Applies a preference to the document and stores it. */
export function setThemePreference(preference: ThemePreference): void {
  const root = document.documentElement;
  if (preference === "system") {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = preference;
  }
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const media = meta.getAttribute("media") ?? "";
    const forSystem = media.includes("dark") ? THEME_COLORS.dark : THEME_COLORS.light;
    meta.content = preference === "system" ? forSystem : THEME_COLORS[preference];
  }
  try {
    if (preference === "system") localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the choice then lasts for this page.
  }
  for (const listener of listeners) listener();
}

/** The current theme preference and a setter. Reads "system" on the server. */
export function useThemePreference(): [ThemePreference, (next: ThemePreference) => void] {
  const preference = useSyncExternalStore(subscribe, readPreference, () => "system" as const);
  const set = useCallback((next: ThemePreference) => setThemePreference(next), []);
  return [preference, set];
}
