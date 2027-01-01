#![allow(dead_code)]
//! Boards and the reference rules for the tests of the STARK statement (spec 15.3, 15.17).

pub const BASE: [u8; 16] = [1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1];

/// The rows, columns and boxes as cell indices: row `i`, column `i`, box `i`.
pub fn groups() -> Vec<[usize; 4]> {
    let mut out = vec![];
    for i in 0..4 {
        let (r, c) = (2 * (i / 2), 2 * (i % 2));
        out.push([4 * i, 4 * i + 1, 4 * i + 2, 4 * i + 3]);
        out.push([i, i + 4, i + 8, i + 12]);
        out.push([
            4 * r + c,
            4 * r + c + 1,
            4 * (r + 1) + c,
            4 * (r + 1) + c + 1,
        ]);
    }
    out
}

/// All 288 solved 4x4 boards.
pub fn all_solutions() -> Vec<[u8; 16]> {
    let perms: Vec<[u8; 4]> = (0..256u32)
        .map(|n| std::array::from_fn(|i| (n >> (2 * i) & 3) as u8 + 1))
        .filter(|p| {
            let mut s = *p;
            s.sort_unstable();
            s == [1, 2, 3, 4]
        })
        .collect();
    let mut out = vec![];
    for a in &perms {
        for b in &perms {
            for c in &perms {
                for d in &perms {
                    let g: Vec<u8> = [a, b, c, d]
                        .iter()
                        .flat_map(|r| r.iter().copied())
                        .collect();
                    let g: [u8; 16] = g.try_into().unwrap();
                    if sudoku_core::check_solution(2, &[0; 16], &g).is_ok() {
                        out.push(g);
                    }
                }
            }
        }
    }
    out
}

pub fn wallet(n: u8) -> [u8; 32] {
    std::array::from_fn(|i| n.wrapping_mul(29).wrapping_add((i as u8).wrapping_mul(13)))
}

pub fn givens_of(solution: &[u8; 16], mask: u16) -> [u8; 16] {
    std::array::from_fn(|i| if mask >> i & 1 == 1 { solution[i] } else { 0 })
}
