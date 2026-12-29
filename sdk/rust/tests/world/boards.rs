//! Boards for the tests, built from the rules of spec 5.5 and checked against nothing in the SDK.

use sudoku_bounty_sdk::Board;

/// A valid solved board: cell (r, c) holds `(b * (r % b) + r / b + c) % n + 1`.
pub fn solution(box_side: u8) -> Vec<u8> {
    let b = usize::from(box_side);
    let n = b * b;
    let mut cells = Vec::with_capacity(n * n);
    for r in 0..n {
        for c in 0..n {
            cells.push(((b * (r % b) + r / b + c) % n + 1) as u8);
        }
    }
    cells
}

/// Another valid board for empty givens: the digits of `solution` relabelled `v -> n + 1 - v`.
pub fn other_solution(box_side: u8) -> Vec<u8> {
    let n = u8::try_from(usize::from(box_side) * usize::from(box_side)).unwrap();
    solution(box_side).into_iter().map(|v| n + 1 - v).collect()
}

/// A third valid board: digits shifted by one, `v -> v % n + 1`.
pub fn third_solution(box_side: u8) -> Vec<u8> {
    let n = u8::try_from(usize::from(box_side) * usize::from(box_side)).unwrap();
    solution(box_side).into_iter().map(|v| v % n + 1).collect()
}

/// The solution with one cell changed to the next value, so that it breaks a rule.
pub fn broken_solution(box_side: u8) -> Vec<u8> {
    let mut cells = solution(box_side);
    let n = u8::try_from(usize::from(box_side) * usize::from(box_side)).unwrap();
    cells[0] = cells[0] % n + 1;
    cells
}

/// Givens taken from `solution`: every third cell is left empty.
pub fn givens(box_side: u8) -> Vec<u8> {
    let mut cells = solution(box_side);
    for (i, cell) in cells.iter_mut().enumerate() {
        if i % 3 == 0 {
            *cell = 0;
        }
    }
    cells
}

pub fn empty_givens(box_side: u8) -> Vec<u8> {
    let b = usize::from(box_side);
    vec![0; b * b * b * b]
}

/// A board of `box_side` made from `givens`, which the test knows to be valid.
pub fn board(box_side: u8, cells: &[u8]) -> Board {
    Board::with_box_side(box_side, cells).expect("a valid board")
}

/// The default puzzle: some givens, and `solution` solves it.
pub fn puzzle(box_side: u8) -> Board {
    board(box_side, &givens(box_side))
}

/// A puzzle without givens, which every board of `solution`, `other_solution` and
/// `third_solution` solves.
pub fn open_puzzle(box_side: u8) -> Board {
    board(box_side, &empty_givens(box_side))
}

/// `cells` followed by zeros up to 256 bytes, as a Bounty stores them.
pub fn padded(cells: &[u8]) -> [u8; 256] {
    let mut out = [0u8; 256];
    out[..cells.len()].copy_from_slice(cells);
    out
}
