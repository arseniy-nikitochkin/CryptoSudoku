/**
 * After a deploy, the files of the previous version are no longer served. A
 * page opened before it fails when it next fetches one of them. Vite reports
 * that as a `vite:preloadError` event on the window; page changes are already
 * reloaded by the router itself (lazyRouteComponent).
 *
 * This reloads once, so the page picks up the current version, unless a board
 * holds digits that a reload would lose (`data-unsaved`, set by SudokuBoard).
 * Then, or when a reload just happened, the error goes on to the screen that
 * asked, which shows "A newer version is out" and a reload button.
 */

const KEY = "sb:stale-reload-at";
/** A second failure this soon after a reload is not a stale page, so it is not reloaded again. */
const AGAIN_AFTER_MS = 30_000;

/** Installs the listener; returns the function that removes it. */
export function installStaleBuildReload(): () => void {
  const onPreloadError = (event: Event) => {
    if (document.querySelector("[data-unsaved]")) return;
    try {
      const last = Number(sessionStorage.getItem(KEY) ?? 0);
      if (Date.now() - last < AGAIN_AFTER_MS) return;
      sessionStorage.setItem(KEY, String(Date.now()));
    } catch {
      // Storage refused: without the guard a reload could repeat, so let the error show.
      return;
    }
    event.preventDefault();
    window.location.reload();
  };
  window.addEventListener("vite:preloadError", onPreloadError);
  return () => window.removeEventListener("vite:preloadError", onPreloadError);
}
