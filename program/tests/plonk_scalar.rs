//! The scalar field of the PLONK verifier (spec 15.16, "Inversion" and the
//! first steps of the build) against arkworks' `Fr`, an independent
//! implementation of the same field: every operation on random values and on the
//! edge values 0, 1, 2, the prime minus 1, the prime itself, and the largest
//! 256-bit number, which a hash can be.

use ark_bls12_381::Fr;
use ark_ff::{BigInteger, Field, PrimeField, Zero};
use sudoku_bounty::admission::proof::scalar::Scalar;

const PRIME_HEX: &str = "73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001";

fn hex32(text: &str) -> [u8; 32] {
    let mut out = [0u8; 32];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[2 * i..2 * i + 2], 16).unwrap();
    }
    out
}

fn prime() -> [u8; 32] {
    hex32(PRIME_HEX)
}

/// `bytes - 1` for a nonzero big-endian number.
fn minus_one(mut bytes: [u8; 32]) -> [u8; 32] {
    for byte in bytes.iter_mut().rev() {
        if *byte == 0 {
            *byte = 0xff;
        } else {
            *byte -= 1;
            break;
        }
    }
    bytes
}

/// `bytes + 1`, which must not overflow.
fn plus_one(mut bytes: [u8; 32]) -> [u8; 32] {
    for byte in bytes.iter_mut().rev() {
        if *byte == 0xff {
            *byte = 0;
        } else {
            *byte += 1;
            break;
        }
    }
    bytes
}

fn small(value: u8) -> [u8; 32] {
    let mut out = [0u8; 32];
    out[31] = value;
    out
}

fn ark(bytes: &[u8; 32]) -> Fr {
    Fr::from_be_bytes_mod_order(bytes)
}

fn ark_bytes(value: Fr) -> [u8; 32] {
    value.into_bigint().to_bytes_be().try_into().unwrap()
}

/// SplitMix64: a fixed pseudo-random sequence, so a failure repeats.
struct Random(u64);

impl Random {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn bytes(&mut self) -> [u8; 32] {
        let mut out = [0u8; 32];
        for chunk in out.chunks_mut(8) {
            chunk.copy_from_slice(&self.next().to_be_bytes());
        }
        out
    }

    /// A canonical element: a random number reduced by the prime.
    fn element(&mut self) -> [u8; 32] {
        ark_bytes(ark(&self.bytes()))
    }
}

/// Elements below the prime that exercise the limits.
fn edge_elements() -> Vec<[u8; 32]> {
    let p = prime();
    let mut half = [0u8; 32];
    // (p - 1) / 2, and one more: the largest and smallest of the upper half.
    let mut carry = 0u16;
    for (to, from) in half.iter_mut().zip(minus_one(p)) {
        let value = carry * 256 + u16::from(from);
        *to = (value / 2) as u8;
        carry = value % 2;
    }
    let mut limb_edge = [0u8; 32];
    limb_edge[23] = 1; // 2^64
    let mut limb_below = [0xffu8; 32];
    limb_below[..24].fill(0);
    vec![
        small(0),
        small(1),
        small(2),
        small(3),
        minus_one(minus_one(p)),
        minus_one(p),
        half,
        plus_one(half),
        limb_edge,
        limb_below,
    ]
}

fn scalar(bytes: &[u8; 32]) -> Scalar {
    Scalar::from_be_bytes(bytes).expect("below the prime")
}

#[test]
fn the_prime_used_here_is_the_scalar_field_of_bls12_381() {
    // The independent side: arkworks' modulus, not the program's constant.
    let modulus: [u8; 32] = Fr::MODULUS.to_bytes_be().try_into().unwrap();
    assert_eq!(modulus, prime());
}

#[test]
fn from_be_bytes_accepts_below_the_prime_and_refuses_the_prime_and_above() {
    let p = prime();
    assert!(Scalar::from_be_bytes(&minus_one(p)).is_some(), "p - 1");
    assert!(Scalar::from_be_bytes(&small(0)).is_some(), "0");
    assert!(Scalar::from_be_bytes(&small(1)).is_some(), "1");
    assert_eq!(Scalar::from_be_bytes(&p), None, "p");
    assert_eq!(Scalar::from_be_bytes(&plus_one(p)), None, "p + 1");
    assert_eq!(Scalar::from_be_bytes(&[0xff; 32]), None, "2^256 - 1");
    // Only the lowest byte of the prime is a one: the first byte above it.
    let mut high = p;
    high[0] += 1;
    assert_eq!(Scalar::from_be_bytes(&high), None, "a larger top byte");
    // The prime's lower bytes with a smaller top byte are below it.
    let mut low = [0xffu8; 32];
    low[0] = p[0] - 1;
    assert!(Scalar::from_be_bytes(&low).is_some(), "a smaller top byte");
}

#[test]
fn from_be_bytes_and_to_be_bytes_round_trip() {
    let mut random = Random(1);
    let mut values = edge_elements();
    values.extend((0..200).map(|_| random.element()));
    for value in values {
        assert_eq!(scalar(&value).to_be_bytes(), value);
    }
}

#[test]
fn the_constants_are_zero_and_one() {
    assert_eq!(Scalar::ZERO.to_be_bytes(), small(0));
    assert_eq!(Scalar::ONE.to_be_bytes(), small(1));
    assert_eq!(Scalar::ZERO, scalar(&small(0)));
    assert_eq!(Scalar::ONE, scalar(&small(1)));
}

#[test]
fn from_hash_reduces_like_the_independent_implementation() {
    let p = prime();
    let mut random = Random(2);
    let mut hashes = vec![
        small(0),
        small(1),
        minus_one(p),
        p,
        plus_one(p),
        [0xff; 32],
        minus_one([0xff; 32]),
    ];
    hashes.extend((0..300).map(|_| random.bytes()));
    // Hashes at or above the prime, which the loop must reduce.
    hashes.extend((0..100).map(|_| {
        let mut high = random.bytes();
        high[0] = 0xff;
        high
    }));
    for hash in hashes {
        assert_eq!(
            Scalar::from_hash(&hash).to_be_bytes(),
            ark_bytes(ark(&hash)),
            "hash {hash:02x?}"
        );
    }
}

#[test]
fn from_hash_of_a_multiple_of_the_prime_is_zero() {
    // 3p is above 2^256, so the multiples that a hash can be are p and 2p.
    let p = prime();
    assert_eq!(Scalar::from_hash(&p), Scalar::ZERO);
    let mut twice = [0u8; 33];
    let mut carry = 0u16;
    for (i, byte) in p.iter().enumerate().rev() {
        let value = u16::from(*byte) * 2 + carry;
        twice[i + 1] = (value & 0xff) as u8;
        carry = value >> 8;
    }
    twice[0] = carry as u8;
    assert_eq!(twice[0], 0, "2p fits in 256 bits");
    let twice: [u8; 32] = twice[1..].try_into().unwrap();
    assert_eq!(Scalar::from_hash(&twice), Scalar::ZERO);
    assert!(ark(&twice).is_zero());
}

#[test]
fn plus_minus_and_negated_agree_with_the_independent_implementation() {
    let mut random = Random(3);
    let edges = edge_elements();
    let mut pairs: Vec<([u8; 32], [u8; 32])> = Vec::new();
    for a in &edges {
        for b in &edges {
            pairs.push((*a, *b));
        }
    }
    pairs.extend((0..300).map(|_| (random.element(), random.element())));
    for (a, b) in pairs {
        let (x, y) = (scalar(&a), scalar(&b));
        let (fa, fb) = (ark(&a), ark(&b));
        assert_eq!(
            x.plus(y).to_be_bytes(),
            ark_bytes(fa + fb),
            "{a:02x?} + {b:02x?}"
        );
        assert_eq!(
            x.minus(y).to_be_bytes(),
            ark_bytes(fa - fb),
            "{a:02x?} - {b:02x?}"
        );
        assert_eq!(x.negated().to_be_bytes(), ark_bytes(-fa), "-{a:02x?}");
    }
}

#[test]
fn the_negation_of_zero_is_zero_and_of_one_is_the_prime_minus_one() {
    assert_eq!(Scalar::ZERO.negated(), Scalar::ZERO);
    assert_eq!(Scalar::ONE.negated().to_be_bytes(), minus_one(prime()));
}

#[test]
fn times_agrees_with_the_independent_implementation() {
    let mut random = Random(4);
    let edges = edge_elements();
    let mut pairs: Vec<([u8; 32], [u8; 32])> = Vec::new();
    for a in &edges {
        for b in &edges {
            pairs.push((*a, *b));
        }
    }
    pairs.extend((0..400).map(|_| (random.element(), random.element())));
    for (a, b) in pairs {
        assert_eq!(
            scalar(&a).times(scalar(&b)).to_be_bytes(),
            ark_bytes(ark(&a) * ark(&b)),
            "{a:02x?} * {b:02x?}"
        );
    }
}

#[test]
fn to_power_of_two_agrees_with_the_independent_implementation() {
    let mut random = Random(5);
    let mut values = edge_elements();
    values.extend((0..20).map(|_| random.element()));
    // The exponents of the domains: 2^9 for 4x4 and 2^12 for 9x9 are the
    // table's `log_size`, 0 is the identity.
    for value in values {
        for exponent in [0u32, 1, 2, 3, 9, 12, 13] {
            let expected = ark(&value).pow([1u64 << exponent]);
            assert_eq!(
                scalar(&value).to_power_of_two(exponent).to_be_bytes(),
                ark_bytes(expected),
                "{value:02x?}^(2^{exponent})"
            );
        }
    }
}

#[test]
fn inverted_agrees_with_the_independent_implementation() {
    let mut random = Random(6);
    let mut values = edge_elements();
    values.extend((0..300).map(|_| random.element()));
    for value in values {
        let x = scalar(&value);
        if ark(&value).is_zero() {
            continue;
        }
        let inverse = x.inverted().expect("a nonzero element has an inverse");
        assert_eq!(
            inverse.to_be_bytes(),
            ark_bytes(ark(&value).inverse().unwrap()),
            "1 / {value:02x?}"
        );
        assert_eq!(x.times(inverse), Scalar::ONE, "{value:02x?} * its inverse");
    }
}

#[test]
fn inverted_of_zero_is_none() {
    assert_eq!(Scalar::ZERO.inverted(), None);
    // Zero written as the prime reduced by from_hash is zero as well.
    assert_eq!(Scalar::from_hash(&prime()).inverted(), None);
}

#[test]
fn the_inverse_of_one_and_of_minus_one_are_themselves() {
    assert_eq!(Scalar::ONE.inverted(), Some(Scalar::ONE));
    let minus_one_element = Scalar::ONE.negated();
    assert_eq!(minus_one_element.inverted(), Some(minus_one_element));
}

#[test]
fn the_inverse_of_two_is_half_the_prime_plus_one() {
    // (p + 1) / 2 = 0x39f6d3a994cebea4199cec0404d0ec02a9ded2017fff2dff80000001
    // with a zero byte on the left.
    let half = hex32("39f6d3a994cebea4199cec0404d0ec02a9ded2017fff2dff7fffffff80000001");
    let two = scalar(&small(2));
    assert_eq!(two.inverted().unwrap().to_be_bytes(), half);
}
