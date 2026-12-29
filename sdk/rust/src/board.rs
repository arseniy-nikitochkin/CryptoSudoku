//! Boards. The checks are those of `sudoku-core`, which the program runs as well.

use std::fmt;
use std::str::FromStr;

use sudoku_core::BoardError;

use crate::error::{Error, Result};

fn invalid(reason: BoardError, message: impl Into<String>) -> Error {
    Error::InvalidBoard {
        reason,
        message: message.into(),
    }
}

/// The box side of a board with `count` cells.
fn box_side_of(count: usize) -> Option<u8> {
    match count {
        16 => Some(2),
        81 => Some(3),
        256 => Some(4),
        _ => None,
    }
}

/// The value of a cell symbol: `.` or `0` is empty, `1` to `9`, `A` to `G` for 10 to 16.
fn symbol_value(ch: char) -> Option<u8> {
    match ch {
        '.' | '0' => Some(0),
        '1'..='9' => u8::try_from(u32::from(ch) - u32::from('0')).ok(),
        'a'..='g' | 'A'..='G' => u8::try_from(u32::from(ch.to_ascii_uppercase()) - 55).ok(),
        _ => None,
    }
}

/// The value of a token of a separated board: a number, `.` or a letter.
fn token_value(token: &str) -> Option<u8> {
    let mut chars = token.chars();
    match (chars.next(), chars.next(), chars.next()) {
        (Some(only), None, _) => symbol_value(only),
        (Some(a), Some(b), None) if a.is_ascii_digit() && b.is_ascii_digit() => token.parse().ok(),
        _ => None,
    }
}

fn symbol_of(value: u8) -> char {
    match value {
        0 => '.',
        1..=9 => char::from(b'0' + value),
        10..=16 => char::from(55 + value),
        _ => '?',
    }
}

/// A sudoku's givens: cells row by row, 0 for an empty one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Board {
    box_side: u8,
    cells: Vec<u8>,
}

impl Board {
    /// Reads a board from text and infers its size from the number of cells: 16, 81 or 256.
    ///
    /// Accepted: one character per cell (`.` or `0` for an empty one, `1` to `9`, and `A` to `G`
    /// for 10 to 16), or numbers separated by commas, semicolons or spaces. The characters
    /// `|`, `+`, `-`, `=`, brackets and quotes are ignored. Only the range of the values is
    /// checked, so that a solution can be read as well; [`check_givens`](Self::check_givens)
    /// checks the rest.
    ///
    /// # Errors
    ///
    /// [`Error::InvalidBoard`] when the text is not a board.
    pub fn parse(text: &str) -> Result<Self> {
        let stripped: String = text
            .chars()
            .map(|c| if "|+-=[](){}\"'`".contains(c) { ' ' } else { c })
            .collect();
        let tokens: Vec<&str> = stripped
            .split(|c: char| c.is_whitespace() || c == ',' || c == ';')
            .filter(|t| !t.is_empty())
            .collect();
        let token_mode = stripped.contains([',', ';'])
            || tokens
                .iter()
                .any(|t| t.len() == 2 && t.bytes().all(|b| b.is_ascii_digit()));
        let mut cells = Vec::new();
        let mut push = |value: Option<u8>, what: &str| {
            let index = cells.len();
            let value = value.ok_or_else(|| {
                invalid(
                    BoardError::InvalidBoard,
                    format!("{what} at cell {index} is not a cell value."),
                )
            })?;
            cells.push(value);
            Ok::<(), Error>(())
        };
        if token_mode {
            for token in tokens {
                push(token_value(token), &format!("\"{token}\""))?;
            }
        } else {
            for ch in stripped.chars().filter(|c| !c.is_whitespace()) {
                push(symbol_value(ch), &format!("\"{ch}\""))?;
            }
        }
        let Some(box_side) = box_side_of(cells.len()) else {
            return Err(invalid(
                BoardError::InvalidBoard,
                format!("A board has 16, 81 or 256 cells, got {}.", cells.len()),
            ));
        };
        let side = usize::from(box_side).pow(2);
        if let Some(index) = cells.iter().position(|v| usize::from(*v) > side) {
            return Err(invalid(
                BoardError::InvalidGivens,
                format!("Cell {index} holds a value above {side}."),
            ));
        }
        Ok(Self { box_side, cells })
    }

    /// The givens in `cells`, whose number gives the size.
    ///
    /// # Errors
    ///
    /// [`Error::InvalidBoard`] when there are not 16, 81 or 256 cells, or when they break the
    /// rules for givens: a value above the side, or one that repeats in a row, column or box.
    pub fn from_cells(cells: &[u8]) -> Result<Self> {
        let Some(box_side) = box_side_of(cells.len()) else {
            return Err(invalid(
                BoardError::InvalidBoard,
                format!("A board has 16, 81 or 256 cells, got {}.", cells.len()),
            ));
        };
        Self::with_box_side(box_side, cells)
    }

    /// The givens in `cells` for a box side of 2, 3 or 4.
    ///
    /// # Errors
    ///
    /// As [`from_cells`](Self::from_cells), and when the number of cells does not fit the size.
    pub fn with_box_side(box_side: u8, cells: &[u8]) -> Result<Self> {
        let board = Self {
            box_side,
            cells: cells.to_vec(),
        };
        board.check_givens()?;
        Ok(board)
    }

    /// The side of a box: 2, 3 or 4.
    pub fn box_side(&self) -> u8 {
        self.box_side
    }

    /// The side of the board: 4, 9 or 16.
    pub fn side(&self) -> usize {
        sudoku_core::board_side(self.box_side).unwrap_or(0)
    }

    /// The cells, row by row.
    pub fn cells(&self) -> &[u8] {
        &self.cells
    }

    /// Checks the cells as givens.
    ///
    /// # Errors
    ///
    /// [`Error::InvalidBoard`].
    pub fn check_givens(&self) -> Result<()> {
        sudoku_core::check_givens(self.box_side, &self.cells).map_err(|reason| {
            let message = match reason {
                BoardError::InvalidBoard => format!(
                    "A board of box side {} has {} cells, got {}.",
                    self.box_side,
                    usize::from(self.box_side).pow(4),
                    self.cells.len()
                ),
                _ => "A given is above the board side, or a value repeats in a row, column or box."
                    .to_owned(),
            };
            invalid(reason, message)
        })
    }

    /// Checks a solution against these givens.
    ///
    /// # Errors
    ///
    /// [`Error::InvalidBoard`].
    pub fn check_solution(&self, solution: &[u8]) -> Result<()> {
        sudoku_core::check_solution(self.box_side, &self.cells, solution).map_err(|reason| {
            invalid(
                reason,
                "The solution does not solve this board: it needs every cell, from 1 to the side, \
                 matching the givens, with no repeat in a row, column or box.",
            )
        })
    }

    /// A board read from an account the program wrote, whose givens it checked at creation.
    pub(crate) fn trusted(box_side: u8, cells: &[u8]) -> Self {
        Self {
            box_side,
            cells: cells.to_vec(),
        }
    }
}

impl FromStr for Board {
    type Err = Error;

    fn from_str(text: &str) -> Result<Self> {
        Self::parse(text)
    }
}

/// `{}` writes one character per cell on one line, `{:#}` a grid with a line per row. `parse`
/// reads both back.
impl fmt::Display for Board {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if !f.alternate() {
            return self
                .cells
                .iter()
                .try_for_each(|v| write!(f, "{}", symbol_of(*v)));
        }
        let (side, b) = (self.side().max(1), usize::from(self.box_side));
        for (row, line) in self.cells.chunks(side).enumerate() {
            if row > 0 {
                f.write_str("\n")?;
                if row % b == 0 {
                    let segment = "-".repeat(b * 2 - 1);
                    let parts = vec![segment.as_str(); b];
                    writeln!(f, "{}", parts.join("-+-"))?;
                }
            }
            let boxes: Vec<String> = line
                .chunks(b)
                .map(|part| {
                    part.iter()
                        .map(|v| symbol_of(*v).to_string())
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .collect();
            f.write_str(&boxes.join(" | "))?;
        }
        Ok(())
    }
}
