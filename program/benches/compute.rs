//! Compute units per instruction, board size, winners-list length, token kind
//! and program-address search (spec 5.8), with Mollusk's bencher. Run with
//! `cargo bench -p sudoku-bounty --bench compute`; the table is written to
//! `target/benches/compute_units.md`, and the scans, slopes and stage
//! breakdowns behind `docs/compute.md` to `target/benches/compute_analysis.md`.
//!
//! The clock is fixed after the commit deadline plus the reveal gap, so the
//! fixtures that need another phase carry their own deadlines.
//!
//! Two kinds of rows:
//!
//! - The "legacy" rows are the ones of the first report (0 or 1 winners, SPL
//!   Token only, addresses with whatever bump they happen to have). They are kept
//!   unchanged so that the old figures stay comparable.
//! - The other rows pin the bump of every address the program searches for to
//!   255 (the search ends at its first candidate), so a row shows the base cost.
//!   Rows named `[bump N]` repeat a row at a lower bump; the difference divided
//!   by `255 - N` is the cost of one extra candidate.
//!
//! Every row is run once here first and must succeed, so a figure never comes
//! from a failing run. The diagnostics in the analysis (stage breakdown of
//! `reveal`) are failing runs by design and are not rows.

#[path = "../tests/common/mod.rs"]
mod common;

use common::proof::*;
use common::token::*;
use common::upload::{
    self as up, stark_proof, upload_pda, UploadFx, UploadState, HEADER as UPLOAD_HEADER,
};
use common::*;
use mollusk_svm::Mollusk;
use mollusk_svm_bencher::MolluskComputeUnitBencher;
use solana_account::Account;
use solana_address::Address;
use solana_instruction::Instruction;
use std::fmt::Write as _;

const T: i64 = REVEAL_OPENS + 10;

struct Row {
    group: &'static str,
    legacy: bool,
    name: String,
    ix: Instruction,
    accounts: Vec<(Address, Account)>,
    /// Runs on the build with the devnet test keys (proof mode).
    devnet: bool,
}

fn make_mollusk() -> Mollusk {
    let mut m = mollusk_tokens();
    m.sysvars.clock.unix_timestamp = T;
    m
}

/// The build with the devnet test keys, for the proof-mode rows.
fn make_mollusk_devnet() -> Mollusk {
    mollusk_tokens_devnet_at(T)
}

/// Runs `case`, asserts that it succeeds and returns the units consumed.
fn cu(m: &Mollusk, label: &str, case: &Case) -> u64 {
    let res = case.run(m);
    assert_eq!(res.raw_result, Ok(()), "row `{label}` must succeed");
    res.compute_units_consumed
}

// ---------------------------------------------------------------------------
// Addresses with a chosen bump
// ---------------------------------------------------------------------------

fn creator_with(id: u64, bump: u8) -> Address {
    loop {
        let c = unique();
        if bounty_pda(&c, id).1 == bump {
            return c;
        }
    }
}

fn solver_with(bounty: &Address, bump: u8) -> Address {
    loop {
        let s = unique();
        if submission_pda(bounty, &s).1 == bump {
            return s;
        }
    }
}

fn ata_bump(wallet: &Address, program: &Address, mint: &Address) -> u8 {
    Address::find_program_address(
        &[wallet.as_ref(), program.as_ref(), mint.as_ref()],
        &ata_program(),
    )
    .1
}

/// A wallet whose associated token account for `mint` has `bump`.
fn wallet_for_ata(program: &Address, mint: &Address, bump: u8) -> Address {
    loop {
        let w = unique();
        if ata_bump(&w, program, mint) == bump {
            return w;
        }
    }
}

/// A mint for which `wallet`'s associated token account has `bump`.
fn mint_for_ata(wallet: &Address, program: &Address, bump: u8) -> Address {
    loop {
        let mint = unique();
        if ata_bump(wallet, program, &mint) == bump {
            return mint;
        }
    }
}

fn kind_name(k: MintKind) -> &'static str {
    match k {
        MintKind::Spl => "SPL Token",
        MintKind::Token2022 => "Token-2022",
        MintKind::Token2022Allowed => "Token-2022 + all extensions",
    }
}

/// A token bounty at rest whose Bounty address has `bounty_bump` and whose
/// vault has `vault_bump`; the solver is chosen by the caller.
fn tfx(kind: MintKind, bounty_bump: u8, vault_bump: u8) -> TokFx {
    let creator = creator_with(1, bounty_bump);
    let baddr = bounty_pda(&creator, 1).0;
    let mint = mint_for_ata(&baddr, &kind.program(), vault_bump);
    let mut bounty = BountyState::new(&creator, 1);
    bounty.asset = kind.asset();
    bounty.mint = mint;
    bounty.prize = TOKEN_PRIZE;
    bounty.commit_count = 1;
    let vault = ata(&baddr, &kind.program(), &mint);
    bounty.vault = vault;
    TokFx {
        kind,
        token_program: kind.program(),
        mint,
        creator,
        solver: unique(),
        bounty,
        vault,
        solution: solution(2),
    }
}

/// Token accounts that Token-2022 itself creates carry `ImmutableOwner`
/// (170 bytes); the hand-built 165-byte ones of the fixtures do not. Give the
/// Token-2022 ones the extension, so the token program parses what it parses on
/// a real account.
fn real(mut case: Case) -> Case {
    for (_, a) in case.accounts.iter_mut() {
        if a.owner == token_2022_program() && a.data.len() == 165 {
            a.data.push(2);
            a.data.extend_from_slice(&tlv(ext::IMMUTABLE_OWNER));
        }
    }
    case
}

// ---------------------------------------------------------------------------
// Rows of the first report, unchanged
// ---------------------------------------------------------------------------

fn legacy(rows: &mut Vec<Row>, name: &'static str, size: u8, case: Case) {
    let n = board_side(size);
    rows.push(Row {
        group: name,
        legacy: true,
        name: format!("{name} {n}x{n}"),
        ix: case.ix,
        accounts: case.accounts,
        devnet: false,
    });
}

fn legacy_rows(rows: &mut Vec<Row>) {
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
        legacy(
            rows,
            "create_bounty_sol",
            size,
            create_case(&creator, &args),
        );

        let mut open = BountyState::new(&creator, 2).with_box(size);
        open.max_winners = 2;
        open.commit_deadline = RD - 4_000;
        let c = commitment(&open.address(), &solver, &sol);
        legacy(rows, "commit", size, commit_case(&open, &solver, &c, None));

        let mut b = BountyState::new(&creator, 3).with_box(size);
        b.max_winners = 2;
        b.commit_count = 1;
        let sub = SubState::new(&b, &solver, 0, &sol);
        legacy(rows, "reveal", size, reveal_case(&b, &sub, &solver, &sol));

        let mut won = b.clone();
        won.winners = vec![0];
        let verified = sub.clone().verified();
        legacy(
            rows,
            "claim_sol",
            size,
            claim_case(&won, &verified, &solver),
        );

        let mut done = won.clone();
        done.claimed = 1;
        done.reveal_deadline = T - 1;
        let mut close = close_bounty_case(&done, &creator);
        close.account_mut(&done.address()).lamports = rent(BOUNTY_LEN) + PRIZE;
        legacy(rows, "close_bounty_sol", size, close);

        let cs = close_submission_case(&sub, &solver, &b.address(), b.account());
        legacy(rows, "close_submission", size, cs);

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
        legacy(rows, "create_bounty_token", size, case);

        let mut tb = fx.clone();
        tb.bounty.winners = vec![0];
        let tsub = tb.committed(0).verified();
        let case = tb.claim_case(&tsub, 2 * TOKEN_PRIZE, tb.solver_ata(0), false);
        legacy(rows, "claim_token", size, case);

        let mut td = fx.clone();
        td.bounty.winners = vec![0];
        td.bounty.claimed = 1;
        td.bounty.reveal_deadline = T - 1;
        let case = td.close_case(2 * TOKEN_PRIZE, td.creator_dest(0));
        legacy(rows, "close_bounty_token", size, case);
    }
}

// ---------------------------------------------------------------------------
// Fixture builders of the new rows
// ---------------------------------------------------------------------------

/// A SOL bounty with `max_winners = 32` and the given winners list, and a
/// Committed submission with `seq`.
fn list_bounty(size: u8, creator: &Address, winners: Vec<u32>) -> BountyState {
    let mut b = BountyState::new(creator, 7).with_box(size);
    b.max_winners = 32;
    b.commit_count = 64;
    b.winners = winners;
    b
}

fn reveal_with(size: u8, creator: &Address, solver: &Address, winners: Vec<u32>, seq: u32) -> Case {
    let sol = solution(size);
    let b = list_bounty(size, creator, winners);
    let sub = SubState::new(&b, solver, seq, &sol);
    reveal_case(&b, &sub, solver, &sol)
}

/// The positions of `reveal` the report names: (label, winners before, seq).
fn reveal_positions() -> Vec<(&'static str, Vec<u32>, u32)> {
    let skip = |skip: u32, to: u32| (0..=to).filter(|s| *s != skip).collect::<Vec<u32>>();
    vec![
        ("empty list, 0 of 32", vec![], 0),
        ("31 of 32, front", (1..=31).collect(), 0),
        ("31 of 32, middle", skip(15, 31), 15),
        ("31 of 32, end", (0..=30).collect(), 31),
        (
            "31 of 32, costliest found",
            (0..31).map(|i| 2 * i).collect(),
            57,
        ),
        ("32 of 32, front, drops the last", (1..=32).collect(), 0),
        ("32 of 32, middle, drops the last", skip(15, 32), 15),
        (
            "32 of 32, costliest found",
            (0..32).map(|i| 2 * i).collect(),
            59,
        ),
        (
            "32 of 32, just below the highest",
            (0..=30).chain([40]).collect(),
            35,
        ),
    ]
}

fn full_sol_bounty(creator: &Address) -> BountyState {
    let mut b = BountyState::new(creator, 9);
    b.max_winners = 32;
    b.commit_count = 40;
    b.winners = (0..32).collect();
    b
}

/// `claim_sol` on a full list for the submission with `seq`.
fn claim_sol_with(creator: &Address, solver: &Address, seq: u32) -> Case {
    let b = full_sol_bounty(creator);
    let sub = SubState::new(&b, solver, seq, &solution(2)).verified();
    claim_case(&b, &sub, solver)
}

/// `claim_token` on a full list: the solver's associated token account has bump
/// `ata_bump` for this kind, and the solver signs or not.
fn claim_token_with(kind: MintKind, seq: u32, signed: bool, ata_bump_wanted: u8) -> Case {
    let mut fx = tfx(kind, 255, 255);
    fx.solver = wallet_for_ata(&fx.token_program, &fx.mint, ata_bump_wanted);
    fx.bounty.max_winners = 32;
    fx.bounty.commit_count = 40;
    fx.bounty.winners = (0..32).collect();
    let sub = fx.committed(seq).verified();
    real(fx.claim_case(&sub, 32 * TOKEN_PRIZE, fx.solver_ata(0), signed))
}

/// The three forms of closing a SOL bounty.
#[derive(Clone, Copy)]
enum Form {
    /// Refunds unwon prizes, then closes: the last payout was claimed.
    RefundAndClose,
    /// As above, and the vault holds more than the refund (a donation): a
    /// second transfer sweeps it.
    RefundAndCloseWithLeftover,
    /// Refunds unwon prizes and leaves the accounts open: a winner is unpaid.
    RefundOnly,
    /// Nothing to refund; closes.
    CloseOnly,
}

impl Form {
    fn name(self) -> &'static str {
        match self {
            Form::RefundAndClose => "refund and close",
            Form::RefundAndCloseWithLeftover => "refund, sweep a leftover and close",
            Form::RefundOnly => "refund only",
            Form::CloseOnly => "close only",
        }
    }

    /// (max_winners, winners list, claimed) of the form.
    fn shape(self) -> (u8, Vec<u32>, u8) {
        match self {
            Form::RefundAndClose | Form::RefundAndCloseWithLeftover => (2, vec![0], 1),
            Form::RefundOnly => (3, vec![0, 1], 1),
            Form::CloseOnly => (2, vec![0, 1], 2),
        }
    }

    /// Prizes the vault (or the Bounty account, above its rent) holds.
    fn pool(self) -> u64 {
        match self {
            Form::RefundAndClose => 1,
            Form::RefundAndCloseWithLeftover => 2,
            Form::RefundOnly => 2,
            Form::CloseOnly => 0,
        }
    }
}

fn close_sol_with(form: Form, creator: &Address) -> Case {
    let (max, winners, claimed) = form.shape();
    let mut b = BountyState::new(creator, 4);
    b.max_winners = max;
    b.winners = winners;
    b.claimed = claimed;
    b.reveal_deadline = T - 1;
    let mut case = close_bounty_case(&b, creator);
    case.account_mut(&b.address()).lamports = rent(BOUNTY_LEN) + form.pool() * PRIZE;
    case
}

/// Closing a SOL bounty whose list is full: 31 of 32 winners, all paid but
/// one prize unwon.
fn close_sol_full_list(creator: &Address) -> Case {
    let mut b = BountyState::new(creator, 4);
    b.max_winners = 32;
    b.winners = (0..31).collect();
    b.claimed = 31;
    b.reveal_deadline = T - 1;
    let mut case = close_bounty_case(&b, creator);
    case.account_mut(&b.address()).lamports = rent(BOUNTY_LEN) + PRIZE;
    case
}

fn close_token_with(kind: MintKind, form: Form) -> Case {
    let mut fx = tfx(kind, 255, 255);
    let (max, winners, claimed) = form.shape();
    fx.bounty.max_winners = max;
    fx.bounty.winners = winners;
    fx.bounty.claimed = claimed;
    fx.bounty.reveal_deadline = T - 1;
    real(fx.close_case(form.pool() * TOKEN_PRIZE, fx.creator_dest(0)))
}

fn close_token_full_list(kind: MintKind) -> Case {
    let mut fx = tfx(kind, 255, 255);
    fx.bounty.max_winners = 32;
    fx.bounty.winners = (0..31).collect();
    fx.bounty.claimed = 31;
    fx.bounty.reveal_deadline = T - 1;
    real(fx.close_case(TOKEN_PRIZE, fx.creator_dest(0)))
}

fn create_sol_with(size: u8, bounty_bump: u8) -> Case {
    let creator = creator_with(1, bounty_bump);
    let args = CreateArgs {
        box_side: size,
        cells: givens(size),
        max_winners: 2,
        commit_deadline: T + 1_000,
        reveal_deadline: T + 100_000,
        ..CreateArgs::new(1)
    };
    create_case(&creator, &args)
}

fn create_token_with(kind: MintKind, size: u8, bounty_bump: u8, vault_bump: u8) -> Case {
    let fx = tfx(kind, bounty_bump, vault_bump);
    let args = CreateArgs {
        box_side: size,
        cells: givens(size),
        commit_deadline: T + 1_000,
        reveal_deadline: T + 100_000,
        ..fx.create_args(2)
    };
    real(fx.create_case(&args).0)
}

/// `create_bounty_token` where the vault is already at its address (made by
/// someone else with the idempotent create instruction).
fn create_token_vault_exists(kind: MintKind) -> Case {
    let fx = tfx(kind, 255, 255);
    let args = CreateArgs {
        commit_deadline: T + 1_000,
        reveal_deadline: T + 100_000,
        ..fx.create_args(2)
    };
    let mut case = fx.create_case(&args).0;
    *case.account_mut(&fx.vault) = fx.ta(&fx.bounty.address(), 0);
    real(case)
}

fn commit_with(solver_bump: u8, lamports_at_address: Option<u64>) -> Case {
    let creator = unique();
    let mut open = BountyState::new(&creator, 2);
    open.max_winners = 2;
    open.commit_deadline = RD - 4_000;
    let solver = solver_with(&open.address(), solver_bump);
    let c = commitment(&open.address(), &solver, &solution(2));
    let mut case = commit_case(&open, &solver, &c, None);
    if let Some(l) = lamports_at_address {
        let sub = submission_pda(&open.address(), &solver).0;
        case.account_mut(&sub).lamports = l;
    }
    case
}

fn commit_replace() -> Case {
    let creator = unique();
    let mut open = BountyState::new(&creator, 2);
    open.max_winners = 2;
    open.commit_count = 1;
    open.commit_deadline = RD - 4_000;
    let solver = solver_with(&open.address(), 255);
    let sol = solution(2);
    let old = SubState::new(&open, &solver, 0, &other_solution(2));
    let c = commitment(&open.address(), &solver, &sol);
    commit_case(&open, &solver, &c, Some(&old))
}

/// The cases of `close_submission` (5.3), in the order of the spec.
fn close_sub_cases() -> Vec<(&'static str, Case)> {
    let creator = unique();
    let solver = unique();
    let mut b = BountyState::new(&creator, 6);
    b.max_winners = 32;
    b.commit_count = 100;
    let sol = solution(2);
    let mut out = Vec::new();

    // The submission is Committed.
    let sub = SubState::new(&b, &solver, 0, &sol);
    out.push((
        "submission Committed",
        close_submission_case(&sub, &solver, &b.address(), b.account()),
    ));

    // No Bounty at the address.
    let verified = SubState::new(&b, &solver, 0, &sol).verified();
    out.push((
        "no Bounty at the address",
        close_submission_case(&verified, &solver, &b.address(), wallet(0)),
    ));

    // The Bounty is another instance (created_slot differs).
    let mut other = b.clone();
    other.created_slot = b.created_slot + 1;
    out.push((
        "Bounty of another instance",
        close_submission_case(&verified, &solver, &b.address(), other.account()),
    ));

    // Verified, seq not in a full winners list: the one that reads the list.
    let mut full = b.clone();
    full.winners = (0..32).map(|i| 2 * i).collect();
    let sub = SubState::new(&full, &solver, 63, &sol).verified();
    out.push((
        "Verified, seq not in a list of 32",
        close_submission_case(&sub, &solver, &full.address(), full.account()),
    ));
    out
}

/// `close_submission` for a Verified submission whose `seq` is not in a full
/// list of the even numbers 0..=62.
fn close_sub_seq(seq: u32) -> Case {
    let creator = unique();
    let solver = unique();
    let mut b = BountyState::new(&creator, 6);
    b.max_winners = 32;
    b.commit_count = 100;
    b.winners = (0..32).map(|i| 2 * i).collect();
    let sub = SubState::new(&b, &solver, seq, &solution(2)).verified();
    close_submission_case(&sub, &solver, &b.address(), b.account())
}

/// The associated token account program's idempotent create, new or already
/// there, for a wallet whose address has `bump` under this kind.
fn ata_create_with(kind: MintKind, existing: bool, bump: u8) -> Case {
    let mint = unique();
    let wallet_addr = wallet_for_ata(&kind.program(), &mint, bump);
    let payer = unique();
    let target = ata(&wallet_addr, &kind.program(), &mint);
    let target_account = if existing {
        token_account(&kind.program(), &mint, &wallet_addr, 0, &[])
    } else {
        common::wallet(0)
    };
    let accounts = vec![
        (payer, common::wallet(100_000_000_000)),
        (target, target_account),
        (wallet_addr, common::wallet(0)),
        (mint, kind.mint_account(&unique())),
    ];
    let ix = ata_create_ix(&payer, &wallet_addr, &mint, &kind.program());
    let mut case = Case::new(ix, accounts);
    for (a, acct) in program_accounts() {
        if !case.accounts.iter().any(|(k, _)| *k == a) {
            case.accounts.push((a, acct));
        }
    }
    real(case)
}

// ---------------------------------------------------------------------------
// All rows
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Proof mode (spec 15.10), on the build with the devnet test keys
// ---------------------------------------------------------------------------

fn add_proof(rows: &mut Vec<Row>, group: &'static str, name: String, case: Case) {
    rows.push(Row {
        group,
        legacy: false,
        name,
        ix: case.ix,
        accounts: case.accounts,
        devnet: true,
    });
}

/// A wallet whose winner record, searched by `submit_proof_*`, has `bump`.
fn winner_wallet_with(bounty: &Address, bump: u8) -> Address {
    loop {
        let s = unique();
        if winner_pda(bounty, &s).1 == bump {
            return s;
        }
    }
}

fn size_label(size: u8) -> String {
    let n = board_side(size);
    format!("{n}x{n}")
}

/// The solver and the proof of the committed vector of `scheme` (2, 3 or 4) for `box_side`: the
/// proof is for one wallet, so the wallet is fixed by it. A PLONK proof has 624 bytes.
fn scheme_vector(scheme: u16, box_side: u8) -> (Address, Vec<u8>) {
    let path = format!(
        "{}/../circuits/vectors/proofs-scheme-{scheme}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let file: serde_json::Value = serde_json::from_str(&text).expect("the vectors are JSON");
    assert_eq!(file["scheme"], u64::from(scheme), "{path}");
    let v = file["vectors"]
        .as_array()
        .expect("a list of vectors")
        .iter()
        .find(|v| v["kind"] == "valid" && v["box_side"] == u64::from(box_side))
        .unwrap_or_else(|| panic!("no valid vector for scheme {scheme}, box side {box_side}"));
    let unhex = |s: &str| -> Vec<u8> {
        (0..s.len() / 2)
            .map(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).expect("hex"))
            .collect()
    };
    let wallet: [u8; 32] = unhex(v["wallet"].as_str().expect("wallet"))
        .try_into()
        .expect("32 bytes");
    let proof = unhex(v["proof"].as_str().expect("proof"));
    assert_eq!(
        proof.len(),
        if scheme == 4 { 624 } else { PROOF_LEN },
        "a proof of the scheme's length"
    );
    (Address::from(wallet), proof)
}

/// A creator, found by counting, whose bounty (the first, `id` 1) puts the winner record of
/// `solver` at bump 255. The solver is fixed by the vector, so the bounty's address is what varies.
fn creator_for_record_at_255(size: u8, solver: &Address) -> Address {
    for i in 0u64.. {
        let mut bytes = [0u8; 32];
        for chunk in bytes.chunks_mut(8) {
            chunk.copy_from_slice(&i.to_le_bytes());
        }
        let creator = Address::from(bytes);
        let b = BountyState::proof(&creator, 1, 2).with_box(size);
        if winner_pda(&b.address(), solver).1 == 255 {
            return creator;
        }
    }
    unreachable!("a candidate is found within a few hundred")
}

/// `submit_proof_sol` of `scheme` with a committed proof, the record's address at bump 255.
fn submit_scheme_row(scheme: u16, size: u8) -> Case {
    let (solver, proof) = scheme_vector(scheme, size);
    let creator = creator_for_record_at_255(size, &solver);
    let mut b = BountyState::proof(&creator, 1, 2).with_box(size);
    b.scheme = scheme;
    b.reveal_deadline = RD;
    let fx = ProofFx {
        creator,
        solver,
        bounty: b,
    };
    let mut case = fx.submit_case_with(&proof, wallet(0));
    case.account_mut(&fx.bounty.address()).lamports = rent(BOUNTY_LEN) + 2 * PRIZE;
    case
}

/// `submit_proof_sol` with the record's address searched at bump 255.
fn submit_sol_row(size: u8, record: Option<u64>, max_winners: u8, paid: u8) -> Case {
    let creator = unique();
    let mut b = BountyState::proof(&creator, 1, max_winners)
        .with_box(size)
        .with_winners(paid);
    b.reveal_deadline = RD;
    let solver = winner_wallet_with(&b.address(), 255);
    let proof = valid_proof(size, &solver);
    let fx = ProofFx {
        creator,
        solver,
        bounty: b,
    };
    let acct = match record {
        None => wallet(0),
        Some(held) => wallet(held),
    };
    let mut case = fx.submit_case_with(&proof, acct);
    case.account_mut(&fx.bounty.address()).lamports =
        rent(BOUNTY_LEN) + u64::from(max_winners - paid) * PRIZE;
    case
}

/// `submit_proof_token` of `scheme` with a committed proof, the record's address at bump 255.
fn submit_token_scheme_row(kind: MintKind, scheme: u16, size: u8) -> Case {
    let (solver, proof) = scheme_vector(scheme, size);
    let mut fx = loop {
        let fx = ProofTokFx::new(kind, 2);
        if winner_pda(&fx.tok.bounty.address(), &solver).1 == 255 {
            break fx;
        }
    };
    fx.tok.solver = solver;
    fx.tok.bounty = fx.tok.bounty.clone().with_box(size);
    fx.tok.bounty.scheme = scheme;
    fx.tok.bounty.reveal_deadline = RD;
    real(fx.submit_case(&proof, 2 * TOKEN_PRIZE))
}

fn submit_token_row(kind: MintKind, size: u8) -> Case {
    let mut fx = ProofTokFx::new(kind, 2);
    fx.tok.bounty = fx.tok.bounty.clone().with_box(size);
    fx.tok.bounty.reveal_deadline = RD;
    fx.tok.solver = winner_wallet_with(&fx.tok.bounty.address(), 255);
    let proof = valid_proof(size, &fx.tok.solver);
    real(fx.submit_case(&proof, 2 * TOKEN_PRIZE))
}

fn close_record_row(bounty: Option<u64>) -> Case {
    let fx = ProofFx::new(2);
    let account = match bounty {
        None => wallet(0),
        Some(slot) => {
            let mut b = fx.bounty.clone();
            b.created_slot = slot;
            b.account()
        }
    };
    fx.close_record_case(&fx.winner(), account)
}

fn proof_rows(rows: &mut Vec<Row>) {
    for size in [2u8, 3, 4] {
        let l = size_label(size);
        add_proof(
            rows,
            "submit_proof_sol",
            format!("submit_proof_sol {l}"),
            submit_sol_row(size, None, 2, 0),
        );
    }
    for scheme in [2u16, 3] {
        for size in [2u8, 3, 4] {
            add_proof(
                rows,
                "submit_proof_sol",
                format!("submit_proof_sol {}, scheme {scheme}", size_label(size)),
                submit_scheme_row(scheme, size),
            );
        }
    }
    // PLONK (spec 15.16): 4x4 and 9x9 only, with proofs of 624 bytes.
    for size in [2u8, 3] {
        add_proof(
            rows,
            "submit_proof_sol",
            format!("submit_proof_sol {}, scheme 4", size_label(size)),
            submit_scheme_row(4, size),
        );
    }
    add_proof(
        rows,
        "submit_proof_sol",
        "submit_proof_sol 4x4: last of 32 slots".into(),
        submit_sol_row(2, None, 32, 31),
    );
    add_proof(
        rows,
        "submit_proof_sol",
        "submit_proof_sol 4x4: lamports at the record address cover the rent".into(),
        submit_sol_row(2, Some(rent(WINNER_LEN)), 2, 0),
    );
    add_proof(
        rows,
        "submit_proof_sol",
        "submit_proof_sol 4x4: lamports at the record address below the rent".into(),
        submit_sol_row(2, Some(1), 2, 0),
    );
    for kind in ACCEPTED {
        for size in [2u8, 3, 4] {
            add_proof(
                rows,
                "submit_proof_token",
                format!(
                    "submit_proof_token {} {}",
                    kind_name(kind),
                    size_label(size)
                ),
                submit_token_row(kind, size),
            );
        }
    }
    for kind in ACCEPTED {
        for size in [2u8, 3] {
            add_proof(
                rows,
                "submit_proof_token",
                format!(
                    "submit_proof_token {} {}, scheme 4",
                    kind_name(kind),
                    size_label(size)
                ),
                submit_token_scheme_row(kind, 4, size),
            );
        }
    }
    // Creation with mode 1.
    for size in [2u8, 3, 4] {
        let creator = creator_with(1, 255);
        let args = CreateArgs {
            box_side: size,
            cells: givens(size),
            max_winners: 2,
            reveal_deadline: T + 100_000,
            ..CreateArgs::proof(1)
        };
        add_proof(
            rows,
            "create_bounty_sol",
            format!("create_bounty_sol mode 1 {}", size_label(size)),
            create_case(&creator, &args),
        );
    }
    for kind in ACCEPTED {
        for size in [2u8, 4] {
            let fx = tfx(kind, 255, 255);
            let args = CreateArgs {
                mode: 1,
                scheme: SCHEME,
                commit_deadline: 0,
                box_side: size,
                cells: givens(size),
                reveal_deadline: T + 100_000,
                ..fx.create_args(2)
            };
            add_proof(
                rows,
                "create_bounty_token",
                format!(
                    "create_bounty_token mode 1 {} {}",
                    kind_name(kind),
                    size_label(size)
                ),
                real(fx.create_case(&args).0),
            );
        }
    }
    // Creation with mode 1 and scheme 4: the program reads the PLONK key (spec 15.16).
    for size in [2u8, 3] {
        let creator = creator_with(1, 255);
        let args = CreateArgs {
            box_side: size,
            cells: givens(size),
            max_winners: 2,
            reveal_deadline: T + 100_000,
            scheme: 4,
            ..CreateArgs::proof(1)
        };
        add_proof(
            rows,
            "create_bounty_sol",
            format!("create_bounty_sol mode 1 {}, scheme 4", size_label(size)),
            create_case(&creator, &args),
        );
    }
    for kind in ACCEPTED {
        for size in [2u8, 3] {
            let fx = tfx(kind, 255, 255);
            let args = CreateArgs {
                mode: 1,
                scheme: 4,
                commit_deadline: 0,
                box_side: size,
                cells: givens(size),
                reveal_deadline: T + 100_000,
                ..fx.create_args(2)
            };
            add_proof(
                rows,
                "create_bounty_token",
                format!(
                    "create_bounty_token mode 1 {} {}, scheme 4",
                    kind_name(kind),
                    size_label(size)
                ),
                real(fx.create_case(&args).0),
            );
        }
    }
    // The winner record's close.
    add_proof(
        rows,
        "close_winner_record",
        "close_winner_record: no Bounty at the address".into(),
        close_record_row(None),
    );
    add_proof(
        rows,
        "close_winner_record",
        "close_winner_record: Bounty of another instance".into(),
        close_record_row(Some(CREATED_SLOT + 1)),
    );
    // Closing a proof-mode bounty: refund and close in one call.
    {
        let creator = unique();
        let mut b = BountyState::proof(&creator, 4, 3).with_winners(2);
        b.reveal_deadline = T - 1;
        let mut case = close_bounty_case(&b, &creator);
        case.account_mut(&b.address()).lamports = rent(BOUNTY_LEN) + PRIZE;
        add_proof(
            rows,
            "close_bounty_sol",
            "close_bounty_sol mode 1: 2 of 3 won, refund and close".into(),
            case,
        );
        let mut b = BountyState::proof(&creator, 4, 2).with_winners(2);
        b.reveal_deadline = RD; // before the expiry: every prize is paid
        let mut case = close_bounty_case(&b, &creator);
        case.account_mut(&b.address()).lamports = rent(BOUNTY_LEN);
        add_proof(
            rows,
            "close_bounty_sol",
            "close_bounty_sol mode 1: 2 of 2 won, close at once".into(),
            case,
        );
    }
    for kind in ACCEPTED {
        let mut fx = tfx(kind, 255, 255);
        fx.bounty.mode = 1;
        fx.bounty.scheme = SCHEME;
        fx.bounty.commit_deadline = 0;
        fx.bounty.commit_count = 0;
        fx.bounty.max_winners = 3;
        fx.bounty = fx.bounty.clone().with_winners(2);
        fx.bounty.reveal_deadline = T - 1;
        add_proof(
            rows,
            "close_bounty_token",
            format!(
                "close_bounty_token mode 1 {}: 2 of 3 won, refund and close",
                kind_name(kind)
            ),
            real(fx.close_case(TOKEN_PRIZE, fx.creator_dest(0))),
        );
    }
}

// ---------------------------------------------------------------------------
// The proof upload (spec 15.17)
// ---------------------------------------------------------------------------

/// The longest proof: 48,660 bytes of a 4x4 STARK proof (spec 15.17); its upload
/// account is 48,728 bytes with the header.
const LARGEST_PROOF: usize = 48_660;

/// An upload fixture whose address, searched by `resize_proof_upload`, has bump 255.
fn upload_fx_at_255() -> UploadFx {
    loop {
        let fx = UploadFx::new();
        if upload_pda(&fx.bounty, &fx.solver).1 == 255 {
            return fx;
        }
    }
}

fn upload_of(fx: &UploadFx, len: usize) -> UploadState {
    fx.state(up::pattern(len, 3))
}

/// The bounty of a `submit_uploaded_*` row: the winner record at bump 255.
fn upload_sol_fx(scheme: u16, size: u8) -> (ProofFx, Vec<u8>) {
    let (solver, proof) = match scheme {
        1 => {
            let fx = ProofFx::new(2).with_box(size);
            (fx.solver, valid_proof(size, &fx.solver).to_vec())
        }
        5 => {
            let solver = ProofFx::new(2).solver;
            (solver, stark_proof(&solver))
        }
        _ => scheme_vector(scheme, size),
    };
    let fx = loop {
        let creator = unique();
        let mut b = BountyState::proof(&creator, 1, 2).with_box(size);
        b.scheme = scheme;
        b.reveal_deadline = RD;
        if winner_pda(&b.address(), &solver).1 == 255 {
            break ProofFx {
                creator,
                solver,
                bounty: b,
            };
        }
    };
    (fx, proof)
}

fn submit_uploaded_sol_row(scheme: u16, size: u8) -> Case {
    let (fx, proof) = upload_sol_fx(scheme, size);
    let mut case = fx.submit_uploaded_case(fx.upload(&proof).account());
    case.account_mut(&fx.bounty.address()).lamports = rent(BOUNTY_LEN) + 2 * PRIZE;
    case
}

fn submit_uploaded_token_row(kind: MintKind, scheme: u16, size: u8) -> Case {
    let solver = ProofTokFx::new(kind, 2).tok.solver;
    let (solver, proof) = match scheme {
        1 => (solver, valid_proof(size, &solver).to_vec()),
        5 => (solver, stark_proof(&solver)),
        _ => scheme_vector(scheme, size),
    };
    let mut fx = loop {
        let fx = ProofTokFx::new(kind, 2);
        if winner_pda(&fx.tok.bounty.address(), &solver).1 == 255 {
            break fx;
        }
    };
    fx.tok.solver = solver;
    fx.tok.bounty = fx.tok.bounty.clone().with_box(size);
    fx.tok.bounty.scheme = scheme;
    fx.tok.bounty.reveal_deadline = RD;
    real(fx.submit_uploaded_case(2 * TOKEN_PRIZE, fx.upload(&proof).account()))
}

fn upload_rows(rows: &mut Vec<Row>) {
    let body = LARGEST_PROOF;
    let first = 10_240 - UPLOAD_HEADER;
    // resize_proof_upload, the upload's address at bump 255.
    let fx = upload_fx_at_255();
    add_proof(
        rows,
        "resize_proof_upload",
        "resize_proof_upload: create, 0 bytes of proof".into(),
        fx.create_case(0),
    );
    let fx = upload_fx_at_255();
    add_proof(
        rows,
        "resize_proof_upload",
        "resize_proof_upload: create, 10,240 bytes in all".into(),
        fx.create_case(first as u32),
    );
    let fx = upload_fx_at_255();
    add_proof(
        rows,
        "resize_proof_upload",
        "resize_proof_upload: grow by 10,240 bytes".into(),
        fx.resize_case((first + 10_240) as u32, upload_of(&fx, first).account()),
    );
    let fx = upload_fx_at_255();
    add_proof(
        rows,
        "resize_proof_upload",
        "resize_proof_upload: last growth, to 48,660 bytes of proof".into(),
        fx.resize_case(body as u32, upload_of(&fx, body - 10_240).account()),
    );
    let fx = upload_fx_at_255();
    add_proof(
        rows,
        "resize_proof_upload",
        "resize_proof_upload: cut from 48,660 to 100 bytes".into(),
        fx.resize_case(100, upload_of(&fx, body).account()),
    );
    let fx = upload_fx_at_255();
    add_proof(
        rows,
        "resize_proof_upload",
        "resize_proof_upload: same length".into(),
        fx.resize_case(5_000, upload_of(&fx, 5_000).account()),
    );
    // write_proof_upload: the largest chunk of a transaction (with the budget pair).
    let chunk = up::pattern(up::max_chunk(false, true), 9);
    let fx = UploadFx::new();
    add_proof(
        rows,
        "write_proof_upload",
        "write_proof_upload: 100 bytes into 10,240".into(),
        fx.write_case(0, &up::pattern(100, 9), upload_of(&fx, first).account()),
    );
    let fx = UploadFx::new();
    add_proof(
        rows,
        "write_proof_upload",
        format!("write_proof_upload: {} bytes into 10,240", chunk.len()),
        fx.write_case(0, &chunk, upload_of(&fx, first).account()),
    );
    let fx = UploadFx::new();
    add_proof(
        rows,
        "write_proof_upload",
        format!(
            "write_proof_upload: {} bytes at the end of 48,660",
            chunk.len()
        ),
        fx.write_case(
            (body - chunk.len()) as u32,
            &chunk,
            upload_of(&fx, body).account(),
        ),
    );
    // close_proof_upload
    for (label, len) in [("empty", 0usize), ("48,660 bytes of proof", body)] {
        let fx = UploadFx::new();
        add_proof(
            rows,
            "close_proof_upload",
            format!("close_proof_upload: {label}"),
            fx.close_case(upload_of(&fx, len).account()),
        );
    }
    // submit_uploaded_proof_sol
    for size in [2u8, 3, 4] {
        add_proof(
            rows,
            "submit_uploaded_proof_sol",
            format!("submit_uploaded_proof_sol {}", size_label(size)),
            submit_uploaded_sol_row(1, size),
        );
    }
    for scheme in [2u16, 3] {
        for size in [2u8, 3, 4] {
            add_proof(
                rows,
                "submit_uploaded_proof_sol",
                format!(
                    "submit_uploaded_proof_sol {}, scheme {scheme}",
                    size_label(size)
                ),
                submit_uploaded_sol_row(scheme, size),
            );
        }
    }
    for size in [2u8, 3] {
        add_proof(
            rows,
            "submit_uploaded_proof_sol",
            format!("submit_uploaded_proof_sol {}, scheme 4", size_label(size)),
            submit_uploaded_sol_row(4, size),
        );
    }
    add_proof(
        rows,
        "submit_uploaded_proof_sol",
        "submit_uploaded_proof_sol 4x4, scheme 5".into(),
        submit_uploaded_sol_row(5, 2),
    );
    // submit_uploaded_proof_token
    for kind in ACCEPTED {
        add_proof(
            rows,
            "submit_uploaded_proof_token",
            format!("submit_uploaded_proof_token {} 4x4", kind_name(kind)),
            submit_uploaded_token_row(kind, 1, 2),
        );
        add_proof(
            rows,
            "submit_uploaded_proof_token",
            format!(
                "submit_uploaded_proof_token {} 4x4, scheme 5",
                kind_name(kind)
            ),
            submit_uploaded_token_row(kind, 5, 2),
        );
    }
}

fn add(rows: &mut Vec<Row>, group: &'static str, name: String, case: Case) {
    rows.push(Row {
        group,
        legacy: false,
        name,
        ix: case.ix,
        accounts: case.accounts,
        devnet: false,
    });
}

fn new_rows(rows: &mut Vec<Row>) {
    let creator = unique();
    let solver = unique();

    // 1. reveal, by list position and board size.
    for size in [2u8, 3, 4] {
        let n = board_side(size);
        for (label, winners, seq) in reveal_positions() {
            let case = reveal_with(size, &creator, &solver, winners, seq);
            add(rows, "reveal", format!("reveal {n}x{n}: {label}"), case);
        }
    }
    // The same on a token bounty (reveal moves no funds).
    {
        let fx = tfx(MintKind::Spl, 255, 255);
        let (_, winners, seq) = reveal_positions().remove(1);
        let mut case = reveal_with(2, &fx.creator, &solver, winners, seq);
        let mut tb = list_bounty(2, &fx.creator, (1..=31).collect());
        tb.asset = fx.kind.asset();
        tb.mint = fx.mint;
        tb.vault = fx.vault;
        tb.prize = TOKEN_PRIZE;
        *case.account_mut(&tb.address()) = tb.account_with(rent(BOUNTY_LEN));
        add(
            rows,
            "reveal",
            "reveal 4x4: 31 of 32, front, token bounty".into(),
            case,
        );
    }

    // 2. claim_sol and claim_token, first and last position of a full list.
    for (label, seq) in [("first of 32", 0u32), ("last of 32", 31)] {
        add(
            rows,
            "claim_sol",
            format!("claim_sol: {label}"),
            claim_sol_with(&creator, &solver, seq),
        );
    }
    for kind in ACCEPTED {
        for (label, seq) in [("first of 32", 0u32), ("last of 32", 31)] {
            for (who, signed) in [("solver signs", true), ("sent by another", false)] {
                add(
                    rows,
                    "claim_token",
                    format!("claim_token {}: {label}, {who}", kind_name(kind)),
                    claim_token_with(kind, seq, signed, 255),
                );
            }
        }
    }
    add(
        rows,
        "claim_token",
        "claim_token SPL Token: first of 32, sent by another [bump 250]".into(),
        claim_token_with(MintKind::Spl, 0, false, 250),
    );

    // 3. create_bounty_sol / create_bounty_token and the closes.
    for size in [2u8, 3, 4] {
        let n = board_side(size);
        add(
            rows,
            "create_bounty_sol",
            format!("create_bounty_sol {n}x{n}: bump 255"),
            create_sol_with(size, 255),
        );
    }
    for b in [253u8, 250] {
        add(
            rows,
            "create_bounty_sol",
            format!("create_bounty_sol 4x4: [bump {b}]"),
            create_sol_with(2, b),
        );
    }
    for kind in ACCEPTED {
        for size in [2u8, 3, 4] {
            let n = board_side(size);
            add(
                rows,
                "create_bounty_token",
                format!("create_bounty_token {n}x{n}: {}", kind_name(kind)),
                create_token_with(kind, size, 255, 255),
            );
        }
        add(
            rows,
            "create_bounty_token",
            format!(
                "create_bounty_token 4x4: {}, vault already there",
                kind_name(kind)
            ),
            create_token_vault_exists(kind),
        );
    }
    add(
        rows,
        "create_bounty_token",
        "create_bounty_token 4x4: SPL Token [bounty bump 250]".into(),
        create_token_with(MintKind::Spl, 2, 250, 255),
    );
    add(
        rows,
        "create_bounty_token",
        "create_bounty_token 4x4: SPL Token [vault bump 250]".into(),
        create_token_with(MintKind::Spl, 2, 255, 250),
    );

    for form in [
        Form::RefundAndClose,
        Form::RefundAndCloseWithLeftover,
        Form::RefundOnly,
        Form::CloseOnly,
    ] {
        if !matches!(form, Form::RefundAndCloseWithLeftover) {
            add(
                rows,
                "close_bounty_sol",
                format!("close_bounty_sol: {}", form.name()),
                close_sol_with(form, &creator),
            );
        }
        for kind in ACCEPTED {
            add(
                rows,
                "close_bounty_token",
                format!("close_bounty_token {}: {}", kind_name(kind), form.name()),
                close_token_with(kind, form),
            );
        }
    }
    add(
        rows,
        "close_bounty_sol",
        "close_bounty_sol: refund and close, 31 winners of 32".into(),
        close_sol_full_list(&creator),
    );
    for kind in ACCEPTED {
        add(
            rows,
            "close_bounty_token",
            format!(
                "close_bounty_token {}: refund and close, 31 winners of 32",
                kind_name(kind)
            ),
            close_token_full_list(kind),
        );
    }

    // 4. commit and close_submission.
    add(
        rows,
        "commit",
        "commit: first, bump 255".into(),
        commit_with(255, None),
    );
    add(
        rows,
        "commit",
        "commit: first, lamports at the address cover the rent".into(),
        commit_with(255, Some(rent(SUBMISSION_LEN))),
    );
    add(
        rows,
        "commit",
        "commit: first, lamports at the address below the rent".into(),
        commit_with(255, Some(1)),
    );
    add(
        rows,
        "commit",
        "commit: replacement".into(),
        commit_replace(),
    );
    add(
        rows,
        "commit",
        "commit: first [bump 250]".into(),
        commit_with(250, None),
    );
    for (label, case) in close_sub_cases() {
        add(
            rows,
            "close_submission",
            format!("close_submission: {label}"),
            case,
        );
    }

    // 6. Idempotent creation of an associated token account.
    for kind in ACCEPTED {
        for (label, existing) in [("new", false), ("already there", true)] {
            add(
                rows,
                "ata_create_idempotent",
                format!("ata create_idempotent {}: {label}", kind_name(kind)),
                ata_create_with(kind, existing, 255),
            );
        }
    }
    for (label, existing) in [("new", false), ("already there", true)] {
        add(
            rows,
            "ata_create_idempotent",
            format!("ata create_idempotent SPL Token: {label} [bump 250]"),
            ata_create_with(MintKind::Spl, existing, 250),
        );
    }
}

// ---------------------------------------------------------------------------
// Analysis: scans, stage breakdown, slopes
// ---------------------------------------------------------------------------

fn analysis(m: &Mollusk) -> String {
    let mut out = String::new();
    let creator = unique();
    let solver = unique();

    // reveal: every insertion position.
    writeln!(out, "## reveal: every insertion position\n").unwrap();
    writeln!(
        out,
        "| Board | List before | Positions | Min | Max | Costliest position (0 = front) |\n| --- | --- | ---: | ---: | ---: | --- |"
    )
    .unwrap();
    for size in [2u8, 4] {
        let n = board_side(size);
        // 31 entries: 0, 2, .., 60; the new seq is 2k+1 for k in 0..=30 (before
        // entry k+1... position k+1), and 61 at the end. 32 entries: 0, 2, ..,
        // 62; 2k+1 for k in 0..=30 (63 would not be accepted).
        for (len, last) in [(31u32, 31u32), (32, 31)] {
            let winners: Vec<u32> = (0..len).map(|i| 2 * i).collect();
            let mut best = (0u64, 0u32);
            let mut worst = (u64::MAX, 0u32);
            for k in 0..last {
                let seq = 2 * k + 1;
                let case = reveal_with(size, &creator, &solver, winners.clone(), seq);
                let c = cu(m, "reveal scan", &case);
                if c > best.0 {
                    best = (c, k);
                }
                if c < worst.0 {
                    worst = (c, k);
                }
            }
            writeln!(
                out,
                "| {n}x{n} | {len} | {last} | {} | {} | {} |",
                worst.0, best.0, best.1
            )
            .unwrap();
        }
    }

    // reveal: stages of the checks, from failing diagnostic runs.
    writeln!(
        out,
        "\n## reveal: where the units go (diagnostic failing runs)\n"
    )
    .unwrap();
    writeln!(
        out,
        "| Board | Fails at the length | Fails at the commitment | Fails at the board check | Succeeds (empty list) | Hash | Board check |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: |"
    )
    .unwrap();
    for size in [2u8, 3, 4] {
        let n = board_side(size);
        let sol = solution(size);
        let b = list_bounty(size, &creator, vec![]);
        let run = |sub: &SubState, sent: &[u8], code: u32| -> u64 {
            let r = reveal_case(&b, sub, &solver, sent).run(m);
            assert_eq!(r.raw_result, Err(custom(code)));
            r.compute_units_consumed
        };
        let good = SubState::new(&b, &solver, 0, &sol);
        let short = run(&good, &sol[..sol.len() - 1], code::INVALID_SOLUTION_LENGTH);
        let wrong = SubState::new(&b, &solver, 0, &other_solution(size));
        let mismatch = run(&wrong, &sol, code::COMMITMENT_MISMATCH);
        let mut bad = sol.clone();
        let last = bad.len() - 1;
        bad[last] = bad[last] % (n as u8) + 1;
        let committed_bad = SubState::new(&b, &solver, 0, &bad);
        let invalid = run(&committed_bad, &bad, code::INVALID_SOLUTION);
        let ok = cu(m, "reveal ok", &reveal_case(&b, &good, &solver, &sol));
        writeln!(
            out,
            "| {n}x{n} | {short} | {mismatch} | {invalid} | {ok} | {} | {} |",
            mismatch - short,
            ok - mismatch
        )
        .unwrap();
    }

    // claim_sol: every position.
    writeln!(out, "\n## claim_sol on a full list: every position\n").unwrap();
    let (mut lo, mut hi) = ((u64::MAX, 0u32), (0u64, 0u32));
    for seq in 0..32u32 {
        let c = cu(m, "claim scan", &claim_sol_with(&creator, &solver, seq));
        if c < lo.0 {
            lo = (c, seq);
        }
        if c > hi.0 {
            hi = (c, seq);
        }
    }
    writeln!(
        out,
        "min {} at position {}, max {} at position {}",
        lo.0, lo.1, hi.0, hi.1
    )
    .unwrap();

    // close_submission: seq not in a full list, every gap.
    writeln!(
        out,
        "\n## close_submission, Verified, list of 32: every gap\n"
    )
    .unwrap();
    let (mut lo, mut hi) = ((u64::MAX, 0u32), (0u64, 0u32));
    for k in 0..32u32 {
        let c = cu(m, "close_sub scan", &close_sub_seq(2 * k + 1));
        if c < lo.0 {
            lo = (c, k);
        }
        if c > hi.0 {
            hi = (c, k);
        }
    }
    writeln!(
        out,
        "min {} (seq 2k+1, k = {}), max {} (k = {})",
        lo.0, lo.1, hi.0, hi.1
    )
    .unwrap();

    // Slopes: the cost of one extra candidate of a program-address search.
    writeln!(
        out,
        "\n## Search cost: base at bump 255, extra per candidate\n"
    )
    .unwrap();
    writeln!(
        out,
        "| Row | At bump 255 | At lower bump | Bump | Per candidate |\n| --- | ---: | ---: | ---: | ---: |"
    )
    .unwrap();
    let mut slope = |label: &str, base: &Case, low: &Case, bump: u64| {
        let a = cu(m, label, base);
        let b = cu(m, label, low);
        let d = b - a;
        writeln!(
            out,
            "| {label} | {a} | {b} | {bump} | {} ({d} / {}) |",
            d as f64 / (255 - bump) as f64,
            255 - bump
        )
        .unwrap();
    };
    slope(
        "create_bounty_sol, bounty address",
        &create_sol_with(2, 255),
        &create_sol_with(2, 250),
        250,
    );
    slope(
        "create_bounty_sol, bounty address",
        &create_sol_with(2, 255),
        &create_sol_with(2, 253),
        253,
    );
    slope(
        "commit, submission address",
        &commit_with(255, None),
        &commit_with(250, None),
        250,
    );
    slope(
        "create_bounty_token SPL, bounty address",
        &create_token_with(MintKind::Spl, 2, 255, 255),
        &create_token_with(MintKind::Spl, 2, 250, 255),
        250,
    );
    slope(
        "create_bounty_token SPL, vault address",
        &create_token_with(MintKind::Spl, 2, 255, 255),
        &create_token_with(MintKind::Spl, 2, 255, 250),
        250,
    );
    slope(
        "create_bounty_token Token-2022, vault address",
        &create_token_with(MintKind::Token2022, 2, 255, 255),
        &create_token_with(MintKind::Token2022, 2, 255, 250),
        250,
    );
    slope(
        "claim_token SPL, solver's token account address (not signed)",
        &claim_token_with(MintKind::Spl, 0, false, 255),
        &claim_token_with(MintKind::Spl, 0, false, 250),
        250,
    );
    slope(
        "claim_token SPL, solver's token account address (signed: no search)",
        &claim_token_with(MintKind::Spl, 0, true, 255),
        &claim_token_with(MintKind::Spl, 0, true, 250),
        250,
    );
    for (label, existing) in [("new", false), ("already there", true)] {
        slope(
            &format!("ata create_idempotent SPL, {label}"),
            &ata_create_with(MintKind::Spl, existing, 255),
            &ata_create_with(MintKind::Spl, existing, 250),
            250,
        );
    }
    out
}

/// The bumps of the searched addresses of the legacy rows, for the report.
fn legacy_bumps(rows: &[Row]) -> String {
    let mut out = String::new();
    writeln!(
        out,
        "\n## Bumps of the legacy rows' searched addresses\n\n| Row | Searched address | Bump |\n| --- | --- | ---: |"
    )
    .unwrap();
    for r in rows.iter().filter(|r| r.legacy && r.name.ends_with("4x4")) {
        let a = &r.ix.accounts;
        match r.group {
            "create_bounty_sol" | "create_bounty_token" => {
                // The creator is a[0], the bounty a[1]; the id is 1.
                writeln!(
                    out,
                    "| {} | bounty | {} |",
                    r.name,
                    bounty_pda(&a[0].pubkey, 1).1
                )
                .unwrap();
                if r.group == "create_bounty_token" {
                    writeln!(
                        out,
                        "| {} | vault | {} |",
                        r.name,
                        ata_bump(&a[1].pubkey, &a[5].pubkey, &a[2].pubkey)
                    )
                    .unwrap();
                }
            }
            "commit" => {
                writeln!(
                    out,
                    "| {} | submission | {} |",
                    r.name,
                    submission_pda(&a[1].pubkey, &a[0].pubkey).1
                )
                .unwrap();
            }
            "claim_token" => {
                writeln!(
                    out,
                    "| {} | solver's token account | {} |",
                    r.name,
                    ata_bump(&a[0].pubkey, &a[6].pubkey, &a[3].pubkey)
                )
                .unwrap();
            }
            _ => {}
        }
    }
    out
}

fn budget_pair() -> [Instruction; 2] {
    use std::str::FromStr;
    let program = Address::from_str("ComputeBudget111111111111111111111111111111").unwrap();
    let mut limit = vec![2u8];
    limit.extend_from_slice(&200_000u32.to_le_bytes());
    let mut price = vec![3u8];
    price.extend_from_slice(&1_000u64.to_le_bytes());
    [
        Instruction {
            program_id: program,
            accounts: vec![],
            data: limit,
        },
        Instruction {
            program_id: program,
            accounts: vec![],
            data: price,
        },
    ]
}

/// Cross-check in LiteSVM, with the real token programs: the same operations
/// as whole transactions, one instruction each, no compute-budget instruction.
fn lite_check() -> String {
    use solana_keypair::Keypair;
    let mut out = String::new();
    writeln!(out, "\n## LiteSVM cross-check (units of the instruction)\n").unwrap();
    for (label, reverse) in [
        ("revealed in commit order", false),
        ("revealed in reverse", true),
    ] {
        let mut w = World::new(32, 32);
        for i in 0..32 {
            w.commit(i);
        }
        w.env.set_time(REVEAL_OPENS + 10);
        let order: Vec<usize> = if reverse {
            (0..32).rev().collect()
        } else {
            (0..32).collect()
        };
        let mut units = Vec::new();
        for i in order {
            let kp = Keypair::try_from(&w.solvers[i].to_bytes()[..]).unwrap();
            let ix = w.reveal_ix(i);
            let meta = w.env.send(&[ix], &[&kp]).expect("reveal succeeds");
            units.push(meta.compute_units_consumed);
        }
        writeln!(
            out,
            "- 4x4 reveal, {label}: first {}, last {} (last has 31 entries before it), max {}",
            units[0],
            units[31],
            units.iter().max().unwrap()
        )
        .unwrap();
        if !reverse {
            let mut claims = Vec::new();
            for i in [0usize, 31] {
                let ix = w.claim_ix(i);
                let meta = w.env.send(&[ix], &[]).expect("claim succeeds");
                claims.push(meta.compute_units_consumed);
            }
            writeln!(
                out,
                "- claim_sol on a list of 32: position 0 {}, position 31 {}",
                claims[0], claims[1]
            )
            .unwrap();
        }
    }
    {
        // The last reveal of the reverse order, in a transaction with the
        // compute-budget pair a client adds (SetComputeUnitLimit,
        // SetComputeUnitPrice): the transaction total includes their units.
        let mut w = World::new(32, 32);
        for i in 0..32 {
            w.commit(i);
        }
        w.env.set_time(REVEAL_OPENS + 10);
        let mut total = 0;
        for i in (0..32).rev() {
            let kp = Keypair::try_from(&w.solvers[i].to_bytes()[..]).unwrap();
            let mut ixs = if i == 0 {
                budget_pair().to_vec()
            } else {
                vec![]
            };
            ixs.push(w.reveal_ix(i));
            let meta = w.env.send(&ixs, &[&kp]).expect("reveal succeeds");
            total = meta.compute_units_consumed;
        }
        writeln!(
            out,
            "- the same last reveal in a transaction with the compute-budget pair: {total} in total"
        )
        .unwrap();
    }
    for kind in ACCEPTED {
        let mut w = TokenWorld::new(kind, 2, 1);
        w.commit(0);
        w.env.set_time(REVEAL_OPENS + 10);
        let kp = Keypair::try_from(&w.solvers[0].to_bytes()[..]).unwrap();
        let ix = w.reveal_ix(0);
        w.env.send_ok(&[ix], &[&kp]);
        let solver = pk(&w.solvers[0]);
        let dest = w.create_ata(&solver);
        let ix = w.claim_ix(0, &dest, false);
        let claim = w.env.send(&[ix], &[]).expect("claim succeeds");
        w.env.set_time(RD);
        let creator_ta = w.creator_ta;
        let ix = w.close_ix(&creator_ta);
        let creator = Keypair::try_from(&w.creator.to_bytes()[..]).unwrap();
        let close = w.env.send(&[ix], &[&creator]).expect("close succeeds");
        writeln!(
            out,
            "- {}: claim_token (not signed, to the solver's token account) {}, close_bounty_token (refund and close) {}",
            kind_name(kind),
            claim.compute_units_consumed,
            close.compute_units_consumed
        )
        .unwrap();
    }
    out
}

fn main() {
    let mut rows = Vec::new();
    legacy_rows(&mut rows);
    new_rows(&mut rows);
    proof_rows(&mut rows);
    upload_rows(&mut rows);

    // Group by instruction in the order of the spec; legacy rows first.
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
        "ata_create_idempotent",
        "submit_proof_sol",
        "submit_proof_token",
        "close_winner_record",
        "resize_proof_upload",
        "write_proof_upload",
        "close_proof_upload",
        "submit_uploaded_proof_sol",
        "submit_uploaded_proof_token",
    ];
    let mut keyed: Vec<(usize, Row)> = rows.into_iter().enumerate().collect();
    keyed.sort_by_key(|(i, r)| {
        (
            order.iter().position(|o| *o == r.group).unwrap(),
            !r.legacy,
            if r.legacy {
                r.name.clone()
            } else {
                String::new()
            },
            *i,
        )
    });
    let rows: Vec<Row> = keyed.into_iter().map(|(_, r)| r).collect();

    // Every row must succeed; the figures also go to the analysis file.
    let check = make_mollusk();
    let check_devnet = make_mollusk_devnet();
    let mut table = String::from("## All rows\n\n| Row | Units |\n| --- | ---: |\n");
    for r in &rows {
        let res =
            if r.devnet { &check_devnet } else { &check }.process_instruction(&r.ix, &r.accounts);
        assert_eq!(res.raw_result, Ok(()), "row `{}` must succeed", r.name);
        writeln!(table, "| {} | {} |", r.name, res.compute_units_consumed).unwrap();
    }

    let mut report = String::from("# Compute analysis (generated by benches/compute.rs)\n\n");
    report.push_str(&analysis(&check));
    report.push_str(&legacy_bumps(&rows));
    report.push_str(&lite_check());
    report.push('\n');
    report.push_str(&table);
    std::fs::create_dir_all("../target/benches").unwrap();
    std::fs::write("../target/benches/compute_analysis.md", &report).unwrap();
    println!("{report}");

    // The rows of phase 1 on the default build, and the rows of proof mode (and
    // the creations and closes of mode 1) on the build with the devnet test keys.
    for (devnet, mollusk, dir) in [
        (false, make_mollusk(), "../target/benches"),
        (true, make_mollusk_devnet(), "../target/benches/proof"),
    ] {
        let mut bencher = MolluskComputeUnitBencher::new(mollusk)
            .must_pass(true)
            .out_dir(dir);
        for r in rows.iter().filter(|r| r.devnet == devnet) {
            bencher = bencher.bench((r.name.as_str(), &r.ix, &r.accounts));
        }
        bencher.execute();
    }
}
