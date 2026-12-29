//! `e2e` that fails at each of its steps (spec 7.4): what it prints, and whether the single
//! subcommands finish the run from what is on disk.

use std::path::Path;

use solana_address::Address;
use solana_signer::Signer;
use solana_transaction::Transaction;

use crate::e2e::run_e2e;
use crate::world::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Step {
    Fund,
    Mint,
    Create,
    Commit,
    Reveal,
    Close,
    Sweep,
}

pub(crate) fn is_mint_work(tx: &Transaction) -> bool {
    bounty_ixs(tx).is_empty()
        && ixs(tx).iter().any(|i| {
            i.program == token_program()
                || i.program == token_2022_program()
                || i.program == ata_program()
                || (i.program == system_program()
                    && i.data.len() >= 4
                    && i.data[..4] == [0, 0, 0, 0])
        })
}

/// Makes `step` fail for good. A commit or a reveal fails for one of the two solvers only.
pub(crate) fn break_step(fx: &Fx, step: Step) {
    let creator = fx.creator.address;
    let mut spared: Option<Address> = None;
    fx.chain().set_rule(move |tx| {
        let hit = match step {
            Step::Fund => is_system_transfer(tx) && signers(tx) == vec![creator],
            Step::Mint => is_mint_work(tx),
            Step::Create => matches!(disc(tx), Some(CREATE_SOL | CREATE_TOKEN)),
            Step::Commit => disc(tx) == Some(COMMIT),
            Step::Reveal => disc(tx) == Some(REVEAL),
            Step::Close => matches!(disc(tx), Some(CLOSE_SOL | CLOSE_TOKEN)),
            Step::Sweep => is_system_transfer(tx) && signers(tx).iter().any(|k| *k != creator),
        };
        if !hit {
            return Action::Pass;
        }
        if matches!(step, Step::Commit | Step::Reveal) {
            let who = payer(tx);
            if *spared.get_or_insert(who) == who {
                return Action::Pass;
            }
        }
        Action::Fail
    });
}

#[track_caller]
fn assert_transfer_commands(fx: &Fx, out: &Out, dir: &Path) {
    let lines = solana_commands(out);
    for (path, _) in key_files_in(dir) {
        let p = path_str(&path);
        let line = lines
            .iter()
            .find(|l| l.contains(&p))
            .unwrap_or_else(|| panic!("a `solana` command for {p}\n{}", out.transcript()));
        assert!(line.contains("transfer"), "{line}");
        assert!(
            line.split_whitespace().any(|w| w == "ALL"),
            "all of it: {line}"
        );
        assert!(
            line.contains("--url"),
            "the cluster is named, not read from the configuration: {line}"
        );
        assert!(
            line.contains("--keypair"),
            "the key is named, not read from the configuration: {line}"
        );
        assert!(
            line.contains(&fx.creator.address.to_string()),
            "to the creator: {line}"
        );
    }
}

fn fail_at(kind: Kind, step: Step) {
    let fx = Fx::new();
    let dir = fx.tmp.join("run");
    break_step(&fx, step);
    let out = run_e2e(&fx, kind, &dir, &[]);

    // Exit 1: nothing that was signed can still land.
    out.failed();
    // Every signature that landed is printed, and the directory is named.
    for l in fx.chain().landed() {
        assert!(
            out.all().contains(&l.signature.to_string()),
            "{} is printed\n{}",
            l.signature,
            out.transcript()
        );
    }
    assert!(
        out.all().contains(&path_str(&dir)),
        "the directory is named\n{}",
        out.transcript()
    );
    assert_eq!(
        key_files_in(&dir).len(),
        2,
        "the key files were written before anything failed"
    );
    assert_transfer_commands(&fx, &out, &dir);

    let bounties = fx.bounties();
    match step {
        Step::Fund | Step::Mint | Step::Create => {
            assert!(bounties.is_empty());
            assert!(fx
                .chain()
                .landed()
                .iter()
                .all(|l| create_args(&l.tx).is_none()));
            return;
        }
        Step::Sweep => {
            assert!(
                bounties.is_empty(),
                "the bounty was closed before the sweep"
            );
            assert!(fx.submissions().is_empty());
            return;
        }
        _ => {
            assert_eq!(bounties.len(), 1);
            assert!(
                out.all().contains(&bounties[0].to_string()),
                "the bounty is named\n{}",
                out.transcript()
            );
        }
    }

    // Finish by hand with the `sudoku-bounty` commands the output gives.
    let commands = sudoku_commands(&out);
    assert!(
        !commands.is_empty(),
        "the output gives the commands that finish the run\n{}",
        out.transcript()
    );
    fx.chain().clear_rule();
    for args in &commands {
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let done = fx.run(&refs);
        assert_eq!(
            done.code,
            0,
            "`{}` finishes\n{}",
            args.join(" "),
            done.transcript()
        );
    }
    assert!(
        fx.bounties().is_empty(),
        "the run was finished by the commands\n{}",
        out.transcript()
    );
    assert!(fx.submissions().is_empty());
    let asset = match kind.program() {
        None => Asset {
            kind,
            mint: None,
            decimals: 9,
        },
        Some(p) => {
            let (mint, _) = lock(&fx.svm)
                .get_program_accounts(&p)
                .into_iter()
                .find(|(_, a)| a.data.len() == 82)
                .expect("the test mint");
            Asset {
                kind,
                mint: Some(mint),
                decimals: 6,
            }
        }
    };
    let paid: Vec<u64> = key_files_in(&dir)
        .iter()
        .map(|(_, key)| match asset.mint {
            None => fx.balance(&key.pubkey()),
            Some(_) => fx.token_balance(&asset.ata(&key.pubkey())),
        })
        .collect();
    assert!(
        paid.iter().all(|p| *p > 0),
        "each solver holds a prize: {paid:?}"
    );
    if asset.is_token() {
        assert_eq!(paid[0], paid[1], "one prize each");
    }
}

macro_rules! steps {
    ($($name:ident: $kind:expr, $step:expr;)*) => {
        $(#[test] fn $name() { fail_at($kind, $step) })*
    };
}

steps! {
    sol_fails_at_funding: Kind::Sol, Step::Fund;
    sol_fails_at_create: Kind::Sol, Step::Create;
    sol_fails_at_commit: Kind::Sol, Step::Commit;
    sol_fails_at_reveal: Kind::Sol, Step::Reveal;
    sol_fails_at_close: Kind::Sol, Step::Close;
    sol_fails_at_the_sweep: Kind::Sol, Step::Sweep;
    spl_fails_at_the_mint: Kind::Spl, Step::Mint;
    spl_fails_at_create: Kind::Spl, Step::Create;
    spl_fails_at_commit: Kind::Spl, Step::Commit;
    spl_fails_at_reveal: Kind::Spl, Step::Reveal;
    spl_fails_at_close: Kind::Spl, Step::Close;
    token_2022_fails_at_the_mint: Kind::T22, Step::Mint;
    token_2022_fails_at_reveal: Kind::T22, Step::Reveal;
    token_2022_fails_at_close: Kind::T22, Step::Close;
}
