//! `e2e` for the three assets: what it leaves on the chain and on disk (spec 7.4).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use solana_address::Address;
use solana_signer::Signer;

use crate::per_kind;
use crate::world::*;

pub fn run_e2e(fx: &Fx, kind: Kind, dir: &Path, extra: &[&str]) -> Out {
    let (k, d) = (fx.creator.file(), path_str(dir));
    let mut args = vec!["--asset", kind.flag(), "--keypair", &k, "--dir", &d];
    args.extend_from_slice(extra);
    fx.cmd("e2e", &args)
}

/// The mints a program owns.
fn mints(fx: &Fx, program: &Address) -> Vec<(Address, Vec<u8>)> {
    lock(&fx.svm)
        .get_program_accounts(program)
        .into_iter()
        .filter(|(_, a)| a.data.len() == 82)
        .map(|(k, a)| (k, a.data))
        .collect()
}

/// The solver key files of a run, in the order of their paths.
pub fn solver_keys(dir: &Path) -> Vec<(PathBuf, solana_keypair::Keypair)> {
    key_files_in(dir)
}

/// Checks everything a clean run leaves behind.
#[track_caller]
pub(crate) fn assert_clean_run(fx: &Fx, kind: Kind, out: &Out, dir: &Path, creator_start: u64) {
    assert_clean_run_with(fx, kind, out, dir, creator_start, 0)
}

/// As `assert_clean_run`, with `failed_on_chain` transactions that landed with an error (and
/// paid their fee) and that the run went on from.
pub(crate) fn assert_clean_run_with(
    fx: &Fx,
    kind: Kind,
    out: &Out,
    dir: &Path,
    creator_start: u64,
    failed_on_chain: usize,
) {
    out.ok();
    let landed = fx.chain().landed();
    assert!(
        landed.len() >= 8,
        "a whole bounty is at least eight transactions, got {}",
        landed.len()
    );

    // Every transaction that landed has its signature on standard output.
    for l in &landed {
        // One that landed with an error is a failed attempt the SDK went on from: spec 7.4 does
        // not say on which stream it is named, so anywhere in the output will do.
        let text = if l.failed {
            out.all()
        } else {
            out.stdout.clone()
        };
        assert!(
            text.contains(&l.signature.to_string()),
            "the signature {} of a landed transaction is not printed\n{}",
            l.signature,
            out.transcript()
        );
    }
    assert_eq!(
        landed.iter().filter(|l| l.failed).count(),
        failed_on_chain,
        "transactions that landed with an error"
    );

    // The bounty: N = 2, the shortest commit window, closed in the end.
    let create = landed
        .iter()
        .find_map(|l| create_args(&l.tx).map(|a| (l, a)))
        .expect("a create landed");
    assert_eq!(create.1.max_winners, 2);
    let window = create.1.commit_deadline - NOW;
    assert!(
        (90..150).contains(&window),
        "the commit window is 90 seconds, got {window}"
    );
    assert_eq!(
        create.1.reveal_deadline - create.1.commit_deadline - GAP,
        3_600,
        "one hour of reveals"
    );
    assert_eq!(
        create.1.prize, 1_000_000,
        "0.001 SOL or 1 token of 6 decimals"
    );
    for l in &landed {
        let cap = 5_000 * i128::from(l.tx.message.header.num_required_signatures) + 50_000;
        assert!(
            l.fee() <= cap,
            "a fee of {} is over the cap of 50,000 lamports of priority fee",
            l.fee()
        );
    }
    assert!(fx.bounties().is_empty(), "the Bounty is closed");
    assert!(fx.submissions().is_empty(), "no Submission is left");
    assert!(
        fx.unix() >= create.1.commit_deadline + GAP,
        "the clock moved past the gap"
    );

    // Two solver wallets, readable by their owner only, in a directory of their own.
    let keys = solver_keys(dir);
    assert_eq!(
        keys.len(),
        2,
        "two solver key files under {}",
        dir.display()
    );
    for (path, _) in &keys {
        assert_eq!(
            mode_of(path),
            0o600,
            "{} is readable by its owner only",
            path.display()
        );
        let parent = path.parent().unwrap();
        assert_eq!(
            mode_of(parent),
            0o700,
            "{} is closed to others",
            parent.display()
        );
        assert_ne!(parent, dir, "the run has a new directory of its own");
        assert!(parent.starts_with(dir), "under the directory given");
    }
    assert!(
        out.all().contains(&path_str(keys[0].0.parent().unwrap())),
        "the run's directory is printed\n{}",
        out.transcript()
    );
    let solvers: Vec<Address> = keys.iter().map(|(_, k)| k.pubkey()).collect();
    assert_ne!(solvers[0], solvers[1]);
    assert!(!solvers.contains(&fx.creator.address));
    for s in &solvers {
        assert_eq!(fx.balance(s), 0, "the SOL left in {s} went back");
    }

    let creator = &fx.creator.address;
    match kind.program() {
        None => {
            // Each solver was paid one prize: a transaction they signed took it out of the Bounty.
            let bounty = bounty_ixs(&create.0.tx)[0].accounts[1];
            let rent = i128::from(fx.rent(BOUNTY_LEN));
            let prize = (create.0.delta(&bounty) - rent) / 2;
            assert_eq!(prize, i128::from(create.1.prize));
            for s in &solvers {
                let paid = landed.iter().any(|l| {
                    signers(&l.tx).contains(s)
                        && bounty_ixs(&l.tx).iter().any(|i| i.data[0] == CLAIM_SOL)
                        && l.delta(&bounty) == -prize
                });
                assert!(paid, "{s} was paid one prize");
            }
            // Nothing is lost but fees: the creator's balance fell by the fees of every transaction.
            let fees: i128 = landed.iter().map(LandedTx::fee).sum();
            assert_eq!(
                i128::from(creator_start) - i128::from(fx.balance(creator)),
                fees,
                "the creator lost the fees and nothing else"
            );
        }
        Some(program) => {
            let found = mints(fx, &program);
            assert_eq!(found.len(), 1, "one test mint");
            let (mint, data) = &found[0];
            assert_eq!(
                &data[4..36],
                creator.as_ref(),
                "the creator is the mint authority"
            );
            let supply = u64::from_le_bytes(data[36..44].try_into().unwrap());
            let asset = Asset {
                kind,
                mint: Some(*mint),
                decimals: data[44],
            };
            let paid: Vec<u64> = solvers
                .iter()
                .map(|s| fx.token_balance(&asset.ata(s)))
                .collect();
            assert!(
                paid[0] > 0 && paid[0] == paid[1],
                "each solver was paid one prize: {paid:?}"
            );
            assert_eq!(paid[0], create.1.prize);
            assert_eq!(
                fx.token_balance(&asset.ata(creator)) + paid[0] + paid[1],
                supply,
                "no token is lost"
            );
        }
    }
    assert!(
        !out.says("explorer"),
        "no explorer link off devnet\n{}",
        out.transcript()
    );
}

fn e2e_clean(kind: Kind) {
    let fx = Fx::new();
    let start = fx.balance(&fx.creator.address);
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, kind, &dir, &[]);
    assert_clean_run(&fx, kind, &out, &dir, start);
    assert!(fx.host.sched.sleeps() > 0);
}
per_kind!(e2e_clean);

#[test]
fn e2e_keeps_the_stored_solutions_in_its_directory() {
    let fx = Fx::new();
    let dir = fx.tmp.join("run");
    // A failure after the commits leaves the solutions on disk, where the run can be finished.
    fx.chain().set_rule(|tx| {
        if disc(tx) == Some(CLOSE_SOL) {
            Action::Fail
        } else {
            Action::Pass
        }
    });
    run_e2e(&fx, Kind::Sol, &dir, &[]).failed();
    assert!(dir.exists());
    assert_eq!(key_files_in(&dir).len(), 2);
    assert_eq!(
        solution_entries_in(&dir).len(),
        2,
        "one stored solution per solver"
    );
}

#[test]
fn e2e_without_a_directory_uses_one_under_the_home_directory() {
    let fx = Fx::new();
    let k = fx.creator.file();
    fx.cmd("e2e", &["--asset", "sol", "--keypair", &k]).ok();
    let base = lock(&fx.host.home)
        .clone()
        .unwrap()
        .join(".sudoku-bounty")
        .join("e2e");
    assert!(base.exists(), "{} exists", base.display());
    let keys = key_files_in(&base);
    assert_eq!(keys.len(), 2);
    for (p, _) in &keys {
        assert_eq!(mode_of(p), 0o600);
        assert_eq!(mode_of(p.parent().unwrap()), 0o700);
        assert!(p.parent().unwrap().starts_with(&base) && p.parent().unwrap() != base);
    }
}

fn snapshot_files(dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    walk(dir)
        .into_iter()
        .filter(|p| p.is_file())
        .map(|p| {
            let bytes = std::fs::read(&p).unwrap();
            (p, bytes)
        })
        .collect()
}

#[test]
fn a_second_run_does_not_reuse_or_overwrite_the_files_of_the_first() {
    let fx = Fx::new();
    let dir = fx.tmp.join("run");
    run_e2e(&fx, Kind::Sol, &dir, &[]).ok();
    let first = snapshot_files(&dir);
    assert_eq!(key_files_in(&dir).len(), 2);
    let out = run_e2e(&fx, Kind::Sol, &dir, &[]);
    out.ok();
    for (path, bytes) in &first {
        assert_eq!(
            &std::fs::read(path).unwrap(),
            bytes,
            "{} was not touched",
            path.display()
        );
    }
    let all: Vec<Address> = key_files_in(&dir).iter().map(|(_, k)| k.pubkey()).collect();
    let mut unique = all.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(
        (all.len(), unique.len()),
        (4, 4),
        "two more wallets, none reused"
    );
    let dirs: std::collections::HashSet<_> = key_files_in(&dir)
        .iter()
        .map(|(p, _)| p.parent().unwrap().to_path_buf())
        .collect();
    assert_eq!(dirs.len(), 2, "each run has a directory of its own");
}

#[test]
fn two_runs_without_a_directory_do_not_share_one() {
    let fx = Fx::new();
    let k = fx.creator.file();
    fx.cmd("e2e", &["--asset", "sol", "--keypair", &k]).ok();
    let base = lock(&fx.host.home)
        .clone()
        .unwrap()
        .join(".sudoku-bounty")
        .join("e2e");
    let first = snapshot_files(&base);
    fx.cmd("e2e", &["--asset", "sol", "--keypair", &k]).ok();
    for (path, bytes) in &first {
        assert_eq!(
            &std::fs::read(path).unwrap(),
            bytes,
            "{} was not touched",
            path.display()
        );
    }
    let keys: Vec<Address> = key_files_in(&base)
        .iter()
        .map(|(_, k)| k.pubkey())
        .collect();
    assert_eq!(keys.len(), 4);
}

#[test]
fn explorer_links_appear_on_devnet_and_never_hold_the_endpoint() {
    let fx = Fx::new();
    fx.host.set_genesis(Ok(DEVNET_HASH.into()));
    let (k, d) = (fx.creator.file(), path_str(&fx.tmp.join("run")));
    let url = "https://uSeR1nf0:p4ssW0rd@rpc.example.test/s3cretpath?api-key=4pikey";
    let out = fx.run(&[
        "e2e",
        "--url",
        url,
        "--asset",
        "sol",
        "--keypair",
        &k,
        "--dir",
        &d,
    ]);
    out.ok();
    for l in fx.chain().landed() {
        let sig = l.signature.to_string();
        let link = out
            .all()
            .lines()
            .find(|line| line.contains(&sig) && line.to_lowercase().contains("explorer"))
            .map(str::to_string);
        let link =
            link.unwrap_or_else(|| panic!("a link to an explorer for {sig}\n{}", out.transcript()));
        assert!(link.contains("cluster=devnet"), "{link}");
    }
    for secret in ["uSeR1nf0", "p4ssW0rd", "s3cretpath", "4pikey"] {
        assert!(
            !out.all().contains(secret),
            "{secret}\n{}",
            out.transcript()
        );
    }
}

#[test]
fn the_wallets_key_files_exist_before_any_sol_is_sent_to_them() {
    let fx = Fx::new();
    let dir = fx.tmp.join("run");
    let seen = std::sync::Arc::new(Mutex::new(Vec::new()));
    let (d, creator, log) = (dir.clone(), fx.creator.address, seen.clone());
    fx.chain().set_rule(move |tx| {
        if is_system_transfer(tx) && signers(tx) == vec![creator] {
            let files = key_files_in(&d);
            let modes: Vec<u32> = files.iter().map(|(p, _)| mode_of(p)).collect();
            lock(&log).push((files.len(), modes));
        }
        Action::Pass
    });
    run_e2e(&fx, Kind::Sol, &dir, &[]).ok();
    let seen = lock(&seen).clone();
    assert!(!seen.is_empty(), "SOL was sent to the solvers");
    for (n, modes) in seen {
        assert_eq!(n, 2, "both key files existed when the first SOL was sent");
        assert!(modes.iter().all(|m| *m == 0o600));
    }
}

#[test]
fn e2e_takes_a_longer_commit_window_and_never_a_shorter_one() {
    let fx = Fx::new();
    let k = fx.creator.file();
    let d = path_str(&fx.tmp.join("run"));
    let before = fx.chain().sends();
    let out = fx.cmd(
        "e2e",
        &[
            "--asset",
            "sol",
            "--keypair",
            &k,
            "--dir",
            &d,
            "--commit-for",
            "89s",
        ],
    );
    out.refused();
    assert_eq!(fx.chain().sends(), before, "{}", out.transcript());
    fx.cmd(
        "e2e",
        &[
            "--asset",
            "sol",
            "--keypair",
            &k,
            "--dir",
            &d,
            "--commit-for",
            "5m",
        ],
    )
    .ok();
    let create = fx
        .chain()
        .landed()
        .iter()
        .find_map(|l| create_args(&l.tx))
        .unwrap();
    assert!(
        (300..360).contains(&(create.commit_deadline - NOW)),
        "{}",
        create.commit_deadline - NOW
    );
}

fn e2e_with_a_lagging_node(kind: Kind) {
    let fx = Fx::new();
    fx.chain().enable_lag();
    let start = fx.balance(&fx.creator.address);
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, kind, &dir, &[]);
    assert_clean_run(&fx, kind, &out, &dir, start);
}
per_kind!(e2e_with_a_lagging_node);

/// Someone else commits first, so a solver's place is past the winners the prizes can be paid
/// to at once.
fn outsider_commits_first(kind: Kind) {
    let fx = Fx::new();
    let outsider = fx.actor("outsider", 10 * SOL);
    let svm = fx.svm.clone();
    let mut done = false;
    fx.chain().set_rule(move |tx| {
        if disc(tx) == Some(COMMIT) && !done {
            done = true;
            let ix = &bounty_ixs(tx)[0];
            let bounty = ix.accounts[1];
            let submission = submission_pda(&bounty, &outsider.address);
            let instruction = solana_instruction::Instruction {
                program_id: sudoku_bounty_sdk::PROGRAM_ID,
                accounts: vec![
                    solana_instruction::AccountMeta::new(outsider.address, true),
                    solana_instruction::AccountMeta::new(bounty, false),
                    solana_instruction::AccountMeta::new(submission, false),
                    solana_instruction::AccountMeta::new_readonly(system_program(), false),
                ],
                data: [vec![COMMIT], vec![7u8; 32]].concat(),
            };
            let mut svm = lock(&svm);
            let blockhash = svm.latest_blockhash();
            let t = solana_transaction::Transaction::new_signed_with_payer(
                &[instruction],
                Some(&outsider.address),
                &[&outsider.key],
                blockhash,
            );
            svm.send_transaction(t)
                .expect("the outsider's commit lands");
            svm.expire_blockhash();
        }
        Action::Pass
    });
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, kind, &dir, &[]);
    out.failed();
    let bounties = fx.bounties();
    assert_eq!(
        bounties.len(),
        1,
        "the bounty is still open\n{}",
        out.transcript()
    );
    let data = fx.bounty_data(&bounties[0]);
    assert_eq!(commit_count_of(&data), 3);
    assert_eq!(winners_len_of(&data), 2, "both solvers revealed");
    let from = reveal_deadline_of(&data);
    assert!(
        out.all().contains(&from.to_string()) || out.all().contains(&utc(from)),
        "it says from when ({from}, {}) the claims and the close are open\n{}",
        utc(from),
        out.transcript()
    );
    assert!(out.all().contains(&bounties[0].to_string()));
    for l in fx.chain().landed() {
        assert!(out.all().contains(&l.signature.to_string()));
    }
    // From the deadline on, the commands it gives finish the run.
    fx.set_unix(reveal_deadline_of(&data));
    for args in sudoku_commands(&out) {
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        fx.run(&refs).ok();
    }
    assert!(
        fx.bounties().is_empty(),
        "finished by the commands in the output\n{}",
        out.transcript()
    );
}
per_kind!(outsider_commits_first);

#[test]
fn no_explorer_link_off_devnet_even_for_a_failed_run() {
    let fx = Fx::new();
    fx.chain().set_rule(|tx| {
        if disc(tx) == Some(CLOSE_SOL) {
            Action::Fail
        } else {
            Action::Pass
        }
    });
    let out = run_e2e(&fx, Kind::Sol, &fx.tmp.join("run"), &[]);
    out.failed();
    assert!(!out.says("explorer"), "{}", out.transcript());
}

/// Both solvers' commits, and then both reveals, are signed before either lands: the first send
/// of each pair waits (for up to thirty real seconds) for the other solver's, which is another
/// payer's, not a resend of the same transaction. A sequential run times out.
#[test]
fn the_two_solvers_commits_and_reveals_really_overlap() {
    use std::sync::{Arc, Condvar};
    use std::time::{Duration, Instant};

    let fx = Fx::new();
    let start = fx.balance(&fx.creator.address);
    type Waiting = (Mutex<[Vec<solana_address::Address>; 2]>, Condvar);
    let waiting: Arc<Waiting> = Arc::default();
    let met = Arc::new(Mutex::new([false; 2]));
    let timed_out = Arc::new(Mutex::new([false; 2]));
    let (w, m, t) = (waiting.clone(), met.clone(), timed_out.clone());
    fx.chain().set_gate(move |tx| {
        let which = match disc(tx) {
            Some(COMMIT) => 0,
            Some(REVEAL) => 1,
            _ => return,
        };
        let who = payer(tx);
        let (payers, cv) = &*w;
        let mut c = lock(payers);
        if !c[which].contains(&who) {
            c[which].push(who);
        }
        let deadline = Instant::now() + Duration::from_secs(30);
        while c[which].len() < 2 {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                lock(&t)[which] = true;
                return;
            }
            c = cv
                .wait_timeout(c, left)
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        if !lock(&t)[which] {
            lock(&m)[which] = true;
        }
        cv.notify_all();
    });
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, Kind::Sol, &dir, &[]);
    assert_clean_run(&fx, Kind::Sol, &out, &dir, start);
    assert_eq!(
        *lock(&timed_out),
        [false, false],
        "a solver's send waited in vain for the other's"
    );
    assert_eq!(
        *lock(&met),
        [true, true],
        "both commits and both reveals were signed before either landed"
    );
}

/// A unix time as `YYYY-MM-DD HH:MM:SS`, in UTC.
pub(crate) fn utc(t: i64) -> String {
    let (days, rem) = (t.div_euclid(86_400), t.rem_euclid(86_400));
    // Civil date from the day count (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}",
        rem / 3_600,
        rem % 3_600 / 60,
        rem % 60
    )
}
