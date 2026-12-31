//! The PLONK verifier over BLS12-381 (spec 15.16): gnark's proof system, with
//! KZG commitments and SHA-256 challenges.
//!
//! It follows gnark 0.16.5's `backend/plonk/bls12-381/verify.go`. The spec
//! lists every intended difference. The names are the spec's: `l`, `r`, `o`,
//! `s1`, `s2` are values at `zeta`, `zw` is the value of `Z` at `omega * zeta`.

use pinocchio::{error::ProgramError, ProgramResult};
use solana_sha256_hasher::hashv;

use super::{
    curve::{
        add_g1, decompress_g1, multiply_g1, pairing_product, G1, G1_COMPRESSED_LEN, G2, G2_LEN,
        GT_ONE, INFINITY_FLAG,
    },
    scalar::Scalar,
    MAX_INPUTS, SCALAR_LEN,
};
use crate::error::SudokuBountyError;

const POINTS: usize = 9;
const VALUES: usize = 6;

/// Nine compressed points in G1, then six field elements: 624 bytes.
pub const PROOF_LEN: usize = POINTS * G1_COMPRESSED_LEN + VALUES * SCALAR_LEN;

type Hash = [u8; SCALAR_LEN];

/// The standard generator of G1.
const G1_GENERATOR: G1 = [
    0x17, 0xf1, 0xd3, 0xa7, 0x31, 0x97, 0xd7, 0x94, 0x26, 0x95, 0x63, 0x8c, 0x4f, 0xa9, 0xac, 0x0f,
    0xc3, 0x68, 0x8c, 0x4f, 0x97, 0x74, 0xb9, 0x05, 0xa1, 0x4e, 0x3a, 0x3f, 0x17, 0x1b, 0xac, 0x58,
    0x6c, 0x55, 0xe8, 0x3f, 0xf9, 0x7a, 0x1a, 0xef, 0xfb, 0x3a, 0xf0, 0x0a, 0xdb, 0x22, 0xc6, 0xbb,
    0x08, 0xb3, 0xf4, 0x81, 0xe3, 0xaa, 0xa0, 0xf1, 0xa0, 0x9e, 0x30, 0xed, 0x74, 0x1d, 0x8a, 0xe4,
    0xfc, 0xf5, 0xe0, 0x95, 0xd5, 0xd0, 0x0a, 0xf6, 0x00, 0xdb, 0x18, 0xcb, 0x2c, 0x04, 0xb3, 0xed,
    0xd0, 0x3c, 0xc7, 0x44, 0xa2, 0x88, 0x8a, 0xe4, 0x0c, 0xaa, 0x23, 0x29, 0x46, 0xc5, 0xe7, 0xe1,
];

/// The standard generator of G2.
const G2_GENERATOR: G2 = [
    0x13, 0xe0, 0x2b, 0x60, 0x52, 0x71, 0x9f, 0x60, 0x7d, 0xac, 0xd3, 0xa0, 0x88, 0x27, 0x4f, 0x65,
    0x59, 0x6b, 0xd0, 0xd0, 0x99, 0x20, 0xb6, 0x1a, 0xb5, 0xda, 0x61, 0xbb, 0xdc, 0x7f, 0x50, 0x49,
    0x33, 0x4c, 0xf1, 0x12, 0x13, 0x94, 0x5d, 0x57, 0xe5, 0xac, 0x7d, 0x05, 0x5d, 0x04, 0x2b, 0x7e,
    0x02, 0x4a, 0xa2, 0xb2, 0xf0, 0x8f, 0x0a, 0x91, 0x26, 0x08, 0x05, 0x27, 0x2d, 0xc5, 0x10, 0x51,
    0xc6, 0xe4, 0x7a, 0xd4, 0xfa, 0x40, 0x3b, 0x02, 0xb4, 0x51, 0x0b, 0x64, 0x7a, 0xe3, 0xd1, 0x77,
    0x0b, 0xac, 0x03, 0x26, 0xa8, 0x05, 0xbb, 0xef, 0xd4, 0x80, 0x56, 0xc8, 0xc1, 0x21, 0xbd, 0xb8,
    0x06, 0x06, 0xc4, 0xa0, 0x2e, 0xa7, 0x34, 0xcc, 0x32, 0xac, 0xd2, 0xb0, 0x2b, 0xc2, 0x8b, 0x99,
    0xcb, 0x3e, 0x28, 0x7e, 0x85, 0xa7, 0x63, 0xaf, 0x26, 0x74, 0x92, 0xab, 0x57, 0x2e, 0x99, 0xab,
    0x3f, 0x37, 0x0d, 0x27, 0x5c, 0xec, 0x1d, 0xa1, 0xaa, 0xa9, 0x07, 0x5f, 0xf0, 0x5f, 0x79, 0xbe,
    0x0c, 0xe5, 0xd5, 0x27, 0x72, 0x7d, 0x6e, 0x11, 0x8c, 0xc9, 0xcd, 0xc6, 0xda, 0x2e, 0x35, 0x1a,
    0xad, 0xfd, 0x9b, 0xaa, 0x8c, 0xbd, 0xd3, 0xa7, 0x6d, 0x42, 0x9a, 0x69, 0x51, 0x60, 0xd1, 0x2c,
    0x92, 0x3a, 0xc9, 0xcc, 0x3b, 0xac, 0xa2, 0x89, 0xe1, 0x93, 0x54, 0x86, 0x08, 0xb8, 0x28, 0x01,
];

/// A verifying key with the values of its scheme's table row. Its points were
/// checked when it was made, and a test checks those of every key compiled in.
pub struct VerifyingKey<'a> {
    /// `S1`, `S2`, `S3`, `Ql`, `Qr`, `Qm`, `Qo`, `Qk`.
    commitments: &'a [G1; 8],
    /// The secret of the ceremony's set times the generator of G2.
    secret: &'a G2,
    /// `1 / n`.
    size_inverse: Scalar,
    omega: Scalar,
    coset_shift: Scalar,
    /// `n = 2^log_size`.
    log_size: u32,
    /// The number of public inputs.
    inputs: usize,
}

impl<'a> VerifyingKey<'a> {
    /// Reads the bytes of a key after its marker. Fails with
    /// `InvalidVerifyingKey` for another length or a scalar that is not below
    /// the prime.
    pub fn parse(bytes: &'a [u8], log_size: u32, inputs: usize) -> Result<Self, ProgramError> {
        Self::split(bytes, log_size, inputs)
            .ok_or_else(|| SudokuBountyError::InvalidVerifyingKey.into())
    }

    fn split(bytes: &'a [u8], log_size: u32, inputs: usize) -> Option<Self> {
        let (points, rest) = bytes.split_at_checked(size_of::<[G1; 8]>())?;
        let commitments = points.as_chunks().0.try_into().ok()?;
        let (secret, scalars) = rest.split_first_chunk::<G2_LEN>()?;
        let ([size_inverse, omega, coset_shift], []) = scalars.as_chunks() else {
            return None;
        };
        Some(Self {
            commitments,
            secret,
            size_inverse: Scalar::from_be_bytes(size_inverse)?,
            omega: Scalar::from_be_bytes(omega)?,
            coset_shift: Scalar::from_be_bytes(coset_shift)?,
            log_size,
            inputs,
        })
    }
}

/// A proof's fifteen elements, decompressed and in range.
struct Proof<'a> {
    /// `L`, `R`, `O`, `Z`, `H0`, `H1`, `H2`, `W`, `W'`.
    points: [G1; POINTS],
    values: Values,
    /// The six values as they were sent, which is how they are hashed.
    value_bytes: &'a [[u8; SCALAR_LEN]; VALUES],
}

#[derive(Clone, Copy)]
struct Values {
    l: Scalar,
    r: Scalar,
    o: Scalar,
    s1: Scalar,
    s2: Scalar,
    zw: Scalar,
}

struct Challenges {
    gamma: Scalar,
    beta: Scalar,
    alpha: Scalar,
    zeta: Scalar,
}

/// What step 5 computes at `zeta`.
struct AtZeta {
    /// `zeta^n - 1`.
    vanishing: Scalar,
    /// `zeta^(n + 2)`.
    shift: Scalar,
    /// `alpha^2` times the first Lagrange polynomial.
    first: Scalar,
    /// The public inputs' polynomial.
    inputs: Scalar,
}

/// Checks a proof for these public inputs, big-endian scalars, in the steps of
/// spec 15.16.
#[inline(never)]
pub fn verify(key: &VerifyingKey<'_>, inputs: &[[u8; SCALAR_LEN]], proof: &[u8]) -> ProgramResult {
    if inputs.len() != key.inputs || inputs.len() > MAX_INPUTS {
        return Err(SudokuBountyError::InvalidVerifyingKey.into());
    }
    let proof = read_proof(proof)?;
    let challenges = derive_challenges(key, inputs, &proof);
    let at_zeta =
        evaluate_at_zeta(key, inputs, &challenges).ok_or(SudokuBountyError::InvalidProof)?;
    let value = linearised_value(&proof.values, &challenges, &at_zeta);
    let holds = linearised_commitment(key, &proof, &challenges, &at_zeta)
        .and_then(|commitment| check_openings(key, &proof, challenges.zeta, &commitment, value))
        .ok_or(SudokuBountyError::InvalidVerifyingKey)?;
    if holds {
        Ok(())
    } else {
        Err(SudokuBountyError::InvalidProof.into())
    }
}

/// Steps 2 to 4: the length, the points, then the field elements.
#[inline(never)]
fn read_proof(bytes: &[u8]) -> Result<Proof<'_>, ProgramError> {
    let (points, values) = split_proof(bytes).ok_or(SudokuBountyError::InvalidProofLength)?;
    // All flags first: they cost nothing beside a decompression.
    if points.iter().any(|[first, ..]| first & INFINITY_FLAG != 0) {
        return Err(SudokuBountyError::InvalidProofPoint.into());
    }
    let mut decompressed = [[0; _]; POINTS];
    for (to, point) in decompressed.iter_mut().zip(points) {
        *to = decompress_g1(point).ok_or(SudokuBountyError::InvalidProofPoint)?;
    }
    Ok(Proof {
        points: decompressed,
        values: read_values(values).ok_or(SudokuBountyError::InvalidProof)?,
        value_bytes: values,
    })
}

type SplitProof<'a> = (
    &'a [[u8; G1_COMPRESSED_LEN]; POINTS],
    &'a [[u8; SCALAR_LEN]; VALUES],
);

/// The points and the values, or `None` unless there are [`PROOF_LEN`] bytes.
fn split_proof(proof: &[u8]) -> Option<SplitProof<'_>> {
    let proof: &[u8; PROOF_LEN] = proof.try_into().ok()?;
    let (points, values) = proof.split_at_checked(POINTS * G1_COMPRESSED_LEN)?;
    Some((
        points.as_chunks().0.try_into().ok()?,
        values.as_chunks().0.try_into().ok()?,
    ))
}

fn read_values(bytes: &[[u8; SCALAR_LEN]; VALUES]) -> Option<Values> {
    let [l, r, o, s1, s2, zw] = bytes;
    Some(Values {
        l: Scalar::from_be_bytes(l)?,
        r: Scalar::from_be_bytes(r)?,
        o: Scalar::from_be_bytes(o)?,
        s1: Scalar::from_be_bytes(s1)?,
        s2: Scalar::from_be_bytes(s2)?,
        zw: Scalar::from_be_bytes(zw)?,
    })
}

/// The first four challenges of the spec's table.
#[inline(never)]
fn derive_challenges(
    key: &VerifyingKey<'_>,
    inputs: &[[u8; SCALAR_LEN]],
    proof: &Proof<'_>,
) -> Challenges {
    let [l, r, o, z, h0, h1, h2, _, _] = &proof.points;
    let gamma = hash(&[
        b"gamma",
        key.commitments.as_flattened(),
        inputs.as_flattened(),
        l,
        r,
        o,
    ]);
    let beta = hash(&[b"beta", &gamma]);
    let alpha = hash(&[b"alpha", &beta, z]);
    let zeta = hash(&[b"zeta", &alpha, h0, h1, h2]);
    Challenges {
        gamma: Scalar::from_hash(&gamma),
        beta: Scalar::from_hash(&beta),
        alpha: Scalar::from_hash(&alpha),
        zeta: Scalar::from_hash(&zeta),
    }
}

/// Step 5. `None` if `zeta` is one of the points at which the public inputs
/// sit, where the Lagrange polynomials' denominators have no inverse, or if an
/// input is not below the prime.
#[inline(never)]
fn evaluate_at_zeta(
    key: &VerifyingKey<'_>,
    inputs: &[[u8; SCALAR_LEN]],
    challenges: &Challenges,
) -> Option<AtZeta> {
    let zeta = challenges.zeta;
    let power = zeta.to_power_of_two(key.log_size);
    let vanishing = power.minus(Scalar::ONE);

    // The product of `zeta - omega^i`, and before each factor the product of
    // those ahead of it.
    let mut ahead = [Scalar::ZERO; MAX_INPUTS];
    let mut roots = [Scalar::ZERO; MAX_INPUTS];
    let (mut product, mut root) = (Scalar::ONE, Scalar::ONE);
    for ((ahead, slot), _) in ahead.iter_mut().zip(&mut roots).zip(inputs) {
        *ahead = product;
        *slot = root;
        product = product.times(zeta.minus(root));
        root = root.times(key.omega);
    }

    // From the last to the first: `inverse` is that of the product of the
    // factors up to the current one.
    let mut inverse = product.inverted()?;
    let scale = vanishing.times(key.size_inverse);
    let mut sum = Scalar::ZERO;
    let mut first = Scalar::ZERO;
    for ((input, ahead), root) in inputs.iter().zip(&ahead).zip(&roots).rev() {
        // `omega^i / n * (zeta^n - 1) / (zeta - omega^i)`.
        let lagrange = inverse.times(*ahead).times(scale).times(*root);
        sum = sum.plus(lagrange.times(Scalar::from_be_bytes(input)?));
        inverse = inverse.times(zeta.minus(*root));
        first = lagrange;
    }
    let alpha = challenges.alpha;
    Some(AtZeta {
        vanishing,
        shift: power.times(zeta).times(zeta),
        first: alpha.times(alpha).times(first),
        inputs: sum,
    })
}

/// The two factors that the permutation's terms share: `l + beta * s1 + gamma`
/// times `r + beta * s2 + gamma`, times `alpha * zw`.
fn permutation_factor(values: &Values, challenges: &Challenges) -> Scalar {
    let Challenges {
        gamma, beta, alpha, ..
    } = *challenges;
    let left = values.l.plus(beta.times(values.s1)).plus(gamma);
    let right = values.r.plus(beta.times(values.s2)).plus(gamma);
    left.times(right).times(alpha).times(values.zw)
}

/// `d` of step 6: the value at `zeta` that the linearised polynomial must have.
#[inline(never)]
fn linearised_value(values: &Values, challenges: &Challenges, at_zeta: &AtZeta) -> Scalar {
    permutation_factor(values, challenges)
        .times(values.o.plus(challenges.gamma))
        .plus(at_zeta.inputs)
        .minus(at_zeta.first)
        .negated()
}

/// `D` of step 6: the commitment to the linearised polynomial.
#[inline(never)]
fn linearised_commitment(
    key: &VerifyingKey<'_>,
    proof: &Proof<'_>,
    challenges: &Challenges,
    at_zeta: &AtZeta,
) -> Option<G1> {
    let Values { l, r, o, .. } = proof.values;
    let Challenges {
        gamma,
        beta,
        alpha,
        zeta,
    } = *challenges;
    let [_, _, s3, ql, qr, qm, qo, qk] = key.commitments;
    let [_, _, _, z, h0, h1, h2, _, _] = &proof.points;

    let permutation = permutation_factor(&proof.values, challenges).times(beta);
    let shifted = beta.times(zeta);
    let twice_shifted = shifted.times(key.coset_shift);
    let identity = l
        .plus(shifted)
        .plus(gamma)
        .times(r.plus(twice_shifted).plus(gamma))
        .times(o.plus(twice_shifted.times(key.coset_shift)).plus(gamma))
        .times(alpha);
    let quotient = at_zeta.vanishing.negated();
    let quotient_middle = quotient.times(at_zeta.shift);
    let quotient_high = quotient_middle.times(at_zeta.shift);

    let mut sum = Sum(*qk);
    sum.add(l, ql)?;
    sum.add(r, qr)?;
    sum.add(l.times(r), qm)?;
    sum.add(o, qo)?;
    sum.add(permutation, s3)?;
    sum.add(at_zeta.first.minus(identity), z)?;
    sum.add(quotient, h0)?;
    sum.add(quotient_middle, h1)?;
    sum.add(quotient_high, h2)?;
    Some(sum.0)
}

/// Steps 7 to 9: folds the openings at `zeta` with `v`, joins them with the one
/// at `omega * zeta`, and checks both with a pairing.
#[inline(never)]
fn check_openings(
    key: &VerifyingKey<'_>,
    proof: &Proof<'_>,
    zeta: Scalar,
    commitment: &G1,
    value: Scalar,
) -> Option<bool> {
    let [l, r, o, z, _, _, _, opening, shifted_opening] = &proof.points;
    let [s1, s2, ..] = key.commitments;
    let Values {
        l: value_l,
        r: value_r,
        o: value_o,
        s1: value_s1,
        s2: value_s2,
        zw,
    } = proof.values;
    let zeta_bytes = zeta.to_be_bytes();

    let v = Scalar::from_hash(&hash(&[
        b"gamma",
        &zeta_bytes,
        commitment,
        l,
        r,
        o,
        s1,
        s2,
        &value.to_be_bytes(),
        proof.value_bytes.as_flattened(),
    ]));
    let mut folded = Sum(*commitment);
    let mut folded_value = value;
    let mut power = v;
    for (point, value) in [
        (l, value_l),
        (r, value_r),
        (o, value_o),
        (s1, value_s1),
        (s2, value_s2),
    ] {
        folded.add(power, point)?;
        folded_value = folded_value.plus(power.times(value));
        power = power.times(v);
    }

    // In place of gnark's random number, so it covers all that the pairing
    // depends on, both openings included.
    let lambda = Scalar::from_hash(&hash(&[
        b"lambda",
        &folded.0,
        opening,
        z,
        shifted_opening,
        &zeta_bytes,
        &v.to_be_bytes(),
    ]));
    folded.add(lambda, z)?;
    folded.add(folded_value.plus(lambda.times(zw)).negated(), &G1_GENERATOR)?;
    folded.add(zeta, opening)?;
    folded.add(lambda.times(key.omega).times(zeta), shifted_opening)?;

    let mut openings = Sum(*opening);
    openings.add(lambda, shifted_opening)?;
    pairing_holds(&folded.0, &openings.0, key.secret)
}

/// Whether `e(left, G2) = e(right, secret)`.
#[inline(never)]
fn pairing_holds(left: &G1, right: &G1, secret: &G2) -> Option<bool> {
    let minus_right = multiply_g1(&Scalar::ONE.negated().to_be_bytes(), right)?;
    let product = pairing_product(&[*left, minus_right], &[G2_GENERATOR, *secret])?;
    Some(product == GT_ONE)
}

/// A sum of points, built term by term. `None` if a syscall refuses an input.
struct Sum(G1);

impl Sum {
    #[inline(never)]
    fn add(&mut self, scalar: Scalar, point: &G1) -> Option<()> {
        let term = multiply_g1(&scalar.to_be_bytes(), point)?;
        self.0 = add_g1(&self.0, &term)?;
        Some(())
    }
}

#[inline(never)]
fn hash(parts: &[&[u8]]) -> Hash {
    hashv(parts).to_bytes()
}
