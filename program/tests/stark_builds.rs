//! The two builds of spec 10 and the STARK parameters file in them (spec 15.6, 15.17; threat
//! model row 38): the default build holds neither the marker nor any of the three strings of
//! the parameters file; the build with `devnet-test-keys` holds the whole file, marker
//! included. A missing binary fails the test with the command that builds it.

mod stark_support;

use stark_support::*;

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    assert!(!needle.is_empty());
    haystack.windows(needle.len()).any(|w| w == needle)
}

fn read(dir: &str) -> Vec<u8> {
    let path = format!(
        "{}/../target/{dir}/sudoku_bounty.so",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read(&path).unwrap_or_else(|e| {
        panic!("cannot read {path}: {e}; build it: cargo build-sbf --manifest-path program/Cargo.toml --tools-version v1.57 [--features devnet-test-keys --sbf-out-dir target/deploy-devnet]")
    })
}

#[test]
fn the_default_build_has_neither_the_marker_nor_any_part_of_the_parameters_file() {
    let elf = read("deploy");
    assert!(!contains(&elf, MARKER));
    assert!(!contains(&elf, b"unaudited-verifier"));
    assert!(!contains(&elf, params_file()));
    for (name, part) in [
        ("stark", stark_bytes()),
        ("pcs", pcs_bytes()),
        ("fri", fri_bytes()),
    ] {
        assert!(
            !contains(&elf, part),
            "the {name} string is in the default build"
        );
        // Nor a long piece of it: a build must not hold it in pieces.
        for piece in part
            .chunks(32)
            .filter(|p| p.len() == 32 && p.iter().any(|b| *b != 0))
        {
            assert!(
                !contains(&elf, piece),
                "a piece of the {name} string is in the default build"
            );
        }
    }
}

#[test]
fn the_devnet_build_has_the_whole_parameters_file_with_its_marker() {
    let elf = read("deploy-devnet");
    assert!(contains(&elf, MARKER));
    assert!(contains(&elf, params_file()), "the file, marker included");
    for part in [stark_bytes(), pcs_bytes(), fri_bytes()] {
        assert!(contains(&elf, part));
    }
}

#[test]
fn the_harness_build_has_the_parameters_in_no_form() {
    // The test program takes its parameters from an account (spec 15.13).
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../target/deploy-harness/verifier_harness.so"
    );
    let elf = std::fs::read(path).unwrap();
    assert!(!contains(&elf, MARKER));
    assert!(!contains(&elf, stark_bytes()));
}
