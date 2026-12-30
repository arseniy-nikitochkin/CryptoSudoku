/**
 * Counts the actions the user started that have not finished, on either
 * network. `useChainAction` brackets each run with `beginAction`, and the
 * count follows the run's promise, not the screen that started it: an action
 * goes on after a page change inside the app, and a reload would stop its
 * resends (spec 8 "After a deploy").
 */

let running = 0;

/** Marks an action as running; the returned function ends it, once. */
export function beginAction(): () => void {
  running += 1;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    running -= 1;
  };
}

/** True while an action the user started is running. */
export function actionRunning(): boolean {
  return running > 0;
}
