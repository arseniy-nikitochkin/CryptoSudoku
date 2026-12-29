//! The fixtures against the real program and the real token programs, without the SDK: what the
//! tests forge byte by byte must be what the program writes, or a forged state proves nothing.

use crate::world::*;

#[test]
fn forged_bounty_bytes_equal_the_ones_the_program_writes() {
    for asset in ALL_ASSETS {
        for box_side in [2u8, 3, 4] {
            let w = World::new();
            let creator = w.party("creator", 100 * SOL);
            let mint = w.mint_for(asset);
            if let (Some(program), Some(mint)) = (asset.program(), mint) {
                w.fund_ata(&program, &mint, &creator.address, CREATOR_TOKENS);
            }
            let cells = givens(box_side);
            let (cd, rd) = (NOW + 1_000, NOW + 1_000 + GAP + 7_200);
            let id = 0x0123_4567_89ab_cdef;
            let bounty = w.raw_create(&RawCreate {
                creator: &creator,
                id,
                box_side,
                max_winners: 3,
                prize: asset.prize(),
                commit_deadline: cd,
                reveal_deadline: rd,
                cells: cells.clone(),
                asset,
                mint,
            });
            let mut spec = BountySpec::sol(creator.address, id, box_side, cells);
            spec.max_winners = 3;
            spec.prize = asset.prize();
            spec.commit_deadline = cd;
            spec.reveal_deadline = rd;
            if let (Some(program), Some(mint)) = (asset.program(), mint) {
                spec.asset = if program == token_program() { 1 } else { 2 };
                spec.mint = mint;
                spec.vault = ata(&bounty, &program, &mint);
            }
            assert_eq!(bounty, spec.address());
            assert_eq!(
                w.data(&bounty),
                spec.to_bytes(),
                "{} on a board of box side {box_side}",
                asset.name()
            );
            assert_eq!(w.bounty_view(&bounty).winners, Vec::<u32>::new());
        }
    }
}

#[test]
fn forged_submission_bytes_equal_the_ones_the_program_writes() {
    let w = World::new();
    let creator = w.party("creator", 100 * SOL);
    let solver = w.party("solver", SOL);
    let bounty = w.raw_create(&RawCreate {
        creator: &creator,
        id: 5,
        box_side: 2,
        max_winners: 2,
        prize: SOL_PRIZE,
        commit_deadline: NOW + 1_000,
        reveal_deadline: NOW + 9_000,
        cells: givens(2),
        asset: Asset::Sol,
        mint: None,
    });
    let s = solution(2);
    w.raw_commit(&solver, &bounty, &s);
    let spec = SubmissionSpec {
        bounty,
        solver: solver.address,
        state: COMMITTED,
        commitment: commitment(&bounty, &solver.address, &s),
        seq: 0,
        bounty_created_slot: SLOT,
    };
    assert_eq!(w.data(&spec.address()), spec.to_bytes());
    w.set_clock(SLOT + 3, NOW + 1_060);
    w.raw_reveal(&solver, &bounty, &s);
    let view = w.submission_view(&bounty, &solver.address);
    assert_eq!(view.state, VERIFIED);
    assert_eq!(w.bounty_view(&bounty).winners, vec![0]);
}

#[test]
fn mints_of_every_asset_work_with_the_real_token_programs() {
    // A hand-built mint and token accounts must be accepted by the real programs: the associated
    // token account program creates an account for a mint with all the allowed extensions.
    for asset in [Asset::Spl, Asset::Token2022, Asset::Token2022Extensions] {
        let w = World::new();
        let payer = w.party("payer", SOL);
        let owner = w.party("owner", 0);
        let mint = w.mint_for(asset).unwrap();
        let program = asset.program().unwrap();
        let ix = Instruction {
            program_id: ata_program(),
            accounts: vec![
                AccountMeta::new(payer.address, true),
                AccountMeta::new(ata(&owner.address, &program, &mint), false),
                AccountMeta::new_readonly(owner.address, false),
                AccountMeta::new_readonly(mint, false),
                AccountMeta::new_readonly(system_program(), false),
                AccountMeta::new_readonly(program, false),
            ],
            data: vec![1],
        };
        w.send_raw_ok(&payer, &[ix], &[]);
        let made = w.account(&ata(&owner.address, &program, &mint)).unwrap();
        let hand = TokenAccountSpec::associated(program, mint, owner.address, 0).bytes();
        assert_eq!(
            made.data,
            hand,
            "{}: the program's associated token account is what the fixture writes",
            asset.name()
        );
    }
}

use solana_instruction::{AccountMeta, Instruction};
