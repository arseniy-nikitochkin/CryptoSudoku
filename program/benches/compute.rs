//! Compute units per instruction and board size (spec 5.8), with Mollusk's
//! bencher. Run with `cargo bench -p sudoku-bounty --bench compute`; the table is
//! written to `target/benches/compute_units.md`.
//!
//! The clock is fixed after the commit deadline plus the reveal gap, so the
//! fixtures that need another phase carry their own deadlines.

#[path = "../tests/common/mod.rs"]
mod common;

use common::token::*;
use common::*;
use mollusk_svm_bencher::MolluskComputeUnitBencher;
use solana_account::Account;
use solana_address::Address;
use solana_instruction::Instruction;

const T: i64 = REVEAL_OPENS + 10;

struct Row {
    name: String,
    ix: Instruction,
    accounts: Vec<(Address, Account)>,
}

fn row(name: &str, size: u8, case: Case) -> Row {
    let n = board_side(size);
    Row {
        name: format!("{name} {n}x{n}"),
        ix: case.ix,
        accounts: case.accounts,
    }
}

fn rows() -> Vec<Row> {
    let mut rows = Vec::new();
    // The same addresses for every board size, so that the cost of searching a
    // program address (it grows with the bump found) is the same in each row.
    let creator = unique();
    let solver = unique();
    let base = TokFx::new(MintKind::Spl);
    for size in [2u8, 3, 4] {
        let sol = solution(size);

        // SOL bounty fixtures.
        let args = CreateArgs {
            box_side: size,
            cells: givens(size),
            max_winners: 2,
            commit_deadline: T + 1_000,
            reveal_deadline: T + 100_000,
            ..CreateArgs::new(1)
        };
        rows.push(row("create_bounty_sol", size, create_case(&creator, &args)));

        let mut open = BountyState::new(&creator, 2).with_box(size);
        open.max_winners = 2;
        open.commit_deadline = RD - 4_000;
        let c = commitment(&open.address(), &solver, &sol);
        rows.push(row("commit", size, commit_case(&open, &solver, &c, None)));

        let mut b = BountyState::new(&creator, 3).with_box(size);
        b.max_winners = 2;
        b.commit_count = 1;
        let sub = SubState::new(&b, &solver, 0, &sol);
        rows.push(row("reveal", size, reveal_case(&b, &sub, &solver, &sol)));

        let mut won = b.clone();
        won.winners = vec![0];
        let verified = sub.clone().verified();
        rows.push(row("claim_sol", size, claim_case(&won, &verified, &solver)));

        let mut done = won.clone();
        done.claimed = 1;
        done.reveal_deadline = T - 1;
        let mut close = close_bounty_case(&done, &creator);
        close.account_mut(&done.address()).lamports = rent(BOUNTY_LEN) + PRIZE;
        rows.push(row("close_bounty_sol", size, close));

        let cs = close_submission_case(&sub, &solver, &b.address(), b.account());
        rows.push(row("close_submission", size, cs));

        // Token bounty fixtures (SPL Token).
        let mut fx = base.clone();
        fx.bounty = fx.bounty.clone().with_box(size);
        fx.bounty.max_winners = 2;
        fx.solution = sol.clone();
        let targs = CreateArgs {
            box_side: size,
            cells: givens(size),
            commit_deadline: T + 1_000,
            reveal_deadline: T + 100_000,
            ..fx.create_args(2)
        };
        let (case, _) = fx.create_case(&targs);
        rows.push(row("create_bounty_token", size, case));

        let mut tb = fx.clone();
        tb.bounty.winners = vec![0];
        let tsub = tb.committed(0).verified();
        let case = tb.claim_case(&tsub, 2 * TOKEN_PRIZE, tb.solver_ata(0), false);
        rows.push(row("claim_token", size, case));

        let mut td = fx.clone();
        td.bounty.winners = vec![0];
        td.bounty.claimed = 1;
        td.bounty.reveal_deadline = T - 1;
        let case = td.close_case(2 * TOKEN_PRIZE, td.creator_dest(0));
        rows.push(row("close_bounty_token", size, case));
    }
    rows
}

fn main() {
    let mut rows = rows();
    // Group by instruction, then board size, in the order of the spec.
    let order = [
        "create_bounty_sol",
        "create_bounty_token",
        "commit",
        "reveal",
        "claim_sol",
        "claim_token",
        "close_bounty_sol",
        "close_bounty_token",
        "close_submission",
    ];
    rows.sort_by_key(|r| {
        let name = r.name.rsplit_once(' ').map_or(r.name.as_str(), |x| x.0);
        (
            order.iter().position(|o| *o == name).unwrap(),
            r.name.clone(),
        )
    });
    let mollusk = {
        let mut m = mollusk_tokens();
        m.sysvars.clock.unix_timestamp = T;
        m
    };
    let mut bencher = MolluskComputeUnitBencher::new(mollusk)
        .must_pass(true)
        .out_dir("../target/benches");
    for r in &rows {
        bencher = bencher.bench((r.name.as_str(), &r.ix, &r.accounts));
    }
    bencher.execute();
}
