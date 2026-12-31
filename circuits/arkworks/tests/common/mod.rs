//! Shared helpers of the circuit tests: the constraint system as plain
//! matrices, evaluated here and not by the library, a classifier of its rows,
//! valid grids, and the oracle for "do two cells share a unit", which is
//! `sudoku-core`.
#![allow(dead_code)]

use std::{collections::BTreeSet, sync::OnceLock};

use ark_bls12_381::Fr;
use ark_ff::{Field, One, Zero};
use ark_relations::gr1cs::{
    ConstraintSynthesizer, ConstraintSystem, Matrix, OptimizationGoal, SynthesisMode,
    R1CS_PREDICATE_LABEL,
};
use ark_std::rand::{rngs::StdRng, seq::SliceRandom, Rng, SeedableRng};
use sudoku_circuit_arkworks::circuit::SudokuCircuit;

pub const BOX_SIDES: [u8; 3] = [2, 3, 4];

pub fn side(box_side: u8) -> usize {
    usize::from(box_side).pow(2)
}

pub fn cells(box_side: u8) -> usize {
    usize::from(box_side).pow(4)
}

pub fn rng(seed: u64) -> StdRng {
    StdRng::seed_from_u64(seed)
}

/// The wallet used where a test does not care: every byte different.
pub fn wallet() -> [u8; 32] {
    let mut bytes = [0; 32];
    for (i, byte) in bytes.iter_mut().enumerate() {
        *byte = 0x11 + 7 * i as u8;
    }
    bytes
}

// ---------------------------------------------------------------- oracle

/// Whether cells `a` and `b` share a row, column or box, by `sudoku-core`: on an
/// otherwise empty board, two equal givens are refused exactly then.
pub fn shares_unit(box_side: u8, a: usize, b: usize) -> bool {
    let mut board = vec![0u8; cells(box_side)];
    board[a] = 1;
    board[b] = 1;
    sudoku_core::check_givens(box_side, &board).is_err()
}

/// `shares_unit` for every pair, once per board size.
pub fn sharing(box_side: u8) -> &'static Vec<bool> {
    static TABLES: [OnceLock<Vec<bool>>; 3] = [OnceLock::new(), OnceLock::new(), OnceLock::new()];
    TABLES[usize::from(box_side) - 2].get_or_init(|| {
        let count = cells(box_side);
        let mut table = vec![false; count * count];
        for a in 0..count {
            for b in 0..count {
                if a != b {
                    table[a * count + b] = shares_unit(box_side, a, b);
                }
            }
        }
        table
    })
}

pub fn is_solution(box_side: u8, givens: &[u8], solution: &[u8]) -> bool {
    sudoku_core::check_solution(box_side, givens, solution).is_ok()
}

// ---------------------------------------------------------------- grids

/// A valid grid: the pattern grid with relabelled digits and permuted bands,
/// rows, stacks and columns.
pub fn random_grid(box_side: u8, rng: &mut StdRng) -> Vec<u8> {
    let b = usize::from(box_side);
    let n = b * b;
    let permutation = |rng: &mut StdRng| {
        // Bands, then rows inside each band: a permutation of 0..n that keeps boxes.
        let mut bands: Vec<usize> = (0..b).collect();
        bands.shuffle(rng);
        let mut order = Vec::new();
        for band in bands {
            let mut inside: Vec<usize> = (0..b).collect();
            inside.shuffle(rng);
            order.extend(inside.into_iter().map(|i| band * b + i));
        }
        order
    };
    let rows = permutation(rng);
    let columns = permutation(rng);
    let mut digits: Vec<u8> = (1..=n as u8).collect();
    digits.shuffle(rng);
    let mut grid = vec![0; n * n];
    for r in 0..n {
        for c in 0..n {
            let (pr, pc) = (rows[r], columns[c]);
            let value = (b * (pr % b) + pr / b + pc) % n;
            grid[r * n + c] = digits[value];
        }
    }
    grid
}

/// Every solved 4x4 grid, by backtracking over a checker of its own.
pub fn all_4x4_grids() -> Vec<Vec<u8>> {
    fn fits(grid: &[u8; 16], index: usize, value: u8) -> bool {
        let (row, column) = (index / 4, index % 4);
        (0..index).all(|other| {
            if grid[other] != value {
                return true;
            }
            let (r, c) = (other / 4, other % 4);
            !(r == row || c == column || (r / 2 == row / 2 && c / 2 == column / 2))
        })
    }
    fn go(grid: &mut [u8; 16], index: usize, found: &mut Vec<Vec<u8>>) {
        if index == 16 {
            found.push(grid.to_vec());
            return;
        }
        for value in 1..=4 {
            if fits(grid, index, value) {
                grid[index] = value;
                go(grid, index + 1, found);
                grid[index] = 0;
            }
        }
    }
    let mut found = Vec::new();
    go(&mut [0; 16], 0, &mut found);
    found
}

/// A random valid grid in which the cells of `fixed` hold the given values, by
/// backtracking on the most constrained cell. `None` if none is found within
/// `limit` steps.
pub fn solve_with(
    box_side: u8,
    fixed: &[(usize, u8)],
    rng: &mut StdRng,
    limit: usize,
) -> Option<Vec<u8>> {
    let b = usize::from(box_side);
    let n = b * b;
    let count = n * n;
    let units = |cell: usize| {
        let (r, c) = (cell / n, cell % n);
        (r, n + c, 2 * n + (r / b) * b + c / b)
    };
    let mut masks = vec![0u32; 3 * n];
    let mut grid = vec![0u8; count];
    for &(cell, value) in fixed {
        let (u1, u2, u3) = units(cell);
        let bit = 1u32 << value;
        if masks[u1] & bit != 0 || masks[u2] & bit != 0 || masks[u3] & bit != 0 {
            return None;
        }
        masks[u1] |= bit;
        masks[u2] |= bit;
        masks[u3] |= bit;
        grid[cell] = value;
    }
    let mut steps = 0usize;
    fn go(
        grid: &mut Vec<u8>,
        masks: &mut Vec<u32>,
        n: usize,
        units: &dyn Fn(usize) -> (usize, usize, usize),
        rng: &mut StdRng,
        steps: &mut usize,
        limit: usize,
    ) -> bool {
        // The empty cell with the fewest candidates.
        let mut best: Option<(usize, u32)> = None;
        let mut best_count = u32::MAX;
        for (cell, &filled) in grid.iter().enumerate() {
            if filled != 0 {
                continue;
            }
            let (u1, u2, u3) = units(cell);
            let used = masks[u1] | masks[u2] | masks[u3];
            let free = !used & ((1u32 << (n + 1)) - 2);
            let free_count = free.count_ones();
            if free_count < best_count {
                best_count = free_count;
                best = Some((cell, free));
                if free_count <= 1 {
                    break;
                }
            }
        }
        let Some((cell, free)) = best else {
            return true;
        };
        let mut candidates: Vec<u8> = (1..=n as u8).filter(|v| free & (1 << v) != 0).collect();
        candidates.shuffle(rng);
        let (u1, u2, u3) = units(cell);
        for value in candidates {
            *steps += 1;
            if *steps > limit {
                return false;
            }
            let bit = 1u32 << value;
            grid[cell] = value;
            masks[u1] |= bit;
            masks[u2] |= bit;
            masks[u3] |= bit;
            if go(grid, masks, n, units, rng, steps, limit) {
                return true;
            }
            masks[u1] &= !bit;
            masks[u2] &= !bit;
            masks[u3] &= !bit;
            grid[cell] = 0;
            if *steps > limit {
                return false;
            }
        }
        false
    }
    if go(&mut grid, &mut masks, n, &units, rng, &mut steps, limit) {
        Some(grid)
    } else {
        None
    }
}

/// Each cell of `grid` kept with probability `percent` / 100, else 0.
pub fn random_givens(grid: &[u8], percent: u32, rng: &mut StdRng) -> Vec<u8> {
    grid.iter()
        .map(|&v| {
            if rng.gen_range(0..100) < percent {
                v
            } else {
                0
            }
        })
        .collect()
}

// ------------------------------------------------------------ constraint system

/// What a row of the constraint system is for, read from its structure.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Kind {
    /// `given * (cell - given) = 0`.
    Given(usize),
    /// One multiplication of the product of `cell - k`.
    Chain(usize),
    /// The last multiplication of that product, which equals 0.
    RangeFinal(usize),
    /// `(cell_a - cell_b) * inverse = 1`, with `a < b`.
    Pair(usize, usize),
    /// The packed givens equal the public input of this chunk.
    Packed(usize),
    /// The wallet's public input of this index, squared.
    Wallet(usize),
}

pub type Row = Vec<(Fr, usize)>;

/// The constraint system as the prover sees it, and one assignment.
pub struct System {
    pub box_side: u8,
    pub cells: usize,
    pub a: Matrix<Fr>,
    pub b: Matrix<Fr>,
    pub c: Matrix<Fr>,
    pub z: Vec<Fr>,
    pub num_instance: usize,
    pub givens_base: usize,
    pub solution_base: usize,
    pub helper_base: usize,
    pub kinds: Vec<Kind>,
    /// For each variable, the rows that use it, ascending.
    pub rows_of: Vec<Vec<usize>>,
}

pub fn eval(row: &[(Fr, usize)], z: &[Fr]) -> Fr {
    row.iter()
        .map(|(coefficient, var)| *coefficient * z[*var])
        .sum()
}

impl System {
    /// Synthesizes the circuit as the prover does and reads its matrices and
    /// assignment.
    pub fn new(box_side: u8, givens: &[u8], solution: &[u8], wallet: [u8; 32]) -> Self {
        let circuit = SudokuCircuit::new(box_side, givens, solution, wallet).unwrap();
        let cs = ConstraintSystem::<Fr>::new_ref();
        cs.set_optimization_goal(OptimizationGoal::Constraints);
        cs.set_mode(SynthesisMode::Prove {
            construct_matrices: true,
            generate_lc_assignments: false,
        });
        circuit.generate_constraints(cs.clone()).unwrap();
        cs.finalize();
        let matrices = cs.to_matrices().unwrap();
        assert_eq!(matrices.len(), 1, "only rank-1 constraints are expected");
        let mut triple = matrices[R1CS_PREDICATE_LABEL].clone();
        assert_eq!(triple.len(), 3);
        let c = triple.pop().unwrap();
        let b = triple.pop().unwrap();
        let a = triple.pop().unwrap();
        let mut z = cs.instance_assignment().unwrap();
        z.extend(cs.witness_assignment().unwrap());
        let num_instance = cs.num_instance_variables();
        let cells = cells(box_side);
        let mut system = System {
            box_side,
            cells,
            a,
            b,
            c,
            z,
            num_instance,
            givens_base: num_instance,
            solution_base: num_instance + cells,
            helper_base: num_instance + 2 * cells,
            kinds: Vec::new(),
            rows_of: Vec::new(),
        };
        system.index();
        system
    }

    pub fn rows(&self) -> usize {
        self.a.len()
    }

    fn index(&mut self) {
        let vars = self.z.len();
        let mut rows_of = vec![Vec::new(); vars];
        for row in 0..self.rows() {
            let mut seen = BTreeSet::new();
            for matrix in [&self.a, &self.b, &self.c] {
                for &(_, var) in &matrix[row] {
                    seen.insert(var);
                }
            }
            for var in seen {
                rows_of[var].push(row);
            }
        }
        self.rows_of = rows_of;
        self.kinds = (0..self.rows()).map(|row| self.classify(row)).collect();
    }

    fn is_solution_var(&self, var: usize) -> bool {
        (self.solution_base..self.helper_base).contains(&var)
    }

    fn classify(&self, row: usize) -> Kind {
        let (a, b, c) = (&self.a[row], &self.b[row], &self.c[row]);
        let vars = |m: &Row| m.iter().map(|(_, v)| *v).collect::<Vec<_>>();
        let all: Vec<usize> = [vars(a), vars(b), vars(c)].concat();
        if let Some(v) = all.iter().find(|v| (1..=2).contains(*v)) {
            return Kind::Wallet(*v - 1);
        }
        if let Some(v) = all.iter().find(|v| (3..self.num_instance).contains(*v)) {
            return Kind::Packed(*v - 3);
        }
        let cells_in: BTreeSet<usize> = all
            .iter()
            .filter(|v| self.is_solution_var(**v))
            .map(|v| *v - self.solution_base)
            .collect();
        let is_one_const = |m: &Row| m.len() == 1 && m[0].1 == 0 && m[0].0.is_one();
        if c.len() == 1 && is_one_const(c) && a.len() == 2 && cells_in.len() == 2 {
            let mut it = cells_in.iter();
            return Kind::Pair(*it.next().unwrap(), *it.next().unwrap());
        }
        if c.is_empty()
            && a.len() == 1
            && a[0].0.is_one()
            && (self.givens_base..self.solution_base).contains(&a[0].1)
        {
            return Kind::Given(a[0].1 - self.givens_base);
        }
        if cells_in.len() == 1 {
            let cell = *cells_in.iter().next().unwrap();
            if c.is_empty() {
                return Kind::RangeFinal(cell);
            }
            if c.len() == 1 && c[0].1 >= self.helper_base {
                return Kind::Chain(cell);
            }
        }
        panic!("a row of no known kind: {row}: {a:?} {b:?} {c:?}");
    }

    pub fn solution_var(&self, cell: usize) -> usize {
        self.solution_base + cell
    }

    pub fn row_holds(&self, z: &[Fr], row: usize) -> bool {
        eval(&self.a[row], z) * eval(&self.b[row], z) == eval(&self.c[row], z)
    }

    /// Every row that does not hold.
    pub fn unsatisfied(&self, z: &[Fr]) -> Vec<usize> {
        (0..self.rows())
            .filter(|&row| !self.row_holds(z, row))
            .collect()
    }

    /// The rows that do not hold among those that use one of `vars`. Because the
    /// assignment before the change held everywhere, these are all of them.
    pub fn unsatisfied_among(&self, z: &[Fr], vars: &[usize]) -> Vec<usize> {
        let mut rows = BTreeSet::new();
        for &var in vars {
            rows.extend(self.rows_of[var].iter().copied());
        }
        rows.into_iter()
            .filter(|&row| !self.row_holds(z, row))
            .collect()
    }

    pub fn kinds_of(&self, rows: &[usize]) -> BTreeSet<Kind> {
        rows.iter().map(|&r| self.kinds[r]).collect()
    }

    /// The row of the given kind. Panics if there is not exactly one.
    pub fn row_of(&self, kind: Kind) -> usize {
        let found: Vec<usize> = (0..self.rows())
            .filter(|&r| self.kinds[r] == kind)
            .collect();
        assert_eq!(found.len(), 1, "{kind:?}");
        found[0]
    }

    /// Each row by its kind. Panics if two rows have one kind.
    pub fn rows_by_kind(&self) -> std::collections::HashMap<Kind, usize> {
        let mut map = std::collections::HashMap::new();
        for (row, kind) in self.kinds.iter().enumerate() {
            if kind_is_unique(kind) {
                assert!(
                    map.insert(*kind, row).is_none(),
                    "two rows of kind {kind:?}"
                );
            }
        }
        map
    }

    /// The inverse variable of a pair row.
    pub fn inverse_var(&self, pair_row: usize) -> usize {
        assert_eq!(self.b[pair_row].len(), 1);
        self.b[pair_row][0].1
    }

    /// Public input variables (not the constant).
    pub fn public_vars(&self) -> std::ops::Range<usize> {
        1..self.num_instance
    }

    /// The cheater's best choice for every helper that a row defines, for the
    /// rows that use the changed variables and, in turn, the helpers that change.
    /// A helper is the single variable alone in `c` (a product) or in `b` (an
    /// inverse). Whatever the variables of `edit` hold, each helper then equals
    /// what its own row asks, as far as one value can: an inverse of 0 stays 0.
    pub fn recompute(&self, edit: &mut Edit) {
        let mut pending: BTreeSet<usize> = BTreeSet::new();
        for var in edit.changed() {
            pending.extend(self.rows_of[var].iter().copied());
        }
        while let Some(row) = pending.pop_first() {
            let (a, b, c) = (&self.a[row], &self.b[row], &self.c[row]);
            let target = if c.len() == 1 && c[0].0.is_one() && c[0].1 >= self.helper_base {
                let value = eval(a, edit.z) * eval(b, edit.z);
                Some((c[0].1, value))
            } else if b.len() == 1 && b[0].0.is_one() && b[0].1 >= self.helper_base && !c.is_empty()
            {
                let numerator = eval(c, edit.z);
                let denominator = eval(a, edit.z);
                Some((
                    b[0].1,
                    denominator.inverse().map_or(Fr::zero(), |d| d * numerator),
                ))
            } else {
                None
            };
            if let Some((var, value)) = target {
                if edit.z[var] != value {
                    edit.set(var, value);
                    pending.extend(self.rows_of[var].iter().copied().filter(|&r| r > row));
                }
            }
        }
    }
}

/// Every kind has one row, except `Chain`, which has several per cell.
pub fn kind_is_unique(kind: &Kind) -> bool {
    !matches!(kind, Kind::Chain(_))
}

/// 256 to the power `index`: the weight of a byte in a packed chunk.
pub fn weight(index: usize) -> Fr {
    Fr::from(256u64).pow([index as u64])
}

/// An assignment being changed, with a log to undo it.
pub struct Edit<'a> {
    pub z: &'a mut Vec<Fr>,
    log: Vec<(usize, Fr)>,
}

impl<'a> Edit<'a> {
    pub fn new(z: &'a mut Vec<Fr>) -> Self {
        Edit { z, log: Vec::new() }
    }

    pub fn set(&mut self, var: usize, value: Fr) {
        self.log.push((var, self.z[var]));
        self.z[var] = value;
    }

    pub fn changed(&self) -> Vec<usize> {
        self.log.iter().map(|(var, _)| *var).collect()
    }

    /// Restores the assignment, newest change first.
    pub fn undo(&mut self) {
        while let Some((var, old)) = self.log.pop() {
            self.z[var] = old;
        }
    }
}

/// A satisfied system for a valid grid and givens, checked in full.
pub fn honest(box_side: u8, givens: &[u8], grid: &[u8], wallet: [u8; 32]) -> System {
    let system = System::new(box_side, givens, grid, wallet);
    assert!(
        system.unsatisfied(&system.z).is_empty(),
        "the honest assignment holds"
    );
    system
}

/// The 32-byte big-endian field element, from a number of at most 31 bytes read
/// little-endian: the encoding of spec 15.3, written out here.
pub fn field_from_le(bytes: &[u8]) -> Fr {
    let mut value = Fr::zero();
    for byte in bytes.iter().rev() {
        value = value * Fr::from(256u64) + Fr::from(*byte);
    }
    value
}

/// The public inputs of spec 15.3 for a wallet and givens, written out here.
pub fn encode(wallet: &[u8; 32], givens: &[u8]) -> Vec<Fr> {
    let mut inputs = vec![field_from_le(&wallet[..31]), field_from_le(&wallet[31..])];
    for chunk in givens.chunks(31) {
        inputs.push(field_from_le(chunk));
    }
    inputs
}

pub fn hex_decode(text: &str) -> Vec<u8> {
    assert_eq!(text.len() % 2, 0, "odd hex length");
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).expect("hex digits"))
        .collect()
}

/// A field element as 32 big-endian bytes.
pub fn be_bytes(value: Fr) -> [u8; 32] {
    use ark_ff::{BigInteger, PrimeField};
    let bytes = value.into_bigint().to_bytes_be();
    let mut out = [0; 32];
    out[32 - bytes.len()..].copy_from_slice(&bytes);
    out
}

/// One entry of `circuits/vectors/public_inputs.json`.
pub struct Vector {
    pub name: String,
    pub box_side: u8,
    pub wallet: [u8; 32],
    pub givens: Vec<u8>,
    pub public_inputs: Vec<[u8; 32]>,
}

pub fn vectors() -> Vec<Vector> {
    let text = include_str!("../../../vectors/public_inputs.json");
    let json: serde_json::Value = serde_json::from_str(text).unwrap();
    assert!(json["note"].as_str().is_some_and(|note| !note.is_empty()));
    json["vectors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| Vector {
            name: v["name"].as_str().unwrap().to_owned(),
            box_side: v["box_side"].as_u64().unwrap() as u8,
            wallet: hex_decode(v["wallet"].as_str().unwrap())
                .try_into()
                .unwrap(),
            givens: v["givens"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_u64().unwrap() as u8)
                .collect(),
            public_inputs: v["public_inputs"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| hex_decode(x.as_str().unwrap()).try_into().unwrap())
                .collect(),
        })
        .collect()
}

/// The library's own verdict on whether the honest assignment satisfies the circuit.
pub fn library_satisfied(box_side: u8, givens: &[u8], solution: &[u8], wallet: [u8; 32]) -> bool {
    let circuit = SudokuCircuit::new(box_side, givens, solution, wallet).unwrap();
    let cs = ConstraintSystem::<Fr>::new_ref();
    circuit.generate_constraints(cs.clone()).unwrap();
    cs.is_satisfied().unwrap()
}

/// The assignment of the honest witness generator, without building matrices.
pub fn assignment(box_side: u8, givens: &[u8], solution: &[u8], wallet: [u8; 32]) -> Vec<Fr> {
    let circuit = SudokuCircuit::new(box_side, givens, solution, wallet).unwrap();
    let cs = ConstraintSystem::<Fr>::new_ref();
    cs.set_optimization_goal(OptimizationGoal::Constraints);
    cs.set_mode(SynthesisMode::Prove {
        construct_matrices: false,
        generate_lc_assignments: false,
    });
    circuit.generate_constraints(cs.clone()).unwrap();
    let mut z = cs.instance_assignment().unwrap();
    z.extend(cs.witness_assignment().unwrap());
    z
}

/// The system of a board size, built once. Its matrices do not depend on the
/// values of a statement, which `adversarial.rs` checks.
pub fn shape(box_side: u8) -> &'static System {
    static SHAPES: [OnceLock<System>; 3] = [OnceLock::new(), OnceLock::new(), OnceLock::new()];
    SHAPES[usize::from(box_side) - 2].get_or_init(|| {
        let mut r = rng(99);
        let grid = random_grid(box_side, &mut r);
        System::new(box_side, &vec![0; cells(box_side)], &grid, wallet())
    })
}

/// Whether the honest assignment of a statement satisfies the rows, evaluated here.
pub fn satisfied_by_hand(box_side: u8, givens: &[u8], solution: &[u8], wallet: [u8; 32]) -> bool {
    let z = assignment(box_side, givens, solution, wallet);
    shape(box_side).unsatisfied(&z).is_empty()
}
