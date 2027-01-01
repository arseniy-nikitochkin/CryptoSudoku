//! The verifier of the STARK scheme (spec 15.17): one statement, the 4x4 sudoku,
//! with one set of parameters, for proofs of Plonky3 0.8.0 in the layout of the
//! spec. The steps in the comments are the spec's.
//!
//! It allocates nothing and reads the proof in place. Plonky3 stores and hashes a
//! field element `a` as `a * 2^32 mod P`; the proof's values stay in that form
//! ("scaled") and every challenge is in the ordinary form. Each step but the
//! constraints is linear in the proof's values, so scaled times ordinary is again
//! scaled and no conversion is needed.

#![allow(
    clippy::arithmetic_side_effects,
    reason = "values are reduced below P < 2^31, so sums of four products fit 64 bits; the release profile checks for overflow, except in `times`"
)]
#![allow(
    clippy::indexing_slicing,
    reason = "positions follow from the fixed layout, whose length step 2 checks, and from indices masked to the domain; one out of bounds aborts"
)]

use pinocchio::{error::ProgramError, ProgramResult};
use solana_sha256_hasher::hashv;

use crate::error::SudokuBountyError;

const WRONG_LENGTH: SudokuBountyError = SudokuBountyError::InvalidProofLength;
const INVALID: SudokuBountyError = SudokuBountyError::InvalidProof;

/// The prime of KoalaBear, below 2^31: four products of reduced elements fit 64 bits.
const P: u64 = 0x7f00_0001;
/// What Plonky3 scales its elements by.
const SCALE: u64 = (1 << 32) % P;
const UNSCALE: u64 = inverse(SCALE);
/// The shift of the evaluation domain, a generator of the field.
const SHIFT: u64 = 3;
/// The extension is the field with a fourth root of 3.
const W: u64 = 3;

const QUERIES: usize = 22;
const LOG_ROWS: usize = 6;
/// log2 of the evaluation domain: the rows, doubled for hiding, times the blowup.
const LOG_DOMAIN: usize = 13;
const GRINDING: u32 = 16;

const CELLS: usize = 16;
const PUBLIC_INPUTS: usize = 27;
/// Values opened at the out-of-domain point: 4 + 4 of the random polynomial, 16 + 4 of the
/// trace, and 4 + 4 of each of the 8 quotient chunks. The last 4 of each are masks.
const OPENED: usize = 92;
const TRACE_AT: usize = 8;
const QUOTIENT_AT: usize = 28;

/// Words of a query's three opened rows, salts included.
const ROWS: [usize; 3] = [16, 28, 128];
/// Per folding round: log2 of the folding factor.
const FOLDS: [usize; 3] = [3, 3, 1];
const SALT: usize = 8;
const QUERY: usize = 256;

const ROOTS_AT: usize = 0;
const OPENED_AT: usize = 24;
const FOLD_ROOTS_AT: usize = OPENED_AT + 4 * OPENED;
const FINAL_AT: usize = FOLD_ROOTS_AT + 24;
const WITNESS_AT: usize = FINAL_AT + 4;
const QUERIES_AT: usize = WITNESS_AT + 1;
const DIGESTS_AT: usize = QUERIES_AT + QUERIES * QUERY;

/// Lengths of the three byte strings of the parameters file.
const STARK_LEN: usize = 268;
const PCS_LEN: usize = 364;
const FRI_LEN: usize = 220;

/// What Plonky3 absorbs to fix its configuration and the shape of the statement,
/// before each of its three layers.
pub struct Parameters<'a> {
    stark: &'a [u8; STARK_LEN],
    pcs: &'a [u8; PCS_LEN],
    fri: &'a [u8; FRI_LEN],
}

impl<'a> Parameters<'a> {
    /// Step 1: reads the parameters file without its marker. Fails with
    /// `InvalidVerifyingKey` if it has another length.
    pub fn parse(file: &'a [u8]) -> Result<Self, ProgramError> {
        let parts = || {
            let (stark, rest) = file.split_first_chunk()?;
            let (pcs, rest) = rest.split_first_chunk()?;
            Some(Self {
                stark,
                pcs,
                fri: rest.try_into().ok()?,
            })
        };
        parts().ok_or(SudokuBountyError::InvalidVerifyingKey.into())
    }
}

type Digest = [u8; 32];
/// An extension element: coefficients of 1, w, w^2 and w^3, each below `P`.
type Ext = [u64; 4];

const ONE: Ext = [1, 0, 0, 0];

/// The product of two factors that are each below `P`, or at most 255, so that it
/// fits 64 bits (spec 15.17). Only a debug build checks that: the check is a 128-bit multiplication on
/// Solana, and with it a proof costs more than a transaction's compute limit.
const fn times(a: u64, b: u64) -> u64 {
    debug_assert!(a.checked_mul(b).is_some());
    a.wrapping_mul(b)
}

const fn power(base: u64, mut exponent: u64) -> u64 {
    let (mut result, mut square) = (1, base);
    while exponent > 0 {
        if exponent & 1 == 1 {
            result = times(result, square) % P;
        }
        square = times(square, square) % P;
        exponent >>= 1;
    }
    result
}

const fn inverse(a: u64) -> u64 {
    power(a, P - 2)
}

/// Generators of the subgroups of order 2^k, for k up to the domain's.
const GENERATORS: [u64; LOG_DOMAIN + 1] = {
    let mut out = [1; LOG_DOMAIN + 1];
    // Plonky3's generator of order 2^24.
    let mut g = 0x6ac4_9f88;
    let mut k = 24;
    while k > 0 {
        if k <= LOG_DOMAIN {
            out[k] = g;
        }
        g = g * g % P;
        k -= 1;
    }
    out
};

const INVERSE_GENERATORS: [u64; LOG_DOMAIN + 1] = {
    let mut out = [1; LOG_DOMAIN + 1];
    let mut k = 0;
    while k <= LOG_DOMAIN {
        out[k] = inverse(GENERATORS[k]);
        k += 1;
    }
    out
};

/// Inverses of the points of a group of 8 with the bits of their index reversed, every second
/// one: the others are their negatives.
const INVERSE_ROOTS: [u64; 4] = {
    let w = INVERSE_GENERATORS[3];
    [1, w * w % P, w, w * w % P * w % P]
};

fn mul(a: &Ext, b: &Ext) -> Ext {
    let (w1, w2, w3) = (times(W, b[1]) % P, times(W, b[2]) % P, times(W, b[3]) % P);
    [
        (times(a[0], b[0]) + times(a[1], w3) + times(a[2], w2) + times(a[3], w1)) % P,
        (times(a[0], b[1]) + times(a[1], b[0]) + times(a[2], w3) + times(a[3], w2)) % P,
        (times(a[0], b[2]) + times(a[1], b[1]) + times(a[2], b[0]) + times(a[3], w3)) % P,
        (times(a[0], b[3]) + times(a[1], b[2]) + times(a[2], b[1]) + times(a[3], b[0])) % P,
    ]
}

fn scale(a: &Ext, b: u64) -> Ext {
    [
        times(a[0], b) % P,
        times(a[1], b) % P,
        times(a[2], b) % P,
        times(a[3], b) % P,
    ]
}

fn add(a: &Ext, b: &Ext) -> Ext {
    [
        (a[0] + b[0]) % P,
        (a[1] + b[1]) % P,
        (a[2] + b[2]) % P,
        (a[3] + b[3]) % P,
    ]
}

fn sub(a: &Ext, b: &Ext) -> Ext {
    [
        (a[0] + P - b[0]) % P,
        (a[1] + P - b[1]) % P,
        (a[2] + P - b[2]) % P,
        (a[3] + P - b[3]) % P,
    ]
}

/// Plus a base element, which may be any number up to `P`.
fn add_base(a: &Ext, b: u64) -> Ext {
    [(a[0] + b) % P, a[1], a[2], a[3]]
}

/// `None` for zero. With y = w^2 and a = A + B w, where A and B are in the field with a square
/// root y of 3, the inverse is (A - B w) / (A^2 - y B^2).
fn invert(a: &Ext) -> Option<Ext> {
    let [a0, a1, a2, a3] = *a;
    let n0 = (a0 * a0 + W * (a2 * a2 % P) + 2 * W * (P - a1 * a3 % P)) % P;
    let n1 = (2 * (a0 * a2 % P) + (P - a1 * a1 % P) + W * (P - a3 * a3 % P)) % P;
    let norm = (n0 * n0 + W * (P - n1 * n1 % P)) % P;
    if norm == 0 {
        return None;
    }
    let i = inverse(norm);
    let (i0, i1) = (n0 * i % P, (P - n1) * i % P);
    let conjugate = [a0, (P - a1) % P, a2, (P - a3) % P];
    Some(mul(&conjugate, &[i0, 0, i1, 0]))
}

/// The bytes of whole words.
fn bytes(words: &[u32]) -> &[u8] {
    // SAFETY: the pointer and the length, `size_of_val(words)`, describe exactly the
    // memory of `words`, which is initialised; a `u8` has alignment 1 and every
    // value is valid; the result borrows `words`, so the memory outlives it and is
    // not written meanwhile.
    unsafe { core::slice::from_raw_parts(words.as_ptr().cast(), size_of_val(words)) }
}

/// The proof as little-endian words (step 2). `None` unless it starts at a
/// multiple of four and has a multiple of four bytes. The program runs on
/// little-endian machines only.
fn words(proof: &[u8]) -> Option<&[u32]> {
    let start = proof.as_ptr().cast::<u32>();
    if !start.is_aligned() || !proof.len().is_multiple_of(4) {
        return None;
    }
    // SAFETY: `start` is aligned for a `u32`, checked above. `proof.len() / 4` words
    // are exactly the memory of `proof`, which is initialised; every four bytes are a
    // valid `u32`; the result borrows `proof`, so the memory outlives it and is not
    // written meanwhile.
    Some(unsafe { core::slice::from_raw_parts(start, proof.len() / 4) })
}

fn hash(parts: &[&[u8]]) -> Digest {
    hashv(parts).to_bytes()
}

/// Plonky3's challenger: absorbed bytes are hashed after the last digest, and challenges are read
/// from the digest's end, four bytes at a time.
struct Transcript {
    digest: Digest,
    read: usize,
}

impl Transcript {
    fn next(&mut self) -> u32 {
        if self.read == 8 {
            self.digest = hash(&[&self.digest]);
            self.read = 0;
        }
        self.read += 1;
        let end = 4 * (8 - self.read);
        let d = &self.digest[end..end + 4];
        u32::from_be_bytes([d[0], d[1], d[2], d[3]])
    }

    fn challenge(&mut self) -> Ext {
        core::array::from_fn(|_| loop {
            let value = u64::from(self.next() & 0x7fff_ffff);
            if value < P {
                return value;
            }
        })
    }

    fn absorb(&mut self, parts: [&[u8]; 2]) {
        self.digest = hash(&[&self.digest, parts[0], parts[1]]);
        self.read = 0;
    }
}

/// `length` words of the proof from `at`. The proof's length is checked first.
fn part(proof: &[u32], at: usize, length: usize) -> &[u32] {
    &proof[at..at + length]
}

fn element(words: &[u32], index: usize) -> Ext {
    let w = &words[4 * index..4 * index + 4];
    [w[0].into(), w[1].into(), w[2].into(), w[3].into()]
}

fn canonical(words: &[u32]) -> Result<(), SudokuBountyError> {
    if words.iter().all(|w| u64::from(*w) < P) {
        Ok(())
    } else {
        Err(INVALID)
    }
}

/// The wallet in 11 chunks of 3 bytes, then the givens: scaled, as Plonky3 absorbs them.
fn public_inputs(wallet: &[u8; 32], givens: &[u8; CELLS]) -> [u32; PUBLIC_INPUTS] {
    let mut out = [0; PUBLIC_INPUTS];
    let chunks = wallet.chunks(3).map(|c| {
        let byte = |i: usize| c.get(i).map_or(0, |b| u64::from(*b));
        byte(0) | byte(1) << 8 | byte(2) << 16
    });
    for (out, value) in out
        .iter_mut()
        .zip(chunks.chain(givens.iter().map(|g| u64::from(*g))))
    {
        *out = (value * SCALE % P) as u32;
    }
    out
}

/// Step 4: the constraints at the out-of-domain point, in the spec's order, joined
/// with powers of `alpha`.
#[inline(never)]
fn constraints(trace: &[u32], givens: &[u8; CELLS], alpha: &Ext) -> Ext {
    let mut cells = [[0; 4]; CELLS];
    let mut sum = [0; 4];
    let mut constraint = |c: Ext| sum = add(&mul(&sum, alpha), &c);
    for (i, given) in givens.iter().enumerate() {
        let cell = scale(&element(trace, i), UNSCALE);
        let given = u64::from(*given);
        // given * (cell - given)
        constraint(scale(&add_base(&cell, P - given), given));
        // (cell - 1)(cell - 4) and (cell - 2)(cell - 3) are cell^2 - 5 cell + 4 and + 6.
        let square = mul(&cell, &add_base(&cell, P - 5));
        constraint(mul(&add_base(&square, 4), &add_base(&square, 6)));
        cells[i] = cell;
    }
    let mut group = |[a, b, c, d]: [usize; 4]| {
        let [a, b, c, d] = [&cells[a], &cells[b], &cells[c], &cells[d]];
        constraint(add_base(&add(&add(a, b), &add(c, d)), P - 10));
        constraint(add_base(&mul(&mul(a, b), &mul(c, d)), P - 24));
    };
    for i in 0..4 {
        let corner = (i / 2) * 8 + (i % 2) * 2;
        group([4 * i, 4 * i + 1, 4 * i + 2, 4 * i + 3]);
        group([i, i + 4, i + 8, i + 12]);
        group([corner, corner + 1, corner + 4, corner + 5]);
    }
    sum
}

/// The powers a fold by 8 needs: the challenge, its square and its fourth power.
type FoldPowers = [Ext; 3];

fn fold_powers(beta: &Ext) -> FoldPowers {
    let square = mul(beta, beta);
    [*beta, square, mul(&square, &square)]
}

/// Twice the value at beta of the line through (x, `low`) and (-x, `high`), for `factor` =
/// beta / x.
fn fold_2(low: &Ext, high: &Ext, factor: &Ext) -> Ext {
    let product = mul(&sub(low, high), factor);
    [
        (low[0] + high[0] + product[0]) % P,
        (low[1] + high[1] + product[1]) % P,
        (low[2] + high[2] + product[2]) % P,
        (low[3] + high[3] + product[3]) % P,
    ]
}

/// The value at beta of the polynomial of degree below 8 with these values on the points
/// x * r^i, r a generator of order 8, listed with the bits of i reversed.
#[inline(never)]
fn fold_8(values: &mut [Ext; 8], x_inverse: u64, beta: &FoldPowers) -> Ext {
    let mut x = x_inverse;
    let mut half = 4;
    for power in beta {
        for i in 0..half {
            let factor = scale(power, times(x, INVERSE_ROOTS_PER_LEVEL[half >> 1][i]) % P);
            values[i] = fold_2(&values[2 * i], &values[2 * i + 1], &factor);
        }
        x = times(x, x) % P;
        half /= 2;
    }
    const EIGHTH: u64 = inverse(8);
    scale(&values[0], EIGHTH)
}

/// `INVERSE_ROOTS` for 4 pairs, then their squares for 2 pairs and fourth powers for 1, at half
/// the number of pairs. Reversing the bits keeps the first ones of each list the same.
const INVERSE_ROOTS_PER_LEVEL: [[u64; 4]; 3] =
    [[1, 0, 0, 0], [1, INVERSE_ROOTS[1], 0, 0], INVERSE_ROOTS];

/// The quotient at the out-of-domain point: its 8 chunks belong to cosets whose 64th powers are
/// 3^64 times the 8th roots of one, so it is the value at zeta^64 / 3^64 of the polynomial
/// through the chunks' values on those roots.
#[inline(never)]
fn quotient(opened: &[u32], zeta_64: &Ext) -> Ext {
    const REVERSED: [usize; 8] = [0, 4, 2, 6, 1, 5, 3, 7];
    const UNSHIFT: u64 = inverse(power(SHIFT, 64));
    let mut values = [[0; 4]; 8];
    for (value, chunk) in values.iter_mut().zip(REVERSED) {
        let at = |k: usize| element(opened, QUOTIENT_AT + 8 * chunk + k);
        // Four opened values are the coefficients of 1, w, w^2 and w^3.
        let [a, b, c, d] = [at(0), at(1), at(2), at(3)];
        *value = [
            (a[0] + W * (b[3] + c[2] + d[1])) % P,
            (a[1] + b[0] + W * (c[3] + d[2])) % P,
            (a[2] + b[1] + c[0] + W * d[3]) % P,
            (a[3] + b[2] + c[1] + d[0]) % P,
        ];
    }
    fold_8(&mut values, 1, &fold_powers(&scale(zeta_64, UNSHIFT)))
}

/// Adds the sum of `powers[i] * values[i]` to `sum`, reduced every fourth term. Lengths are
/// multiples of 4. A value that is not canonical is reported in `bad`.
fn dot(powers: &[Ext], values: &[u32], sum: &mut Ext, bad: &mut bool) {
    let (powers, values) = (powers.as_chunks::<4>().0, values.as_chunks::<4>().0);
    for (p, v) in powers.iter().zip(values) {
        let v: [u64; 4] = [v[0].into(), v[1].into(), v[2].into(), v[3].into()];
        *bad |= v[0] >= P || v[1] >= P || v[2] >= P || v[3] >= P;
        for (k, sum) in sum.iter_mut().enumerate() {
            *sum += (times(p[0][k], v[0] % P)
                + times(p[1][k], v[1] % P)
                + times(p[2][k], v[2] % P)
                + times(p[3][k], v[3] % P))
                % P;
        }
    }
}

#[inline(never)]
fn gamma_powers(gamma: &Ext) -> [Ext; OPENED] {
    let mut out = [ONE; OPENED];
    for i in 1..OPENED {
        out[i] = mul(&out[i - 1], gamma);
    }
    out
}

/// Step 6: for each query, the sum over all opened columns of gamma^i * (value at zeta - value at the
/// query's point), which `divide` then divides by (zeta - point).
#[inline(never)]
fn reduce_openings(
    proof: &[u32],
    gamma: &Ext,
    out: &mut [Ext; QUERIES],
) -> Result<(), SudokuBountyError> {
    let powers = gamma_powers(gamma);
    let opened = part(proof, OPENED_AT, 4 * OPENED);
    let mut at_zeta = [0; 4];
    for (i, power) in powers.iter().enumerate() {
        at_zeta = add(&at_zeta, &mul(power, &element(opened, i)));
    }
    let mut bad = false;
    for (q, out) in out.iter_mut().enumerate() {
        let query = part(proof, QUERIES_AT + q * QUERY, QUERY);
        let mut sum = [0; 4];
        dot(&powers[..8], &query[..8], &mut sum, &mut bad);
        dot(
            &powers[TRACE_AT..QUOTIENT_AT],
            &query[16..36],
            &mut sum,
            &mut bad,
        );
        for chunk in 0..8 {
            dot(
                &powers[QUOTIENT_AT + 8 * chunk..QUOTIENT_AT + 8 * chunk + 8],
                &query[44 + 16 * chunk..52 + 16 * chunk],
                &mut sum,
                &mut bad,
            );
        }
        *out = sub(&at_zeta, &[sum[0] % P, sum[1] % P, sum[2] % P, sum[3] % P]);
    }
    if bad {
        return Err(INVALID);
    }
    Ok(())
}

/// Step 6: divides each query's sum by (zeta - its point), with one inversion for all.
#[inline(never)]
fn divide(
    sums: &mut [Ext; QUERIES],
    indices: &[u32; QUERIES],
    zeta: &Ext,
) -> Result<(), SudokuBountyError> {
    let mut differences = [ONE; QUERIES];
    let mut products = [ONE; QUERIES];
    let mut product = ONE;
    for q in 0..QUERIES {
        let mut point = SHIFT;
        for (bit, generator) in GENERATORS[1..].iter().enumerate() {
            if indices[q] >> bit & 1 == 1 {
                point = times(point, *generator) % P;
            }
        }
        differences[q] = add_base(zeta, P - point);
        products[q] = product;
        product = mul(&product, &differences[q]);
    }
    let mut inverse = invert(&product).ok_or(INVALID)?;
    for q in (0..QUERIES).rev() {
        sums[q] = mul(&sums[q], &mul(&inverse, &products[q]));
        inverse = mul(&inverse, &differences[q]);
    }
    Ok(())
}

/// The word where a folding round's siblings start within a query.
const fn siblings_at(round: usize) -> usize {
    172 + round * (28 + SALT)
}

/// Step 7: folds each query down to the constant final polynomial. Writes the value that enters each
/// round, which is part of that round's opened row.
#[inline(never)]
fn fold_queries(
    proof: &[u32],
    indices: &[u32; QUERIES],
    betas: &[Ext; 3],
    entering: &mut [[Ext; QUERIES]; 3],
) -> Result<(), SudokuBountyError> {
    let powers = [fold_powers(&betas[0]), fold_powers(&betas[1])];
    let last = element(part(proof, FINAL_AT, 4), 0);
    for q in 0..QUERIES {
        let query = part(proof, QUERIES_AT + q * QUERY, QUERY);
        let index = indices[q] as usize;
        // Inverses of the product of generators over the index's bits from 7, 6 and 3 on: the
        // points where the three groups start are powers of these.
        let over = |bits: core::ops::Range<usize>, start: u64| {
            bits.filter(|bit| index >> bit & 1 == 1)
                .fold(start, |x, bit| times(x, INVERSE_GENERATORS[bit + 1]) % P)
        };
        let from_7 = over(7..13, 1);
        let from_6 = over(6..7, from_7);
        let from_3 = over(3..6, from_6);
        let starts = [from_3, power(from_6, 8)];

        let mut position = index;
        for round in 0..2 {
            let siblings = &query[siblings_at(round)..siblings_at(round) + 28];
            canonical(siblings)?;
            let mut values = [[0; 4]; 8];
            for (i, value) in values.iter_mut().enumerate() {
                *value = match i.cmp(&(position & 7)) {
                    core::cmp::Ordering::Less => element(siblings, i),
                    core::cmp::Ordering::Equal => entering[round][q],
                    core::cmp::Ordering::Greater => element(siblings, i - 1),
                };
            }
            entering[round + 1][q] = fold_8(&mut values, starts[round], &powers[round]);
            position >>= 3;
        }

        let sibling = &query[siblings_at(2)..siblings_at(2) + 4];
        canonical(sibling)?;
        let (this, other) = (entering[2][q], element(sibling, 0));
        let (low, high) = if position & 1 == 0 {
            (this, other)
        } else {
            (other, this)
        };
        let factor = scale(&betas[2], power(from_7, 64));
        // `fold_2` gives twice the value.
        if fold_2(&low, &high, &factor) != add(&last, &last) {
            return Err(INVALID);
        }
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct Node {
    index: u32,
    digest: Digest,
}

/// Step 8: hashes a tree's opened rows up to its root. The digests a path needs and no other row gives
/// come from the proof: level by level, by ascending index.
///
/// `order` lists the queries by ascending index. A row's index is the query's shifted by `shift`.
#[inline(never)]
fn check_tree(
    order: &[u8; QUERIES],
    indices: &[u32; QUERIES],
    shift: usize,
    root: &[u32],
    digests: &mut core::slice::Iter<Digest>,
    leaf: impl Fn(usize) -> Digest,
) -> Result<(), SudokuBountyError> {
    let mut nodes = [Node {
        index: 0,
        digest: [0; 32],
    }; QUERIES];
    let mut count = 0;
    for q in order {
        let q = usize::from(*q);
        let node = Node {
            index: indices[q] >> shift,
            digest: leaf(q),
        };
        // Two queries with one row have to open the same row.
        if count > 0 && nodes[count - 1].index == node.index {
            if nodes[count - 1].digest != node.digest {
                return Err(INVALID);
            }
            continue;
        }
        nodes[count] = node;
        count += 1;
    }
    for _ in shift..LOG_DOMAIN {
        let (mut from, mut to) = (0, 0);
        while from < count {
            let node = &nodes[from];
            let index = node.index;
            let digest = if index & 1 == 0 && from + 1 < count && nodes[from + 1].index == index + 1
            {
                from += 1;
                hash(&[&node.digest, &nodes[from].digest])
            } else {
                let sibling = &digests.next().ok_or(WRONG_LENGTH)?[..];
                if index & 1 == 0 {
                    hash(&[&node.digest, sibling])
                } else {
                    hash(&[sibling, &node.digest])
                }
            };
            nodes[to] = Node {
                index: index >> 1,
                digest,
            };
            from += 1;
            to += 1;
        }
        count = to;
    }
    if nodes[0].digest[..] == *bytes(root) {
        Ok(())
    } else {
        Err(INVALID)
    }
}

#[inline(never)]
fn check_trees(
    proof: &[u32],
    indices: &[u32; QUERIES],
    entering: &[[Ext; QUERIES]; 3],
) -> Result<(), SudokuBountyError> {
    let mut order: [u8; QUERIES] = core::array::from_fn(|q| q as u8);
    for i in 1..QUERIES {
        let mut j = i;
        while j > 0 && indices[usize::from(order[j - 1])] > indices[usize::from(order[j])] {
            order.swap(j - 1, j);
            j -= 1;
        }
    }
    // Step 2 has checked that no word is left over.
    let (digests, _) = bytes(&proof[DIGESTS_AT..]).as_chunks::<32>();
    let mut digests = digests.iter();
    let query = |q: usize| part(proof, QUERIES_AT + q * QUERY, QUERY);
    let root = |at: usize| part(proof, at, 8);

    // The proof's roots are in the order trace, quotient, random; its rows start with random.
    let mut at = 0;
    for (words, root_at) in ROWS
        .into_iter()
        .zip([ROOTS_AT + 16, ROOTS_AT, ROOTS_AT + 8])
    {
        check_tree(&order, indices, 0, root(root_at), &mut digests, |q| {
            hash(&[bytes(&query(q)[at..at + words])])
        })?;
        at += words;
    }

    let mut shift = 0;
    for (round, log_arity) in FOLDS.into_iter().enumerate() {
        let position = shift;
        shift += log_arity;
        let siblings = 4 * ((1 << log_arity) - 1);
        let root_at = FOLD_ROOTS_AT + 8 * round;
        check_tree(&order, indices, shift, root(root_at), &mut digests, |q| {
            let row = &query(q)[siblings_at(round)..siblings_at(round) + siblings + SALT];
            let own = 4 * (indices[q] as usize >> position & ((1 << log_arity) - 1));
            let entering = entering[round][q].map(|c| c as u32);
            hash(&[bytes(&row[..own]), bytes(&entering), bytes(&row[own..])])
        })?;
    }
    if digests.next().is_some() {
        return Err(WRONG_LENGTH);
    }
    Ok(())
}

/// Whether `proof` proves the statement of spec 15.3 for this wallet and these
/// givens.
pub fn verify(
    parameters: &Parameters<'_>,
    wallet: &[u8; 32],
    givens: &[u8; CELLS],
    proof: &[u8],
) -> ProgramResult {
    let proof = words(proof).ok_or(WRONG_LENGTH)?;
    if proof.len() < DIGESTS_AT || !(proof.len() - DIGESTS_AT).is_multiple_of(8) {
        return Err(WRONG_LENGTH.into());
    }

    // Step 3.
    let opened = part(proof, OPENED_AT, 4 * OPENED);
    canonical(opened)?;
    canonical(part(proof, FINAL_AT, 5))?;

    // Step 4.
    let root = |index: usize| bytes(part(proof, ROOTS_AT + 8 * index, 8));
    let inputs = public_inputs(wallet, givens);
    let mut transcript = Transcript {
        digest: hash(&[parameters.stark, root(0), bytes(&inputs)]),
        read: 0,
    };
    let alpha = transcript.challenge();
    transcript.absorb([root(1), root(2)]);
    let zeta = transcript.challenge();
    check_constraints(opened, givens, &alpha, &zeta)?;

    // Step 5.
    transcript.absorb([parameters.pcs, bytes(opened)]);
    let gamma = transcript.challenge();
    let mut betas = [[0; 4]; 3];
    for (round, beta) in betas.iter_mut().enumerate() {
        let fixed: &[u8] = if round == 0 { parameters.fri } else { &[] };
        transcript.absorb([fixed, bytes(part(proof, FOLD_ROOTS_AT + 8 * round, 8))]);
        *beta = transcript.challenge();
    }
    transcript.absorb([bytes(part(proof, FINAL_AT, 4)), &[]]);
    transcript.absorb([bytes(part(proof, WITNESS_AT, 1)), &[]]);
    if transcript.next() & ((1 << GRINDING) - 1) != 0 {
        return Err(INVALID.into());
    }
    // No number is skipped here, unlike in a challenge.
    let indices: [u32; QUERIES] =
        core::array::from_fn(|_| transcript.next() & ((1 << LOG_DOMAIN) - 1));

    // Steps 6 to 8.
    let mut entering = [[[0; 4]; QUERIES]; 3];
    reduce_openings(proof, &gamma, &mut entering[0])?;
    divide(&mut entering[0], &indices, &zeta)?;
    fold_queries(proof, &indices, &betas, &mut entering)?;
    Ok(check_trees(proof, &indices, &entering)?)
}

/// Step 4: `zeta` is not in the trace's domain, and the joined constraints are the
/// quotient times the polynomial that vanishes on it.
fn check_constraints(
    opened: &[u32],
    givens: &[u8; CELLS],
    alpha: &Ext,
    zeta: &Ext,
) -> Result<(), SudokuBountyError> {
    let mut zeta_64 = *zeta;
    for _ in 0..LOG_ROWS {
        zeta_64 = mul(&zeta_64, &zeta_64);
    }
    let vanishing = add_base(&zeta_64, P - 1);
    if vanishing == [0; 4] {
        return Err(INVALID);
    }
    let joined = constraints(&opened[4 * TRACE_AT..4 * QUOTIENT_AT], givens, alpha);
    if scale(&joined, SCALE) != mul(&quotient(opened, &zeta_64), &vanishing) {
        return Err(INVALID);
    }
    Ok(())
}

/// `words` and `bytes` read a word as the machine stores it.
const _: () = assert!(cfg!(target_endian = "little"));
