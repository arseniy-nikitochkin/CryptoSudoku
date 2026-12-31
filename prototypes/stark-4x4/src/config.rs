//! The proof system's configuration: KoalaBear, its quartic extension and SHA-256.
use crate::Val;
use p3_challenger::{HashChallenger, SerializingChallenger32};
use p3_commit::ExtensionMmcs;
use p3_dft::Radix2DitParallel;
use p3_field::extension::BinomialExtensionField;
use p3_fri::{FriParameters, HidingFriPcs};
use p3_merkle_tree::MerkleTreeHidingMmcs;
use p3_symmetric::{CompressionFunctionFromHasher, CryptographicHasher, SerializingHasher};
use p3_uni_stark::StarkConfig;
use rand::{rngs::StdRng, SeedableRng};

/// SHA-256: the runtime's syscall on Solana, the `sha2` crate elsewhere.
#[derive(Clone, Copy, Debug)]
pub struct Sha256;

impl CryptographicHasher<u8, [u8; 32]> for Sha256 {
    fn hash_iter<I: IntoIterator<Item = u8>>(&self, input: I) -> [u8; 32] {
        let bytes: alloc::vec::Vec<u8> = input.into_iter().collect();
        sha256(&bytes)
    }
}

#[cfg(not(target_os = "solana"))]
pub fn sha256(bytes: &[u8]) -> [u8; 32] {
    use sha2::Digest;
    RECORD.with_borrow_mut(|record| {
        if let Some(record) = record {
            record.push(bytes.to_vec());
        }
    });
    sha2::Sha256::digest(bytes).into()
}

#[cfg(not(target_os = "solana"))]
std::thread_local! {
    /// When set, every input this thread hashes. Tests read the transcript's fixed parts from it.
    pub static RECORD: core::cell::RefCell<Option<alloc::vec::Vec<alloc::vec::Vec<u8>>>> =
        const { core::cell::RefCell::new(None) };
}

#[cfg(target_os = "solana")]
pub fn sha256(bytes: &[u8]) -> [u8; 32] {
    let parts = [bytes];
    let mut out = [0u8; 32];
    // SAFETY: a slice is a pointer and a u64 length on this target, the form the syscall
    // reads; one part is passed; `out` holds the 32 bytes it writes.
    unsafe {
        solana_define_syscall::definitions::sol_sha256(parts.as_ptr().cast(), 1, out.as_mut_ptr())
    };
    out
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

#[derive(Clone, Copy, Debug)]
pub struct Params {
    pub log_rows: usize,
    pub log_blowup: usize,
    pub queries: usize,
    pub query_pow: usize,
    pub log_arity: usize,
    pub log_final: usize,
}

/// `seed` feeds the prover's masks. A verifier never draws from it.
pub fn config(p: Params, seed: [u8; 32]) -> Config {
    let mut rng = StdRng::from_seed(seed);
    let mmcs = ValMmcs::new(
        SerializingHasher::new(Sha256),
        CompressionFunctionFromHasher::new(Sha256),
        0,
        StdRng::from_rng(&mut rng),
    );
    let fri = FriParameters {
        log_blowup: p.log_blowup,
        log_final_poly_len: p.log_final,
        max_log_arity: p.log_arity,
        num_queries: p.queries,
        batch_proof_of_work_bits: 0,
        commit_proof_of_work_bits: 0,
        query_proof_of_work_bits: p.query_pow,
        mmcs: ChallengeMmcs::new(mmcs.clone()),
    };
    let pcs = Pcs::new(
        Radix2DitParallel::default(),
        mmcs,
        fri,
        4,
        StdRng::from_rng(&mut rng),
    );
    Config::new(pcs, Challenger::from_hasher(alloc::vec::Vec::new(), Sha256))
}
