/**
 * Marks that this page holds a solution, or the record of a create, in its
 * memory only. A reload would lose it: a missed reveal, or a second deposit
 * (spec 8 "After a deploy"). The mark stays until the page is left. It is a
 * plain module with no imports, so that the shell can read it without loading
 * the chain chunks; the chain code sets it.
 */

let held = false;

/** Records that something is now kept in this page's memory only. */
export function markMemoryHeld(): void {
  held = true;
}

/** True once anything was kept in this page's memory only. */
export function memoryHeld(): boolean {
  return held;
}
