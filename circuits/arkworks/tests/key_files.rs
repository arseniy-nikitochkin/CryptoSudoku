//! The committed proving keys (spec 15.12) and the setup binary: file sizes,
//! SHA-256, a checked deserialization of every point, and a setup run that must
//! refuse because every key file exists.

mod common;

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::Instant,
};

use ark_serialize::CanonicalDeserialize;
use sudoku_circuit_arkworks::groth16::{proving_key_bytes, read_proving_key, ProvingKey};

/// Board side, file name, size in bytes (15.12) and SHA-256.
const KEYS: [(u8, &str, usize, &str); 3] = [
    (
        2,
        "4x4",
        73_584,
        "030a6f637aa039d9992a571b0c133e21d2e4b239588eeb29b4b23a848a24c605",
    ),
    (
        3,
        "9x9",
        939_984,
        "60319e31e24ea65fb88434d241e3480370577204b4236c9bd8ee01b34a6a46e7",
    ),
    (
        4,
        "16x16",
        5_942_640,
        "8a46fd750fc5442f1a65aae20821ba94104a62c73dacc70a2bc9c9d85eaf47fc",
    ),
];

fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn pk_path(name: &str) -> PathBuf {
    crate_dir().join(format!("keys/{name}.pk"))
}

fn vk_dir() -> PathBuf {
    crate_dir().join("../../program/src/admission/proof/keys")
}

fn sha256_hex(bytes: &[u8]) -> String {
    solana_sha256_hasher::hash(bytes)
        .to_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[test]
fn every_proving_key_has_the_size_and_the_sha256_of_the_spec() {
    for (_, name, size, hash) in KEYS {
        let bytes = fs::read(pk_path(name)).unwrap();
        assert_eq!(bytes.len(), size, "{name}: size");
        assert_eq!(sha256_hex(&bytes), hash, "{name}: sha256");
    }
}

#[test]
fn the_keys_folder_holds_the_three_proving_keys_and_nothing_else() {
    let names: Vec<String> = fs::read_dir(crate_dir().join("keys"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    let mut expected: Vec<String> = KEYS.iter().map(|k| format!("{}.pk", k.1)).collect();
    let mut names = names;
    names.sort();
    expected.sort();
    assert_eq!(names, expected);
}

/// Every point of the key is on its curve and in its subgroup (a checked
/// deserialization), and writing the key back gives the file's bytes, so the
/// file is the canonical uncompressed form and nothing else.
fn checked_read_and_round_trip(name: &str) -> std::time::Duration {
    let bytes = fs::read(pk_path(name)).unwrap();
    let start = Instant::now();
    let key = ProvingKey::deserialize_uncompressed(&bytes[..])
        .unwrap_or_else(|error| panic!("{name}: {error:?}"));
    let took = start.elapsed();
    assert_eq!(proving_key_bytes(&key), bytes, "{name}: round trip");
    // The unchecked reader gives the same key.
    let unchecked = read_proving_key(&bytes).unwrap();
    assert_eq!(unchecked.vk.gamma_abc_g1, key.vk.gamma_abc_g1, "{name}");
    assert_eq!(unchecked.a_query, key.a_query, "{name}");
    took
}

#[test]
fn the_4x4_and_9x9_proving_keys_pass_the_checked_deserialization() {
    for name in ["4x4", "9x9"] {
        let took = checked_read_and_round_trip(name);
        println!("{name}: checked deserialization took {took:?}");
    }
}

#[test]
fn the_16x16_proving_key_passes_the_checked_deserialization() {
    let took = checked_read_and_round_trip("16x16");
    println!("16x16: checked deserialization took {took:?}");
}

#[test]
fn the_checked_deserialization_refuses_a_point_off_its_curve() {
    // The check above is able to fail: the first point of the 4x4 key is at byte
    // 0 of the key's verifying part; changing its y coordinate leaves the curve.
    let mut bytes = fs::read(pk_path("4x4")).unwrap();
    assert!(ProvingKey::deserialize_uncompressed(&bytes[..]).is_ok());
    // alpha_g1 is the first point of the file: x then y, 48 bytes each,
    // little-endian in arkworks' own form.
    bytes[48] ^= 0x01;
    assert!(ProvingKey::deserialize_uncompressed(&bytes[..]).is_err());
}

// ------------------------------------------------------------ the setup binary

fn snapshot() -> BTreeMap<PathBuf, String> {
    let mut files = BTreeMap::new();
    for dir in [crate_dir().join("keys"), vk_dir()] {
        for entry in fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            // Another folder of keys may sit beside these (another scheme's).
            if path.is_dir() {
                continue;
            }
            files.insert(path.clone(), sha256_hex(&fs::read(&path).unwrap()));
        }
    }
    files
}

fn is_key_file(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()),
        Some("pk") | Some("vk")
    )
}

/// The binary writes to fixed paths of the repository, so it is run only here,
/// where every one of the six files exists. The tests refuse to run it
/// otherwise. Each file is also written with `create_new`, so even a binary that
/// forgot its check could not replace one.
#[test]
fn the_setup_binary_writes_nothing_when_the_key_files_exist() {
    let before = snapshot();
    let key_files = before.keys().filter(|p| is_key_file(p)).count();
    assert_eq!(key_files, 6, "run only with all six key files present");
    for (_, name, _, _) in KEYS {
        assert!(pk_path(name).exists() && vk_dir().join(format!("{name}.vk")).exists());
    }

    let output = Command::new(env!("CARGO_BIN_EXE_devnet_setup"))
        .output()
        .unwrap();

    assert!(!output.status.success(), "the setup must refuse");
    let stderr = String::from_utf8_lossy(&output.stderr);
    // It refuses on the check, before making any key: not on a failed write.
    assert!(stderr.contains("exists"), "{stderr}");
    assert!(!stderr.contains("os error"), "{stderr}");
    assert!(output.stdout.is_empty(), "nothing was written: {output:?}");
    assert_eq!(snapshot(), before, "no file added, removed or changed");
}
