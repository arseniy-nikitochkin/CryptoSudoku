//! Helpers for the PLONK tests (spec 15.16): the committed keys and vectors, and
//! a second verifier written from the spec's table of hashes and steps over
//! arkworks, with SHA-256 from `sha2`, which shares no code with the program's
//! verifier. It exists to be compared with gnark and with the program, and to
//! make the forgeries the spec asks for.

#![allow(dead_code)]

use std::sync::OnceLock;

use ark_bls12_381::{Bls12_381, Fq, Fq2, Fr, G1Affine, G1Projective, G2Affine};
use ark_ec::{pairing::Pairing, AffineRepr, CurveGroup};
use ark_ff::{BigInteger, Field, One, PrimeField, Zero};
use sha2::{Digest, Sha256};

pub const PLONK_PROOF_LEN: usize = 9 * 48 + 6 * 32;
pub const KEY_LEN: usize = 8 * 96 + 192 + 3 * 32;
/// The scheme id of PLONK (spec 15.16).
pub const PLONK_SCHEME: u16 = 4;
/// The text that starts every key file (spec 15.6).
pub const UNAUDITED_MARKER: &[u8] = b"sudoku-bounty/unaudited-verifier/v1";
pub const POINT_NAMES: [&str; 9] = ["L", "R", "O", "Z", "H0", "H1", "H2", "W", "W'"];
pub const VALUE_NAMES: [&str; 6] = ["l", "r", "o", "s1", "s2", "zw"];

pub fn log_size(box_side: u8) -> u32 {
    match box_side {
        2 => 9,
        3 => 12,
        other => panic!("no PLONK key for box side {other}"),
    }
}

pub fn input_count(box_side: u8) -> usize {
    match box_side {
        2 => 3,
        3 => 5,
        other => panic!("no PLONK key for box side {other}"),
    }
}

pub fn hex(text: &str) -> Vec<u8> {
    assert!(text.len().is_multiple_of(2), "odd hex");
    (0..text.len() / 2)
        .map(|i| u8::from_str_radix(&text[2 * i..2 * i + 2], 16).unwrap())
        .collect()
}

/// The key file of a board size, marker included.
pub fn key_file(box_side: u8) -> Vec<u8> {
    let name = match box_side {
        2 => "4x4",
        3 => "9x9",
        other => panic!("no PLONK key for box side {other}"),
    };
    std::fs::read(format!(
        "{}/src/admission/proof/keys/plonk/{name}.vk",
        env!("CARGO_MANIFEST_DIR")
    ))
    .expect("the key file")
}

/// The key as the verifier reads it: the file without its marker.
pub fn key_bytes(box_side: u8) -> Vec<u8> {
    key_file(box_side)
        .strip_prefix(UNAUDITED_MARKER)
        .expect("the key file starts with the marker")
        .to_vec()
}

// ---------------------------------------------------------------------------
// The committed vectors
// ---------------------------------------------------------------------------

pub struct Gnark {
    /// gnark's hashes, 32 bytes each: gamma, beta, alpha, zeta, and the fold.
    pub hashes: Vec<[u8; 32]>,
    pub preimages: Vec<Vec<u8>>,
}

pub struct Vector {
    pub kind: String,
    pub box_side: u8,
    pub wallet: [u8; 32],
    pub givens: Vec<u8>,
    pub solution: Vec<u8>,
    pub proof: Vec<u8>,
    pub inputs: Vec<[u8; 32]>,
    pub gnark: Gnark,
}

pub struct Damaged {
    pub box_side: u8,
    pub element: usize,
    pub name: String,
    pub proof: Vec<u8>,
    pub gnark_error: String,
    pub gnark: Gnark,
}

fn gnark_of(value: &serde_json::Value) -> Gnark {
    let list = |name: &str| -> Vec<Vec<u8>> {
        value["challenges"][name]
            .as_array()
            .map(|a| a.iter().map(|h| hex(h.as_str().unwrap())).collect())
            .unwrap_or_default()
    };
    Gnark {
        hashes: list("hashes")
            .into_iter()
            .map(|h| h.try_into().unwrap())
            .collect(),
        preimages: list("preimages"),
    }
}

fn file() -> &'static serde_json::Value {
    static FILE: OnceLock<serde_json::Value> = OnceLock::new();
    FILE.get_or_init(|| {
        let text = std::fs::read_to_string(format!(
            "{}/../circuits/vectors/proofs-scheme-4.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .expect("the vector file");
        serde_json::from_str(&text).expect("the vector file is JSON")
    })
}

pub fn vectors() -> Vec<Vector> {
    vectors_in("vectors")
}

/// The proofs of the module the SDKs use, one for each board size.
pub fn prover_vectors() -> Vec<Vector> {
    vectors_in("prover")
}

fn vectors_in(list: &str) -> Vec<Vector> {
    let bytes = |v: &serde_json::Value| -> Vec<u8> {
        v.as_array()
            .unwrap()
            .iter()
            .map(|b| u8::try_from(b.as_u64().unwrap()).unwrap())
            .collect()
    };
    file()[list]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| Vector {
            kind: v["kind"].as_str().unwrap().to_string(),
            box_side: v["box_side"].as_u64().unwrap() as u8,
            wallet: hex(v["wallet"].as_str().unwrap()).try_into().unwrap(),
            givens: bytes(&v["givens"]),
            solution: bytes(&v["solution"]),
            proof: hex(v["proof"].as_str().unwrap()),
            inputs: v["public_inputs"]
                .as_array()
                .unwrap()
                .iter()
                .map(|i| hex(i.as_str().unwrap()).try_into().unwrap())
                .collect(),
            gnark: gnark_of(v),
        })
        .collect()
}

pub fn damaged() -> Vec<Damaged> {
    file()["damaged"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| Damaged {
            box_side: v["box_side"].as_u64().unwrap() as u8,
            element: v["element"].as_u64().unwrap() as usize,
            name: v["name"].as_str().unwrap().to_string(),
            proof: hex(v["proof"].as_str().unwrap()),
            gnark_error: v["gnark_error"].as_str().unwrap().to_string(),
            gnark: gnark_of(v),
        })
        .collect()
}

/// The vector of this kind for this board size.
pub fn vector(kind: &str, box_side: u8) -> Vector {
    vectors()
        .into_iter()
        .find(|v| v.kind == kind && v.box_side == box_side)
        .unwrap_or_else(|| panic!("no vector {kind} for box side {box_side}"))
}

// ---------------------------------------------------------------------------
// Points and field elements as the program writes them
// ---------------------------------------------------------------------------

pub fn fq_be(x: &Fq) -> [u8; 48] {
    x.into_bigint().to_bytes_be().try_into().unwrap()
}

pub fn fr_be(x: &Fr) -> [u8; 32] {
    x.into_bigint().to_bytes_be().try_into().unwrap()
}

/// A canonical element, or `None` at or above the prime.
pub fn fr_of(bytes: &[u8; 32]) -> Option<Fr> {
    let x = Fr::from_be_bytes_mod_order(bytes);
    (fr_be(&x) == *bytes).then_some(x)
}

/// The point as 96 bytes: `x` then `y`, or `0x40` and zeros for infinity.
pub fn g1_raw(p: &G1Affine) -> [u8; 96] {
    let mut out = [0u8; 96];
    match p.xy() {
        None => out[0] = 0x40,
        Some((x, y)) => {
            out[..48].copy_from_slice(&fq_be(&x));
            out[48..].copy_from_slice(&fq_be(&y));
        }
    }
    out
}

pub fn g1_of_raw(bytes: &[u8]) -> G1Affine {
    assert_eq!(bytes.len(), 96);
    if bytes[0] & 0x40 != 0 {
        return G1Affine::zero();
    }
    let p = G1Affine::new_unchecked(
        Fq::from_be_bytes_mod_order(&bytes[..48]),
        Fq::from_be_bytes_mod_order(&bytes[48..]),
    );
    assert!(p.is_on_curve() && p.is_in_correct_subgroup_assuming_on_curve());
    p
}

/// The point as 48 bytes with the compression flag and, when `y` is the larger
/// of the two, the sort flag.
pub fn g1_compressed(p: &G1Affine) -> [u8; 48] {
    match p.xy() {
        None => {
            let mut out = [0u8; 48];
            out[0] = 0xc0;
            out
        }
        Some((x, y)) => {
            let mut out = fq_be(&x);
            out[0] |= 0x80;
            if y.into_bigint() > (-y).into_bigint() {
                out[0] |= 0x20;
            }
            out
        }
    }
}

pub fn g1_of_compressed(bytes: &[u8; 48]) -> G1Affine {
    g1_try_compressed(bytes).expect("a point of the subgroup")
}

/// The point, or `None` when the bytes are no point of the subgroup.
pub fn g1_try_compressed(bytes: &[u8; 48]) -> Option<G1Affine> {
    if bytes[0] & 0x40 != 0 {
        return Some(G1Affine::zero());
    }
    let mut x = *bytes;
    x[0] &= 0x1f;
    let x = Fq::from_be_bytes_mod_order(&x);
    let (a, b) = G1Affine::get_ys_from_x_unchecked(x)?;
    let (small, large) = if a.into_bigint() < b.into_bigint() {
        (a, b)
    } else {
        (b, a)
    };
    let y = if bytes[0] & 0x20 != 0 { large } else { small };
    let p = G1Affine::new_unchecked(x, y);
    p.is_in_correct_subgroup_assuming_on_curve().then_some(p)
}

pub fn g2_raw(p: &G2Affine) -> [u8; 192] {
    let mut out = [0u8; 192];
    match p.xy() {
        None => out[0] = 0x40,
        Some((x, y)) => {
            out[..48].copy_from_slice(&fq_be(&x.c1));
            out[48..96].copy_from_slice(&fq_be(&x.c0));
            out[96..144].copy_from_slice(&fq_be(&y.c1));
            out[144..].copy_from_slice(&fq_be(&y.c0));
        }
    }
    out
}

pub fn g2_of_raw(bytes: &[u8]) -> G2Affine {
    assert_eq!(bytes.len(), 192);
    let fq = |range: std::ops::Range<usize>| Fq::from_be_bytes_mod_order(&bytes[range]);
    let p = G2Affine::new_unchecked(
        Fq2::new(fq(48..96), fq(0..48)),
        Fq2::new(fq(144..192), fq(96..144)),
    );
    assert!(p.is_on_curve() && p.is_in_correct_subgroup_assuming_on_curve());
    p
}

// ---------------------------------------------------------------------------
// A verifier from the spec
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct KeyRef {
    /// `S1`, `S2`, `S3`.
    pub s: [G1Affine; 3],
    /// `Ql`, `Qr`, `Qm`, `Qo`, `Qk`.
    pub q: [G1Affine; 5],
    pub secret: G2Affine,
    pub size_inverse: Fr,
    pub omega: Fr,
    pub coset_shift: Fr,
    pub log_size: u32,
}

impl KeyRef {
    /// Reads a key as the spec lays it out after its marker.
    pub fn parse(bytes: &[u8], log_size: u32) -> Self {
        assert_eq!(bytes.len(), KEY_LEN);
        let point = |i: usize| g1_of_raw(&bytes[96 * i..96 * (i + 1)]);
        let scalar = |i: usize| {
            let at = 8 * 96 + 192 + 32 * i;
            fr_of(bytes[at..at + 32].try_into().unwrap()).expect("canonical")
        };
        Self {
            s: [point(0), point(1), point(2)],
            q: [point(3), point(4), point(5), point(6), point(7)],
            secret: g2_of_raw(&bytes[8 * 96..8 * 96 + 192]),
            size_inverse: scalar(0),
            omega: scalar(1),
            coset_shift: scalar(2),
            log_size,
        }
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::new();
        for p in self.s.iter().chain(&self.q) {
            out.extend_from_slice(&g1_raw(p));
        }
        out.extend_from_slice(&g2_raw(&self.secret));
        for x in [&self.size_inverse, &self.omega, &self.coset_shift] {
            out.extend_from_slice(&fr_be(x));
        }
        out
    }
}

#[derive(Clone)]
pub struct ProofRef {
    /// `L`, `R`, `O`, `Z`, `H0`, `H1`, `H2`, `W`, `W'`.
    pub points: [G1Affine; 9],
    /// `l`, `r`, `o`, `s1`, `s2`, `zw`.
    pub values: [Fr; 6],
}

impl ProofRef {
    /// The proof, or `None` when a point is no point of the subgroup or a value
    /// is not below the prime.
    pub fn try_parse(bytes: &[u8]) -> Option<Self> {
        if bytes.len() != PLONK_PROOF_LEN {
            return None;
        }
        let points = (0..9)
            .map(|i| g1_try_compressed(bytes[48 * i..48 * (i + 1)].try_into().unwrap()))
            .collect::<Option<Vec<_>>>()?;
        let values = (0..6)
            .map(|i| {
                let at = 9 * 48 + 32 * i;
                fr_of(bytes[at..at + 32].try_into().unwrap())
            })
            .collect::<Option<Vec<_>>>()?;
        Some(Self {
            points: points.try_into().unwrap(),
            values: values.try_into().unwrap(),
        })
    }

    pub fn parse(bytes: &[u8]) -> Self {
        assert_eq!(bytes.len(), PLONK_PROOF_LEN);
        let points: Vec<G1Affine> = (0..9)
            .map(|i| g1_of_compressed(bytes[48 * i..48 * (i + 1)].try_into().unwrap()))
            .collect();
        let values: Vec<Fr> = (0..6)
            .map(|i| {
                let at = 9 * 48 + 32 * i;
                fr_of(bytes[at..at + 32].try_into().unwrap()).expect("canonical")
            })
            .collect();
        Self {
            points: points.try_into().unwrap(),
            values: values.try_into().unwrap(),
        }
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::new();
        for p in &self.points {
            out.extend_from_slice(&g1_compressed(p));
        }
        for v in &self.values {
            out.extend_from_slice(&fr_be(v));
        }
        out
    }
}

/// What the last challenge hashes: the spec's list, or a flawed one. The flaws
/// leave out one or both opening proofs, hash only zeta and v, or are not a
/// hash at all (the constant one, or v itself).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Last {
    Spec,
    WithoutW,
    WithoutWPrime,
    WithoutBoth,
    ZetaAndVOnly,
    One,
    V,
}

pub struct Transcript {
    /// The hashes, before reduction: gamma, beta, alpha, zeta, v, lambda.
    pub hashes: [[u8; 32]; 6],
    /// What went into each of them.
    pub preimages: Vec<Vec<u8>>,
    pub gamma: Fr,
    pub beta: Fr,
    pub alpha: Fr,
    pub zeta: Fr,
    pub v: Fr,
    pub lambda: Fr,
    /// `d`, the value of the linearised polynomial at `zeta`, and `f`, the
    /// folded value.
    pub d: Fr,
    pub f: Fr,
    /// `D` and `F`.
    pub linearised: G1Affine,
    pub folded: G1Affine,
    /// The first Lagrange polynomial times alpha squared, and the inputs'
    /// polynomial, both at zeta.
    pub first: Fr,
    pub pi: Fr,
}

fn sha(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

fn reduce(hash: &[u8; 32]) -> Fr {
    Fr::from_be_bytes_mod_order(hash)
}

/// The step at which the reference stops, for a proof of the right form.
#[derive(Debug, PartialEq, Eq)]
pub enum Stop {
    /// `zeta` is `omega^i` for an input `i`: the product has no inverse.
    NoInverse,
}

/// Steps 5 to 8: every challenge and every intermediate value.
pub fn transcript(
    key: &KeyRef,
    inputs: &[[u8; 32]],
    proof: &ProofRef,
    last: Last,
) -> Result<Transcript, Stop> {
    let [l, r, o, z, h0, h1, h2, w, wp] = proof.points.map(|p| g1_raw(&p));
    let [vl, vr, vo, vs1, vs2, vzw] = proof.values;
    let key_points: Vec<[u8; 96]> = key.s.iter().chain(&key.q).map(g1_raw).collect();

    let mut gamma_parts: Vec<&[u8]> = vec![b"gamma"];
    gamma_parts.extend(key_points.iter().map(|p| &p[..]));
    gamma_parts.extend(inputs.iter().map(|i| &i[..]));
    gamma_parts.extend([&l[..], &r[..], &o[..]]);
    let gamma_hash = sha(&gamma_parts);
    let gamma_pre = gamma_parts.concat();
    let gamma = reduce(&gamma_hash);

    let beta_hash = sha(&[b"beta", &gamma_hash]);
    let beta_pre = [&b"beta"[..], &gamma_hash].concat();
    let beta = reduce(&beta_hash);

    let alpha_hash = sha(&[b"alpha", &beta_hash, &z]);
    let alpha_pre = [&b"alpha"[..], &beta_hash, &z].concat();
    let alpha = reduce(&alpha_hash);

    let zeta_hash = sha(&[b"zeta", &alpha_hash, &h0, &h1, &h2]);
    let zeta_pre = [&b"zeta"[..], &alpha_hash, &h0, &h1, &h2].concat();
    let zeta = reduce(&zeta_hash);

    // Step 5.
    let n_inverse = key.size_inverse;
    let zeta_n = zeta.pow([1u64 << key.log_size]);
    let vanishing = zeta_n - Fr::one();
    let mut root = Fr::one();
    let mut pi = Fr::zero();
    let mut first = Fr::zero();
    for (i, input) in inputs.iter().enumerate() {
        let denominator = zeta - root;
        let inverse = denominator.inverse().ok_or(Stop::NoInverse)?;
        let lagrange = root * n_inverse * vanishing * inverse;
        let x = Fr::from_be_bytes_mod_order(input);
        pi += lagrange * x;
        if i == 0 {
            first = lagrange;
        }
        root *= key.omega;
    }
    let first = alpha * alpha * first;

    // Step 6.
    let permutation = (vl + beta * vs1 + gamma) * (vr + beta * vs2 + gamma) * alpha * vzw;
    let d = -(pi - first + permutation * (vo + gamma));
    let shifted = beta * zeta;
    let twice = shifted * key.coset_shift;
    let identity = (vl + shifted + gamma)
        * (vr + twice + gamma)
        * (vo + twice * key.coset_shift + gamma)
        * alpha;
    let [ql, qr, qm, qo, qk] = key.q;
    let [_, _, s3] = key.s;
    let n_plus_two = zeta.pow([(1u64 << key.log_size) + 2]);
    let terms: [(Fr, G1Affine); 10] = [
        (Fr::one(), qk),
        (vl, ql),
        (vr, qr),
        (vl * vr, qm),
        (vo, qo),
        (permutation * beta, s3),
        (first - identity, proof.points[3]),
        (-vanishing, proof.points[4]),
        (-vanishing * n_plus_two, proof.points[5]),
        (-vanishing * n_plus_two * n_plus_two, proof.points[6]),
    ];
    let linearised: G1Affine = terms
        .iter()
        .fold(G1Projective::zero(), |sum, (k, p)| sum + *p * *k)
        .into_affine();

    // Step 7.
    let zeta_bytes = fr_be(&zeta);
    let d_bytes = fr_be(&d);
    let [s1p, s2p, _] = key.s.map(|p| g1_raw(&p));
    let linearised_raw = g1_raw(&linearised);
    let value_bytes: Vec<[u8; 32]> = proof.values.iter().map(fr_be).collect();
    let mut v_parts: Vec<&[u8]> = vec![
        b"gamma",
        &zeta_bytes,
        &linearised_raw,
        &l,
        &r,
        &o,
        &s1p,
        &s2p,
        &d_bytes,
    ];
    v_parts.extend(value_bytes.iter().map(|b| &b[..]));
    let v_hash = sha(&v_parts);
    let v_pre = v_parts.concat();
    let v = reduce(&v_hash);
    let fold = [
        (proof.points[0], vl),
        (proof.points[1], vr),
        (proof.points[2], vo),
        (key.s[0], vs1),
        (key.s[1], vs2),
    ];
    let mut folded = G1Projective::from(linearised);
    let mut f = d;
    let mut power = v;
    for (p, value) in fold {
        folded += p * power;
        f += power * value;
        power *= v;
    }
    let folded = folded.into_affine();

    // Step 8.
    let folded_raw = g1_raw(&folded);
    let v_bytes = fr_be(&v);
    let lambda_parts: Vec<&[u8]> = match last {
        Last::Spec => vec![b"lambda", &folded_raw, &w, &z, &wp, &zeta_bytes, &v_bytes],
        Last::WithoutW => vec![b"lambda", &folded_raw, &z, &wp, &zeta_bytes, &v_bytes],
        Last::WithoutWPrime => vec![b"lambda", &folded_raw, &w, &z, &zeta_bytes, &v_bytes],
        Last::WithoutBoth => vec![b"lambda", &folded_raw, &z, &zeta_bytes, &v_bytes],
        Last::ZetaAndVOnly => vec![b"lambda", &zeta_bytes, &v_bytes],
        Last::One | Last::V => vec![b"lambda", &folded_raw, &w, &z, &wp, &zeta_bytes, &v_bytes],
    };
    let lambda_hash = sha(&lambda_parts);
    let lambda_pre = lambda_parts.concat();
    let lambda = match last {
        Last::One => Fr::one(),
        Last::V => v,
        _ => reduce(&lambda_hash),
    };

    Ok(Transcript {
        hashes: [
            gamma_hash,
            beta_hash,
            alpha_hash,
            zeta_hash,
            v_hash,
            lambda_hash,
        ],
        preimages: vec![gamma_pre, beta_pre, alpha_pre, zeta_pre, v_pre, lambda_pre],
        gamma,
        beta,
        alpha,
        zeta,
        v,
        lambda,
        d,
        f,
        linearised,
        folded,
        first,
        pi,
    })
}

/// The two sides of step 8's pairing check: it holds when
/// `e(left, G2) = e(right, secret)`.
pub fn sides(key: &KeyRef, proof: &ProofRef, t: &Transcript) -> (G1Affine, G1Affine) {
    let [_, _, _, z, _, _, _, w, wp] = proof.points;
    let zw = proof.values[5];
    let left = G1Projective::from(t.folded)
        + z * t.lambda
        + G1Affine::generator() * -(t.f + t.lambda * zw)
        + w * t.zeta
        + wp * (t.lambda * key.omega * t.zeta);
    let right = w + wp * t.lambda;
    (left.into_affine(), right.into_affine())
}

/// The reference verifier: whether the proof holds, for the form of the last
/// hash. A proof for which step 5 has no inverse does not hold.
pub fn accepts(key: &KeyRef, inputs: &[[u8; 32]], proof: &ProofRef, last: Last) -> bool {
    let Ok(t) = transcript(key, inputs, proof, last) else {
        return false;
    };
    let (left, right) = sides(key, proof, &t);
    let product = Bls12_381::multi_pairing(
        [left, (-right.into_group()).into_affine()],
        [G2Affine::generator(), key.secret],
    );
    product.0.is_one()
}

// The forgeries of spec 15.16 that need no secret (see `plonk_verifier.rs`).

pub fn g1() -> G1Affine {
    G1Affine::generator()
}

/// A key whose eight G1 points are known multiples of the generator, with the
/// real secret point of the 4x4 key.
pub fn toy_key() -> (KeyRef, [Fr; 8]) {
    let mut key = KeyRef::parse(&key_bytes(2), log_size(2));
    let k: [Fr; 8] = [101u64, 103, 107, 109, 113, 127, 131, 137].map(Fr::from);
    key.s = [0, 1, 2].map(|i| (g1() * k[i]).into_affine());
    key.q = [3, 4, 5, 6, 7].map(|i| (g1() * k[i]).into_affine());
    (key, k)
}

/// A forgery against a last challenge that does not cover W': Z commits to
/// the constant zw, W is solved, W' is solved from lambda.
pub fn forge_without_w_prime(last: Last) -> (KeyRef, Vec<[u8; 32]>, ProofRef) {
    assert!(!matches!(last, Last::Spec | Last::WithoutW));
    let (key, _) = toy_key();
    let inputs = vector("valid", 2).inputs;
    let zc = Fr::from(997u64);
    let mut proof = ProofRef {
        points: [
            (g1() * Fr::from(11u64)).into_affine(),
            (g1() * Fr::from(12u64)).into_affine(),
            (g1() * Fr::from(13u64)).into_affine(),
            (g1() * zc).into_affine(),
            (g1() * Fr::from(15u64)).into_affine(),
            (g1() * Fr::from(16u64)).into_affine(),
            (g1() * Fr::from(17u64)).into_affine(),
            g1(),
            g1(),
        ],
        values: [3u64, 5, 7, 9, 11]
            .map(Fr::from)
            .into_iter()
            .chain([zc])
            .collect::<Vec<_>>()
            .try_into()
            .unwrap(),
    };
    // F, f and zeta do not depend on W or W'.
    let t = transcript(&key, &inputs, &proof, Last::Spec).unwrap();
    let denominator = key.omega * t.zeta - t.zeta;
    let w = (G1Projective::from(t.folded) - g1() * t.f) * denominator.inverse().unwrap();
    proof.points[7] = w.into_affine();
    let t = transcript(&key, &inputs, &proof, last).unwrap();
    proof.points[8] = (proof.points[7] * (-t.lambda.inverse().unwrap())).into_affine();
    (key, inputs, proof)
}

/// A forgery against a last challenge that does not cover W: the openings at
/// zeta are honest values of constant polynomials, zw is solved so that the
/// linearised polynomial takes the claimed value, W' is chosen, and W is solved
/// after lambda.
pub fn forge_without_w() -> (KeyRef, Vec<[u8; 32]>, ProofRef) {
    let (key, k) = toy_key();
    let inputs = vector("valid", 2).inputs;
    let c: [Fr; 7] = [21u64, 22, 23, 24, 25, 26, 27].map(Fr::from);
    let mut proof = ProofRef {
        points: [
            (g1() * c[0]).into_affine(),
            (g1() * c[1]).into_affine(),
            (g1() * c[2]).into_affine(),
            (g1() * c[3]).into_affine(),
            (g1() * c[4]).into_affine(),
            (g1() * c[5]).into_affine(),
            (g1() * c[6]).into_affine(),
            g1(),
            g1(),
        ],
        values: [c[0], c[1], c[2], k[0], k[1], Fr::from(0u64)],
    };
    let t = transcript(&key, &inputs, &proof, Last::Spec).unwrap();
    let (l, r, o, s1, s2) = (c[0], c[1], c[2], k[0], k[1]);
    let (ql, qr, qm, qo, qk, s3) = (k[3], k[4], k[5], k[6], k[7], k[2]);
    let (zc, h0, h1, h2) = (c[3], c[4], c[5], c[6]);
    let (gm, bt, al, ze) = (t.gamma, t.beta, t.alpha, t.zeta);
    let n = 1u64 << log_size(2);
    let vanishing = ze.pow([n]) - Fr::from(1u64);
    let shift = ze.pow([n + 2]);
    let u = key.coset_shift;
    let perm_base = (l + bt * s1 + gm) * (r + bt * s2 + gm) * al;
    let identity = (l + bt * ze + gm) * (r + bt * ze * u + gm) * (o + bt * ze * u * u + gm) * al;
    let constant = qk + l * ql + r * qr + l * r * qm + o * qo + (t.first - identity) * zc
        - vanishing * (h0 + shift * h1 + shift * shift * h2);
    let zw = (t.first - t.pi - constant) * (perm_base * (bt * s3 + o + gm)).inverse().unwrap();
    proof.values[5] = zw;
    let t = transcript(&key, &inputs, &proof, Last::Spec).unwrap();
    assert_eq!(t.linearised, (g1() * t.d).into_affine(), "D = d G");
    assert_eq!(t.folded, (g1() * t.f).into_affine(), "F = f G");
    // W' opens the shifted claim: w'(zeta) = (z - zw) / (zeta - omega zeta).
    let wp = (zc - zw) * (ze - key.omega * ze).inverse().unwrap();
    proof.points[8] = (g1() * wp).into_affine();
    let t = transcript(&key, &inputs, &proof, Last::WithoutW).unwrap();
    proof.points[7] = (g1() * (-t.lambda * wp)).into_affine();
    (key, inputs, proof)
}
