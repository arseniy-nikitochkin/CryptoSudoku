//! Scheme 4, PLONK over BLS12-381 (spec 15.2, 15.16), in the Rust SDK: the program takes its bounties
//! for 4x4 and 9x9 and for every asset; the SDK has no prover for it and says that; the compute limit
//! of `submit_proof_*` is above those of schemes 1 to 3 and below 1.4 million, and those of schemes
//! 1 to 3 are what they were.
//!
//! The exact extra of scheme 4 is the constant below (the table's difference plus the variation by
//! proof, spec 15.16 "Cost", `docs/compute.md`), the one place to change.

use std::sync::Arc;

use solana_address::Address;
use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::per_asset;
use crate::scene::*;
use crate::support::*;
use crate::world::*;

/// Units above the Groth16 rows for 4x4 and 9x9, as `PLONK_EXTRA` in `src/fees.rs`.
const PLONK_EXTRA: [u64; 2] = [295_000, 311_000];
/// `docs/compute.md`, `submit_proof_sol` of scheme 4, 4x4 and 9x9.
const DOCS_PLONK_SOL: [u64; 2] = [382_487, 409_138];
/// Spec 15.16 "First steps": the built verifier alone in a small program, 4x4 and 9x9.
const VERIFIER_ALONE: [u64; 2] = [378_000, 405_000];
/// The Groth16 rows of `docs/compute.md` for `submit_proof_*`, 4x4 and 9x9, by asset.
fn groth16_row(asset: Asset, box_side: u8) -> u64 {
    let rows: [u64; 2] = match asset {
        Asset::Sol => [90_191, 100_437],
        Asset::Spl => [91_766, 102_012],
        Asset::Token2022 => [93_700, 103_946],
        Asset::Token2022Extensions => [96_241, 106_487],
    };
    rows[usize::from(box_side - 2)]
}

fn create_with(s: &Scene, scheme: u16, box_side: u8, id: u64) -> Result<CreatedBounty, Error> {
    s.client.create_bounty(CreateBounty {
        board: puzzle(box_side),
        prize: s.prize(),
        winners: 1,
        schedule: proof_schedule(scheme),
        id: Some(id),
    })
}

fn the_program_takes_bounties_of_scheme_4_for_4x4_and_9x9(asset: Asset) {
    let s = Scene::devnet(asset);
    for (id, box_side) in [(1u64, 2u8), (2, 3)] {
        let created = create_with(&s, 4, box_side, id).unwrap_or_else(|e| panic!("{e:?}"));
        let view = s.w.bounty_view(&created.bounty);
        assert_eq!((view.mode, view.scheme), (1, 4), "box side {box_side}");
    }
}
per_asset!(
    scheme_4_is_created_for_4x4_and_9x9,
    the_program_takes_bounties_of_scheme_4_for_4x4_and_9x9
);

#[test]
fn scheme_4_is_proved_only_in_a_browser_or_with_the_typescript_sdk() {
    let s = Scene::devnet(Asset::Sol);
    let created = create_with(&s, 4, 2, 1).unwrap();
    // The prover of scheme 1 is registered; it does not prove this scheme.
    let (a, probe) = s.real_solver("a");
    let sent = s.sent();
    let error = a
        .client
        .solve(&created.bounty, &solution(2))
        .expect_err("a scheme without a native prover");
    match &error {
        Error::ProverRequired { scheme, box_side } => assert_eq!((*scheme, *box_side), (4, 2)),
        other => panic!("expected ProverRequired, got {other:?}"),
    }
    let text = error.to_string();
    assert!(text.contains("scheme 4"), "{text}");
    assert!(text.contains("PLONK"), "{text}");
    assert!(text.contains("no prover in the Rust SDK"), "{text}");
    assert!(
        text.contains("browser") && text.contains("TypeScript SDK"),
        "{text}"
    );
    assert_eq!((probe.calls(), s.sent()), (0, sent));
    assert!(s.record(&created.bounty, &a.address()).is_none());
}

#[test]
fn a_prover_registered_for_scheme_4_is_used_for_4x4_and_9x9_and_not_for_other_schemes() {
    let s = Scene::devnet(Asset::Sol);
    let four = create_with(&s, 4, 2, 1).unwrap();
    let other = create_with(&s, 2, 2, 2).unwrap();
    let probe = Probe::new(4, &[2, 3], |_| Ok(vec![0; 624]));
    let a = s.prover_solver("a", &[dynamic(&probe)]);
    let built = a
        .client
        .instructions()
        .solve(&four.bounty, &solution(2))
        .unwrap();
    assert_eq!(probe.calls(), 1);
    let ours: Vec<_> = built
        .instructions
        .iter()
        .filter(|ix| ix.program_id == program_id())
        .collect();
    assert_eq!(ours.len(), 1);
    assert_eq!(
        u32::from_le_bytes(ours[0].data[1..5].try_into().unwrap()),
        624,
        "the proof's length, then the proof"
    );
    assert!(matches!(
        err_of(a.client.instructions().solve(&other.bounty, &solution(2))),
        Error::ProverRequired {
            scheme: 2,
            box_side: 2
        }
    ));
    assert_eq!(probe.calls(), 1);
}

/// A solver that has a prover for each of the schemes 1 to 4, each answering with the length of its
/// scheme's proof. One wallet, so one winner record address whichever scheme the bounty names.
fn solver_of_all_schemes(s: &Scene) -> Solver {
    let probes: Vec<Arc<dyn SolutionProver>> = [(1u16, 192usize), (2, 192), (3, 192), (4, 624)]
        .into_iter()
        .map(|(scheme, length)| {
            dynamic(&Probe::new(scheme, &[2, 3, 4], move |_| {
                Ok(vec![0; length])
            }))
        })
        .collect();
    s.prover_solver("a", &probes)
}

/// The compute limit the SDK builds for `solve` on the bounty.
fn limit_of(a: &Solver, bounty: &Address, box_side: u8) -> u64 {
    let built = a
        .client
        .instructions()
        .solve(bounty, &solution(box_side))
        .unwrap();
    u64::from(built.compute_units)
}

fn the_compute_limit_is_per_scheme(asset: Asset) {
    for (n, box_side) in [2u8, 3].into_iter().enumerate() {
        let s = Scene::devnet(asset);
        let created = create_with(&s, 2, box_side, 1).unwrap();
        // One bounty, read as each scheme in turn: the same addresses, the same bumps.
        let a = solver_of_all_schemes(&s);
        let mut limits = Vec::new();
        for scheme in [1u16, 2, 3, 4] {
            s.set_scheme(&created.bounty, scheme);
            limits.push(limit_of(&a, &created.bounty, box_side));
        }
        let what = format!("{} on box side {box_side}", asset.name());
        // Schemes 1 to 3 are sized alike, and at least at the measured row of docs/compute.md plus the
        // 300 of the budget instructions and 2,300 of the pre-funded record, with 10% on top.
        assert_eq!(limits[0], limits[1], "{what}");
        assert_eq!(limits[0], limits[2], "{what}");
        let floor = (groth16_row(asset, box_side) + 300 + 2_300) * 11 / 10;
        assert!(limits[0] >= floor, "{what}: {} is below {floor}", limits[0]);
        assert!(limits[0] < 400_000, "{what}: {}", limits[0]);
        // Scheme 4 is above them, covers the verifier alone, and fits a transaction.
        assert!(limits[3] > limits[0], "{what}");
        assert!(limits[3] > VERIFIER_ALONE[n], "{what}: {}", limits[3]);
        let plonk_floor = (DOCS_PLONK_SOL[n] + 300 + 2_300) * 11 / 10;
        if asset == Asset::Sol {
            assert!(
                limits[3] >= plonk_floor,
                "{what}: {} below the docs row {plonk_floor}",
                limits[3]
            );
        }
        assert!(limits[3] < 1_400_000, "{what}: {}", limits[3]);
    }
}
per_asset!(
    the_compute_limit_is_per_scheme_and_scheme_4_is_above_the_others,
    the_compute_limit_is_per_scheme
);

fn the_extra_is_the_constant(asset: Asset) {
    for (n, box_side) in [2u8, 3].into_iter().enumerate() {
        let s = Scene::devnet(asset);
        let created = create_with(&s, 2, box_side, 1).unwrap();
        let a = solver_of_all_schemes(&s);
        s.set_scheme(&created.bounty, 1);
        let groth = limit_of(&a, &created.bounty, box_side);
        s.set_scheme(&created.bounty, 4);
        let plonk = limit_of(&a, &created.bounty, box_side);
        let expected = (PLONK_EXTRA[n] * 11).div_ceil(10);
        assert!(
            (plonk - groth).abs_diff(expected) <= 1,
            "{} on box side {box_side}: {plonk} - {groth} against {expected}",
            asset.name()
        );
    }
}
per_asset!(
    the_extra_of_scheme_4_is_the_constant,
    the_extra_is_the_constant
);

fn a_create_of_every_scheme_is_signed_once_within_its_limit(asset: Asset) {
    for scheme in [1u16, 2, 3, 4] {
        for (id, box_side) in [(1u64, 2u8), (2, 3)] {
            let s = Scene::devnet(asset);
            let before = s.w.recording().sent().len();
            create_with(&s, scheme, box_side, id).unwrap();
            let sent = &s.w.recording().sent()[before..];
            let what = format!("{} scheme {scheme} on box side {box_side}", asset.name());
            assert_eq!(sent.len(), 1, "{what}: one signing, the limit was enough");
            let limit = u64::from(sent[0].info.limit.expect("a compute limit"));
            let used = sent[0].consumed.expect("measured");
            assert!(used < limit, "{what}: used {used}, limit {limit}");
        }
    }
}
per_asset!(
    a_create_is_signed_once_within_its_limit,
    a_create_of_every_scheme_is_signed_once_within_its_limit
);
