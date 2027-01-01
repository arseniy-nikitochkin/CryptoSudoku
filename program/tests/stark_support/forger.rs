//! A prover that cheats (spec 15.17, "Forgeries"; threat model row 47). It builds proofs in
//! the program's layout from tables of its own, without Plonky3's prover, and can tell one
//! lie at a time: the commitments, the transcript, the grinding and the Merkle paths of its
//! proofs are right unless a lie says otherwise. Its honest proofs are accepted, so a refusal
//! comes from the lie.
//!
//! Written from the spec: the constraints, the public inputs, the layout, the transcript and
//! the trees follow its text. Plonky3's field types give the arithmetic.

use super::*;
use p3_field::{
    extension::BinomialExtensionField, BasedVectorSpace, Field, PrimeCharacteristicRing,
    PrimeField32, TwoAdicField,
};
use p3_koala_bear::KoalaBear;

pub type Val = KoalaBear;
pub type Ext = BinomialExtensionField<Val, 4>;

const LOG_DOMAIN: usize = 13;
const DOMAIN: usize = 1 << LOG_DOMAIN;
const COLUMNS: usize = 92;
/// The columns of the random polynomial, the trace and the quotient, masks included.
const TREES: [std::ops::Range<usize>; 3] = [0..8, 8..28, 28..92];
const TRACE: std::ops::Range<usize> = 8..24;
/// Coefficients of a column in an honest proof: 64 rows, doubled for hiding.
pub const DEGREE: usize = 128;

type Hash = [u8; 32];

fn words(values: impl IntoIterator<Item = u32>) -> Vec<u8> {
    values.into_iter().flat_map(u32::to_le_bytes).collect()
}

fn base(values: &[Val]) -> Vec<u8> {
    words(values.iter().map(|v| v.to_unique_u32()))
}

fn extension(values: &[Ext]) -> Vec<u8> {
    values
        .iter()
        .flat_map(|v| base(v.as_basis_coefficients_slice()))
        .collect()
}

/// Numbers that only have to differ: a counter, hashed.
struct Noise {
    counter: u64,
    /// Salts of any 32-bit words, those not below `P` included.
    wild: bool,
}

impl Noise {
    fn word(&mut self) -> u32 {
        self.counter += 1;
        let hash = sha(&[&self.counter.to_le_bytes()]);
        u32::from_le_bytes(hash[..4].try_into().unwrap())
    }
    fn base(&mut self) -> Val {
        Val::from_u32(self.word() >> 2)
    }
    fn extension(&mut self) -> Ext {
        Ext::from_basis_coefficients_fn(|_| self.base())
    }
    fn salts(&mut self, rows: usize) -> Vec<Vec<u8>> {
        (0..rows)
            .map(|_| {
                if self.wild {
                    words((0..8).map(|_| self.word()))
                } else {
                    base(&std::array::from_fn::<_, 8, _>(|_| self.base()))
                }
            })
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
    fn challenge(&mut self) -> Ext {
        Ext::from_basis_coefficients_fn(|_| loop {
            let value = self.next() & 0x7fff_ffff;
            if value < P {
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
    /// The digests that the rows at `indices` do not give themselves, level by level from the
    /// leaves, by ascending index.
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
fn halve(layer: &[Ext], beta: Ext) -> Vec<Ext> {
    let bits = layer.len().ilog2() as usize;
    let g = Val::two_adic_generator(bits);
    let pair = |(j, pair): (usize, &[Ext])| {
        let x = g.exp_u64(reversed(2 * j, bits) as u64);
        let (low, high) = (pair[0], pair[1]);
        ((low + high) + (low - high) * beta * x.inverse()).halve()
    };
    layer.chunks(2).enumerate().map(pair).collect()
}

/// The rows, columns and boxes of a 4x4 board as cell indices, row `i`, column `i`, box `i`
/// for `i` from 0 to 3 (spec 15.17).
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

/// The constraints at a point, joined: spec 15.17, in its order.
pub fn constraints(cells: &[Ext], givens: &[u8; 16], alpha: Ext) -> Ext {
    let mut all = vec![];
    for (cell, given) in cells.iter().zip(givens) {
        let given = Ext::from_u8(*given);
        all.push(given * (*cell - given));
        all.push((1..=4).map(|n| *cell - Ext::from_u8(n)).product());
    }
    for group in groups() {
        let cells = group.map(|i| cells[i]);
        all.push(cells.into_iter().sum::<Ext>() - Ext::from_u8(10));
        all.push(cells.into_iter().product::<Ext>() - Ext::from_u8(24));
    }
    all.into_iter().fold(Ext::ZERO, |sum, c| sum * alpha + c)
}

/// What the forger does differently from an honest prover. The default is honest.
#[derive(Default, Clone)]
pub struct Lies {
    /// The givens of the bounty. The default is `boards()[0]`'s.
    pub givens: Option<[u8; 16]>,
    /// The wallet. The default is `wallet(0)`.
    pub wallet: Option<[u8; 32]>,
    /// Commits to this grid instead of the solution.
    pub grid: Option<[u8; 16]>,
    /// Commits to columns of noise, which are no polynomials of low degree.
    pub noise: bool,
    /// Gives one mask column this many coefficients instead of `DEGREE`.
    pub coefficients: Option<usize>,
    /// Claims invented values for the cells at the out-of-domain point, and quotient values
    /// that fit them.
    pub invent_openings: bool,
    /// Claims a quotient of zero, whatever the constraints give.
    pub zero_quotient: bool,
    /// Sends a grinding witness that does not work.
    pub skip_grinding: bool,
    /// Commits to other salts than it opens in one of the six trees.
    pub other_salts_in: Option<usize>,
    /// Picks the last folding round's openings after it has seen the queries, so that every
    /// query folds to the final polynomial. They are not what it committed to.
    pub fit_last_round: bool,
    /// Writes this word of the 368 values at zeta as its value plus `P`, in the proof and in
    /// the transcript.
    pub second_form_opened: Option<usize>,
    /// The same for the first word of the final polynomial.
    pub second_form_final: bool,
    /// A grinding witness that is not below `P`.
    pub second_form_witness: bool,
    /// Writes the first word of every row of this tree (0 to 2) as its value plus `P`, in the
    /// tree and in the proof.
    pub second_form_row: Option<usize>,
    /// Salts of any 32-bit words.
    pub wild_salts: bool,
    /// Gives this column (a mask or the random polynomial's, 0 to 7 and 24 to 27 and the
    /// masks of each quotient chunk) this many coefficients instead of `DEGREE`.
    pub high: Option<(usize, usize)>,
    /// A witness whose grinding number has exactly these low 16 bits, so it has some but not
    /// all of the zero bits the spec asks for.
    pub grind_exact: Option<u32>,
    /// Sends the witness of another proof's grinding with the same bytes: a witness from this
    /// list is tried in turn until one grinds (for tests of the witness check).
    pub witness_start: u32,
}

/// The honest-looking proof of the forger, in the program's layout.
pub fn forge(lies: &Lies) -> Vec<u8> {
    let board = &boards()[0];
    let givens = lies.givens.unwrap_or(board.givens);
    let wallet = lies.wallet.unwrap_or_else(|| wallet(0));
    let mut noise = Noise {
        counter: 0,
        wild: lies.wild_salts,
    };
    let g = Val::two_adic_generator(LOG_DOMAIN);
    let points: Vec<Val> = (0..DOMAIN)
        .map(|i| Val::from_u8(3) * g.exp_u64(reversed(i, LOG_DOMAIN) as u64))
        .collect();

    // The columns as coefficients. The cells are constant, so the constraints hold everywhere
    // and the quotient is zero. The masks and the random polynomial are polynomials of full
    // length, so the folded values are not all zero.
    let grid = lies.grid.unwrap_or(board.solution);
    let mut long = lies.coefficients;
    let coefficients: Vec<Vec<Val>> = (0..COLUMNS)
        .map(|c| match c {
            _ if lies.high.is_some_and(|(column, _)| column == c) => {
                (0..lies.high.unwrap().1).map(|_| noise.base()).collect()
            }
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
        let second_form = lies.second_form_row == Some(t);
        let table = |salts: Vec<Vec<Vec<u8>>>| -> Vec<Vec<u8>> {
            (0..DOMAIN)
                .map(|i| {
                    let part = |(p, columns_of): (usize, &std::ops::Range<usize>)| {
                        let row: Vec<Val> = columns_of.clone().map(|c| columns[c][i]).collect();
                        let mut bytes = base(&row);
                        if second_form && p == 0 {
                            let first = u32::from_le_bytes(bytes[..4].try_into().unwrap());
                            bytes[..4].copy_from_slice(&(first + P).to_le_bytes());
                        }
                        [bytes, salts[p][i].clone()].concat()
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

    let mut proof: Vec<u8> = vec![];
    // The roots of the trace, the quotient and the random polynomial.
    [1, 2, 0]
        .iter()
        .for_each(|t| proof.extend(trees[*t].root()));
    let inputs = scaled_inputs(&wallet, &givens);
    let digest = sha(&[stark_bytes(), &trees[1].root(), &inputs]);
    let mut transcript = Transcript { digest, read: 0 };
    let alpha = transcript.challenge();
    transcript.absorb(&[&trees[2].root(), &trees[0].root()]);
    let zeta = transcript.challenge();

    let mut opened: Vec<Ext> = coefficients
        .iter()
        .map(|p| {
            p.iter()
                .rev()
                .fold(Ext::ZERO, |sum, c| sum * zeta + Ext::from(*c))
        })
        .collect();
    if lies.invent_openings {
        TRACE.for_each(|c| opened[c] = noise.extension());
    }
    if !lies.zero_quotient {
        // One value for every chunk is also the value of the polynomial through them.
        let vanishing = zeta.exp_power_of_2(6) - Ext::ONE;
        let quotient = constraints(&opened[TRACE], &givens, alpha) * vanishing.inverse();
        (28..COLUMNS).step_by(8).for_each(|c| opened[c] = quotient);
    }
    let mut opened_bytes = extension(&opened);
    if let Some(word) = lies.second_form_opened {
        let value = u32::from_le_bytes(opened_bytes[4 * word..4 * word + 4].try_into().unwrap());
        opened_bytes[4 * word..4 * word + 4].copy_from_slice(&(value + P).to_le_bytes());
    }
    proof.extend(&opened_bytes);
    transcript.absorb(&[pcs_bytes(), &opened_bytes]);

    // The columns' combination, divided by (zeta - x): of low degree only if every claim is true.
    let powers: Vec<Ext> = transcript.challenge().powers().take(COLUMNS).collect();
    let mut layer: Vec<Ext> = (0..DOMAIN)
        .map(|i| {
            let sum: Ext = (0..COLUMNS)
                .map(|c| powers[c] * (opened[c] - Ext::from(columns[c][i])))
                .sum();
            sum * (zeta - Ext::from(points[i])).inverse()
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
        let leaf = |(row, salt): (&[Ext], &Vec<u8>)| sha(&[&extension(row), salt]);
        trees.push(Tree::new(
            layer.chunks(arity).zip(committed).map(leaf).collect(),
        ));
        let root = trees.last().unwrap().root();
        proof.extend(root);
        transcript.absorb(&[if round == 0 { fri_bytes() } else { &[] }, &root]);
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
    let mut last_bytes = extension(&[last]);
    if lies.second_form_final {
        let value = u32::from_le_bytes(last_bytes[..4].try_into().unwrap());
        last_bytes[..4].copy_from_slice(&(value + P).to_le_bytes());
    }
    proof.extend(&last_bytes);
    transcript.absorb(&[&last_bytes]);
    let grinds = |witness: &u32| {
        let mut transcript = Transcript { ..transcript };
        transcript.absorb(&[&witness.to_le_bytes()]);
        let low = transcript.next() & 0xffff;
        match lies.grind_exact {
            Some(exact) => low == exact,
            None => (low == 0) != lies.skip_grinding,
        }
    };
    let start = if lies.second_form_witness {
        P
    } else {
        lies.witness_start
    };
    let witness = (start..=u32::MAX).find(grinds).unwrap();
    proof.extend(witness.to_le_bytes());
    transcript.absorb(&[&witness.to_le_bytes()]);
    transcript.next();
    let indices: Vec<usize> = (0..QUERIES)
        .map(|_| (transcript.next() & 0x1fff) as usize)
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
                let f = betas[2] * Ext::from(x.inverse());
                let sign = if own == 0 { f } else { -f };
                let rest = last.double() - row[own] * (Ext::ONE + sign);
                row[1 - own] = rest * (Ext::ONE - sign).inverse();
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
}

/// The program's verdict on a forged proof.
pub fn check(lies: &Lies) -> Result<(), u32> {
    let board = &boards()[0];
    let givens = lies.givens.unwrap_or(board.givens);
    let wallet = lies.wallet.unwrap_or_else(|| wallet(0));
    verdict(&wallet, &givens, &forge(lies))
}
