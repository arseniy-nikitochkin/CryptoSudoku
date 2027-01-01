//! Creating a proof-mode bounty (spec 7.5 "Creating", 15.10, 15.2 "Scheme ids").

use std::time::Duration;

use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::per_asset;
use crate::scene::*;
use crate::support::*;
use crate::world::*;

fn secs(n: u64) -> Duration {
    Duration::from_secs(n)
}

// ---------------------------------------------------------------------------------------------
// What the create writes
// ---------------------------------------------------------------------------------------------

fn a_proof_create_writes_scheme_expiry_and_the_deposit(asset: Asset) {
    let s = Scene::devnet(asset);
    let created = s.create_proof(3, 7);
    assert_eq!(
        created.deadlines,
        Deadlines {
            commit_deadline: 0,
            reveal_opens: 0,
            reveal_deadline: EXPIRY
        }
    );
    let view = s.w.bounty_view(&created.bounty);
    assert_eq!(view.mode, 1);
    assert_eq!(view.scheme, SCHEME);
    assert_eq!(view.commit_deadline, 0);
    assert_eq!(view.reveal_deadline, EXPIRY);
    assert_eq!(
        (view.winners_len, view.claimed, view.max_winners),
        (0, 0, 3)
    );
    assert_eq!(view.prize, asset.prize());
    assert_eq!(view.cells, givens(2));
    assert_eq!(view.refunded, 0);
    let pot = s.pot(&created.bounty);
    if asset.is_token() {
        assert_eq!(s.w.token_balance(&pot), 3 * asset.prize());
    } else {
        assert_eq!(s.w.balance(&pot), 3 * asset.prize() + s.w.rent(BOUNTY_LEN));
    }
    let st = s.client.status(&created.bounty).unwrap();
    assert_eq!(st.account.mode, AdmissionMode::Proof);
    assert_eq!(st.account.scheme, Some(SCHEME));
    assert_eq!(st.account.expires_at(), Some(EXPIRY));
}
per_asset!(
    create_writes_scheme_expiry_deposit,
    a_proof_create_writes_scheme_expiry_and_the_deposit
);

#[test]
fn every_scheme_of_the_table_is_created_on_every_board_size() {
    for scheme in [1u16, 2, 3] {
        for box_side in [2u8, 3, 4] {
            let s = Scene::devnet(Asset::Sol);
            let created = s
                .client
                .create_bounty(CreateBounty {
                    board: puzzle(box_side),
                    prize: s.prize(),
                    winners: 1,
                    schedule: proof_schedule(scheme),
                    id: Some(1),
                })
                .unwrap_or_else(|e| panic!("scheme {scheme}, box side {box_side}: {e:?}"));
            let view = s.w.bounty_view(&created.bounty);
            assert_eq!((view.mode, view.scheme), (1, scheme), "{scheme}/{box_side}");
            assert_eq!(view.cells, givens(box_side));
        }
    }
}

#[test]
fn the_schedule_forms_know_their_mode_and_scheme() {
    let relative = proof_schedule(3);
    assert_eq!(relative.mode(), AdmissionMode::Proof);
    assert_eq!(relative.scheme(), Some(3));
    let absolute = Schedule::ProofAbsolute {
        scheme: 2,
        expires_at: 5,
    };
    assert_eq!(absolute.mode(), AdmissionMode::Proof);
    assert_eq!(absolute.scheme(), Some(2));
    assert_eq!(schedule().mode(), AdmissionMode::CommitReveal);
    assert_eq!(schedule().scheme(), None);
    let fixed = Schedule::Absolute {
        commit_deadline: 1,
        reveal_deadline: 2,
    };
    assert_eq!(
        (fixed.mode(), fixed.scheme()),
        (AdmissionMode::CommitReveal, None)
    );
}

#[test]
fn a_relative_expiry_follows_the_chains_clock_at_the_signature() {
    let s = Scene::devnet(Asset::Sol);
    s.w.warp_to(NOW + 500);
    let created = s.create_proof(1, 1);
    assert_eq!(
        created.deadlines.reveal_deadline,
        NOW + 500 + EXPIRES_IN as i64
    );
    assert_eq!(
        s.w.bounty_view(&created.bounty).reveal_deadline,
        NOW + 500 + EXPIRES_IN as i64
    );
}

// ---------------------------------------------------------------------------------------------
// The limits of the expiry
// ---------------------------------------------------------------------------------------------

fn create_relative(s: &Scene, expires_in: Duration, id: u64) -> Result<CreatedBounty> {
    s.client.create_bounty(CreateBounty {
        board: puzzle(2),
        prize: s.prize(),
        winners: 1,
        schedule: Schedule::ProofRelative {
            scheme: SCHEME,
            expires_in,
        },
        id: Some(id),
    })
}

fn create_absolute(s: &Scene, expires_at: i64, id: u64) -> Result<CreatedBounty> {
    s.client.create_bounty(CreateBounty {
        board: puzzle(2),
        prize: s.prize(),
        winners: 1,
        schedule: Schedule::ProofAbsolute {
            scheme: SCHEME,
            expires_at,
        },
        id: Some(id),
    })
}

#[test]
fn expires_in_is_at_least_an_hour_and_thirty_seconds() {
    let s = Scene::devnet(Asset::Sol);
    let created = create_relative(&s, secs(3_630), 1).unwrap();
    assert_eq!(created.deadlines.reveal_deadline, NOW + 3_630);
    let before = s.sent();
    for (short, id) in [(3_629u64, 2u64), (3_600, 3), (1, 4), (0, 5)] {
        invalid_schedule(create_relative(&s, secs(short), id));
    }
    assert_eq!(s.sent(), before, "nothing was sent for a refused schedule");
    assert!(!s.w.exists(&bounty_pda(&s.creator.address, 2).0));
}

#[test]
fn expires_in_is_at_most_a_year() {
    let s = Scene::devnet(Asset::Sol);
    let year = 365 * 86_400;
    let created = create_relative(&s, secs(year), 1).unwrap();
    assert_eq!(created.deadlines.reveal_deadline, NOW + year as i64);
    let before = s.sent();
    invalid_schedule(create_relative(&s, secs(year + 1), 2));
    assert_eq!(s.sent(), before);
}

#[test]
fn expires_in_must_be_a_whole_number_of_seconds() {
    let s = Scene::devnet(Asset::Sol);
    let before = s.sent();
    invalid_schedule(create_relative(&s, Duration::from_millis(3_630_500), 1));
    invalid_schedule(create_relative(&s, Duration::new(7_200, 1), 2));
    assert_eq!(s.sent(), before);
}

#[test]
fn an_absolute_expiry_is_stored_as_given_within_an_hour_and_a_year() {
    let s = Scene::devnet(Asset::Sol);
    let year = 365 * 86_400;
    for (i, expiry) in [NOW + 3_600, NOW + 9_999, NOW + year]
        .into_iter()
        .enumerate()
    {
        let created = create_absolute(&s, expiry, i as u64 + 1).unwrap();
        assert_eq!(created.deadlines.commit_deadline, 0);
        assert_eq!(created.deadlines.reveal_deadline, expiry);
        assert_eq!(s.w.bounty_view(&created.bounty).reveal_deadline, expiry);
        assert_eq!(s.w.bounty_view(&created.bounty).commit_deadline, 0);
    }
    let before = s.sent();
    for expiry in [NOW + 3_599, NOW, NOW - 1, NOW + year + 1, i64::MAX] {
        invalid_schedule(create_absolute(&s, expiry, 10));
    }
    assert_eq!(s.sent(), before);
}

// ---------------------------------------------------------------------------------------------
// A scheme the SDK does not know
// ---------------------------------------------------------------------------------------------

#[test]
fn an_unknown_scheme_is_refused_before_anything_is_sent() {
    let s = Scene::devnet(Asset::Sol);
    let before = s.sent();
    for scheme in [0u16, 6, 7, 255, 65_002, 65_003, 65_535] {
        match err_of(s.client.create_bounty(s.proof_input(scheme, 1, 1))) {
            Error::UnsupportedScheme {
                scheme: got,
                box_side,
                message,
            } => {
                assert_eq!((got, box_side), (scheme, 2), "scheme {scheme}");
                assert!(message.contains(&scheme.to_string()), "{message}");
            }
            other => panic!("scheme {scheme}: expected UnsupportedScheme, got {other:?}"),
        }
    }
    // An absolute expiry is checked the same way.
    match err_of(s.client.create_bounty(CreateBounty {
        board: puzzle(2),
        prize: s.prize(),
        winners: 1,
        schedule: Schedule::ProofAbsolute {
            scheme: 9,
            expires_at: NOW + 9_000,
        },
        id: Some(1),
    })) {
        Error::UnsupportedScheme { scheme, .. } => assert_eq!(scheme, 9),
        other => panic!("expected UnsupportedScheme, got {other:?}"),
    }
    assert_eq!(s.sent(), before, "nothing was sent");
    assert!(!s.w.exists(&bounty_pda(&s.creator.address, 1).0));
}

#[test]
fn an_unknown_scheme_is_refused_for_a_token_prize_too() {
    let s = Scene::devnet(Asset::Spl);
    let before = s.sent();
    assert!(matches!(
        err_of(s.client.create_bounty(s.proof_input(77, 1, 1))),
        Error::UnsupportedScheme { scheme: 77, .. }
    ));
    assert_eq!(s.sent(), before);
}

#[test]
fn the_instruction_form_refuses_an_unknown_scheme_too() {
    let s = Scene::devnet(Asset::Sol);
    assert!(matches!(
        err_of(
            s.client
                .instructions()
                .create_bounty(&s.proof_input(0, 1, 1))
        ),
        Error::UnsupportedScheme { scheme: 0, .. }
    ));
}

#[test]
fn the_table_holds_the_five_schemes_of_the_spec() {
    let ids: Vec<u16> = PROOF_SCHEMES.iter().map(|p| p.id).collect();
    assert_eq!(ids, vec![1, 2, 3, 4, 5]);
    for scheme in PROOF_SCHEMES {
        // Schemes 1 to 3 have every board size and a one-party setup (15.2); scheme 4 has 4x4 and
        // 9x9 and its keys come from a public ceremony (15.16); scheme 5 has 4x4 only and no setup
        // at all (15.17).
        let (sides, one_party): (&[u8], bool) = match scheme.id {
            4 => (&[2, 3], false),
            5 => (&[2], false),
            _ => (&[2, 3, 4], true),
        };
        assert_eq!(scheme.box_sides, sides, "scheme {}", scheme.id);
        assert_eq!(scheme.one_party_setup, one_party, "scheme {}", scheme.id);
        // Only the STARK's proof is too large for one transaction and is uploaded (15.17).
        assert_eq!(scheme.uploaded, scheme.id == 5, "scheme {}", scheme.id);
        for side in sides {
            assert!(scheme.supports(*side));
        }
        for side in [0u8, 1, 5, 16] {
            assert!(!scheme.supports(side), "box side {side}");
        }
        assert_eq!(proof_scheme(scheme.id), Some(scheme));
    }
    assert!(!PROOF_SCHEMES[3].supports(4), "no 16x16 for PLONK");
    assert!(PROOF_SCHEMES[0].name.contains("arkworks"));
    assert!(PROOF_SCHEMES[1].name.contains("gnark"));
    assert!(PROOF_SCHEMES[2].name.contains("Circom"));
    assert_eq!(PROOF_SCHEMES[3].name, "PLONK over BLS12-381, gnark");
    assert!(PROOF_SCHEMES[4].name.contains("STARK"));
    assert!(!PROOF_SCHEMES[4].supports(3), "no 9x9 for the STARK");
    assert!(!PROOF_SCHEMES[4].supports(4), "no 16x16 for the STARK");
    for id in [0u16, 6, 100, 65_002, 65_003, u16::MAX] {
        assert_eq!(proof_scheme(id), None);
    }
}

#[test]
fn scheme_4_on_a_16x16_board_is_refused_as_having_no_key_before_anything_is_sent() {
    let s = Scene::devnet(Asset::Sol);
    let before = s.sent();
    match err_of(s.client.create_bounty(CreateBounty {
        board: puzzle(4),
        prize: s.prize(),
        winners: 1,
        schedule: proof_schedule(4),
        id: Some(1),
    })) {
        Error::UnsupportedScheme {
            scheme, box_side, ..
        } => assert_eq!((scheme, box_side), (4, 4)),
        other => panic!("expected UnsupportedScheme, got {other:?}"),
    }
    assert_eq!(s.sent(), before);
}

// ---------------------------------------------------------------------------------------------
// The program's answer
// ---------------------------------------------------------------------------------------------

#[test]
fn the_build_without_a_scheme_answers_unsupported_scheme_and_makes_no_bounty() {
    let s = Scene::new(Asset::Sol);
    let failed = program_error(
        s.client.create_bounty(s.proof_input(SCHEME, 1, 1)),
        ProgramError::UnsupportedScheme,
    );
    assert_eq!(
        failed.program_error(),
        Some(ProgramError::UnsupportedScheme)
    );
    assert!(!s.w.exists(&bounty_pda(&s.creator.address, 1).0));
    // Commit-reveal is still created by the same build.
    s.create(1, 2);
}

// ---------------------------------------------------------------------------------------------
// The instruction form
// ---------------------------------------------------------------------------------------------

#[test]
fn the_instruction_form_carries_mode_scheme_and_the_expiry() {
    let s = Scene::devnet(Asset::Sol);
    let built = s
        .client
        .instructions()
        .create_bounty(&s.proof_input(2, 3, 0xfeed))
        .unwrap();
    assert_eq!(
        built.deadlines,
        Deadlines {
            commit_deadline: 0,
            reveal_opens: 0,
            reveal_deadline: EXPIRY
        }
    );
    let ix = built
        .built
        .instructions
        .iter()
        .find(|ix| ix.program_id == program_id())
        .unwrap();
    let d = &ix.data;
    assert_eq!(u64::from_le_bytes(d[1..9].try_into().unwrap()), 0xfeed);
    assert_eq!((d[9], d[10], d[11]), (2, 3, 1), "box side, winners, mode");
    assert_eq!(
        u16::from_le_bytes(d[12..14].try_into().unwrap()),
        2,
        "scheme"
    );
    assert_eq!(
        i64::from_le_bytes(d[22..30].try_into().unwrap()),
        0,
        "commit deadline"
    );
    assert_eq!(i64::from_le_bytes(d[30..38].try_into().unwrap()), EXPIRY);
}

// ---------------------------------------------------------------------------------------------
// Resending a signed create (spec 7.5: not once the clock is within MIN_PROOF_WINDOW of the expiry)
// ---------------------------------------------------------------------------------------------

fn create_through(
    s: &Scene,
    faulty_script: Vec<Plan>,
    hook: Option<Box<dyn Fn(usize, usize) + Send + Sync>>,
    expires_in: u64,
) -> (Result<CreatedBounty>, std::sync::Arc<Faulty>) {
    let (client, faulty) = s.w.faulty_client(&s.creator, faulty_script, &[]);
    if let Some(hook) = hook {
        faulty.on_send(hook);
    }
    let result = client.create_bounty(CreateBounty {
        board: puzzle(2),
        prize: s.prize(),
        winners: 1,
        schedule: Schedule::ProofRelative {
            scheme: SCHEME,
            expires_in: secs(expires_in),
        },
        id: Some(1),
    });
    (result, faulty)
}

#[test]
fn control_a_dropped_create_is_resent_unchanged_while_the_expiry_is_far() {
    let s = Scene::devnet(Asset::Sol);
    let (result, faulty) = create_through(&s, vec![Plan::DropFirstSend], None, 7_200);
    let created = result.unwrap();
    assert_eq!(created.deadlines.reveal_deadline, EXPIRY);
    assert_eq!(faulty.signings(), 1, "one version, resent");
    let sent = faulty.sent();
    assert!(sent.len() >= 2);
    assert!(sent
        .iter()
        .all(|(_, tx)| tx.message_data() == sent[0].1.message_data()));
}

#[test]
fn a_signed_create_is_not_resent_once_less_than_an_hour_is_left_to_the_expiry() {
    let s = Scene::devnet(Asset::Sol);
    // The shortest window: the expiry is NOW + 3,630. Once the clock reads NOW + 31, 3,599
    // seconds remain, below the program's minimum, so the signed version cannot land any more.
    let hook_world = s.w.svm.clone();
    let hook = move |signing: usize, nth: usize| {
        if signing == 0 && nth == 1 {
            let mut svm = lock(&hook_world);
            let mut clock = svm.get_sysvar::<solana_clock::Clock>();
            clock.unix_timestamp = NOW + 31;
            svm.set_sysvar(&clock);
        }
    };
    let (result, faulty) =
        create_through(&s, vec![Plan::DropFirstSend], Some(Box::new(hook)), 3_630);
    let first_sends = faulty.sent().iter().filter(|(i, _)| *i == 0).count();
    assert_eq!(first_sends, 1, "the first version was not resent");
    let created = result.expect("a new version lands");
    assert!(faulty.signings() >= 2, "a second version was signed");
    assert_eq!(
        created.deadlines.reveal_deadline,
        NOW + 31 + 3_630,
        "the new version takes its expiry from the clock at its own signature"
    );
}
