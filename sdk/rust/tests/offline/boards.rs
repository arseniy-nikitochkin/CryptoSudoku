//! `Board`: parsing, the formats, the checks.

use std::str::FromStr;

use sudoku_bounty_sdk::*;

use crate::world::{board, broken_solution, empty_givens, givens, solution};

fn reason(e: &Error) -> BoardError {
    match e {
        Error::InvalidBoard { reason, .. } => *reason,
        other => panic!("expected InvalidBoard, got {other:?}"),
    }
}

fn digits(cells: &[u8]) -> String {
    cells
        .iter()
        .map(|c| if *c == 0 { '.' } else { char::from(b'0' + *c) })
        .collect()
}

#[test]
fn compact_text_gives_the_cells_and_the_size() {
    let b = Board::parse("1200340021430321").unwrap();
    assert_eq!(b.box_side(), 2);
    assert_eq!(b.side(), 4);
    assert_eq!(
        b.cells(),
        &[1, 2, 0, 0, 3, 4, 0, 0, 2, 1, 4, 3, 0, 3, 2, 1][..]
    );
    // `.` and `0` both mean empty.
    assert_eq!(Board::parse("12..34..21430321").unwrap(), b);
    let nine = Board::parse(&digits(&givens(3))).unwrap();
    assert_eq!((nine.box_side(), nine.side()), (3, 9));
    assert_eq!(nine.cells(), &givens(3)[..]);
}

#[test]
fn the_size_is_inferred_from_the_number_of_cells() {
    for (n, box_side) in [(16usize, 2u8), (81, 3), (256, 4)] {
        let b = Board::parse(&".".repeat(n)).unwrap();
        assert_eq!(b.box_side(), box_side);
        assert_eq!(b.cells().len(), n);
    }
    for n in [0usize, 1, 15, 17, 80, 82, 255, 257, 1_000] {
        let e = Board::parse(&".".repeat(n)).expect_err(&format!("{n} cells"));
        assert_eq!(reason(&e), BoardError::InvalidBoard, "{n} cells");
    }
}

#[test]
fn sixteen_by_sixteen_uses_letters_a_to_g_for_ten_to_sixteen() {
    let mut cells = vec![0u8; 256];
    for (i, v) in (10..=16u8).enumerate() {
        cells[i] = v;
    }
    let text: String = cells
        .iter()
        .map(|c| match *c {
            0 => '.',
            1..=9 => char::from(b'0' + c),
            v => char::from(b'A' + v - 10),
        })
        .collect();
    let b = Board::parse(&text).unwrap();
    assert_eq!(b.cells(), &cells[..]);
    // The same board as numbers.
    let tokens = cells
        .iter()
        .map(u8::to_string)
        .collect::<Vec<_>>()
        .join(",");
    assert_eq!(Board::parse(&tokens).unwrap(), b);
}

#[test]
fn numbers_may_be_separated_by_commas_semicolons_or_spaces() {
    let cells = givens(2);
    let nums: Vec<String> = cells.iter().map(u8::to_string).collect();
    let expected = board(2, &cells);
    for sep in [",", ";", " ", ", ", " ; "] {
        assert_eq!(Board::parse(&nums.join(sep)).unwrap(), expected, "{sep:?}");
    }
    // Two-digit values on 16x16 are one cell each.
    let sixteen: Vec<String> = solution(4).iter().map(u8::to_string).collect();
    let b = Board::parse(&sixteen.join(" ")).unwrap();
    assert_eq!(b.cells(), &solution(4)[..]);
}

#[test]
fn drawing_characters_quotes_and_brackets_are_ignored() {
    let expected = board(2, &givens(2));
    let compact = digits(&givens(2));
    let grid = format!(
        "{} {} | {} {}\n{} {} | {} {}\n- - + - -\n{} {} | {} {}\n{} {} | {} {}",
        // rows of the board, drawn with a bar after the second cell
        compact.chars().next().unwrap(),
        compact.chars().nth(1).unwrap(),
        compact.chars().nth(2).unwrap(),
        compact.chars().nth(3).unwrap(),
        compact.chars().nth(4).unwrap(),
        compact.chars().nth(5).unwrap(),
        compact.chars().nth(6).unwrap(),
        compact.chars().nth(7).unwrap(),
        compact.chars().nth(8).unwrap(),
        compact.chars().nth(9).unwrap(),
        compact.chars().nth(10).unwrap(),
        compact.chars().nth(11).unwrap(),
        compact.chars().nth(12).unwrap(),
        compact.chars().nth(13).unwrap(),
        compact.chars().nth(14).unwrap(),
        compact.chars().nth(15).unwrap(),
    );
    assert_eq!(Board::parse(&grid).unwrap(), expected);
    for wrapped in [
        format!("\"{compact}\""),
        format!("'{compact}'"),
        format!("[{compact}]"),
        format!("({compact})"),
        format!("{{{compact}}}"),
        format!("=={compact}=="),
        format!("  {compact}\n"),
    ] {
        assert_eq!(Board::parse(&wrapped).unwrap(), expected, "{wrapped:?}");
    }
}

#[test]
fn text_that_is_not_a_board_is_refused() {
    for text in [
        "",
        "   ",
        "hello",
        "x".repeat(16).as_str(),
        "1200340021430321z",
        "12003400214303Z1",
        "1234567890123456",
    ] {
        let r = Board::parse(text);
        assert!(
            matches!(r, Err(Error::InvalidBoard { .. })),
            "{text:?}: {r:?}"
        );
    }
    // A value above the side of the board the size implies.
    for text in ["5000000000000000", "0000000000000009"] {
        let r = Board::parse(text);
        assert!(
            matches!(r, Err(Error::InvalidBoard { .. })),
            "{text:?}: {r:?}"
        );
    }
    let mut cells: Vec<String> = vec!["0".to_string(); 81];
    cells[40] = "10".into();
    assert!(matches!(
        Board::parse(&cells.join(",")),
        Err(Error::InvalidBoard { .. })
    ));
    cells[40] = "300".into();
    assert!(matches!(
        Board::parse(&cells.join(",")),
        Err(Error::InvalidBoard { .. })
    ));
}

#[test]
fn parse_checks_only_the_range_and_check_givens_checks_the_rules() {
    // A row with two 1s: a board as text, not valid givens.
    let b = Board::parse("1100000000000000").unwrap();
    let e = b.check_givens().expect_err("a repeat");
    assert_eq!(reason(&e), BoardError::InvalidGivens);
    assert!(Board::parse("1200340021430321")
        .unwrap()
        .check_givens()
        .is_ok());
    // A solution can be read as well.
    let s = Board::parse(&digits(&solution(2))).unwrap();
    assert!(s.check_givens().is_ok());
}

#[test]
fn from_str_is_parse() {
    let text = digits(&givens(3));
    assert_eq!(
        Board::from_str(&text).unwrap(),
        Board::parse(&text).unwrap()
    );
    let b: Board = text.parse().unwrap();
    assert_eq!(b.box_side(), 3);
    assert!(matches!(
        "nope".parse::<Board>(),
        Err(Error::InvalidBoard { .. })
    ));
}

#[test]
fn from_cells_checks_the_rules_of_givens() {
    for box_side in [2u8, 3, 4] {
        let cells = givens(box_side);
        let b = Board::from_cells(&cells).unwrap();
        assert_eq!(b.box_side(), box_side);
        assert_eq!(b.cells(), &cells[..]);
        assert_eq!(Board::with_box_side(box_side, &cells).unwrap(), b);
        // Without givens, a full solution, and one cell above the side.
        assert!(Board::from_cells(&empty_givens(box_side)).is_ok());
        assert!(Board::from_cells(&solution(box_side)).is_ok());
        let n = box_side * box_side;
        let mut high = empty_givens(box_side);
        high[3] = n + 1;
        assert_eq!(
            reason(&Board::from_cells(&high).unwrap_err()),
            BoardError::InvalidGivens
        );
        // The same value twice in a row, in a column, in a box.
        let side = usize::from(n);
        for (what, other) in [("row", 1), ("column", side), ("box", side + 1)] {
            let mut dup = empty_givens(box_side);
            dup[0] = 1;
            dup[other] = 1;
            let e = Board::from_cells(&dup).expect_err(what);
            assert_eq!(
                reason(&e),
                BoardError::InvalidGivens,
                "{what} on {box_side}"
            );
        }
    }
    for n in [0usize, 15, 17, 80, 82, 255, 257] {
        let e = Board::from_cells(&vec![0; n]).expect_err(&format!("{n} cells"));
        assert_eq!(reason(&e), BoardError::InvalidBoard, "{n} cells");
    }
}

#[test]
fn with_box_side_needs_a_box_side_that_fits_the_cells() {
    for (box_side, n) in [
        (0u8, 16usize),
        (1, 1),
        (2, 81),
        (2, 256),
        (3, 16),
        (3, 256),
        (4, 16),
        (4, 81),
        (5, 625),
        (255, 16),
    ] {
        let e = Board::with_box_side(box_side, &vec![0; n]).expect_err(&format!("{box_side}, {n}"));
        assert_eq!(reason(&e), BoardError::InvalidBoard, "{box_side}, {n}");
    }
}

#[test]
fn display_reads_back_in_both_formats() {
    for box_side in [2u8, 3, 4] {
        for cells in [givens(box_side), solution(box_side), empty_givens(box_side)] {
            let b = board(box_side, &cells);
            let one_line = format!("{b}");
            assert!(!one_line.contains('\n'), "one line: {one_line:?}");
            assert_eq!(
                one_line.chars().count(),
                cells.len(),
                "one character per cell"
            );
            assert_eq!(
                Board::parse(&one_line).unwrap(),
                b,
                "{box_side}: {one_line}"
            );
            let grid = format!("{b:#}");
            assert!(
                grid.lines().count() >= b.side(),
                "a line per row at least: {grid}"
            );
            assert_eq!(Board::parse(&grid).unwrap(), b, "{box_side}: {grid}");
        }
    }
}

#[test]
fn check_solution_accepts_the_solution_and_refuses_each_single_change() {
    for box_side in [2u8, 3] {
        let b = board(box_side, &givens(box_side));
        let good = solution(box_side);
        assert!(b.check_solution(&good).is_ok());
        let n = box_side * box_side;
        for i in 0..good.len() {
            for v in 0..=n + 1 {
                if v == good[i] {
                    continue;
                }
                let mut s = good.clone();
                s[i] = v;
                let e = b
                    .check_solution(&s)
                    .expect_err(&format!("cell {i} set to {v}"));
                assert_eq!(
                    reason(&e),
                    BoardError::InvalidSolution,
                    "cell {i} set to {v}"
                );
            }
        }
    }
    // On 16x16, one change per cell.
    let b = board(4, &givens(4));
    let good = solution(4);
    for i in 0..good.len() {
        let mut s = good.clone();
        s[i] = good[i] % 16 + 1;
        assert!(b.check_solution(&s).is_err(), "cell {i}");
    }
}

#[test]
fn check_solution_needs_one_value_per_cell_and_the_givens() {
    let b = board(2, &givens(2));
    let good = solution(2);
    assert_eq!(
        reason(&b.check_solution(&good[..15]).unwrap_err()),
        BoardError::InvalidSolution
    );
    assert_eq!(
        reason(
            &b.check_solution(&[good.clone(), vec![1]].concat())
                .unwrap_err()
        ),
        BoardError::InvalidSolution
    );
    assert_eq!(
        reason(&b.check_solution(&[]).unwrap_err()),
        BoardError::InvalidSolution
    );
    assert_eq!(
        reason(&b.check_solution(&broken_solution(2)).unwrap_err()),
        BoardError::InvalidSolution
    );
    assert_eq!(
        reason(&b.check_solution(&[0; 16]).unwrap_err()),
        BoardError::InvalidSolution
    );
    // Another valid board that breaks a given.
    let n = 4u8;
    let relabelled: Vec<u8> = good.iter().map(|v| n + 1 - v).collect();
    assert!(board(2, &empty_givens(2))
        .check_solution(&relabelled)
        .is_ok());
    assert_eq!(
        reason(&b.check_solution(&relabelled).unwrap_err()),
        BoardError::InvalidSolution
    );
}

#[test]
fn a_board_is_a_plain_value() {
    let b = board(2, &givens(2));
    let c = b.clone();
    assert_eq!(b, c);
    assert_ne!(b, board(2, &empty_givens(2)));
    assert!(format!("{b:?}").contains("Board"));
}
