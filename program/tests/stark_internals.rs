//! The steps of the STARK verifier on their own, against references written with Plonky3's
//! field types (spec 15.17, "Arithmetic" and "Transcript"): its extension field, the
//! constraints at the out-of-domain point, the quotient, the folding, the opening reduction,
//! the transcript, and the two checks that no proof can reach: `zeta^64 = 1` and a zero
//! distance between `zeta` and a query's point. The verifier's source file is compiled in
//! `plonk-hash-recording` with its private items public, its text otherwise unchanged
//! (`build.rs` there). Also the length boundary of each `unsafe` block.
#![allow(
    clippy::assertions_on_constants,
    clippy::useless_conversion,
    clippy::needless_range_loop,
    clippy::unnecessary_cast,
    clippy::manual_is_multiple_of
)]

mod stark_support;

use p3_field::{
    extension::BinomialExtensionField, BasedVectorSpace, Field, PrimeCharacteristicRing,
    PrimeField32, TwoAdicField,
};
use p3_koala_bear::KoalaBear;
use plonk_hash_recording::admission::proof::stark_exposed as v;
use stark_support::*;

type Val = KoalaBear;
type Ext = BinomialExtensionField<Val, 4>;

/// A small deterministic source of numbers, spread over the whole field and its ends.
struct Noise(u64);

impl Noise {
    fn word(&mut self) -> u32 {
        self.0 += 1;
        let h = sha(&[&self.0.to_le_bytes()]);
        let n = u32::from_le_bytes(h[..4].try_into().unwrap());
        match self.0 % 7 {
            0 => P - 1,
            1 => 0,
            2 => 1,
            _ => n % P,
        }
    }
    fn ext(&mut self) -> [u64; 4] {
        std::array::from_fn(|_| u64::from(self.word()))
    }
}

fn val(a: u64) -> Val {
    Val::from_u32(a as u32)
}

fn ext(a: &[u64; 4]) -> Ext {
    Ext::from_basis_coefficients_fn(|i| val(a[i]))
}

fn back(e: Ext) -> [u64; 4] {
    let c: &[Val] = e.as_basis_coefficients_slice();
    std::array::from_fn(|i| u64::from(c[i].as_canonical_u32()))
}

/// The element a word stands for: words are `a * 2^32 mod P`.
fn unscale(w: u32) -> Val {
    Val::from_u32(w) * Val::from_u64(1 << 32).inverse()
}

fn unscaled_ext(words: &[u32]) -> Ext {
    Ext::from_basis_coefficients_fn(|i| unscale(words[i]))
}

fn scaled_back(e: Ext) -> [u64; 4] {
    let c: &[Val] = e.as_basis_coefficients_slice();
    std::array::from_fn(|i| u64::from(scaled((c[i]).as_canonical_u32())))
}

fn words_of(noise: &mut Noise, n: usize) -> Vec<u32> {
    (0..n).map(|_| noise.word()).collect()
}

fn t13() -> Val {
    Val::two_adic_generator(13)
}

#[test]
fn the_constants_are_those_of_the_spec() {
    assert_eq!(v::P, 0x7f00_0001);
    assert_eq!(Val::ORDER_U32, 0x7f00_0001);
    assert_eq!(v::SCALE, (1u64 << 32) % v::P);
    assert_eq!(v::times(v::SCALE, v::UNSCALE) % v::P, 1);
    assert_eq!(v::SHIFT, 3);
    assert_eq!(v::W, 3);
    assert_eq!(
        (v::QUERIES, v::LOG_ROWS, v::LOG_DOMAIN, v::GRINDING),
        (22, 6, 13, 16)
    );
    assert_eq!((v::OPENED, v::PUBLIC_INPUTS, v::CELLS), (92, 27, 16));
    assert_eq!((v::STARK_LEN, v::PCS_LEN, v::FRI_LEN), (268, 364, 220));
    assert_eq!(v::ROWS, [16, 28, 128]);
    assert_eq!(v::FOLDS, [3, 3, 1]);
    assert_eq!(v::SALT, 8);
    // The layout of the proof, in words.
    assert_eq!(
        (
            v::ROOTS_AT,
            v::OPENED_AT,
            v::FOLD_ROOTS_AT,
            v::FINAL_AT,
            v::WITNESS_AT,
            v::QUERIES_AT,
            v::DIGESTS_AT
        ),
        (
            0,
            OPENED_AT,
            FOLD_ROOTS_AT,
            FINAL_AT,
            WITNESS_AT,
            QUERIES_AT,
            DIGESTS_AT
        )
    );
    assert_eq!(v::QUERY, QUERY_WORDS);
    assert_eq!(4 * v::DIGESTS_AT, 24_212);
    // Each query's rows and folding rounds fill its 256 words.
    assert_eq!(
        v::ROWS.iter().sum::<usize>(),
        172,
        "the rows, each with its salt of 8"
    );
    assert_eq!(v::ROWS, [8 + v::SALT, 20 + v::SALT, 8 * (8 + v::SALT)]);
    assert_eq!(v::siblings_at(0), 172);
    assert_eq!(v::siblings_at(1), 172 + 36);
    assert_eq!(v::siblings_at(2), 172 + 72);
    assert_eq!(v::siblings_at(2) + 4 + v::SALT, v::QUERY);
    // The prime is below 2^31, so four products of reduced elements fit 64 bits.
    assert!(4 * u128::from(v::P - 1) * u128::from(v::P - 1) < 1 << 64);
}

#[test]
fn the_generators_are_those_of_plonky3_and_of_the_spec() {
    // `t` is 0x6ac49f88, of order 2^24, raised to the power 2^11.
    let order_24 = Val::from_u32(0x6ac4_9f88);
    assert_eq!(order_24, Val::two_adic_generator(24));
    assert_eq!(
        order_24.exp_power_of_2(23) + Val::ONE,
        Val::ZERO,
        "order 2^24"
    );
    for k in 0..=13usize {
        let g = Val::two_adic_generator(k);
        assert_eq!(
            u64::from(g.as_canonical_u32()),
            v::GENERATORS[k],
            "order 2^{k}"
        );
        assert_eq!(
            u64::from(g.inverse().as_canonical_u32()),
            v::INVERSE_GENERATORS[k],
            "inverse, order 2^{k}"
        );
        if k > 0 {
            assert_ne!(g.exp_power_of_2(k - 1), Val::ONE, "order is exactly 2^{k}");
        }
        assert_eq!(g.exp_power_of_2(k), Val::ONE);
    }
    assert_eq!(t13(), order_24.exp_power_of_2(0).exp_u64(1 << 11));
    // The four inverse roots: 1, w^2, w, w^3 for w the inverse of the order-8 generator.
    let w = Val::two_adic_generator(3).inverse();
    let expected = [Val::ONE, w * w, w, w * w * w];
    for (i, e) in expected.iter().enumerate() {
        assert_eq!(
            u64::from(e.as_canonical_u32()),
            v::INVERSE_ROOTS[i],
            "inverse root {i}"
        );
    }
    // The shift is a generator of the field: 3 is not a square.
    assert_eq!(
        Val::from_u32(3).exp_u64((u64::from(Val::ORDER_U32) - 1) / 2),
        -Val::ONE
    );
}

#[test]
fn the_extension_arithmetic_is_plonky3s() {
    let mut noise = Noise(1);
    for _ in 0..300 {
        let (a, b) = (noise.ext(), noise.ext());
        let (ea, eb) = (ext(&a), ext(&b));
        assert_eq!(v::mul(&a, &b), back(ea * eb), "mul {a:?} {b:?}");
        assert_eq!(v::add(&a, &b), back(ea + eb), "add");
        assert_eq!(v::sub(&a, &b), back(ea - eb), "sub");
        let s = u64::from(noise.word());
        assert_eq!(v::scale(&a, s), back(ea * val(s)), "scale");
        let base = u64::from(noise.word());
        assert_eq!(v::add_base(&a, base), back(ea + val(base)), "add_base");
        // `add_base` accepts any number up to `P`.
        assert_eq!(v::add_base(&a, v::P), back(ea));
        match v::invert(&a) {
            Some(i) => assert_eq!(i, back(ea.inverse()), "invert {a:?}"),
            None => assert_eq!(a, [0; 4]),
        }
    }
    // Zero has no inverse; the ends of the field and the roots of the extension do.
    assert_eq!(v::invert(&[0; 4]), None);
    for a in [
        [1, 0, 0, 0],
        [v::P - 1, 0, 0, 0],
        [0, 1, 0, 0],
        [0, 0, 0, 1],
        [v::P - 1; 4],
    ] {
        assert_eq!(v::invert(&a), Some(back(ext(&a).inverse())), "{a:?}");
        assert_eq!(v::mul(&a, &v::invert(&a).unwrap()), [1, 0, 0, 0]);
    }
    // w^4 = 3.
    let w = [0, 1, 0, 0];
    let w2 = v::mul(&w, &w);
    assert_eq!(v::mul(&w2, &w2), [3, 0, 0, 0]);
}

#[test]
fn a_product_over_64_bits_fails_a_debug_assertion() {
    assert!(cfg!(debug_assertions));
    // Reduced elements fit.
    assert_eq!(v::times(v::P - 1, v::P - 1), (v::P - 1) * (v::P - 1));
    assert_eq!(v::times(0xffff_ffff, 0xffff_ffff), 0xffff_fffe_0000_0001);
    // A product that does not fit panics in a debug build.
    for (a, b) in [(1u64 << 32, 1 << 32), (u64::MAX, 2), (1 << 63, 2)] {
        assert!(
            std::panic::catch_unwind(|| v::times(a, b)).is_err(),
            "{a} * {b}"
        );
    }
    // The inverse and the power of the field, through it.
    assert_eq!(v::power(2, 31) % v::P, (1u64 << 31) % v::P);
    for a in [1u64, 2, 3, u64::from(v::P) - 1, 0x1234_5678] {
        assert_eq!(v::times(v::inverse(a), a) % v::P, 1);
    }
}

#[test]
fn the_public_inputs_are_the_wallet_in_chunks_of_three_bytes_and_the_givens_scaled() {
    for n in 0..6u8 {
        let board = &boards()[usize::from(n) % 4];
        let (wallet, givens) = (wallet(n), board.givens);
        let expected: Vec<u32> = public_inputs(&wallet, &givens)
            .into_iter()
            .map(scaled)
            .collect();
        assert_eq!(v::public_inputs(&wallet, &givens).to_vec(), expected);
    }
    // The last chunk has two bytes; a wallet of all ones gives 2^24 - 1 ten times and 2^16 - 1.
    let all = public_inputs(&[0xff; 32], &[0; 16]);
    assert_eq!(&all[..10], &[0xff_ffff; 10]);
    assert_eq!(all[10], 0xffff);
    assert!(all[..11].iter().all(|a| *a < P), "every chunk is below P");
}

/// The constraints of spec 15.17, in its order, at a point, joined with `alpha`.
fn reference_constraints(cells: &[Ext; 16], givens: &[u8; 16], alpha: Ext) -> Ext {
    let mut all = vec![];
    for (c, g) in cells.iter().zip(givens) {
        let g = Ext::from_u8(*g);
        all.push(g * (*c - g));
        all.push((1..=4u8).map(|n| *c - Ext::from_u8(n)).product());
    }
    for i in 0..4usize {
        let (r, c) = (2 * (i / 2), 2 * (i % 2));
        let groups = [
            [4 * i, 4 * i + 1, 4 * i + 2, 4 * i + 3],
            [i, i + 4, i + 8, i + 12],
            [
                4 * r + c,
                4 * r + c + 1,
                4 * (r + 1) + c,
                4 * (r + 1) + c + 1,
            ],
        ];
        for g in groups {
            let cs = g.map(|k| cells[k]);
            all.push(cs.into_iter().sum::<Ext>() - Ext::from_u8(10));
            all.push(cs.into_iter().product::<Ext>() - Ext::from_u8(24));
        }
    }
    assert_eq!(all.len(), 56);
    all.into_iter().fold(Ext::ZERO, |sum, c| sum * alpha + c)
}

fn trace_words(cells: &[[u32; 4]; 16], masks: &mut Noise) -> Vec<u32> {
    // 16 cells, then 4 masks, each an extension element of four words, as scaled words.
    let mut out: Vec<u32> = cells.iter().flatten().copied().collect();
    out.extend(words_of(masks, 16));
    out
}

#[test]
fn the_constraints_at_the_out_of_domain_point_are_those_of_the_spec_in_its_order() {
    let mut noise = Noise(7);
    for round in 0..60 {
        let givens: [u8; 16] = std::array::from_fn(|_| (noise.word() % 6) as u8);
        let cells_words: [[u32; 4]; 16] =
            std::array::from_fn(|_| std::array::from_fn(|_| noise.word()));
        let trace = trace_words(&cells_words, &mut noise);
        let alpha = noise.ext();
        let cells: [Ext; 16] = std::array::from_fn(|i| unscaled_ext(&cells_words[i]));
        let expected = reference_constraints(&cells, &givens, ext(&alpha));
        assert_eq!(
            v::constraints(&trace, &givens, &alpha),
            back(expected),
            "round {round}"
        );
    }
}

#[test]
fn each_constraint_has_its_own_power_of_alpha_and_a_valid_grid_gives_zero() {
    // A grid of the spec, as constants. The masks are free.
    let board = &boards()[0];
    let to_words = |grid: &[u8; 16]| -> Vec<u32> {
        let mut noise = Noise(99);
        let mut out: Vec<u32> = grid
            .iter()
            .flat_map(|c| [scaled(u32::from(*c)), 0, 0, 0])
            .collect();
        out.extend(words_of(&mut noise, 16));
        out
    };
    let alpha = [5u64, 6, 7, 8];
    let solved = to_words(&board.solution);
    assert_eq!(v::constraints(&solved, &board.givens, &alpha), [0; 4]);
    // One given changed to a different value: exactly that constraint is violated, the first
    // of the cell's two, whose power of alpha is that of its position.
    for cell in 0..16 {
        let mut givens = board.givens;
        givens[cell] = if givens[cell] == board.solution[cell] {
            0
        } else {
            board.solution[cell]
        };
        // A given different from its cell, both in 1..=4: only `given * (cell - given)`.
        let wrong = (board.solution[cell] % 4) + 1;
        givens[cell] = wrong;
        let value = v::constraints(&solved, &givens, &alpha);
        let violated =
            Ext::from_u8(wrong) * (Ext::from_u8(board.solution[cell]) - Ext::from_u8(wrong));
        // The given constraint of cell i is number 2 i of 56; the last has the factor 1.
        let power = ext(&alpha).exp_u64((55 - 2 * cell) as u64);
        assert_eq!(value, back(violated * power), "given of cell {cell}");
    }
}

/// An opened region with a grid as the trace, and anything in the rest.
fn opened_for(grid: &[u8; 16], noise: &mut Noise) -> Vec<u32> {
    let mut opened = words_of(noise, 4 * 92);
    for (i, c) in grid.iter().enumerate() {
        let at = 4 * (8 + i);
        opened[at..at + 4].copy_from_slice(&[scaled(u32::from(*c)), 0, 0, 0]);
    }
    opened
}

fn ord_ext(coeffs: [u32; 4]) -> [u64; 4] {
    coeffs.map(u64::from)
}

#[test]
fn zeta_in_the_trace_domain_is_refused_even_when_every_constraint_holds() {
    // `zeta^64 = 1`: the quotient is then multiplied by zero and any quotient fits a trace
    // that satisfies the constraints. No proof can have it (the chance is below 2^-80).
    let board = &boards()[0];
    let mut noise = Noise(3);
    let opened = opened_for(&board.solution, &mut noise);
    let alpha = [11u64, 12, 13, 14];
    let roots: Vec<[u64; 4]> = (0..64)
        .map(|k| {
            [
                u64::from(Val::two_adic_generator(6).exp_u64(k).as_canonical_u32()),
                0,
                0,
                0,
            ]
        })
        .collect();
    for zeta in &roots {
        assert_eq!(
            v::check_constraints(&opened, &board.givens, &alpha, zeta),
            Err(v::INVALID),
            "zeta {zeta:?}"
        );
    }
    // Every 64th root of one in the extension, too: w^16 has w^64 = 3^16, not one, but the
    // sixth power of a 384th root does: a root of the polynomial x^64 - 1 of the extension
    // that is not in the field does not exist beside the field's own (they split), so take
    // the roots as they are.
    let one = [1u64, 0, 0, 0];
    assert_eq!(
        v::check_constraints(&opened, &board.givens, &alpha, &one),
        Err(v::INVALID)
    );
    // Just outside the domain, with a quotient of zero and a valid trace, the check passes.
    let mut zero_quotient = opened.clone();
    for w in &mut zero_quotient[4 * 28..] {
        *w = 0;
    }
    for zeta in [[2u64, 0, 0, 0], [0, 1, 0, 0], [5, 6, 7, 8]] {
        assert_eq!(
            v::check_constraints(&zero_quotient, &board.givens, &alpha, &zeta),
            Ok(()),
            "{zeta:?}"
        );
    }
    // A quotient that is not zero for a valid trace is refused, in each of its 8 chunks.
    for chunk in 0..8 {
        let mut other = zero_quotient.clone();
        other[4 * (28 + 8 * chunk)] = scaled(1);
        assert_eq!(
            v::check_constraints(&other, &board.givens, &alpha, &[2, 0, 0, 0]),
            Err(v::INVALID),
            "chunk {chunk}"
        );
    }
    // A trace that breaks a constraint, with the quotient that fits it, is accepted by this
    // step alone: the folding refuses it later. The step compares the same value the spec
    // gives: joined constraints = quotient times (zeta^64 - 1).
    let mut bad = board.solution;
    bad[3] = 2;
    let mut opened = opened_for(&bad, &mut noise);
    let zeta = ord_ext([9, 8, 7, 6]);
    let cells: [Ext; 16] = std::array::from_fn(|i| Ext::from_u8(bad[i]));
    let joined = reference_constraints(&cells, &board.givens, ext(&alpha));
    let vanishing = ext(&zeta).exp_power_of_2(6) - Ext::ONE;
    let quotient = joined * vanishing.inverse();
    // All eight chunks hold the same value `q` on the roots of unity, and so the polynomial
    // through them is constant: the quotient at zeta is q.
    let q = scaled_back(quotient);
    for chunk in 0..8 {
        // The chunk is a + b w + c w^2 + d w^3 with a the element and b, c, d zero.
        let at = 4 * (28 + 8 * chunk);
        opened[at..at + 4].copy_from_slice(&q.map(|c| c as u32));
        for k in 1..4 {
            opened[at + 4 * k..at + 4 * k + 4].copy_from_slice(&[0; 4]);
        }
    }
    assert_eq!(
        v::check_constraints(&opened, &board.givens, &alpha, &zeta),
        Ok(())
    );
    let mut wrong = opened.clone();
    wrong[4 * 28] = (wrong[4 * 28] + 1) % P;
    assert_eq!(
        v::check_constraints(&wrong, &board.givens, &alpha, &zeta),
        Err(v::INVALID)
    );
}

#[test]
fn the_quotient_is_the_value_at_zeta_64_over_3_64_of_the_polynomial_through_the_chunks() {
    let mut noise = Noise(21);
    let u = Val::two_adic_generator(3);
    // `t^(2^10)` is the order-8 generator.
    assert_eq!(t13().exp_power_of_2(10), u);
    for _ in 0..30 {
        let opened = words_of(&mut noise, 4 * 92);
        let zeta64 = noise.ext();
        // The chunk's four values a, b, c, d at zeta are extension elements (four words
        // each): the chunk is a + b w + c w^2 + d w^3 for w the generator of the extension.
        let w = Ext::from_basis_coefficients_fn(|i| if i == 1 { Val::ONE } else { Val::ZERO });
        let chunk = |k: usize| -> Ext {
            let at = |j: usize| {
                let e = 28 + 8 * k + j;
                unscaled_ext(&opened[4 * e..4 * e + 4])
            };
            at(0) + at(1) * w + at(2) * w * w + at(3) * w * w * w
        };
        let points: Vec<Val> = (0..8u64).map(|k| u.exp_u64(k)).collect();
        // Lagrange interpolation through (u^k, chunk k), evaluated at y.
        let y = ext(&zeta64) * Ext::from(Val::from_u32(3).exp_u64(64).inverse());
        let mut sum = Ext::ZERO;
        for k in 0..8 {
            let mut term = chunk(k);
            for j in 0..8 {
                if j != k {
                    term = term
                        * (y - Ext::from(points[j]))
                        * Ext::from(points[k] - points[j]).inverse();
                }
            }
            sum += term;
        }
        // The function's result is in the form of the proof's words, scaled.
        assert_eq!(
            v::quotient(&opened, &zeta64),
            scaled_back(sum),
            "zeta^64 {zeta64:?}"
        );
    }
    // A constant: all eight chunks the same value give that value at any point.
    let mut opened = vec![0u32; 4 * 92];
    for k in 0..8 {
        opened[4 * (28 + 8 * k)..4 * (28 + 8 * k) + 4].copy_from_slice(&[
            scaled(7),
            scaled(1),
            0,
            scaled(2),
        ]);
    }
    assert_eq!(
        v::quotient(&opened, &[5, 5, 5, 5]),
        [
            u64::from(scaled(7)),
            u64::from(scaled(1)),
            0,
            u64::from(scaled(2))
        ]
    );
}

#[test]
fn the_folding_is_the_value_at_beta_of_the_polynomial_through_the_points() {
    let mut noise = Noise(33);
    let u = Val::two_adic_generator(3);
    let rev3 = |j: u64| (j & 1) << 2 | (j & 2) | (j >> 2 & 1);
    for _ in 0..40 {
        let coeffs: Vec<Ext> = (0..8).map(|_| ext(&noise.ext())).collect();
        let x = val(u64::from(noise.word()).max(1));
        let beta = noise.ext();
        let poly = |p: Ext| coeffs.iter().rev().fold(Ext::ZERO, |s, c| s * p + *c);
        let values: [[u64; 4]; 8] =
            std::array::from_fn(|j| back(poly(Ext::from(x * u.exp_u64(rev3(j as u64))))));
        let mut copy = values;
        let x_inverse = u64::from(x.inverse().as_canonical_u32());
        let folded = v::fold_8(&mut copy, x_inverse, &v::fold_powers(&beta));
        assert_eq!(folded, back(poly(ext(&beta))), "fold by 8 at x = {x:?}");
    }
    // Fold by 2: twice the value at beta of the line through (x, low) and (-x, high).
    for _ in 0..100 {
        let (low, high) = (noise.ext(), noise.ext());
        let x = val(u64::from(noise.word()).max(1));
        let beta = ext(&noise.ext());
        let line = |p: Ext| {
            let slope = (ext(&low) - ext(&high)) * Ext::from(x.double().inverse());
            (ext(&low) + ext(&high)) * Ext::from(Val::TWO.inverse()) + slope * p
        };
        let factor = back(beta * Ext::from(x.inverse()));
        assert_eq!(v::fold_2(&low, &high, &factor), back(line(beta).double()));
    }
}

#[test]
fn the_reduction_of_the_openings_is_the_sum_over_the_columns_of_gamma_to_the_i() {
    let mut noise = Noise(55);
    let mut proof = words_of(&mut noise, DIGESTS_AT);
    let gamma = noise.ext();
    let mut out = [[0u64; 4]; 22];
    v::reduce_openings(&proof, &gamma, &mut out).unwrap();
    let g = ext(&gamma);
    let opened = |i: usize| unscaled_ext(&proof[OPENED_AT + 4 * i..OPENED_AT + 4 * i + 4]);
    let base = |q: usize, w: usize| unscale(proof[QUERIES_AT + q * QUERY_WORDS + w]);
    for q in 0..22 {
        let mut sum = Ext::ZERO;
        for i in 0..92 {
            // Which of the query's words holds the value of column `i`: the random
            // polynomial's 8, then the trace's 20 after 8 of salt, then the chunks'.
            let w = match i {
                0..=7 => i,
                8..=27 => 16 + (i - 8),
                _ => 44 + 16 * ((i - 28) / 8) + (i - 28) % 8,
            };
            sum += g.exp_u64(i as u64) * (opened(i) - Ext::from(base(q, w)));
        }
        assert_eq!(out[q], scaled_back(sum), "query {q}");
    }
    // A word that is not below P is reported and no other.
    proof[QUERIES_AT + 5 * QUERY_WORDS + 3] = P;
    assert_eq!(
        v::reduce_openings(&proof, &gamma, &mut out),
        Err(v::INVALID)
    );
    proof[QUERIES_AT + 5 * QUERY_WORDS + 3] = 1;
    proof[QUERIES_AT + 5 * QUERY_WORDS + 9] = u32::MAX; // a salt: no check here
    assert_eq!(v::reduce_openings(&proof, &gamma, &mut out), Ok(()));
    let powers = v::gamma_powers(&gamma);
    assert_eq!(powers[0], [1, 0, 0, 0]);
    assert_eq!(powers[91], back(g.exp_u64(91)));
}

#[test]
fn the_division_by_the_distance_from_zeta_to_a_query_point_and_its_zero() {
    let mut noise = Noise(77);
    let point = |q: u32| -> Val {
        // The point of query `q` is 3 * t^r, r the 13 bits of q in reverse order.
        let r = (q.reverse_bits() >> 19) as u64;
        Val::from_u32(3) * t13().exp_u64(r)
    };
    let indices: [u32; 22] = std::array::from_fn(|i| match i {
        0 => 0,
        1 => 8191,
        2 => 1,
        3 => 4096,
        _ => (noise.word() & 0x1fff) as u32,
    });
    let sums: [[u64; 4]; 22] = std::array::from_fn(|_| noise.ext());
    let zeta = noise.ext();
    let mut out = sums;
    v::divide(&mut out, &indices, &zeta).unwrap();
    for q in 0..22 {
        let distance = ext(&zeta) - Ext::from(point(indices[q]));
        assert_eq!(
            out[q],
            back(ext(&sums[q]) * distance.inverse()),
            "query {q}"
        );
    }
    // Zeta at a query's point makes one distance zero: refused, for every query in turn
    // and for the first and the last of the list.
    for q in [0usize, 1, 5, 10, 21] {
        let zeta = [u64::from(point(indices[q]).as_canonical_u32()), 0, 0, 0];
        let mut out = sums;
        assert_eq!(
            v::divide(&mut out, &indices, &zeta),
            Err(v::INVALID),
            "query {q}"
        );
    }
    // Two queries of one point are one point: the same distance twice is fine.
    let twice = {
        let mut i = indices;
        i[7] = i[3];
        i
    };
    let mut out = sums;
    assert_eq!(v::divide(&mut out, &twice, &zeta), Ok(()));
    assert_eq!(out[3], {
        let d = ext(&zeta) - Ext::from(point(twice[3]));
        back(ext(&sums[3]) * d.inverse())
    });
    assert_eq!(out[7], {
        let d = ext(&zeta) - Ext::from(point(twice[7]));
        back(ext(&sums[7]) * d.inverse())
    });
}

#[test]
fn the_transcript_reads_from_the_end_of_the_state_and_skips_only_for_challenges() {
    let state: [u8; 32] = std::array::from_fn(|i| i as u8 + 1);
    let mut t = v::Transcript {
        digest: state,
        read: 0,
    };
    // Eight numbers, big-endian, from the end, four bytes at a time.
    for k in 1..=8usize {
        let at = 32 - 4 * k;
        assert_eq!(
            t.next(),
            u32::from_be_bytes(state[at..at + 4].try_into().unwrap())
        );
    }
    // The ninth number comes from the hash of the state.
    let next = sha(&[&state]);
    assert_eq!(
        t.next(),
        u32::from_be_bytes(next[28..32].try_into().unwrap())
    );
    assert_eq!(t.digest, next);
    // A challenge takes the low 31 bits of each number and skips one that is not below P.
    let mut digest = [0u8; 32];
    // From the end: 0xffffffff (skipped), 0x7f000001 (skipped), 0x7f000000 (below), 1, 2, 3.
    let numbers = [0xffff_ffffu32, 0x7f00_0001, 0x7f00_0000, 1, 2, 3, 4, 5];
    for (k, n) in numbers.iter().enumerate() {
        digest[32 - 4 * (k + 1)..32 - 4 * k].copy_from_slice(&n.to_be_bytes());
    }
    let mut t = v::Transcript { digest, read: 0 };
    assert_eq!(t.challenge(), [0x7f00_0000, 1, 2, 3]);
    assert_eq!(t.read, 6);
    // The number of 0xffffffff is the position's too: not skipped there.
    let mut t = v::Transcript { digest, read: 0 };
    assert_eq!(t.next(), 0xffff_ffff);
    assert_eq!(t.next(), 0x7f00_0001);
    // Absorbing hashes the state and the two parts in one hash and starts reading again.
    let mut t = v::Transcript { digest, read: 5 };
    t.absorb([&[1, 2, 3], &[4]]);
    assert_eq!(t.digest, sha(&[&digest, &[1, 2, 3], &[4]]));
    assert_eq!(t.read, 0);
    let mut t = v::Transcript { digest, read: 3 };
    t.absorb([&[], &[]]);
    assert_eq!(t.digest, sha(&[&digest]));
}

#[test]
fn the_canonical_check_refuses_every_word_from_p_up_and_only_those() {
    assert_eq!(v::canonical(&[]), Ok(()));
    assert_eq!(v::canonical(&[0, 1, P - 1]), Ok(()));
    for bad in [P, P + 1, 0x8000_0000, u32::MAX] {
        assert_eq!(v::canonical(&[0, bad, 0]), Err(v::INVALID), "{bad:#x}");
        assert_eq!(v::canonical(&[bad]), Err(v::INVALID));
        assert_eq!(v::canonical(&[1, 2, 3, bad]), Err(v::INVALID));
    }
}

// ---------------------------------------------------------------------------
// The two `unsafe` blocks, at their length boundaries.
// ---------------------------------------------------------------------------

#[test]
fn bytes_of_words_has_four_times_the_length_at_every_boundary() {
    // `bytes`: one word short of nothing, exact and one more, and a large slice.
    for n in [0usize, 1, 2, 3, 7, 8, 9, 100, 6053] {
        let words: Vec<u32> = (0..n as u32)
            .map(|i| i.wrapping_mul(0x0101_0101) ^ 0xa5)
            .collect();
        let bytes = v::bytes(&words);
        assert_eq!(bytes.len(), 4 * n, "{n} words");
        let expected: Vec<u8> = words.iter().flat_map(|w| w.to_le_bytes()).collect();
        assert_eq!(bytes, expected.as_slice(), "{n} words");
    }
    // A sub-slice that starts in the middle.
    let words = [1u32, 2, 3, 4];
    assert_eq!(v::bytes(&words[1..3]), &[2, 0, 0, 0, 3, 0, 0, 0]);
    assert_eq!(v::bytes(&words[4..]), &[] as &[u8]);
}

#[test]
fn words_of_bytes_is_whole_and_aligned_or_nothing_at_every_boundary() {
    let buffer: Vec<u8> = (0..64u32).map(|i| (i * 7 + 1) as u8).collect();
    let base = (4 - buffer.as_ptr() as usize % 4) % 4;
    for offset in 0..4usize {
        let start = base + offset;
        for length in [0usize, 1, 3, 4, 5, 7, 8, 9, 31, 32, 33] {
            let slice = &buffer[start..start + length];
            let got = v::words(slice);
            let expected = (offset == 0 && length % 4 == 0).then(|| {
                slice
                    .chunks(4)
                    .map(|c| u32::from_le_bytes(c.try_into().unwrap()))
                    .collect::<Vec<u32>>()
            });
            assert_eq!(
                got.map(<[u32]>::to_vec),
                expected,
                "offset {offset} length {length}"
            );
        }
    }
}

#[test]
fn the_verifier_reads_the_lengths_around_a_valid_proof_the_minimum_and_the_maximum() {
    // The verifier's own use of both `unsafe` blocks, at the lengths that matter: the length
    // of a valid proof and one byte and one word either side; 24,212 bytes, the least a
    // proof can have, and one byte and one word either side; 48,660, the most, and the same.
    // Only the valid proof is accepted: every other length is `InvalidProofLength`.
    let case = first();
    let good = case.proof.len();
    let lengths = [
        (good, Ok(())),
        (good - 1, Err(INVALID_PROOF_LENGTH)),
        (good + 1, Err(INVALID_PROOF_LENGTH)),
        (good - 4, Err(INVALID_PROOF_LENGTH)),
        (good + 4, Err(INVALID_PROOF_LENGTH)),
    ];
    for (length, expected) in lengths {
        let mut proof = case.proof.clone();
        proof.resize(length, 0);
        assert_eq!(verdict_of(case, &proof), expected, "length {length}");
    }
    for centre in [24_212usize, 48_660] {
        for length in [centre - 4, centre - 1, centre, centre + 1, centre + 4] {
            // The valid proof, cut or padded with zero digests.
            let mut proof = case.proof.clone();
            proof.resize(length, 0);
            assert_eq!(
                verdict_of(case, &proof),
                Err(INVALID_PROOF_LENGTH),
                "length {length}"
            );
        }
    }
    // A whole number of extra digests up to the maximum is one digest too many.
    let mut longest = case.proof.clone();
    longest.resize(48_660, 7);
    assert_eq!((48_660 - 24_212) % 32, 0);
    assert_eq!(verdict_of(case, &longest), Err(INVALID_PROOF_LENGTH));
}
