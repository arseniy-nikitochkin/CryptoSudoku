//! Every instruction sent through the generated client to the real program
//! (`target/deploy/sudoku_bounty.so`) in LiteSVM, with the real SPL Token,
//! Token-2022 and Associated Token Account programs. Instructions are built only
//! by the client. Both account types are decoded by the client and compared with
//! values the test knows on its own: the arguments it sent, the clock it set,
//! balances, and addresses it derived from the seeds of spec 5.1. One failing
//! call per instruction names the program error by the client's enum (spec 5.7).

mod support;

use solana_account::Account;
use solana_address::Address;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_signer::Signer;
use sudoku_bounty_client::accounts::{Bounty, Submission};
use sudoku_bounty_client::errors::SudokuBountyError as E;
use sudoku_bounty_client::instructions::*;
use support::*;

const ID: u64 = 0x0123_4567_89ab_cdef; // above 2^53
const BOX: u8 = 2;

#[derive(Clone)]
struct Opts {
    id: u64,
    box_side: u8,
    max_winners: u8,
    mode: u8,
    scheme: u16,
    prize: u64,
    commit_deadline: i64,
    reveal_deadline: i64,
    cells: Vec<u8>,
}

impl Default for Opts {
    fn default() -> Self {
        Opts {
            id: ID,
            box_side: BOX,
            max_winners: 2,
            mode: 0,
            scheme: 0,
            prize: PRIZE,
            commit_deadline: COMMIT_DEADLINE,
            reveal_deadline: REVEAL_DEADLINE,
            cells: givens(BOX),
        }
    }
}

// ---------------------------------------------------------------------------
// Instructions, built by the client only
// ---------------------------------------------------------------------------

fn create_sol(creator: &Address, o: &Opts) -> (Instruction, Address) {
    let bounty = bounty_pda(creator, o.id).0;
    let ix = CreateBountySolBuilder::new()
        .creator(*creator)
        .bounty(bounty)
        .id(o.id)
        .box_side(o.box_side)
        .max_winners(o.max_winners)
        .mode(o.mode)
        .scheme(o.scheme)
        .prize_per_winner(o.prize)
        .commit_deadline(o.commit_deadline)
        .reveal_deadline(o.reveal_deadline)
        .cells(o.cells.clone())
        .instruction();
    (ix, bounty)
}

fn commit_ix(solver: &Address, bounty: &Address, solution: &[u8]) -> (Instruction, Address) {
    let submission = submission_pda(bounty, solver).0;
    let ix = CommitBuilder::new()
        .solver(*solver)
        .bounty(*bounty)
        .submission(submission)
        .commitment(commitment(bounty, solver, solution))
        .instruction();
    (ix, submission)
}

fn reveal_ix(solver: &Address, bounty: &Address, solution: &[u8]) -> Instruction {
    RevealBuilder::new()
        .solver(*solver)
        .bounty(*bounty)
        .submission(submission_pda(bounty, solver).0)
        .solution(solution.to_vec())
        .instruction()
}

/// Sent by a relayer: the solver does not sign.
fn claim_sol_ix(solver: &Address, bounty: &Address) -> Instruction {
    ClaimSolBuilder::new()
        .solver(*solver, false)
        .bounty(*bounty)
        .submission(submission_pda(bounty, solver).0)
        .instruction()
}

fn close_sol_ix(creator: &Address, bounty: &Address) -> Instruction {
    CloseBountySolBuilder::new()
        .creator(*creator)
        .bounty(*bounty)
        .instruction()
}

fn close_submission_ix(solver: &Address, bounty: &Address) -> Instruction {
    CloseSubmissionBuilder::new()
        .solver(*solver)
        .submission(submission_pda(bounty, solver).0)
        .bounty(*bounty)
        .instruction()
}

// ---------------------------------------------------------------------------
// Decoding through the client
// ---------------------------------------------------------------------------

fn bounty_of(env: &Env, address: &Address) -> Bounty {
    Bounty::from_bytes(&env.data(address)).expect("the client decodes the Bounty")
}

fn submission_of(env: &Env, address: &Address) -> Submission {
    Submission::from_bytes(&env.data(address)).expect("the client decodes the Submission")
}

/// What a freshly created Bounty holds, from the arguments and spec 5.1.
fn fresh_bounty(creator: &Address, o: &Opts, asset: u8, mint: Address, vault: Address) -> Bounty {
    Bounty {
        discriminator: 1,
        version: 1,
        bump: bounty_pda(creator, o.id).1,
        asset,
        box_side: o.box_side,
        max_winners: o.max_winners,
        winners_len: 0,
        claimed: 0,
        refunded: 0,
        mode: 0,
        scheme: 0,
        creator: *creator,
        mint,
        vault,
        id: o.id,
        prize_per_winner: o.prize,
        created_slot: SLOT,
        commit_deadline: o.commit_deadline,
        reveal_deadline: o.reveal_deadline,
        commit_count: 0,
        winners: [0; 32],
        cells: padded(&o.cells),
    }
}

fn fresh_submission(bounty: &Address, solver: &Address, solution: &[u8], seq: u32) -> Submission {
    Submission {
        discriminator: 2,
        version: 1,
        bump: submission_pda(bounty, solver).1,
        state: 1,
        bounty: *bounty,
        solver: *solver,
        commitment: commitment(bounty, solver, solution),
        seq,
        bounty_created_slot: SLOT,
    }
}

// ---------------------------------------------------------------------------
// A SOL bounty
// ---------------------------------------------------------------------------

struct SolWorld {
    env: Env,
    creator: Keypair,
    bounty: Address,
}

fn sol_world(o: &Opts) -> SolWorld {
    let mut env = Env::new();
    let creator = env.wallet(10 * SOL);
    let (ix, bounty) = create_sol(&creator.pubkey(), o);
    env.send_ok(&[ix], &[&creator]);
    SolWorld {
        env,
        creator,
        bounty,
    }
}

impl SolWorld {
    fn solver(&mut self) -> Keypair {
        self.env.wallet(SOL)
    }

    fn commit(&mut self, solver: &Keypair, solution: &[u8]) -> Address {
        let (ix, submission) = commit_ix(&solver.pubkey(), &self.bounty, solution);
        self.env.send_ok(&[ix], &[solver]);
        submission
    }

    fn reveal(&mut self, solver: &Keypair, solution: &[u8]) {
        let ix = reveal_ix(&solver.pubkey(), &self.bounty, solution);
        self.env.send_ok(&[ix], &[solver]);
    }
}

#[test]
fn sol_lifecycle_create_commit_reveal_claim_close_and_close_submission() {
    let o = Opts::default();
    let solved = solution(BOX);
    let total = PRIZE * u64::from(o.max_winners);
    let mut w = sol_world(&Opts::default());
    // The creator paid the rent of the Bounty and the whole prize pool.
    let (rent_b, rent_s) = (w.env.rent(BOUNTY_LEN), w.env.rent(SUBMISSION_LEN));
    let creator = w.creator.pubkey();
    let bounty = w.bounty;
    let mut expected = fresh_bounty(&creator, &o, 0, Address::default(), Address::default());

    // create_bounty_sol
    assert_eq!(bounty, Bounty::find_pda(&creator, ID).0);
    assert_eq!(bounty_of(&w.env, &bounty), expected);
    assert_eq!(w.env.account(&bounty).unwrap().owner, program_id());
    assert_eq!(w.env.balance(&bounty), rent_b + total);
    assert_eq!(w.env.balance(&creator), 10 * SOL - rent_b - total);

    // commit: three solvers take sequence numbers 0, 1 and 2.
    w.env.set_clock(SLOT + 5, NOW + 10);
    let (a, b, c) = (w.solver(), w.solver(), w.solver());
    let sub_a = w.commit(&a, &solved);
    let sub_b = w.commit(&b, &solved);
    let sub_c = w.commit(&c, &solved);
    expected.commit_count = 3;
    assert_eq!(bounty_of(&w.env, &bounty), expected);
    for (sub, solver, seq) in [(sub_a, &a, 0), (sub_b, &b, 1), (sub_c, &c, 2)] {
        assert_eq!(
            submission_of(&w.env, &sub),
            fresh_submission(&bounty, &solver.pubkey(), &solved, seq)
        );
        assert_eq!(w.env.balance(&sub), rent_s);
    }
    assert_eq!(sub_a, Submission::find_pda(&bounty, &a.pubkey()).0);

    // reveal, a and b, once the gap after commit_deadline has passed.
    w.env.set_clock(SLOT + 100, REVEAL_OPENS);
    w.reveal(&a, &solved);
    w.reveal(&b, &solved);
    expected.winners_len = 2;
    expected.winners[0] = 0;
    expected.winners[1] = 1;
    assert_eq!(bounty_of(&w.env, &bounty), expected);
    for (sub, solver, seq) in [(sub_a, &a, 0), (sub_b, &b, 1)] {
        let mut s = fresh_submission(&bounty, &solver.pubkey(), &solved, seq);
        s.state = 2;
        assert_eq!(submission_of(&w.env, &sub), s);
    }
    assert_eq!(submission_of(&w.env, &sub_c).state, 1);

    // claim_sol, sent by a relayer. Sequence numbers below N are paid at once.
    for (sub, solver, claimed) in [(sub_a, &a, 1u8), (sub_b, &b, 2)] {
        let before = w.env.balance(&solver.pubkey());
        let held = w.env.balance(&bounty);
        let ix = claim_sol_ix(&solver.pubkey(), &bounty);
        w.env.send_ok(&[ix], &[]);
        assert_eq!(w.env.balance(&solver.pubkey()), before + PRIZE + rent_s);
        assert_eq!(w.env.balance(&bounty), held - PRIZE);
        assert!(!w.env.exists(&sub));
        expected.claimed = claimed;
        assert_eq!(bounty_of(&w.env, &bounty), expected);
    }

    // close_bounty_sol: every prize is paid, so it closes before reveal_deadline.
    assert_eq!(w.env.balance(&bounty), rent_b);
    let creator_before = w.env.balance(&creator);
    let ix = close_sol_ix(&creator, &bounty);
    w.env.send_ok(&[ix], &[&w.creator]);
    assert!(!w.env.exists(&bounty));
    assert_eq!(w.env.balance(&creator), creator_before + rent_b);

    // close_submission: c never revealed and the Bounty is gone.
    let before = w.env.balance(&c.pubkey());
    let ix = close_submission_ix(&c.pubkey(), &bounty);
    w.env.send_ok(&[ix], &[&c]);
    assert!(!w.env.exists(&sub_c));
    assert_eq!(w.env.balance(&c.pubkey()), before + rent_s);
}

#[test]
fn sol_close_after_reveal_deadline_refunds_the_prizes_nobody_won() {
    let o = Opts {
        max_winners: 3,
        ..Opts::default()
    };
    let solved = solution(BOX);
    let mut w = sol_world(&o);
    let rent_b = w.env.rent(BOUNTY_LEN);
    let a = w.solver();
    w.commit(&a, &solved);
    w.env.set_clock(SLOT + 10, REVEAL_OPENS);
    w.reveal(&a, &solved);
    let ix = claim_sol_ix(&a.pubkey(), &w.bounty);
    w.env.send_ok(&[ix], &[]);
    assert_eq!(bounty_of(&w.env, &w.bounty).claimed, 1);

    // Both deadlines have passed.
    w.env.set_clock(SLOT + 20, REVEAL_DEADLINE);
    let creator = w.creator.pubkey();
    let held = w.env.balance(&w.bounty);
    assert_eq!(held, rent_b + 2 * PRIZE);
    let before = w.env.balance(&creator);
    let ix = close_sol_ix(&creator, &w.bounty);
    w.env.send_ok(&[ix], &[&w.creator]);
    assert!(!w.env.exists(&w.bounty));
    assert_eq!(w.env.balance(&creator), before + held);
}

#[test]
fn sol_a_later_winner_is_paid_from_reveal_deadline() {
    let o = Opts {
        max_winners: 1,
        ..Opts::default()
    };
    let solved = solution(BOX);
    let mut w = sol_world(&o);
    let rent_s = w.env.rent(SUBMISSION_LEN);
    let (a, b) = (w.solver(), w.solver());
    let sub_a = w.commit(&a, &solved);
    w.commit(&b, &solved);
    w.env.set_clock(SLOT + 10, REVEAL_OPENS);
    // b has seq 1, not below N = 1: verified, but not payable yet.
    w.reveal(&b, &solved);
    let bounty = bounty_of(&w.env, &w.bounty);
    assert_eq!((bounty.winners_len, bounty.winners[0]), (1, 1));
    let ix = claim_sol_ix(&b.pubkey(), &w.bounty);
    w.env
        .send_err(std::slice::from_ref(&ix), &[], E::ClaimNotOpen);

    w.env.set_clock(SLOT + 20, REVEAL_DEADLINE);
    let before = w.env.balance(&b.pubkey());
    w.env.send_ok(&[ix], &[]);
    assert_eq!(w.env.balance(&b.pubkey()), before + PRIZE + rent_s);

    let creator = w.creator.pubkey();
    let ix = close_sol_ix(&creator, &w.bounty);
    w.env.send_ok(&[ix], &[&w.creator]);
    assert!(!w.env.exists(&w.bounty));
    // a's Submission outlives the Bounty and is closed by its solver.
    let before = w.env.balance(&a.pubkey());
    let ix = close_submission_ix(&a.pubkey(), &w.bounty);
    w.env.send_ok(&[ix], &[&a]);
    assert!(!w.env.exists(&sub_a));
    assert_eq!(w.env.balance(&a.pubkey()), before + rent_s);
}

#[test]
fn sol_a_committed_submission_is_closed_while_the_bounty_is_open() {
    let mut w = sol_world(&Opts::default());
    let rent_s = w.env.rent(SUBMISSION_LEN);
    let a = w.solver();
    let sub = w.commit(&a, &solution(BOX));
    let before = w.env.balance(&a.pubkey());
    let ix = close_submission_ix(&a.pubkey(), &w.bounty);
    w.env.send_ok(&[ix], &[&a]);
    assert!(!w.env.exists(&sub));
    assert_eq!(w.env.balance(&a.pubkey()), before + rent_s);
    // The Bounty is unchanged: it still counts the commit.
    assert_eq!(bounty_of(&w.env, &w.bounty).commit_count, 1);
}

// ---------------------------------------------------------------------------
// One failing call per instruction (SOL)
// ---------------------------------------------------------------------------

#[test]
fn create_bounty_sol_mode_other_than_zero_or_one_is_unsupported_mode() {
    let mut env = Env::new();
    let creator = env.wallet(10 * SOL);
    let (ix, bounty) = create_sol(
        &creator.pubkey(),
        &Opts {
            mode: 2,
            ..Opts::default()
        },
    );
    env.send_err(&[ix], &[&creator], E::UnsupportedMode);
    assert!(!env.exists(&bounty));
}

// Spec 5.3 and 15.10: mode 1 with scheme 0 is a scheme error, not a mode error
// (the default build has no key for any scheme).
#[test]
fn create_bounty_sol_mode_one_without_a_scheme_is_unsupported_scheme() {
    let mut env = Env::new();
    let creator = env.wallet(10 * SOL);
    let (ix, bounty) = create_sol(
        &creator.pubkey(),
        &Opts {
            mode: 1,
            ..Opts::default()
        },
    );
    env.send_err(&[ix], &[&creator], E::UnsupportedScheme);
    assert!(!env.exists(&bounty));
}

#[test]
fn create_bounty_sol_other_creation_errors_carry_their_own_names() {
    let mut env = Env::new();
    let creator = env.wallet(10 * SOL);
    let mut duplicate = givens(BOX);
    duplicate[1] = 1;
    duplicate[2] = 1;
    let cases = [
        (
            Opts {
                scheme: 1,
                ..Opts::default()
            },
            E::UnsupportedMode,
        ),
        (
            Opts {
                box_side: 5,
                cells: vec![0; 625],
                ..Opts::default()
            },
            E::InvalidBoard,
        ),
        (
            Opts {
                cells: vec![0; 15],
                ..Opts::default()
            },
            E::InvalidBoard,
        ),
        (
            Opts {
                cells: duplicate,
                ..Opts::default()
            },
            E::InvalidGivens,
        ),
        (
            Opts {
                max_winners: 0,
                ..Opts::default()
            },
            E::InvalidWinnerCount,
        ),
        (
            Opts {
                max_winners: 33,
                ..Opts::default()
            },
            E::InvalidWinnerCount,
        ),
        (
            Opts {
                prize: 0,
                ..Opts::default()
            },
            E::InvalidPrize,
        ),
        (
            Opts {
                prize: 1 << 63,
                max_winners: 2,
                ..Opts::default()
            },
            E::AmountOverflow,
        ),
        (
            Opts {
                commit_deadline: NOW + 59,
                ..Opts::default()
            },
            E::InvalidSchedule,
        ),
        (
            Opts {
                reveal_deadline: COMMIT_DEADLINE + REVEAL_GAP + 3_599,
                ..Opts::default()
            },
            E::InvalidSchedule,
        ),
        (
            Opts {
                reveal_deadline: NOW + 365 * 24 * 3_600 + 1,
                ..Opts::default()
            },
            E::InvalidSchedule,
        ),
    ];
    for (o, error) in cases {
        let (ix, bounty) = create_sol(&creator.pubkey(), &o);
        env.send_err(&[ix], &[&creator], error);
        assert!(!env.exists(&bounty));
    }
}

#[test]
fn commit_at_commit_deadline_is_commit_closed() {
    let mut w = sol_world(&Opts::default());
    let a = w.solver();
    // One second before the deadline the commit lands.
    w.env.set_clock(SLOT + 1, COMMIT_DEADLINE - 1);
    let b = w.solver();
    w.commit(&b, &solution(BOX));
    w.env.set_clock(SLOT + 2, COMMIT_DEADLINE);
    let (ix, sub) = commit_ix(&a.pubkey(), &w.bounty, &solution(BOX));
    w.env.send_err(&[ix], &[&a], E::CommitClosed);
    assert!(!w.env.exists(&sub));
}

#[test]
fn commit_with_the_bounty_read_only_is_account_not_writable() {
    let mut w = sol_world(&Opts::default());
    let a = w.solver();
    let (mut ix, _) = commit_ix(&a.pubkey(), &w.bounty, &solution(BOX));
    assert!(ix.accounts[1].is_writable);
    ix.accounts[1].is_writable = false;
    w.env.send_err(&[ix], &[&a], E::AccountNotWritable);
}

#[test]
fn reveal_before_the_gap_is_reveal_not_open_and_another_solution_is_a_commitment_mismatch() {
    let mut w = sol_world(&Opts::default());
    let a = w.solver();
    let solved = solution(BOX);
    w.commit(&a, &solved);
    w.env.set_clock(SLOT + 1, REVEAL_OPENS - 1);
    let ix = reveal_ix(&a.pubkey(), &w.bounty, &solved);
    w.env.send_err(&[ix], &[&a], E::RevealNotOpen);
    w.env.set_clock(SLOT + 2, REVEAL_OPENS);
    let mut other = solved.clone();
    other[0] = other[0] % 4 + 1;
    let ix = reveal_ix(&a.pubkey(), &w.bounty, &other);
    w.env.send_err(&[ix], &[&a], E::CommitmentMismatch);
}

#[test]
fn reveal_of_a_committed_but_invalid_solution_is_invalid_solution() {
    let mut w = sol_world(&Opts::default());
    let a = w.solver();
    let mut bad = solution(BOX);
    bad[0] = bad[0] % 4 + 1;
    w.commit(&a, &bad);
    w.env.set_clock(SLOT + 1, REVEAL_OPENS);
    let ix = reveal_ix(&a.pubkey(), &w.bounty, &bad);
    w.env.send_err(&[ix], &[&a], E::InvalidSolution);
}

#[test]
fn claim_sol_of_a_submission_never_revealed_is_not_verified() {
    let mut w = sol_world(&Opts::default());
    let a = w.solver();
    let sub = w.commit(&a, &solution(BOX));
    w.env.set_clock(SLOT + 1, REVEAL_OPENS);
    let ix = claim_sol_ix(&a.pubkey(), &w.bounty);
    w.env.send_err(&[ix], &[], E::NotVerified);
    assert!(w.env.exists(&sub));
}

#[test]
fn close_bounty_sol_before_reveal_deadline_with_prizes_unpaid_is_close_not_allowed() {
    let mut w = sol_world(&Opts::default());
    let ix = close_sol_ix(&w.creator.pubkey(), &w.bounty);
    w.env.send_err(&[ix], &[&w.creator], E::CloseNotAllowed);
    assert!(w.env.exists(&w.bounty));
}

#[test]
fn close_submission_of_a_winner_is_close_not_allowed() {
    let mut w = sol_world(&Opts::default());
    let a = w.solver();
    let solved = solution(BOX);
    let sub = w.commit(&a, &solved);
    w.env.set_clock(SLOT + 1, REVEAL_OPENS);
    w.reveal(&a, &solved);
    let ix = close_submission_ix(&a.pubkey(), &w.bounty);
    w.env.send_err(&[ix], &[&a], E::CloseNotAllowed);
    assert!(w.env.exists(&sub));
}

// ---------------------------------------------------------------------------
// Token bounties, on SPL Token and on Token-2022
// ---------------------------------------------------------------------------

struct TokenWorld {
    env: Env,
    program: Address,
    mint: Address,
    creator: Keypair,
    creator_ta: Address,
    bounty: Address,
    vault: Address,
    o: Opts,
}

/// Mint and creator, with the bounty not created yet.
fn token_prepare(program: Address, mint_data: Account, o: Opts) -> TokenWorld {
    let mut env = Env::new();
    let mint = Address::new_unique();
    env.put(&mint, mint_data);
    let creator = env.wallet(10 * SOL);
    let creator_ta = ata(&creator.pubkey(), &program, &mint);
    env.put(
        &creator_ta,
        token_account(&program, &mint, &creator.pubkey(), CREATOR_TOKENS),
    );
    let bounty = bounty_pda(&creator.pubkey(), o.id).0;
    let vault = ata(&bounty, &program, &mint);
    TokenWorld {
        env,
        program,
        mint,
        creator,
        creator_ta,
        bounty,
        vault,
        o,
    }
}

impl TokenWorld {
    fn create_ix(&self) -> Instruction {
        CreateBountyTokenBuilder::new()
            .creator(self.creator.pubkey())
            .bounty(self.bounty)
            .mint(self.mint)
            .creator_token_account(self.creator_ta)
            .vault(self.vault)
            .token_program(self.program)
            .id(self.o.id)
            .box_side(self.o.box_side)
            .max_winners(self.o.max_winners)
            .mode(self.o.mode)
            .scheme(self.o.scheme)
            .prize_per_winner(self.o.prize)
            .commit_deadline(self.o.commit_deadline)
            .reveal_deadline(self.o.reveal_deadline)
            .cells(self.o.cells.clone())
            .instruction()
    }

    fn claim_ix(&self, solver: &Address, destination: &Address, solver_signs: bool) -> Instruction {
        ClaimTokenBuilder::new()
            .solver(*solver, solver_signs)
            .bounty(self.bounty)
            .submission(submission_pda(&self.bounty, solver).0)
            .mint(self.mint)
            .vault(self.vault)
            .solver_token_account(*destination)
            .token_program(self.program)
            .instruction()
    }

    fn close_ix(&self, destination: &Address) -> Instruction {
        CloseBountyTokenBuilder::new()
            .creator(self.creator.pubkey())
            .bounty(self.bounty)
            .mint(self.mint)
            .vault(self.vault)
            .creator_token_account(*destination)
            .token_program(self.program)
            .instruction()
    }

    fn create(&mut self) {
        let ix = self.create_ix();
        self.env.send_ok(&[ix], &[&self.creator]);
    }

    fn solver(&mut self) -> Keypair {
        self.env.wallet(SOL)
    }

    /// The solver's associated token account, empty, as the SDK would have made it.
    fn solver_ata(&mut self, solver: &Address) -> Address {
        let a = ata(solver, &self.program, &self.mint);
        self.env
            .put(&a, token_account(&self.program, &self.mint, solver, 0));
        a
    }

    fn commit(&mut self, solver: &Keypair, solution: &[u8]) -> Address {
        let (ix, sub) = commit_ix(&solver.pubkey(), &self.bounty, solution);
        self.env.send_ok(&[ix], &[solver]);
        sub
    }

    fn reveal(&mut self, solver: &Keypair, solution: &[u8]) {
        let ix = reveal_ix(&solver.pubkey(), &self.bounty, solution);
        self.env.send_ok(&[ix], &[solver]);
    }
}

fn token_kinds() -> [(&'static str, Address, u8); 2] {
    [
        ("SPL Token", token_program(), 1),
        ("Token-2022", token_2022_program(), 2),
    ]
}

#[test]
fn token_lifecycle_create_commit_reveal_claim_close_with_a_refund_and_close_submission() {
    for (kind, program, asset) in token_kinds() {
        let o = Opts {
            max_winners: 3,
            ..Opts::default()
        };
        let solved = solution(BOX);
        let total = PRIZE * 3;
        let mut w = token_prepare(program, mint_account(&program, &[]), o.clone());
        let creator = w.creator.pubkey();
        let (rent_b, rent_s) = (w.env.rent(BOUNTY_LEN), w.env.rent(SUBMISSION_LEN));

        // create_bounty_token: the vault is the bounty's associated token account.
        w.create();
        let mut expected = fresh_bounty(&creator, &o, asset, w.mint, w.vault);
        assert_eq!(bounty_of(&w.env, &w.bounty), expected, "{kind}");
        assert_eq!(w.env.token_balance(&w.vault), total, "{kind}");
        assert_eq!(w.env.token_balance(&w.creator_ta), CREATOR_TOKENS - total);
        // The pool is tokens: the Bounty account holds only its rent.
        assert_eq!(w.env.balance(&w.bounty), rent_b);
        assert_eq!(w.env.account(&w.vault).unwrap().owner, program);

        // commit, reveal and claim for a and b; c commits and never reveals.
        w.env.set_clock(SLOT + 5, NOW + 10);
        let (a, b, c) = (w.solver(), w.solver(), w.solver());
        let sub_a = w.commit(&a, &solved);
        let sub_b = w.commit(&b, &solved);
        let sub_c = w.commit(&c, &solved);
        assert_eq!(
            submission_of(&w.env, &sub_c),
            fresh_submission(&w.bounty, &c.pubkey(), &solved, 2)
        );
        w.env.set_clock(SLOT + 100, REVEAL_OPENS);
        w.reveal(&a, &solved);
        w.reveal(&b, &solved);
        expected.commit_count = 3;
        expected.winners_len = 2;
        expected.winners[1] = 1;
        assert_eq!(bounty_of(&w.env, &w.bounty), expected, "{kind}");

        for (sub, solver, claimed) in [(sub_a, &a, 1u8), (sub_b, &b, 2)] {
            let dest = w.solver_ata(&solver.pubkey());
            let lamports = w.env.balance(&solver.pubkey());
            let ix = w.claim_ix(&solver.pubkey(), &dest, false);
            w.env.send_ok(&[ix], &[]);
            assert_eq!(w.env.token_balance(&dest), PRIZE, "{kind}");
            assert_eq!(w.env.balance(&solver.pubkey()), lamports + rent_s);
            assert!(!w.env.exists(&sub));
            expected.claimed = claimed;
            assert_eq!(bounty_of(&w.env, &w.bounty), expected, "{kind}");
        }
        assert_eq!(w.env.token_balance(&w.vault), PRIZE);

        // close_bounty_token at reveal_deadline: the unwon prize goes back, and
        // the vault and the Bounty close.
        w.env.set_clock(SLOT + 200, REVEAL_DEADLINE);
        let lamports = w.env.balance(&creator);
        let closing = w.env.balance(&w.bounty) + w.env.balance(&w.vault);
        let ix = w.close_ix(&w.creator_ta);
        w.env.send_ok(&[ix], &[&w.creator]);
        assert!(!w.env.exists(&w.bounty), "{kind}");
        assert!(!w.env.exists(&w.vault), "{kind}");
        assert_eq!(w.env.balance(&creator), lamports + closing);
        assert_eq!(
            w.env.token_balance(&w.creator_ta),
            CREATOR_TOKENS - 2 * PRIZE,
            "{kind}"
        );

        // close_submission for c.
        let lamports = w.env.balance(&c.pubkey());
        let ix = close_submission_ix(&c.pubkey(), &w.bounty);
        w.env.send_ok(&[ix], &[&c]);
        assert!(!w.env.exists(&sub_c));
        assert_eq!(w.env.balance(&c.pubkey()), lamports + rent_s);
    }
}

#[test]
fn token_bounty_closes_before_reveal_deadline_once_every_prize_is_paid() {
    for (kind, program, _) in token_kinds() {
        let o = Opts {
            max_winners: 1,
            ..Opts::default()
        };
        let solved = solution(BOX);
        let mut w = token_prepare(program, mint_account(&program, &[]), o);
        w.create();
        let a = w.solver();
        w.commit(&a, &solved);
        w.env.set_clock(SLOT + 10, REVEAL_OPENS);
        w.reveal(&a, &solved);
        // The solver signs this time; the destination is still their own account.
        let dest = w.solver_ata(&a.pubkey());
        let ix = w.claim_ix(&a.pubkey(), &dest, true);
        w.env.send_ok(&[ix], &[&a]);
        assert_eq!(w.env.token_balance(&dest), PRIZE, "{kind}");
        let ix = w.close_ix(&w.creator_ta);
        w.env.send_ok(&[ix], &[&w.creator]);
        assert!(!w.env.exists(&w.bounty), "{kind}");
        assert!(!w.env.exists(&w.vault), "{kind}");
        assert_eq!(
            w.env.token_balance(&w.creator_ta),
            CREATOR_TOKENS - PRIZE,
            "{kind}"
        );
    }
}

#[test]
fn token_close_with_no_winner_refunds_the_whole_pool() {
    for (kind, program, _) in token_kinds() {
        let o = Opts {
            max_winners: 3,
            ..Opts::default()
        };
        let mut w = token_prepare(program, mint_account(&program, &[]), o);
        w.create();
        w.env.set_clock(SLOT + 10, REVEAL_DEADLINE);
        let ix = w.close_ix(&w.creator_ta);
        w.env.send_ok(&[ix], &[&w.creator]);
        assert_eq!(w.env.token_balance(&w.creator_ta), CREATOR_TOKENS, "{kind}");
        assert!(!w.env.exists(&w.bounty), "{kind}");
        assert!(!w.env.exists(&w.vault), "{kind}");
    }
}

// ---------------------------------------------------------------------------
// One failing call per token instruction
// ---------------------------------------------------------------------------

#[test]
fn create_bounty_token_with_a_non_transferable_mint_is_unsupported_mint_extension() {
    // Mint bytes built by hand: the base mint, padding to 165, the account-type
    // byte 1 (Mint), then one extension entry: type 9 (NonTransferable), length 0.
    let tlv = [9u8, 0, 0, 0];
    let program = token_2022_program();
    let mut w = token_prepare(program, mint_account(&program, &tlv), Opts::default());
    let ix = w.create_ix();
    w.env
        .send_err(&[ix], &[&w.creator], E::UnsupportedMintExtension);
    assert!(!w.env.exists(&w.bounty));
    assert!(!w.env.exists(&w.vault));
    assert_eq!(w.env.token_balance(&w.creator_ta), CREATOR_TOKENS);
}

#[test]
fn claim_token_to_an_account_owned_by_someone_else_is_destination_not_owned() {
    for (kind, program, _) in token_kinds() {
        let o = Opts {
            max_winners: 1,
            ..Opts::default()
        };
        let solved = solution(BOX);
        let mut w = token_prepare(program, mint_account(&program, &[]), o);
        w.create();
        let a = w.solver();
        w.commit(&a, &solved);
        w.env.set_clock(SLOT + 1, REVEAL_OPENS);
        w.reveal(&a, &solved);
        // The creator's account, not the solver's. The solver signs, so the
        // associated-account rule for unsigned claims does not apply and only the
        // ownership check of spec 5.3 can give the error.
        let ix = w.claim_ix(&a.pubkey(), &w.creator_ta, true);
        w.env.send_err(&[ix], &[&a], E::DestinationNotOwned);
        assert_eq!(w.env.token_balance(&w.vault), PRIZE, "{kind}");
    }
}

#[test]
fn close_bounty_token_before_reveal_deadline_with_prizes_unpaid_is_close_not_allowed() {
    for (_, program, _) in token_kinds() {
        let mut w = token_prepare(program, mint_account(&program, &[]), Opts::default());
        w.create();
        let ix = w.close_ix(&w.creator_ta);
        w.env.send_err(&[ix], &[&w.creator], E::CloseNotAllowed);
        assert!(w.env.exists(&w.bounty));
    }
}

#[test]
fn claim_sol_on_a_token_bounty_is_wrong_asset() {
    for (_, program, _) in token_kinds() {
        let o = Opts {
            max_winners: 1,
            ..Opts::default()
        };
        let solved = solution(BOX);
        let mut w = token_prepare(program, mint_account(&program, &[]), o);
        w.create();
        let a = w.solver();
        w.commit(&a, &solved);
        w.env.set_clock(SLOT + 1, REVEAL_OPENS);
        w.reveal(&a, &solved);
        let ix = claim_sol_ix(&a.pubkey(), &w.bounty);
        w.env.send_err(&[ix], &[], E::WrongAsset);
    }
}
