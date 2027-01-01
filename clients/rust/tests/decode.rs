//! Decoding of the two account types, field by field, from bytes built by hand
//! at the offsets of spec 5.1. Every field carries a value no other field
//! carries, so two swapped fields, or a field read at the wrong offset or width,
//! cannot pass.
//!
//! `lib.rs` documents that `from_bytes` checks neither the owner nor the
//! discriminator; the last tests pin that.

mod support;

use sudoku_bounty_client::accounts::{
    Bounty, ProofUpload, Submission, WinnerRecord, BOUNTY_DISCRIMINATOR,
    PROOF_UPLOAD_DISCRIMINATOR, SUBMISSION_DISCRIMINATOR, WINNER_RECORD_DISCRIMINATOR,
};
use support::*;

// ---------------------------------------------------------------------------
// Bounty: the table of spec 5.1
// ---------------------------------------------------------------------------

/// Field name, offset and size, in the order of the spec's table.
const BOUNTY_FIELDS: [(&str, usize, usize); 23] = [
    ("discriminator", 0, 1),
    ("version", 1, 1),
    ("bump", 2, 1),
    ("asset", 3, 1),
    ("box_side", 4, 1),
    ("max_winners", 5, 1),
    ("winners_len", 6, 1),
    ("claimed", 7, 1),
    ("refunded", 8, 1),
    ("mode", 9, 1),
    ("scheme", 10, 2),
    ("creator", 12, 32),
    ("mint", 44, 32),
    ("vault", 76, 32),
    ("id", 108, 8),
    ("prize_per_winner", 116, 8),
    ("created_slot", 124, 8),
    ("commit_deadline", 132, 8),
    ("reveal_deadline", 140, 8),
    ("commit_count", 148, 4),
    ("winners", 152, 128),
    ("cells", 280, 256),
    // Sentinel: the end of the layout.
    ("end", 536, 0),
];

fn bounty_bytes() -> Vec<u8> {
    let mut d = vec![0u8; BOUNTY_LEN];
    d[0] = 1;
    d[1] = 0x11; // version
    d[2] = 0x22; // bump
    d[3] = 0x33; // asset
    d[4] = 0x44; // box_side
    d[5] = 0x55; // max_winners
    d[6] = 0x66; // winners_len
    d[7] = 0x77; // claimed
    d[8] = 0x88; // refunded
    d[9] = 0x99; // mode
    d[10..12].copy_from_slice(&[0xAB, 0xCD]); // scheme = 0xCDAB
    d[12..44].copy_from_slice(distinct(1).as_ref());
    d[44..76].copy_from_slice(distinct(2).as_ref());
    d[76..108].copy_from_slice(distinct(3).as_ref());
    d[108..116].copy_from_slice(&[1, 2, 3, 4, 5, 6, 7, 8]); // id = 0x0807060504030201
    d[116..124].copy_from_slice(&[0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x01]);
    d[124..132].copy_from_slice(&[0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0xA6, 0xA7, 0x0A]);
    // Negative: the high bit of the last byte is set.
    d[132..140].copy_from_slice(&[0xB1, 0xB2, 0xB3, 0xB4, 0xB5, 0xB6, 0xB7, 0xF8]);
    d[140..148].copy_from_slice(&[0xC1, 0xC2, 0xC3, 0xC4, 0xC5, 0xC6, 0xC7, 0x0C]);
    d[148..152].copy_from_slice(&[0xD1, 0xD2, 0xD3, 0x0D]);
    for i in 0..32 {
        let v = (i as u32 + 1) * 0x0101_0101 + 0x0000_00E0 - i as u32 * 0x0100_0000;
        d[152 + 4 * i..156 + 4 * i].copy_from_slice(&v.to_le_bytes());
    }
    for i in 0..256 {
        d[280 + i] = (i * 3 % 251) as u8 + 1;
    }
    d
}

fn expected_winner(i: usize) -> u32 {
    (i as u32 + 1) * 0x0101_0101 + 0x0000_00E0 - i as u32 * 0x0100_0000
}

/// The bytes a decoded Bounty holds for the field called `name` in `BOUNTY_FIELDS`.
fn bounty_field(b: &Bounty, name: &str) -> Vec<u8> {
    match name {
        "discriminator" => vec![b.discriminator],
        "version" => vec![b.version],
        "bump" => vec![b.bump],
        "asset" => vec![b.asset],
        "box_side" => vec![b.box_side],
        "max_winners" => vec![b.max_winners],
        "winners_len" => vec![b.winners_len],
        "claimed" => vec![b.claimed],
        "refunded" => vec![b.refunded],
        "mode" => vec![b.mode],
        "scheme" => b.scheme.to_le_bytes().to_vec(),
        "creator" => b.creator.to_bytes().to_vec(),
        "mint" => b.mint.to_bytes().to_vec(),
        "vault" => b.vault.to_bytes().to_vec(),
        "id" => b.id.to_le_bytes().to_vec(),
        "prize_per_winner" => b.prize_per_winner.to_le_bytes().to_vec(),
        "created_slot" => b.created_slot.to_le_bytes().to_vec(),
        "commit_deadline" => b.commit_deadline.to_le_bytes().to_vec(),
        "reveal_deadline" => b.reveal_deadline.to_le_bytes().to_vec(),
        "commit_count" => b.commit_count.to_le_bytes().to_vec(),
        "winners" => b.winners.iter().flat_map(|w| w.to_le_bytes()).collect(),
        "cells" => b.cells.to_vec(),
        other => panic!("no field {other}"),
    }
}

#[test]
fn bounty_layout_adds_up_to_536_bytes() {
    let mut offset = 0;
    for (name, start, size) in BOUNTY_FIELDS {
        assert_eq!(start, offset, "{name}");
        offset += size;
    }
    assert_eq!(offset, 536);
    assert_eq!(Bounty::LEN, 536);
    assert_eq!(BOUNTY_LEN, Bounty::LEN);
}

#[test]
fn every_bounty_field_decodes_to_the_value_at_its_offset() {
    let b = Bounty::from_bytes(&bounty_bytes()).unwrap();
    assert_eq!(b.discriminator, 1);
    assert_eq!(b.version, 0x11);
    assert_eq!(b.bump, 0x22);
    assert_eq!(b.asset, 0x33);
    assert_eq!(b.box_side, 0x44);
    assert_eq!(b.max_winners, 0x55);
    assert_eq!(b.winners_len, 0x66);
    assert_eq!(b.claimed, 0x77);
    assert_eq!(b.refunded, 0x88);
    assert_eq!(b.mode, 0x99);
    assert_eq!(b.scheme, 0xCDAB);
    assert_eq!(b.creator, distinct(1));
    assert_eq!(b.mint, distinct(2));
    assert_eq!(b.vault, distinct(3));
    assert_eq!(b.id, 0x0807_0605_0403_0201);
    assert_eq!(b.prize_per_winner, 0x0170_6050_4030_2010);
    assert_eq!(b.created_slot, 0x0AA7_A6A5_A4A3_A2A1);
    assert_eq!(
        b.commit_deadline,
        i64::from_le_bytes([0xB1, 0xB2, 0xB3, 0xB4, 0xB5, 0xB6, 0xB7, 0xF8])
    );
    assert!(b.commit_deadline < 0, "i64 is signed");
    assert_eq!(b.reveal_deadline, 0x0CC7_C6C5_C4C3_C2C1);
    assert_eq!(b.commit_count, 0x0DD3_D2D1);
    for (i, w) in b.winners.iter().enumerate() {
        assert_eq!(*w, expected_winner(i), "winner {i}");
    }
    for (i, c) in b.cells.iter().enumerate() {
        assert_eq!(*c, (i * 3 % 251) as u8 + 1, "cell {i}");
    }
}

#[test]
fn the_bounty_discriminator_constant_is_1() {
    assert_eq!(BOUNTY_DISCRIMINATOR, 1);
}

#[test]
fn bounty_values_of_distinct_fields_are_distinct() {
    // A fixture where two scalar fields shared a value would let a swap pass.
    let b = Bounty::from_bytes(&bounty_bytes()).unwrap();
    let scalars = [
        u64::from(b.version),
        u64::from(b.bump),
        u64::from(b.asset),
        u64::from(b.box_side),
        u64::from(b.max_winners),
        u64::from(b.winners_len),
        u64::from(b.claimed),
        u64::from(b.refunded),
        u64::from(b.mode),
        u64::from(b.scheme),
        b.id,
        b.prize_per_winner,
        b.created_slot,
        b.commit_deadline as u64,
        b.reveal_deadline as u64,
        u64::from(b.commit_count),
    ];
    let set: std::collections::HashSet<_> = scalars.iter().collect();
    assert_eq!(set.len(), scalars.len());
    assert!(b.creator != b.mint && b.mint != b.vault && b.creator != b.vault);
}

#[test]
fn reserializing_a_bounty_gives_the_same_bytes() {
    let bytes = bounty_bytes();
    let b = Bounty::from_bytes(&bytes).unwrap();
    assert_eq!(borsh::to_vec(&b).unwrap(), bytes);
}

#[test]
fn a_change_to_one_bounty_fields_bytes_changes_only_that_field() {
    let base = bounty_bytes();
    let decoded = Bounty::from_bytes(&base).unwrap();
    for (name, start, size) in &BOUNTY_FIELDS[..BOUNTY_FIELDS.len() - 1] {
        // Change the first and the last byte of the field in turn.
        for at in [*start, start + size - 1] {
            let mut bytes = base.clone();
            bytes[at] ^= 0xFF;
            let changed = Bounty::from_bytes(&bytes).unwrap();
            for (other, _, _) in &BOUNTY_FIELDS[..BOUNTY_FIELDS.len() - 1] {
                let same = bounty_field(&changed, other) == bounty_field(&decoded, other);
                assert_eq!(
                    same,
                    other != name,
                    "changing {name} byte {at}: field {other}"
                );
            }
            assert_eq!(borsh::to_vec(&changed).unwrap(), bytes);
        }
    }
}

#[test]
fn bounty_data_one_byte_short_is_refused() {
    let bytes = bounty_bytes();
    for short in [&bytes[..BOUNTY_LEN - 1], &bytes[..1], &[][..]] {
        let e = Bounty::from_bytes(short).unwrap_err();
        assert_eq!(
            e.kind(),
            std::io::ErrorKind::InvalidData,
            "{} bytes",
            short.len()
        );
    }
}

// ---------------------------------------------------------------------------
// Submission
// ---------------------------------------------------------------------------

const SUBMISSION_FIELDS: [(&str, usize, usize); 10] = [
    ("discriminator", 0, 1),
    ("version", 1, 1),
    ("bump", 2, 1),
    ("state", 3, 1),
    ("bounty", 4, 32),
    ("solver", 36, 32),
    ("commitment", 68, 32),
    ("seq", 100, 4),
    ("bounty_created_slot", 104, 8),
    ("end", 112, 0),
];

fn submission_bytes() -> Vec<u8> {
    let mut d = vec![0u8; SUBMISSION_LEN];
    d[0] = 2;
    d[1] = 0x12; // version
    d[2] = 0x23; // bump
    d[3] = 0x34; // state
    d[4..36].copy_from_slice(distinct(4).as_ref());
    d[36..68].copy_from_slice(distinct(5).as_ref());
    for i in 0..32 {
        d[68 + i] = (i as u8).wrapping_mul(9).wrapping_add(3);
    }
    d[100..104].copy_from_slice(&[0xE1, 0xE2, 0xE3, 0xE4]);
    d[104..112].copy_from_slice(&[0xF1, 0xF2, 0xF3, 0xF4, 0xF5, 0xF6, 0xF7, 0x0F]);
    d
}

fn submission_field(s: &Submission, name: &str) -> Vec<u8> {
    match name {
        "discriminator" => vec![s.discriminator],
        "version" => vec![s.version],
        "bump" => vec![s.bump],
        "state" => vec![s.state],
        "bounty" => s.bounty.to_bytes().to_vec(),
        "solver" => s.solver.to_bytes().to_vec(),
        "commitment" => s.commitment.to_vec(),
        "seq" => s.seq.to_le_bytes().to_vec(),
        "bounty_created_slot" => s.bounty_created_slot.to_le_bytes().to_vec(),
        other => panic!("no field {other}"),
    }
}

#[test]
fn submission_layout_adds_up_to_112_bytes() {
    let mut offset = 0;
    for (name, start, size) in SUBMISSION_FIELDS {
        assert_eq!(start, offset, "{name}");
        offset += size;
    }
    assert_eq!(offset, 112);
    assert_eq!(Submission::LEN, 112);
    assert_eq!(SUBMISSION_LEN, Submission::LEN);
}

#[test]
fn every_submission_field_decodes_to_the_value_at_its_offset() {
    let s = Submission::from_bytes(&submission_bytes()).unwrap();
    assert_eq!(s.discriminator, 2);
    assert_eq!(s.version, 0x12);
    assert_eq!(s.bump, 0x23);
    assert_eq!(s.state, 0x34);
    assert_eq!(s.bounty, distinct(4));
    assert_eq!(s.solver, distinct(5));
    let expected: [u8; 32] = std::array::from_fn(|i| (i as u8).wrapping_mul(9).wrapping_add(3));
    assert_eq!(s.commitment, expected);
    assert_eq!(s.seq, 0xE4E3_E2E1);
    assert_eq!(s.bounty_created_slot, 0x0FF7_F6F5_F4F3_F2F1);
    assert_eq!(SUBMISSION_DISCRIMINATOR, 2);
    assert_ne!(s.bounty, s.solver);
}

#[test]
fn reserializing_a_submission_gives_the_same_bytes() {
    let bytes = submission_bytes();
    let s = Submission::from_bytes(&bytes).unwrap();
    assert_eq!(borsh::to_vec(&s).unwrap(), bytes);
}

#[test]
fn a_change_to_one_submission_fields_bytes_changes_only_that_field() {
    let base = submission_bytes();
    let decoded = Submission::from_bytes(&base).unwrap();
    for (name, start, size) in &SUBMISSION_FIELDS[..SUBMISSION_FIELDS.len() - 1] {
        for at in [*start, start + size - 1] {
            let mut bytes = base.clone();
            bytes[at] ^= 0xFF;
            let changed = Submission::from_bytes(&bytes).unwrap();
            for (other, _, _) in &SUBMISSION_FIELDS[..SUBMISSION_FIELDS.len() - 1] {
                let same = submission_field(&changed, other) == submission_field(&decoded, other);
                assert_eq!(
                    same,
                    other != name,
                    "changing {name} byte {at}: field {other}"
                );
            }
            assert_eq!(borsh::to_vec(&changed).unwrap(), bytes);
        }
    }
}

#[test]
fn submission_data_one_byte_short_is_refused() {
    let bytes = submission_bytes();
    for short in [&bytes[..SUBMISSION_LEN - 1], &[][..]] {
        let e = Submission::from_bytes(short).unwrap_err();
        assert_eq!(
            e.kind(),
            std::io::ErrorKind::InvalidData,
            "{} bytes",
            short.len()
        );
    }
}

// ---------------------------------------------------------------------------
// What the decoder does not check (documented in lib.rs)
// ---------------------------------------------------------------------------

#[test]
fn data_one_byte_long_decodes_and_ignores_the_extra_byte() {
    // The program requires the exact size (InvalidAccountSize); the client does
    // not. Pinned so that a change is noticed.
    let mut long = bounty_bytes();
    long.push(0xEE);
    let b = Bounty::from_bytes(&long).unwrap();
    assert_eq!(b, Bounty::from_bytes(&bounty_bytes()).unwrap());
    let mut long = submission_bytes();
    long.push(0xEE);
    let s = Submission::from_bytes(&long).unwrap();
    assert_eq!(s, Submission::from_bytes(&submission_bytes()).unwrap());
}

#[test]
fn a_wrong_discriminator_is_not_refused() {
    // Checking the discriminator and the owner is the caller's job (lib.rs).
    let mut bytes = bounty_bytes();
    bytes[0] = 2;
    assert_eq!(Bounty::from_bytes(&bytes).unwrap().discriminator, 2);
    let mut bytes = submission_bytes();
    bytes[0] = 1;
    assert_eq!(Submission::from_bytes(&bytes).unwrap().discriminator, 1);
    // A Submission's bytes are not a Bounty: too short, so refused by length.
    assert!(Bounty::from_bytes(&submission_bytes()).is_err());
    // A Bounty's bytes read as a Submission: accepted, by length, with the
    // Bounty's other fields in the Submission's places.
    let as_submission = Submission::from_bytes(&bounty_bytes()).unwrap();
    assert_eq!(as_submission.discriminator, 1);
    assert_eq!(as_submission.version, 0x11);
}

#[test]
fn try_from_account_info_gives_from_bytes_without_owner_or_discriminator_checks() {
    use solana_account_info::AccountInfo;
    let key = distinct(40);
    // An owner that is not the program, and a Bounty discriminator on the
    // Submission's bytes: neither is checked (lib.rs).
    let other_owner = distinct(41);
    let mut lamports = 1u64;
    let mut data = bounty_bytes();
    let info = AccountInfo::new(
        &key,
        false,
        false,
        &mut lamports,
        &mut data,
        &other_owner,
        false,
    );
    assert_eq!(
        Bounty::try_from(&info).unwrap(),
        Bounty::from_bytes(&bounty_bytes()).unwrap()
    );
    let mut data = submission_bytes();
    data[0] = 9;
    let mut expected_bytes = submission_bytes();
    expected_bytes[0] = 9;
    let mut lamports = 1u64;
    let info = AccountInfo::new(
        &key,
        false,
        false,
        &mut lamports,
        &mut data,
        &other_owner,
        false,
    );
    assert_eq!(
        Submission::try_from(&info).unwrap(),
        Submission::from_bytes(&expected_bytes).unwrap()
    );
    // Short data is refused the same way.
    let mut short = bounty_bytes();
    short.pop();
    let mut lamports = 1u64;
    let info = AccountInfo::new(
        &key,
        false,
        false,
        &mut lamports,
        &mut short,
        &other_owner,
        false,
    );
    assert_eq!(
        Bounty::try_from(&info).unwrap_err().kind(),
        std::io::ErrorKind::InvalidData
    );
}

// ---------------------------------------------------------------------------
// WinnerRecord: the table of spec 15.10
// ---------------------------------------------------------------------------

const WINNER_RECORD_LEN: usize = 75;

const WINNER_FIELDS: [(&str, usize, usize); 7] = [
    ("discriminator", 0, 1),
    ("version", 1, 1),
    ("bump", 2, 1),
    ("bounty", 3, 32),
    ("solver", 35, 32),
    ("bounty_created_slot", 67, 8),
    ("end", 75, 0),
];

fn winner_bytes() -> Vec<u8> {
    let mut d = vec![0u8; WINNER_RECORD_LEN];
    d[0] = 3;
    d[1] = 0x13; // version
    d[2] = 0x24; // bump
    d[3..35].copy_from_slice(distinct(6).as_ref());
    d[35..67].copy_from_slice(distinct(7).as_ref());
    d[67..75].copy_from_slice(&[0xA1, 0xB2, 0xC3, 0xD4, 0xE5, 0xF6, 0x07, 0x18]);
    d
}

fn winner_field(w: &WinnerRecord, name: &str) -> Vec<u8> {
    match name {
        "discriminator" => vec![w.discriminator],
        "version" => vec![w.version],
        "bump" => vec![w.bump],
        "bounty" => w.bounty.to_bytes().to_vec(),
        "solver" => w.solver.to_bytes().to_vec(),
        "bounty_created_slot" => w.bounty_created_slot.to_le_bytes().to_vec(),
        other => panic!("no field {other}"),
    }
}

#[test]
fn winner_record_layout_adds_up_to_75_bytes() {
    let mut offset = 0;
    for (name, start, size) in WINNER_FIELDS {
        assert_eq!(start, offset, "{name}");
        offset += size;
    }
    assert_eq!(offset, 75);
    assert_eq!(WinnerRecord::LEN, 75);
    assert_eq!(WINNER_RECORD_DISCRIMINATOR, 3);
}

#[test]
fn every_winner_record_field_decodes_to_the_value_at_its_offset() {
    let bytes = winner_bytes();
    let w = WinnerRecord::from_bytes(&bytes).unwrap();
    assert_eq!(w.discriminator, 3);
    assert_eq!(w.version, 0x13);
    assert_eq!(w.bump, 0x24);
    assert_eq!(w.bounty, distinct(6));
    assert_eq!(w.solver, distinct(7));
    assert_eq!(w.bounty_created_slot, 0x1807_F6E5_D4C3_B2A1);
    for (name, start, size) in WINNER_FIELDS {
        if name == "end" {
            continue;
        }
        assert_eq!(
            winner_field(&w, name),
            bytes[start..start + size].to_vec(),
            "{name}"
        );
    }
}

#[test]
fn reserializing_a_winner_record_gives_the_same_bytes() {
    let bytes = winner_bytes();
    let w = WinnerRecord::from_bytes(&bytes).unwrap();
    assert_eq!(borsh::to_vec(&w).unwrap(), bytes);
}

#[test]
fn winner_record_data_one_byte_short_is_refused() {
    let bytes = winner_bytes();
    for short in [&bytes[..WINNER_RECORD_LEN - 1], &[][..]] {
        let e = WinnerRecord::from_bytes(short).unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::InvalidData);
    }
}

#[test]
fn winner_record_data_one_byte_long_decodes_and_a_wrong_discriminator_is_not_refused() {
    let mut long = winner_bytes();
    long.push(0xEE);
    assert_eq!(
        WinnerRecord::from_bytes(&long).unwrap(),
        WinnerRecord::from_bytes(&winner_bytes()).unwrap()
    );
    let mut bytes = winner_bytes();
    bytes[0] = 2;
    assert_eq!(WinnerRecord::from_bytes(&bytes).unwrap().discriminator, 2);
}

// ---------------------------------------------------------------------------
// ProofUpload: the header of spec 15.10 (the proof is every byte after it)
// ---------------------------------------------------------------------------

const UPLOAD_HEADER_LEN: usize = 68;

const UPLOAD_FIELDS: [(&str, usize, usize); 7] = [
    ("discriminator", 0, 1),
    ("version", 1, 1),
    ("bump", 2, 1),
    ("reserved", 3, 1),
    ("bounty", 4, 32),
    ("solver", 36, 32),
    ("end", 68, 0),
];

fn upload_bytes() -> Vec<u8> {
    let mut d = vec![0u8; UPLOAD_HEADER_LEN];
    d[0] = 4;
    d[1] = 0x13; // version
    d[2] = 0x24; // bump
    d[3] = 0; // reserved
    d[4..36].copy_from_slice(distinct(6).as_ref());
    d[36..68].copy_from_slice(distinct(7).as_ref());
    d
}

#[test]
fn proof_upload_header_adds_up_to_68_bytes() {
    let mut offset = 0;
    for (name, start, size) in UPLOAD_FIELDS {
        assert_eq!(start, offset, "{name}");
        offset += size;
    }
    assert_eq!(offset, UPLOAD_HEADER_LEN);
    assert_eq!(
        UPLOAD_HEADER_LEN % 4,
        0,
        "the proof starts at a multiple of four"
    );
    assert_eq!(PROOF_UPLOAD_DISCRIMINATOR, 4);
}

#[test]
fn every_proof_upload_field_decodes_to_the_value_at_its_offset() {
    let bytes = upload_bytes();
    let u = ProofUpload::from_bytes(&bytes).unwrap();
    assert_eq!(u.discriminator, 4);
    assert_eq!(u.version, 0x13);
    assert_eq!(u.bump, 0x24);
    assert_eq!(u.reserved, 0);
    assert_eq!(u.bounty, distinct(6));
    assert_eq!(u.solver, distinct(7));
    assert_eq!(borsh::to_vec(&u).unwrap(), bytes, "reserialized");
}

#[test]
fn a_proof_upload_with_a_proof_after_its_header_decodes_the_header() {
    let mut bytes = upload_bytes();
    bytes.extend_from_slice(&[0xEE; 4_000]);
    assert_eq!(
        ProofUpload::from_bytes(&bytes).unwrap(),
        ProofUpload::from_bytes(&upload_bytes()).unwrap()
    );
}

#[test]
fn proof_upload_data_shorter_than_the_header_is_refused() {
    let bytes = upload_bytes();
    for short in [&bytes[..UPLOAD_HEADER_LEN - 1], &bytes[..36], &[][..]] {
        let e = ProofUpload::from_bytes(short).unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::InvalidData);
    }
}
