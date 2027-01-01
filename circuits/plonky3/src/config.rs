//! Plonky3's configuration (spec 15.17, "Proof system"): KoalaBear, its extension
//! of degree 4, SHA-256 and hiding FRI.

use crate::air::Val;
use p3_challenger::{HashChallenger, SerializingChallenger32};
use p3_commit::ExtensionMmcs;
use p3_dft::Radix2DitParallel;
use p3_field::extension::BinomialExtensionField;
use p3_fri::{FriParameters, HidingFriPcs};
use p3_merkle_tree::MerkleTreeHidingMmcs;
use p3_symmetric::{CompressionFunctionFromHasher, CryptographicHasher, SerializingHasher};
use p3_uni_stark::StarkConfig;
use rand::{rngs::StdRng, SeedableRng};

/// SHA-256 of the `sha2` crate.
#[derive(Clone, Copy, Debug)]
pub struct Sha256;

impl CryptographicHasher<u8, [u8; 32]> for Sha256 {
    fn hash_iter<I: IntoIterator<Item = u8>>(&self, input: I) -> [u8; 32] {
        let bytes: Vec<u8> = input.into_iter().collect();
        sha256(&bytes)
    }
}

fn sha256(bytes: &[u8]) -> [u8; 32] {
    use sha2::Digest;
    #[cfg(feature = "recording")]
    recording::record(bytes);
    sha2::Sha256::digest(bytes).into()
}

/// What this thread hashes, for the test of the program's parameters file.
#[cfg(feature = "recording")]
pub mod recording {
    use std::cell::RefCell;

    std::thread_local! {
        static INPUTS: RefCell<Option<Vec<Vec<u8>>>> = const { RefCell::new(None) };
    }

    pub(super) fn record(bytes: &[u8]) {
        INPUTS.with_borrow_mut(|inputs| {
            if let Some(inputs) = inputs {
                inputs.push(bytes.to_vec());
            }
        });
    }

    /// Runs `f` and returns every input that Plonky3 hashed on this thread meanwhile.
    pub fn hashed_by(f: impl FnOnce()) -> Vec<Vec<u8>> {
        INPUTS.set(Some(Vec::new()));
        f();
        INPUTS.take().unwrap_or_default()
    }
}

pub type Challenge = BinomialExtensionField<Val, 4>;
/// Eight elements of 31 bits: 248 bits of salt for each leaf.
type ValMmcs = MerkleTreeHidingMmcs<
    Val,
    u8,
    SerializingHasher<Sha256>,
    CompressionFunctionFromHasher<Sha256, 2, 32>,
    StdRng,
    2,
    32,
    8,
>;
type ChallengeMmcs = ExtensionMmcs<Val, Challenge, ValMmcs>;
type Pcs = HidingFriPcs<Val, Radix2DitParallel<Val>, ValMmcs, ChallengeMmcs, StdRng>;
type Challenger = SerializingChallenger32<Val, HashChallenger<u8, Sha256, 32>>;
pub type Config = StarkConfig<Pcs, Challenge, Challenger>;
pub type Proof = p3_uni_stark::Proof<Config>;

/// log2 of the trace's rows. Plonky3 doubles them for hiding.
pub const LOG_ROWS: usize = 6;
pub const QUERIES: usize = 22;
const LOG_BLOWUP: usize = 6;
const LOG_ARITY: usize = 3;
const GRINDING_BITS: usize = 16;
const RANDOM_CODEWORDS: usize = 4;

/// `seed` feeds the prover's masks. A verifier never draws from it.
pub fn config(seed: [u8; 32]) -> Config {
    let mut rng = StdRng::from_seed(seed);
    let mmcs = ValMmcs::new(
        SerializingHasher::new(Sha256),
        CompressionFunctionFromHasher::new(Sha256),
        0,
        StdRng::from_rng(&mut rng),
    );
    let fri = FriParameters {
        log_blowup: LOG_BLOWUP,
        log_final_poly_len: 0,
        max_log_arity: LOG_ARITY,
        num_queries: QUERIES,
        batch_proof_of_work_bits: 0,
        commit_proof_of_work_bits: 0,
        query_proof_of_work_bits: GRINDING_BITS,
        mmcs: ChallengeMmcs::new(mmcs.clone()),
    };
    let pcs = Pcs::new(
        Radix2DitParallel::default(),
        mmcs,
        fri,
        RANDOM_CODEWORDS,
        StdRng::from_rng(&mut rng),
    );
    Config::new(pcs, Challenger::from_hasher(Vec::new(), Sha256))
}
