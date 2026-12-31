//! A prover that cheats. It builds proofs from tables of its own, without Plonky3's prover, and
//! can break one rule while it keeps every other: the commitments, the transcript, the grinding
//! and the Merkle paths of its proofs are right unless a test asks otherwise.
//!
//! Its honest proofs are accepted, so a refusal comes from the one lie a test adds.
use p3_field::{BasedVectorSpace, Field, PrimeCharacteristicRing, PrimeField32, TwoAdicField};
use sha2::{Digest as _, Sha256};
use stark_4x4::config::Challenge;
use stark_4x4::{groups, public_inputs, Val, CELLS, GIVENS, SOLUTION};
use stark_4x4_onchain::verifier::{
    verify, WRONG_CONSTRAINTS, WRONG_FOLDING, WRONG_GRINDING, WRONG_PATH,
};

const WALLET: [u8; 32] = [0xfe; 32];
const LOG_DOMAIN: usize = 13;
const DOMAIN: usize = 1 << LOG_DOMAIN;
const QUERIES: usize = 22;
const COLUMNS: usize = 92;
/// Columns of the random polynomial, the trace and the quotient, masks included.
const TREES: [std::ops::Range<usize>; 3] = [0..8, 8..28, 28..92];
const TRACE: std::ops::Range<usize> = 8..24;
/// Coefficients of a column in an honest proof: 64 rows, doubled for hiding.
const DEGREE: usize = 128;
const STARK_SEED: &[u8] = include_bytes!("../src/seeds/stark.bin");
const PCS_SEED: &[u8] = include_bytes!("../src/seeds/pcs.bin");
const FRI_SEED: &[u8] = include_bytes!("../src/seeds/fri.bin");

type Hash = [u8; 32];

fn sha(parts: &[&[u8]]) -> Hash {
    let mut hasher = Sha256::new();
    parts.iter().for_each(|p| hasher.update(p));
    hasher.finalize().into()
}

fn words(values: impl IntoIterator<Item = u32>) -> Vec<u8> {
    values.into_iter().flat_map(u32::to_le_bytes).collect()
}

fn base(values: &[Val]) -> Vec<u8> {
    words(values.iter().map(|v| v.to_unique_u32()))
}

fn extension(values: &[Challenge]) -> Vec<u8> {
    values
        .iter()
        .flat_map(|v| base(v.as_basis_coefficients_slice()))
        .collect()
}

/// Numbers that only have to differ: a counter, hashed.
struct Noise(u64);

impl Noise {
    fn word(&mut self) -> u32 {
        self.0 += 1;
        let hash = sha(&[&self.0.to_le_bytes()]);
        u32::from_le_bytes(hash[..4].try_into().unwrap())
    }
    fn base(&mut self) -> Val {
        Val::from_u32(self.word() >> 2)
    }
    fn extension(&mut self) -> Challenge {
        Challenge::from_basis_coefficients_fn(|_| self.base())
    }
    fn salts(&mut self, rows: usize) -> Vec<Vec<u8>> {
        (0..rows)
            .map(|_| base(&std::array::from_fn::<_, 8, _>(|_| self.base())))
            .collect()
    }
}

struct Transcript {
    digest: Hash,
    read: usize,
}

impl Transcript {
    fn absorb(&mut self, parts: &[&[u8]]) {
        self.digest = sha(&[&[&self.digest[..]], parts].concat());
        self.read = 0;
    }
    fn next(&mut self) -> u32 {
        if self.read == 32 {
            self.digest = sha(&[&self.digest]);
            self.read = 0;
        }
        self.read += 4;
        let at = 32 - self.read;
        u32::from_be_bytes(self.digest[at..at + 4].try_into().unwrap())
    }
    fn challenge(&mut self) -> Challenge {
        Challenge::from_basis_coefficients_fn(|_| loop {
            let value = self.next() & 0x7fff_ffff;
            if value < Val::ORDER_U32 {
                return Val::from_u32(value);
            }
        })
    }
}

/// Every level of a Merkle tree, leaves first.
struct Tree(Vec<Vec<Hash>>);

impl Tree {
    fn new(leaves: Vec<Hash>) -> Self {
        let mut levels = vec![leaves];
        while levels.last().unwrap().len() > 1 {
            let next = levels
                .last()
                .unwrap()
                .chunks(2)
                .map(|p| sha(&[&p[0], &p[1]]))
                .collect();
            levels.push(next);
        }
        Self(levels)
    }
    fn root(&self) -> Hash {
        self.0.last().unwrap()[0]
    }
    /// The digests that the rows at `indices` do not give themselves.
    fn siblings(&self, indices: impl Iterator<Item = usize>) -> Vec<u8> {
        let mut nodes: Vec<usize> = indices.collect();
        let mut out = vec![];
        for level in &self.0[..self.0.len() - 1] {
            nodes.sort_unstable();
            nodes.dedup();
            for node in &nodes {
                if !nodes.contains(&(node ^ 1)) {
                    out.extend(level[node ^ 1]);
                }
            }
            nodes.iter_mut().for_each(|node| *node >>= 1);
        }
        out
    }
}

fn reversed(index: usize, bits: usize) -> usize {
    index.reverse_bits() >> (usize::BITS as usize - bits)
}

/// Halves a layer: the value at `beta` of the line through each pair's two points.
fn halve(layer: &[Challenge], beta: Challenge) -> Vec<Challenge> {
    let bits = layer.len().ilog2() as usize;
    let g = Val::two_adic_generator(bits);
    let pair = |(j, pair): (usize, &[Challenge])| {
        let x = g.exp_u64(reversed(2 * j, bits) as u64);
        let (low, high) = (pair[0], pair[1]);
        ((low + high) + (low - high) * beta * x.inverse()).halve()
    };
    layer.chunks(2).enumerate().map(pair).collect()
}

/// The constraints at a point, folded: spec 15.3 for a 4x4 board, in the prototype's order.
fn constraints(cells: &[Challenge], alpha: Challenge) -> Challenge {
    let mut all = vec![];
    for (cell, given) in cells.iter().zip(GIVENS) {
        let given = Challenge::from_u8(given);
        all.push(given * (*cell - given));
        all.push((1..=4).map(|n| *cell - Challenge::from_u8(n)).product());
    }
    for group in groups() {
        let cells = group.map(|i| cells[i]);
        all.push(cells.into_iter().sum::<Challenge>() - Challenge::from_u8(10));
        all.push(cells.into_iter().product::<Challenge>() - Challenge::from_u8(24));
    }
    all.into_iter()
        .fold(Challenge::ZERO, |sum, c| sum * alpha + c)
}

/// What the forger does differently from an honest prover. The default is honest.
#[derive(Default)]
struct Lies {
    /// Commits to this grid instead of the solution.
    grid: Option<[u8; CELLS]>,
    /// Commits to columns of noise, which are no polynomials of low degree.
    noise: bool,
    /// Gives one mask column this many coefficients instead of `DEGREE`.
    coefficients: Option<usize>,
    /// Claims invented values for the cells at the out-of-domain point, and quotient values that
    /// fit them.
    invent_openings: bool,
    /// Claims a quotient of zero, whatever the constraints give.
    zero_quotient: bool,
    /// Sends a grinding witness that does not work.
    skip_grinding: bool,
    /// Commits to other salts than it opens in one of the six trees.
    other_salts_in: Option<usize>,
    /// Picks the last folding round's openings after it has seen the queries, so that every
    /// query folds to the final polynomial. They are not what it committed to.
    fit_last_round: bool,
}

fn forge(lies: &Lies) -> Vec<u32> {
    let mut noise = Noise(0);
    let g = Val::two_adic_generator(LOG_DOMAIN);
    let points: Vec<Val> = (0..DOMAIN)
        .map(|i| Val::from_u8(3) * g.exp_u64(reversed(i, LOG_DOMAIN) as u64))
        .collect();

    // The columns as coefficients. The cells are constant, so the constraints hold everywhere
    // and the quotient is zero. The masks and the random polynomial are polynomials of full
    // length, so the folded values are not all zero.
    let grid = lies.grid.unwrap_or(SOLUTION);
    let mut long = lies.coefficients;
    let coefficients: Vec<Vec<Val>> = (0..COLUMNS)
        .map(|c| match c {
            _ if TRACE.contains(&c) => vec![Val::from_u8(grid[c - TRACE.start])],
            28.. if (c - 28) % 8 < 4 => vec![Val::ZERO],
            _ => (0..long.take().unwrap_or(DEGREE))
                .map(|_| noise.base())
                .collect(),
        })
        .collect();
    let columns: Vec<Vec<Val>> = coefficients
        .iter()
        .map(|p| {
            if lies.noise {
                return points.iter().map(|_| noise.base()).collect();
            }
            let at = |x: &Val| p.iter().rev().fold(Val::ZERO, |sum, c| sum * *x + *c);
            points.iter().map(at).collect()
        })
        .collect();

    // A row of the quotient's tree has a salt after each chunk, the others one at the end.
    let mut rows: Vec<Vec<Vec<u8>>> = vec![];
    let mut trees = vec![];
    for (t, range) in TREES.into_iter().enumerate() {
        let parts: Vec<_> = if t == 2 {
            range.step_by(8).map(|c| c..c + 8).collect()
        } else {
            vec![range]
        };
        let table = |salts: Vec<Vec<Vec<u8>>>| -> Vec<Vec<u8>> {
            (0..DOMAIN)
                .map(|i| {
                    let part = |(p, columns_of): (usize, &std::ops::Range<usize>)| {
                        let row: Vec<Val> = columns_of.clone().map(|c| columns[c][i]).collect();
                        [base(&row), salts[p][i].clone()].concat()
                    };
                    parts.iter().enumerate().flat_map(part).collect()
                })
                .collect()
        };
        let mut salts = || {
            parts
                .iter()
                .map(|_| noise.salts(DOMAIN))
                .collect::<Vec<_>>()
        };
        let opened = table(salts());
        let committed = if lies.other_salts_in == Some(t) {
            table(salts())
        } else {
            opened.clone()
        };
        trees.push(Tree::new(committed.iter().map(|row| sha(&[row])).collect()));
        rows.push(opened);
    }

    let mut proof = vec![];
    [1, 2, 0]
        .iter()
        .for_each(|t| proof.extend(trees[*t].root()));
    let inputs = base(&public_inputs(&WALLET, &GIVENS));
    let digest = sha(&[STARK_SEED, &trees[1].root(), &inputs]);
    let mut transcript = Transcript { digest, read: 0 };
    let alpha = transcript.challenge();
    transcript.absorb(&[&trees[2].root(), &trees[0].root()]);
    let zeta = transcript.challenge();

    let mut opened: Vec<Challenge> = coefficients
        .iter()
        .map(|p| {
            p.iter()
                .rev()
                .fold(Challenge::ZERO, |sum, c| sum * zeta + *c)
        })
        .collect();
    if lies.invent_openings {
        TRACE.for_each(|c| opened[c] = noise.extension());
    }
    if !lies.zero_quotient {
        // One value for every chunk is also the value of the polynomial through them.
        let vanishing = zeta.exp_power_of_2(6) - Challenge::ONE;
        let quotient = constraints(&opened[TRACE], alpha) * vanishing.inverse();
        (28..COLUMNS).step_by(8).for_each(|c| opened[c] = quotient);
    }
    proof.extend(extension(&opened));
    transcript.absorb(&[PCS_SEED, &extension(&opened)]);

    // The columns' combination, divided by (zeta - x): of low degree only if every claim is true.
    let powers: Vec<Challenge> = transcript.challenge().powers().take(COLUMNS).collect();
    let mut layer: Vec<Challenge> = (0..DOMAIN)
        .map(|i| {
            let sum: Challenge = (0..COLUMNS)
                .map(|c| powers[c] * (opened[c] - columns[c][i]))
                .sum();
            sum * (zeta - points[i]).inverse()
        })
        .collect();

    let mut layers = vec![];
    let mut betas = vec![];
    for (round, log_arity) in [3, 3, 1].into_iter().enumerate() {
        let arity = 1 << log_arity;
        let salts = noise.salts(layer.len() / arity);
        let other = noise.salts(layer.len() / arity);
        let committed = if lies.other_salts_in == Some(3 + round) {
            &other
        } else {
            &salts
        };
        let leaf = |(row, salt): (&[Challenge], &Vec<u8>)| sha(&[&extension(row), salt]);
        trees.push(Tree::new(
            layer.chunks(arity).zip(committed).map(leaf).collect(),
        ));
        let root = trees.last().unwrap().root();
        proof.extend(root);
        transcript.absorb(&[if round == 0 { FRI_SEED } else { &[] }, &root]);
        let beta = transcript.challenge();
        betas.push(beta);
        let mut next = layer.clone();
        let mut power = beta;
        for _ in 0..log_arity {
            next = halve(&next, power);
            power = power.square();
        }
        layers.push((layer, salts));
        layer = next;
    }
    // Honest layers end in a constant; a cheat can only send one of the values it has.
    let last = layer[0];
    proof.extend(extension(&[last]));
    transcript.absorb(&[&extension(&[last])]);
    let grinds = |witness: &u32| {
        let mut transcript = Transcript { ..transcript };
        transcript.absorb(&[&witness.to_le_bytes()]);
        (transcript.next() & 0xffff == 0) != lies.skip_grinding
    };
    let witness = (0..Val::ORDER_U32).find(grinds).unwrap();
    proof.extend(witness.to_le_bytes());
    transcript.absorb(&[&witness.to_le_bytes()]);
    transcript.next();
    let indices: Vec<usize> = (0..QUERIES)
        .map(|_| transcript.next() as usize % DOMAIN)
        .collect();

    for index in &indices {
        rows.iter().for_each(|rows| proof.extend(&rows[*index]));
        let mut position = *index;
        for (round, (layer, salts)) in layers.iter().enumerate() {
            let arity = if round == 2 { 2 } else { 8 };
            let (group, own) = (position / arity, position % arity);
            let mut row = layer[group * arity..][..arity].to_vec();
            if round == 2 && lies.fit_last_round {
                // (low + high) / 2 + (low - high) f / 2 = last, solved for the sibling.
                let x = Val::two_adic_generator(7).exp_u64(reversed(2 * group, 7) as u64);
                let f = betas[2] * x.inverse();
                let sign = if own == 0 { f } else { -f };
                let rest = last.double() - row[own] * (Challenge::ONE + sign);
                row[1 - own] = rest * (Challenge::ONE - sign).inverse();
            }
            let _ = row.remove(own);
            proof.extend(extension(&row));
            proof.extend(&salts[group]);
            position = group;
        }
    }
    for (tree, shift) in trees.iter().zip([0, 0, 0, 3, 6, 7]) {
        proof.extend(tree.siblings(indices.iter().map(|i| i >> shift)));
    }
    proof
        .chunks(4)
        .map(|w| u32::from_le_bytes(w.try_into().unwrap()))
        .collect()
}

fn check(lies: Lies) -> Result<(), u32> {
    verify(&WALLET, &GIVENS, &forge(&lies))
}

#[test]
fn an_honest_proof_of_the_forger_is_accepted() {
    assert_eq!(check(Lies::default()), Ok(()));
}

/// The attack of a solver who has no solution. Only the folding check refuses it.
#[test]
fn invented_openings_are_refused() {
    let openings = || Lies {
        invent_openings: true,
        ..Lies::default()
    };
    assert_eq!(check(openings()), Err(WRONG_FOLDING));
    // The columns are a grid that breaks the rules, or no polynomials at all.
    let grid = Some([1; CELLS]);
    assert_eq!(check(Lies { grid, ..openings() }), Err(WRONG_FOLDING));
    assert_eq!(
        check(Lies {
            noise: true,
            ..openings()
        }),
        Err(WRONG_FOLDING)
    );
}

/// True claims about the cells of a wrong grid, and a quotient made up to fit them.
#[test]
fn an_invented_quotient_is_refused() {
    let grid = Some([1; CELLS]);
    assert_eq!(
        check(Lies {
            grid,
            ..Lies::default()
        }),
        Err(WRONG_FOLDING)
    );
    let honest_quotient = Lies {
        grid,
        zero_quotient: true,
        ..Lies::default()
    };
    assert_eq!(check(honest_quotient), Err(WRONG_CONSTRAINTS));
}

/// Dividing by (zeta - x) takes one coefficient off, so 129 still fold to a constant.
#[test]
fn a_column_of_too_high_degree_is_refused() {
    for (coefficients, expected) in [
        (DEGREE + 1, Ok(())),
        (DEGREE + 2, Err(WRONG_FOLDING)),
        (2 * DEGREE, Err(WRONG_FOLDING)),
    ] {
        let lies = Lies {
            coefficients: Some(coefficients),
            ..Lies::default()
        };
        assert_eq!(check(lies), expected, "{coefficients} coefficients");
    }
}

/// Every query folds as it should, so only the Merkle paths refuse it.
#[test]
fn openings_picked_after_the_queries_are_refused() {
    let lies = Lies {
        invent_openings: true,
        fit_last_round: true,
        ..Lies::default()
    };
    assert_eq!(check(lies), Err(WRONG_PATH));
    // On an honest proof the picked openings are the committed ones.
    assert_eq!(
        check(Lies {
            fit_last_round: true,
            ..Lies::default()
        }),
        Ok(())
    );
}

#[test]
fn a_row_that_was_not_committed_is_refused_in_each_tree() {
    for tree in 0..6 {
        let lies = Lies {
            other_salts_in: Some(tree),
            ..Lies::default()
        };
        assert_eq!(check(lies), Err(WRONG_PATH), "tree {tree}");
    }
}

#[test]
fn a_witness_that_does_not_grind_is_refused() {
    assert_eq!(
        check(Lies {
            skip_grinding: true,
            ..Lies::default()
        }),
        Err(WRONG_GRINDING)
    );
}
