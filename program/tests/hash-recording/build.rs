//! Test only: copies the program's STARK verifier (`program/src/admission/proof/stark.rs`)
//! into `OUT_DIR` with its private items made public and nothing else changed, so
//! `stark_internals` can call the steps that no proof can reach (spec 15.17,
//! "Checks that no proof can reach") and compare intermediate values with a
//! reference. The text of every function is the program's own.

use std::{env, fs, path::Path};

fn main() {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/admission/proof/stark.rs");
    println!("cargo:rerun-if-changed={}", source.display());
    let text = fs::read_to_string(&source).expect("stark.rs");
    let mut out = String::from("pub mod stark_exposed {\n");
    let mut in_attribute = false;
    for line in text.lines() {
        // The inner lint attributes cannot sit in an included module.
        if line.starts_with("#![allow(") {
            in_attribute = true;
        }
        if in_attribute {
            in_attribute = !line.ends_with(")]");
            continue;
        }
        let exposed = if let Some(rest) = line
            .strip_prefix("fn ")
            .or_else(|| line.strip_prefix("const fn "))
            .or_else(|| line.strip_prefix("struct "))
            .or_else(|| line.strip_prefix("type "))
            .or_else(|| line.strip_prefix("const "))
            .filter(|rest| !rest.starts_with('_'))
        {
            let head = &line[..line.len() - rest.len()];
            format!("pub {head}{rest}")
        } else if line.starts_with("    fn next(")
            || line.starts_with("    fn challenge(")
            || line.starts_with("    fn absorb(")
            || line == "    digest: Digest,"
            || line == "    read: usize,"
            || line == "    index: u32,"
        {
            format!("    pub{}", &line[3..])
        } else {
            line.to_string()
        };
        out.push_str(&exposed);
        out.push('\n');
    }
    out.push_str("}\n");
    let dest = Path::new(&env::var("OUT_DIR").unwrap()).join("stark_exposed.rs");
    fs::write(dest, out).unwrap();
}
