//! Shared by the `stark_*` tests: the parameters file, a set of valid proofs made by
//! the native prover, and the program's verdict as an error code.
//!
//! Written from spec 15.17 (layout, lengths, steps and errors). The layout constants
//! below are the spec's numbers, not read from the program.

#![allow(dead_code)]

pub mod forger;

use std::sync::OnceLock;
use sudoku_bounty::admission::proof::stark::{verify, Parameters};

pub const MARKER: &[u8] = b"sudoku-bounty/unaudited-verifier/v1";
pub const PARAMS_LEN: usize = 268 + 364 + 220;

/// Error codes of `program/src/error.rs`.
pub const INVALID_PROOF_LENGTH: u32 = 6036;
pub const INVALID_PROOF: u32 = 6038;
pub const INVALID_VERIFYING_KEY: u32 = 6039;

/// The KoalaBear prime.
pub const P: u32 = 0x7f00_0001;

// The layout of spec 15.17, in 32-bit words.
pub const ROOTS_AT: usize = 0;
pub const OPENED_AT: usize = 24;
pub const OPENED_WORDS: usize = 368;
pub const FOLD_ROOTS_AT: usize = OPENED_AT + OPENED_WORDS; // 392
pub const FINAL_AT: usize = FOLD_ROOTS_AT + 24; // 416
pub const WITNESS_AT: usize = FINAL_AT + 4; // 420
pub const QUERIES_AT: usize = WITNESS_AT + 1; // 421
pub const QUERIES: usize = 22;
pub const QUERY_WORDS: usize = 256;
pub const DIGESTS_AT: usize = QUERIES_AT + QUERIES * QUERY_WORDS; // 6053
/// 24,212 bytes.
pub const FIXED_BYTES: usize = 4 * DIGESTS_AT;
pub const MAX_DIGESTS: usize = 764;

pub fn params_path() -> String {
    format!(
        "{}/src/admission/proof/keys/plonky3/4x4.params",
        env!("CARGO_MANIFEST_DIR")
    )
}

pub fn params_file() -> &'static [u8] {
    static FILE: OnceLock<Vec<u8>> = OnceLock::new();
    FILE.get_or_init(|| std::fs::read(params_path()).unwrap())
}

/// The file without its marker: the three strings.
pub fn params_body() -> &'static [u8] {
    params_file().strip_prefix(MARKER).expect("the marker")
}

pub fn stark_bytes() -> &'static [u8] {
    &params_body()[..268]
}
pub fn pcs_bytes() -> &'static [u8] {
    &params_body()[268..268 + 364]
}
pub fn fri_bytes() -> &'static [u8] {
    &params_body()[268 + 364..]
}

/// The program's verdict: `Ok`, or the custom error code.
pub fn verdict_with(
    file: &[u8],
    wallet: &[u8; 32],
    givens: &[u8; 16],
    proof: &[u8],
) -> Result<(), u32> {
    use pinocchio::error::ProgramError;
    let code = |e: ProgramError| match e {
        ProgramError::Custom(c) => c,
        other => panic!("not a custom error: {other:?}"),
    };
    let parameters = Parameters::parse(file).map_err(code)?;
    verify(&parameters, wallet, givens, proof).map_err(code)
}

pub fn verdict(wallet: &[u8; 32], givens: &[u8; 16], proof: &[u8]) -> Result<(), u32> {
    verdict_with(params_body(), wallet, givens, proof)
}

/// Like `verdict`, with the proof copied to an address that is `offset` bytes past a
/// multiple of four.
pub fn verdict_at(
    offset: usize,
    wallet: &[u8; 32],
    givens: &[u8; 16],
    proof: &[u8],
) -> Result<(), u32> {
    let mut buffer = vec![0u8; proof.len() + 8];
    let start = (4 - buffer.as_ptr() as usize % 4) % 4 + offset;
    buffer[start..start + proof.len()].copy_from_slice(proof);
    verdict(wallet, givens, &buffer[start..start + proof.len()])
}

/// A solved 4x4 board and the givens a bounty would hold for it.
#[derive(Clone)]
pub struct Board {
    pub givens: [u8; 16],
    pub solution: [u8; 16],
}

const BASE: [u8; 16] = [1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1];

/// Several boards: other digits, other rows, other holes.
pub fn boards() -> Vec<Board> {
    let relabel = |map: [u8; 5], grid: [u8; 16]| grid.map(|c| map[usize::from(c)]);
    let swap_rows = |grid: [u8; 16]| {
        let mut out = grid;
        out[..4].copy_from_slice(&grid[4..8]);
        out[4..8].copy_from_slice(&grid[..4]);
        out[8..12].copy_from_slice(&grid[12..]);
        out[12..].copy_from_slice(&grid[8..12]);
        out
    };
    let solutions = [
        BASE,
        relabel([0, 4, 3, 2, 1], BASE),
        swap_rows(relabel([0, 2, 4, 1, 3], BASE)),
        swap_rows(BASE),
    ];
    let masks: [u16; 4] = [0b1000_0100_0010_0001, 0xffff, 0, 0b0101_1010_0110_1001];
    solutions
        .iter()
        .zip(masks)
        .map(|(solution, mask)| Board {
            givens: std::array::from_fn(|i| if mask >> i & 1 == 1 { solution[i] } else { 0 }),
            solution: *solution,
        })
        .collect()
}

pub fn wallet(n: u8) -> [u8; 32] {
    std::array::from_fn(|i| n.wrapping_mul(37).wrapping_add((i as u8).wrapping_mul(11)))
}

pub fn entropy(n: u8) -> [u8; 32] {
    [n; 32]
}

/// One valid proof with what it was made for: Plonky3's own proof and its bytes in the
/// program's layout.
pub struct Case {
    pub board: Board,
    pub wallet: [u8; 32],
    pub entropy: [u8; 32],
    pub plonky3: sudoku_circuit_plonky3::config::Proof,
    pub proof: Vec<u8>,
}

pub fn make_case(n: u8) -> Case {
    use sha2::{Digest, Sha256};
    let boards = boards();
    let board = boards[usize::from(n) % boards.len()].clone();
    let (wallet, entropy) = (wallet(n), entropy(n.wrapping_add(1)));
    let seed: [u8; 32] =
        Sha256::digest([b"stark test seed".as_slice(), &entropy, &wallet].concat()).into();
    let plonky3 =
        sudoku_circuit_plonky3::prove_unchecked(&wallet, &board.givens, &board.solution, seed)
            .unwrap();
    assert!(sudoku_circuit_plonky3::plonky3_accepts(
        &wallet,
        &board.givens,
        &plonky3
    ));
    let proof = sudoku_circuit_plonky3::layout::proof_bytes(&plonky3);
    Case {
        board,
        wallet,
        entropy,
        plonky3,
        proof,
    }
}

/// Valid proofs over several boards, wallets and entropies. Made once.
pub fn cases() -> &'static [Case] {
    static CASES: OnceLock<Vec<Case>> = OnceLock::new();
    CASES.get_or_init(|| (0..6u8).map(make_case).collect())
}

pub fn first() -> &'static Case {
    &cases()[0]
}

pub fn verdict_of(case: &Case, proof: &[u8]) -> Result<(), u32> {
    verdict(&case.wallet, &case.board.givens, proof)
}

pub fn word(proof: &[u8], index: usize) -> u32 {
    u32::from_le_bytes(proof[4 * index..4 * index + 4].try_into().unwrap())
}

pub fn set_word(proof: &mut [u8], index: usize, value: u32) {
    proof[4 * index..4 * index + 4].copy_from_slice(&value.to_le_bytes());
}

pub fn digests_of(proof: &[u8]) -> usize {
    (proof.len() - FIXED_BYTES) / 32
}

// ---------------------------------------------------------------------------
// A reference of the transcript (spec 15.17, "Transcript"), written from the spec.
// ---------------------------------------------------------------------------

pub fn sha(parts: &[&[u8]]) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part);
    }
    hasher.finalize().into()
}

/// The 27 public inputs of spec 15.17 as field elements: the wallet in chunks of 3 bytes,
/// little-endian, the last of 2 bytes; then the givens.
pub fn public_inputs(wallet: &[u8; 32], givens: &[u8; 16]) -> Vec<u32> {
    let mut out: Vec<u32> = wallet
        .chunks(3)
        .map(|c| c.iter().rev().fold(0u32, |n, b| n << 8 | u32::from(*b)))
        .collect();
    assert_eq!(out.len(), 11);
    out.extend(givens.iter().map(|g| u32::from(*g)));
    out
}

/// `a * 2^32 mod P`, the form Plonky3 stores and hashes.
pub fn scaled(a: u32) -> u32 {
    ((u64::from(a) << 32) % u64::from(P)) as u32
}

pub fn scaled_inputs(wallet: &[u8; 32], givens: &[u8; 16]) -> Vec<u8> {
    public_inputs(wallet, givens)
        .into_iter()
        .flat_map(|a| scaled(a).to_le_bytes())
        .collect()
}

/// Everything the transcript gives for a proof.
pub struct Drawn {
    pub alpha: [u32; 4],
    pub zeta: [u32; 4],
    pub gamma: [u32; 4],
    pub betas: [[u32; 4]; 3],
    /// The number drawn for the grinding check, in full.
    pub grinding: u32,
    /// The 22 numbers drawn for the queries, in full, before they are cut to 13 bits.
    pub numbers: [u32; 22],
    pub indices: [u32; 22],
    /// Draws of challenges that were skipped for being at least `P`.
    pub skipped: usize,
    /// Every hash input, in the order the spec's transcript takes them: one per absorption,
    /// and one for each time the state is used up.
    pub preimages: Vec<Vec<u8>>,
    /// The number of hashes taken before each of the spec's steps 4 (after `zeta`), 5
    /// (after the grinding check) and 6.
    pub hashes_after_zeta: usize,
    /// The number of hashes taken when the grinding check is made: after the witness is
    /// absorbed and before any number is read from it.
    pub hashes_at_grinding: usize,
}

struct Ref {
    state: [u8; 32],
    used: usize,
    preimages: Vec<Vec<u8>>,
    skipped: usize,
}

impl Ref {
    fn absorb(&mut self, parts: &[&[u8]]) {
        let mut input = self.state.to_vec();
        parts.iter().for_each(|p| input.extend_from_slice(p));
        self.state = sha(&[&input]);
        self.preimages.push(input);
        self.used = 0;
    }
    fn number(&mut self) -> u32 {
        if self.used == 8 {
            self.preimages.push(self.state.to_vec());
            self.state = sha(&[&self.state]);
            self.used = 0;
        }
        self.used += 1;
        let at = 32 - 4 * self.used;
        u32::from_be_bytes(self.state[at..at + 4].try_into().unwrap())
    }
    fn challenge(&mut self) -> [u32; 4] {
        std::array::from_fn(|_| loop {
            let v = self.number() & 0x7fff_ffff;
            if v < P {
                return v;
            }
            self.skipped += 1;
        })
    }
}

/// The transcript of a proof in the program's layout, for a wallet and givens.
pub fn transcript(wallet: &[u8; 32], givens: &[u8; 16], proof: &[u8]) -> Drawn {
    let region = |at: usize, words: usize| &proof[4 * at..4 * (at + words)];
    let mut t = Ref {
        state: [0; 32],
        used: 8,
        preimages: vec![],
        skipped: 0,
    };
    // The first absorption has no state before it.
    let first = [
        stark_bytes(),
        region(0, 8),
        scaled_inputs(wallet, givens).as_slice(),
    ]
    .concat();
    t.state = sha(&[&first]);
    t.preimages.push(first);
    t.used = 0;
    let alpha = t.challenge();
    t.absorb(&[region(8, 8), region(16, 8)]);
    let zeta = t.challenge();
    let hashes_after_zeta = t.preimages.len();
    t.absorb(&[pcs_bytes(), region(OPENED_AT, OPENED_WORDS)]);
    let gamma = t.challenge();
    t.absorb(&[fri_bytes(), region(FOLD_ROOTS_AT, 8)]);
    let beta1 = t.challenge();
    t.absorb(&[region(FOLD_ROOTS_AT + 8, 8)]);
    let beta2 = t.challenge();
    t.absorb(&[region(FOLD_ROOTS_AT + 16, 8)]);
    let beta3 = t.challenge();
    t.absorb(&[region(FINAL_AT, 4)]);
    t.absorb(&[region(WITNESS_AT, 1)]);
    let hashes_at_grinding = t.preimages.len();
    let grinding = t.number();
    let numbers: [u32; 22] = std::array::from_fn(|_| t.number());
    Drawn {
        alpha,
        zeta,
        gamma,
        betas: [beta1, beta2, beta3],
        grinding,
        numbers,
        indices: numbers.map(|n| n & 0x1fff),
        skipped: t.skipped,
        preimages: t.preimages,
        hashes_after_zeta,
        hashes_at_grinding,
    }
}

/// How many digests each of the six trees needs from the proof for these query positions:
/// the random polynomial, the trace, the quotient, then the three folding rounds.
pub fn digests_needed(indices: &[u32; 22]) -> [usize; 6] {
    let trees = [(0, 13), (0, 13), (0, 13), (3, 10), (6, 7), (7, 6)];
    trees.map(|(shift, levels)| {
        let mut nodes: Vec<u32> = indices.iter().map(|i| i >> shift).collect();
        nodes.sort_unstable();
        nodes.dedup();
        let mut count = 0;
        for _ in 0..levels {
            count += nodes.iter().filter(|n| !nodes.contains(&(*n ^ 1))).count();
            nodes = nodes.iter().map(|n| n >> 1).collect();
            nodes.dedup();
        }
        count
    })
}

/// Runs `f` on every item of `items`, on several threads.
pub fn par_each<T: Sync>(items: &[T], f: impl Fn(&T) + Sync) {
    let threads = 8;
    let per = items.len().div_ceil(threads).max(1);
    std::thread::scope(|s| {
        for part in items.chunks(per) {
            let f = &f;
            s.spawn(move || part.iter().for_each(f));
        }
    });
}

/// The words of a query's rows, without the salts, as (first word, number of words), in
/// the layout of spec 15.17: the random polynomial's row (8), the trace's (20), each quotient
/// chunk's (8); each is followed by 8 of salt.
pub fn row_words() -> Vec<usize> {
    let mut out: Vec<usize> = (0..8).collect();
    out.extend(16..36);
    for chunk in 0..8 {
        out.extend(44 + 16 * chunk..52 + 16 * chunk);
    }
    out
}

/// The words of a query's folding rounds that are values (28, 28 and 4), without the salts.
pub fn sibling_words() -> Vec<usize> {
    let mut out: Vec<usize> = (172..200).collect();
    out.extend(208..236);
    out.extend(244..248);
    out
}

/// The salts of a query.
pub fn salt_words() -> Vec<usize> {
    let mut out: Vec<usize> = (8..16).collect();
    out.extend(36..44);
    for chunk in 0..8 {
        out.extend(52 + 16 * chunk..60 + 16 * chunk);
    }
    out.extend(200..208);
    out.extend(236..244);
    out.extend(248..256);
    out
}

/// The hashes a tree takes to go from its query leaves to its root: one per leaf of each
/// query, and one per node above them, counted from the distinct nodes of each level.
pub fn tree_hashes(indices: &[u32; 22], shift: usize, levels: usize) -> usize {
    let mut nodes: Vec<u32> = indices.iter().map(|i| i >> shift).collect();
    nodes.sort_unstable();
    nodes.dedup();
    let mut count = indices.len();
    for _ in 0..levels {
        nodes = nodes.iter().map(|n| n >> 1).collect();
        nodes.dedup();
        count += nodes.len();
    }
    count
}

/// Hash counts of the six trees, for query positions.
pub fn merkle_hashes(indices: &[u32; 22]) -> [usize; 6] {
    [(0, 13), (0, 13), (0, 13), (3, 10), (6, 7), (7, 6)].map(|(s, l)| tree_hashes(indices, s, l))
}
