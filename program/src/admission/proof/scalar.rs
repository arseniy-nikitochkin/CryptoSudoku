//! Arithmetic in the scalar field of BLS12-381, which the runtime has no
//! syscall for. The verifier of spec 15.16 needs it.
//!
//! An element is kept in Montgomery form: `a` is stored as `a * 2^256`, below
//! the prime, in four limbs of 64 bits, the least significant first. Nothing
//! here is secret, so the time a value takes does not matter.

use super::SCALAR_LEN;

type Limbs = [u64; 4];

/// The prime, the order of the curve's groups.
const PRIME: Limbs = [
    0xffff_ffff_0000_0001,
    0x53bd_a402_fffe_5bfe,
    0x3339_d808_09a1_d805,
    0x73ed_a753_299d_7d48,
];
/// The prime in limbs of 32 bits.
const PRIME_32: [u64; 8] = split(&PRIME);
/// `-1 / prime` modulo `2^32`.
const NEGATED_INVERSE: u64 = 0xffff_ffff;
const LOW: u64 = 0xffff_ffff;

/// `2^256`, `2^512` and `2^768` modulo the prime.
const R1: Limbs = [
    0x0000_0001_ffff_fffe,
    0x5884_b7fa_0003_4802,
    0x998c_4fef_ecbc_4ff5,
    0x1824_b159_acc5_056f,
];
const R2: Limbs = [
    0xc999_e990_f3f2_9c6d,
    0x2b6c_edcb_8792_5c23,
    0x05d3_1496_7254_398f,
    0x0748_d9d9_9f59_ff11,
];
const R3: Limbs = [
    0xc62c_1807_439b_73af,
    0x1b3e_0d18_8cf0_6990,
    0x73d1_3c71_c7b5_f418,
    0x6e2a_5bb9_c8db_33e9,
];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Scalar(Limbs);

impl Scalar {
    pub const ZERO: Self = Self([0; 4]);
    pub const ONE: Self = Self(R1);

    /// Reads a big-endian number. `None` if it is not below the prime.
    pub fn from_be_bytes(bytes: &[u8; SCALAR_LEN]) -> Option<Self> {
        let limbs = limbs(bytes);
        (!at_least(&limbs, &PRIME)).then(|| Self(multiply(&limbs, &R2)))
    }

    /// Reads a hash as a big-endian number and reduces it by the prime.
    pub fn from_hash(hash: &[u8; SCALAR_LEN]) -> Self {
        let mut limbs = limbs(hash);
        // `2^256` is less than three times the prime.
        while at_least(&limbs, &PRIME) {
            limbs = subtract(&limbs, &PRIME).0;
        }
        Self(multiply(&limbs, &R2))
    }

    /// The element as a big-endian number below the prime.
    pub fn to_be_bytes(self) -> [u8; SCALAR_LEN] {
        let [a, b, c, d] = multiply(&self.0, &[1, 0, 0, 0]);
        let mut bytes = [0; SCALAR_LEN];
        for (to, limb) in bytes.as_chunks_mut().0.iter_mut().zip([d, c, b, a]) {
            *to = limb.to_be_bytes();
        }
        bytes
    }

    pub fn plus(self, other: Self) -> Self {
        // Below twice the prime, which is below `2^256`.
        Self(reduce_once(add(&self.0, &other.0)))
    }

    pub fn minus(self, other: Self) -> Self {
        Self(subtract_modulo(&self.0, &other.0))
    }

    pub fn negated(self) -> Self {
        Self::ZERO.minus(self)
    }

    pub fn times(self, other: Self) -> Self {
        Self(multiply(&self.0, &other.0))
    }

    /// The element to the power `2^exponent`.
    pub fn to_power_of_two(self, exponent: u32) -> Self {
        (0..exponent).fold(self, |power, _| power.times(power))
    }

    /// `1 / self`, or `None` for zero, by the binary extended Euclidean
    /// algorithm.
    #[inline(never)]
    pub fn inverted(self) -> Option<Self> {
        const ONE: Limbs = [1, 0, 0, 0];
        if self == Self::ZERO {
            return None;
        }
        // With `m` the stored number: `u = x * m` and `v = y * m` modulo the
        // prime, always. Both stay above zero, because the prime and `m` have no
        // common factor, so the two become equal only at 1, where the loop ends.
        let (mut u, mut v) = (self.0, PRIME);
        let (mut x, mut y) = (ONE, [0; 4]);
        while u != ONE && v != ONE {
            remove_twos(&mut u, &mut x);
            remove_twos(&mut v, &mut y);
            let (difference, borrow) = subtract(&u, &v);
            if borrow == 0 {
                u = difference;
                x = subtract_modulo(&x, &y);
            } else {
                v = subtract(&v, &u).0;
                y = subtract_modulo(&y, &x);
            }
        }
        let inverse = if u == ONE { x } else { y };
        // The stored number has the factor `2^256`, its inverse `2^-256`.
        Some(Self(multiply(&inverse, &R3)))
    }
}

/// Halves `value` until it is odd, and `factor` as often, modulo the prime.
#[inline(always)]
fn remove_twos(value: &mut Limbs, factor: &mut Limbs) {
    while value[0] & 1 == 0 {
        *value = halve(value);
        if factor[0] & 1 == 1 {
            // Both are below the prime, so the sum fits.
            *factor = add(factor, &PRIME);
        }
        *factor = halve(factor);
    }
}

fn limbs(bytes: &[u8; SCALAR_LEN]) -> Limbs {
    let mut limbs = [0; 4];
    for (limb, chunk) in limbs.iter_mut().rev().zip(bytes.as_chunks().0) {
        *limb = u64::from_be_bytes(*chunk);
    }
    limbs
}

const fn split(limbs: &Limbs) -> [u64; 8] {
    let [a, b, c, d] = *limbs;
    [
        a & LOW,
        a >> 32,
        b & LOW,
        b >> 32,
        c & LOW,
        c >> 32,
        d & LOW,
        d >> 32,
    ]
}

#[inline(always)]
fn at_least(left: &Limbs, right: &Limbs) -> bool {
    subtract(left, right).1 == 0
}

#[inline(always)]
fn halve(value: &Limbs) -> Limbs {
    let [a, b, c, d] = *value;
    [
        (a >> 1) | (b << 63),
        (b >> 1) | (c << 63),
        (c >> 1) | (d << 63),
        d >> 1,
    ]
}

/// The sum, which the caller knows to be below `2^256`.
#[inline(always)]
fn add(left: &Limbs, right: &Limbs) -> Limbs {
    let ([a, b, c, d], [e, f, g, h]) = (*left, *right);
    let (a, carry) = add_limb(a, e, 0);
    let (b, carry) = add_limb(b, f, carry);
    let (c, carry) = add_limb(c, g, carry);
    let (d, _) = add_limb(d, h, carry);
    [a, b, c, d]
}

#[inline(always)]
fn add_limb(left: u64, right: u64, carry: u64) -> (u64, u64) {
    let (partial, first) = left.overflowing_add(right);
    let (total, second) = partial.overflowing_add(carry);
    (total, u64::from(first) | u64::from(second))
}

/// The difference modulo `2^256`, and 1 if `right` is the larger.
#[inline(always)]
fn subtract(left: &Limbs, right: &Limbs) -> (Limbs, u64) {
    let ([a, b, c, d], [e, f, g, h]) = (*left, *right);
    let (a, borrow) = subtract_limb(a, e, 0);
    let (b, borrow) = subtract_limb(b, f, borrow);
    let (c, borrow) = subtract_limb(c, g, borrow);
    let (d, borrow) = subtract_limb(d, h, borrow);
    ([a, b, c, d], borrow)
}

#[inline(always)]
fn subtract_limb(left: u64, right: u64, borrow: u64) -> (u64, u64) {
    let (partial, first) = left.overflowing_sub(right);
    let (total, second) = partial.overflowing_sub(borrow);
    (total, u64::from(first) | u64::from(second))
}

/// The difference of two numbers below the prime, modulo the prime.
#[inline(always)]
fn subtract_modulo(left: &Limbs, right: &Limbs) -> Limbs {
    let (difference, borrow) = subtract(left, right);
    if borrow == 0 {
        difference
    } else {
        // Wraps back over `2^256`; the carry out is the borrow.
        add(&difference, &PRIME)
    }
}

/// A number below twice the prime, modulo the prime.
#[inline(always)]
fn reduce_once(value: Limbs) -> Limbs {
    let (reduced, borrow) = subtract(&value, &PRIME);
    if borrow == 0 {
        reduced
    } else {
        value
    }
}

/// `left * right / 2^256` modulo the prime, for a `left` below the prime and
/// any `right` below `2^256`. A larger `left` would overflow the sums.
///
/// Montgomery's method, one limb of 32 bits of `right` at a time. Every
/// intermediate value fits 64 bits: a product of two limbs is at most
/// `(2^32 - 1)^2`, and a limb and a carry of at most `2^32 - 1` each still fit
/// beside it. In limbs of 64 bits the products would need 128, which this
/// machine does not have and which cost half as much again.
#[inline(never)]
fn multiply(left: &Limbs, right: &Limbs) -> Limbs {
    let left = split(left);
    let mut total = [0_u64; 8];
    for digit in split(right) {
        // `total = (total + left * digit + prime * factor) / 2^32`, with the
        // factor that makes the sum divisible.
        let sum = total[0].wrapping_add(left[0].wrapping_mul(digit));
        let factor = (sum & LOW).wrapping_mul(NEGATED_INVERSE) & LOW;
        let mut carry = sum >> 32;
        let mut reduction = (sum & LOW).wrapping_add(factor.wrapping_mul(PRIME_32[0])) >> 32;
        macro_rules! limb {
            ($from:literal, $to:literal) => {
                let sum = total[$from]
                    .wrapping_add(left[$from].wrapping_mul(digit))
                    .wrapping_add(carry);
                carry = sum >> 32;
                let sum = (sum & LOW)
                    .wrapping_add(factor.wrapping_mul(PRIME_32[$from]))
                    .wrapping_add(reduction);
                reduction = sum >> 32;
                total[$to] = sum & LOW;
            };
        }
        limb!(1, 0);
        limb!(2, 1);
        limb!(3, 2);
        limb!(4, 3);
        limb!(5, 4);
        limb!(6, 5);
        limb!(7, 6);
        total[7] = carry.wrapping_add(reduction);
    }
    let [a, b, c, d, e, f, g, h] = total;
    reduce_once([a | (b << 32), c | (d << 32), e | (f << 32), g | (h << 32)])
}
