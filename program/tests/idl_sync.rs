//! Keeps `idl/sudoku_bounty.json` in step with the program. The CI drift check
//! compares the IDL with what the generator produces from `program/src/idl.rs`;
//! nothing else ties that file to the program, which this test does:
//!
//! - instruction names and discriminants, both ways, against `Instruction`;
//! - error names and codes, both ways, against `SudokuBountyError`;
//! - account sizes against `Bounty::LEN` and `Submission::LEN`, and each field's
//!   offset and width against an account built byte by byte and read through the
//!   program's own accessors;
//! - the number of accounts of each instruction, against the program's refusal
//!   of one account fewer.

mod common;

use common::*;
use serde_json::Value;
use solana_address::Address;
use solana_instruction::{error::InstructionError, AccountMeta, Instruction as Ix};
use sudoku_bounty::{
    error::SudokuBountyError,
    instruction::Instruction,
    state::{Bounty, ProofUpload, Submission, WinnerRecord},
};

fn idl() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../idl/sudoku_bounty.json");
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("cannot read {path}: {e}"));
    serde_json::from_str(&text).expect("the IDL is valid JSON")
}

fn array<'a>(v: &'a Value, key: &str) -> &'a Vec<Value> {
    v[key]
        .as_array()
        .unwrap_or_else(|| panic!("{key} is an array"))
}

#[test]
fn instruction_discriminants_match_the_program_both_ways() {
    let idl = idl();
    let listed: Vec<(String, u64)> = array(&idl, "instructions")
        .iter()
        .map(|i| {
            assert_eq!(i["discriminant"]["type"], "u8");
            (
                i["name"].as_str().unwrap().to_string(),
                i["discriminant"]["value"].as_u64().unwrap(),
            )
        })
        .collect();
    // From the program: every byte the dispatcher accepts, by its variant name.
    let mut accepted = Vec::new();
    for byte in 0..=255u8 {
        if let Ok(instruction) = Instruction::try_from(byte) {
            assert_eq!(instruction as u8, byte, "discriminant of {instruction:?}");
            accepted.push((format!("{instruction:?}"), u64::from(byte)));
        }
    }
    assert_eq!(accepted.len(), 17);
    let mut listed_sorted = listed.clone();
    listed_sorted.sort();
    let mut accepted_sorted = accepted.clone();
    accepted_sorted.sort();
    assert_eq!(listed_sorted, accepted_sorted);
}

/// Every variant, listed once. The `match` makes the compiler refuse a new
/// variant that is missing from this test.
const ALL_ERRORS: [SudokuBountyError; 41] = {
    use SudokuBountyError::*;
    [
        UnsupportedVersion,
        UnsupportedMode,
        InvalidBoard,
        InvalidGivens,
        InvalidWinnerCount,
        InvalidPrize,
        InvalidSchedule,
        AmountOverflow,
        WrongAsset,
        UnsupportedTokenProgram,
        UnsupportedMintExtension,
        VaultMismatch,
        DepositMismatch,
        DestinationNotOwned,
        CommitClosed,
        RevealNotOpen,
        RevealClosed,
        ClaimNotOpen,
        CloseNotAllowed,
        CommitmentMismatch,
        InvalidSolution,
        AlreadyVerified,
        StaleSubmission,
        NotAWinner,
        AccountNotWritable,
        InvalidAccountSize,
        InvalidSolutionLength,
        NotVerified,
        BountyMismatch,
        DuplicateAccounts,
        MintMismatch,
        InvalidVault,
        UnsupportedScheme,
        BountyExpired,
        BountyFull,
        AlreadyWon,
        InvalidProofLength,
        InvalidProofPoint,
        InvalidProof,
        InvalidVerifyingKey,
        UploadOutOfBounds,
    ]
};

#[allow(dead_code)]
fn every_variant_is_in_the_list(e: SudokuBountyError) {
    use SudokuBountyError::*;
    match e {
        UnsupportedVersion
        | UnsupportedMode
        | InvalidBoard
        | InvalidGivens
        | InvalidWinnerCount
        | InvalidPrize
        | InvalidSchedule
        | AmountOverflow
        | WrongAsset
        | UnsupportedTokenProgram
        | UnsupportedMintExtension
        | VaultMismatch
        | DepositMismatch
        | DestinationNotOwned
        | CommitClosed
        | RevealNotOpen
        | RevealClosed
        | ClaimNotOpen
        | CloseNotAllowed
        | CommitmentMismatch
        | InvalidSolution
        | AlreadyVerified
        | StaleSubmission
        | NotAWinner
        | AccountNotWritable
        | InvalidAccountSize
        | InvalidSolutionLength
        | NotVerified
        | BountyMismatch
        | DuplicateAccounts
        | MintMismatch
        | InvalidVault
        | UnsupportedScheme
        | BountyExpired
        | BountyFull
        | AlreadyWon
        | InvalidProofLength
        | InvalidProofPoint
        | InvalidProof
        | InvalidVerifyingKey
        | UploadOutOfBounds => {}
    }
}

#[test]
fn error_names_and_codes_match_the_program_both_ways() {
    let idl = idl();
    let mut listed: Vec<(String, u64)> = array(&idl, "errors")
        .iter()
        .map(|e| {
            (
                e["name"].as_str().unwrap().to_string(),
                e["code"].as_u64().unwrap(),
            )
        })
        .collect();
    let mut program: Vec<(String, u64)> = ALL_ERRORS
        .iter()
        .map(|e| (format!("{e:?}"), u64::from(*e as u32)))
        .collect();
    listed.sort();
    program.sort();
    assert_eq!(listed, program);
    // The codes are the consecutive run 6000..=6040 of spec 5.7.
    let mut codes: Vec<u64> = program.iter().map(|(_, c)| *c).collect();
    codes.sort();
    assert_eq!(codes, (6000..6041).collect::<Vec<u64>>());
}

fn width(ty: &Value) -> usize {
    match ty {
        Value::String(s) => match s.as_str() {
            "u8" | "i8" => 1,
            "u16" | "i16" => 2,
            "u32" | "i32" => 4,
            "u64" | "i64" => 8,
            "publicKey" => 32,
            other => panic!("unexpected field type {other}"),
        },
        Value::Object(o) => {
            let pair = o["array"].as_array().expect("array type");
            width(&pair[0]) * usize::try_from(pair[1].as_u64().unwrap()).unwrap()
        }
        other => panic!("unexpected field type {other}"),
    }
}

/// (name, offset, width) of each field of the IDL's account `name`, and the size.
fn layout(idl: &Value, name: &str) -> (Vec<(String, usize, usize)>, usize) {
    let account = array(idl, "accounts")
        .iter()
        .find(|a| a["name"] == name)
        .unwrap_or_else(|| panic!("account {name} in the IDL"));
    let mut offset = 0;
    let mut fields = Vec::new();
    for f in account["type"]["fields"].as_array().unwrap() {
        let w = width(&f["type"]);
        fields.push((f["name"].as_str().unwrap().to_string(), offset, w));
        offset += w;
    }
    (fields, offset)
}

fn compare(fields: &[(String, usize, usize)], data: &[u8], read: Vec<(&'static str, Vec<u8>)>) {
    let idl_names: Vec<&str> = fields.iter().map(|(n, _, _)| n.as_str()).collect();
    let read_names: Vec<&str> = read.iter().map(|(n, _)| *n).collect();
    assert_eq!(
        idl_names, read_names,
        "the accessors cover the IDL's fields in order"
    );
    for ((name, offset, w), (_, value)) in fields.iter().zip(&read) {
        assert_eq!(
            value.as_slice(),
            &data[*offset..*offset + *w],
            "field {name} at offset {offset}, width {w}"
        );
    }
}

/// Bytes with a position-dependent pattern: no two byte-wide fields hold the same
/// value, and a field read from the wrong offset reads other bytes.
fn pattern(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i % 250) as u8 + 1).collect()
}

#[test]
fn bounty_layout_matches_the_program_accessors() {
    let idl = idl();
    let (fields, size) = layout(&idl, "Bounty");
    assert_eq!(size, Bounty::LEN);
    let mut data = pattern(size);
    data[0] = 100; // discriminator, distinct from the pattern's 1 at offset 0
    data[6] = 32; // winners_len: the accessor yields that many winners
    data[8] = 1; // refunded is a flag
    let b = Bounty::from_bytes(&data).expect("exact size");
    let le = |v: u64, n: usize| v.to_le_bytes()[..n].to_vec();
    compare(
        &fields,
        &data,
        vec![
            ("discriminator", vec![b.discriminator()]),
            ("version", vec![b.version()]),
            ("bump", vec![b.bump()]),
            ("asset", vec![b.asset()]),
            ("boxSide", vec![b.box_side()]),
            ("maxWinners", vec![b.max_winners()]),
            ("winnersLen", vec![b.winners_len()]),
            ("claimed", vec![b.claimed()]),
            ("refunded", vec![u8::from(b.refunded())]),
            ("mode", vec![b.mode()]),
            ("scheme", le(u64::from(b.scheme()), 2)),
            ("creator", b.creator().as_ref().to_vec()),
            ("mint", b.mint().as_ref().to_vec()),
            ("vault", b.vault().as_ref().to_vec()),
            ("id", le(b.id(), 8)),
            ("prizePerWinner", le(b.prize_per_winner(), 8)),
            ("createdSlot", le(b.created_slot(), 8)),
            ("commitDeadline", le(b.commit_deadline() as u64, 8)),
            ("revealDeadline", le(b.reveal_deadline() as u64, 8)),
            ("commitCount", le(u64::from(b.commit_count()), 4)),
            (
                "winners",
                b.winners().flat_map(u32::to_le_bytes).collect::<Vec<u8>>(),
            ),
            ("cells", b.cells().to_vec()),
        ],
    );
    assert_eq!(b.winners().count(), 32);
}

#[test]
fn submission_layout_matches_the_program_accessors() {
    let idl = idl();
    let (fields, size) = layout(&idl, "Submission");
    assert_eq!(size, Submission::LEN);
    let mut data = pattern(size);
    data[0] = 100;
    let s = Submission::from_bytes(&data).expect("exact size");
    let le = |v: u64, n: usize| v.to_le_bytes()[..n].to_vec();
    compare(
        &fields,
        &data,
        vec![
            ("discriminator", vec![s.discriminator()]),
            ("version", vec![s.version()]),
            ("bump", vec![s.bump()]),
            ("state", vec![s.state()]),
            ("bounty", s.bounty().as_ref().to_vec()),
            ("solver", s.solver().as_ref().to_vec()),
            ("commitment", s.commitment().to_vec()),
            ("seq", le(u64::from(s.seq()), 4)),
            ("bountyCreatedSlot", le(s.bounty_created_slot(), 8)),
        ],
    );
}

#[test]
fn winner_record_layout_matches_the_program_accessors() {
    let idl = idl();
    let (fields, size) = layout(&idl, "WinnerRecord");
    assert_eq!(size, WinnerRecord::LEN);
    assert_eq!(size, 75, "spec 15.10");
    let mut data = pattern(size);
    data[0] = 100;
    let w = WinnerRecord::from_bytes(&data).expect("exact size");
    let le = |v: u64, n: usize| v.to_le_bytes()[..n].to_vec();
    compare(
        &fields,
        &data,
        vec![
            ("discriminator", vec![w.discriminator()]),
            ("version", vec![w.version()]),
            ("bump", vec![w.bump()]),
            ("bounty", w.bounty().as_ref().to_vec()),
            ("solver", w.solver().as_ref().to_vec()),
            ("bountyCreatedSlot", le(w.bounty_created_slot(), 8)),
        ],
    );
}

#[test]
fn proof_upload_layout_matches_the_program_accessors() {
    let idl = idl();
    let (fields, size) = layout(&idl, "ProofUpload");
    // The header of spec 15.10; the proof is every byte after it.
    assert_eq!(size, 68, "spec 15.10");
    assert_eq!(size, ProofUpload::LEN);
    let mut data = pattern(size);
    data[0] = 100;
    let u = ProofUpload::from_bytes(&data).expect("exact size");
    compare(
        &fields,
        &data,
        vec![
            ("discriminator", vec![u.discriminator()]),
            ("version", vec![u.version()]),
            ("bump", vec![u.bump()]),
            ("reserved", vec![u.reserved()]),
            ("bounty", u.bounty().as_ref().to_vec()),
            ("solver", u.solver().as_ref().to_vec()),
        ],
    );
    // The proof starts at a multiple of four bytes (spec 15.10, "reserved").
    assert_eq!(size % 4, 0);
}

#[test]
fn the_program_refuses_data_of_another_size() {
    for len in [ProofUpload::LEN - 1, ProofUpload::LEN + 1, 0] {
        assert!(
            ProofUpload::from_bytes(&vec![0; len]).is_err(),
            "proof upload header of {len}"
        );
    }
    for len in [WinnerRecord::LEN - 1, WinnerRecord::LEN + 1] {
        assert!(
            WinnerRecord::from_bytes(&vec![0; len]).is_err(),
            "winner record of {len}"
        );
    }
    for len in [Bounty::LEN - 1, Bounty::LEN + 1] {
        assert!(
            Bounty::from_bytes(&vec![0; len]).is_err(),
            "bounty of {len}"
        );
    }
    for len in [Submission::LEN - 1, Submission::LEN + 1] {
        assert!(
            Submission::from_bytes(&vec![0; len]).is_err(),
            "submission of {len}"
        );
    }
}

/// The data of a well-formed call, so that only the account count can fail first.
fn valid_data(name: &str) -> Vec<u8> {
    match name {
        "CreateBountySol" => CreateArgs::new(1).data(),
        "CreateBountyToken" => {
            let mut d = CreateArgs::new(1).data();
            d[0] = 1;
            d
        }
        "Commit" => {
            let mut d = vec![2u8];
            d.extend_from_slice(&[7; 32]);
            d
        }
        "Reveal" => {
            let mut d = vec![3u8, 16, 0, 0, 0];
            d.extend_from_slice(&[1; 16]);
            d
        }
        "ClaimSol" => vec![4],
        "ClaimToken" => vec![5],
        "CloseBountySol" => vec![6],
        "CloseBountyToken" => vec![7],
        "CloseSubmission" => vec![8],
        // An empty proof: discriminator and a zero length prefix.
        "SubmitProofSol" => vec![9, 0, 0, 0, 0],
        "SubmitProofToken" => vec![10, 0, 0, 0, 0],
        "CloseWinnerRecord" => vec![11],
        // length 0.
        "ResizeProofUpload" => vec![12, 0, 0, 0, 0],
        // offset 0 and an empty chunk.
        "WriteProofUpload" => vec![13, 0, 0, 0, 0, 0, 0, 0, 0],
        "CloseProofUpload" => vec![14],
        "SubmitUploadedProofSol" => vec![15],
        "SubmitUploadedProofToken" => vec![16],
        other => panic!("unknown instruction {other}"),
    }
}

fn run_with_accounts(data: Vec<u8>, count: usize) -> Result<(), InstructionError> {
    let keys: Vec<Address> = (0..count).map(|_| unique()).collect();
    let ix = Ix {
        program_id: program_id(),
        accounts: keys
            .iter()
            .map(|k| AccountMeta {
                pubkey: *k,
                is_signer: false,
                is_writable: false,
            })
            .collect(),
        data,
    };
    let accounts: Vec<_> = keys.iter().map(|k| (*k, wallet(1_000_000))).collect();
    mollusk().process_instruction(&ix, &accounts).raw_result
}

#[test]
fn each_instruction_needs_exactly_the_accounts_the_idl_lists() {
    let idl = idl();
    let expected = [
        ("CreateBountySol", 3usize),
        ("CreateBountyToken", 8),
        ("Commit", 4),
        ("Reveal", 3),
        ("ClaimSol", 3),
        ("ClaimToken", 7),
        ("CloseBountySol", 2),
        ("CloseBountyToken", 6),
        ("CloseSubmission", 3),
        ("SubmitProofSol", 4),
        ("SubmitProofToken", 8),
        ("CloseWinnerRecord", 3),
        ("ResizeProofUpload", 4),
        ("WriteProofUpload", 2),
        ("CloseProofUpload", 2),
        ("SubmitUploadedProofSol", 5),
        ("SubmitUploadedProofToken", 9),
    ];
    for (name, count) in expected {
        let listed = array(&idl, "instructions")
            .iter()
            .find(|i| i["name"] == name)
            .unwrap_or_else(|| panic!("{name} in the IDL"));
        assert_eq!(
            listed["accounts"].as_array().unwrap().len(),
            count,
            "{name}: accounts in the IDL (spec 5.3)"
        );
        #[allow(deprecated)]
        let missing = InstructionError::NotEnoughAccountKeys;
        assert_eq!(
            run_with_accounts(valid_data(name), count - 1),
            Err(missing.clone()),
            "{name}: one account fewer than the IDL lists"
        );
        assert_ne!(
            run_with_accounts(valid_data(name), count),
            Err(missing),
            "{name}: the IDL's count of accounts is enough to start"
        );
    }
}
