/**
 * Whether `other` counts as the same board as `own` for the warning of spec 8
 * (a solution revealed on `own` is made public on `other`). They have one box
 * side and one size, and the filled cells of one are all filled the same way
 * in the other. A solution of the fuller board solves both. An empty cell is 0.
 *
 * Not symmetric: when `own` has no filled cell, only another empty board
 * counts, since its solution says little about a fuller board. When `own` has
 * filled cells, an empty `other` counts, because `own`'s solution solves it.
 */
export function sameBoard(
  own: { readonly boxSide: number; readonly cells: ArrayLike<number> },
  other: { readonly boxSide: number; readonly cells: ArrayLike<number> },
): boolean {
  if (own.boxSide !== other.boxSide || own.cells.length !== other.cells.length) return false;
  let ownInOther = true;
  let otherInOwn = true;
  let ownFilled = false;
  let otherFilled = false;
  for (let i = 0; i < own.cells.length; i++) {
    const x = own.cells[i] as number;
    const y = other.cells[i] as number;
    if (x !== 0) ownFilled = true;
    if (y !== 0) otherFilled = true;
    if (x !== 0 && x !== y) ownInOther = false;
    if (y !== 0 && y !== x) otherInOwn = false;
    // Neither can contain the other any more: the rest of the cells cannot change that.
    if (!ownInOther && !otherInOwn) return false;
  }
  if (!ownFilled) return !otherFilled;
  return ownInOther || otherInOwn;
}
