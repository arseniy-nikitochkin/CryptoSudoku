//! Makes the devnet test keys of the first scheme (spec 15.6): one proving key
//! and one verifying key per board size.
//!
//! The setup is run by one party and is insecure by design: whoever runs it could
//! keep its secrets and forge proofs. The secrets come from the operating system
//! and are dropped when the program ends. Keys that bounties already use must not
//! be replaced: a new key needs a new scheme id (spec 15.2), so the program
//! writes nothing when one of the files exists.

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
};

use sudoku_circuit_arkworks::groth16::{
    one_party_setup, proving_key_bytes, verifying_key_bytes, INSECURE_SETUP_MARKER,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let circuit = Path::new(env!("CARGO_MANIFEST_DIR"));
    let proving = circuit.join("keys");
    let verifying = circuit.join("../../program/src/admission/proof/keys");
    fs::create_dir_all(&proving)?;
    fs::create_dir_all(&verifying)?;
    let files = |box_side: u8| {
        let side = box_side.pow(2);
        [
            verifying.join(format!("{side}x{side}.vk")),
            proving.join(format!("{side}x{side}.pk")),
        ]
    };
    if let Some(path) = (2..=4).flat_map(files).find(|path| path.exists()) {
        return Err(format!("{} exists", path.display()).into());
    }

    for box_side in 2..=4 {
        let mut entropy = [0; 32];
        getrandom::fill(&mut entropy)?;
        let key = one_party_setup(box_side, entropy)?;

        let marked = [
            INSECURE_SETUP_MARKER,
            &verifying_key_bytes(box_side, &key.vk)?,
        ]
        .concat();
        let [vk, pk] = files(box_side);
        write_new(&vk, &marked)?;
        write_new(&pk, &proving_key_bytes(&key))?;
    }
    Ok(())
}

fn write_new(path: &Path, bytes: &[u8]) -> Result<(), Box<dyn std::error::Error>> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|error| format!("{}: {error}", path.display()))?;
    file.write_all(bytes)?;
    println!("{}: {} bytes", path.display(), bytes.len());
    Ok(())
}
