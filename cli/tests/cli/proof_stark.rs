//! The STARK scheme (5) in the CLI: `create`, `solve`, `recover-rent`, `list` and what they print
//! about a proof that is uploaded (spec 7.4, 7.5 "Proofs that are uploaded", 15.17).

use solana_account::Account;
use solana_address::Address;

use sudoku_bounty_sdk::PROGRAM_ID;

use crate::per_kind;
use crate::world::*;

const STARK_TEXT: &str =
    "5 (STARK with hashes only, Plonky3; unaudited verifier, devnet only, not safe for real funds)";
const HEADER: usize = 68;
const CLOSE_UPLOAD: u8 = 14;
const WRITE: u8 = 13;
const RESIZE: u8 = 12;
const SUBMIT_UPLOADED_SOL: u8 = 15;
const SUBMIT_UPLOADED_TOKEN: u8 = 16;

fn upload_pda(bounty: &Address, solver: &Address) -> (Address, u8) {
    Address::find_program_address(&[b"proof", bounty.as_ref(), solver.as_ref()], &PROGRAM_ID)
}

fn put_upload(fx: &Fx, bounty: &Address, solver: &Address, len: usize) -> Address {
    let (address, bump) = upload_pda(bounty, solver);
    let mut data = vec![0u8; HEADER];
    data[0] = 4;
    data[1] = 1;
    data[2] = bump;
    data[4..36].copy_from_slice(bounty.as_ref());
    data[36..68].copy_from_slice(solver.as_ref());
    data.extend((0..len).map(|i| (i % 251) as u8));
    let lamports = fx.rent(data.len());
    fx.put(
        &address,
        Account {
            lamports,
            data,
            owner: PROGRAM_ID,
            executable: false,
            rent_epoch: 0,
        },
    );
    address
}

fn raw_disc(tx: &solana_transaction::Transaction) -> Vec<u8> {
    ixs(tx)
        .iter()
        .filter(|i| i.program == PROGRAM_ID)
        .map(|i| i.data[0])
        .collect()
}

// ---------------------------------------------------------------------------------------------
// create
// ---------------------------------------------------------------------------------------------

fn create_scheme_5(kind: Kind) {
    let fx = Fx::devnet();
    let asset = fx.default_asset(kind);
    let made = fx.create_proof(&asset, 2, 5);
    let data = fx.bounty_data(&made.bounty);
    assert_eq!(
        (data[9], u16::from_le_bytes([data[10], data[11]])),
        (1, 5),
        "proof mode, scheme 5"
    );
    assert_eq!(made.out.must_field("scheme"), STARK_TEXT);
    assert_eq!(made.out.must_field("mode"), "proof");
    assert!(
        made.out.says(&format!("Proofs of scheme {STARK_TEXT}.")),
        "{}",
        made.out.transcript()
    );
    assert!(
        !made.out.says("no prover"),
        "this CLI proves scheme 5 on 4x4: {}",
        made.out.transcript()
    );
}
per_kind!(create_scheme_5);

#[test]
fn scheme_5_on_a_9x9_or_16x16_board_is_wrong_usage_before_anything_is_sent() {
    for cells in [81usize, 256] {
        let fx = Fx::devnet();
        let asset = fx.default_asset(Kind::Sol);
        let creator = fx.creator.file();
        let board = ".".repeat(cells);
        let mut args = vec![
            "--keypair",
            &creator,
            "--board",
            &board,
            "--winners",
            "1",
            "--scheme",
            "5",
            "--expires-in",
            "2h",
        ];
        let prize = asset.prize_args();
        args.extend(prize.iter().map(String::as_str));
        let out = fx.cmd("create", &args);
        out.code(2);
        assert!(out.says("scheme 5"), "{}", out.transcript());
        assert!(out.says("no key"), "{}", out.transcript());
        assert_eq!(fx.chain().sends(), 0, "{cells} cells");
    }
}

// ---------------------------------------------------------------------------------------------
// solve
// ---------------------------------------------------------------------------------------------

fn solve_scheme_5(kind: Kind) {
    let fx = Fx::devnet();
    let asset = fx.default_asset(kind);
    let made = fx.create_proof(&asset, 2, 5);
    let file = fx.solution_file("solution.txt", &solution_text());
    let solver = fx.solver("solver");
    let mark = fx.mark();
    let out = fx.solve(&made.bounty, &solver, &file, &[]);
    out.ok();
    assert_eq!(out.must_field("outcome"), "won and paid");
    assert_eq!(out.must_field("scheme"), STARK_TEXT);
    let size: usize = out
        .must_field("proof_size")
        .strip_suffix(" bytes")
        .expect("a size in bytes")
        .replace(',', "")
        .parse()
        .unwrap();
    assert!(
        (24_212..=48_660).contains(&size) && (size - 24_212).is_multiple_of(32),
        "{size}"
    );
    // Every transaction that landed is named in the output; the last one, which submits, is a
    // `signature:` line of the result.
    let landed = fx.chain().landed();
    let since = &landed[mark..];
    for l in since {
        assert!(
            out.all().contains(&l.signature.to_string()),
            "{} is not printed\n{}",
            l.signature,
            out.transcript()
        );
        assert!(!l.failed);
    }
    let last = since.last().unwrap();
    assert_eq!(
        raw_disc(&last.tx),
        vec![
            if kind == Kind::Sol {
                SUBMIT_UPLOADED_SOL
            } else {
                SUBMIT_UPLOADED_TOKEN
            },
            CLOSE_UPLOAD
        ]
    );
    assert!(out.signatures().contains(&last.signature.to_string()));
    // Progress on standard error: each write's signature, and the parts written.
    let writes: Vec<_> = since
        .iter()
        .filter(|l| raw_disc(&l.tx) == vec![WRITE])
        .collect();
    assert!(writes.len() >= 25, "{}", writes.len());
    for w in &writes {
        // Each write is named once, when it is signed: it is about 50 transactions, and the
        // parts written are counted instead of each one's stages.
        let lines = out
            .stderr
            .lines()
            .filter(|l| l.contains(&w.signature.to_string()))
            .count();
        assert_eq!(
            lines, 1,
            "progress shows the signature of each write once\n{}",
            out.stderr
        );
    }
    let parts = writes.len();
    assert!(
        out.stderr.contains(&format!(
            "the upload holds {parts} of the proof's {parts} parts"
        )),
        "{}",
        out.stderr
    );
    assert!(
        out.stderr
            .contains(&format!("the upload holds 0 of the proof's {parts} parts")),
        "{}",
        out.stderr
    );
    // The upload is gone, the record is there, and nothing of the solution is shown.
    assert!(!fx.exists(&upload_pda(&made.bounty, &solver.address).0));
    assert!(fx
        .account(&fx.record_of(&made.bounty, &solver.address))
        .is_some());
    assert!(!out.all().contains(&solution_text()));
    assert!(solution_entries_in(&fx.store()).is_empty());
}
per_kind!(solve_scheme_5);

#[test]
fn a_solve_that_is_left_unknown_with_an_upload_says_so_with_its_address_and_the_command() {
    let fx = Fx::devnet();
    let asset = fx.default_asset(Kind::Sol);
    let made = fx.create_proof(&asset, 1, 5);
    let file = fx.solution_file("solution.txt", &solution_text());
    let solver = fx.solver("solver");
    // The submission gets no answer and no status can be read: its outcome is unknown.
    fx.chain().set_rule(|tx| {
        if raw_disc(tx).contains(&SUBMIT_UPLOADED_SOL) {
            Action::Hide { forward: false }
        } else {
            Action::Pass
        }
    });
    let out = fx.solve(&made.bounty, &solver, &file, &[]);
    out.code(3);
    let upload = upload_pda(&made.bounty, &solver.address).0;
    assert!(fx.exists(&upload));
    assert!(
        out.stderr.contains(&upload.to_string()),
        "the open upload is named\n{}",
        out.transcript()
    );
    assert!(out.stderr.contains("recover-rent"), "{}", out.transcript());
    let lamports = fx.account(&upload).unwrap().lamports;
    let (whole, part) = (lamports / 1_000_000_000, lamports % 1_000_000_000);
    let shown = match format!("{part:09}").trim_end_matches('0') {
        "" => format!("{whole} SOL"),
        fraction => format!("{whole}.{fraction} SOL"),
    };
    assert!(
        out.stderr.contains(&shown),
        "its rent, {shown}, is named\n{}",
        out.transcript()
    );
}

#[test]
fn a_solve_that_fails_for_good_with_an_upload_still_open_says_so_on_standard_error() {
    let fx = Fx::devnet();
    let asset = fx.default_asset(Kind::Sol);
    let made = fx.create_proof(&asset, 1, 5);
    let file = fx.solution_file("solution.txt", &solution_text());
    let solver = fx.solver("solver");
    // An upload of the same wallet on another bounty is not this call's to report.
    let elsewhere = put_upload(&fx, &Address::new_unique(), &solver.address, 1_000);
    // Every write is refused in the simulation: nothing can land, and the close is refused too.
    fx.chain().set_rule(|tx| {
        let d = raw_disc(tx);
        if d == vec![WRITE] || d == vec![CLOSE_UPLOAD] {
            Action::Fail
        } else {
            Action::Pass
        }
    });
    let out = fx.solve(&made.bounty, &solver, &file, &[]);
    out.code(1);
    let upload = upload_pda(&made.bounty, &solver.address).0;
    assert!(fx.exists(&upload), "the close was refused");
    assert!(
        out.stderr.contains(&upload.to_string()),
        "the upload left open is named\n{}",
        out.transcript()
    );
    assert!(out.stderr.contains("recover-rent"), "{}", out.transcript());
    // The failure of a write is the one of its simulation, and the text says it was never sent.
    assert!(
        out.stderr
            .contains("this transaction failed its simulation and was not sent to the chain"),
        "{}",
        out.transcript()
    );
    assert!(
        !out.stderr.contains(&elsewhere.to_string()),
        "the upload on another bounty is not named\n{}",
        out.transcript()
    );
}

#[test]
fn a_win_from_elsewhere_whose_upload_could_not_be_closed_names_the_upload() {
    let fx = Fx::devnet();
    let asset = fx.default_asset(Kind::Sol);
    let made = fx.create_proof(&asset, 1, 5);
    let file = fx.solution_file("solution.txt", &solution_text());
    let solver = fx.solver("solver");
    // Another client of the wallet wins just before the submission goes out: the record of this
    // instance of the bounty is there.
    let svm = fx.chain().svm.clone();
    let (bounty, me) = (made.bounty, solver.address);
    let record = fx.record_of(&bounty, &me);
    let planted = std::sync::atomic::AtomicBool::new(false);
    let lamports = fx.rent(75);
    fx.chain().set_gate(move |tx| {
        if raw_disc(tx).contains(&SUBMIT_UPLOADED_SOL)
            && !planted.swap(true, std::sync::atomic::Ordering::SeqCst)
        {
            let mut svm = svm.lock().unwrap();
            let created = svm.get_account(&bounty).unwrap().data[124..132].to_vec();
            let mut data = vec![0u8; 75];
            data[0] = 3;
            data[1] = 1;
            data[2] = Address::find_program_address(
                &[b"winner", bounty.as_ref(), me.as_ref()],
                &PROGRAM_ID,
            )
            .1;
            data[3..35].copy_from_slice(bounty.as_ref());
            data[35..67].copy_from_slice(me.as_ref());
            data[67..75].copy_from_slice(&created);
            svm.set_account(
                record,
                Account {
                    lamports,
                    data,
                    owner: PROGRAM_ID,
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .unwrap();
        }
    });
    // The close of the upload, alone, is refused.
    fx.chain().set_rule(|tx| {
        if raw_disc(tx) == vec![CLOSE_UPLOAD] {
            Action::Fail
        } else {
            Action::Pass
        }
    });
    let out = fx.solve(&made.bounty, &solver, &file, &[]);
    out.code(0);
    assert!(
        out.says("by a transaction this command did not land itself"),
        "{}",
        out.transcript()
    );
    let upload = upload_pda(&made.bounty, &solver.address).0;
    assert!(fx.exists(&upload), "the close was refused");
    assert!(
        out.stderr.contains(&upload.to_string()) || out.stdout.contains(&upload.to_string()),
        "the upload left open is named\n{}",
        out.transcript()
    );
    assert!(out.says("recover-rent"), "{}", out.transcript());
}

#[test]
fn a_solve_of_a_commit_reveal_bounty_names_no_upload_and_reads_none() {
    let fx = Fx::devnet();
    let asset = fx.default_asset(Kind::Sol);
    let made = fx.create(&asset, 1);
    let file = fx.solution_file("solution.txt", &solution_text());
    let solver = fx.solver("solver");
    let upload = put_upload(&fx, &made.bounty, &solver.address, 1_000);
    fx.chain().set_rule(|_| Action::Fail);
    let out = fx.solve(&made.bounty, &solver, &file, &[]);
    assert_ne!(out.code, 0, "{}", out.transcript());
    assert!(
        !out.all().contains(&upload.to_string()) && !out.says("proof upload"),
        "a commit-reveal solve says nothing of uploads\n{}",
        out.transcript()
    );
}

// ---------------------------------------------------------------------------------------------
// recover-rent and list
// ---------------------------------------------------------------------------------------------

#[test]
fn recover_rent_closes_a_proof_upload_and_says_so() {
    let fx = Fx::devnet();
    let asset = fx.default_asset(Kind::Sol);
    let made = fx.create_proof(&asset, 1, 5);
    let solver = fx.solver("solver");
    let upload = put_upload(&fx, &made.bounty, &solver.address, 5_000);
    let rent = fx.balance(&upload);
    let before = fx.balance(&solver.address);
    let mark = fx.mark();
    let (b, k, st) = (
        made.bounty.to_string(),
        solver.file(),
        path_str(&fx.store()),
    );
    let out = fx.cmd("recover-rent", &[&b, "--keypair", &k, "--store", &st]);
    out.ok();
    assert_eq!(out.must_field("closed"), "proof upload");
    fx.assert_printed_landed(&out, mark);
    assert!(!fx.exists(&upload));
    let fee = fx.fee_of(&out.signatures()[0]);
    assert_eq!(
        fx.balance(&solver.address) as i128,
        before as i128 + rent as i128 - fee
    );
    assert!(out.field("rent_returned").is_some());
    // Again: there is nothing left of the solver's on this bounty.
    let again = fx.cmd("recover-rent", &[&b, "--keypair", &k, "--store", &st]);
    assert_eq!(again.code, 1, "{}", again.transcript());
    assert!(
        again.stderr.contains("no submission on this bounty"),
        "{}",
        again.transcript()
    );
}

#[test]
fn list_with_a_solver_names_each_of_its_uploads_after_the_bounties_and_first_the_bounty() {
    let fx = Fx::devnet();
    let asset = fx.default_asset(Kind::Sol);
    let made = fx.create_proof(&asset, 1, 5);
    let solver = fx.solver("solver");
    let other = fx.solver("other");
    let here = put_upload(&fx, &made.bounty, &solver.address, 3_000);
    // An upload for a bounty that does not exist is listed too: its rent is the solver's.
    let gone = Address::new_unique();
    let there = put_upload(&fx, &gone, &solver.address, 1_000);
    let _theirs = put_upload(&fx, &made.bounty, &other.address, 2_000);
    let s = solver.address.to_string();
    let out = fx.cmd("list", &["--solver", &s]);
    out.ok();
    let lines: Vec<&str> = out.stdout.lines().collect();
    let mine: Vec<&&str> = lines
        .iter()
        .filter(|l| l.contains("proof_upload="))
        .collect();
    assert_eq!(mine.len(), 2, "{}", out.transcript());
    let line_here = mine.iter().find(|l| l.contains(&here.to_string())).unwrap();
    assert!(
        line_here.starts_with(&made.bounty.to_string()),
        "{line_here}"
    );
    assert!(
        line_here.contains("size=3000 bytes") || line_here.contains("3,000"),
        "{line_here}"
    );
    let line_there = mine
        .iter()
        .find(|l| l.contains(&there.to_string()))
        .unwrap();
    assert!(line_there.starts_with(&gone.to_string()), "{line_there}");
    assert!(!out.stdout.contains(&other.address.to_string()));
    // The uploads come after the bounty lines.
    let first_upload = lines
        .iter()
        .position(|l| l.contains("proof_upload="))
        .unwrap();
    assert!(lines[..first_upload]
        .iter()
        .all(|l| !l.contains("proof_upload=")));
    // Without a solver there are no upload lines.
    let plain = fx.cmd("list", &[]);
    plain.ok();
    assert!(!plain.stdout.contains("proof_upload="));
}

#[test]
fn a_scheme_the_cli_does_not_prove_is_still_unknown_above_five() {
    let fx = Fx::devnet();
    let asset = fx.default_asset(Kind::Sol);
    let creator = fx.creator.file();
    let board = board_text();
    let mut args = vec![
        "--keypair",
        &creator,
        "--board",
        &board,
        "--winners",
        "1",
        "--scheme",
        "6",
        "--expires-in",
        "2h",
    ];
    let prize = asset.prize_args();
    args.extend(prize.iter().map(String::as_str));
    let out = fx.cmd("create", &args);
    out.code(2);
    assert!(out.says("scheme 6 is not a proof scheme this CLI knows"));
}

// ---------------------------------------------------------------------------------------------
// e2e --scheme 5
// ---------------------------------------------------------------------------------------------

fn e2e_scheme_5(kind: Kind) {
    use crate::e2e::{run_e2e, solver_keys};
    use solana_signer::Signer;
    let fx = Fx::devnet();
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, kind, &dir, &["--scheme", "5"]);
    out.ok();
    assert!(out.says("result: passed"), "{}", out.transcript());
    let landed = fx.chain().landed();
    // Every signature that landed is printed, the uploads' included, and none failed.
    for l in &landed {
        assert!(
            out.all().contains(&l.signature.to_string()),
            "{} is not printed\n{}",
            l.signature,
            out.transcript()
        );
        assert!(!l.failed, "{}", l.signature);
    }
    let all: Vec<Vec<u8>> = landed.iter().map(|l| raw_disc(&l.tx)).collect();
    let count = |d: u8| all.iter().filter(|v| v.contains(&d)).count();
    let submit = if kind == Kind::Sol {
        SUBMIT_UPLOADED_SOL
    } else {
        SUBMIT_UPLOADED_TOKEN
    };
    assert_eq!(count(submit), 2, "two solvers submitted from an upload");
    assert_eq!(count(RESIZE), 2, "each opened an upload");
    assert!(
        count(WRITE) >= 50,
        "about 25 or more writes each: {}",
        count(WRITE)
    );
    assert_eq!(count(CLOSE_WINNER_RECORD), 2);
    for d in [COMMIT, REVEAL, CLAIM_SOL, CLAIM_TOKEN] {
        assert_eq!(count(d), 0);
    }
    // Each submission closed its upload: no upload is left, nor a bounty.
    assert!(fx.bounties().is_empty());
    let keys = solver_keys(&dir);
    assert_eq!(keys.len(), 2);
    for (_, key) in &keys {
        assert_eq!(
            fx.balance(&key.pubkey()),
            0,
            "the SOL in a solver wallet went back"
        );
        assert!(
            !fx.exists(&upload_pda(&Address::default(), &key.pubkey()).0),
            "sanity"
        );
    }
    let uploads = lock(&fx.svm)
        .get_program_accounts(&PROGRAM_ID)
        .into_iter()
        .filter(|(_, a)| a.data.first() == Some(&4))
        .count();
    assert_eq!(uploads, 0, "no upload is left");
    assert!(!out.all().contains(&solution_text()));
}
per_kind!(e2e_scheme_5);

#[test]
fn e2e_scheme_5_funds_each_solver_with_the_rent_of_the_largest_upload_and_the_fees_of_its_writes() {
    use crate::e2e::run_e2e;
    let fx = Fx::devnet();
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, Kind::Sol, &dir, &["--scheme", "5"]);
    out.ok();
    // The rents of the largest upload, of a winner record and of an empty account, and the fees of 55
    // transactions, each in up to three versions at the base fee and the cap of 50,000 on top.
    let need = fx.rent(48_728) + fx.rent(75) + fx.rent(0) + 55 * 3 * (5_000 + 50_000);
    let keys = crate::e2e::solver_keys(&dir);
    assert_eq!(keys.len(), 2);
    for (_, key) in &keys {
        use solana_signer::Signer;
        let funded: u64 = fx
            .chain()
            .landed()
            .iter()
            .flat_map(|l| ixs(&l.tx))
            .filter(|i| {
                i.program == system_program()
                    && i.data.len() == 12
                    && i.data[..4] == 2u32.to_le_bytes()
                    && i.accounts.get(1) == Some(&key.pubkey())
            })
            .map(|i| u64::from_le_bytes(i.data[4..12].try_into().unwrap()))
            .sum();
        assert!(
            funded >= need,
            "a solver is funded with {funded}, the largest upload and the fees take {need}"
        );
    }
}

#[test]
fn e2e_scheme_5_with_too_little_sol_sends_nothing_and_says_how_much_is_missing() {
    use crate::e2e::run_e2e;
    // Enough for a commit-reveal run, far too little for two uploads of 0.126 SOL each.
    let fx = Fx::devnet_with_creator_balance(150_000_000);
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, Kind::Sol, &dir, &["--scheme", "5"]);
    out.failed();
    assert_eq!(fx.chain().sends(), 0, "{}", out.transcript());
    assert!(out.says("sol"), "{}", out.transcript());
    assert!(
        out.says("missing") || out.says("short") || out.says("needs"),
        "{}",
        out.transcript()
    );
}

/// The key files that a `recover-rent` hint of a proof upload names: the command line whose line
/// above is the comment about a proof upload.
fn upload_hints(out: &Out, dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let text = out.all();
    let lines: Vec<&str> = text.lines().collect();
    let mut named = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        let command = line.trim().trim_start_matches(['$', '>']).trim();
        if !command.starts_with("sudoku-bounty recover-rent") || i == 0 {
            continue;
        }
        if !lines[i - 1].contains("proof upload") {
            continue;
        }
        for (path, _) in key_files_in(dir) {
            if command.contains(&path_str(&path)) {
                named.push(path);
            }
        }
    }
    named
}

#[test]
fn e2e_scheme_5_that_fails_gives_recover_rent_for_each_solver_that_did_not_finish() {
    use crate::e2e::run_e2e;
    let fx = Fx::devnet();
    let dir = fx.tmp.join("run");
    // Every submission fails for good and the closes too, so neither solver wins and both leave
    // an upload.
    fx.chain().set_rule(|tx| {
        let d = raw_disc(tx);
        if d.contains(&SUBMIT_UPLOADED_SOL) || d == vec![CLOSE_UPLOAD] {
            Action::Fail
        } else {
            Action::Pass
        }
    });
    let out = run_e2e(&fx, Kind::Sol, &dir, &["--scheme", "5"]);
    out.failed();
    let named = upload_hints(&out, &dir);
    assert_eq!(named.len(), 2, "one for each solver\n{}", out.transcript());
    // The command is the CLI's own: it names the bounty, and it works.
    assert!(out.all().contains(&fx.bounties()[0].to_string()));
    // Every landed signature is printed even so, and the directory is named.
    for l in fx.chain().landed() {
        assert!(
            out.all().contains(&l.signature.to_string()),
            "{}",
            out.transcript()
        );
    }
    assert!(out.all().contains(&path_str(&dir)));
}

#[test]
fn e2e_scheme_5_hints_name_only_the_solver_that_did_not_solve() {
    use crate::e2e::run_e2e;
    use solana_signer::Signer;
    let fx = Fx::devnet();
    let dir = fx.tmp.join("run");
    // The first solver to submit wins; the other's submissions fail for good.
    let mut spared: Option<Address> = None;
    fx.chain().set_rule(move |tx| {
        let d = raw_disc(tx);
        if d.contains(&SUBMIT_UPLOADED_SOL) || d == vec![CLOSE_UPLOAD] {
            let who = payer(tx);
            if d.contains(&SUBMIT_UPLOADED_SOL) && *spared.get_or_insert(who) == who {
                return Action::Pass;
            }
            if spared == Some(who) && d.contains(&SUBMIT_UPLOADED_SOL) {
                return Action::Pass;
            }
            return Action::Fail;
        }
        Action::Pass
    });
    let out = run_e2e(&fx, Kind::Sol, &dir, &["--scheme", "5"]);
    out.failed();
    let bounty = fx.bounties()[0];
    let named = upload_hints(&out, &dir);
    let keys = key_files_in(&dir);
    let (unsolved, solved): (Vec<_>, Vec<_>) = keys
        .iter()
        .partition(|(_, k)| fx.account(&fx.record_of(&bounty, &k.pubkey())).is_none());
    assert_eq!(solved.len(), 1, "{}", out.transcript());
    assert_eq!(unsolved.len(), 1);
    assert_eq!(named, vec![unsolved[0].0.clone()], "{}", out.transcript());
}

#[allow(dead_code)]
const _: (u8, u8) = (RESIZE, WRITE);
