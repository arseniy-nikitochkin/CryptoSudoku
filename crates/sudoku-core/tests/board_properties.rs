//! Property tests for `sudoku-core`, written from spec 5.3 and 5.5.
//! Boards come from a seeded generator, so every failure is reproducible.

use sudoku_core::{board_side, check_givens, check_solution, BoardError, COMMIT_DOMAIN};

const BOX_SIDES: [u8; 3] = [2, 3, 4];

/// xorshift64*: small, seeded, no dependency.
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 11
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
    fn shuffle<T>(&mut self, v: &mut [T]) {
        for i in (1..v.len()).rev() {
            let j = self.below(i + 1);
            v.swap(i, j);
        }
    }
}

/// A permutation of 0..n that permutes the bands, and the lines within each band.
fn line_perm(rng: &mut Rng, b: usize) -> Vec<usize> {
    let mut bands: Vec<usize> = (0..b).collect();
    rng.shuffle(&mut bands);
    let mut out = Vec::new();
    for band in bands {
        let mut inner: Vec<usize> = (0..b).collect();
        rng.shuffle(&mut inner);
        out.extend(inner.into_iter().map(|i| band * b + i));
    }
    out
}

/// A valid solved board: base pattern, relabelled digits, permuted lines.
fn solved(box_side: u8, seed: u64) -> Vec<u8> {
    let b = usize::from(box_side);
    let n = b * b;
    let mut rng = Rng::new(seed);
    let mut digits: Vec<u8> = (1..=n as u8).collect();
    rng.shuffle(&mut digits);
    let rows = line_perm(&mut rng, b);
    let cols = line_perm(&mut rng, b);
    let mut cells = Vec::with_capacity(n * n);
    for &r in &rows {
        for &c in &cols {
            cells.push(digits[(b * (r % b) + r / b + c) % n]);
        }
    }
    cells
}

fn n_of(box_side: u8) -> usize {
    board_side(box_side).unwrap()
}

fn subset(rng: &mut Rng, board: &[u8]) -> Vec<u8> {
    let keep = rng.below(101);
    board
        .iter()
        .map(|&v| if rng.below(100) < keep { v } else { 0 })
        .collect()
}

#[test]
fn commit_domain_matches_spec() {
    assert_eq!(COMMIT_DOMAIN, b"sudoku-bounty/commit/v1");
}

#[test]
fn board_side_values() {
    assert_eq!(board_side(2), Some(4));
    assert_eq!(board_side(3), Some(9));
    assert_eq!(board_side(4), Some(16));
    for b in [0u8, 1, 5, 6, 255] {
        assert_eq!(board_side(b), None);
    }
}

#[test]
fn generator_produces_distinct_valid_boards() {
    // Guards the generator itself: different seeds give different boards.
    for &b in &BOX_SIDES {
        assert_ne!(solved(b, 1), solved(b, 2));
    }
}

#[test]
fn solved_boards_pass_with_no_some_and_all_givens() {
    for &b in &BOX_SIDES {
        let n2 = n_of(b) * n_of(b);
        for seed in 0..50 {
            let board = solved(b, seed);
            let mut rng = Rng::new(seed + 1000);
            assert_eq!(check_solution(b, &vec![0; n2], &board), Ok(()));
            assert_eq!(check_solution(b, &board, &board), Ok(()));
            for _ in 0..5 {
                let g = subset(&mut rng, &board);
                assert_eq!(check_solution(b, &g, &board), Ok(()));
            }
        }
    }
}

#[test]
fn solved_boards_and_subsets_pass_as_givens() {
    for &b in &BOX_SIDES {
        let n2 = n_of(b) * n_of(b);
        assert_eq!(check_givens(b, &vec![0; n2]), Ok(()));
        for seed in 0..50 {
            let board = solved(b, seed);
            assert_eq!(check_givens(b, &board), Ok(()));
            let mut rng = Rng::new(seed + 2000);
            for _ in 0..10 {
                assert_eq!(check_givens(b, &subset(&mut rng, &board)), Ok(()));
            }
        }
    }
}

fn single_change_fails(b: u8, board: &[u8], index: usize, value: u8) {
    let mut s = board.to_vec();
    s[index] = value;
    let zeros = vec![0; board.len()];
    assert_eq!(
        check_solution(b, &zeros, &s),
        Err(BoardError::InvalidSolution),
        "box {b} cell {index} value {value}"
    );
}

#[test]
fn any_single_cell_change_fails_exhaustive_4_and_9() {
    for &b in &[2u8, 3] {
        for seed in 0..3 {
            let board = solved(b, seed);
            for index in 0..board.len() {
                for value in 0..=255u8 {
                    if value != board[index] {
                        single_change_fails(b, &board, index, value);
                    }
                }
            }
        }
    }
}

#[test]
fn any_single_cell_change_fails_sampled_16() {
    let mut rng = Rng::new(77);
    for seed in 0..20 {
        let board = solved(4, seed);
        // Every cell with every in-range value, plus sampled out-of-range ones.
        for index in 0..board.len() {
            for value in 0..=17u8 {
                if value != board[index] {
                    single_change_fails(4, &board, index, value);
                }
            }
            let v = rng.below(256) as u8;
            if v != board[index] {
                single_change_fails(4, &board, index, v);
            }
        }
    }
}

#[test]
fn solution_disagreeing_with_a_filled_given_fails() {
    for &b in &BOX_SIDES {
        let n = n_of(b);
        for seed in 0..10 {
            let board = solved(b, seed);
            for index in 0..board.len() {
                // The given differs from the solution at one cell; the rest agree.
                let mut givens = vec![0; board.len()];
                givens[index] = if usize::from(board[index]) == n {
                    1
                } else {
                    board[index] + 1
                };
                assert_eq!(
                    check_solution(b, &givens, &board),
                    Err(BoardError::InvalidSolution)
                );
            }
        }
    }
}

#[test]
fn givens_with_repeat_in_row_only() {
    for &b in &BOX_SIDES {
        let n = n_of(b);
        let mut cells = vec![0; n * n];
        cells[0] = 1;
        cells[usize::from(b)] = 1; // same row, next box
        assert_eq!(check_givens(b, &cells), Err(BoardError::InvalidGivens));
    }
}

#[test]
fn givens_with_repeat_in_column_only() {
    for &b in &BOX_SIDES {
        let n = n_of(b);
        let mut cells = vec![0; n * n];
        cells[0] = 1;
        cells[usize::from(b) * n] = 1; // same column, next box
        assert_eq!(check_givens(b, &cells), Err(BoardError::InvalidGivens));
    }
}

#[test]
fn givens_with_repeat_in_box_only() {
    for &b in &BOX_SIDES {
        let n = n_of(b);
        let mut cells = vec![0; n * n];
        cells[0] = 1;
        cells[n + 1] = 1; // different row and column, same box
        assert_eq!(check_givens(b, &cells), Err(BoardError::InvalidGivens));
    }
}

#[test]
fn givens_with_same_value_in_unrelated_cells_pass() {
    for &b in &BOX_SIDES {
        let n = n_of(b);
        let bb = usize::from(b);
        let mut cells = vec![0; n * n];
        cells[0] = 1;
        cells[bb * n + bb] = 1; // other row, column and box
        assert_eq!(check_givens(b, &cells), Ok(()));
    }
}

#[test]
fn givens_with_out_of_range_value_fail() {
    for &b in &BOX_SIDES {
        let n = n_of(b);
        for bad in [n as u8 + 1, n as u8 + 2, 100, 255] {
            for index in [0, n * n / 2, n * n - 1] {
                let mut cells = vec![0; n * n];
                cells[index] = bad;
                assert_eq!(check_givens(b, &cells), Err(BoardError::InvalidGivens));
            }
        }
        // The value n itself is allowed.
        let mut cells = vec![0; n * n];
        cells[0] = n as u8;
        assert_eq!(check_givens(b, &cells), Ok(()));
    }
}

#[test]
fn givens_wrong_lengths_are_invalid_board() {
    for &b in &BOX_SIDES {
        let len = n_of(b) * n_of(b);
        assert_eq!(
            check_givens(b, &vec![0; len - 1]),
            Err(BoardError::InvalidBoard)
        );
        assert_eq!(check_givens(b, &vec![0; len]), Ok(()));
        assert_eq!(
            check_givens(b, &vec![0; len + 1]),
            Err(BoardError::InvalidBoard)
        );
        assert_eq!(check_givens(b, &[]), Err(BoardError::InvalidBoard));
        // A length that fits another size is still wrong for this one.
        for &o in &BOX_SIDES {
            if o != b {
                let other = n_of(o) * n_of(o);
                assert_eq!(
                    check_givens(b, &vec![0; other]),
                    Err(BoardError::InvalidBoard)
                );
            }
        }
    }
}

#[test]
fn unsupported_box_sides_are_invalid_board() {
    for b in [0u8, 1, 5, 6, 255] {
        for len in [0usize, 1, 16, 81, 256] {
            assert_eq!(
                check_givens(b, &vec![0; len]),
                Err(BoardError::InvalidBoard)
            );
            assert_eq!(
                check_solution(b, &vec![0; len], &vec![1; len]),
                Err(BoardError::InvalidBoard)
            );
        }
    }
}

#[test]
fn solution_givens_wrong_length_is_invalid_board() {
    for &b in &BOX_SIDES {
        let len = n_of(b) * n_of(b);
        let board = solved(b, 5);
        for glen in [0, len - 1, len + 1] {
            assert_eq!(
                check_solution(b, &vec![0; glen], &board),
                Err(BoardError::InvalidBoard)
            );
        }
    }
}

#[test]
fn solution_wrong_length_is_invalid_solution() {
    for &b in &BOX_SIDES {
        let len = n_of(b) * n_of(b);
        let board = solved(b, 5);
        let zeros = vec![0; len];
        assert_eq!(
            check_solution(b, &zeros, &board[..len - 1]),
            Err(BoardError::InvalidSolution)
        );
        assert_eq!(
            check_solution(b, &zeros, &[]),
            Err(BoardError::InvalidSolution)
        );
        let mut long = board.clone();
        long.push(board[0]);
        assert_eq!(
            check_solution(b, &zeros, &long),
            Err(BoardError::InvalidSolution)
        );
        assert_eq!(check_solution(b, &zeros, &board), Ok(()));
    }
}

#[test]
fn all_equal_solution_fails() {
    // Start from a valid board and overwrite one cell with a value that
    // collides only along one axis is hard in general; the exhaustive
    // single-change tests cover each axis. Here: an all-ones board repeats everywhere.
    for &b in &BOX_SIDES {
        let len = n_of(b) * n_of(b);
        assert_eq!(
            check_solution(b, &vec![0; len], &vec![1; len]),
            Err(BoardError::InvalidSolution)
        );
    }
}

#[test]
fn solution_with_swapped_cells_in_a_row_fails() {
    // Swapping two cells of one row keeps the row valid but breaks columns.
    for &b in &BOX_SIDES {
        let n = n_of(b);
        let mut s = solved(b, 9);
        s.swap(0, n - 1);
        assert_eq!(
            check_solution(b, &vec![0; n * n], &s),
            Err(BoardError::InvalidSolution)
        );
    }
}

#[test]
fn no_input_panics() {
    let mut rng = Rng::new(12345);
    for _ in 0..300_000 {
        let b = match rng.below(8) {
            0 => 0,
            1 => 1,
            2 => 5,
            3 => 255,
            4 => 2,
            5 => 3,
            6 => 4,
            _ => rng.below(256) as u8,
        };
        let side = board_side(b).unwrap_or(9);
        let want = side * side;
        let len = |rng: &mut Rng| match rng.below(4) {
            0 => want,
            1 => want.wrapping_sub(1),
            2 => want + 1,
            _ => rng.below(300),
        };
        let gl = len(&mut rng);
        let sl = len(&mut rng);
        let bytes = |rng: &mut Rng, l: usize| -> Vec<u8> {
            (0..l)
                .map(|_| match rng.below(4) {
                    0 => rng.below(256) as u8,
                    _ => rng.below(side + 2) as u8,
                })
                .collect()
        };
        let g = bytes(&mut rng, gl.min(400));
        let s = bytes(&mut rng, sl.min(400));
        let r1 = check_givens(b, &g);
        let r2 = check_solution(b, &g, &s);
        if board_side(b).is_none() {
            assert_eq!(r1, Err(BoardError::InvalidBoard));
            assert_eq!(r2, Err(BoardError::InvalidBoard));
        }
        if r2.is_ok() {
            // An accepted solution is also a valid set of givens.
            assert_eq!(check_givens(b, &s), Ok(()));
        }
    }
}

// ---------------------------------------------------------------------------
// Single-axis errors: each construction breaks exactly one of rows, columns
// and boxes, so removing any one of the three checks makes one of them pass.
// ---------------------------------------------------------------------------

/// Whether every group of the given axis holds each of 1..=n exactly once.
/// Written independently of the crate: 0 = rows, 1 = columns, 2 = boxes.
fn axis_ok(b: u8, board: &[u8], axis: u8) -> bool {
    let b = usize::from(b);
    let n = b * b;
    (0..n).all(|g| {
        let mut seen = vec![false; n + 1];
        (0..n).all(|k| {
            let (r, c) = match axis {
                0 => (g, k),
                1 => (k, g),
                _ => ((g / b) * b + k / b, (g % b) * b + k % b),
            };
            let v = usize::from(board[r * n + c]);
            let fresh = (1..=n).contains(&v) && !seen[v];
            if (1..=n).contains(&v) {
                seen[v] = true;
            }
            fresh
        })
    })
}

fn axes(b: u8, board: &[u8]) -> (bool, bool, bool) {
    (
        axis_ok(b, board, 0),
        axis_ok(b, board, 1),
        axis_ok(b, board, 2),
    )
}

fn no_givens(b: u8) -> Vec<u8> {
    vec![0; n_of(b) * n_of(b)]
}

#[test]
fn swap_within_a_column_and_box_breaks_only_the_rows() {
    for &b in &BOX_SIDES {
        let n = n_of(b);
        for seed in 0..20 {
            let mut board = solved(b, seed);
            assert_eq!(axes(b, &board), (true, true, true));
            board.swap(0, n); // (0,0) with (1,0): same column, same box
            assert_eq!(axes(b, &board), (false, true, true), "box side {b}");
            assert_eq!(
                check_solution(b, &no_givens(b), &board),
                Err(BoardError::InvalidSolution)
            );
        }
    }
}

#[test]
fn swap_within_a_row_and_box_breaks_only_the_columns() {
    for &b in &BOX_SIDES {
        for seed in 0..20 {
            let mut board = solved(b, seed);
            board.swap(0, 1); // (0,0) with (0,1): same row, same box
            assert_eq!(axes(b, &board), (true, false, true), "box side {b}");
            assert_eq!(
                check_solution(b, &no_givens(b), &board),
                Err(BoardError::InvalidSolution)
            );
        }
    }
}

#[test]
fn a_cyclic_latin_square_breaks_only_the_boxes() {
    for &b in &BOX_SIDES {
        let n = n_of(b);
        let board: Vec<u8> = (0..n * n)
            .map(|i| ((i / n + i % n) % n + 1) as u8)
            .collect();
        assert_eq!(axes(b, &board), (true, true, false), "box side {b}");
        assert_eq!(
            check_solution(b, &no_givens(b), &board),
            Err(BoardError::InvalidSolution)
        );
    }
}
