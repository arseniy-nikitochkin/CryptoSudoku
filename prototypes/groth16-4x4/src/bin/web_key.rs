//! Writes the proving key that `web/measure.mjs` serves to the browser. The
//! same fixed test randomness as `onchain/tests/verify.rs`, so the browser's
//! proof verifies under that test's key.

use std::{env, fs, io::BufWriter};

use ark_serialize::CanonicalSerialize;
use ark_std::rand::{rngs::StdRng, SeedableRng};
use groth16_4x4::groth16;

fn main() {
    let path = env::args().nth(1).expect("usage: web_key <file>");
    let key = groth16::insecure_setup(&mut StdRng::from_seed([1; 32]));
    let file = BufWriter::new(fs::File::create(path).expect("the directory exists"));
    key.serialize_uncompressed(file)
        .expect("the file is writable");
}
