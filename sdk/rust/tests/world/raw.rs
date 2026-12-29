//! Instructions sent without the SDK, for set-up and for the fixtures' own checks. They are built
//! with the generated client, so what they do is what the program does.

use solana_address::Address;
use solana_instruction::Instruction;
use sudoku_bounty_client::instructions::*;

use super::chain::*;
use super::mints::*;

pub struct RawCreate<'a> {
    pub creator: &'a Party,
    pub id: u64,
    pub box_side: u8,
    pub max_winners: u8,
    pub prize: u64,
    pub commit_deadline: i64,
    pub reveal_deadline: i64,
    pub cells: Vec<u8>,
    pub asset: Asset,
    pub mint: Option<Address>,
}

pub fn commit_ix(solver: &Address, bounty: &Address, solution: &[u8]) -> Instruction {
    CommitBuilder::new()
        .solver(*solver)
        .bounty(*bounty)
        .submission(submission_pda(bounty, solver).0)
        .commitment(commitment(bounty, solver, solution))
        .instruction()
}

pub fn reveal_ix(solver: &Address, bounty: &Address, solution: &[u8]) -> Instruction {
    RevealBuilder::new()
        .solver(*solver)
        .bounty(*bounty)
        .submission(submission_pda(bounty, solver).0)
        .solution(solution.to_vec())
        .instruction()
}

impl World {
    /// Creates a bounty without the SDK and returns its address.
    pub fn raw_create(&self, c: &RawCreate<'_>) -> Address {
        let bounty = bounty_pda(&c.creator.address, c.id).0;
        let ix = match (c.asset.program(), c.mint) {
            (None, _) => CreateBountySolBuilder::new()
                .creator(c.creator.address)
                .bounty(bounty)
                .id(c.id)
                .box_side(c.box_side)
                .max_winners(c.max_winners)
                .mode(0)
                .schemes(0)
                .prize_per_winner(c.prize)
                .commit_deadline(c.commit_deadline)
                .reveal_deadline(c.reveal_deadline)
                .cells(c.cells.clone())
                .instruction(),
            (Some(program), Some(mint)) => CreateBountyTokenBuilder::new()
                .creator(c.creator.address)
                .bounty(bounty)
                .mint(mint)
                .creator_token_account(ata(&c.creator.address, &program, &mint))
                .vault(ata(&bounty, &program, &mint))
                .token_program(program)
                .id(c.id)
                .box_side(c.box_side)
                .max_winners(c.max_winners)
                .mode(0)
                .schemes(0)
                .prize_per_winner(c.prize)
                .commit_deadline(c.commit_deadline)
                .reveal_deadline(c.reveal_deadline)
                .cells(c.cells.clone())
                .instruction(),
            _ => panic!("a token asset needs its mint"),
        };
        self.send_raw_ok(c.creator, &[ix], &[]);
        bounty
    }

    pub fn raw_commit(&self, solver: &Party, bounty: &Address, solution: &[u8]) {
        self.send_raw_ok(solver, &[commit_ix(&solver.address, bounty, solution)], &[]);
    }

    pub fn raw_reveal(&self, solver: &Party, bounty: &Address, solution: &[u8]) {
        self.send_raw_ok(solver, &[reveal_ix(&solver.address, bounty, solution)], &[]);
    }
}
