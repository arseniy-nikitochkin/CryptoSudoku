#![no_std]
//! Board and solution checks shared by the program and the Rust SDK.
//!
//! This crate holds the givens check and the solution check described in
//! section 5.5 of the spec.

/// Domain prefix of the solution commitment in spec 5.5:
/// `SHA-256(COMMIT_DOMAIN || bounty address || solver address || solution bytes)`.
pub const COMMIT_DOMAIN: &[u8] = b"sudoku-bounty/commit/v1";

/// The largest board side: rows, columns and boxes per board.
const MAX_SIDE: usize = 16;

/// Why a board or a solution was rejected.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BoardError {
    /// The box side is not 2, 3 or 4, or the board does not have exactly one byte per cell.
    InvalidBoard,
    /// A given is above the board side, or a filled value repeats in a row, column or box.
    InvalidGivens,
    /// The solution does not have one byte per cell, differs from a filled given,
    /// has a value outside 1 to n, or repeats a value in a row, column or box.
    InvalidSolution,
}

/// The side of the board for a box side: 2 gives 4, 3 gives 9, 4 gives 16.
/// Any other box side gives `None`.
pub fn board_side(box_side: u8) -> Option<usize> {
    match box_side {
        2 => Some(4),
        3 => Some(9),
        4 => Some(16),
        _ => None,
    }
}

/// Row and column of the cell at `index` on a board of side `side`.
fn row_col(side: usize, index: usize) -> (usize, usize) {
    (index / side, index % side)
}

/// The box that holds the cell at `row`, `col`. Boxes are numbered row by row, like cells.
fn box_of(box_side: u8, row: usize, col: usize) -> usize {
    let b = usize::from(box_side);
    (row / b) * b + col / b
}

/// The board side, if `box_side` is supported and `cells` has exactly one byte per cell.
fn checked_board_side(box_side: u8, cells: &[u8]) -> Option<usize> {
    let side = board_side(box_side)?;
    if cells.len() == side * side {
        Some(side)
    } else {
        None
    }
}

/// Marks `value` as seen in `mask`. Returns `false` if it was seen before.
fn mark_seen(mask: &mut u32, value: u8) -> bool {
    let bit: u32 = 1 << value;
    if *mask & bit != 0 {
        return false;
    }
    *mask |= bit;
    true
}

/// One bitmask per row, column and box, with bit `v` set once value `v` is seen.
struct Seen {
    rows: [u32; MAX_SIDE],
    cols: [u32; MAX_SIDE],
    boxes: [u32; MAX_SIDE],
}

impl Seen {
    fn new() -> Self {
        Seen {
            rows: [0; MAX_SIDE],
            cols: [0; MAX_SIDE],
            boxes: [0; MAX_SIDE],
        }
    }

    /// Marks `value` in the row, column and box of the cell at `index`.
    /// Returns `false` if one of them already holds it.
    ///
    /// `side` must come from `checked_board_side` for `box_side`, `index` must be
    /// below `side * side`, and `value` must be at most `side`. Then the row, the
    /// column and the box are each below `side`, which is at most `MAX_SIDE`, and
    /// the shift in `mark_seen` is at most 16.
    fn mark(&mut self, box_side: u8, side: usize, index: usize, value: u8) -> bool {
        let (row, col) = row_col(side, index);
        let bx = box_of(box_side, row, col);
        mark_seen(&mut self.rows[row], value)
            && mark_seen(&mut self.cols[col], value)
            && mark_seen(&mut self.boxes[bx], value)
    }
}

/// Checks the givens of a new bounty (spec 5.3 `create_bounty_*`, 5.5).
///
/// `box_side` must be 2, 3 or 4 and `cells` must have exactly `box_side^4` bytes,
/// else [`BoardError::InvalidBoard`]. Every value must be from 0 to n, where 0 is an
/// empty cell, and no filled value may repeat in a row, column or box, else
/// [`BoardError::InvalidGivens`].
pub fn check_givens(box_side: u8, cells: &[u8]) -> Result<(), BoardError> {
    let side = checked_board_side(box_side, cells).ok_or(BoardError::InvalidBoard)?;
    let mut seen = Seen::new();
    for (index, &value) in cells.iter().enumerate() {
        if usize::from(value) > side {
            return Err(BoardError::InvalidGivens);
        }
        if value != 0 && !seen.mark(box_side, side, index, value) {
            return Err(BoardError::InvalidGivens);
        }
    }
    Ok(())
}

/// Checks a revealed solution against a bounty's givens (spec 5.3 `reveal`, 5.5).
///
/// `givens` is the bounty's board, validated at creation. A `box_side` other than
/// 2, 3 or 4, or `givens` without exactly n * n bytes, gives
/// [`BoardError::InvalidBoard`]. The solution must have exactly n * n bytes, equal
/// every filled given, hold only values from 1 to n, and repeat no value in a row,
/// column or box, else [`BoardError::InvalidSolution`].
pub fn check_solution(box_side: u8, givens: &[u8], solution: &[u8]) -> Result<(), BoardError> {
    let side = checked_board_side(box_side, givens).ok_or(BoardError::InvalidBoard)?;
    // `givens` has exactly n * n bytes at this point.
    if solution.len() != givens.len() {
        return Err(BoardError::InvalidSolution);
    }
    let mut seen = Seen::new();
    for (index, (&given, &value)) in givens.iter().zip(solution).enumerate() {
        if given != 0 && value != given {
            return Err(BoardError::InvalidSolution);
        }
        if value == 0 || usize::from(value) > side {
            return Err(BoardError::InvalidSolution);
        }
        // n values from 1 to n with no repeat: each row, column and box holds
        // every value exactly once.
        if !seen.mark(box_side, side, index, value) {
            return Err(BoardError::InvalidSolution);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A solved 4x4 board, row by row.
    #[rustfmt::skip]
    const SOLVED_4X4: [u8; 16] = [
        1, 2, 3, 4,
        3, 4, 1, 2,
        2, 1, 4, 3,
        4, 3, 2, 1,
    ];

    #[test]
    fn board_side_for_each_supported_box_side() {
        assert_eq!(board_side(2), Some(4));
        assert_eq!(board_side(3), Some(9));
        assert_eq!(board_side(4), Some(16));
    }

    #[test]
    fn board_side_rejects_other_box_sides() {
        assert_eq!(board_side(0), None);
        assert_eq!(board_side(1), None);
        assert_eq!(board_side(5), None);
        assert_eq!(board_side(255), None);
    }

    #[test]
    fn row_col_on_a_4x4_board() {
        assert_eq!(row_col(4, 0), (0, 0));
        assert_eq!(row_col(4, 3), (0, 3));
        assert_eq!(row_col(4, 4), (1, 0));
        assert_eq!(row_col(4, 15), (3, 3));
        assert_eq!(row_col(9, 40), (4, 4));
    }

    #[test]
    fn box_of_on_a_4x4_board() {
        assert_eq!(box_of(2, 0, 0), 0);
        assert_eq!(box_of(2, 1, 3), 1);
        assert_eq!(box_of(2, 2, 1), 2);
        assert_eq!(box_of(2, 3, 3), 3);
        assert_eq!(box_of(3, 4, 7), 5);
    }

    #[test]
    fn checked_board_side_accepts_a_full_board() {
        assert_eq!(checked_board_side(2, &SOLVED_4X4), Some(4));
        assert_eq!(checked_board_side(4, &[0; 256]), Some(16));
    }

    #[test]
    fn checked_board_side_rejects_wrong_lengths_and_box_sides() {
        assert_eq!(checked_board_side(2, &SOLVED_4X4[..15]), None);
        assert_eq!(checked_board_side(2, &[]), None);
        assert_eq!(checked_board_side(3, &SOLVED_4X4), None);
        assert_eq!(checked_board_side(1, &SOLVED_4X4[..1]), None);
    }

    #[test]
    fn mark_seen_reports_repeats() {
        let mut mask = 0;
        assert!(mark_seen(&mut mask, 3));
        assert!(mark_seen(&mut mask, 1));
        assert_eq!(mask, 0b1010);
        assert!(!mark_seen(&mut mask, 3));
        assert_eq!(mask, 0b1010);
    }
}
